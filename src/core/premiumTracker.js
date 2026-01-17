// Premium & IV Tracker: Handles premium changes and IV metrics
// Extracted from poller.js for better modularity and testability

export function ensurePremiumTrackingSchema(db) {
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
}

export function trackPremiumChanges(db, { minute_ts, underlying, expiry, strike, side, ltp, strikeInt }) {
  if (ltp == null) return;

  const prev5m = db.prepare(
    `SELECT ltp FROM premium_track WHERE underlying=? AND expiry=? AND strike=? AND side=? AND minute_ts<=? ORDER BY minute_ts DESC LIMIT 1`
  ).get(underlying, expiry, strikeInt, side, minute_ts - 5 * 60 * 1000);

  const prev10m = db.prepare(
    `SELECT ltp FROM premium_track WHERE underlying=? AND expiry=? AND strike=? AND side=? AND minute_ts<=? ORDER BY minute_ts DESC LIMIT 1`
  ).get(underlying, expiry, strikeInt, side, minute_ts - 10 * 60 * 1000);

  const prev15m = db.prepare(
    `SELECT ltp FROM premium_track WHERE underlying=? AND expiry=? AND strike=? AND side=? AND minute_ts<=? ORDER BY minute_ts DESC LIMIT 1`
  ).get(underlying, expiry, strikeInt, side, minute_ts - 15 * 60 * 1000);

  const prev30m = db.prepare(
    `SELECT ltp FROM premium_track WHERE underlying=? AND expiry=? AND strike=? AND side=? AND minute_ts<=? ORDER BY minute_ts DESC LIMIT 1`
  ).get(underlying, expiry, strikeInt, side, minute_ts - 30 * 60 * 1000);

  const change5m = prev5m?.ltp ? ltp - prev5m.ltp : null;
  const change10m = prev10m?.ltp ? ltp - prev10m.ltp : null;
  const change15m = prev15m?.ltp ? ltp - prev15m.ltp : null;
  const change30m = prev30m?.ltp ? ltp - prev30m.ltp : null;

  const pct5m = prev5m?.ltp && prev5m.ltp > 0 ? ((ltp - prev5m.ltp) / prev5m.ltp) * 100 : null;
  const pct10m = prev10m?.ltp && prev10m.ltp > 0 ? ((ltp - prev10m.ltp) / prev10m.ltp) * 100 : null;
  const pct15m = prev15m?.ltp && prev15m.ltp > 0 ? ((ltp - prev15m.ltp) / prev15m.ltp) * 100 : null;
  const pct30m = prev30m?.ltp && prev30m.ltp > 0 ? ((ltp - prev30m.ltp) / prev30m.ltp) * 100 : null;

  return { change5m, change10m, change15m, change30m, pct5m, pct10m, pct15m, pct30m };
}

export function calculateIVMetrics(db, { minute_ts, underlying, expiry, strike, side, iv, strikeInt }) {
  if (iv == null) return null;

  const cutoff30d = minute_ts - 30 * 24 * 60 * 60 * 1000;
  const hist = db.prepare(
    `SELECT iv FROM iv_track WHERE underlying=? AND expiry=? AND strike=? AND side=? AND minute_ts>=? ORDER BY minute_ts`
  ).all(underlying, expiry, strikeInt, side, cutoff30d);

  const ivs = hist.map(h => h.iv).filter(v => v != null);
  ivs.push(iv);
  ivs.sort((a, b) => a - b);

  const min30d = ivs[0] || iv;
  const max30d = ivs[ivs.length - 1] || iv;
  const avg30d = ivs.length ? ivs.reduce((a, b) => a + b, 0) / ivs.length : iv;
  const rank = max30d > min30d ? (iv - min30d) / (max30d - min30d) : 0.5;
  const percentile = ivs.filter(v => v <= iv).length / ivs.length * 100;

  return { min30d, max30d, avg30d, rank, percentile };
}

export function storeIVAggregate(db, { minute_ts, underlying, expiry, atmCallIV, atmPutIV, avgCallIV, avgPutIV }) {
  const ivSkew = atmCallIV != null && atmPutIV != null ? atmPutIV - atmCallIV : null;
  const allIVs = [];
  if (avgCallIV != null) allIVs.push(avgCallIV);
  if (avgPutIV != null) allIVs.push(avgPutIV);

  const avgIV = allIVs.length ? allIVs.reduce((a, b) => a + b, 0) / allIVs.length : null;

  if (avgIV == null) return;

  const cutoff30d = minute_ts - 30 * 24 * 60 * 60 * 1000;
  const histAgg = db.prepare(
    `SELECT avg_call_iv, avg_put_iv FROM iv_aggregate WHERE underlying=? AND expiry=? AND minute_ts>=? ORDER BY minute_ts`
  ).all(underlying, expiry, cutoff30d);

  const historicalAvgs = histAgg.map(h => {
    const vals = [];
    if (h.avg_call_iv != null) vals.push(h.avg_call_iv);
    if (h.avg_put_iv != null) vals.push(h.avg_put_iv);
    return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
  }).filter(v => v != null);

  historicalAvgs.push(avgIV);
  historicalAvgs.sort((a, b) => a - b);

  const ivPercentile = historicalAvgs.filter(v => v <= avgIV).length / historicalAvgs.length * 100;
  const minIV = historicalAvgs[0] || avgIV;
  const maxIV = historicalAvgs[historicalAvgs.length - 1] || avgIV;
  const ivRank = maxIV > minIV ? (avgIV - minIV) / (maxIV - minIV) : 0.5;

  db.prepare(`
    INSERT INTO iv_aggregate(minute_ts, underlying, expiry, atm_call_iv, atm_put_iv, iv_skew, avg_call_iv, avg_put_iv, iv_percentile, iv_rank)
    VALUES(?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(minute_ts, underlying, expiry) DO UPDATE SET
      atm_call_iv=excluded.atm_call_iv,
      atm_put_iv=excluded.atm_put_iv,
      iv_skew=excluded.iv_skew,
      avg_call_iv=excluded.avg_call_iv,
      avg_put_iv=excluded.avg_put_iv,
      iv_percentile=excluded.iv_percentile,
      iv_rank=excluded.iv_rank
  `).run(minute_ts, underlying, expiry, atmCallIV, atmPutIV, ivSkew, avgCallIV, avgPutIV, ivPercentile, ivRank);
}
