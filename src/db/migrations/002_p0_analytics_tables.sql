-- P0 Analytics Tables Migration
-- Creates tables for IV smile, Vol/OI tracking, liquidity monitoring, and premium tracking

-- IV Smile/Skew data
CREATE TABLE IF NOT EXISTS iv_smile (
  minute_ts INTEGER NOT NULL,
  underlying TEXT NOT NULL,
  expiry TEXT NOT NULL,
  strike INTEGER NOT NULL,
  side TEXT NOT NULL,
  iv REAL,
  skew_slope REAL,
  smirk_steepness REAL,
  smirk_zscore REAL,
  PRIMARY KEY (minute_ts, underlying, expiry, strike, side)
);

CREATE INDEX IF NOT EXISTS idx_iv_smile_lookup ON iv_smile(underlying, expiry, minute_ts DESC);

-- Vol/OI Time Series
CREATE TABLE IF NOT EXISTS vol_oi_timeseries (
  minute_ts INTEGER NOT NULL,
  underlying TEXT NOT NULL,
  expiry TEXT NOT NULL,
  strike INTEGER NOT NULL,
  side TEXT NOT NULL,
  vol_to_oi REAL,
  roc_5m REAL,
  is_spike INTEGER DEFAULT 0,
  PRIMARY KEY (minute_ts, underlying, expiry, strike, side)
);

CREATE INDEX IF NOT EXISTS idx_vol_oi_ts_lookup ON vol_oi_timeseries(underlying, expiry, strike, minute_ts DESC);

-- Liquidity Spread Tracking
CREATE TABLE IF NOT EXISTS liquidity_spread (
  minute_ts INTEGER NOT NULL,
  underlying TEXT NOT NULL,
  expiry TEXT NOT NULL,
  strike INTEGER NOT NULL,
  side TEXT NOT NULL,
  bid REAL,
  ask REAL,
  spread_pct REAL,
  bid_depth INTEGER,
  ask_depth INTEGER,
  depth_imbalance REAL,
  is_vacuum INTEGER DEFAULT 0,
  vacuum_reason TEXT,
  PRIMARY KEY (minute_ts, underlying, expiry, strike, side)
);

CREATE INDEX IF NOT EXISTS idx_liquidity_spread_lookup ON liquidity_spread(underlying, expiry, strike, minute_ts DESC);

-- Market Depth Snapshot (L2/L3)
CREATE TABLE IF NOT EXISTS market_depth_snapshot (
  ts INTEGER NOT NULL,
  underlying TEXT NOT NULL,
  exchange_segment TEXT,
  security_id TEXT,
  bid_depth INTEGER NOT NULL,
  ask_depth INTEGER NOT NULL,
  depth_imbalance REAL NOT NULL,
  PRIMARY KEY (ts, underlying, security_id)
);

CREATE INDEX IF NOT EXISTS idx_depth_snapshot_lookup ON market_depth_snapshot(underlying, ts DESC);

-- Premium Movers
CREATE TABLE IF NOT EXISTS premium_movers (
  minute_ts INTEGER NOT NULL,
  underlying TEXT NOT NULL,
  expiry TEXT NOT NULL,
  strike INTEGER NOT NULL,
  side TEXT NOT NULL,
  ltp REAL,
  pct_chg_1m REAL,
  pct_chg_5m REAL,
  volume INTEGER,
  delta_oi INTEGER,
  spread_pct REAL,
  iv REAL,
  passes_liquidity_gate INTEGER DEFAULT 0,
  PRIMARY KEY (minute_ts, underlying, expiry, strike, side)
);

CREATE INDEX IF NOT EXISTS idx_premium_movers_lookup ON premium_movers(underlying, expiry, minute_ts DESC, pct_chg_5m DESC);

-- PCR Trend Analysis
CREATE TABLE IF NOT EXISTS pcr_trend (
  minute_ts INTEGER NOT NULL,
  underlying TEXT NOT NULL,
  expiry TEXT NOT NULL,
  pcr_value REAL,
  pcr_velocity REAL,
  pcr_acceleration REAL,
  trend_strength_zscore REAL,
  is_reversal INTEGER DEFAULT 0,
  reversal_direction TEXT,
  PRIMARY KEY (minute_ts, underlying, expiry)
);

CREATE INDEX IF NOT EXISTS idx_pcr_trend_lookup ON pcr_trend(underlying, expiry, minute_ts DESC);

-- GEX Profile (simplified - will calculate from chain_min)
CREATE TABLE IF NOT EXISTS gex_profile (
  minute_ts INTEGER NOT NULL,
  underlying TEXT NOT NULL,
  expiry TEXT NOT NULL,
  strike INTEGER NOT NULL,
  net_gex REAL,
  ce_gamma REAL,
  pe_gamma REAL,
  is_gamma_wall INTEGER DEFAULT 0,
  wall_type TEXT,
  gamma_flip_level INTEGER,
  PRIMARY KEY (minute_ts, underlying, expiry, strike)
);

CREATE INDEX IF NOT EXISTS idx_gex_profile_lookup ON gex_profile(underlying, expiry, minute_ts DESC);

-- Momentum Velocity
CREATE TABLE IF NOT EXISTS momentum_velocity (
  minute_ts INTEGER NOT NULL,
  underlying TEXT NOT NULL,
  expiry TEXT NOT NULL,
  strike INTEGER NOT NULL,
  side TEXT NOT NULL,
  premium REAL,
  velocity_60s REAL,
  acceleration REAL,
  spread_stable INTEGER DEFAULT 0,
  not_in_decay_trap INTEGER DEFAULT 1,
  entry_allowed INTEGER DEFAULT 0,
  PRIMARY KEY (minute_ts, underlying, expiry, strike, side)
);

CREATE INDEX IF NOT EXISTS idx_momentum_velocity_lookup ON momentum_velocity(underlying, expiry, strike, minute_ts DESC);

-- Gamma Regime
CREATE TABLE IF NOT EXISTS gamma_regime (
  minute_ts INTEGER NOT NULL,
  underlying TEXT NOT NULL,
  expiry TEXT NOT NULL,
  regime TEXT,
  gex_concentration REAL,
  spot_to_flip_distance REAL,
  realized_move_expansion REAL,
  is_chop INTEGER DEFAULT 0,
  is_expand INTEGER DEFAULT 0,
  PRIMARY KEY (minute_ts, underlying, expiry)
);

CREATE INDEX IF NOT EXISTS idx_gamma_regime_lookup ON gamma_regime(underlying, expiry, minute_ts DESC);

-- Premium Decay Alerts
CREATE TABLE IF NOT EXISTS premium_decay (
  minute_ts INTEGER NOT NULL,
  underlying TEXT NOT NULL,
  expiry TEXT NOT NULL,
  strike INTEGER NOT NULL,
  side TEXT NOT NULL,
  spot_move REAL,
  premium_move REAL,
  is_decay_trap INTEGER DEFAULT 0,
  decay_cause TEXT,
  theta_impact REAL,
  iv_crush_pct REAL,
  spread_expansion_pct REAL,
  exit_recommended INTEGER DEFAULT 0,
  PRIMARY KEY (minute_ts, underlying, expiry, strike, side)
);

CREATE INDEX IF NOT EXISTS idx_premium_decay_lookup ON premium_decay(underlying, expiry, strike, minute_ts DESC, is_decay_trap DESC);

-- Execution Gates
CREATE TABLE IF NOT EXISTS execution_gates (
  minute_ts INTEGER NOT NULL,
  underlying TEXT NOT NULL,
  expiry TEXT NOT NULL,
  strike INTEGER NOT NULL,
  side TEXT NOT NULL,
  spread_check INTEGER DEFAULT 0,
  volume_check INTEGER DEFAULT 0,
  ltp_stale_check INTEGER DEFAULT 1,
  regime_check INTEGER DEFAULT 0,
  decay_check INTEGER DEFAULT 1,
  overall_valid INTEGER DEFAULT 0,
  reason TEXT,
  PRIMARY KEY (minute_ts, underlying, expiry, strike, side)
);

CREATE INDEX IF NOT EXISTS idx_execution_gates_lookup ON execution_gates(underlying, expiry, minute_ts DESC, overall_valid DESC);
