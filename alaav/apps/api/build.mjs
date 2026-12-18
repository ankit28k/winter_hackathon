// Bundles the Lambda handlers into a single ESM file for AWS SAM (CodeUri: apps/api/dist).
// The AWS SDK is bundled too, so the deployed code runs exactly the versions we tested.
import { build } from 'esbuild';
import { rmSync, writeFileSync } from 'node:fs';

rmSync('dist', { recursive: true, force: true });
await build({
  entryPoints: ['src/lambda.ts'],
  outfile: 'dist/lambda.mjs',
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  minify: true,
  sourcemap: true,
  legalComments: 'none',
  banner: { js: "import { createRequire } from 'module'; const require = createRequire(import.meta.url);" },
});
writeFileSync('dist/package.json', JSON.stringify({ type: 'module' }));
console.log('Built dist/lambda.mjs');
