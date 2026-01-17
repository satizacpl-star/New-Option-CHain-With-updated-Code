PRAGMA journal_mode=WAL;
PRAGMA synchronous=NORMAL;
PRAGMA temp_store=MEMORY;
PRAGMA foreign_keys=ON;

CREATE TABLE IF NOT EXISTS latest_cache(
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_ts INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS events(
  event_key TEXT PRIMARY KEY,
  ts INTEGER NOT NULL,
  underlying TEXT NOT NULL,
  expiry TEXT,
  strike INTEGER,
  type TEXT NOT NULL,
  payload_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_events_ts ON events(ts);
CREATE INDEX IF NOT EXISTS idx_events_type_ts ON events(type, ts);

CREATE TABLE IF NOT EXISTS minute_meta(
  minute_ts INTEGER NOT NULL,
  underlying TEXT NOT NULL,
  expiry TEXT NOT NULL,
  spot REAL NOT NULL,
  atm_strike INTEGER NOT NULL,
  strike_step INTEGER NOT NULL,
  data_flags_json TEXT NOT NULL,
  source TEXT NOT NULL,
  PRIMARY KEY(minute_ts, underlying, expiry)
);
CREATE INDEX IF NOT EXISTS idx_meta_expiry_ts ON minute_meta(expiry, minute_ts);
CREATE INDEX IF NOT EXISTS idx_meta_underlying_expiry_ts ON minute_meta(underlying, expiry, minute_ts);

CREATE TABLE IF NOT EXISTS chain_raw(
  minute_ts INTEGER NOT NULL,
  underlying TEXT NOT NULL,
  expiry TEXT NOT NULL,
  strike INTEGER NOT NULL,
  side TEXT NOT NULL,
  bid REAL,
  ask REAL,
  volume INTEGER NOT NULL,
  open_interest INTEGER NOT NULL,
  PRIMARY KEY(minute_ts, underlying, expiry, strike, side)
);
CREATE INDEX IF NOT EXISTS idx_chain_raw_expiry_ts ON chain_raw(expiry, minute_ts);
CREATE INDEX IF NOT EXISTS idx_chain_raw_lookup ON chain_raw(underlying, expiry, strike, side, minute_ts);

CREATE TABLE IF NOT EXISTS chain_min(
  minute_ts INTEGER NOT NULL,
  underlying TEXT NOT NULL,
  expiry TEXT NOT NULL,
  strike INTEGER NOT NULL,
  side TEXT NOT NULL,
  oi INTEGER NOT NULL,
  volume INTEGER NOT NULL,
  delta_oi INTEGER NOT NULL,
  delta_oi_sum5 INTEGER NOT NULL,
  delta_oi_pct REAL NOT NULL,
  new_build INTEGER NOT NULL DEFAULT 0,
  vol_to_oi REAL NOT NULL,
  oi_ema REAL,
  dOI_ema REAL,
  vol_ema REAL,
  spread_pct REAL,
  PRIMARY KEY(minute_ts, underlying, expiry, strike, side)
);
CREATE INDEX IF NOT EXISTS idx_chain_min_expiry_ts ON chain_min(expiry, minute_ts);
CREATE INDEX IF NOT EXISTS idx_chain_min_strike_side ON chain_min(strike, side);
CREATE INDEX IF NOT EXISTS idx_chain_min_lookup ON chain_min(underlying, expiry, strike, side, minute_ts);

CREATE TABLE IF NOT EXISTS wall_state_min(
  minute_ts INTEGER NOT NULL,
  underlying TEXT NOT NULL,
  expiry TEXT NOT NULL,
  strike INTEGER NOT NULL,
  side TEXT NOT NULL,
  score_ema REAL,
  class TEXT NOT NULL DEFAULT 'WEAKENING',
  peak_score REAL,
  lock_until_ts INTEGER,
  last_minute_ts INTEGER,
  v2o_adj REAL,
  gap REAL,
  persist REAL,
  dOI_ema REAL,
  unwind_pct_5m REAL,
  oi_ema REAL,
  vol_ema REAL,
  reasons_json TEXT NOT NULL,
  PRIMARY KEY(minute_ts, underlying, expiry, strike, side)
);
CREATE INDEX IF NOT EXISTS idx_wall_state_expiry_ts ON wall_state_min(expiry, minute_ts);

CREATE TABLE IF NOT EXISTS cluster_min(
  minute_ts INTEGER NOT NULL,
  underlying TEXT NOT NULL,
  expiry TEXT NOT NULL,
  base_strike INTEGER NOT NULL,
  dominance REAL NOT NULL,
  flag TEXT NOT NULL,
  reasons_json TEXT NOT NULL,
  PRIMARY KEY(minute_ts, underlying, expiry, base_strike)
);
CREATE INDEX IF NOT EXISTS idx_cluster_expiry_ts ON cluster_min(expiry, minute_ts);

CREATE TABLE IF NOT EXISTS seller_flow_min(
  minute_ts INTEGER NOT NULL,
  underlying TEXT NOT NULL,
  expiry TEXT NOT NULL,
  strike INTEGER NOT NULL,
  side TEXT NOT NULL,
  state TEXT NOT NULL,
  score REAL NOT NULL,
  reasons_json TEXT NOT NULL,
  PRIMARY KEY(minute_ts, underlying, expiry, strike, side)
);
CREATE INDEX IF NOT EXISTS idx_sf_expiry_ts ON seller_flow_min(expiry, minute_ts);

CREATE TABLE IF NOT EXISTS minute_event_gate(
  minute_ts INTEGER NOT NULL,
  underlying TEXT NOT NULL,
  expiry TEXT NOT NULL,
  event_type TEXT NOT NULL,
  PRIMARY KEY(minute_ts, underlying, expiry, event_type)
);
