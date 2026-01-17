export function computeDeltasForRow(db, { minute_ts, underlying, expiry, strike, side, oi, oi_prev_hint = null }) {
  const prevRow = db.prepare(
    `SELECT oi FROM chain_min
     WHERE minute_ts=? AND underlying=? AND expiry=? AND strike=? AND side=?`
  ).get(minute_ts - 60000, underlying, expiry, strike, side);

  let oi_prev = prevRow ? Number(prevRow.oi) : 0;
  const hint = Number(oi_prev_hint);
  if ((!Number.isFinite(oi_prev) || oi_prev <= 0) && Number.isFinite(hint) && hint > 0) oi_prev = hint;

  const oi_now = Number(oi) || 0;
  const delta_oi = oi_now - oi_prev;
  const pctBase = Number(process.env.OI_PCT_BASE || 100000);
  const pctDenom = Math.max(Math.abs(oi_prev), pctBase);
  const delta_oi_pct = pctDenom > 0 ? (delta_oi / pctDenom) * 100 : 0;
  const new_build = oi_prev <= 0 && oi_now > 0;
  return { oi_prev, delta_oi, delta_oi_pct, new_build };
}

export function updateSum5ForMinute(db, { minute_ts, underlying, expiry, rows }) {
  const upd = db.prepare(`
    UPDATE chain_min
    SET delta_oi_sum5 = (
      SELECT COALESCE(SUM(d2.delta_oi),0)
      FROM chain_min d2
      WHERE d2.underlying = chain_min.underlying
        AND d2.expiry = chain_min.expiry
        AND d2.strike = chain_min.strike
        AND d2.side = chain_min.side
        AND d2.minute_ts BETWEEN chain_min.minute_ts - 4*60000 AND chain_min.minute_ts
    )
    WHERE minute_ts=? AND underlying=? AND expiry=? AND strike=? AND side=?
  `);
  for (const r of rows) upd.run(minute_ts, underlying, expiry, r.strike, r.side);
}
