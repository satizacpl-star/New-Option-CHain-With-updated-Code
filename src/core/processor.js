import { buildOptionChainRows, computeChainMetrics, pickNumFromKeys, safeVolToOi } from "./chainProcessor.js";
import { computeDeltasForRow, updateSum5ForMinute } from "../engines/derived.js";
import { computeAndPersistWallsForMinute } from "../engines/walls.js";
import { computeAndPersistClusterForMinute } from "../engines/cluster.js";
import { computeAndPersistSellerFlowForMinute } from "../engines/sellerFlow.js";
import { computeAndEmitReversalTriggers } from "../engines/reversal.js";
import { computeGexProfile } from "../engines/gex.js";
import { computeIvSmile } from "../engines/ivSmile.js";
import { computeVolOiTimeseries } from "../engines/volOiTimeseries.js";
import { computeLiquidityVacuum } from "../engines/liquidityVacuum.js";
import { computePremiumMovers } from "../engines/premiumMovers.js";
import { computePcrTrend } from "../engines/pcrTrend.js";
import { computeMomentumVelocity, computeGammaRegime, computePremiumDecay } from "../engines/optionBuyerSurvival.js";
import { computeExecutionGates } from "../engines/executionGates.js";
import { emaWithTime, getKRaw } from "../utils/math.js";
import { trackPremiumChanges, calculateIVMetrics, storeIVAggregate } from "./premiumTracker.js";
import { getOcRow } from "../utils/oc.js";

const LTP_KEYS = ["ltp", "last_price", "lastPrice", "last_traded_price", "lastTradedPrice"];
const IV_KEYS = ["iv", "implied_volatility", "impliedVolatility"];

const OI_ALPHA = 2 / (10 + 1);
const DOI_ALPHA = 2 / (5 + 1);
const VOL_ALPHA = 0.3333;

export function persistRawChainSnapshot(db, { minute_ts, underlying, expiry, rows }) {
  if (!rows?.length) return { wrote: 0 };
  const ins = db.prepare(`
    INSERT INTO chain_raw(minute_ts, underlying, expiry, strike, side, bid, ask, volume, open_interest)
    VALUES(?,?,?,?,?,?,?,?,?)
    ON CONFLICT(minute_ts, underlying, expiry, strike, side) DO UPDATE SET
      bid=excluded.bid,
      ask=excluded.ask,
      volume=excluded.volume,
      open_interest=excluded.open_interest
  `);
  let wrote = 0;
  for (const row of rows) {
    ins.run(
      minute_ts,
      underlying,
      expiry,
      Math.trunc(row.strike),
      row.side,
      row.bid ?? null,
      row.ask ?? null,
      row.volume ?? 0,
      row.oi ?? 0
    );
    wrote++;
  }
  return { wrote };
}

function trackPremiumAndIV(db, { minute_ts, underlying, expiry, oc, strikesToUse, atmStrike }) {
  if (!oc || !strikesToUse?.length) return;
  const premiumIns = db.prepare(`
    INSERT INTO premium_track(
      minute_ts, underlying, expiry, strike, side, ltp,
      ltp_change_5m, ltp_change_10m, ltp_change_15m, ltp_change_30m,
      ltp_pct_5m, ltp_pct_10m, ltp_pct_15m, ltp_pct_30m
    )
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(minute_ts, underlying, expiry, strike, side) DO UPDATE SET
      ltp=excluded.ltp,
      ltp_change_5m=excluded.ltp_change_5m,
      ltp_change_10m=excluded.ltp_change_10m,
      ltp_change_15m=excluded.ltp_change_15m,
      ltp_change_30m=excluded.ltp_change_30m,
      ltp_pct_5m=excluded.ltp_pct_5m,
      ltp_pct_10m=excluded.ltp_pct_10m,
      ltp_pct_15m=excluded.ltp_pct_15m,
      ltp_pct_30m=excluded.ltp_pct_30m
  `);
  const ivIns = db.prepare(`
    INSERT INTO iv_track(
      minute_ts, underlying, expiry, strike, side, iv,
      iv_rank, iv_percentile, iv_30d_min, iv_30d_max, iv_30d_avg
    )
    VALUES(?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(minute_ts, underlying, expiry, strike, side) DO UPDATE SET
      iv=excluded.iv,
      iv_rank=excluded.iv_rank,
      iv_percentile=excluded.iv_percentile,
      iv_30d_min=excluded.iv_30d_min,
      iv_30d_max=excluded.iv_30d_max,
      iv_30d_avg=excluded.iv_30d_avg
  `);

  const callIVs = [];
  const putIVs = [];
  let atmCallIV = null;
  let atmPutIV = null;

  for (const strike of strikesToUse) {
    const row = getOcRow(oc, strike);
    if (!row) continue;
    const strikeInt = Math.trunc(strike);

    if (row.ce) {
      const ltp = pickNumFromKeys(row.ce, LTP_KEYS);
      if (ltp != null) {
        const changes = trackPremiumChanges(db, { minute_ts, underlying, expiry, strike, side: "CE", ltp, strikeInt });
        premiumIns.run(
          minute_ts,
          underlying,
          expiry,
          strikeInt,
          "CE",
          ltp,
          changes?.change5m ?? null,
          changes?.change10m ?? null,
          changes?.change15m ?? null,
          changes?.change30m ?? null,
          changes?.pct5m ?? null,
          changes?.pct10m ?? null,
          changes?.pct15m ?? null,
          changes?.pct30m ?? null
        );
      }
      const iv = pickNumFromKeys(row.ce, IV_KEYS);
      if (iv != null) {
        const metrics = calculateIVMetrics(db, { minute_ts, underlying, expiry, strike, side: "CE", iv, strikeInt });
        ivIns.run(
          minute_ts,
          underlying,
          expiry,
          strikeInt,
          "CE",
          iv,
          metrics?.rank ?? null,
          metrics?.percentile ?? null,
          metrics?.min30d ?? null,
          metrics?.max30d ?? null,
          metrics?.avg30d ?? null
        );
        callIVs.push(iv);
        if (strikeInt === Math.trunc(atmStrike ?? strikeInt) && atmCallIV == null) atmCallIV = iv;
      }
    }

    if (row.pe) {
      const ltp = pickNumFromKeys(row.pe, LTP_KEYS);
      if (ltp != null) {
        const changes = trackPremiumChanges(db, { minute_ts, underlying, expiry, strike, side: "PE", ltp, strikeInt });
        premiumIns.run(
          minute_ts,
          underlying,
          expiry,
          strikeInt,
          "PE",
          ltp,
          changes?.change5m ?? null,
          changes?.change10m ?? null,
          changes?.change15m ?? null,
          changes?.change30m ?? null,
          changes?.pct5m ?? null,
          changes?.pct10m ?? null,
          changes?.pct15m ?? null,
          changes?.pct30m ?? null
        );
      }
      const iv = pickNumFromKeys(row.pe, IV_KEYS);
      if (iv != null) {
        const metrics = calculateIVMetrics(db, { minute_ts, underlying, expiry, strike, side: "PE", iv, strikeInt });
        ivIns.run(
          minute_ts,
          underlying,
          expiry,
          strikeInt,
          "PE",
          iv,
          metrics?.rank ?? null,
          metrics?.percentile ?? null,
          metrics?.min30d ?? null,
          metrics?.max30d ?? null,
          metrics?.avg30d ?? null
        );
        putIVs.push(iv);
        if (strikeInt === Math.trunc(atmStrike ?? strikeInt) && atmPutIV == null) atmPutIV = iv;
      }
    }
  }

  const avgCallIV = callIVs.length ? callIVs.reduce((a, b) => a + b, 0) / callIVs.length : null;
  const avgPutIV = putIVs.length ? putIVs.reduce((a, b) => a + b, 0) / putIVs.length : null;
  storeIVAggregate(db, { minute_ts, underlying, expiry, atmCallIV, atmPutIV, avgCallIV, avgPutIV });
}

export async function processMinute({
  db,
  underlying,
  expiry,
  oc,
  spot,
  minute_ts,
  flags,
  atmWindow,
  emitEvent,
  emitEventOncePerMinute,
  sseBroadcast,
  source = "REST+WS"
}) {
  const spotValue = Number(spot);
  if (!db || !oc || !Number.isFinite(spotValue) || !Number.isFinite(minute_ts)) return { wrote: 0 };

  const chainMetrics = computeChainMetrics({ oc, spot: spotValue, atmWindow });
  const { strike_step, atm_strike, strikesToUse } = chainMetrics;
  if (!strikesToUse?.length) return { wrote: 0 };

  db.prepare(
    `INSERT INTO minute_meta(minute_ts, underlying, expiry, spot, atm_strike, strike_step, data_flags_json, source)
     VALUES(?,?,?,?,?,?,?,?)
     ON CONFLICT(minute_ts, underlying, expiry) DO UPDATE SET
      spot=excluded.spot,
      atm_strike=excluded.atm_strike,
      strike_step=excluded.strike_step,
      data_flags_json=excluded.data_flags_json,
      source=excluded.source`
  ).run(minute_ts, underlying, expiry, spotValue, atm_strike, strike_step, JSON.stringify(flags || {}), source);

  const prevEmaStmt = db.prepare(
    `SELECT minute_ts, oi_ema, dOI_ema, vol_ema
     FROM chain_min
     WHERE underlying=? AND expiry=? AND strike=? AND side=?
     ORDER BY minute_ts DESC LIMIT 1`
  );

  const ins = db.prepare(`
    INSERT INTO chain_min(
      minute_ts, underlying, expiry, strike, side,
      oi, volume, delta_oi, delta_oi_sum5, delta_oi_pct, new_build, vol_to_oi,
      oi_ema, dOI_ema, vol_ema, spread_pct
    )
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(minute_ts, underlying, expiry, strike, side) DO UPDATE SET
      oi=excluded.oi,
      volume=excluded.volume,
      delta_oi=excluded.delta_oi,
      delta_oi_sum5=excluded.delta_oi_sum5,
      delta_oi_pct=excluded.delta_oi_pct,
      new_build=excluded.new_build,
      vol_to_oi=excluded.vol_to_oi,
      oi_ema=excluded.oi_ema,
      dOI_ema=excluded.dOI_ema,
      vol_ema=excluded.vol_ema,
      spread_pct=excluded.spread_pct
  `);

  let wrote = 0;
  const rows = [];
  const chainRows = buildOptionChainRows(oc, strikesToUse);

  for (const row of chainRows) {
    const strike = Math.trunc(row.strike);
    const side = row.side;
    const oi = Number(row.oi || 0);
    const volume = Number(row.volume || 0);
    const v2o = safeVolToOi(volume, oi);
    let spread_pct = null;
    if (Number.isFinite(row.bid) && Number.isFinite(row.ask) && row.ask > 0) {
      const mid = (row.bid + row.ask) / 2;
      spread_pct = mid > 0 ? ((row.ask - row.bid) / mid) * 100 : null;
    }

    const d = computeDeltasForRow(db, { minute_ts, underlying, expiry, strike, side, oi, oi_prev_hint: null });
    const prevEma = prevEmaStmt.get(underlying, expiry, strike, side);
    const kRaw = getKRaw(prevEma?.minute_ts, minute_ts);
    const oi_ema = emaWithTime(prevEma?.oi_ema, oi, OI_ALPHA, kRaw);
    const vol_ema = emaWithTime(prevEma?.vol_ema, volume, VOL_ALPHA, kRaw);
    const dOI_ema = emaWithTime(prevEma?.dOI_ema, d.delta_oi, DOI_ALPHA, kRaw);

    ins.run(
      minute_ts,
      underlying,
      expiry,
      strike,
      side,
      oi,
      volume,
      d.delta_oi,
      0,
      d.delta_oi_pct,
      d.new_build ? 1 : 0,
      v2o,
      oi_ema,
      dOI_ema,
      vol_ema,
      spread_pct
    );
    rows.push({ strike, side });
    wrote++;
  }

  updateSum5ForMinute(db, { minute_ts, underlying, expiry, rows });

  sseBroadcast?.("chain_min", { minute_ts, underlying, expiry, atm_strike, strike_step, window: atmWindow, rows_count: rows.length });

  const wallRes = computeAndPersistWallsForMinute(db, { minute_ts, underlying, expiry, emitEvent });
  sseBroadcast?.("wall_state_min", { minute_ts, underlying, expiry, wrote: wallRes.wrote });

  const clRes = computeAndPersistClusterForMinute(db, { minute_ts, underlying, expiry });
  sseBroadcast?.("cluster_min", { minute_ts, underlying, expiry, wrote: clRes.wrote });

  const sfRes = computeAndPersistSellerFlowForMinute(db, { minute_ts, underlying, expiry, spot: spotValue });
  sseBroadcast?.("seller_flow_min", { minute_ts, underlying, expiry, wrote: sfRes.wrote });

  trackPremiumAndIV(db, { minute_ts, underlying, expiry, oc, strikesToUse, atmStrike: atm_strike });
  computeAndEmitReversalTriggers(db, { minute_ts, underlying, expiry, spot: spotValue, flags, emitEventOncePerMinute, emitEvent });

  // P0 Extended Features - with error handling and db instance passed
  try {
    console.log('[P0] Computing GEX Profile...');
    await computeGexProfile({ minuteTs: minute_ts, underlying, expiry, spot: spotValue, atmStrike: atm_strike, db });
  } catch (err) {
    console.error('[P0] Error in computeGexProfile:', err.message);
  }

  try {
    console.log('[P0] Computing IV Smile...');
    await computeIvSmile({ minuteTs: minute_ts, underlying, expiry, spot: spotValue, atmStrike: atm_strike, db });
  } catch (err) {
    console.error('[P0] Error in computeIvSmile:', err.message);
  }

  try {
    console.log('[P0] Computing Vol/OI Timeseries...');
    await computeVolOiTimeseries({ minuteTs: minute_ts, underlying, expiry, atmStrike: atm_strike, db });
  } catch (err) {
    console.error('[P0] Error in computeVolOiTimeseries:', err.message);
  }

  try {
    console.log('[P0] Computing Liquidity Vacuum...');
    await computeLiquidityVacuum({ minuteTs: minute_ts, underlying, expiry, atmStrike: atm_strike, db });
  } catch (err) {
    console.error('[P0] Error in computeLiquidityVacuum:', err.message);
  }

  try {
    console.log('[P0] Computing Premium Movers...');
    await computePremiumMovers({ minuteTs: minute_ts, underlying, expiry, atmStrike: atm_strike, db });
  } catch (err) {
    console.error('[P0] Error in computePremiumMovers:', err.message);
  }

  try {
    console.log('[P0] Computing PCR Trend...');
    await computePcrTrend({ minuteTs: minute_ts, underlying, expiry, db });
  } catch (err) {
    console.error('[P0] Error in computePcrTrend:', err.message);
  }

  try {
    console.log('[P0] Computing Momentum Velocity...');
    await computeMomentumVelocity({ minuteTs: minute_ts, underlying, expiry, atmStrike: atm_strike, db });
  } catch (err) {
    console.error('[P0] Error in computeMomentumVelocity:', err.message);
  }

  try {
    console.log('[P0] Computing Gamma Regime...');
    await computeGammaRegime({ minuteTs: minute_ts, underlying, expiry, spot: spotValue, db });
  } catch (err) {
    console.error('[P0] Error in computeGammaRegime:', err.message);
  }

  try {
    console.log('[P0] Computing Premium Decay...');
    await computePremiumDecay({ minuteTs: minute_ts, underlying, expiry, atmStrike: atm_strike, spot: spotValue, db });
  } catch (err) {
    console.error('[P0] Error in computePremiumDecay:', err.message);
  }

  try {
    console.log('[P0] Computing Execution Gates...');
    await computeExecutionGates({ minuteTs: minute_ts, underlying, expiry, atmStrike: atm_strike, db });
  } catch (err) {
    console.error('[P0] Error in computeExecutionGates:', err.message);
  }

  console.log('[P0] All P0 engines completed for minute:', new Date(minute_ts).toISOString());

  return { wrote };
}
