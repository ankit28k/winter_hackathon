/**
 * Structured JSON logging + CloudWatch Embedded Metric Format (EMF).
 * Lambda ships stdout to CloudWatch Logs; lines carrying an `_aws` block are turned into custom
 * metrics automatically — no PutMetricData calls, no extra latency.
 */
const NAMESPACE = 'Alaav';
const quiet = process.env.ALAAV_QUIET_LOGS === 'true';

export function log(level: 'info' | 'warn' | 'error', msg: string, fields: Record<string, unknown> = {}) {
  if (quiet) return;
  console.log(JSON.stringify({ level, msg, ts: new Date().toISOString(), ...fields }));
}

export function metric(name: string, value: number, unit: 'Count' | 'Milliseconds' = 'Count', dims: Record<string, string> = {}) {
  if (quiet) return;
  const dimKeys = Object.keys(dims);
  console.log(
    JSON.stringify({
      _aws: {
        Timestamp: Date.now(),
        CloudWatchMetrics: [{ Namespace: NAMESPACE, Dimensions: [dimKeys], Metrics: [{ Name: name, Unit: unit }] }],
      },
      ...dims,
      [name]: value,
    }),
  );
}
