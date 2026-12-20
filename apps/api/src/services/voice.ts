import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { createPresignedPost } from '@aws-sdk/s3-presigned-post';
import {
  ConflictException,
  GetTranscriptionJobCommand,
  StartTranscriptionJobCommand,
  TranscribeClient,
  type MediaFormat,
} from '@aws-sdk/client-transcribe';
import { metric } from '../logger.js';

/**
 * Voice-note intake: browser records → presigned POST to a private S3 bucket → Amazon Transcribe batch job
 * (automatic language identification between Hindi and Indian English) → transcript JSON in S3 → the
 * normal Bedrock/rules intake parser. Audio and transcripts are deleted by an S3 lifecycle rule after 1 day.
 */
/** Upper bound for a 30-second voice note (Opus is ~4 KB/s; 2 MB leaves room for other codecs). */
export const MAX_VOICE_BYTES = 2_000_000;

export interface PresignedUpload {
  url: string;
  fields: Record<string, string>;
}

export interface VoiceBackend {
  /** Presigned POST (not PUT) so S3 itself enforces the size limit and content type. */
  presignUpload(key: string, contentType: string, expiresIn: number): Promise<PresignedUpload>;
  startJob(jobName: string, mediaUri: string, format: MediaFormat, outputKey: string): Promise<void>;
  getJob(jobName: string): Promise<{ status: string; languageCode?: string; failureReason?: string; startedAt?: Date; completedAt?: Date }>;
  readText(key: string): Promise<string>;
}

export const AUDIO_TYPES: Record<string, { ext: string; format: MediaFormat }> = {
  'audio/webm': { ext: 'webm', format: 'webm' },
  'audio/ogg': { ext: 'ogg', format: 'ogg' },
  'audio/mp4': { ext: 'mp4', format: 'mp4' },
  'audio/mpeg': { ext: 'mp3', format: 'mp3' },
  'audio/wav': { ext: 'wav', format: 'wav' },
};

export function awsVoiceBackend(bucket: string): VoiceBackend {
  const s3 = new S3Client({ maxAttempts: 3 });
  const tx = new TranscribeClient({ maxAttempts: 3 });
  return {
    presignUpload: (key, contentType, expiresIn) =>
      createPresignedPost(s3, {
        Bucket: bucket,
        Key: key,
        Fields: { 'Content-Type': contentType },
        Conditions: [
          ['content-length-range', 1_000, MAX_VOICE_BYTES],
          ['eq', '$Content-Type', contentType],
        ],
        Expires: expiresIn,
      }),
    async startJob(jobName, mediaUri, format, outputKey) {
      try {
        await tx.send(
          new StartTranscriptionJobCommand({
            TranscriptionJobName: jobName,
            Media: { MediaFileUri: mediaUri },
            MediaFormat: format,
            IdentifyLanguage: true,
            LanguageOptions: ['hi-IN', 'en-IN'],
            OutputBucketName: bucket,
            OutputKey: outputKey,
          }),
        );
      } catch (e) {
        // Same job name = same voice note: a retried "transcribe" call is idempotent.
        if (!(e instanceof ConflictException)) throw e;
      }
    },
    async getJob(jobName) {
      const res = await tx.send(new GetTranscriptionJobCommand({ TranscriptionJobName: jobName }));
      const j = res.TranscriptionJob;
      return {
        status: j?.TranscriptionJobStatus ?? 'UNKNOWN',
        languageCode: j?.LanguageCode,
        failureReason: j?.FailureReason,
        startedAt: j?.StartTime,
        completedAt: j?.CompletionTime,
      };
    },
    async readText(key) {
      const res = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
      return (await res.Body?.transformToString('utf-8')) ?? '';
    },
  };
}

/** Voice note ids look like `<uuid>-<ext>` so every later step knows the media format without a lookup. */
export const VOICE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}-(webm|ogg|mp4|mp3|wav)$/;

export const voiceKeys = (id: string) => {
  const ext = id.slice(id.lastIndexOf('-') + 1);
  return {
    ext,
    format: (Object.values(AUDIO_TYPES).find((t) => t.ext === ext)?.format ?? 'webm') as MediaFormat,
    audio: `voice/${id}.${ext}`,
    transcript: `transcripts/${id}.json`,
    job: `alaav-${id}`,
  };
};

export function extractTranscript(json: string): string {
  const doc = JSON.parse(json) as { results?: { transcripts?: { transcript?: string }[] } };
  return (doc.results?.transcripts ?? []).map((t) => t.transcript ?? '').join(' ').trim();
}

export type VoiceStatus =
  | { status: 'processing' }
  | { status: 'failed'; reason: string }
  | { status: 'done'; transcript: string; languageCode?: string; seconds?: number };

export async function voiceStatus(backend: VoiceBackend, id: string): Promise<VoiceStatus> {
  const k = voiceKeys(id);
  const job = await backend.getJob(k.job);
  if (job.status === 'FAILED') {
    metric('VoiceTranscriptionFailed', 1);
    return { status: 'failed', reason: job.failureReason ?? 'Transcription failed' };
  }
  if (job.status !== 'COMPLETED') return { status: 'processing' };
  const transcript = extractTranscript(await backend.readText(k.transcript));
  const seconds =
    job.startedAt && job.completedAt ? Math.round((job.completedAt.getTime() - job.startedAt.getTime()) / 100) / 10 : undefined;
  if (seconds !== undefined) metric('VoiceTranscriptionMs', seconds * 1000, 'Milliseconds');
  return { status: 'done', transcript, languageCode: job.languageCode, seconds };
}
