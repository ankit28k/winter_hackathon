import type { APIGatewayProxyEventV2, APIGatewayProxyResultV2, Context, DynamoDBStreamEvent, ScheduledEvent } from 'aws-lambda';
import { PublishCommand, SNSClient } from '@aws-sdk/client-sns';
import { buildRouter, defaultDeps, handle } from './app.js';
import { log } from './logger.js';
import { sweepExpiredHolds } from './services/dispatch.js';
import { handleStreamRecords, type StreamRecord } from './services/notifier.js';

// Created once per execution environment and reused across warm invocations.
const deps = defaultDeps();
const router = buildRouter(deps);

/** API Gateway HTTP API (payload v2) → router. */
export async function api(event: APIGatewayProxyEventV2, context?: Context): Promise<APIGatewayProxyResultV2> {
  const t0 = Date.now();
  const rawBody = event.body ? (event.isBase64Encoded ? Buffer.from(event.body, 'base64').toString('utf8') : event.body) : null;
  const headers = Object.fromEntries(Object.entries(event.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
  const stage = event.requestContext.stage;
  let path = event.rawPath;
  if (stage && stage !== '$default' && path.startsWith(`/${stage}`)) path = path.slice(stage.length + 1) || '/';
  // CloudFront forwards /api/* to this API so the web app is same-origin (no CORS, no hard-coded URL).
  if (path.startsWith('/api/')) path = path.slice(4);
  const res = await handle(
    router,
    {
      method: event.requestContext.http.method,
      path,
      headers,
      query: (event.queryStringParameters ?? {}) as Record<string, string>,
      body: rawBody,
      sourceIp: event.requestContext.http.sourceIp,
    },
    deps.config,
  );
  return {
    statusCode: res.status,
    // Shown in the console's "served by" line so a viewer can see each answer really came from Lambda.
    headers: {
      ...res.headers,
      'x-alaav-runtime': 'aws-lambda',
      'x-alaav-region': process.env.AWS_REGION ?? '',
      'x-alaav-request-id': context?.awsRequestId ?? '',
      'server-timing': `app;dur=${Date.now() - t0}`,
    },
    body: JSON.stringify(res.body),
  };
}

/** EventBridge schedule (every minute): return beds from expired holds and reopen their requests. */
export async function sweeper(_event: ScheduledEvent) {
  const result = await sweepExpiredHolds(deps.store, new Date());
  log('info', 'sweep complete', { ...result });
  return result;
}

let sns: SNSClient | null = null;

/** DynamoDB Streams (Requests table) → caretaker notification via SNS, with per-shelter message attribute. */
export async function notifier(event: DynamoDBStreamEvent) {
  const topicArn = process.env.CARETAKER_TOPIC_ARN;
  if (!topicArn) throw new Error('CARETAKER_TOPIC_ARN not set');
  sns ??= new SNSClient({ maxAttempts: 3 });
  const res = await handleStreamRecords(event.Records as unknown as StreamRecord[], deps.store, async (m) => {
    await sns!.send(
      new PublishCommand({
        TopicArn: topicArn,
        Subject: m.subject,
        Message: m.body,
        // Production: each caretaker's subscription has a filter policy {"shelterId": ["DL001"]}.
        MessageAttributes: { shelterId: { DataType: 'String', StringValue: m.shelterId } },
      }),
    );
  });
  log('info', 'notifier batch', { records: event.Records.length, sent: res.sent, failed: res.batchItemFailures.length });
  return { batchItemFailures: res.batchItemFailures };
}
