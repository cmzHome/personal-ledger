import { test, expect } from '@playwright/test';
import { today, shift, type ITrade } from '../../shared/ledger';

test.beforeAll(async ({ request }) => {
  const response = await request.get('/api/ledger');
  const current = await response.json();
  if (!current.data.trades.length && !current.data.guides.length && !current.deletedTrades.length) {
    expect((await request.post('/api/demo', { headers: { Origin: 'http://127.0.0.1:28647' }, data: {} })).ok()).toBe(true);
  }
});
test('三个页面、直接路由刷新与无浏览器错误', async ({ page }) => {
  const failures: string[] = []; page.on('pageerror', error => failures.push(error.message));
  for (const [path, heading] of [['/', '这段时间，生意怎么样？'], ['/trades', '每件货，从收到卖。'], ['/prices', '好价格，留一份参考。']]) {
    await page.goto(path); await expect(page.getByRole('heading', { name: heading })).toBeVisible();
    await page.reload(); await expect(page.getByRole('heading', { name: heading })).toBeVisible();
  }
  expect(failures).toEqual([]);
});
test('新增、校验、刷新持久化、独立手机上下文同步、删除恢复', async ({ page, browser, request }) => {
  const name = `自动验收-${Date.now()}`;
  await page.goto('/trades'); await page.getByRole('button', { name: '新增货品', exact: true }).click();
  const form = page.getByRole('dialog');
  await form.getByLabel('货品名称', { exact: true }).fill(name); await form.getByLabel('品类', { exact: true }).fill('自动验收');
  await form.getByLabel('进货日期', { exact: true }).fill(shift(today(), -1));
  await form.getByLabel('收货价（元）', { exact: true }).fill('100.001');
  await form.getByRole('button', { name: '保存进销记录' }).click(); await expect(form.getByRole('alert')).toContainText('两位小数');
  await form.getByLabel('收货价（元）', { exact: true }).fill('100'); await form.getByLabel('进货邮费（元）', { exact: true }).fill('10');
  await form.getByRole('checkbox').check(); await form.getByLabel('出货日期', { exact: true }).fill(today());
  await form.getByLabel('售价（元）', { exact: true }).fill('150'); await form.getByLabel('出货邮费（元）', { exact: true }).fill('10');
  await expect(form.locator('.preview-profit')).toContainText('¥30.00'); await expect(form.locator('.preview-profit')).toContainText('20.00%');
  await form.getByRole('button', { name: '保存进销记录' }).click(); await expect(form).not.toBeVisible();
  await page.getByLabel('搜索记账记录').fill(name);
  const record = page.getByRole('row').filter({ has: page.getByText(name, { exact: true }) }); await expect(record).toContainText('¥30.00');
  await page.reload(); await page.getByLabel('搜索记账记录').fill(name); await expect(record).toContainText('20.00%');
  const phone = await browser.newContext({ viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true });
  try {
    const mobilePage = await phone.newPage(); await mobilePage.goto('http://127.0.0.1:28647/trades');
    await mobilePage.getByLabel('搜索记账记录').fill(name); await expect(mobilePage.getByText(name, { exact: true })).toBeVisible();
  } finally { await phone.close(); }
  page.once('dialog', dialog => dialog.accept()); await record.getByRole('button', { name: `删除${name}`, exact: true }).click();
  await expect(record).not.toBeVisible(); await page.getByRole('button', { name: '备份与恢复' }).click();
  const tools = page.getByRole('dialog'); const deleted = tools.getByRole('row').filter({ hasText: name });
  await deleted.getByRole('button', { name: '恢复', exact: true }).click(); await expect(deleted).not.toBeVisible();
  await tools.getByRole('button', { name: 'Close', exact: true }).click(); await expect(record).toBeVisible();
  const snapshot = await (await request.get('/api/ledger')).json();
  expect(snapshot.data.trades.filter((row: ITrade) => row.name === name)).toHaveLength(1);
});
test('旧版本编辑冲突不静默覆盖', async ({ page, request }) => {
  const name = `冲突验收-${Date.now()}`;
  const created = await request.post('/api/trades', { headers: { Origin: 'http://127.0.0.1:28647' }, data: { id: crypto.randomUUID(), version: 1, deletedAt: null, name, category: '测试', boughtAt: today(), buyCents: 10000, inShipCents: 0, soldAt: null, sellCents: null, outShipCents: 0, note: '' } });
  const row = await created.json(); await page.goto('/trades'); await page.getByLabel('搜索记账记录').fill(name);
  await page.getByRole('button', { name: `编辑${name}`, exact: true }).click();
  expect((await request.patch(`/api/trades/${row.id}`, { headers: { Origin: 'http://127.0.0.1:28647' }, data: { ...row, note: '其他设备的新备注' } })).ok()).toBe(true);
  await page.getByRole('dialog').getByLabel('备注', { exact: true }).fill('过期编辑'); await page.getByRole('button', { name: '保存进销记录' }).click();
  await expect(page.getByText('记录已被其他页面修改或删除，请刷新后重新操作', { exact: true })).toBeVisible();
  await expect(page.getByRole('dialog')).toBeVisible();
  const snapshot = await (await request.get('/api/ledger')).json(); expect(snapshot.data.trades.find((record: ITrade) => record.id === row.id).note).toBe('其他设备的新备注');
});
test('价格参考 CRUD、搜索与区间校验', async ({ page }) => {
  const name = `价格验收-${Date.now()}`;
  await page.goto('/prices'); await page.getByRole('button', { name: '新增价格参考', exact: true }).click();
  const form = page.getByRole('dialog'); await form.getByLabel('货品名称', { exact: true }).fill(name); await form.getByLabel('品类', { exact: true }).fill('测试');
  await form.getByLabel('最低价（元）', { exact: true }).fill('200'); await form.getByLabel('最高价（元）', { exact: true }).fill('100');
  await form.getByRole('button', { name: '保存价格参考' }).click(); await expect(form.getByRole('alert')).toContainText('最低价');
  await form.getByLabel('最高价（元）', { exact: true }).fill('300'); await form.getByRole('button', { name: '保存价格参考' }).click(); await expect(form).not.toBeVisible();
  await page.getByLabel('搜索价格参考').fill(name); const card = page.locator('.guide-card').filter({ hasText: name }); await expect(card).toContainText('¥300.00');
  await card.getByRole('button', { name: '编辑', exact: true }).click(); await form.getByLabel('最高价（元）', { exact: true }).fill('350'); await form.getByRole('button', { name: '保存价格参考' }).click(); await expect(card).toContainText('¥350.00');
  page.once('dialog', dialog => dialog.accept()); await card.getByRole('button', { name: '删除', exact: true }).click(); await expect(card).not.toBeVisible();
});
test('备份导出、文件预检与重复导入', async ({ page }) => {
  await page.goto('/'); await page.getByRole('button', { name: '备份与恢复' }).click();
  const downloadPromise = page.waitForEvent('download'); await page.getByRole('button', { name: '导出完整备份' }).click();
  const download = await downloadPromise; const stream = await download.createReadStream();
  let text = ''; for await (const chunk of stream!) text += chunk.toString();
  const backup = JSON.parse(text); expect(backup.version).toBe(1); expect(backup.trades.length).toBeGreaterThan(0);
  await page.getByLabel('选择账本备份').setInputFiles({ name: 'ledger.json', mimeType: 'application/json', buffer: Buffer.from(text) });
  await expect(page.getByRole('heading', { name: '导入预检通过' })).toBeVisible(); await expect(page.getByRole('dialog')).toContainText('新增 0 件货品');
  await page.getByRole('button', { name: '确认合并导入' }).click(); await expect(page.getByText('备份已合并导入', { exact: true })).toBeVisible();
});
test('375px手机布局及表单可用', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  for (const path of ['/', '/trades', '/prices']) {
    await page.goto(path); await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  }
  await page.goto('/trades'); await page.getByRole('button', { name: '新增货品', exact: true }).click();
  await expect(page.getByRole('dialog').getByLabel('收货价（元）', { exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});
test('网络写入失败保留表单，不展示保存成功', async ({ page }) => {
  await page.goto('/trades'); await page.getByRole('button', { name: '新增货品', exact: true }).click();
  const form = page.getByRole('dialog'); await form.getByLabel('货品名称', { exact: true }).fill('网络失败验收'); await form.getByLabel('品类', { exact: true }).fill('测试'); await form.getByLabel('收货价（元）', { exact: true }).fill('100');
  await page.route('**/api/trades', route => route.abort());
  await form.getByRole('button', { name: '保存进销记录' }).click(); await expect(form.getByRole('button', { name: '保存进销记录' })).toBeEnabled(); await expect(form).toBeVisible();
  await expect(page.getByText('进销记录已保存到数据库', { exact: true })).not.toBeVisible();
});
test('独立构建静态资源与 SPA 路由可用', async ({ page }) => {
  const assets: number[] = []; const failures: string[] = [];
  page.on('response', response => { if (new URL(response.url()).pathname.startsWith('/assets/')) assets.push(response.status()); });
  page.on('pageerror', error => failures.push(error.message));
  await page.goto('http://127.0.0.1:8787/trades'); await expect(page.getByRole('heading', { name: '每件货，从收到卖。' })).toBeVisible();
  await page.reload(); await expect(page.getByRole('heading', { name: '每件货，从收到卖。' })).toBeVisible();
  expect(assets.length).toBeGreaterThanOrEqual(2); expect(assets.every(status => status === 200)).toBe(true); expect(failures).toEqual([]);
});
