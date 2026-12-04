import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { shift, today, type IPriceGuide, type ITrade } from '../shared/ledger';

const setup = readFileSync(new URL('../supabase/setup.sql', import.meta.url), 'utf8');
const alice = '11111111-1111-4111-8111-111111111111';
const bob = '22222222-2222-4222-8222-222222222222';
let db: PGlite;
const guide = (id = 'g1', changes: Partial<IPriceGuide> = {}): IPriceGuide => ({
  id, name: 'Camera', category: 'Electronics', note: '', version: 1, deletedAt: null,
  minCents: 100, maxCents: 200, ...changes,
});
const trade = (id = 't1', changes: Partial<ITrade> = {}): ITrade => ({
  id, name: 'Camera', category: 'Electronics', note: '', version: 1, deletedAt: null,
  boughtAt: shift(today(), -10), buyCents: 10000, inShipCents: 500,
  soldAt: null, sellCents: null, outShipCents: 0, ...changes,
});
const backup = (guides: unknown[] = [], trades: unknown[] = [], deletedGuides: unknown[] = [], deletedTrades: unknown[] = []) =>
  ({ version: 1, guides, trades, deletedGuides, deletedTrades });
type Row = Record<string, unknown>;
type Snapshot = { revision: number; data: { version: number; guides: IPriceGuide[]; trades: ITrade[] }; deletedGuides: IPriceGuide[]; deletedTrades: ITrade[]; mode: string };
type Plan = { guides: number; trades: number; skipped: number; applied: boolean };
async function asUser<T>(owner: string | null, run: (tx: Parameters<Parameters<PGlite['transaction']>[0]>[0]) => Promise<T>, role = 'authenticated') {
  return db.transaction(async tx => {
    await tx.query("SELECT set_config('request.jwt.claim.sub', $1, true)", [owner ?? '']);
    await tx.exec(`SET LOCAL ROLE ${role}`);
    return run(tx);
  });
}
async function rpc<T = Row>(action: string, kind: string | null = null, id: string | null = null, body: unknown = null, query: unknown = {}, owner: string | null = alice): Promise<T> {
  return asUser(owner, async tx => {
    const result = await tx.query<{ result: T }>('SELECT public.ledger_request($1,$2,$3,$4::jsonb,$5::jsonb) AS result',
      [action, kind, id, body === null ? null : JSON.stringify(body), JSON.stringify(query)]);
    return result.rows[0].result;
  });
}
const snapshot = (owner = alice) => rpc<Snapshot>('snapshot', null, null, null, {}, owner);
const revision = () => rpc<{ revision: number }>('revision');
const code = (value: Promise<unknown>, expected = 'PT400') => expect(value).rejects.toMatchObject({ code: expected });

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated;
    CREATE SCHEMA auth;
    CREATE TABLE auth.users (id uuid PRIMARY KEY, email text, email_confirmed_at timestamptz);
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
      SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
    $$;
    GRANT USAGE ON SCHEMA public, auth TO anon, authenticated;
    GRANT EXECUTE ON FUNCTION auth.uid() TO anon, authenticated;
    INSERT INTO auth.users VALUES ('${alice}','owner@example.com',now()), ('${bob}','other@example.com',now());`);
  await db.exec(setup);
  await db.exec("INSERT INTO ledger_allowed_emails VALUES ('owner@example.com'),('other@example.com')");
});
beforeEach(async () => { await db.exec('TRUNCATE public.ledger_records, public.ledger_meta'); });
afterAll(async () => { await db.close(); });

describe('Supabase SQL installation and private RPC', () => {
  it('direct RPC and SELECT deny non-allowlisted or unconfirmed accounts', async () => {
    await rpc('create', 'price-guides', null, guide());
    await db.exec("DELETE FROM ledger_allowed_emails WHERE email='owner@example.com'");
    await code(rpc('snapshot'), 'PT403');
    expect(await asUser(alice, tx => tx.query('SELECT * FROM ledger_records'))).toMatchObject({ rows: [] });
    await db.exec("INSERT INTO ledger_allowed_emails VALUES ('owner@example.com'); UPDATE auth.users SET email_confirmed_at=NULL WHERE email='owner@example.com'");
    await code(rpc('snapshot'), 'PT403');
    expect(await asUser(alice, tx => tx.query('SELECT * FROM ledger_records'))).toMatchObject({ rows: [] });
    await db.exec("UPDATE auth.users SET email_confirmed_at=now() WHERE email='owner@example.com'");
    expect((await snapshot()).data.guides).toHaveLength(1);
    await code(asUser(alice, tx => tx.query("INSERT INTO ledger_allowed_emails VALUES ('evil@example.com')")), '42501');
  });
  it('starts empty, initializes only the current owner, and reruns without erasing data', async () => {
    expect((await db.query('SELECT * FROM ledger_meta')).rows).toEqual([]);
    expect(await snapshot()).toEqual({ revision: 0, data: { version: 1, guides: [], trades: [] }, deletedGuides: [], deletedTrades: [], mode: 'cloud' });
    await rpc('create', 'price-guides', null, guide());
    await db.exec(setup);
    expect((await snapshot()).data.guides).toEqual([guide()]);
    expect((await snapshot(bob)).revision).toBe(0);
  });

  it('enforces owner isolation even when another owner uses the same id', async () => {
    await rpc('create', 'trades', null, trade());
    expect((await snapshot(bob)).data.trades).toEqual([]);
    expect(await asUser(bob, tx => tx.query('SELECT * FROM ledger_records'))).toMatchObject({ rows: [] });
    expect(await asUser(bob, tx => tx.query('SELECT * FROM ledger_meta WHERE user_id=$1', [alice]))).toMatchObject({ rows: [] });
    await code(rpc('delete', 'trades', 't1', { version: 1 }, {}, bob), 'PT409');
    await rpc('create', 'trades', null, trade('t1', { name: 'Bob' }), {}, bob);
    expect((await snapshot()).data.trades[0].name).toBe('Camera');
    expect((await snapshot(bob)).data.trades[0].name).toBe('Bob');
  });

  it('denies anonymous execution, missing JWTs, helper calls and direct table mutations', async () => {
    await code(asUser(null, tx => tx.query("SELECT ledger_request('snapshot')"), 'anon'), '42501');
    await code(rpc('snapshot', null, null, null, {}, null), 'PT401');
    await code(asUser(null, tx => tx.query('SELECT * FROM ledger_records'), 'anon'), '42501');
    for (const helper of ["ledger_snapshot('" + bob + "'::uuid)", "ledger_valid('trades','{}'::jsonb)", "ledger_integer('1'::jsonb,0,2)", "ledger_date('2020-01-01')", "ledger_timestamp('null'::jsonb)"]) {
      await code(asUser(alice, tx => tx.query(`SELECT ${helper}`)), '42501');
    }
    await rpc('create', 'price-guides', null, guide());
    for (const statement of [
      'INSERT INTO ledger_records(user_id,kind,id,body) VALUES ($1,$2,$3,$4::jsonb)',
      'UPDATE ledger_records SET body=$4::jsonb WHERE user_id=$1 AND kind=$2 AND id=$3',
      'DELETE FROM ledger_records WHERE user_id=$1 AND kind=$2 AND id=$3 AND body=$4::jsonb',
    ]) await code(asUser(alice, tx => tx.query(statement, [alice, 'price-guides', 'g1', JSON.stringify(guide())])), '42501');
    await code(asUser(alice, tx => tx.query('UPDATE ledger_meta SET revision=999')), '42501');
    await code(asUser(alice, tx => tx.query('TRUNCATE ledger_records')), '42501');
    expect((await revision()).revision).toBe(1);
  });

  it('supports create/edit/delete/restore with idempotency and optimistic versions', async () => {
    expect(await rpc('create', 'trades', null, trade())).toEqual(trade());
    expect(await rpc('create', 'trades', null, trade())).toEqual(trade());
    expect((await revision()).revision).toBe(1);
    await code(rpc('create', 'trades', null, trade('t1', { note: 'different' })), 'PT409');
    const edited = await rpc<ITrade>('edit', 'trades', 't1', trade('t1', { note: 'edited' }));
    expect(edited.version).toBe(2);
    expect(await rpc('create', 'trades', null, trade('t1', { note: 'edited' }))).toEqual(edited);
    expect((await revision()).revision).toBe(2);
    await code(rpc('edit', 'trades', 't1', trade()), 'PT409');
    await code(rpc('restore', 'trades', 't1', { version: 2 }), 'PT409');
    const deleted = await rpc<ITrade>('delete', 'trades', 't1', { version: 2 });
    expect(deleted.version).toBe(3);
    expect(deleted.deletedAt).toMatch(/Z$/);
    expect((await snapshot()).deletedTrades).toEqual([deleted]);
    expect((await snapshot()).data.trades).toEqual([]);
    await code(rpc('delete', 'trades', 't1', { version: 3 }), 'PT409');
    await code(rpc('edit', 'trades', 't1', { ...edited, version: 3 }), 'PT409');
    const restored = await rpc<ITrade>('restore', 'trades', 't1', { version: 3 });
    expect(restored).toEqual({ ...edited, version: 4 });
    expect((await revision()).revision).toBe(4);
  });

  it('serializes competing same-version requests: exactly one mutation succeeds', async () => {
    await rpc('create', 'price-guides', null, guide());
    const results = await Promise.allSettled([
      rpc('edit', 'price-guides', 'g1', guide('g1', { note: 'first' })),
      rpc('edit', 'price-guides', 'g1', guide('g1', { note: 'second' })),
    ]);
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.find(r => r.status === 'rejected')).toMatchObject({ reason: { code: 'PT409' } });
    expect((await snapshot()).data.guides[0].version).toBe(2);
    expect((await revision()).revision).toBe(2);
    const definition = await db.query<{ definition: string }>("SELECT pg_get_functiondef('ledger_request(text,text,text,jsonb,jsonb)'::regprocedure) AS definition");
    expect(definition.rows[0].definition).toContain('WHERE user_id = auth.uid() FOR UPDATE');
  });

  it('reads its own writes inside the REST transaction and rolls back rows and revision together', async () => {
    await code(asUser(alice, async tx => {
      await tx.query("SELECT ledger_request('create','price-guides',NULL,$1::jsonb)", [JSON.stringify(guide())]);
      const current = await tx.query<{ snapshot: Snapshot }>("SELECT ledger_request('snapshot') AS snapshot");
      expect(current.rows[0].snapshot.revision).toBe(1);
      expect(current.rows[0].snapshot.data.guides).toEqual([guide()]);
      await tx.query("SELECT ledger_request('create','price-guides',NULL,$1::jsonb)", [JSON.stringify(guide('g1', { note: 'conflict' }))]);
    }), 'PT409');
    expect((await snapshot()).data.guides).toEqual([]);
    expect((await revision()).revision).toBe(0);
  });
});

describe('independent database constraints and direct RPC validation', () => {
  it('requires every domain field even when called without the API parser defaults', async () => {
    for (const [kind, source] of [['trades', trade()], ['price-guides', guide()]] as const) {
      for (const field of Object.keys(source)) {
        const body: Row = { ...source };
        delete body[field];
        await code(rpc('create', kind, null, body));
        await code(db.query('INSERT INTO ledger_records(user_id,kind,id,body) VALUES ($1,$2,$3,$4::jsonb)',
          [alice, kind, source.id, JSON.stringify(body)]), '23514');
      }
    }
    expect((await revision()).revision).toBe(0);
  });
  const invalidGuides: [string, unknown][] = [
    ['missing required field', { ...guide(), note: undefined }],
    ['unknown field', { ...guide(), owner: bob }],
    ['invalid id', guide('bad/id')], ['empty id', guide('')], ['long id', guide('x'.repeat(101))],
    ['negative amount', guide('g1', { minCents: -1 })], ['fractional amount', guide('g1', { minCents: 1.5 })],
    ['string amount', { ...guide(), minCents: '1' }], ['amount cap', guide('g1', { maxCents: 1000000000 })],
    ['reversed prices', guide('g1', { minCents: 201 })], ['null amount', { ...guide(), maxCents: null }],
    ['zero version', guide('g1', { version: 0 })], ['fractional version', guide('g1', { version: 1.5 })],
    ['string version', { ...guide(), version: '1' }], ['blank name', guide('g1', { name: '   ' })],
    ['long name', guide('g1', { name: 'x'.repeat(81) })], ['wrong name type', { ...guide(), name: 4 }],
    ['blank category', guide('g1', { category: '' })], ['long category', guide('g1', { category: 'x'.repeat(41) })],
    ['wrong category type', { ...guide(), category: false }], ['long note', guide('g1', { note: 'x'.repeat(501) })],
    ['null note', { ...guide(), note: null }], ['invalid deleted day', guide('g1', { deletedAt: '2024-02-30T00:00:00Z' })],
    ['non-Z deletion', guide('g1', { deletedAt: '2024-01-01T00:00:00+00:00' })],
    ['invalid deletion time', guide('g1', { deletedAt: '2024-01-01T24:00:00Z' })],
  ];
  const invalidTrades: [string, unknown][] = [
    ['impossible bought date', trade('t1', { boughtAt: '2024-02-30' })],
    ['non-ISO bought date', trade('t1', { boughtAt: '2024-1-1' })],
    ['future bought date', trade('t1', { boughtAt: '9999-12-31' })],
    ['nonstring bought date', { ...trade(), boughtAt: 20240101 }],
    ['negative buy', trade('t1', { buyCents: -1 })], ['fractional inShip', trade('t1', { inShipCents: 0.1 })],
    ['invalid outShip', trade('t1', { soldAt: today(), sellCents: 20, outShipCents: 1000000000 })],
    ['stock sale amount', trade('t1', { sellCents: 20 })], ['stock shipping', trade('t1', { outShipCents: 1 })],
    ['sale without amount', trade('t1', { soldAt: today() })],
    ['sale before purchase', trade('t1', { soldAt: shift(today(), -11), sellCents: 20 })],
    ['future sale', trade('t1', { soldAt: '9999-12-31', sellCents: 20 })],
    ['invalid sold day', trade('t1', { soldAt: '2024-02-30', sellCents: 20 })],
    ['string sale amount', { ...trade(), soldAt: today(), sellCents: '20' }],
    ['fractional sale amount', trade('t1', { soldAt: today(), sellCents: 1.5 })],
  ];
  it.each([...invalidGuides.map(([name, body]) => [name, 'price-guides', body] as const),
    ...invalidTrades.map(([name, body]) => [name, 'trades', body] as const)])('rejects %s in RPC AND owner SQL insert', async (_name, kind, body) => {
    await code(rpc('create', kind, null, body));
    await code(db.query('INSERT INTO ledger_records(user_id,kind,id,body) VALUES ($1,$2,$3,$4::jsonb)',
      [alice, kind, 'g1' === (body as Row).id ? 'g1' : (body as Row).id ?? 'bad', JSON.stringify(body)]), '23514');
    expect((await revision()).revision).toBe(0);
  });

  it('validates valid boundaries and independently constrains the primary-key body id', async () => {
    const row = guide('g1', { name: 'x'.repeat(80), category: 'x'.repeat(40), note: 'x'.repeat(500), minCents: 0, maxCents: 999999999 });
    await rpc('create', 'price-guides', null, row);
    await code(db.query('INSERT INTO ledger_records(user_id,kind,id,body) VALUES ($1,$2,$3,$4::jsonb)',
      [alice, 'price-guides', 'different', JSON.stringify(row)]), '23514');
    await code(rpc('create', 'price-guides', null, guide('other', { version: 2 })));
    await code(rpc('create', 'price-guides', null, guide('other', { deletedAt: '2024-01-01T00:00:00Z' })));
    await code(rpc('edit', 'price-guides', 'different', row));
    await code(rpc('delete', 'price-guides', 'g1', { version: 1, user_id: bob }));
    await code(rpc('delete', 'price-guides', 'g1', { version: '1' }));
    await code(rpc('seed'));
    await code(rpc('list', 'other'));
    await code(rpc('list', 'trades', null, null, null));
    await rpc('create', 'trades', null, trade('zero', { boughtAt: '2024-02-29', soldAt: '2024-02-29',
      buyCents: 0, inShipCents: 0, sellCents: 0, outShipCents: 0 }));
    expect((await snapshot()).data.trades[0].sellCents).toBe(0);
  });
});

describe('atomic import', () => {
  it('preflights without writes, adds atomically, preserves versions/tombstones and skips only version differences', async () => {
    const deleted = guide('gone', { version: 7, deletedAt: '2024-01-01T00:00:00.000Z' });
    const payload = backup([guide()], [trade('t1', { version: 9 })], [deleted]);
    expect(await rpc<Plan>('import', null, null, payload, { dryRun: true })).toEqual({ guides: 2, trades: 1, skipped: 0, applied: false });
    expect((await snapshot()).revision).toBe(0);
    expect((await snapshot()).data.trades).toEqual([]);
    expect(await rpc<Plan>('import', null, null, payload)).toEqual({ guides: 2, trades: 1, skipped: 0, applied: true });
    expect((await snapshot()).revision).toBe(1);
    expect((await snapshot()).deletedGuides).toEqual([deleted]);
    expect((await snapshot()).data.trades[0].version).toBe(9);
    expect(await rpc<Plan>('import', null, null, backup([guide('g1', { version: 4 })], [trade()], [deleted]))).toEqual({ guides: 0, trades: 0, skipped: 3, applied: true });
    expect((await revision()).revision).toBe(1);
    expect((await rpc<IPriceGuide>('restore', 'price-guides', 'gone', { version: 7 })).version).toBe(8);
    await code(rpc('import', null, null, payload), 'PT409');
    expect((await revision()).revision).toBe(2);
  });

  it('rolls back new records and revision on conflict, including dryRun', async () => {
    await rpc('create', 'trades', null, trade());
    const before = await snapshot();
    const payload = backup([guide('new')], [trade('new'), trade('t1', { note: 'conflict' })]);
    for (const dryRun of [true, false]) {
      await code(rpc('import', null, null, payload, { dryRun }), 'PT409');
      expect(await snapshot()).toEqual(before);
    }
    await rpc('import', null, null, backup([], [trade()]), { dryRun: true });
    await rpc('edit', 'trades', 't1', trade('t1', { note: 'changed' }));
    await code(rpc('import', null, null, backup([], [trade()])), 'PT409');
    expect((await revision()).revision).toBe(2);
  });

  it('rejects duplicates, bad classifications, malformed arrays and unknown metadata before applying anything', async () => {
    for (const payload of [
      backup([guide(), guide()]), backup([guide()], [], [guide()]), backup([], [], [guide()]),
      backup([guide('g1', { deletedAt: '2024-01-01T00:00:00Z' })]),
      backup([guide('ok')], [trade('bad', { buyCents: -1 })]),
      { version: 2, guides: [], trades: [] }, { version: 1, guides: null, trades: [] },
      { version: 1, guides: [], trades: [], deletedGuides: null },
      { version: 1, guides: [], trades: [], exportedAt: 'wrong' },
      { version: 1, guides: [], trades: [], user_id: bob },
    ]) {
      await code(rpc('import', null, null, payload));
      expect((await snapshot()).data.guides).toEqual([]);
      expect((await revision()).revision).toBe(0);
    }
    await code(rpc('import', null, null, backup(), { dryRun: 'true' }));
    expect(await rpc('import', null, null, { version: 1, guides: [], trades: [] })).toEqual({ guides: 0, trades: 0, skipped: 0, applied: true });
  });

  it('counts tombstones against the per-kind cap and rolls back a cross-kind import at the cap', async () => {
    const tombstone = guide('g1', { deletedAt: '2024-01-01T00:00:00Z' });
    await db.query(`INSERT INTO ledger_records(user_id,kind,id,body)
      SELECT $1::uuid,'price-guides','g'||n,jsonb_set($2::jsonb,'{id}',to_jsonb('g'||n)) FROM generate_series(1,10000) n`, [alice, JSON.stringify(tombstone)]);
    await code(rpc('create', 'price-guides', null, guide('overflow')), 'PT413');
    await code(rpc('import', null, null, backup([guide('overflow')], [trade('new')])), 'PT413');
    expect((await snapshot()).data.trades).toEqual([]);
    expect((await revision()).revision).toBe(0);
    await rpc('create', 'trades', null, trade());
    await rpc('create', 'price-guides', null, guide('bob'), {}, bob);
    expect((await snapshot(bob)).data.guides).toHaveLength(1);
  });
});

describe('list and integer financial summaries', () => {
  it('reserves metadata space so a ledger at capacity can still delete and restore', async () => {
    const rows = Array.from({ length: 6000 }, (_, index) => guide(`boundary${index}`, { note: 'x'.repeat(300) }));
    const measured = await db.query<{ bytes: number }>("SELECT sum(octet_length((value-ARRAY['deletedAt','version'])::text)+128)::integer AS bytes FROM jsonb_array_elements($1::jsonb)", [JSON.stringify(rows)]);
    let remaining = 3670016 - measured.rows[0].bytes;
    expect(remaining).toBeGreaterThan(0);
    for (const row of rows) {
      const extra = Math.min(500 - row.note.length, remaining);
      row.note += 'x'.repeat(extra); remaining -= extra;
      if (remaining === 0) break;
    }
    expect(remaining).toBe(0);
    await rpc('import', null, null, backup(rows));
    const removed = await rpc<IPriceGuide>('delete', 'price-guides', rows[0].id, { version: 1 });
    expect(removed.deletedAt).not.toBeNull();
    expect(await rpc('restore', 'price-guides', rows[0].id, { version: 2 })).toEqual({ ...rows[0], version: 3 });
    expect((await revision()).revision).toBe(3);
  });
  it('bulk-imports 10000 compact records without per-row JSON accumulation', async () => {
    const rows = Array.from({ length: 10000 }, (_, index) => guide(`bulk${index}`));
    expect(await rpc('import', null, null, backup(rows))).toEqual({ guides: 10000, trades: 0, skipped: 0, applied: true });
    expect((await snapshot()).data.guides).toHaveLength(10000);
    expect((await revision()).revision).toBe(1);
  });
  it('rejects oversized ledgers during both preflight and apply without leaving rows', async () => {
    const rows = Array.from({ length: 5000 }, (_, index) => guide(`large${index}`, { name: 'n'.repeat(80), category: 'c'.repeat(40), note: 'x'.repeat(500) }));
    await code(rpc('import', null, null, backup(rows), { dryRun: true }), 'PT413');
    await code(rpc('import', null, null, backup(rows)), 'PT413');
    expect((await snapshot()).data.guides).toEqual([]);
    expect((await revision()).revision).toBe(0);
  });
  it('paginates deterministically, escapes literal wildcard searches, filters exact category and sale dates', async () => {
    const rows = Array.from({ length: 52 }, (_, i) => trade(`t${String(i).padStart(3, '0')}`));
    rows[0] = trade('t000', { name: '100%_\\literal', soldAt: today(), sellCents: 12000 });
    rows[1] = trade('t001', { category: 'Electronics extra' });
    await rpc('import', null, null, backup([], rows));
    expect(await rpc('list', 'trades', null, null, { page: 2 })).toMatchObject({ total: 52, page: 2, pageSize: 50, rows: [rows[50], rows[51]] });
    expect(await rpc('list', 'trades', null, null, { q: '%_\\' })).toMatchObject({ total: 1, rows: [rows[0]] });
    expect(await rpc('list', 'trades', null, null, { category: 'Electronics' })).toMatchObject({ total: 51 });
    expect(await rpc('list', 'trades', null, null, { status: 'stock' })).toMatchObject({ total: 51 });
    expect(await rpc('list', 'trades', null, null, { status: 'sold', dateType: 'soldAt', start: today(), end: today() })).toMatchObject({ total: 1, rows: [rows[0]] });
    await rpc('delete', 'trades', 't000', { version: 1 });
    expect(await rpc('list', 'trades', null, null, { q: '%' })).toMatchObject({ total: 0 });
    for (const query of [{ page: 0 }, { page: 201 }, { page: 1.5 }, { page: null }, { pageSize: 20 }, { q: 1 }, { q: 'x'.repeat(101) },
      { category: 'x'.repeat(41) }, { status: 'deleted' }, { dateType: 'other' }, { start: '2024-02-30' },
      { start: '2024-02-01', end: '2024-01-01' }, { start: '2000-01-01', end: '2020-01-01' }, { user_id: bob }]) {
      await code(rpc('list', 'trades', null, null, query));
    }
  });

  it('uses full costs for cross-period sales, excludes deleted rows and aggregates days/ranking with integer cents', async () => {
    const start = shift(today(), -2);
    const cross = trade('cross', { soldAt: start, sellCents: 14000, outShipCents: 300 });
    const loss = trade('loss', { name: 'Loss', boughtAt: start, soldAt: today(), sellCents: 9000, outShipCents: 300 });
    const stock = trade('stock', { boughtAt: today(), buyCents: 999999999, inShipCents: 999999999 });
    const deleted = trade('deleted', { soldAt: today(), sellCents: 999999999, deletedAt: '2024-01-01T00:00:00Z' });
    await rpc('import', null, null, backup([], [cross, loss, stock], [], [deleted]));
    await rpc('create', 'trades', null, trade('bob', { boughtAt: today(), soldAt: today(), sellCents: 999999999 }), {}, bob);
    expect(await rpc('summary', null, null, null, { start, end: today() })).toEqual({
      incomingCount: 2, purchase: 2000010498, outgoingCount: 2, revenue: 23000, totalProfit: 1400, revision: 1,
      ranking: [{ name: 'Camera', category: 'Electronics', count: 1, revenue: 14000, profit: 3200 }, { name: 'Loss', category: 'Electronics', count: 1, revenue: 9000, profit: -1800 }],
      days: [
        { day: today(), incomingCount: 1, purchase: 1999999998, outgoingCount: 1, revenue: 9000, totalProfit: -1800 },
        { day: start, incomingCount: 1, purchase: 10500, outgoingCount: 1, revenue: 14000, totalProfit: 3200 },
      ],
    });
    expect(await rpc('summary', null, null, null, { start: '2000-01-01', end: '2000-01-01' })).toMatchObject({ incomingCount: 0, purchase: 0, outgoingCount: 0, revenue: 0, totalProfit: 0, ranking: [], days: [] });
    await code(rpc('summary', null, null, null, {}));
    await code(rpc('summary', null, null, null, { start, end: today(), q: 'Camera' }));
  });
});
