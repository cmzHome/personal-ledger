import { describe, expect, it } from 'vitest';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createServer as createViteServer } from 'vite';
import { handleRequest, MAX_BODY_BYTES } from '../server/router';
import { readConfig, type ServerEnv } from '../server/config';
import { handleNodeRequest } from '../server/node';
import { today, shift } from '../shared/ledger';

const ownerId = '11111111-1111-4111-8111-111111111111';
const env: ServerEnv = { SUPABASE_URL: 'https://project.supabase.co', SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test', ALLOWED_EMAILS: 'owner@example.com', VERCEL_PROJECT_PRODUCTION_URL: 'ledger.example.com' };
const trade = () => ({ id: 'test', name: '测试货品', category: '测试', note: '', version: 1, deletedAt: null, boughtAt: shift(today(), -1), buyCents: 10000, inShipCents: 1000, soldAt: today(), sellCents: 15000, outShipCents: 1000 });
function fixture() {
  const state = { email: 'owner@example.com', confirmed: true, expired: false, refreshFail: false, providerFail: false, rpcCode: '', calls: [] as { path: string; token: string | null; body: any }[] };
  const fetcher: typeof fetch = async (input, init) => {
    if (state.providerFail) throw new Error('network');
    const url = new URL(String(input)); const headers = new Headers(init?.headers);
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    state.calls.push({ path: url.pathname, token: headers.get('Authorization'), body });
    const json = (value: unknown, status = 200) => Response.json(value, { status });
    if (url.pathname === '/auth/v1/token') {
      if (state.refreshFail || body?.password === 'bad') return json({ error: 'invalid_grant' }, 400);
      return json({ access_token: 'fresh-access', refresh_token: 'fresh-refresh', expires_in: 3600 });
    }
    if (url.pathname === '/auth/v1/user') {
      if (state.expired && headers.get('Authorization') === 'Bearer expired-access') return json({ error: 'expired' }, 401);
      return json({ id: ownerId, email: state.email, email_confirmed_at: state.confirmed ? '2026-01-01T00:00:00Z' : null });
    }
    if (url.pathname === '/auth/v1/logout') return new Response(null, { status: 204 });
    if (url.pathname === '/rest/v1/rpc/ledger_request') {
      if (state.rpcCode) return json({ code: state.rpcCode }, 400);
      if (body.p_action === 'create' || body.p_action === 'edit') return json(body.p_body);
      if (body.p_action === 'revision') return json({ revision: 0 });
      if (body.p_action === 'snapshot') return json({ revision: 0, mode: 'cloud', data: { version: 1, guides: [], trades: [] }, deletedGuides: [], deletedTrades: [] });
      return json({ rows: [], total: 0, page: body.p_query.page, pageSize: 50 });
    }
    return json({ error: 'not found' }, 404);
  };
  const call = (path: string, method = 'GET', body?: unknown, headers: Record<string, string> = {}) => handleRequest(new Request(`https://ledger.example.com${path}`, {
    method, headers: { Origin: 'https://ledger.example.com', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers }, body: body === undefined ? undefined : JSON.stringify(body),
  }), env, fetcher);
  return { state, fetcher, call };
}

describe('Vercel Supabase 配置、身份和接口', () => {
  it('缺配置拒绝服务，没有匿名空账本兜底', async () => {
    expect((await handleRequest(new Request('https://ledger.example.com/api/auth/session'), {})).status).toBe(503);
  });
  it('拒绝服务端密钥和不安全的 Supabase 地址', () => {
    expect(() => readConfig({ ...env, SUPABASE_PUBLISHABLE_KEY: 'sb_secret_never-use-in-this-app' })).toThrow();
    expect(() => readConfig({ ...env, SUPABASE_URL: 'http://project.supabase.co' })).toThrow();
  });
  it('未登录会话可显示登录页，私有 API 返回401', async () => {
    const { call, state } = fixture();
    expect(await (await call('/api/auth/session')).json()).toEqual({ user: null });
    expect((await call('/api/ledger')).status).toBe(401);
    expect(state.calls).toHaveLength(0);
  });
  it('登录仅返回身份，凭据保存在 Secure HttpOnly Cookie', async () => {
    const { call } = fixture();
    const response = await call('/api/auth/login', 'POST', { email: 'owner@example.com', password: 'test-password' });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ user: { id: ownerId, email: 'owner@example.com' } });
    expect(response.headers.getSetCookie()).toHaveLength(2);
    for (const cookie of response.headers.getSetCookie()) {
      expect(cookie).toContain('HttpOnly'); expect(cookie).toContain('Secure'); expect(cookie).toContain('SameSite=Lax'); expect(cookie).toContain('Path=/api');
    }
  });
  it('错误密码不会下发登录凭据', async () => {
    const { call } = fixture();
    const response = await call('/api/auth/login', 'POST', { email: 'owner@example.com', password: 'bad' });
    expect(response.status).toBe(401);
    expect(response.headers.getSetCookie().every(value => value.includes('Max-Age=0'))).toBe(true);
  });
  it('非白名单和未确认邮箱都不能访问', async () => {
    const { call, state } = fixture();
    expect((await call('/api/auth/login', 'POST', { email: 'other@example.com', password: 'test' })).status).toBe(403);
    expect(state.calls).toHaveLength(0);
    state.email = 'other@example.com';
    expect((await call('/api/ledger', 'GET', undefined, { Cookie: 'ledger_access=some-token' })).status).toBe(403);
    state.email = 'owner@example.com'; state.confirmed = false;
    expect((await call('/api/ledger', 'GET', undefined, { Cookie: 'ledger_access=some-token' })).status).toBe(403);
  });
  it('过期 access token 使用刷新凭据，并验证新的用户身份', async () => {
    const { call, state } = fixture(); state.expired = true;
    const response = await call('/api/ledger', 'GET', undefined, { Cookie: 'ledger_access=expired-access; ledger_refresh=refresh-token' });
    expect(response.status).toBe(200);
    expect(response.headers.getSetCookie()).toHaveLength(2);
    expect(state.calls.at(-1)?.token).toBe('Bearer fresh-access');
  });
  it('刷新失败清空 Cookie，不展示旧数据', async () => {
    const { call, state } = fixture(); state.expired = true; state.refreshFail = true;
    const response = await call('/api/ledger', 'GET', undefined, { Cookie: 'ledger_access=expired-access; ledger_refresh=invalid-refresh' });
    expect(response.status).toBe(401);
    expect(response.headers.getSetCookie().every(value => value.includes('Max-Age=0'))).toBe(true);
  });
  it('登录、注销、业务写入均拒绝跨站请求', async () => {
    const { call, state } = fixture();
    for (const path of ['/api/auth/login', '/api/auth/logout', '/api/trades']) {
      expect((await call(path, 'POST', {}, { Origin: 'https://evil.example' })).status).toBe(403);
      expect((await call(path, 'POST', {}, { 'Sec-Fetch-Site': 'cross-site' })).status).toBe(403);
    }
    expect(state.calls).toHaveLength(0);
  });
  it('Vercel 系统生产域名可用于首次部署，预览写入不绕过生产 Origin', async () => {
    const { fetcher } = fixture();
    const config = { ...env, VERCEL: '1' };
    const body = JSON.stringify({ email: 'owner@example.com', password: 'test' });
    expect((await handleRequest(new Request('https://ledger.example.com/api/auth/login', { method: 'POST', headers: { Origin: 'https://ledger.example.com', 'Content-Type': 'application/json' }, body }), config, fetcher)).status).toBe(200);
    expect((await handleRequest(new Request('https://preview.example.com/api/auth/login', { method: 'POST', headers: { Origin: 'https://preview.example.com', 'Content-Type': 'application/json' }, body }), config, fetcher)).status).toBe(403);
  });
  it('缺少系统域名或自动域名带路径时拒绝写入，不相信浏览器提供的 Origin', async () => {
    const { fetcher } = fixture();
    for (const domain of [undefined, 'ledger.example.com/extra']) {
      const config = { ...env, VERCEL: '1', VERCEL_PROJECT_PRODUCTION_URL: domain };
      const request = new Request('https://ledger.example.com/api/auth/login', { method: 'POST', headers: { Origin: 'https://ledger.example.com', 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'owner@example.com', password: 'test' }) });
      expect((await handleRequest(request, config, fetcher)).status).toBe(503);
    }
  });
  it('合法写入发送用户 JWT，而不是 service_role 或匿名身份', async () => {
    const { call, state } = fixture();
    const response = await call('/api/trades', 'POST', trade(), { Cookie: 'ledger_access=user-token' });
    expect(response.status).toBe(201);
    expect(state.calls.at(-1)).toMatchObject({ token: 'Bearer user-token', body: { p_action: 'create', p_kind: 'trades' } });
  });
  it('无版本编辑、负金额、未知字段和日期倒置被拒绝', async () => {
    const { call } = fixture();
    for (const body of [{ ...trade(), buyCents: -1 }, { ...trade(), user_id: 'spoof' }, { ...trade(), soldAt: shift(today(), -10) }]) {
      expect((await call('/api/trades', 'POST', body, { Cookie: 'ledger_access=user-token' })).status).toBe(400);
    }
    const { version: _version, ...body } = trade();
    expect((await call('/api/trades/test', 'PATCH', body, { Cookie: 'ledger_access=user-token' })).status).toBe(400);
  });
  it('数据库冲突、未初始化和服务失败不会伪装成保存成功', async () => {
    const { call, state } = fixture();
    for (const [code, status] of [['PT409', 409], ['PGRST202', 503], ['23514', 400]]) {
      state.rpcCode = code;
      expect((await call('/api/ledger', 'GET', undefined, { Cookie: 'ledger_access=user-token' })).status).toBe(status);
    }
    state.providerFail = true;
    expect((await call('/api/ledger', 'GET', undefined, { Cookie: 'ledger_access=user-token' })).status).toBe(503);
  });
  it('4MB 请求上限与真实日历校验', async () => {
    const { call } = fixture();
    expect((await call('/api/import', 'POST', {}, { Cookie: 'ledger_access=user-token', 'Content-Length': String(MAX_BODY_BYTES + 1) })).status).toBe(413);
    expect((await call('/api/summary?start=2026-02-30&end=2026-03-01', 'GET', undefined, { Cookie: 'ledger_access=user-token' })).status).toBe(400);
    expect((await call('/api/demo', 'POST', {}, { Cookie: 'ledger_access=user-token' })).status).toBe(404);
  });
  it('注销清空两枚 Cookie', async () => {
    const { call } = fixture();
    const response = await call('/api/auth/logout', 'POST', {}, { Cookie: 'ledger_access=user-token' });
    expect(await response.json()).toEqual({ ok: true });
    expect(response.headers.getSetCookie().every(value => value.includes('Max-Age=0'))).toBe(true);
  });
  it('access Cookie 已过期时，仍刷新并撤销剩余登录会话', async () => {
    const { call, state } = fixture();
    const response = await call('/api/auth/logout', 'POST', {}, { Cookie: 'ledger_refresh=refresh-token' });
    expect(response.status).toBe(200);
    expect(state.calls.map(call => call.path)).toEqual(['/auth/v1/token', '/auth/v1/logout']);
    expect(state.calls.at(-1)?.token).toBe('Bearer fresh-access');
    expect(response.headers.getSetCookie().every(value => value.includes('Max-Age=0'))).toBe(true);
  });
  it('撤销登录请求失败时不能报告退出成功', async () => {
    const { call, state } = fixture(); state.providerFail = true;
    const response = await call('/api/auth/logout', 'POST', {}, { Cookie: 'ledger_access=user-token' });
    expect(response.status).toBe(503);
    expect(await response.json()).not.toHaveProperty('ok');
  });
  it('Vercel Node 适配器保留多枚 Cookie，并正确映射 API 重写路径', async () => {
    const { fetcher } = fixture();
    const config = { ...env, NODE_ENV: 'test' };
    const server = createServer((request, response) => {
      const incoming = request as typeof request & { query: Record<string, string> };
      incoming.query = { ledgerPath: 'auth/session' };
      void handleNodeRequest(incoming, response, config, fetcher);
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    try {
      const address = server.address() as AddressInfo;
      const origin = `http://127.0.0.1:${address.port}`;
      const response = await fetch(`${origin}/api/index`);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ user: null });
      expect(response.headers.get('content-type')).toContain('application/json');
      expect(response.headers.get('cache-control')).toBe('no-store');
      const signedIn = await fetch(`${origin}/api/index?ledgerPath=auth/login`, { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'owner@example.com', password: 'test-password' }) });
      expect(signedIn.status).toBe(200);
      expect(signedIn.headers.getSetCookie()).toHaveLength(2);
    } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
  });
  it('本地 Vite 代理保留 Host，无手动域名配置也能同源登录', async () => {
    const { fetcher } = fixture();
    const backend = createServer((request, response) => { void handleNodeRequest(request, response, { ...env, NODE_ENV: 'test' }, fetcher); });
    await new Promise<void>(resolve => backend.listen(0, '127.0.0.1', resolve));
    const address = backend.address() as AddressInfo;
    const proxy = await createViteServer({ configFile: false, server: { host: '127.0.0.1', port: 0, proxy: { '/api': { target: `http://127.0.0.1:${address.port}`, changeOrigin: false } } }, logLevel: 'silent' });
    try {
      await proxy.listen();
      const origin = `http://127.0.0.1:${(proxy.httpServer!.address() as AddressInfo).port}`;
      const response = await fetch(`${origin}/api/auth/login`, { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'owner@example.com', password: 'test-password' }) });
      expect(response.status).toBe(200);
      expect(await response.json()).toHaveProperty('user.id', ownerId);
    } finally {
      await proxy.close();
      await new Promise<void>(resolve => backend.close(() => resolve()));
    }
  });
});
