-- P0 Extended Schema: Mandatory Charts & Option Buyer Survival Modules
-- GEX / Gamma Profile tracking
CREATE TABLE IF NOT EXISTS gex_profile(
  minute_ts INTEGER NOT NULL,
  underlying TEXT NOT NULL,
  expiry TEXT NOT NULL,
  strike INTEGER NOT NULL,
  net_gex REAL NOT NULL,
  ce_gamma REAL,
  pe_gamma REAL,
  is_gamma_wall INTEGER DEFAULT 0,
  wall_type TEXT,
  gamma_flip_level REAL,
  PRIMARY KEY(minute_ts, underlying, expiry, strike)
);
CREATE INDEX IF NOT EXISTS idx_gex_expiry_ts ON gex_profile(expiry, minute_ts);
CREATE INDEX IF NOT EXISTS idx_gex_strike ON gex_profile(strike);

-- IV Smile / Skew tracking
CREATE TABLE IF NOT EXISTS iv_smile(
  minute_ts INTEGER NOT NULL,
  underlying TEXT NOT NULL,
  expiry TEXT NOT NULL,
  strike INTEGER NOT NULL,
  side TEXT NOT NULL,
  iv REAL,
  skew_slope REAL,
  smirk_steepness REAL,
  smirk_zscore REAL,
  PRIMARY KEY(minute_ts, underlying, expiry, strike, side)
);
CREATE INDEX IF NOT EXISTS idx_iv_smile_expiry_ts ON iv_smile(expiry, minute_ts);

-- Vol/OI Ratio time-series (ATM focus)
CREATE TABLE IF NOT EXISTS vol_oi_timeseries(
  minute_ts INTEGER NOT NULL,
  underlying TEXT NOT NULL,
  expiry TEXT NOT NULL,
  strike INTEGER NOT NULL,
  side TEXT NOT NULL,
  vol_to_oi REAL NOT NULL,
  roc_5m REAL,
  is_spike INTEGER DEFAULT 0,
  spike_threshold REAL,
  PRIMARY KEY(minute_ts, underlying, expiry, strike, side)
);
CREATE INDEX IF NOT EXISTS idx_vol_oi_ts_expiry_ts ON vol_oi_timeseries(expiry, minute_ts);
CREATE INDEX IF NOT EXISTS idx_vol_oi_ts_strike_side ON vol_oi_timeseries(strike, side, minute_ts);

-- Liquidity Vacuum / Spread History
CREATE TABLE IF NOT EXISTS liquidity_spread(
  minute_ts INTEGER NOT NULL,
  underlying TEXT NOT NULL,
  expiry TEXT NOT NULL,
  strike INTEGER NOT NULL,
  side TEXT NOT NULL,
  bid REAL,
  ask REAL,
  spread_pct REAL NOT NULL,
  bid_depth INTEGER,
  ask_depth INTEGER,
  depth_imbalance REAL,
  is_vacuum INTEGER DEFAULT 0,
  vacuum_reason TEXT,
  PRIMARY KEY(minute_ts, underlying, expiry, strike, side)
);
CREATE INDEX IF NOT EXISTS idx_liquidity_expiry_ts ON liquidity_spread(expiry, minute_ts);

-- Market depth snapshot (aggregated L2/L3)
CREATE TABLE IF NOT EXISTS market_depth_snapshot(
  ts INTEGER NOT NULL,
  underlying TEXT NOT NULL,
  exchange_segment TEXT,
  security_id TEXT,
  bid_depth INTEGER NOT NULL,
  ask_depth INTEGER NOT NULL,
  depth_imbalance REAL NOT NULL,
  PRIMARY KEY(ts, underlying, security_id)
);
CREATE INDEX IF NOT EXISTS idx_depth_snapshot_lookup ON market_depth_snapshot(underlying, ts);

-- Delta-Weighted OI (for heatmap)
CREATE TABLE IF NOT EXISTS delta_weighted_oi(
  minute_ts INTEGER NOT NULL,
  underlying TEXT NOT NULL,
  expiry TEXT NOT NULL,
  strike INTEGER NOT NULL,
  side TEXT NOT NULL,
  delta_oi INTEGER NOT NULL,
  directional_weight REAL,
  weighted_oi REAL NOT NULL,
  moneyness REAL,
  seller_flow_state TEXT,
  reversal_score REAL,
  PRIMARY KEY(minute_ts, underlying, expiry, strike, side)
);
CREATE INDEX IF NOT EXISTS idx_delta_weighted_expiry_ts ON delta_weighted_oi(expiry, minute_ts);

-- Premium Movers tracking
CREATE TABLE IF NOT EXISTS premium_movers(
  minute_ts INTEGER NOT NULL,
  underlying TEXT NOT NULL,
  expiry TEXT NOT NULL,
  strike INTEGER NOT NULL,
  side TEXT NOT NULL,
  ltp REAL NOT NULL,
  pct_chg_1m REAL,
  pct_chg_5m REAL,
  volume INTEGER NOT NULL,
  delta_oi INTEGER NOT NULL,
  spread_pct REAL,
  iv REAL,
  passes_liquidity_gate INTEGER DEFAULT 0,
  PRIMARY KEY(minute_ts, underlying, expiry, strike, side)
);
CREATE INDEX IF NOT EXISTS idx_premium_movers_expiry_ts ON premium_movers(expiry, minute_ts);
CREATE INDEX IF NOT EXISTS idx_premium_movers_pct_chg ON premium_movers(pct_chg_5m DESC);

-- PCR Trend Strength
CREATE TABLE IF NOT EXISTS pcr_trend(
  minute_ts INTEGER NOT NULL,
  underlying TEXT NOT NULL,
  expiry TEXT NOT NULL,
  pcr_value REAL NOT NULL,
  pcr_velocity REAL,
  pcr_acceleration REAL,
  trend_strength_zscore REAL,
  is_reversal INTEGER DEFAULT 0,
  reversal_direction TEXT,
  PRIMARY KEY(minute_ts, underlying, expiry)
);
CREATE INDEX IF NOT EXISTS idx_pcr_trend_expiry_ts ON pcr_trend(expiry, minute_ts);

-- Momentum Velocity Score (Premium speedometer)
CREATE TABLE IF NOT EXISTS momentum_velocity(
  minute_ts INTEGER NOT NULL,
  underlying TEXT NOT NULL,
  expiry TEXT NOT NULL,
  strike INTEGER NOT NULL,
  side TEXT NOT NULL,
  premium REAL NOT NULL,
  velocity_60s REAL,
  acceleration REAL,
  spread_stable INTEGER DEFAULT 0,
  not_in_decay_trap INTEGER DEFAULT 1,
  entry_allowed INTEGER DEFAULT 0,
  PRIMARY KEY(minute_ts, underlying, expiry, strike, side)
);
CREATE INDEX IF NOT EXISTS idx_momentum_expiry_ts ON momentum_velocity(expiry, minute_ts);

-- Gamma Regime (Delta-Neutral / Negative Gamma Zones)
CREATE TABLE IF NOT EXISTS gamma_regime(
  minute_ts INTEGER NOT NULL,
  underlying TEXT NOT NULL,
  expiry TEXT NOT NULL,
  regime TEXT NOT NULL,
  gex_concentration REAL,
  spot_to_flip_distance REAL,
  realized_move_expansion REAL,
  is_chop INTEGER DEFAULT 0,
  is_expand INTEGER DEFAULT 0,
  PRIMARY KEY(minute_ts, underlying, expiry)
);
CREATE INDEX IF NOT EXISTS idx_gamma_regime_expiry_ts ON gamma_regime(expiry, minute_ts);

-- Premium Decay Alert (Theta/IV crush detector)
CREATE TABLE IF NOT EXISTS premium_decay(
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
  PRIMARY KEY(minute_ts, underlying, expiry, strike, side)
);
CREATE INDEX IF NOT EXISTS idx_premium_decay_expiry_ts ON premium_decay(expiry, minute_ts);

-- Execution Gates tracking
CREATE TABLE IF NOT EXISTS execution_gates(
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
  PRIMARY KEY(minute_ts, underlying, expiry, strike, side)
);
CREATE INDEX IF NOT EXISTS idx_execution_gates_expiry_ts ON execution_gates(expiry, minute_ts);
