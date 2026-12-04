import { describe, expect, it } from 'vitest';
import { backupSchema, cents, guideSchema, ledgerSchema, parseLegacyLedger, profit, rate, seed, shift, summary, today, tradeSchema, validDate } from '../shared/ledger';

const sold = () => tradeSchema.parse({ id: 'sold', name: '测试货品', category: '测试', boughtAt: shift(today(), -20), buyCents: 10000, inShipCents: 1000, soldAt: today(), sellCents: 15000, outShipCents: 1000, note: '' });
describe('金额与利润', () => {
  it.each([['0.01', 1], ['12.3', 1230], [' 12.34 ', 1234], ['9999999.99', 999999999]])('元转分 %s', (value, expected) => expect(cents(value)).toBe(expected));
  it.each(['-1', '1.001', '10000000', 'NaN', '', '1e3'])('拒绝无效金额 %s', value => expect(() => cents(value)).toThrow());
  it('利润30元，销售利润率20%', () => { expect(profit(sold())).toBe(3000); expect(rate(3000, 15000)).toBe('20.00%'); });
  it('未售、亏损与零售价', () => {
    expect(profit({ ...sold(), soldAt: null, sellCents: null, outShipCents: 0 })).toBeNull();
    expect(profit({ ...sold(), sellCents: 9000 })).toBe(-3000);
    expect(profit({ ...sold(), sellCents: 0 })).toBe(-12000); expect(rate(-12000, 0)).toBe('—');
  });
});
describe('日期与汇总', () => {
  it.each([['2026-02-30', false], ['2026-02-29', false], ['2024-02-29', true], ['2026-2-01', false]])('真实日历 %s', (value, expected) => expect(validDate(value)).toBe(expected));
  it('跨月平移', () => expect(shift('2026-11-01', -1)).toBe('2026-10-31'));
  it('跨期成本和本期库存分开计算', () => {
    const stock = { ...sold(), id: 'stock', boughtAt: today(), soldAt: null, sellCents: null, outShipCents: 0 };
    const result = summary([sold(), stock], today(), today());
    expect(result.purchase).toBe(11000); expect(result.revenue).toBe(15000); expect(result.totalProfit).toBe(3000);
  });
  it('区间两端包含，删除记录排除', () => {
    const rows = [sold(), { ...sold(), id: 'start', soldAt: shift(today(), -1) }, { ...sold(), id: 'outside', soldAt: shift(today(), -2) }, { ...sold(), id: 'deleted', deletedAt: new Date().toISOString() }];
    expect(summary(rows, shift(today(), -1), today()).outgoing).toHaveLength(2);
  });
  it('空区间显示0；排名按件数和销售额，品类独立', () => {
    expect(summary([], today(), today()).totalProfit).toBe(0);
    const rows = [sold(), { ...sold(), id: 'second' }, { ...sold(), id: 'other', category: '另一类', sellCents: 999999 }];
    const result = summary(rows, today(), today()); expect(result.ranking).toHaveLength(2); expect(result.ranking[0].count).toBe(2);
  });
});
describe('记录与备份校验', () => {
  it('旧数据补齐版本，不改变金额', () => {
    const row = { ...sold() }; const legacy: Record<string, unknown> = { ...row }; delete legacy.version; delete legacy.deletedAt;
    const parsed = parseLegacyLedger(JSON.stringify({ version: 1, guides: [], trades: [legacy] }));
    expect(parsed.trades[0]).toEqual(row);
  });
  it('损坏 JSON、重复ID和缺少出货字段被拒绝', () => {
    expect(() => parseLegacyLedger('{broken')).toThrow();
    expect(ledgerSchema.safeParse({ version: 1, guides: [], trades: [sold(), sold()] }).success).toBe(false);
    const missing: Record<string, unknown> = { ...sold() }; delete missing.soldAt;
    expect(tradeSchema.safeParse(missing).success).toBe(false);
  });
  it('负数、倒置日期、未来日期、未知利润字段被拒绝', () => {
    for (const row of [{ ...sold(), buyCents: -1 }, { ...sold(), soldAt: shift(today(), -30) }, { ...sold(), soldAt: shift(today(), 1) }, { ...sold(), profitCents: 9999 }]) expect(tradeSchema.safeParse(row).success).toBe(false);
  });
  it('参考价区间及备份删除状态合法', () => {
    expect(guideSchema.safeParse({ id: 'guide', name: '测试', category: '测试', minCents: 100, maxCents: 99, note: '' }).success).toBe(false);
    expect(backupSchema.safeParse({ version: 1, guides: [], trades: [sold()], deletedTrades: [sold()] }).success).toBe(false);
    expect(backupSchema.safeParse(seed()).success).toBe(true);
  });
});
