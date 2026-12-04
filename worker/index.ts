import { z } from 'zod';
import { backupSchema, guideSchema, tradeSchema, MAX_RECORDS, seed, validDate, type IPriceGuide, type ITrade, type LedgerBackup } from '../shared/ledger';
import { authenticate, checkOrigin, HttpError, isLocal, type AuthEnv } from './auth';

export interface Env extends AuthEnv { DB: D1Database; ASSETS: Fetcher }
type Kind = 'trades' | 'price-guides';
type Row = Record<string, string | number | null>;
type Entity = ITrade | IPriceGuide;
const fields = {
  trades: { table: 'trades', columns: ['name', 'category', 'note', 'bought_at', 'buy_cents', 'in_ship_cents', 'sold_at', 'sell_cents', 'out_ship_cents'], keys: ['name', 'category', 'note', 'boughtAt', 'buyCents', 'inShipCents', 'soldAt', 'sellCents', 'outShipCents'] },
  'price-guides': { table: 'price_guides', columns: ['name', 'category', 'note', 'min_cents', 'max_cents'], keys: ['name', 'category', 'note', 'minCents', 'maxCents'] },
};
const versionSchema = z.object({ version: z.number().int().positive() }).strict();
const idSchema = z.string().min(1).max(100).regex(/^[a-zA-Z0-9_-]+$/);
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json; charset=utf-8' } });
const revisionUpdate = (db: D1Database) => db.prepare('UPDATE ledger_meta SET revision=revision+1 WHERE id=1 AND changes()>0');

function mapRow(kind: Kind, row: Row): Entity {
  const base = { id: row.id, name: row.name, category: row.category, note: row.note, version: row.version, deletedAt: row.deleted_at };
  return kind === 'trades' ? tradeSchema.parse({ ...base, boughtAt: row.bought_at, buyCents: row.buy_cents, inShipCents: row.in_ship_cents, soldAt: row.sold_at, sellCents: row.sell_cents, outShipCents: row.out_ship_cents })
    : guideSchema.parse({ ...base, minCents: row.min_cents, maxCents: row.max_cents });
}
function values(kind: Kind, row: Entity): (string | number | null)[] {
  return fields[kind].keys.map(key => (row as unknown as Row)[key]);
}
function sameRecord(kind: Kind, first: Entity, second: Entity): boolean {
  return JSON.stringify(values(kind, first)) === JSON.stringify(values(kind, second)) && first.deletedAt === second.deletedAt;
}
async function readJson(request: Request): Promise<unknown> {
  if (!request.headers.get('Content-Type')?.startsWith('application/json')) throw new HttpError(415, '请提交 JSON 数据');
  const limit = 16 * 1024 * 1024;
  if (Number(request.headers.get('Content-Length')) > limit) throw new HttpError(413, '请求超过 16 MB 上限');
  const reader = request.body?.getReader();
  if (!reader) throw new HttpError(400, '请求内容为空');
  const decoder = new TextDecoder();
  let length = 0;
  let text = '';
  while (true) {
    const part = await reader.read();
    if (part.done) break;
    length += part.value.byteLength;
    if (length > limit) { await reader.cancel(); throw new HttpError(413, '请求超过 16 MB 上限'); }
    text += decoder.decode(part.value, { stream: true });
  }
  text += decoder.decode();
  try { return JSON.parse(text); } catch { throw new HttpError(400, 'JSON 格式错误'); }
}
async function snapshot(db: D1Database) {
  const result = await db.batch<Row>([
    db.prepare('SELECT * FROM price_guides ORDER BY created_at DESC, id LIMIT ?').bind(MAX_RECORDS + 1),
    db.prepare('SELECT * FROM trades ORDER BY bought_at DESC, id LIMIT ?').bind(MAX_RECORDS + 1),
    db.prepare('SELECT revision FROM ledger_meta WHERE id=1'),
  ]);
  if (result[0].results.length > MAX_RECORDS || result[1].results.length > MAX_RECORDS) throw new HttpError(413, '账本超过当前版本读取上限');
  const guides = result[0].results.map(row => mapRow('price-guides', row) as IPriceGuide);
  const trades = result[1].results.map(row => mapRow('trades', row) as ITrade);
  return {
    revision: Number(result[2].results[0].revision),
    data: { version: 1 as const, guides: guides.filter(row => !row.deletedAt), trades: trades.filter(row => !row.deletedAt) },
    deletedGuides: guides.filter(row => row.deletedAt), deletedTrades: trades.filter(row => row.deletedAt),
  };
}
async function createRecord(db: D1Database, kind: Kind, row: Entity): Promise<Entity> {
  if (row.deletedAt !== null || row.version !== 1) throw new HttpError(400, '新增记录必须从版本 1 开始，且不能标记删除');
  const config = fields[kind];
  const columns = ['id', ...config.columns, ...(kind === 'trades' ? ['request_key'] : [])];
  const params = [row.id, ...values(kind, row), ...(kind === 'trades' ? [row.id] : [])];
  const result = await db.batch<Row>([
    db.prepare(`INSERT INTO ${config.table} (${columns.join(',')}) SELECT ${params.map(() => '?').join(',')} WHERE (SELECT COUNT(*) FROM ${config.table})<? ON CONFLICT(id) DO NOTHING`).bind(...params, MAX_RECORDS),
    revisionUpdate(db), db.prepare(`SELECT * FROM ${config.table} WHERE id=?`).bind(row.id),
  ]);
  if (!result[2].results.length) throw new HttpError(413, '记录数达到当前版本上限');
  const existing = mapRow(kind, result[2].results[0]);
  if (!sameRecord(kind, existing, row)) throw new HttpError(409, '重复请求的内容不一致，请刷新后核对');
  return existing;
}
async function mutateRecord(db: D1Database, kind: Kind, id: string, body: unknown, action: 'edit' | 'delete' | 'restore'): Promise<Entity> {
  const config = fields[kind];
  if (action === 'edit') z.object({ version: z.number().int().positive() }).passthrough().parse(body);
  const row = action === 'edit' ? (kind === 'trades' ? tradeSchema.parse(body) : guideSchema.parse(body)) : versionSchema.parse(body);
  if (action === 'edit' && ('id' in row && row.id !== id || 'deletedAt' in row && row.deletedAt !== null)) throw new HttpError(400, '记录 ID 或删除状态不允许修改');
  const assignment = action === 'edit' ? config.columns.map(column => `${column}=?`).join(',') : 'deleted_at=?';
  const params = action === 'edit' ? values(kind, row as Entity) : [action === 'delete' ? new Date().toISOString() : null];
  const result = await db.batch<Row>([
    db.prepare(`UPDATE ${config.table} SET ${assignment},version=version+1,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=? AND version=? AND deleted_at IS ${action === 'restore' ? 'NOT NULL' : 'NULL'}`).bind(...params, id, row.version),
    revisionUpdate(db), db.prepare(`SELECT * FROM ${config.table} WHERE id=?`).bind(id),
  ]);
  if (result[0].meta.changes !== 1) throw new HttpError(409, '记录已被其他页面修改或删除，请刷新后重新操作');
  return mapRow(kind, result[2].results[0]);
}
async function importBackup(db: D1Database, backup: LedgerBackup, dryRun: boolean, requireEmpty = false) {
  const current = await snapshot(db);
  if (requireEmpty && (current.data.guides.length || current.data.trades.length || current.deletedGuides.length || current.deletedTrades.length)) throw new HttpError(409, '仅空账本可以载入示例');
  const additions: { kind: Kind; row: Entity }[] = [];
  let skipped = 0;
  for (const kind of ['trades', 'price-guides'] as const) {
    const existing = kind === 'trades' ? [...current.data.trades, ...current.deletedTrades] : [...current.data.guides, ...current.deletedGuides];
    const incoming = kind === 'trades' ? [...backup.trades, ...backup.deletedTrades] : [...backup.guides, ...backup.deletedGuides];
    const byId = new Map(existing.map(row => [row.id, row]));
    let count = existing.length;
    for (const row of incoming) {
      const prior = byId.get(row.id);
      if (prior) {
        if (!sameRecord(kind, prior, row)) throw new HttpError(409, `记录 ${row.id} 与现有账本冲突，未导入任何数据`);
        skipped += 1;
      } else { additions.push({ kind, row }); count += 1; }
    }
    if (count > MAX_RECORDS) throw new HttpError(413, '导入后记录数超过上限');
  }
  const plan = { guides: additions.filter(item => item.kind === 'price-guides').length, trades: additions.filter(item => item.kind === 'trades').length, skipped };
  if (dryRun || !additions.length) return { ...plan, applied: !dryRun };
  const statements = (['trades', 'price-guides'] as const).flatMap(kind => {
    const config = fields[kind];
    const columns = ['id', ...config.columns, 'deleted_at', 'version', ...(kind === 'trades' ? ['request_key'] : [])];
    const keys = ['id', ...config.keys, 'deletedAt', 'version', ...(kind === 'trades' ? ['id'] : [])];
    const chunks: Entity[][] = [];
    let chunk: Entity[] = []; let bytes = 2;
    const encoder = new TextEncoder();
    for (const item of additions.filter(item => item.kind === kind)) {
      const size = encoder.encode(JSON.stringify(item.row)).byteLength + 1;
      if (bytes + size > 1024 * 1024 && chunk.length) { chunks.push(chunk); chunk = []; bytes = 2; }
      chunk.push(item.row); bytes += size;
    }
    if (chunk.length) chunks.push(chunk);
    return chunks.map(records => db.prepare(`INSERT INTO ${config.table} (${columns.join(',')}) SELECT ${keys.map(key => `json_extract(value,'$.${key}')`).join(',')} FROM json_each(?) WHERE (SELECT revision FROM ledger_meta WHERE id=1)=?`)
      .bind(JSON.stringify(records), current.revision));
  });
  statements.push(db.prepare('UPDATE ledger_meta SET revision=revision+1 WHERE id=1 AND revision=?').bind(current.revision));
  const result = await db.batch(statements);
  if (result[result.length - 1].meta.changes !== 1) throw new HttpError(409, '导入期间账本发生变化，未写入任何数据，请重新预检');
  return { ...plan, applied: true };
}
function validateRange(start: string, end: string): void {
  if (!validDate(start) || !validDate(end) || start > end) throw new HttpError(400, '日期范围无效');
  if (Date.parse(end) - Date.parse(start) > 3660 * 86400000) throw new HttpError(400, '单次查询最多支持十年');
}
async function financialSummary(db: D1Database, start: string, end: string) {
  validateRange(start, end);
  const result = await db.batch<Record<string, string | number>>([
    db.prepare('SELECT COUNT(*) AS incomingCount,COALESCE(SUM(buy_cents+in_ship_cents),0) AS purchase FROM trades WHERE deleted_at IS NULL AND bought_at BETWEEN ? AND ?').bind(start, end),
    db.prepare('SELECT COUNT(*) AS outgoingCount,COALESCE(SUM(sell_cents),0) AS revenue,COALESCE(SUM(profit_cents),0) AS totalProfit FROM trade_financials WHERE sold_at BETWEEN ? AND ?').bind(start, end),
    db.prepare('SELECT name,category,COUNT(*) AS count,SUM(sell_cents) AS revenue,SUM(profit_cents) AS profit FROM trade_financials WHERE sold_at BETWEEN ? AND ? GROUP BY category,name ORDER BY count DESC,revenue DESC,category,name').bind(start, end),
    db.prepare(`SELECT day,SUM(incomingCount) AS incomingCount,SUM(purchase) AS purchase,SUM(outgoingCount) AS outgoingCount,SUM(revenue) AS revenue,SUM(totalProfit) AS totalProfit FROM (
      SELECT bought_at AS day,COUNT(*) AS incomingCount,SUM(buy_cents+in_ship_cents) AS purchase,0 AS outgoingCount,0 AS revenue,0 AS totalProfit FROM trades WHERE deleted_at IS NULL AND bought_at BETWEEN ? AND ? GROUP BY bought_at
      UNION ALL SELECT sold_at AS day,0,0,COUNT(*),SUM(sell_cents),SUM(profit_cents) FROM trade_financials WHERE sold_at BETWEEN ? AND ? GROUP BY sold_at
    ) GROUP BY day ORDER BY day DESC`).bind(start, end, start, end),
    db.prepare('SELECT revision FROM ledger_meta WHERE id=1'),
  ]);
  return { ...result[0].results[0], ...result[1].results[0], ranking: result[2].results, days: result[3].results, revision: result[4].results[0].revision };
}
async function listRecords(db: D1Database, kind: Kind, url: URL) {
  const query = url.searchParams;
  const page = z.coerce.number().int().min(1).max(200).parse(query.get('page') ?? 1);
  const search = z.string().max(100).parse(query.get('q') ?? '').replace(/[\\%_]/g, '\\$&');
  const category = z.string().max(40).parse(query.get('category') ?? '');
  const status = z.enum(['all', 'stock', 'sold']).parse(query.get('status') ?? 'all');
  const dateType = z.enum(['boughtAt', 'soldAt']).parse(query.get('dateType') ?? 'boughtAt');
  const clauses = ['deleted_at IS NULL', "(name||' '||category||' '||note) LIKE ? ESCAPE '\\'"];
  const params: (string | number)[] = [`%${search}%`];
  if (category) { clauses.push('category=?'); params.push(category); }
  if (kind === 'trades') {
    if (status !== 'all') clauses.push(`sold_at IS ${status === 'stock' ? 'NULL' : 'NOT NULL'}`);
    const start = query.get('start'); const end = query.get('end');
    if (start && end) validateRange(start, end);
    const column = dateType === 'boughtAt' ? 'bought_at' : 'sold_at';
    for (const [value, comparison] of [[start, '>='], [end, '<=']]) {
      if (value) { if (!validDate(value)) throw new HttpError(400, '日期无效'); clauses.push(`${column}${comparison}?`); params.push(value); }
    }
  }
  const table = fields[kind].table;
  const result = await db.batch<Row>([
    db.prepare(`SELECT * FROM ${table} WHERE ${clauses.join(' AND ')} ORDER BY ${kind === 'trades' ? 'bought_at' : 'created_at'} DESC,id LIMIT 50 OFFSET ?`).bind(...params, (page - 1) * 50),
    db.prepare(`SELECT COUNT(*) AS total FROM ${table} WHERE ${clauses.join(' AND ')}`).bind(...params),
  ]);
  return { rows: result[0].results.map(row => mapRow(kind, row)), total: Number(result[1].results[0].total), page, pageSize: 50 };
}
async function api(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;
  if (request.method === 'GET' && path === '/api/revision') return json({ revision: await env.DB.prepare('SELECT revision FROM ledger_meta WHERE id=1').first('revision') });
  if (request.method === 'GET' && path === '/api/ledger') return json({ ...await snapshot(env.DB), mode: isLocal(request, env) ? 'local' : 'cloud' });
  if (request.method === 'GET' && path === '/api/summary') return json(await financialSummary(env.DB, url.searchParams.get('start') ?? '', url.searchParams.get('end') ?? ''));
  if (request.method === 'GET' && path === '/api/export') {
    const current = await snapshot(env.DB);
    return json({ ...current.data, deletedGuides: current.deletedGuides, deletedTrades: current.deletedTrades, exportedAt: new Date().toISOString() });
  }
  if (request.method === 'POST' && path === '/api/import') return json(await importBackup(env.DB, backupSchema.parse(await readJson(request)), url.searchParams.get('dryRun') === '1'));
  if (request.method === 'POST' && path === '/api/demo' && isLocal(request, env)) return json(await importBackup(env.DB, backupSchema.parse(seed()), false, true));
  const match = /^\/api\/(trades|price-guides)(?:\/([^/]+))?(?:\/(restore))?$/.exec(path);
  if (!match) throw new HttpError(404, '接口不存在');
  const kind = match[1] as Kind;
  const id = match[2] ? idSchema.parse(match[2]) : null;
  if (request.method === 'GET' && !id) return json(await listRecords(env.DB, kind, url));
  if (request.method === 'POST' && !id) {
    const body = await readJson(request);
    return json(await createRecord(env.DB, kind, kind === 'trades' ? tradeSchema.parse(body) : guideSchema.parse(body)), 201);
  }
  if (id && !match[3] && ['PATCH', 'DELETE'].includes(request.method)) return json(await mutateRecord(env.DB, kind, id, await readJson(request), request.method === 'PATCH' ? 'edit' : 'delete'));
  if (id && match[3] && request.method === 'POST') return json(await mutateRecord(env.DB, kind, id, await readJson(request), 'restore'));
  throw new HttpError(405, '请求方法不支持');
}
export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    let response: Response;
    try {
      await authenticate(request, env);
      checkOrigin(request, env);
      response = new URL(request.url).pathname.startsWith('/api/') ? await api(request, env) : await env.ASSETS.fetch(request);
    } catch (error) {
      if (error instanceof HttpError) response = json({ error: error.message }, error.status);
      else if (error instanceof z.ZodError) response = json({ error: `数据校验失败：${error.issues[0]?.message ?? '格式不合法'}` }, 400);
      else response = json({ error: '数据库暂时不可用，请稍后重试；未确认成功前不要重复创建新记录' }, 503);
    }
    const secured = new Response(response.body, response);
    secured.headers.set('Cache-Control', 'no-store');
    secured.headers.set('X-Content-Type-Options', 'nosniff');
    secured.headers.set('X-Frame-Options', 'DENY');
    secured.headers.set('Referrer-Policy', 'same-origin');
    secured.headers.set('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'");
    return secured;
  },
};
