import { build } from 'esbuild';
import { spawn } from 'node:child_process';

await build({ entryPoints: ['server/dev.ts'], outfile: 'dist/dev/supabase-server.mjs', bundle: true, platform: 'node', format: 'esm', target: 'node22' });
const env = { ...process.env, APP_ORIGIN: 'http://127.0.0.1:28647', NODE_ENV: 'development' };
const children = [
  spawn(process.execPath, ['--env-file-if-exists=.env.local', 'dist/dev/supabase-server.mjs'], { env, stdio: 'inherit' }),
  spawn('npm', ['run', 'dev:frontend'], { env, stdio: 'inherit' }),
];
let stopping = false;
function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  for (const child of children) child.kill('SIGTERM');
  process.exitCode = code;
}
for (const child of children) child.on('exit', code => stop(code ?? 0));
process.on('SIGINT', () => stop());
process.on('SIGTERM', () => stop());
