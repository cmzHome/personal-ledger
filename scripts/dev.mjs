import { spawn, spawnSync } from 'node:child_process';
const env = { ...process.env, WRANGLER_SEND_METRICS: 'false' };
for (const task of ['build:standalone', 'db:migrate:local']) {
  const args = ['run', task];
  if (task === 'db:migrate:local' && env.LEDGER_PERSIST_PATH) args.push('--', '--persist-to', env.LEDGER_PERSIST_PATH);
  const result = spawnSync('npm', args, { env, stdio: 'inherit' });
  if (result.status !== 0) process.exit(result.status ?? 1);
}
const processes = ['dev:api', 'dev:frontend'].map(task => {
  const args = ['run', task];
  if (task === 'dev:api' && env.LEDGER_PERSIST_PATH) args.push('--', '--persist-to', env.LEDGER_PERSIST_PATH);
  return spawn('npm', args, { env, stdio: 'inherit' });
});
let stopping = false;
function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  for (const child of processes) {
    try { child.kill('SIGTERM'); } catch {}
  }
  process.exitCode = code;
}
for (const child of processes) child.on('exit', code => stop(code ?? 0));
process.on('SIGINT', () => stop());
process.on('SIGTERM', () => stop());
