/**
 * Local development server: same router as Lambda, in-memory store (or DynamoDB if the table env vars
 * are set), demo data seeded on start, and the expiry sweeper running every 30 s.
 *   npm run dev:api   →  http://localhost:8787
 */
import { createServer } from 'node:http';
import { buildRouter, defaultDeps, handle } from './app.js';
import { resetDemo } from './services/demo.js';
import { sweepExpiredHolds } from './services/dispatch.js';

const PORT = Number(process.env.PORT ?? 8787);
const deps = defaultDeps();
const router = buildRouter(deps);

const server = createServer(async (req, res) => {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'access-control-allow-origin': deps.config.allowedOrigin,
      'access-control-allow-methods': 'GET,POST,DELETE,OPTIONS',
      'access-control-allow-headers': 'content-type,idempotency-key',
      'access-control-max-age': '600',
    });
    res.end();
    return;
  }
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const url = new URL(req.url ?? '/', `http://localhost:${PORT}`);
  const out = await handle(
    router,
    {
      method: req.method ?? 'GET',
      path: url.pathname.replace(/^\/api(?=\/)/, ''),
      headers: Object.fromEntries(Object.entries(req.headers).map(([k, v]) => [k, Array.isArray(v) ? v[0] : v])),
      query: Object.fromEntries(url.searchParams),
      body: chunks.length ? Buffer.concat(chunks).toString('utf8') : null,
    },
    deps.config,
  );
  res.writeHead(out.status, out.headers);
  res.end(JSON.stringify(out.body));
});

const seeded = await resetDemo(deps.store, deps.now(), await deps.weather());
setInterval(() => void sweepExpiredHolds(deps.store, deps.now()), 30_000).unref();
server.listen(PORT, () =>
  console.log(`Alaav API on http://localhost:${PORT} (seeded ${JSON.stringify(seeded)}${process.env.ALAAV_NOW ? `, clock pinned to ${process.env.ALAAV_NOW}` : ''})`),
);
