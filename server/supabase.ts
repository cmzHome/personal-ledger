import { z } from 'zod';
import { HttpError, type SupabaseConfig } from './config.js';

export type Fetcher = typeof fetch;
export interface Identity { id: string; email: string; token: string }
const userSchema = z.object({ id: z.uuid(), email: z.email(), email_confirmed_at: z.string().min(1) });
const sessionSchema = z.object({ access_token: z.string().min(1).max(4096), refresh_token: z.string().min(1).max(4096), expires_in: z.number().int().positive().max(86400) });
const cookieNames = { access: 'ledger_access', refresh: 'ledger_refresh' };

async function call(config: SupabaseConfig, path: string, method: string, body: unknown, token: string | undefined, fetcher: Fetcher): Promise<Response> {
  try {
    return await fetcher(`${config.url}${path}`, {
      method, headers: { apikey: config.key, ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(15000), redirect: 'error',
    });
  } catch { throw new HttpError(503, 'Supabase 服务暂时无法连接，请稍后重试'); }
}
async function json(response: Response): Promise<unknown> {
  try { return await response.json(); } catch { throw new HttpError(503, 'Supabase 返回了无效响应'); }
}
export async function identify(config: SupabaseConfig, token: string, fetcher: Fetcher): Promise<Identity> {
  const response = await call(config, '/auth/v1/user', 'GET', undefined, token, fetcher);
  if (response.status === 401 || response.status === 403) throw new HttpError(401, '登录已失效，请重新登录');
  if (!response.ok) throw new HttpError(503, '登录验证暂时不可用');
  const parsed = userSchema.safeParse(await json(response));
  if (!parsed.success) throw new HttpError(403, '请先确认邮箱，再登录账本');
  const email = parsed.data.email.toLowerCase();
  if (!config.emails.has(email)) throw new HttpError(403, '该邮箱不在账本访问白名单中');
  return { id: parsed.data.id, email, token };
}
export function cookies(request: Request): Record<string, string> {
  const values: Record<string, string> = {};
  for (const part of (request.headers.get('Cookie') ?? '').split(';')) {
    const separator = part.indexOf('=');
    if (separator < 0) continue;
    const name = part.slice(0, separator).trim();
    if (!Object.values(cookieNames).includes(name)) continue;
    try { const value = decodeURIComponent(part.slice(separator + 1)); if (value.length <= 4096) values[name] = value; } catch { continue; }
  }
  return values;
}
function cookie(name: string, value: string, maxAge: number, secure: boolean): string {
  return `${name}=${encodeURIComponent(value)}; Path=/api; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
}
export function clearCookies(output: string[], secure: boolean): void {
  output.push(cookie(cookieNames.access, '', 0, secure), cookie(cookieNames.refresh, '', 0, secure));
}
async function grant(config: SupabaseConfig, type: 'password' | 'refresh_token', body: unknown, secure: boolean, output: string[], fetcher: Fetcher): Promise<Identity> {
  const response = await call(config, `/auth/v1/token?grant_type=${type}`, 'POST', body, undefined, fetcher);
  if (response.status === 400 || response.status === 401 || response.status === 403) throw new HttpError(401, type === 'password' ? '邮箱或密码不正确，或邮箱尚未确认' : '登录已失效，请重新登录');
  if (response.status === 429) throw new HttpError(429, '登录请求过于频繁，请稍后重试');
  if (!response.ok) throw new HttpError(503, '登录服务暂时不可用');
  const parsed = sessionSchema.safeParse(await json(response));
  if (!parsed.success) throw new HttpError(503, '登录服务返回了无效会话');
  const session = parsed.data;
  const identity = await identify(config, session.access_token, fetcher);
  output.push(cookie(cookieNames.access, session.access_token, session.expires_in, secure), cookie(cookieNames.refresh, session.refresh_token, 30 * 86400, secure));
  return identity;
}
export async function login(config: SupabaseConfig, body: unknown, secure: boolean, output: string[], fetcher: Fetcher): Promise<Identity> {
  const input = z.object({ email: z.email(), password: z.string().min(1).max(1024) }).strict().parse(body);
  const email = input.email.trim().toLowerCase();
  if (!config.emails.has(email)) throw new HttpError(403, '该邮箱不在账本访问白名单中');
  return grant(config, 'password', { email, password: input.password }, secure, output, fetcher);
}
export async function authenticate(request: Request, config: SupabaseConfig, secure: boolean, output: string[], fetcher: Fetcher): Promise<Identity> {
  const values = cookies(request);
  if (values[cookieNames.access]) {
    try { return await identify(config, values[cookieNames.access], fetcher); }
    catch (error) { if (!(error instanceof HttpError) || error.status !== 401) throw error; }
  }
  if (values[cookieNames.refresh]) return grant(config, 'refresh_token', { refresh_token: values[cookieNames.refresh] }, secure, output, fetcher);
  throw new HttpError(401, '请先登录账本');
}
export async function logout(request: Request, config: SupabaseConfig, fetcher: Fetcher): Promise<void> {
  const values = cookies(request);
  let token = values[cookieNames.access];
  const refresh = async (): Promise<string | null> => {
    const response = await call(config, '/auth/v1/token?grant_type=refresh_token', 'POST', { refresh_token: values[cookieNames.refresh] }, undefined, fetcher);
    if ([400, 401, 403].includes(response.status)) return null;
    if (!response.ok) throw new HttpError(503, '退出登录未确认，请稍后重试');
    const session = sessionSchema.safeParse(await json(response));
    if (!session.success) throw new HttpError(503, '退出登录服务返回了无效响应');
    return session.data.access_token;
  };
  if (!token) {
    if (!values[cookieNames.refresh]) return;
    token = await refresh() ?? '';
    if (!token) return;
  }
  let response = await call(config, '/auth/v1/logout?scope=local', 'POST', undefined, token, fetcher);
  if (response.status === 401 && values[cookieNames.refresh]) {
    const renewed = await refresh();
    if (!renewed) return;
    response = await call(config, '/auth/v1/logout?scope=local', 'POST', undefined, renewed, fetcher);
  } else if (response.status === 401) return;
  if (!response.ok) throw new HttpError(503, '退出登录未确认，请稍后重试');
}
export async function rpc(config: SupabaseConfig, identity: Identity, payload: Record<string, unknown>, fetcher: Fetcher): Promise<unknown> {
  const response = await call(config, '/rest/v1/rpc/ledger_request', 'POST', payload, identity.token, fetcher);
  const result = await json(response);
  if (response.ok) return result;
  const code = typeof result === 'object' && result !== null && 'code' in result ? String(result.code) : '';
  if (response.status === 401 || code === 'PT401') throw new HttpError(401, '登录已失效，请重新登录');
  if (code === 'PT409' || ['23505', '40001', '40P01'].includes(code)) throw new HttpError(409, '记录或账本已发生变化，未覆盖现有数据，请刷新后重新操作');
  if (code === 'PT413') throw new HttpError(413, '账本记录数或总容量达到当前 Vercel 版本上限');
  if (code === 'PT400' || code.startsWith('22') || code === '23514') throw new HttpError(400, '数据库拒绝了不合法的账本数据');
  if (code === '42501' || code === 'PT403' || response.status === 403) throw new HttpError(403, '当前身份没有账本访问权限，请检查数据库邮箱白名单和邮箱确认状态');
  if (code === 'PGRST202' || code === '42P01') throw new HttpError(503, '数据库尚未初始化，请先执行 Supabase 建表 SQL');
  throw new HttpError(503, '数据库操作结果未确认，请刷新核对；不要重复创建新记录');
}
