import { clamp, getKRaw } from "../utils/math.js";
import { evalNoTradeGate } from "../utils/time.js";

function median(arr) {
  const a = arr.filter(Number.isFinite).slice().sort((x,y)=>x-y);
  if (!a.length) return 0;
  const mid = Math.floor(a.length/2);
  return a.length%2 ? a[mid] : (a[mid-1]+a[mid])/2;
}

export function computeAndEmitReversalTriggers(db, { minute_ts, underlying, expiry, spot, flags, emitEventOncePerMinute, emitEvent }) {
  const gateFlags = { ...flags, market_open: true };
  const gate = evalNoTradeGate({ flags: gateFlags, spread_pct: null, oi_total: null, volume_total: null, slippage_pct: null });
  if (!gate.allowed) {
    emitEventOncePerMinute?.("NO_TRADE", minute_ts, { reasons: gate.reasons, flags: gateFlags }, { expiry });
    emitEventOncePerMinute?.(`NO_TRADE:${gate.reasons.join("|")}`, minute_ts, { reasons: gate.reasons, flags: gateFlags }, { expiry });
    return { emitted: 0, gated: true };
  }

  const exitTh  = Number(process.env.EXIT_THRESHOLD_SUM5 || 1500000);
  const unwindPctTh = Number(process.env.UNWIND_PCT_THRESHOLD || 25);
  const trapSpike = Number(process.env.TRAP_VOL_TO_OI_SPIKE || 1.8);

  const rows = db.prepare(
    `SELECT d.strike, d.side, d.oi, d.delta_oi_sum5, d.vol_to_oi, d.dOI_ema,
            w.score_ema AS wall_score, w.class AS wall_class, w.last_minute_ts
     FROM chain_min d
     LEFT JOIN wall_state_min w
       ON w.minute_ts=d.minute_ts AND w.underlying=d.underlying AND w.expiry=d.expiry
      AND w.strike=d.strike AND w.side=d.side
     WHERE d.minute_ts=? AND d.underlying=? AND d.expiry=?`
  ).all(minute_ts, underlying, expiry);

  if (!rows?.length) return { emitted: 0, gated: false };

  const byStrike = new Map();
  for (const r of rows) {
    const k = Number(r.strike);
    if (!byStrike.has(k)) byStrike.set(k, { CE:null, PE:null });
    byStrike.get(k)[r.side] = r;
  }

  const medCE = median(rows.filter(r=>r.side==="CE").map(r=>Number(r.vol_to_oi||0))) || 1;
  const medPE = median(rows.filter(r=>r.side==="PE").map(r=>Number(r.vol_to_oi||0))) || 1;

  const metaNow = db.prepare(
    `SELECT spot, strike_step FROM minute_meta WHERE minute_ts=? AND underlying=? AND expiry=?`
  ).get(minute_ts, underlying, expiry);
  const spotNow = Number(metaNow?.spot ?? spot ?? 0);
  const strikeStep = Number(metaNow?.strike_step ?? 0);
  const prevMeta = db.prepare(
    `SELECT spot FROM minute_meta WHERE minute_ts=? AND underlying=? AND expiry=?`
  ).get(minute_ts - 60000, underlying, expiry);
  const prevSpot = prevMeta ? Number(prevMeta.spot) : null;
  const atr1m = Number(metaNow?.atr_1m);
  const atrMissing = !Number.isFinite(atr1m);
  const bufferCandidates = [
    0.001 * spotNow,
    strikeStep ? 0.5 * strikeStep : 0
  ];
  if (!atrMissing) bufferCandidates.push(0.25 * atr1m);
  const bufferPts = Math.max(...bufferCandidates);

  const prevWallStmt = db.prepare(
    `SELECT last_minute_ts, minute_ts FROM wall_state_min
     WHERE underlying=? AND expiry=? AND strike=? AND side=? AND minute_ts < ?
     ORDER BY minute_ts DESC LIMIT 1`
  );

  let emitted = 0;

  for (const r of rows) {
    const strike = Number(r.strike);
    const side = r.side;

    const flow5 = Number(r.delta_oi_sum5 || 0);
    const wallClass = r.wall_class || "WEAKENING";
    const doiEma = Number(r.dOI_ema ?? 0);
    const prevWall = prevWallStmt.get(underlying, expiry, strike, side, minute_ts);
    const kRaw = getKRaw(prevWall?.last_minute_ts ?? prevWall?.minute_ts, minute_ts);
    if (kRaw > 3) continue;

    const prevOiRow = db.prepare(
      `SELECT oi FROM chain_min
       WHERE minute_ts=? AND underlying=? AND expiry=? AND strike=? AND side=?`
    ).get(minute_ts - 60000, underlying, expiry, strike, side);

    const oiPrev = prevOiRow ? Number(prevOiRow.oi) : 0;
    const oiNow  = Number(r.oi || 0);
    const unwind_pct = (oiPrev > 0 && oiNow < oiPrev) ? ((oiPrev-oiNow)/oiPrev)*100 : 0;

    const oppSide = side === "CE" ? "PE" : "CE";
    const opp = byStrike.get(strike)?.[oppSide];
    const oppV2O = Number(opp?.vol_to_oi || 0);
    const oppMed = oppSide === "CE" ? medCE : medPE;
    const oppSpike = oppMed > 0 ? (oppV2O/oppMed) : 0;

    const cond1 = flow5 <= -exitTh && unwind_pct >= unwindPctTh;
    const cond2 = oppSpike >= trapSpike;
    const cond3 = (wallClass !== "BATTLEGROUND");

    const breakUpNow = spotNow > strike + bufferPts;
    const breakUpPrev = prevSpot != null ? prevSpot > strike + bufferPts : false;
    const breakDownNow = spotNow < strike - bufferPts;
    const breakDownPrev = prevSpot != null ? prevSpot < strike - bufferPts : false;
    const breakConfirmed = side === "CE"
      ? (breakUpNow && breakUpPrev)
      : (breakDownNow && breakDownPrev);

    const oppDoiEma = Number(byStrike.get(strike)?.[oppSide]?.dOI_ema ?? 0);
    const flowAgreement = doiEma < 0 && oppDoiEma > 0;

    // FIXED: Use weighted scoring instead of requiring ALL conditions
    // Calculate individual condition scores
    const score1 = cond1 ? 1 : 0;  // Flow unwind
    const score2 = cond2 ? 1 : 0;  // Opposite side spike
    const score3 = cond3 ? 1 : 0;  // Not battleground
    const score4 = breakConfirmed ? 1 : 0;  // Price break confirmed
    const score5 = flowAgreement ? 1 : 0;  // Flow agreement
    
    const totalConditions = score1 + score2 + score3 + score4 + score5;
    
    // Require at least 3 out of 5 conditions (60% threshold)
    // Must have either cond1 (unwind) OR cond2 (spike)
    if (totalConditions < 3 || (!cond1 && !cond2)) continue;

    const dir = (side === "CE") ? "BULLISH" : "BEARISH";
    const flowStrength = clamp(Math.abs(flow5) / Math.max(exitTh, 1), 0, 1);
    const unwindStrength = clamp(unwind_pct / Math.max(unwindPctTh, 1), 0, 1);
    const oppStrength = clamp(oppSpike / Math.max(trapSpike, 1), 0, 1);
    const confidence = clamp(
      0.4 * flowStrength +
      0.4 * unwindStrength +
      0.2 * oppStrength,
      0, 1
    );

    // Dedup per minute+strike+side+dir
    const gateKey = `REVERSAL_TRIGGER:${strike}:${side}:${dir}`;
    const info = db.prepare(`
      INSERT OR IGNORE INTO minute_event_gate(minute_ts, underlying, expiry, event_type)
      VALUES(?,?,?,?)
    `).run(minute_ts, underlying, expiry, gateKey);

    if (info.changes !== 1) continue;

    emitEvent?.("REVERSAL_TRIGGER", {
      dir,
      strike,
      failed_side: side,
      flow5,
      unwind_pct,
      wall_status: wallClass,
      buffer_pts: Number(bufferPts.toFixed(3)),
      atr_missing: atrMissing ? 1 : 0,
      flow_agreement: flowAgreement ? 1 : 0,
      break_confirmed: breakConfirmed ? 1 : 0,
      opp_spike: Number(oppSpike.toFixed(3)),
      spot: spotNow,
      prevSpot,
      confidence: Number(confidence.toFixed(3)),
      invalidation: "Sellers rebuild (flow5 turns positive) OR price returns inside failed wall band"
    }, { expiry, strike, side, minute_ts });

    emitted++;
  }

  return { emitted, gated: false };
}
