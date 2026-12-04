import { ledgerSchema, guideSchema, tradeSchema, type ILedger, type IPriceGuide, type ITrade } from './ledger';
export class ApiError extends Error {
  constructor(public status: number, message: string) { super(message); }
}
export async function request<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, {
      method, credentials: 'same-origin', cache: 'no-store',
      headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(20000),
    });
  } catch { throw new ApiError(0, '网络请求未确认，请恢复连接并刷新账本核对；重试同一表单不会新增重复记录'); }
  const result = await response.json().catch(() => { throw new ApiError(response.ok ? 502 : response.status, '服务器返回了非 JSON 响应，请刷新并确认登录状态'); });
  if (!response.ok) throw new ApiError(response.status, result.error ?? '请求失败');
  return result as T;
}
export interface Snapshot {
  data: ILedger; revision: number; mode: 'local' | 'cloud'; deletedGuides: IPriceGuide[]; deletedTrades: ITrade[];
}
export async function getSnapshot(): Promise<Snapshot> {
  const result = await request<Snapshot>('/api/ledger');
  return { ...result, data: ledgerSchema.parse(result.data), deletedGuides: result.deletedGuides.map(row => guideSchema.parse(row)), deletedTrades: result.deletedTrades.map(row => tradeSchema.parse(row)) };
}
export interface FinancialSummary {
  revision: number;
  incomingCount: number; outgoingCount: number; purchase: number; revenue: number; totalProfit: number;
  ranking: { name: string; category: string; count: number; revenue: number; profit: number }[];
  days: { day: string; incomingCount: number; outgoingCount: number; purchase: number; revenue: number; totalProfit: number }[];
}
