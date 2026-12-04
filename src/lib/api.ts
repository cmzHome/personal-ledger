import { ledgerSchema, guideSchema, tradeSchema, type ILedger, type IPriceGuide, type ITrade } from './ledger';
import { z } from 'zod';
import { createContext, useContext } from 'react';
export class ApiError extends Error {
  constructor(public status: number, message: string) { super(message); }
}
export interface AuthUser { id: string; email: string; }
export const AuthContext = createContext<{ user: AuthUser | null; legacy: boolean; signOut: () => Promise<void> } | null>(null);
export function useAuth() {
  const auth = useContext(AuthContext);
  if (!auth) throw new Error('缺少身份验证上下文');
  return auth;
}
const sessionSchema = z.object({ user: z.object({ id: z.string().min(1), email: z.email() }).nullable() });
export function parseAuthSession(result: unknown): AuthUser | null {
  const parsed = sessionSchema.safeParse(result);
  if (!parsed.success) throw new ApiError(502, '身份服务返回了无效响应，请重试');
  return parsed.data.user;
}
export function allowLegacySession(failure: unknown, hostname: string): boolean {
  return failure instanceof ApiError && failure.status === 404 && ['localhost', '127.0.0.1', '[::1]'].includes(hostname);
}
export async function request<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, {
      method, credentials: 'same-origin', cache: 'no-store',
      headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(20000),
    });
  } catch { throw new ApiError(0, '网络请求未确认，请恢复连接后重试；账本写入请先刷新核对'); }
  if (response.status === 401 && typeof window !== 'undefined') {
    const pathname = new URL(path, window.location.href).pathname;
    if (pathname.startsWith('/api/') && pathname !== '/api/auth/login') window.dispatchEvent(new CustomEvent('ledger:unauthorized'));
  }
  const result = await response.json().catch(() => { throw new ApiError(response.ok ? 502 : response.status, '服务器返回了非 JSON 响应，请重试或检查服务状态'); });
  if (!response.ok) throw new ApiError(response.status, typeof result?.error === 'string' ? result.error : '请求失败');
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
