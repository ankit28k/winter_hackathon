import { useEffect, useRef, useState } from 'react';
import { api, type ParsedIntake } from '../api';

type State =
  | { kind: 'idle' }
  | { kind: 'recording'; seconds: number }
  | { kind: 'uploading' }
  | { kind: 'transcribing'; seconds: number }
  | { kind: 'reading' }
  | { kind: 'error'; message: string };

const STEPS = [
  { kind: 'uploading', label: 'Upload to S3' },
  { kind: 'transcribing', label: 'Transcribe speech (Amazon Transcribe)' },
  { kind: 'reading', label: 'Build the triage card (Amazon Bedrock)' },
] as const;

const MAX_SECONDS = 30;
const LANGUAGE: Record<string, string> = { 'hi-IN': 'Hindi', 'en-IN': 'Indian English' };

function pickMime(): string {
  const options = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'];
  return options.find((m) => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(m)) ?? '';
}

/**
 * Record a field team's voice note → presigned S3 upload → Amazon Transcribe (Hindi / Indian English,
 * detected automatically) → the same intake parser as typed reports.
 */
export function VoiceNote({
  enabled,
  onResult,
}: {
  enabled: boolean;
  onResult: (transcript: string, intake: ParsedIntake, note: string) => void;
}) {
  const [state, setState] = useState<State>({ kind: 'idle' });
  const recorder = useRef<MediaRecorder | null>(null);
  const chunks = useRef<Blob[]>([]);
  const timer = useRef<number>();
  const cancelled = useRef(false);

  useEffect(() => {
    // Reset on (re)mount: React StrictMode mounts, unmounts and remounts in development.
    cancelled.current = false;
    return () => {
      cancelled.current = true;
      window.clearInterval(timer.current);
      recorder.current?.stream.getTracks().forEach((t) => t.stop());
    };
  }, []);

  const supported = typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia && pickMime() !== '';

  const start = async () => {
    let stream: MediaStream | undefined;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (cancelled.current) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      const rec = new MediaRecorder(stream, { mimeType: pickMime() });
      chunks.current = [];
      rec.ondataavailable = (e) => e.data.size && chunks.current.push(e.data);
      rec.onstop = () => {
        rec.stream.getTracks().forEach((t) => t.stop());
        if (!cancelled.current) void send(new Blob(chunks.current, { type: rec.mimeType }));
      };
      recorder.current = rec;
      rec.start();
      let s = 0;
      setState({ kind: 'recording', seconds: 0 });
      timer.current = window.setInterval(() => {
        s++;
        setState({ kind: 'recording', seconds: s });
        if (s >= MAX_SECONDS) stop();
      }, 1000);
    } catch {
      stream?.getTracks().forEach((track) => track.stop());
      setState({ kind: 'error', message: 'Microphone unavailable. Allow it in the browser’s site settings, or type the report.' });
    }
  };

  const stop = () => {
    window.clearInterval(timer.current);
    if (recorder.current?.state === 'recording') recorder.current.stop();
  };

  const send = async (blob: Blob) => {
    if (blob.size < 1000) {
      setState({ kind: 'error', message: 'That recording was too short. Hold the button a little longer.' });
      return;
    }
    try {
      setState({ kind: 'uploading' });
      const up = await api.voiceUpload(blob.type);
      if (cancelled.current) return;
      if (blob.size > up.maxBytes) throw new Error('That recording is too large. Keep voice notes under 30 seconds.');
      // Presigned POST: S3 checks the size range and content type itself, so the URL can't be reused for big files.
      const form = new FormData();
      Object.entries(up.upload.fields).forEach(([k, v]) => form.append(k, v));
      form.append('file', blob);
      const post = await fetch(up.upload.url, { method: 'POST', body: form });
      if (cancelled.current) return;
      if (!post.ok) throw new Error(`Upload failed (${post.status}). Try again.`);
      await api.voiceTranscribe(up.id);
      const t0 = Date.now();
      for (;;) {
        if (cancelled.current) return;
        const secs = Math.round((Date.now() - t0) / 1000);
        setState({ kind: 'transcribing', seconds: secs });
        if (secs > 120) throw new Error('Transcription is taking too long. Type the report instead.');
        await new Promise((r) => setTimeout(r, 2000));
        if (cancelled.current) return;
        const res = await api.voiceStatus(up.id);
        if (cancelled.current) return;
        if (res.status === 'failed') throw new Error(res.reason);
        if (res.status === 'done') {
          setState({ kind: 'reading' });
          const intake = await api.parse(res.transcript);
          if (cancelled.current) return;
          const lang = res.languageCode ? LANGUAGE[res.languageCode] ?? res.languageCode : 'detected language';
          onResult(res.transcript, intake, `Transcribed by Amazon Transcribe (${lang})${res.seconds ? ` in ${res.seconds} s` : ''}.`);
          setState({ kind: 'idle' });
          return;
        }
      }
    } catch (e) {
      setState({ kind: 'error', message: (e as Error).message });
    }
  };

  const busy = state.kind === 'uploading' || state.kind === 'transcribing' || state.kind === 'reading';

  if (!enabled || !supported) {
    return (
      <p className="fine voice-off">
        {enabled ? 'This browser can’t record audio. Type the report instead.' : 'Voice notes work on the AWS deployment (Amazon Transcribe).'}
      </p>
    );
  }

  return (
    <div className="voice">
      {state.kind === 'recording' ? (
        <button className="btn rec" onClick={stop} aria-live="polite">
          <span className="rec-dot" aria-hidden="true" /> Stop and send ({MAX_SECONDS - state.seconds} s left)
        </button>
      ) : busy ? (
        <ol className="voice-steps" aria-live="polite">
          {STEPS.map((step, i) => {
            const at = STEPS.findIndex((x) => x.kind === state.kind);
            const status = i < at ? 'done' : i === at ? 'now' : 'todo';
            return (
              <li key={step.kind} className={status}>
                {step.label}
                {status === 'now' && state.kind === 'transcribing' ? ` (${state.seconds} s, usually 10–30 s)` : ''}
                {status === 'done' ? ', done' : status === 'now' ? '…' : ''}
              </li>
            );
          })}
        </ol>
      ) : (
        <button className="btn" onClick={() => void start()}>
          Record voice note
        </button>
      )}
      {state.kind === 'error' && (
        <p className="fine err" role="alert">
          {state.message}
        </p>
      )}
    </div>
  );
}
