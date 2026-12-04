import { beforeAll, beforeEach, afterAll, describe, expect, it } from 'vitest';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { build } from 'esbuild';
import fs from 'node:fs/promises';
import { seed, shift, summary, today, tradeSchema, type ITrade } from '../shared/ledger';

let runtime: Miniflare;
let db: Awaited<ReturnType<Miniflare['getD1Database']>>;
beforeAll(async () => {
  const bundle = await build({ entryPoints: ['worker/index.ts'], bundle: true, write: false, format: 'esm', platform: 'browser' });
  runtime = new Miniflare(convertV4MiniflareOptions({ modules: true, script: bundle.outputFiles[0].text, compatibilityDate: '2026-04-01', bindings: { APP_ENV: 'local' }, d1Databases: { DB: 'ledger-test' }, serviceBindings: { ASSETS: () => new Response('<html>ledger</html>', { headers: { 'Content-Type': 'text/html' } }) } }));
  db = await runtime.getD1Database('DB');
  const schema = (await fs.readFile('schema.sql', 'utf8')).replace(/^--.*$/gm, '').split(';').map(statement => statement.trim()).filter(Boolean);
  await db.batch(schema.map(statement => db.prepare(statement)));
});
beforeEach(async () => { await db.batch([db.prepare('DELETE FROM trades'), db.prepare('DELETE FROM price_guides'), db.prepare('UPDATE ledger_meta SET revision=0 WHERE id=1')]); });
afterAll(async () => { await runtime?.dispose(); });
async function call(path: string, method = 'GET', body?: unknown) {
  return runtime.dispatchFetch(`http://localhost${path}`, { method, headers: { Origin: 'http://127.0.0.1:28647', 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
}
const row = () => tradeSchema.parse({ id: 'test-trade', name: '验收货品', category: '测试', boughtAt: shift(today(), -20), buyCents: 10000, inShipCents: 1000, soldAt: today(), sellCents: 15000, outShipCents: 1000, note: '' });
describe('D1 CRUD 与并发', () => {
  it('重复创建不产生两条记录，内容不同冲突', async () => {
    expect((await call('/api/trades', 'POST', row())).status).toBe(201);
    expect((await (await call('/api/revision')).json()).revision).toBe(1);
    expect((await call('/api/trades', 'POST', row())).status).toBe(201);
    expect((await (await call('/api/revision')).json()).revision).toBe(1);
    expect((await call('/api/trades', 'POST', { ...row(), buyCents: 20000 })).status).toBe(409);
    expect(await db.prepare('SELECT COUNT(*) AS total FROM trades').first('total')).toBe(1);
  });
  it('两个旧版本并发更新只有一个成功', async () => {
    await call('/api/trades', 'POST', row());
    const results = await Promise.all([call('/api/trades/test-trade', 'PATCH', { ...row(), note: '第一台' }), call('/api/trades/test-trade', 'PATCH', { ...row(), note: '第二台' })]);
    expect(results.map(response => response.status).sort()).toEqual([200, 409]);
    expect(await db.prepare('SELECT version FROM trades').first('version')).toBe(2);
    expect((await (await call('/api/revision')).json()).revision).toBe(2);
  });
  it('软删除、冲突检查与恢复', async () => {
    await call('/api/trades', 'POST', row());
    expect((await call('/api/trades/test-trade', 'DELETE', { version: 1 })).status).toBe(200);
    expect((await (await call('/api/ledger')).json()).data.trades).toHaveLength(0);
    expect((await call('/api/trades/test-trade/restore', 'POST', { version: 1 })).status).toBe(409);
    expect((await call('/api/trades/test-trade/restore', 'POST', { version: 2 })).status).toBe(200);
    expect((await (await call('/api/ledger')).json()).data.trades[0].version).toBe(3);
  });
  it('服务端校验不能绕过', async () => {
    for (const invalid of [{ ...row(), buyCents: -1 }, { ...row(), sellCents: 1.01 }, { ...row(), soldAt: shift(today(), -21) }, { ...row(), boughtAt: '2026-02-30' }, { ...row(), profitCents: 123 }]) expect((await call('/api/trades', 'POST', invalid)).status).toBe(400);
    expect((await runtime.dispatchFetch('http://localhost/api/trades', { method: 'POST', body: JSON.stringify(row()), headers: { 'Content-Type': 'application/json' } })).status).toBe(403);
    await call('/api/trades', 'POST', row());
    const missingVersion: Record<string, unknown> = { ...row() }; delete missingVersion.version;
    expect((await call('/api/trades/test-trade', 'PATCH', missingVersion)).status).toBe(400);
  });
  it('过滤、50条分页与绑定参数', async () => {
    const records = Array.from({ length: 60 }, (_, index) => ({ ...row(), id: `page-${index}`, name: index === 0 ? 'literal%货品' : `货品${index}` }));
    expect((await call('/api/import', 'POST', { version: 1, guides: [], trades: records })).status).toBe(200);
    const first = await (await call('/api/trades')).json(); expect(first.rows).toHaveLength(50); expect(first.total).toBe(60);
    expect((await (await call('/api/trades?page=2')).json()).rows).toHaveLength(10);
    expect((await (await call('/api/trades?q=%25')).json()).rows).toHaveLength(1);
    expect((await (await call('/api/trades?q=%27%20OR%201%3D1')).json()).rows).toHaveLength(0);
    expect((await call('/api/trades?page=201')).status).toBe(400);
  });
});
describe('数据库统计与备份', () => {
  it('SQL统计与共享口径一致，日汇总等于期间汇总', async () => {
    const data = seed(); await call('/api/import', 'POST', data);
    const expected = summary(data.trades, shift(today(), -13), today());
    const result = await (await call(`/api/summary?start=${shift(today(), -13)}&end=${today()}`)).json();
    expect(result.purchase).toBe(expected.purchase); expect(result.revenue).toBe(expected.revenue); expect(result.totalProfit).toBe(expected.totalProfit); expect(result.ranking).toEqual(expected.ranking);
    expect(result.days.reduce((total: number, day: { totalProfit: number }) => total + day.totalProfit, 0)).toBe(expected.totalProfit);
    expect((await call(`/api/summary?start=${today()}&end=2026-01-01`)).status).toBe(400);
  });
  it('未售、零售价和亏损都正确，删除后统计归零', async () => {
    const records: ITrade[] = [row(), { ...row(), id: 'zero', sellCents: 0 }, { ...row(), id: 'stock', boughtAt: today(), soldAt: null, sellCents: null, outShipCents: 0 }];
    await call('/api/import', 'POST', { version: 1, guides: [], trades: records });
    const result = await (await call(`/api/summary?start=${today()}&end=${today()}`)).json();
    expect(result.totalProfit).toBe(-9000); expect(result.purchase).toBe(11000); expect(result.outgoingCount).toBe(2);
    await call('/api/trades/test-trade', 'DELETE', { version: 1 }); await call('/api/trades/zero', 'DELETE', { version: 1 });
    expect((await (await call(`/api/summary?start=${today()}&end=${today()}`)).json()).totalProfit).toBe(0);
  });
  it('预检不写入，冲突整批拒绝，重复导入跳过', async () => {
    const backup = { version: 1, guides: [], trades: [row()] };
    expect((await (await call('/api/import?dryRun=1', 'POST', backup)).json()).trades).toBe(1);
    expect(await db.prepare('SELECT COUNT(*) AS total FROM trades').first('total')).toBe(0);
    await call('/api/import', 'POST', backup);
    expect((await (await call('/api/import', 'POST', backup)).json()).skipped).toBe(1);
    expect((await call('/api/import', 'POST', { ...backup, trades: [{ ...row(), id: 'new' }, { ...row(), name: '冲突内容' }] })).status).toBe(409);
    expect(await db.prepare('SELECT COUNT(*) AS total FROM trades').first('total')).toBe(1);
  });
  it('完整备份含回收站，并能恢复到空数据库', async () => {
    await call('/api/import', 'POST', seed()); await call('/api/trades/t1', 'DELETE', { version: 1 });
    const backup = await (await call('/api/export')).json();
    expect(backup.deletedTrades).toHaveLength(1);
    await db.batch([db.prepare('DELETE FROM trades'), db.prepare('DELETE FROM price_guides'), db.prepare('UPDATE ledger_meta SET revision=revision+1 WHERE id=1')]);
    expect((await call('/api/import', 'POST', backup)).status).toBe(200);
    const restored = await (await call('/api/export')).json();
    expect(restored.trades.map((record: ITrade) => record.id).sort()).toEqual(backup.trades.map((record: ITrade) => record.id).sort());
    expect(restored.trades.reduce((total: number, record: ITrade) => total + record.buyCents, 0)).toBe(backup.trades.reduce((total: number, record: ITrade) => total + record.buyCents, 0));
    expect(restored.deletedTrades[0].id).toBe('t1');
    expect(restored.trades).toEqual(backup.trades); expect(restored.guides).toEqual(backup.guides); expect(restored.deletedTrades).toEqual(backup.deletedTrades);
  });
  it('响应保护和未知接口', async () => {
    const response = await call('/api/ledger'); expect(response.headers.get('Cache-Control')).toBe('no-store'); expect(response.headers.get('X-Frame-Options')).toBe('DENY');
    expect((await call('/api/unknown')).status).toBe(404);
    expect((await call('/trades')).status).toBe(200);
    for (const path of ['/', '/assets/index.js', '/api/ledger']) expect((await runtime.dispatchFetch(`https://public.example${path}`)).status).toBe(403);
    expect((await (await call('/api/revision')).json()).revision).toBe(0);
  });
});
