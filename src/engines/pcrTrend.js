/**
 * PCR Trend Strength Engine
 * Tracks PCR velocity, acceleration, and trend strength (not just PCR value)
 */

import { getDb } from "../db.js";
import { zScore } from "../utils/math.js";

/**
 * Compute PCR trend metrics
 */
async function computePcrTrend({ minuteTs, underlying, expiry, db }) {
  const database = db || getDb();

  // Get current PCR
  const currentPcr = database
    .prepare(
      `
    SELECT 
      SUM(CASE WHEN side = 'PE' THEN oi ELSE 0 END) as put_oi,
      SUM(CASE WHEN side = 'CE' THEN oi ELSE 0 END) as call_oi
    FROM chain_min
    WHERE minute_ts = ? AND underlying = ? AND expiry = ?
  `
    )
    .get(minuteTs, underlying, expiry);

  if (!currentPcr || !currentPcr.call_oi || currentPcr.call_oi === 0) {
    console.log(`[PCR] No OI data found for ${underlying} ${expiry} at ${new Date(minuteTs).toISOString()}`);
    return { pcr: null, metrics: null };
  }

  const pcrValue = currentPcr.put_oi / currentPcr.call_oi;

  // Get historical PCR for velocity and acceleration
  const ts5m = minuteTs - 5 * 60 * 1000;
  const ts10m = minuteTs - 10 * 60 * 1000;

  const historicalPcr = database
    .prepare(
      `
    SELECT pcr_value, minute_ts
    FROM pcr_trend
    WHERE underlying = ? AND expiry = ?
      AND minute_ts >= ? AND minute_ts < ?
    ORDER BY minute_ts DESC
  `
    )
    .all(underlying, expiry, ts10m, minuteTs);

  // Calculate velocity (ΔPCR / 5m)
  let velocity = null;
  let acceleration = null;

  if (historicalPcr.length > 0) {
    const pcr5mAgo = historicalPcr.find(h => h.minute_ts <= ts5m);
    if (pcr5mAgo) {
      velocity = (pcrValue - pcr5mAgo.pcr_value) / 5; // per minute
    }

    // Calculate acceleration (change in velocity)
    if (historicalPcr.length >= 2 && velocity !== null) {
      const pcr10mAgo = historicalPcr.find(h => h.minute_ts <= ts10m);
      if (pcr10mAgo && pcr5mAgo) {
        const prevVelocity = (pcr5mAgo.pcr_value - pcr10mAgo.pcr_value) / 5;
        acceleration = velocity - prevVelocity;
      }
    }
  }

  // Get rolling window for z-score (last 60 samples)
  const rollingWindow = database
    .prepare(
      `
    SELECT pcr_value FROM pcr_trend
    WHERE underlying = ? AND expiry = ?
      AND minute_ts < ?
    ORDER BY minute_ts DESC
    LIMIT 60
  `
    )
    .all(underlying, expiry, minuteTs);

  const pcrValues = rollingWindow.map(r => r.pcr_value);
  const trendStrengthZscore = pcrValues.length > 10
    ? zScore(pcrValue, pcrValues)
    : null;

  // Detect PCR reversal
  let isReversal = false;
  let reversalDirection = null;

  if (velocity !== null && Math.abs(velocity) > 0.01) {
    // PCR interpretation: Lower PCR = Less puts relative to calls = Bullish sentiment
    // Higher PCR = More puts relative to calls = Bearish sentiment
    
    // Fast PCR drop (velocity < 0): Puts decreasing relative to calls = Bullish reversal
    if (velocity < -0.01 && trendStrengthZscore && trendStrengthZscore < -1) {
      isReversal = true;
      reversalDirection = "BULL_TO_BEAR"; // PCR dropping = Bullish (corrected)
    }
    // Fast PCR rise (velocity > 0): Puts increasing relative to calls = Bearish reversal
    else if (velocity > 0.01 && trendStrengthZscore && trendStrengthZscore > 1) {
      isReversal = true;
      reversalDirection = "BEAR_TO_BULL"; // PCR rising = Bearish (corrected)
    }
  }

  // Store in database
  const insertStmt = database.prepare(`
    INSERT OR REPLACE INTO pcr_trend
    (minute_ts, underlying, expiry, pcr_value, pcr_velocity, pcr_acceleration, trend_strength_zscore, is_reversal, reversal_direction)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  insertStmt.run(
    minuteTs,
    underlying,
    expiry,
    pcrValue,
    velocity,
    acceleration,
    trendStrengthZscore,
    isReversal ? 1 : 0,
    reversalDirection
  );

  console.log(`[PCR] ✓ Computed trend: PCR=${pcrValue.toFixed(3)}, velocity=${velocity?.toFixed(5) || 'N/A'}, reversal=${reversalDirection || 'none'}`);

  return {
    pcr: {
      value: pcrValue,
      putOi: currentPcr.put_oi,
      callOi: currentPcr.call_oi
    },
    metrics: {
      velocity,
      acceleration,
      trendStrengthZscore,
      isReversal,
      reversalDirection
    },
    updatedTs: minuteTs
  };
}

/**
 * Get PCR trend history
 */
function getPcrTrendHistory(underlying, expiry, windowMinutes = 60) {
  const db = getDb();
  const now = Date.now();
  const startTs = now - windowMinutes * 60 * 1000;

  const data = db
    .prepare(
      `
    SELECT * FROM pcr_trend
    WHERE underlying = ? AND expiry = ?
      AND minute_ts >= ?
    ORDER BY minute_ts ASC
  `
    )
    .all(underlying, expiry, startTs);

  const reversals = data.filter(d => d.is_reversal === 1);

  return {
    history: data.map(d => ({
      ts: d.minute_ts,
      pcrValue: d.pcr_value,
      velocity: d.pcr_velocity,
      acceleration: d.pcr_acceleration,
      trendStrength: d.trend_strength_zscore
    })),
    reversals: reversals.map(r => ({
      ts: r.minute_ts,
      direction: r.reversal_direction,
      pcrValue: r.pcr_value,
      velocity: r.pcr_velocity
    })),
    latest: data.length > 0 ? data[data.length - 1] : null,
    updatedTs: data.length > 0 ? data[data.length - 1].minute_ts : null
  };
}

export {
  computePcrTrend,
  getPcrTrendHistory
};
