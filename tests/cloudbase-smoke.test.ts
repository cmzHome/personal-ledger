import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { readFile } from 'node:fs/promises';

const requireModule = createRequire(import.meta.url);
const { createSmokeServer } = requireModule('../cloudbase-smoke/function/server.cjs') as { createSmokeServer: () => Server };
let server: Server;
let origin: string;
beforeAll(async () => {
  server = createSmokeServer();
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
});

describe('CloudBase 无敏感数据连通性测试', () => {
  it('GET 返回有限的公开字段，不包含数据库或用户信息', async () => {
    const response = await fetch(origin);
    expect(response.status).toBe(200);
    const data = await response.json();
    expect(Object.keys(data).sort()).toEqual(['nonce', 'ok', 'serverTime', 'service', 'version']);
    expect(data).toMatchObject({ service: 'ledger-cloudbase-smoke', version: 1, ok: true, nonce: null });
    expect(Number.isFinite(Date.parse(data.serverTime))).toBe(true);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('access-control-allow-origin')).toBe('*');
    expect(response.headers.has('access-control-allow-credentials')).toBe(false);
  });
  it('保留网关路径与参数，回显随机探针而不是缓存结果', async () => {
    const nonce = 'a1234567890123456789012345678901';
    const response = await fetch(`${origin}/v1/functions/ledger-smoke?webfn=true&nonce=${nonce}`);
    expect((await response.json()).nonce).toBe(nonce);
  });
  it.each(['POST', 'PUT', 'PATCH', 'DELETE'])('%s 不允许写入', async method => {
    const response = await fetch(origin, { method });
    expect(response.status).toBe(405);
  });
  it('无效探针被拒绝', async () => {
    expect((await fetch(`${origin}/?nonce=bad`)).status).toBe(400);
  });
  it('预检和 HEAD 没有响应体', async () => {
    for (const method of ['OPTIONS', 'HEAD']) {
      const response = await fetch(origin, { method });
      expect(response.status).toBe(method === 'OPTIONS' ? 204 : 200);
      expect(await response.text()).toBe('');
    }
  });
  it('前端探针匹配协议，内联脚本语法有效', async () => {
    const html = await readFile(new URL('../cloudbase-smoke/frontend/index.html', import.meta.url), 'utf8');
    const probe = JSON.parse(await readFile(new URL('../cloudbase-smoke/frontend/probe.json', import.meta.url), 'utf8'));
    expect(probe).toEqual({ service: 'ledger-cloudbase-smoke', kind: 'static', version: 1 });
    expect(html).toContain('不包含账务数据');
    const script = html.match(/<script>([\s\S]*?)<\/script>/)?.[1];
    expect(script).toBeTruthy();
    expect(() => new Function(script!)).not.toThrow();
  });
});
