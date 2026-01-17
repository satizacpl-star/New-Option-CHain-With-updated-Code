// Schema Validator & Migration: Ensures database consistency
// Validates all required tables exist and have correct columns

export function validateAndInitSchema(db) {
  const errors = [];
  const warnings = [];
  const fixed = [];

  try {
    // Core schema (p0)
    db.exec(`
      PRAGMA foreign_keys=ON;
      
      CREATE TABLE IF NOT EXISTS latest_cache(
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL,
        updated_ts INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_cache_updated ON latest_cache(updated_ts);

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
    `);
    fixed.push("Core schema (latest_cache, minute_meta, chain_raw, chain_min, wall_state_min, cluster_min, seller_flow_min)");

    // Premium tracking schema
    db.exec(`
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
    `);
    fixed.push("Premium tracking schema (premium_track, iv_track, iv_aggregate)");

  } catch (err) {
    errors.push(`Schema initialization failed: ${err.message}`);
  }

  return { success: errors.length === 0, errors, warnings, fixed };
}

export function verifyTableExists(db, tableName) {
  try {
    const result = db.prepare(
      `SELECT name FROM sqlite_master WHERE type='table' AND name=?`
    ).get(tableName);
    return !!result;
  } catch (err) {
    return false;
  }
}

export function getTableColumns(db, tableName) {
  try {
    const result = db.prepare(`PRAGMA table_info(${tableName})`).all();
    return result.map(r => r.name);
  } catch (err) {
    return [];
  }
}

export function validateTableStructure(db, tableName, requiredColumns) {
  const columns = getTableColumns(db, tableName);
  const missing = requiredColumns.filter(col => !columns.includes(col));
  return {
    exists: columns.length > 0,
    hasAllColumns: missing.length === 0,
    missingColumns: missing
  };
}
