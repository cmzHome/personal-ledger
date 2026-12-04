import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { handleNodeRequest } from '../../server/node';

const db = new PGlite();
const users = [
  { id: '11111111-1111-4111-8111-111111111111', email: 'owner@example.com' },
  { id: '22222222-2222-4222-8222-222222222222', email: 'other@example.com' },
];
await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE SCHEMA auth;
  CREATE TABLE auth.users(id uuid PRIMARY KEY,email text,email_confirmed_at timestamptz);
  CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
  GRANT USAGE ON SCHEMA public,auth TO authenticated;
  INSERT INTO auth.users VALUES ('${users[0].id}','${users[0].email}',now()),('${users[1].id}','${users[1].email}',now());`);
await db.exec(await readFile('supabase/setup.sql', 'utf8'));
await db.exec("INSERT INTO ledger_allowed_emails VALUES ('owner@example.com'),('other@example.com')");
const tokens = new Map<string, typeof users[number]>();
const refreshTokens = new Map<string, typeof users[number]>();
const fetcher: typeof fetch = async (input, init) => {
  const url = new URL(String(input));
  const body = init?.body ? JSON.parse(String(init.body)) : {};
  const token = new Headers(init?.headers).get('Authorization')?.replace(/^Bearer /, '') ?? '';
  const user = tokens.get(token);
  if (url.pathname === '/auth/v1/token') {
    const identity = url.searchParams.get('grant_type') === 'refresh_token' ? refreshTokens.get(body.refresh_token)
      : body.password === 'test-password' ? users.find(value => value.email === body.email) : undefined;
    if (!identity) return Response.json({ error: 'invalid_grant' }, { status: 400 });
    const access = crypto.randomUUID(); const refresh = crypto.randomUUID();
    tokens.set(access, identity); refreshTokens.set(refresh, identity);
    return Response.json({ access_token: access, refresh_token: refresh, expires_in: 3600 });
  }
  if (!user) return Response.json({ error: 'not_authenticated' }, { status: 401 });
  if (url.pathname === '/auth/v1/user') return Response.json({ ...user, email_confirmed_at: '2026-01-01T00:00:00Z' });
  if (url.pathname === '/auth/v1/logout') { tokens.delete(token); return new Response(null, { status: 204 }); }
  if (url.pathname === '/rest/v1/rpc/ledger_request') {
    try {
      const data = await db.transaction(async tx => {
        await tx.query("SELECT set_config('request.jwt.claim.sub',$1,true)", [user.id]);
        await tx.exec('SET LOCAL ROLE authenticated');
        const result = await tx.query<{ result: unknown }>('SELECT public.ledger_request($1,$2,$3,$4::jsonb,$5::jsonb) AS result',
          [body.p_action, body.p_kind, body.p_id, body.p_body === null ? null : JSON.stringify(body.p_body), JSON.stringify(body.p_query)]);
        return result.rows[0].result;
      });
      return Response.json(data);
    } catch (error) {
      const code = error instanceof Error && 'code' in error ? String(error.code) : 'unknown';
      return Response.json({ code }, { status: 400 });
    }
  }
  return Response.json({ error: 'unknown_provider_endpoint' }, { status: 404 });
};
const env = { SUPABASE_URL: 'https://test.supabase.co', SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test', ALLOWED_EMAILS: users.map(user => user.email).join(','), APP_ORIGIN: 'http://127.0.0.1:28648', NODE_ENV: 'test' };
const root = resolve('dist/standalone');
const server = createServer((request, response) => {
  const url = new URL(request.url ?? '/', env.APP_ORIGIN);
  if (url.pathname.startsWith('/api/')) { void handleNodeRequest(request, response, env, fetcher); return; }
  void (async () => {
    const asset = resolve(root, `.${decodeURIComponent(url.pathname)}`);
    const path = url.pathname.startsWith('/assets/') && asset.startsWith(`${root}${sep}`) ? asset : resolve(root, 'index.html');
    try {
      const content = await readFile(path);
      response.setHeader('Content-Type', path.endsWith('.js') ? 'application/javascript' : path.endsWith('.css') ? 'text/css' : 'text/html; charset=utf-8');
      response.end(content);
    } catch { response.writeHead(404); response.end('Not found'); }
  })();
});
server.listen(28648, '127.0.0.1');
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => server.close(() => { void db.close().then(() => process.exit(0)); }));
