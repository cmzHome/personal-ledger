import { beforeAll, describe, expect, it } from 'vitest';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWTVerifyGetKey } from 'jose';
import { authenticate, checkOrigin, isLocal, type AuthEnv } from '../worker/auth';

const env: AuthEnv = { APP_ENV: 'production', APP_ORIGIN: 'https://ledger.example', ACCESS_TEAM_DOMAIN: 'ledger.cloudflareaccess.com', ACCESS_AUD: 'ledger-audience', ALLOWED_EMAILS: 'owner@example.com' };
let privateKey: CryptoKey;
let keys: JWTVerifyGetKey;
beforeAll(async () => {
  const pair = await generateKeyPair('RS256'); privateKey = pair.privateKey;
  const publicKey = await exportJWK(pair.publicKey); keys = createLocalJWKSet({ keys: [{ ...publicKey, kid: 'test-key', alg: 'RS256' }] });
});
async function token(overrides: { email?: string; audience?: string; issuer?: string; expiration?: number } = {}) {
  return new SignJWT({ email: overrides.email ?? 'owner@example.com' }).setProtectedHeader({ alg: 'RS256', kid: 'test-key' })
    .setIssuer(overrides.issuer ?? 'https://ledger.cloudflareaccess.com').setAudience(overrides.audience ?? 'ledger-audience')
    .setIssuedAt().setExpirationTime(overrides.expiration ?? Math.floor(Date.now() / 1000) + 3600).sign(privateKey);
}
const signedRequest = (value: string) => new Request('https://ledger.example/api/ledger', { headers: { 'Cf-Access-Jwt-Assertion': value } });
describe('生产身份验证', () => {
  it('缺少配置默认拒绝，匿名请求被拒绝', async () => {
    await expect(authenticate(new Request('https://ledger.example/api/ledger'), { APP_ENV: 'production' })).rejects.toMatchObject({ status: 403 });
    await expect(authenticate(new Request('https://ledger.example/api/ledger'), env, keys)).rejects.toMatchObject({ status: 401 });
  });
  it('有效签名与白名单身份通过', async () => await expect(authenticate(signedRequest(await token()), env, keys)).resolves.toBeUndefined());
  it('错误身份拒绝', async () => await expect(authenticate(signedRequest(await token({ email: 'other@example.com' })), env, keys)).rejects.toMatchObject({ status: 403 }));
  it.each([{ audience: 'wrong' }, { issuer: 'https://wrong.example' }, { expiration: 1 }])('错误受众、签发者或过期凭据拒绝 %j', async overrides => await expect(authenticate(signedRequest(await token(overrides)), env, keys)).rejects.toMatchObject({ status: 401 }));
  it('伪造签名拒绝', async () => await expect(authenticate(signedRequest('not-a-jwt'), env, keys)).rejects.toMatchObject({ status: 401 }));
  it('非可信密钥签名及缺失过期声明拒绝', async () => {
    const other = await generateKeyPair('RS256');
    const forged = await new SignJWT({ email: 'owner@example.com' }).setProtectedHeader({ alg: 'RS256', kid: 'test-key' }).setIssuer('https://ledger.cloudflareaccess.com').setAudience('ledger-audience').setIssuedAt().setExpirationTime('1h').sign(other.privateKey);
    await expect(authenticate(signedRequest(forged), env, keys)).rejects.toMatchObject({ status: 401 });
    const noExpiry = await new SignJWT({ email: 'owner@example.com' }).setProtectedHeader({ alg: 'RS256', kid: 'test-key' }).setIssuer('https://ledger.cloudflareaccess.com').setAudience('ledger-audience').setIssuedAt().sign(privateKey);
    await expect(authenticate(signedRequest(noExpiry), env, keys)).rejects.toMatchObject({ status: 401 });
  });
  it('本地免登录不能通过公网域名使用', async () => {
    expect(isLocal(new Request('http://localhost/api/ledger'), { APP_ENV: 'local' })).toBe(true);
    await expect(authenticate(new Request('https://public.example/api/ledger'), { APP_ENV: 'local' })).rejects.toMatchObject({ status: 403 });
  });
});
describe('写入来源保护', () => {
  it('同源写入通过', () => expect(() => checkOrigin(new Request('https://ledger.example/api/trades', { method: 'POST', headers: { Origin: env.APP_ORIGIN! } }), env)).not.toThrow());
  it.each([{}, { Origin: 'https://evil.example' }, { Origin: 'https://ledger.example', 'Sec-Fetch-Site': 'cross-site' }])('缺失或跨站来源拒绝 %j', headers => expect(() => checkOrigin(new Request('https://ledger.example/api/trades', { method: 'POST', headers }), env)).toThrow());
});
