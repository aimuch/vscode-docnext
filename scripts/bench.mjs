// Builds and runs the performance benchmark (test/bench/run.ts). Usage: npm run bench
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outfile = join(root, 'out', 'bench.cjs');
await esbuild.build({
  entryPoints: [join(root, 'test/bench/run.ts')],
  outfile,
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  logLevel: 'warning',
});
execFileSync(process.execPath, [outfile], { stdio: 'inherit' });
