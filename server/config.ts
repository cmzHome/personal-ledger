import { z } from 'zod';

export type ServerEnv = Record<string, string | undefined>;
export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}
export interface SupabaseConfig { url: string; key: string; emails: Set<string> }

export function readConfig(env: ServerEnv): SupabaseConfig {
  const { SUPABASE_URL: value, SUPABASE_PUBLISHABLE_KEY: key, ALLOWED_EMAILS: emails } = env;
  if (!value || !key || !emails) throw new HttpError(503, '登录服务尚未配置，请先设置 Supabase 和邮箱白名单');
  let url: URL;
  try { url = new URL(value); } catch { throw new HttpError(503, 'Supabase 地址配置无效'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || url.pathname !== '/') throw new HttpError(503, 'Supabase 地址必须为完整 HTTPS 项目 Origin');
  let validKey = key.startsWith('sb_publishable_');
  if (!validKey) {
    try { validKey = JSON.parse(Buffer.from(key.split('.')[1], 'base64url').toString()).role === 'anon'; } catch { validKey = false; }
  }
  if (!validKey) throw new HttpError(503, '请使用 Supabase Publishable 或 anon public key，不能使用服务端密钥');
  const allowed = emails.split(',').map(email => email.trim().toLowerCase()).filter(Boolean);
  if (!allowed.length || allowed.some(email => !z.email().safeParse(email).success)) throw new HttpError(503, '邮箱白名单配置无效');
  return { url: url.origin, key, emails: new Set(allowed) };
}

export function expectedOrigin(env: ServerEnv, request: Request): string {
  const current = new URL(request.url);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(current.hostname) && env.VERCEL !== '1' && env.NODE_ENV !== 'production';
  const value = env.APP_ORIGIN || (env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${env.VERCEL_PROJECT_PRODUCTION_URL}` : local ? current.origin : undefined);
  if (!value) throw new HttpError(503, '站点地址尚未配置，请设置 APP_ORIGIN');
  let origin: URL;
  try { origin = new URL(value); } catch { throw new HttpError(503, '站点地址配置无效'); }
  if (origin.origin !== value || origin.username || origin.password || (!local && origin.protocol !== 'https:')) throw new HttpError(503, 'APP_ORIGIN 必须为无路径、无尾部斜杠的 HTTPS Origin');
  return origin.origin;
}

export function checkOrigin(request: Request, env: ServerEnv): void {
  if (['GET', 'HEAD'].includes(request.method)) return;
  const origin = expectedOrigin(env, request);
  if (request.headers.get('Origin') !== origin || new URL(request.url).origin !== origin || request.headers.get('Sec-Fetch-Site') === 'cross-site') throw new HttpError(403, '请求来源不允许');
}
