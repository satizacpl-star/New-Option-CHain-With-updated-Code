import { clamp } from "../utils/math.js";

function median(arr) {
  const a = arr.filter(Number.isFinite).slice().sort((x,y)=>x-y);
  if (!a.length) return 0;
  const mid = Math.floor(a.length/2);
  return a.length%2 ? a[mid] : (a[mid-1]+a[mid])/2;
}

export function computeAndPersistSellerFlowForMinute(db, { minute_ts, underlying, expiry, spot }) {
  const buildTh = Number(process.env.BUILD_THRESHOLD_SUM5 || 1500000);
  const exitTh  = Number(process.env.EXIT_THRESHOLD_SUM5  || 1500000);
  const defendDistPct = Number(process.env.DEFEND_DISTANCE_PCT || 0.12);
  const unwindPctTh = Number(process.env.UNWIND_PCT_THRESHOLD || 25);
  const trapSpike = Number(process.env.TRAP_VOL_TO_OI_SPIKE || 1.8);
  const atmOiScaleBase = Number(process.env.ATM_OI_SCALE_BASE || 1000000);

  const rows = db.prepare(
    `SELECT d.strike, d.side, d.oi, d.delta_oi_sum5, d.vol_to_oi,
            w.score_ema AS wall_score, w.class AS wall_status
     FROM chain_min d
     LEFT JOIN wall_state_min w
       ON w.minute_ts=d.minute_ts AND w.underlying=d.underlying AND w.expiry=d.expiry
      AND w.strike=d.strike AND w.side=d.side
     WHERE d.minute_ts=? AND d.underlying=? AND d.expiry=?`
  ).all(minute_ts, underlying, expiry);

  if (!rows?.length) return { wrote: 0 };

  const prevStateStmt = db.prepare(
    `SELECT state FROM seller_flow_min
     WHERE minute_ts=? AND underlying=? AND expiry=? AND strike=? AND side=?`
  );

  const ins = db.prepare(`
    INSERT INTO seller_flow_min(minute_ts, underlying, expiry, strike, side, state, score, reasons_json)
    VALUES(?,?,?,?,?,?,?,?)
    ON CONFLICT(minute_ts, underlying, expiry, strike, side) DO UPDATE SET
      state=excluded.state,
      score=excluded.score,
      reasons_json=excluded.reasons_json
  `);

  const byStrike = new Map();
  for (const r of rows) {
    const k = Number(r.strike);
    if (!byStrike.has(k)) byStrike.set(k, { CE:null, PE:null });
    byStrike.get(k)[r.side] = r;
  }

  const strikes = Array.from(byStrike.keys());
  const atmStrike = (spot && strikes.length)
    ? strikes.reduce((best, s) => (Math.abs(s - spot) < Math.abs(best - spot) ? s : best), strikes[0])
    : null;
  const atmRow = atmStrike != null ? byStrike.get(atmStrike) : null;
  const scaleForSide = {};
  for (const side of ["CE", "PE"]) {
    const atmOi = Number(atmRow?.[side]?.oi || 0);
    const scale = atmOiScaleBase > 0 ? clamp(atmOi / atmOiScaleBase, 0.5, 3) : 1;
    scaleForSide[side] = scale || 1;
  }

  const medCE = median(rows.filter(r=>r.side==="CE").map(r=>Number(r.vol_to_oi||0))) || 1;
  const medPE = median(rows.filter(r=>r.side==="PE").map(r=>Number(r.vol_to_oi||0))) || 1;

  let wrote = 0;

  for (const r of rows) {
    const strike = Number(r.strike);
    const side = r.side;

    const flow5 = Number(r.delta_oi_sum5 || 0);
    const wallScore = Number(r.wall_score || 0);
    const wallStatus = r.wall_status || "WEAKENING";
    const distance_pct = (spot && strike) ? (Math.abs(spot-strike)/strike)*100 : 999;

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

    const prev = prevStateStmt.get(minute_ts - 60000, underlying, expiry, strike, side);
    let state = prev?.state || "EXIT";

    const buildThEff = buildTh * (scaleForSide[side] || 1);
    const exitThEff = exitTh * (scaleForSide[side] || 1);

    // FIXED: Exclusive state machine transitions with proper precedence
    // Priority: EXIT > TRAP > DEFEND > BUILD
    
    // First check exit conditions (highest priority)
    if ((state === "BUILD" || state === "DEFEND" || state === "TRAP") && 
        (flow5 <= -exitThEff || unwind_pct >= unwindPctTh)) {
      state = "EXIT";
    }
    // Check trap condition (only from DEFEND state)
    else if (state === "DEFEND" && oppSpike >= trapSpike && flow5 > -exitThEff) {
      state = "TRAP";
    }
    // Check defend condition (only from BUILD state)
    else if (state === "BUILD" && distance_pct <= defendDistPct && wallScore >= 6) {
      state = "DEFEND";
    }
    // Check build condition (entry from EXIT or initial state)
    else if ((state === "EXIT" || !prev) && flow5 >= buildThEff && wallScore >= 6) {
      state = "BUILD";
    }

    const flowScore = clamp(Math.abs(flow5)/Math.max(buildThEff,1),0,2);
    const score = clamp(0.6*(wallScore/10)+0.4*(flowScore/2),0,1)*10;

    const reasons = { flow5, wallScore, wallStatus, distance_pct:Number(distance_pct.toFixed(4)), unwind_pct:Number(unwind_pct.toFixed(3)), opp_v2o:Number(oppV2O.toFixed(6)), opp_spike:Number(oppSpike.toFixed(3)), thresholds:{ buildTh: buildThEff, exitTh: exitThEff, defendDistPct, unwindPctTh, trapSpike, scale: scaleForSide[side], atmStrike } };

    ins.run(minute_ts, underlying, expiry, strike, side, state, score, JSON.stringify(reasons));
    wrote++;
  }

  return { wrote };
}
