-- 正式版与本地 D1 共用的数据模型。
-- 金额单位：人民币分。业务日期：Asia/Shanghai自然日ISO文本。
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS ledger_meta (id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL DEFAULT 0);
INSERT OR IGNORE INTO ledger_meta(id,revision) VALUES(1,0);
CREATE TABLE IF NOT EXISTS price_guides (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 80),
  category TEXT NOT NULL CHECK(length(category) BETWEEN 1 AND 40),
  min_cents INTEGER NOT NULL CHECK(typeof(min_cents)='integer' AND min_cents BETWEEN 0 AND 999999999),
  max_cents INTEGER NOT NULL CHECK(typeof(max_cents)='integer' AND max_cents BETWEEN min_cents AND 999999999),
  note TEXT NOT NULL DEFAULT '' CHECK(length(note)<=500),
  version INTEGER NOT NULL DEFAULT 1 CHECK(version>=1),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  deleted_at TEXT
);
CREATE TABLE IF NOT EXISTS trades (
  id TEXT PRIMARY KEY,
  request_key TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 80),
  category TEXT NOT NULL CHECK(length(category) BETWEEN 1 AND 40),
  bought_at TEXT NOT NULL CHECK(length(bought_at)=10 AND bought_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  buy_cents INTEGER NOT NULL CHECK(typeof(buy_cents)='integer' AND buy_cents BETWEEN 0 AND 999999999),
  in_ship_cents INTEGER NOT NULL CHECK(typeof(in_ship_cents)='integer' AND in_ship_cents BETWEEN 0 AND 999999999),
  sold_at TEXT CHECK(sold_at IS NULL OR (length(sold_at)=10 AND sold_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND sold_at>=bought_at)),
  sell_cents INTEGER CHECK(sell_cents IS NULL OR (typeof(sell_cents)='integer' AND sell_cents BETWEEN 0 AND 999999999)),
  out_ship_cents INTEGER NOT NULL DEFAULT 0 CHECK(typeof(out_ship_cents)='integer' AND out_ship_cents BETWEEN 0 AND 999999999),
  note TEXT NOT NULL DEFAULT '' CHECK(length(note)<=500),
  version INTEGER NOT NULL DEFAULT 1 CHECK(version>=1),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  deleted_at TEXT,
  CHECK((sold_at IS NULL AND sell_cents IS NULL AND out_ship_cents=0) OR (sold_at IS NOT NULL AND sell_cents IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_guides_category ON price_guides(category) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_trades_bought ON trades(bought_at) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_trades_sold ON trades(sold_at) WHERE deleted_at IS NULL AND sold_at IS NOT NULL;
CREATE VIEW IF NOT EXISTS trade_financials AS
SELECT *, in_ship_cents + out_ship_cents AS shipping_total_cents,
  CASE WHEN sold_at IS NOT NULL THEN sell_cents-buy_cents-in_ship_cents-out_ship_cents END AS profit_cents,
  CASE WHEN sold_at IS NOT NULL AND sell_cents>0 THEN 1.0*(sell_cents-buy_cents-in_ship_cents-out_ship_cents)/sell_cents END AS profit_rate
FROM trades WHERE deleted_at IS NULL;
-- 服务端更新必须同时更新updated_at和version，校验真实日历，绑定参数。
-- 参考查询（起止业务日已验证，以参数绑定，不允许拼SQL）：
-- SELECT COALESCE(SUM(buy_cents+in_ship_cents),0) FROM trades WHERE deleted_at IS NULL AND bought_at BETWEEN ?1 AND ?2;
-- SELECT COALESCE(SUM(sell_cents),0), COALESCE(SUM(profit_cents),0) FROM trade_financials WHERE sold_at BETWEEN ?1 AND ?2;
