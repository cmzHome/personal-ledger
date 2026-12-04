import type { IncomingMessage, ServerResponse } from 'node:http';
import { HttpError, type ServerEnv } from './config.js';
import { handleRequest, MAX_BODY_BYTES } from './router.js';
import type { Fetcher } from './supabase.js';

export async function handleNodeRequest(incoming: IncomingMessage & { body?: unknown; query?: Record<string, string | string[]> }, outgoing: ServerResponse, env: ServerEnv = process.env, fetcher: Fetcher = fetch): Promise<void> {
  try {
    const headers = new Headers();
    for (const [name, value] of Object.entries(incoming.headers)) {
      if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(', ') : value);
    }
    const protocol = env.VERCEL === '1' || incoming.headers['x-forwarded-proto'] === 'https' ? 'https' : 'http';
    const url = new URL(incoming.url ?? '/', `${protocol}://${incoming.headers.host ?? 'localhost'}`);
    for (const [name, value] of Object.entries(incoming.query ?? {})) {
      if (!url.searchParams.has(name)) {
        if (Array.isArray(value)) for (const item of value) url.searchParams.append(name, item);
        else url.searchParams.set(name, value);
      }
    }
    const route = url.searchParams.get('ledgerPath');
    if (route !== null) {
      if (!/^[a-zA-Z0-9_/-]*$/.test(route)) throw new HttpError(404, '接口不存在');
      url.pathname = `/api/${route}`; url.searchParams.delete('ledgerPath');
    }
    const method = incoming.method ?? 'GET';
    let body: string | undefined;
    if (!['GET', 'HEAD'].includes(method)) {
      if (incoming.body !== undefined) {
        body = typeof incoming.body === 'string' ? incoming.body : JSON.stringify(incoming.body);
        if (Buffer.byteLength(body) > MAX_BODY_BYTES) throw new HttpError(413, '单次请求最多 4 MB');
      } else {
        const parts: Buffer[] = []; let size = 0;
        for await (const chunk of incoming) {
          const value = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          size += value.length;
          if (size > MAX_BODY_BYTES) throw new HttpError(413, '单次请求最多 4 MB');
          parts.push(value);
        }
        body = Buffer.concat(parts).toString('utf8');
      }
    }
    const result = await handleRequest(new Request(url, { method, headers, body }), env, fetcher);
    outgoing.statusCode = result.status;
    for (const [name, value] of result.headers) if (name !== 'set-cookie') outgoing.setHeader(name, value);
    const values = result.headers.getSetCookie();
    if (values.length) outgoing.setHeader('Set-Cookie', values);
    outgoing.end(await result.text());
  } catch (error) {
    outgoing.statusCode = error instanceof HttpError ? error.status : 503;
    outgoing.setHeader('Content-Type', 'application/json; charset=utf-8');
    outgoing.setHeader('Cache-Control', 'no-store');
    outgoing.end(JSON.stringify({ error: error instanceof HttpError ? error.message : '服务暂时不可用' }));
  }
}
