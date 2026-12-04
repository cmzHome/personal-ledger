import { z } from 'zod';

export const STORAGE_KEY = 'personal-ledger:v1';
export const MAX_RECORDS = 10000;
export function today(): string {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}
export function shift(date: string, days: number): string {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}
export function validDate(date: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(Date.parse(`${date}T00:00:00Z`))
    && new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) === date;
}
export function cents(value: string): number {
  if (!/^\d{1,7}(\.\d{1,2})?$/.test(value.trim())) throw new Error('金额必须为非负数，最多两位小数、7位整数');
  const [whole, fraction = ''] = value.trim().split('.');
  return Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
}
export const yuan = (amount: number | null) => amount === null ? '' : (amount / 100).toFixed(2);
export const money = (amount: number) => new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'CNY', minimumFractionDigits: 2 }).format(amount / 100);
export const rate = (value: number, revenue: number) => revenue > 0 ? `${(value / revenue * 100).toFixed(2)}%` : '—';
const amountSchema = z.number().int().min(0).max(999999999);
const dateSchema = z.string().refine(validDate, '日期不是有效自然日').refine(value => value <= today(), '业务日期不能晚于今天');
const metadata = {
  id: z.string().min(1).max(100).regex(/^[a-zA-Z0-9_-]+$/),
  version: z.number().int().min(1).default(1), deletedAt: z.iso.datetime().nullable().default(null),
  name: z.string().trim().min(1).max(80), category: z.string().trim().min(1).max(40), note: z.string().trim().max(500),
};
export const guideSchema = z.object({ ...metadata, minCents: amountSchema, maxCents: amountSchema }).strict()
  .refine(row => row.minCents <= row.maxCents, '最低价不能高于最高价');
export const tradeSchema = z.object({
  ...metadata, boughtAt: dateSchema, buyCents: amountSchema, inShipCents: amountSchema,
  soldAt: dateSchema.nullable(), sellCents: amountSchema.nullable(), outShipCents: amountSchema,
}).strict().refine(row => row.soldAt ? row.sellCents !== null && row.soldAt >= row.boughtAt
  : row.sellCents === null && row.outShipCents === 0, '出货字段或日期顺序不合法');
export const ledgerSchema = z.object({ version: z.literal(1), guides: z.array(guideSchema).max(MAX_RECORDS), trades: z.array(tradeSchema).max(MAX_RECORDS) }).strict()
  .refine(data => new Set(data.guides.map(row => row.id)).size === data.guides.length
    && new Set(data.trades.map(row => row.id)).size === data.trades.length, '记录 ID 重复');
export const backupSchema = z.object({
  version: z.literal(1), exportedAt: z.iso.datetime().optional(), guides: z.array(guideSchema).max(MAX_RECORDS), trades: z.array(tradeSchema).max(MAX_RECORDS),
  deletedGuides: z.array(guideSchema).max(MAX_RECORDS).default([]), deletedTrades: z.array(tradeSchema).max(MAX_RECORDS).default([]),
}).strict().refine(data => {
  const guides = [...data.guides, ...data.deletedGuides];
  const trades = [...data.trades, ...data.deletedTrades];
  return guides.length <= MAX_RECORDS && trades.length <= MAX_RECORDS
    && new Set(guides.map(row => row.id)).size === guides.length && new Set(trades.map(row => row.id)).size === trades.length
    && data.guides.every(row => row.deletedAt === null) && data.trades.every(row => row.deletedAt === null)
    && data.deletedGuides.every(row => row.deletedAt !== null) && data.deletedTrades.every(row => row.deletedAt !== null);
}, '备份包含重复 ID 或不一致的删除状态');
export type IPriceGuide = z.infer<typeof guideSchema>;
export type ITrade = z.infer<typeof tradeSchema>;
export type ILedger = z.infer<typeof ledgerSchema>;
export type LedgerBackup = z.infer<typeof backupSchema>;
export const emptyLedger = (): ILedger => ({ version: 1, guides: [], trades: [] });
export const profit = (row: ITrade): number | null => row.soldAt && row.sellCents !== null ? row.sellCents - row.buyCents - row.inShipCents - row.outShipCents : null;
export function summary(trades: ITrade[], start: string, end: string) {
  const active = trades.filter(row => row.deletedAt === null);
  const incoming = active.filter(row => row.boughtAt >= start && row.boughtAt <= end);
  const outgoing = active.filter(row => row.soldAt && row.soldAt >= start && row.soldAt <= end);
  const purchase = incoming.reduce((total, row) => total + row.buyCents + row.inShipCents, 0);
  const revenue = outgoing.reduce((total, row) => total + (row.sellCents ?? 0), 0);
  const totalProfit = outgoing.reduce((total, row) => total + (profit(row) ?? 0), 0);
  const products = new Map<string, { name: string; category: string; count: number; revenue: number; profit: number }>();
  for (const trade of outgoing) {
    const key = JSON.stringify([trade.category, trade.name]);
    const row = products.get(key) ?? { name: trade.name, category: trade.category, count: 0, revenue: 0, profit: 0 };
    row.count += 1; row.revenue += trade.sellCents ?? 0; row.profit += profit(trade) ?? 0; products.set(key, row);
  }
  return { incoming, outgoing, purchase, revenue, totalProfit, ranking: [...products.values()].sort((first, second) => second.count - first.count || second.revenue - first.revenue) };
}
export function parseLegacyLedger(raw: string): ILedger { return ledgerSchema.parse(JSON.parse(raw)); }
export function validationMessage(error: unknown): string {
  return error instanceof z.ZodError ? error.issues[0]?.message ?? '数据格式不合法' : error instanceof Error ? error.message : '操作失败';
}
export function seed(): ILedger {
  const day = today();
  return ledgerSchema.parse({ version: 1, guides: [
    { id: 'g1', name: 'Switch OLED', category: '游戏机', minCents: 110000, maxCents: 140000, note: '示例：外观良好、功能正常；非市场报价' },
    { id: 'g2', name: '索尼 A6000', category: '相机', minCents: 140000, maxCents: 175000, note: '示例：单机身，快门与成色需单独核对' },
    { id: 'g3', name: 'Kindle Paperwhite', category: '电子阅读器', minCents: 35000, maxCents: 50000, note: '示例：无坏点、屏幕无划痕' },
  ], trades: [
    { id: 't1', name: 'Switch OLED', category: '游戏机', boughtAt: shift(day, -12), buyCents: 120000, inShipCents: 1200, soldAt: shift(day, -6), sellCents: 149000, outShipCents: 1800, note: '示例：白色套装' },
    { id: 't2', name: '索尼 A6000', category: '相机', boughtAt: shift(day, -10), buyCents: 155000, inShipCents: 1800, soldAt: shift(day, -4), sellCents: 183000, outShipCents: 2200, note: '示例：银色机身' },
    { id: 't3', name: 'Switch OLED', category: '游戏机', boughtAt: shift(day, -8), buyCents: 126000, inShipCents: 1000, soldAt: shift(day, -2), sellCents: 153000, outShipCents: 1800, note: '示例：红蓝套装' },
    { id: 't4', name: 'Kindle Paperwhite', category: '电子阅读器', boughtAt: shift(day, -5), buyCents: 41000, inShipCents: 800, soldAt: shift(day, -1), sellCents: 43000, outShipCents: 1500, note: '示例：亏损交易' },
    { id: 't5', name: 'Kindle Paperwhite', category: '电子阅读器', boughtAt: shift(day, -2), buyCents: 38000, inShipCents: 800, soldAt: null, sellCents: null, outShipCents: 0, note: '示例：在库待售' },
    { id: 't6', name: '索尼 A6000', category: '相机', boughtAt: shift(day, -25), buyCents: 148000, inShipCents: 1500, soldAt: shift(day, -3), sellCents: 178000, outShipCents: 2000, note: '示例：跨期进货、本期出货' },
  ] });
}
