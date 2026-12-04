import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose';
export interface AuthEnv {
  APP_ENV: string; APP_ORIGIN?: string; ACCESS_TEAM_DOMAIN?: string; ACCESS_AUD?: string; ALLOWED_EMAILS?: string;
}
export class HttpError extends Error {
  constructor(public status: number, message: string) { super(message); }
}
export function isLocal(request: Request, env: AuthEnv): boolean {
  return env.APP_ENV === 'local' && ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(request.url).hostname);
}
const keySets = new Map<string, JWTVerifyGetKey>();
export async function authenticate(request: Request, env: AuthEnv, testKey?: JWTVerifyGetKey): Promise<void> {
  if (isLocal(request, env)) return;
  if (!env.ACCESS_TEAM_DOMAIN || !env.ACCESS_AUD || !env.ALLOWED_EMAILS || !env.APP_ORIGIN) throw new HttpError(403, '访问控制尚未配置，已拒绝访问');
  const team = env.ACCESS_TEAM_DOMAIN;
  if (!/^[a-zA-Z0-9-]+\.cloudflareaccess\.com$/.test(team)) throw new HttpError(403, '访问控制配置无效');
  const token = request.headers.get('Cf-Access-Jwt-Assertion');
  if (!token) throw new HttpError(401, '请先通过身份验证');
  try {
    let keys = testKey ?? keySets.get(team);
    if (!keys) { keys = createRemoteJWKSet(new URL(`https://${team}/cdn-cgi/access/certs`)); keySets.set(team, keys); }
    const { payload } = await jwtVerify(token, keys, { issuer: `https://${team}`, audience: env.ACCESS_AUD, algorithms: ['RS256'], requiredClaims: ['exp', 'iat'] });
    const allowed = env.ALLOWED_EMAILS.split(',').map(email => email.trim().toLowerCase()).filter(Boolean);
    if (typeof payload.email !== 'string' || !allowed.includes(payload.email.toLowerCase())) throw new HttpError(403, '当前身份不在访问白名单');
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(401, '身份凭据无效或已过期');
  }
}
export function checkOrigin(request: Request, env: AuthEnv): void {
  if (['GET', 'HEAD'].includes(request.method)) return;
  const origin = request.headers.get('Origin');
  const allowed = isLocal(request, env) ? ['http://127.0.0.1:28647', 'http://localhost:28647', 'http://127.0.0.1:8787', 'http://localhost:8787'] : [env.APP_ORIGIN];
  if (!origin || !allowed.includes(origin)) throw new HttpError(403, '请求来源不允许');
  if (request.headers.get('Sec-Fetch-Site') === 'cross-site') throw new HttpError(403, '跨站请求被拒绝');
}
