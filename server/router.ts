import { z } from 'zod';
import { backupSchema, guideSchema, tradeSchema, validDate } from '../shared/ledger.js';
import { checkOrigin, HttpError, readConfig, type ServerEnv } from './config.js';
import { authenticate, clearCookies, login, logout, rpc, type Fetcher, type Identity } from './supabase.js';

export const MAX_BODY_BYTES = 4 * 1024 * 1024;
const json = (data: unknown, status = 200) => {
  const body = JSON.stringify(data);
  if (Buffer.byteLength(body) > MAX_BODY_BYTES) return new Response(JSON.stringify({ error: '账本响应超过 Vercel 版本容量上限，请使用分页接口整理记录' }), { status: 413, headers: { 'Content-Type': 'application/json; charset=utf-8' } });
  return new Response(body, { status, headers: { 'Content-Type': 'application/json; charset=utf-8' } });
};
const user = (identity: Identity) => ({ id: identity.id, email: identity.email });
const versionSchema = z.object({ version: z.number().int().positive() }).strict();
const idSchema = z.string().min(1).max(100).regex(/^[a-zA-Z0-9_-]+$/);

async function readBody(request: Request): Promise<unknown> {
  if (!request.headers.get('Content-Type')?.startsWith('application/json')) throw new HttpError(415, '请提交 JSON 数据');
  if (Number(request.headers.get('Content-Length')) > MAX_BODY_BYTES) throw new HttpError(413, 'Vercel 版本单次导入最多 4 MB，请拆分备份');
  const reader = request.body?.getReader();
  if (!reader) throw new HttpError(400, '请求内容为空');
  const decoder = new TextDecoder();
  let size = 0; let text = '';
  while (true) {
    const part = await reader.read();
    if (part.done) break;
    size += part.value.byteLength;
    if (size > MAX_BODY_BYTES) { await reader.cancel(); throw new HttpError(413, 'Vercel 版本单次导入最多 4 MB，请拆分备份'); }
    text += decoder.decode(part.value, { stream: true });
  }
  try { return JSON.parse(text + decoder.decode()); } catch { throw new HttpError(400, 'JSON 格式错误'); }
}
function validateRange(start: string, end: string): void {
  if (!validDate(start) || !validDate(end) || start > end || Date.parse(end) - Date.parse(start) > 3660 * 86400000) throw new HttpError(400, '日期范围无效，单次查询最多支持十年');
}
function listQuery(url: URL): Record<string, unknown> {
  const values = url.searchParams;
  const query = {
    page: z.coerce.number().int().min(1).max(200).parse(values.get('page') ?? 1),
    q: z.string().max(100).parse(values.get('q') ?? ''), category: z.string().max(40).parse(values.get('category') ?? ''),
    status: z.enum(['all', 'stock', 'sold']).parse(values.get('status') ?? 'all'),
    dateType: z.enum(['boughtAt', 'soldAt']).parse(values.get('dateType') ?? 'boughtAt'),
    start: values.get('start') || null, end: values.get('end') || null,
  };
  if (query.start && !validDate(query.start) || query.end && !validDate(query.end)) throw new HttpError(400, '日期无效');
  if (query.start && query.end) validateRange(query.start, query.end);
  return Object.fromEntries(Object.entries(query).filter(([, value]) => value !== null));
}
export async function handleRequest(request: Request, env: ServerEnv = process.env, fetcher: Fetcher = fetch): Promise<Response> {
  const output: string[] = [];
  const secure = env.VERCEL === '1' || new URL(request.url).protocol === 'https:';
  let response: Response;
  try {
    const config = readConfig(env);
    checkOrigin(request, env);
    const url = new URL(request.url);
    const path = url.pathname;
    if (path === '/api/auth/session' && request.method === 'GET') {
      try { response = json({ user: user(await authenticate(request, config, secure, output, fetcher)) }); }
      catch (error) {
        if (!(error instanceof HttpError) || error.status !== 401) throw error;
        clearCookies(output, secure); response = json({ user: null });
      }
    } else if (path === '/api/auth/login' && request.method === 'POST') {
      response = json({ user: user(await login(config, await readBody(request), secure, output, fetcher)) });
    } else if (path === '/api/auth/logout' && request.method === 'POST') {
      await logout(request, config, fetcher); clearCookies(output, secure); response = json({ ok: true });
    } else {
      const identity = await authenticate(request, config, secure, output, fetcher);
      const invoke = (action: string, kind: string | null = null, id: string | null = null, body: unknown = null, query: Record<string, unknown> = {}) => rpc(config, identity, { p_action: action, p_kind: kind, p_id: id, p_body: body, p_query: query }, fetcher);
      if (request.method === 'GET' && path === '/api/revision') response = json(await invoke('revision'));
      else if (request.method === 'GET' && path === '/api/ledger') response = json(await invoke('snapshot'));
      else if (request.method === 'GET' && path === '/api/summary') {
        const start = url.searchParams.get('start') ?? ''; const end = url.searchParams.get('end') ?? '';
        validateRange(start, end); response = json(await invoke('summary', null, null, null, { start, end }));
      } else if (request.method === 'GET' && path === '/api/export') {
        const current = await invoke('snapshot') as { data: unknown; deletedGuides: unknown; deletedTrades: unknown };
        const backup = backupSchema.parse({ ...(current.data as object), deletedGuides: current.deletedGuides, deletedTrades: current.deletedTrades, exportedAt: new Date().toISOString() });
        response = json(backup);
      } else if (request.method === 'POST' && path === '/api/import') {
        response = json(await invoke('import', null, null, backupSchema.parse(await readBody(request)), { dryRun: url.searchParams.get('dryRun') === '1' }));
      } else {
        const match = /^\/api\/(trades|price-guides)(?:\/([^/]+))?(?:\/(restore))?$/.exec(path);
        if (!match) throw new HttpError(404, '接口不存在');
        const kind = match[1]; const id = match[2] ? idSchema.parse(match[2]) : null;
        if (request.method === 'GET' && !id) response = json(await invoke('list', kind, null, null, listQuery(url)));
        else if (request.method === 'POST' && !id) {
          const body = await readBody(request); const row = kind === 'trades' ? tradeSchema.parse(body) : guideSchema.parse(body);
          if (row.version !== 1 || row.deletedAt !== null) throw new HttpError(400, '新增记录必须从版本 1 开始，且不能标记删除');
          response = json(await invoke('create', kind, null, row), 201);
        } else if (id && !match[3] && request.method === 'PATCH') {
          const body = await readBody(request); z.object({ version: z.number().int().positive() }).passthrough().parse(body);
          const row = kind === 'trades' ? tradeSchema.parse(body) : guideSchema.parse(body);
          if (row.id !== id || row.deletedAt !== null) throw new HttpError(400, '记录 ID 或删除状态不允许修改');
          response = json(await invoke('edit', kind, id, row));
        } else if (id && !match[3] && request.method === 'DELETE') response = json(await invoke('delete', kind, id, versionSchema.parse(await readBody(request))));
        else if (id && match[3] && request.method === 'POST') response = json(await invoke('restore', kind, id, versionSchema.parse(await readBody(request))));
        else throw new HttpError(405, '请求方法不支持');
      }
    }
  } catch (error) {
    if (error instanceof HttpError) { if (error.status === 401) clearCookies(output, secure); response = json({ error: error.message }, error.status); }
    else if (error instanceof z.ZodError) response = json({ error: `数据校验失败：${error.issues[0]?.message ?? '格式不合法'}` }, 400);
    else response = json({ error: '服务暂时不可用，操作结果未确认，请刷新核对' }, 503);
  }
  response.headers.set('Cache-Control', 'no-store');
  response.headers.set('X-Content-Type-Options', 'nosniff');
  response.headers.set('X-Frame-Options', 'DENY');
  response.headers.set('Referrer-Policy', 'same-origin');
  for (const value of output) response.headers.append('Set-Cookie', value);
  return response;
}
