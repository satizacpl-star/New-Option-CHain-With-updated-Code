-- Schema extension for Option Buyer Signals
-- Tracks premium changes, IV history, and volume/OI metrics

-- Premium tracking table for heatmap
CREATE TABLE IF NOT EXISTS premium_track(
  minute_ts INTEGER NOT NULL,
  underlying TEXT NOT NULL,
  expiry TEXT NOT NULL,
  strike INTEGER NOT NULL,
  side TEXT NOT NULL,
  ltp REAL NOT NULL,
  ltp_change_5m REAL,
  ltp_change_10m REAL,
  ltp_change_15m REAL,
  ltp_change_30m REAL,
  ltp_pct_5m REAL,
  ltp_pct_10m REAL,
  ltp_pct_15m REAL,
  ltp_pct_30m REAL,
  PRIMARY KEY(minute_ts, underlying, expiry, strike, side)
);
CREATE INDEX IF NOT EXISTS idx_premium_track_lookup ON premium_track(underlying, expiry, strike, side, minute_ts);
CREATE INDEX IF NOT EXISTS idx_premium_track_ts ON premium_track(minute_ts);

-- IV tracking table for percentile calculation
CREATE TABLE IF NOT EXISTS iv_track(
  minute_ts INTEGER NOT NULL,
  underlying TEXT NOT NULL,
  expiry TEXT NOT NULL,
  strike INTEGER NOT NULL,
  side TEXT NOT NULL,
  iv REAL NOT NULL,
  iv_rank REAL,
  iv_percentile REAL,
  iv_30d_min REAL,
  iv_30d_max REAL,
  iv_30d_avg REAL,
  PRIMARY KEY(minute_ts, underlying, expiry, strike, side)
);
CREATE INDEX IF NOT EXISTS idx_iv_track_lookup ON iv_track(underlying, expiry, strike, side, minute_ts);
CREATE INDEX IF NOT EXISTS idx_iv_track_ts ON iv_track(minute_ts);

-- Aggregate IV metrics per minute
CREATE TABLE IF NOT EXISTS iv_aggregate(
  minute_ts INTEGER NOT NULL,
  underlying TEXT NOT NULL,
  expiry TEXT NOT NULL,
  atm_call_iv REAL,
  atm_put_iv REAL,
  iv_skew REAL,
  avg_call_iv REAL,
  avg_put_iv REAL,
  iv_percentile REAL,
  iv_rank REAL,
  PRIMARY KEY(minute_ts, underlying, expiry)
);
CREATE INDEX IF NOT EXISTS idx_iv_agg_lookup ON iv_aggregate(underlying, expiry, minute_ts);
