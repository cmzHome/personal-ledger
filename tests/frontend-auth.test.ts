import { describe, expect, it } from 'vitest';
import { allowLegacySession, ApiError, parseAuthSession } from '../src/lib/api';

describe('legacy session fallback', () => {
  it.each(['localhost', '127.0.0.1', '[::1]'])('allows only a session 404 on %s', hostname => {
    expect(allowLegacySession(new ApiError(404, 'missing'), hostname)).toBe(true);
    for (const status of [0, 401, 403, 500, 502]) expect(allowLegacySession(new ApiError(status, 'failure'), hostname)).toBe(false);
    expect(allowLegacySession(new Error('failure'), hostname)).toBe(false);
  });
  it.each(['ledger.vercel.app', 'localhost.example', '127.0.0.1.example', '127.0.0.2', '::1', '0.0.0.0', '192.168.1.2', ''])('fails closed on %s', hostname => {
    expect(allowLegacySession(new ApiError(404, 'missing'), hostname)).toBe(false);
  });
});

describe('session response validation', () => {
  it('accepts an anonymous session and a user identity', () => {
    expect(parseAuthSession({ user: null })).toBeNull();
    const user = { id: 'user-1', email: 'owner@example.com' };
    expect(parseAuthSession({ user })).toEqual(user);
  });
  it.each([null, {}, { user: {} }, { user: { id: '', email: 'owner@example.com' } }, { user: { id: 'user-1', email: 'invalid' } }])('rejects malformed success responses %j', result => {
    expect(() => parseAuthSession(result)).toThrow(ApiError);
    try { parseAuthSession(result); } catch (failure) { expect(failure).toMatchObject({ status: 502 }); }
  });
});
