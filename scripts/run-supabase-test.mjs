import { build } from 'esbuild';
import { spawn } from 'node:child_process';

await build({ entryPoints: ['tests/support/supabase-server.ts'], outfile: 'dist/test/supabase-server.mjs', bundle: true, packages: 'external', platform: 'node', format: 'esm', target: 'node22' });
const child = spawn(process.execPath, ['dist/test/supabase-server.mjs'], { stdio: 'inherit', env: { ...process.env, NODE_ENV: 'test' } });
child.on('exit', code => { process.exitCode = code ?? 1; });
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
