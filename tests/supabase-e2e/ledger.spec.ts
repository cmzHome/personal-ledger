import { expect, test, type Page } from '@playwright/test';
import { today, type ITrade } from '../../shared/ledger';

const origin = 'http://127.0.0.1:28648';
async function login(page: Page, email = 'owner@example.com') {
  await page.goto('/trades');
  await page.getByLabel('邮箱', { exact: true }).fill(email);
  await page.getByLabel('密码', { exact: true }).fill('test-password');
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await expect(page.getByRole('heading', { name: '每件货，从收到卖。' })).toBeVisible();
}
test('未登录私有 API 被拒绝，密码错误不展示账本', async ({ page, request }) => {
  expect((await request.get('/api/ledger')).status()).toBe(401);
  expect((await request.get('/api/index?ledgerPath=ledger')).status()).toBe(401);
  await page.goto('/trades');
  await page.getByLabel('邮箱', { exact: true }).fill('owner@example.com');
  await page.getByLabel('密码', { exact: true }).fill('wrong-password');
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('邮箱或密码错误');
  await expect(page.getByRole('button', { name: '新增货品', exact: true })).not.toBeVisible();
});
test('真实 SQL CRUD、刷新持久化、同账号手机同步和不同用户隔离', async ({ page, browser }) => {
  await login(page);
  await page.getByRole('button', { name: '新增货品', exact: true }).click();
  const form = page.getByRole('dialog');
  await form.getByLabel('货品名称', { exact: true }).fill('Supabase验收货品');
  await form.getByLabel('品类', { exact: true }).fill('测试');
  await form.getByLabel('收货价（元）', { exact: true }).fill('100');
  await form.getByLabel('进货邮费（元）', { exact: true }).fill('10');
  await form.getByRole('checkbox').check();
  await form.getByLabel('出货日期', { exact: true }).fill(today());
  await form.getByLabel('售价（元）', { exact: true }).fill('150');
  await form.getByLabel('出货邮费（元）', { exact: true }).fill('10');
  await form.getByRole('button', { name: '保存进销记录', exact: true }).click();
  await expect(form).not.toBeVisible();
  const row = page.getByRole('row').filter({ hasText: 'Supabase验收货品' });
  await expect(row).toContainText('¥30.00');
  await page.reload(); await expect(row).toContainText('¥30.00');
  expect((await page.request.get('/api/trades')).status()).toBe(200);
  const phone = await browser.newContext({ viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true, baseURL: origin });
  const stranger = await browser.newContext({ baseURL: origin });
  try {
    const mobile = await phone.newPage(); await login(mobile);
    await expect(mobile.getByText('Supabase验收货品', { exact: true })).toBeVisible();
    expect(await mobile.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    const other = await stranger.newPage(); await login(other, 'other@example.com');
    await expect(other.getByText('Supabase验收货品', { exact: true })).not.toBeVisible();
    const snapshot = await (await other.request.get('/api/ledger')).json();
    expect(snapshot.data.trades).toEqual([]);
    await mobile.getByRole('button', { name: '编辑Supabase验收货品', exact: true }).click();
    await mobile.getByRole('dialog').getByLabel('备注', { exact: true }).fill('手机修改');
    await mobile.getByRole('button', { name: '保存进销记录', exact: true }).click();
    await expect(mobile.getByRole('dialog')).not.toBeVisible();
    await page.reload();
    const updated = await (await page.request.get('/api/ledger')).json();
    expect(updated.data.trades[0].note).toBe('手机修改');
  } finally { await phone.close(); await stranger.close(); }
});
test('幂等、旧版本冲突、删除恢复、导入预检与 SQL 汇总', async ({ page }) => {
  await login(page);
  const snapshot = await (await page.request.get('/api/ledger')).json();
  const current = snapshot.data.trades.find((row: ITrade) => row.name === 'Supabase验收货品') as ITrade;
  expect(current).toBeTruthy();
  const headers = { Origin: origin };
  const duplicate = await page.request.post('/api/trades', { headers, data: { ...current, version: 1 } });
  expect(duplicate.status()).toBe(201);
  expect((await (await page.request.get('/api/revision')).json()).revision).toBe(snapshot.revision);
  const changed = await page.request.patch(`/api/trades/${current.id}`, { headers, data: { ...current, note: '新的版本' } });
  expect(changed.ok()).toBe(true);
  expect((await page.request.patch(`/api/trades/${current.id}`, { headers, data: current })).status()).toBe(409);
  const next = await changed.json();
  const removed = await page.request.delete(`/api/trades/${current.id}`, { headers, data: { version: next.version } });
  expect(removed.ok()).toBe(true);
  const archived = await removed.json();
  const backup = await (await page.request.get('/api/export')).json();
  expect(backup.deletedTrades).toHaveLength(1);
  const preflight = await page.request.post('/api/import?dryRun=1', { headers, data: backup });
  expect(await preflight.json()).toMatchObject({ trades: 0, skipped: 1, applied: false });
  expect((await page.request.post(`/api/trades/${current.id}/restore`, { headers, data: { version: archived.version } })).ok()).toBe(true);
  const summary = await (await page.request.get(`/api/summary?start=${today()}&end=${today()}`)).json();
  expect(summary.totalProfit).toBe(3000);
  await page.goto('/');
  await expect(page.getByRole('heading', { name: '这段时间，生意怎么样？' })).toBeVisible();
});
test('深层路由与刷新正常，退出登录清除私有页面和 Cookie', async ({ page }) => {
  await login(page);
  await page.goto('/prices'); await page.reload();
  await expect(page.getByRole('heading', { name: '好价格，留一份参考。' })).toBeVisible();
  const cookies = await page.context().cookies();
  expect(cookies.filter(cookie => cookie.name.startsWith('ledger_')).every(cookie => cookie.httpOnly)).toBe(true);
  await page.getByRole('button', { name: '退出登录', exact: true }).click();
  await expect(page.getByRole('button', { name: '登录', exact: true })).toBeVisible();
  expect((await page.request.get('/api/ledger')).status()).toBe(401);
  expect((await page.context().cookies()).filter(cookie => cookie.name.startsWith('ledger_'))).toEqual([]);
});
