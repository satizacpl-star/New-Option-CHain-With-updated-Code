-- Schema extension for Signal Tracking System
-- Tracks trade recommendations, outcomes, and performance metrics

-- Trade signals table - stores all fired signals
CREATE TABLE IF NOT EXISTS trade_signals(
  signal_id TEXT PRIMARY KEY,
  fired_ts INTEGER NOT NULL,
  underlying TEXT NOT NULL,
  expiry TEXT NOT NULL,
  strike INTEGER NOT NULL,
  side TEXT NOT NULL,
  signal_type TEXT NOT NULL, -- 'BUY_CALL' or 'BUY_PUT'
  confidence_score REAL NOT NULL,
  confidence_level TEXT NOT NULL, -- 'HIGH', 'MODERATE', 'LOW'
  
  -- Entry details
  entry_price REAL NOT NULL,
  entry_spot REAL NOT NULL,
  
  -- Target and stop loss
  target_price REAL NOT NULL,
  stop_loss REAL NOT NULL,
  risk_reward_ratio REAL NOT NULL,
  
  -- Signal reasons (JSON array)
  signal_reasons_json TEXT NOT NULL,
  
  -- Status tracking
  status TEXT NOT NULL DEFAULT 'ACTIVE', -- 'ACTIVE', 'TARGET_HIT', 'STOP_HIT', 'EXPIRED', 'CANCELLED'
  outcome TEXT, -- 'WIN', 'LOSS', 'EXPIRED', 'CANCELLED'
  exit_price REAL,
  exit_ts INTEGER,
  pnl_points REAL,
  pnl_percent REAL,
  
  -- Expiry (signals expire after 30 minutes)
  expiry_ts INTEGER NOT NULL,
  
  -- Metadata
  created_ts INTEGER NOT NULL DEFAULT (strftime('%s', 'now') * 1000),
  updated_ts INTEGER NOT NULL DEFAULT (strftime('%s', 'now') * 1000)
);

CREATE INDEX IF NOT EXISTS idx_signals_status ON trade_signals(status, fired_ts);
CREATE INDEX IF NOT EXISTS idx_signals_underlying_expiry ON trade_signals(underlying, expiry, fired_ts);
CREATE INDEX IF NOT EXISTS idx_signals_outcome ON trade_signals(outcome, fired_ts);
CREATE INDEX IF NOT EXISTS idx_signals_strike_side ON trade_signals(strike, side, fired_ts);

-- Signal performance metrics table
CREATE TABLE IF NOT EXISTS signal_performance(
  metric_date TEXT PRIMARY KEY, -- YYYY-MM-DD format
  total_signals INTEGER NOT NULL DEFAULT 0,
  active_signals INTEGER NOT NULL DEFAULT 0,
  completed_signals INTEGER NOT NULL DEFAULT 0,
  
  -- Outcomes
  wins INTEGER NOT NULL DEFAULT 0,
  losses INTEGER NOT NULL DEFAULT 0,
  expired INTEGER NOT NULL DEFAULT 0,
  
  -- Performance metrics
  win_rate REAL,
  avg_pnl_points REAL,
  avg_pnl_percent REAL,
  total_pnl_points REAL,
  best_trade_points REAL,
  worst_trade_points REAL,
  
  -- Confidence breakdown
  high_conf_signals INTEGER NOT NULL DEFAULT 0,
  high_conf_wins INTEGER NOT NULL DEFAULT 0,
  high_conf_win_rate REAL,
  
  updated_ts INTEGER NOT NULL DEFAULT (strftime('%s', 'now') * 1000)
);

-- Signal confirmation table - tracks signal strength over time
CREATE TABLE IF NOT EXISTS signal_confirmations(
  confirmation_id TEXT PRIMARY KEY,
  minute_ts INTEGER NOT NULL,
  underlying TEXT NOT NULL,
  expiry TEXT NOT NULL,
  strike INTEGER NOT NULL,
  side TEXT NOT NULL,
  signal_type TEXT NOT NULL,
  confidence_score REAL NOT NULL,
  spot REAL NOT NULL,
  
  -- Confirmation tracking
  consecutive_count INTEGER NOT NULL DEFAULT 1,
  first_seen_ts INTEGER NOT NULL,
  last_seen_ts INTEGER NOT NULL,
  
  -- Status
  is_confirmed INTEGER NOT NULL DEFAULT 0, -- 1 if seen for 3+ consecutive minutes
  signal_fired INTEGER NOT NULL DEFAULT 0, -- 1 if signal was fired
  signal_id TEXT, -- Reference to trade_signals table
  
  created_ts INTEGER NOT NULL DEFAULT (strftime('%s', 'now') * 1000),
  updated_ts INTEGER NOT NULL DEFAULT (strftime('%s', 'now') * 1000)
);

CREATE INDEX IF NOT EXISTS idx_confirmations_strike_side ON signal_confirmations(strike, side, minute_ts);
CREATE INDEX IF NOT EXISTS idx_confirmations_confirmed ON signal_confirmations(is_confirmed, signal_fired);
CREATE INDEX IF NOT EXISTS idx_confirmations_ts ON signal_confirmations(minute_ts);
