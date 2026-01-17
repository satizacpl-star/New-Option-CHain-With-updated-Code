import { getConfig } from "../config/defaults.js";
import { clamp01, emaWithTime, getKRaw } from "../utils/math.js";
import { getTodScale } from "../utils/time.js";

const EPS = 1e-9;
const config = getConfig();
const wallConfig = config.WALLS || {};
const OI_ALPHA = wallConfig.OI_ALPHA ?? 2 / (10 + 1);
const DOI_ALPHA = wallConfig.DOI_ALPHA ?? 2 / (5 + 1);
const SCORE_ALPHA = wallConfig.SCORE_ALPHA ?? 0.3333;
const VOL_ALPHA = wallConfig.VOL_ALPHA ?? 0.3333;
const Z0 = wallConfig.Z0 ?? 0.5;
const Z_SCALE = wallConfig.Z_SCALE ?? 3.0;

function median(values) {
  const nums = values.filter(Number.isFinite).slice().sort((a, b) => a - b);
  if (!nums.length) return 0;
  const mid = Math.floor(nums.length / 2);
  return nums.length % 2 ? nums[mid] : (nums[mid - 1] + nums[mid]) / 2;
}

function computeMad(values, med) {
  const deviations = values.map(v => Math.abs(v - med));
  return median(deviations);
}

function computeWindowBounds({ atmStrike, strikeStep, window }) {
  const fromStrike = atmStrike - window * strikeStep;
  const toStrike = atmStrike + window * strikeStep;
  return { fromStrike, toStrike };
}

function getNeighborOi(map, strike, step) {
  const left = map.get(strike - step) ?? map.get(strike - 2 * step);
  const right = map.get(strike + step) ?? map.get(strike + 2 * step);
  if (Number.isFinite(left) && Number.isFinite(right)) return (left + right) / 2;
  if (Number.isFinite(left)) return left;
  if (Number.isFinite(right)) return right;
  return null;
}

function passesSustain({ score_ema, persist, gap, v2o_adj, wallClass }) {
  if (!Number.isFinite(score_ema)) return false;
  if (!Number.isFinite(persist)) return false;
  if (!Number.isFinite(gap)) return false;
  if (!Number.isFinite(v2o_adj)) return false;
  if (score_ema < 7.2) return false;
  if (persist < 0.6) return false;
  if (gap < 0.2) return false;
  if (v2o_adj > 0.35) return false;
  if (wallClass === "BATTLEGROUND") return false;
  return true;
}

export function computeAndPersistWallsForMinute(db, { minute_ts, underlying, expiry, emitEvent }) {
  const meta = db.prepare(
    `SELECT atm_strike, strike_step
     FROM minute_meta
     WHERE minute_ts=? AND underlying=? AND expiry=?`
  ).get(minute_ts, underlying, expiry);
  if (!meta) return { wrote: 0 };

  const window = Math.max(1, Math.min(20, Number(process.env.WALL_WINDOW || 10)));
  const { fromStrike, toStrike } = computeWindowBounds({
    atmStrike: Number(meta.atm_strike),
    strikeStep: Number(meta.strike_step),
    window
  });

  const rows = db.prepare(
    `SELECT strike, side, oi, volume, delta_oi, oi_ema, dOI_ema, vol_ema
     FROM chain_min
     WHERE minute_ts=? AND underlying=? AND expiry=? AND strike BETWEEN ? AND ?`
  ).all(minute_ts, underlying, expiry, fromStrike, toStrike);
  if (!rows?.length) return { wrote: 0 };

  const bySide = { CE: [], PE: [] };
  for (const r of rows) bySide[r.side]?.push(r);

  const prevStateRows = db.prepare(
    `SELECT w1.minute_ts, w1.strike, w1.side, w1.score_ema, w1.peak_score, w1.lock_until_ts, w1.class,
            w1.v2o_adj, w1.gap, w1.persist, w1.dOI_ema, w1.unwind_pct_5m, w1.oi_ema, w1.vol_ema, w1.last_minute_ts
     FROM wall_state_min w1
     JOIN (
       SELECT strike, side, MAX(minute_ts) AS minute_ts
       FROM wall_state_min
       WHERE underlying=? AND expiry=? AND minute_ts < ?
       GROUP BY strike, side
     ) latest
       ON w1.strike = latest.strike
      AND w1.side = latest.side
      AND w1.minute_ts = latest.minute_ts
     WHERE w1.underlying=? AND w1.expiry=?`
  ).all(underlying, expiry, minute_ts, underlying, expiry);

  const prevStateMap = new Map(
    prevStateRows.map(row => [`${row.strike}-${row.side}`, row])
  );

  const prevMinuteRows = db.prepare(
    `SELECT minute_ts, strike, side, score_ema, peak_score, class, v2o_adj, gap, persist
     FROM wall_state_min
     WHERE underlying=? AND expiry=? AND minute_ts IN (?, ?)`
  ).all(underlying, expiry, minute_ts - 60000, minute_ts - 120000);

  const prevMinuteMap = new Map(
    prevMinuteRows.map(row => [`${row.minute_ts}-${row.strike}-${row.side}`, row])
  );

  const oi5mRows = db.prepare(
    `SELECT strike, side, oi
     FROM chain_min
     WHERE minute_ts=? AND underlying=? AND expiry=?`
  ).all(minute_ts - 5 * 60000, underlying, expiry);

  const oi5mMap = new Map(
    oi5mRows.map(row => [`${row.strike}-${row.side}`, row.oi])
  );

  const top3History = { CE: new Map(), PE: new Map() };
  for (const side of ["CE", "PE"]) {
    for (let i = 1; i <= 4; i++) {
      const ts = minute_ts - i * 60000;
      const rowsTop = db.prepare(
        `SELECT strike FROM chain_min
         WHERE minute_ts=? AND underlying=? AND expiry=? AND side=?
         ORDER BY oi_ema DESC LIMIT 3`
      ).all(ts, underlying, expiry, side);
      top3History[side].set(ts, new Set(rowsTop.map(r => Number(r.strike))));
    }
  }

  let wrote = 0;
  const topNow = { CE: null, PE: null };

  const ins = db.prepare(`
    INSERT INTO wall_state_min(
      minute_ts, underlying, expiry, strike, side,
      score_ema, class, peak_score, lock_until_ts, last_minute_ts,
      v2o_adj, gap, persist, dOI_ema, unwind_pct_5m, oi_ema, vol_ema, reasons_json
    )
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(minute_ts, underlying, expiry, strike, side) DO UPDATE SET
      score_ema=excluded.score_ema,
      class=excluded.class,
      peak_score=excluded.peak_score,
      lock_until_ts=excluded.lock_until_ts,
      last_minute_ts=excluded.last_minute_ts,
      v2o_adj=excluded.v2o_adj,
      gap=excluded.gap,
      persist=excluded.persist,
      dOI_ema=excluded.dOI_ema,
      unwind_pct_5m=excluded.unwind_pct_5m,
      oi_ema=excluded.oi_ema,
      vol_ema=excluded.vol_ema,
      reasons_json=excluded.reasons_json
  `);

  // Batch all inserts to execute in single transaction
  const allInserts = [];

  for (const side of ["CE", "PE"]) {
    const sideRows = bySide[side] || [];
    if (!sideRows.length) continue;

    const strikeStep = Number(meta.strike_step) || 1;
    const computed = sideRows.map(r => {
      const strike = Number(r.strike);
      const oi = Number(r.oi || 0);
      const volume = Number(r.volume || 0);
      const deltaOi = Number(r.delta_oi || 0);
      const prev = prevStateMap.get(`${strike}-${side}`);
      const k_raw = getKRaw(prev?.last_minute_ts ?? prev?.minute_ts, minute_ts);
      const oi_ema = Number.isFinite(r.oi_ema) ? Number(r.oi_ema) : emaWithTime(prev?.oi_ema, oi, OI_ALPHA, k_raw);
      const vol_ema = Number.isFinite(r.vol_ema) ? Number(r.vol_ema) : emaWithTime(prev?.vol_ema, volume, VOL_ALPHA, k_raw);
      const dOI_ema = Number.isFinite(r.dOI_ema) ? Number(r.dOI_ema) : emaWithTime(prev?.dOI_ema, deltaOi, DOI_ALPHA, k_raw);
      return { strike, oi, volume, deltaOi, prev, k_raw, oi_ema, vol_ema, dOI_ema };
    });

    const oiEmaValues = computed.map(r => r.oi_ema);
    const med = median(oiEmaValues);
    const mad = computeMad(oiEmaValues, med);
    const denom = 1.4826 * mad + EPS;
    const oiEmaByStrike = new Map(computed.map(r => [r.strike, r.oi_ema]));

    const topNowSet = new Set(
      computed
        .slice()
        .sort((a, b) => b.oi_ema - a.oi_ema)
        .slice(0, 3)
        .map(r => r.strike)
    );

    for (const row of computed) {
      const strike = row.strike;
      const z = (row.oi_ema - med) / denom;
      const sizeN = clamp01((z - Z0) / Z_SCALE);

      const adjAvg = getNeighborOi(oiEmaByStrike, strike, strikeStep);
      const gap = adjAvg == null ? 0 : (row.oi_ema - adjAvg) / Math.max(adjAvg, EPS);
      const gapN = gap < 0.2 ? 0 : clamp01((gap - 0.2) / 0.5);

      const todScale = getTodScale(minute_ts);
      const v2o = row.vol_ema / Math.max(row.oi_ema, EPS);
      const v2o_adj = v2o / todScale;
      const churnN = clamp01((v2o_adj - 0.25) / 0.25);
      const battleground = v2o_adj > 0.5;

      let topCount = topNowSet.has(strike) ? 1 : 0;
      for (let i = 1; i <= 4; i++) {
        const ts = minute_ts - i * 60000;
        const set = top3History[side].get(ts);
        if (set?.has(strike)) topCount += 1;
      }
      const persist = topCount / 5;

      const score_raw = 10 * clamp01(
        0.4 * sizeN +
        0.25 * persist +
        0.2 * gapN +
        0.15 * (1 - churnN)
      );
      const score_ema = emaWithTime(row.prev?.score_ema, score_raw, SCORE_ALPHA, row.k_raw);

      const oi5m = Number(oi5mMap.get(`${strike}-${side}`) || 0);
      const unwind_pct_5m = oi5m > 0 && row.oi < oi5m ? (oi5m - row.oi) / oi5m : 0;

      const peak_score = Math.max(Number(row.prev?.peak_score || 0), Number(score_ema || 0));
      const lock_until_ts = Number(row.prev?.lock_until_ts || 0);
      const lockActive = lock_until_ts > minute_ts;

      const prevMinute = prevMinuteMap.get(`${minute_ts - 60000}-${strike}-${side}`);
      const prev2 = prevMinuteMap.get(`${minute_ts - 120000}-${strike}-${side}`);
      const hasConsecutivePrev = prevMinute?.minute_ts === minute_ts - 60000 && row.k_raw === 1;
      const decayNow = score_ema < 0.65 * peak_score;
      const decayPrev = hasConsecutivePrev ? (prevMinute.score_ema < 0.65 * prevMinute.peak_score) : false;
      const decayBreak = hasConsecutivePrev ? (decayNow && decayPrev) : false;
      const dOiEmaSafe = Number.isFinite(row.dOI_ema) ? row.dOI_ema : 0;
      const directionalFlip = dOiEmaSafe < 0;
      const hardBreak = decayBreak || unwind_pct_5m > 0.18 || directionalFlip;

      const currentPass = passesSustain({ score_ema, persist, gap, v2o_adj, wallClass: battleground ? "BATTLEGROUND" : "OK" });
      const prev1 = prevMinute;
      const prev1Pass = prev1 ? passesSustain({
        score_ema: prev1.score_ema,
        persist: prev1.persist,
        gap: prev1.gap,
        v2o_adj: prev1.v2o_adj,
        wallClass: prev1.class
      }) : false;
      const prev2Pass = prev2 ? passesSustain({
        score_ema: prev2.score_ema,
        persist: prev2.persist,
        gap: prev2.gap,
        v2o_adj: prev2.v2o_adj,
        wallClass: prev2.class
      }) : false;
      const passCount = Number(currentPass) + Number(prev1Pass) + Number(prev2Pass);
      const missingWindow = !prev1 || !prev2;
      const eligibleStrong = passCount >= 2 && !battleground && !missingWindow;

      const staleBlocked = row.k_raw > 3;
      let wallClass = row.prev?.class || "WEAKENING";
      let nextLock = lock_until_ts || null;

      // FIXED: Downgrade stale STRONG walls to WEAKENING
      if (staleBlocked && (wallClass === "STRONG" || wallClass === "HOLD")) {
        wallClass = "WEAKENING";
        nextLock = null;
      }

      if (!staleBlocked) {
        if (battleground) {
          wallClass = "BATTLEGROUND";
          nextLock = null;
        } else if (row.prev?.class === "STRONG" || row.prev?.class === "HOLD") {
          if (lockActive) {
            if (hardBreak) {
              wallClass = "WEAKENING";
              nextLock = null;
            } else {
              wallClass = eligibleStrong ? "STRONG" : "HOLD";
              if (eligibleStrong) nextLock = Math.max(lock_until_ts, minute_ts + 5 * 60000);
            }
          } else {
            if (hardBreak) {
              wallClass = "WEAKENING";
              nextLock = null;
            } else if (eligibleStrong) {
              wallClass = "STRONG";
              nextLock = minute_ts + 5 * 60000;
            } else {
              wallClass = "WEAKENING";
              nextLock = null;
            }
          }
        } else if (eligibleStrong) {
          wallClass = "STRONG";
          nextLock = minute_ts + 5 * 60000;
        } else {
          wallClass = "WEAKENING";
          nextLock = null;
        }
      }

      const reasons = {
        sizeN: Number(sizeN.toFixed(4)),
        v2o_adj: Number(v2o_adj.toFixed(6)),
        churnN: Number(churnN.toFixed(4)),
        gap: Number(gap.toFixed(4)),
        gapN: Number(gapN.toFixed(4)),
        persist: Number(persist.toFixed(4)),
        score_raw: Number(score_raw.toFixed(4)),
        score_ema: Number(score_ema.toFixed(4)),
        peak_score: Number(peak_score.toFixed(4)),
        unwind_pct_5m: Number(unwind_pct_5m.toFixed(4)),
        dOI_ema: Number(dOiEmaSafe.toFixed(2)),
        lock_active: lockActive ? 1 : 0,
        eligibleStrong: eligibleStrong ? 1 : 0,
        battleground: battleground ? 1 : 0,
        stale_blocked: staleBlocked ? 1 : 0,
        k_raw: row.k_raw
      };

      // Collect insert args for batch transaction
      allInserts.push([
        minute_ts,
        underlying,
        expiry,
        strike,
        side,
        score_ema,
        wallClass,
        peak_score,
        nextLock ?? null,
        minute_ts,
        v2o_adj,
        gap,
        persist,
        dOiEmaSafe,
        unwind_pct_5m,
        row.oi_ema,
        row.vol_ema,
        JSON.stringify(reasons)
      ]);
      wrote++;

      if (!topNow[side] || score_ema > topNow[side].wall_score) {
        topNow[side] = { strike, side, wall_score: score_ema, status: wallClass, staleBlocked };
      }

      const prev = prevMinute;
      if (!staleBlocked && prev?.score_ema != null) {
        const deltaScore = score_ema - Number(prev.score_ema);
        if (deltaScore >= 0.5) {
          emitEvent?.(
            "WALL_SCORE_UP",
            { strike, side, wall_score: score_ema, prev_wall_score: prev.score_ema, delta_score: deltaScore },
            { expiry, strike, side, minute_ts }
          );
        } else if (deltaScore <= -0.5) {
          emitEvent?.(
            "WALL_SCORE_DOWN",
            { strike, side, wall_score: score_ema, prev_wall_score: prev.score_ema, delta_score: deltaScore },
            { expiry, strike, side, minute_ts }
          );
        }
      }
    }
  }

  // Execute all inserts in single transaction (OPTIMIZATION)
  if (allInserts.length > 0) {
    const insertMany = db.transaction((items) => {
      for (const item of items) {
        ins.run(...item);
      }
    });
    insertMany(allInserts);
  }

  const prevTopStmt = db.prepare(
    `SELECT strike, score_ema AS wall_score, class AS status FROM wall_state_min
     WHERE minute_ts=? AND underlying=? AND expiry=? AND side=?
     ORDER BY score_ema DESC LIMIT 1`
  );

  for (const side of ["CE", "PE"]) {
    const prevTop = prevTopStmt.get(minute_ts - 60000, underlying, expiry, side);
    const currentTop = topNow[side];
    if (prevTop && currentTop && !currentTop.staleBlocked && Number(prevTop.strike) !== Number(currentTop.strike)) {
      emitEvent?.(
        "WALL_MIGRATE",
        {
          side,
          prevStrike: prevTop.strike,
          prevWallScore: prevTop.wall_score,
          strike: currentTop.strike,
          wall_score: currentTop.wall_score,
          prevStatus: prevTop.status,
          status: currentTop.status
        },
        { expiry, strike: currentTop.strike, side, minute_ts }
      );
    }
  }

  return { wrote };
}
