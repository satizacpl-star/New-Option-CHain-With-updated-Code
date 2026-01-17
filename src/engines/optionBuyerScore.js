/**
 * Option Buyer Scoring Engine
 * 
 * Implements the 8-factor scoring model from TRADE_RECOMMENDATION_DASHBOARD.md:
 * 1. Premium Momentum (0-2 pts)
 * 2. Vol/OI Ratio (0-2 pts)
 * 3. IV Percentile (0-2 pts)
 * 4. Max Pain Distance (0-1 pt)
 * 5. Smart Money Flow (0-1 pt)
 * 6. Wall Strength (0-1 pt)
 * 7. Session Timing (1-2 pts)
 * 8. ATM Proximity (0-1 pt)
 * 
 * Total Score: 0-10
 * Confidence: HIGH (>=7), MODERATE (5-6.9), LOW (<5)
 */

import { getConfig } from "../config/defaults.js";
import { calculateDynamicStopLoss } from "../utils/risk.js";

export function scoreOptionBuyerStrikes(db, underlying, expiry, spot) {
  const config = getConfig();
  const latestMeta = db.prepare(`
    SELECT minute_ts, strike_step, spot
    FROM minute_meta
    WHERE underlying = ? AND expiry = ?
    ORDER BY minute_ts DESC LIMIT 1
  `).get(underlying, expiry);

  if (!latestMeta?.minute_ts) {
    return [];
  }

  const minute_ts = latestMeta.minute_ts;
  const strikeStep = Number(latestMeta.strike_step) || 1;
  const effectiveSpot = Number.isFinite(spot) ? spot : Number(latestMeta.spot || 0);

  const chainRows = db.prepare(`
    SELECT * FROM chain_min
    WHERE underlying = ? AND expiry = ? AND minute_ts = ?
  `).all(underlying, expiry, minute_ts);

  if (!chainRows || chainRows.length === 0) {
    return [];
  }

  const recommendations = [];
  const now = Date.now();
  const currentHour = new Date().getHours();
  const currentMinute = new Date().getMinutes();

  // Calculate session timing score
  const sessionScore = calculateSessionTimingScore(currentHour, currentMinute);

  const maxPainRow = db.prepare(`
    SELECT max_pain FROM session_meta
    WHERE underlying = ? AND expiry = ?
    ORDER BY minute_ts DESC LIMIT 1
  `).get(underlying, expiry);
  const maxPain = maxPainRow?.max_pain || effectiveSpot;

  // Get total OI for wall strength calculation
  const totalOi = chainRows.reduce((sum, row) => sum + (Number(row.oi) || 0), 0) || 1;

  const momentumMap = buildLatestMap(db, {
    table: "momentum_velocity",
    underlying,
    expiry,
    minute_ts
  });

  const ivMap = buildLatestMap(db, {
    table: "iv_track",
    underlying,
    expiry,
    minute_ts
  });

  const wallContext = loadWallContext(db, { underlying, expiry, minute_ts });

  for (const row of chainRows) {
    const key = `${row.strike}-${row.side}`;
    const score = calculateStrikeScore({
      chainData: row,
      momentumData: momentumMap.get(key),
      ivData: ivMap.get(key),
      spot: effectiveSpot,
      maxPain,
      totalOi,
      sessionScore,
      now,
      strikeStep,
      wallContext,
      config
    });

    if (score && score.totalScore >= 5) {
      recommendations.push(score);
    }
  }

  // Sort by score descending, take top 3
  recommendations.sort((a, b) => b.totalScore - a.totalScore);
  return recommendations.slice(0, 3);
}

function calculateStrikeScore({
  chainData,
  momentumData,
  ivData,
  spot,
  maxPain,
  totalOi,
  sessionScore,
  now,
  strikeStep,
  wallContext,
  config
}) {
  let score = 0;
  const signals = [];

  if (!chainData || !chainData.ltp || chainData.ltp <= 0) {
    return null;
  }

  // 1. PREMIUM MOMENTUM (0-2 pts)
  let premiumScore = 0;
  let premiumStatus = 'neutral';
  let premiumMessage = 'Premium momentum: Neutral';
  
  if (momentumData) {
    const velocity = momentumData.velocity_60s || 0;
    const pctChange = (velocity / (chainData.ltp || 1)) * 100;
    
    if (pctChange > 20) {
      premiumScore = 2;
      premiumStatus = 'strong';
      premiumMessage = `Premium surge: +${pctChange.toFixed(1)}% (Strong momentum)`;
    } else if (pctChange > 10) {
      premiumScore = 1.5;
      premiumStatus = 'good';
      premiumMessage = `Premium rising: +${pctChange.toFixed(1)}% (Good momentum)`;
    } else if (pctChange < -10) {
      premiumScore = -1;
      premiumStatus = 'warning';
      premiumMessage = `Premium decaying: ${pctChange.toFixed(1)}% (Avoid)`;
    } else {
      premiumMessage = `Premium change: ${pctChange.toFixed(1)}% (Neutral)`;
    }
  }
  
  score += premiumScore;
  signals.push({ type: 'premium', status: premiumStatus, message: premiumMessage });

  // 2. VOL/OI RATIO (0-2 pts)
  const volume = chainData.volume || 0;
  const oi = chainData.oi || 1;
  const deltaOi = chainData.delta_oi || 0;
  const volOiRatio = volume / oi;

  let volOiScore = 0;
  let volOiStatus = 'neutral';
  let volOiMessage = 'Vol/OI ratio: Normal';

  if (volOiRatio > 3 && deltaOi > 0) {
    volOiScore = 2;
    volOiStatus = 'strong';
    volOiMessage = `Vol/OI: ${volOiRatio.toFixed(2)} (Strong fresh positions)`;
  } else if (volOiRatio > 2 && deltaOi > 0) {
    volOiScore = 1.5;
    volOiStatus = 'good';
    volOiMessage = `Vol/OI: ${volOiRatio.toFixed(2)} (Fresh positions building)`;
  } else if (volOiRatio < 0.5) {
    volOiScore = -1;
    volOiStatus = 'warning';
    volOiMessage = `Vol/OI: ${volOiRatio.toFixed(2)} (Position squaring - avoid)`;
  } else {
    volOiMessage = `Vol/OI: ${volOiRatio.toFixed(2)} (Normal activity)`;
  }

  score += volOiScore;
  signals.push({ type: 'voloi', status: volOiStatus, message: volOiMessage });

  // 3. IV PERCENTILE (0-2 pts)
  let ivScore = 0;
  let ivStatus = 'neutral';
  let ivMessage = 'IV percentile: Not available';

  if (ivData && ivData.iv_percentile !== null) {
    const ivPct = ivData.iv_percentile;
    
    if (ivPct >= 20 && ivPct <= 50) {
      ivScore = 2;
      ivStatus = 'strong';
      ivMessage = `IV at ${ivPct.toFixed(0)}% (Favorable entry zone)`;
    } else if (ivPct > 80) {
      ivScore = -1;
      ivStatus = 'warning';
      ivMessage = `IV at ${ivPct.toFixed(0)}% (Expensive - avoid)`;
    } else {
      ivMessage = `IV at ${ivPct.toFixed(0)}% (Moderate zone)`;
    }
  }

  score += ivScore;
  signals.push({ type: 'iv', status: ivStatus, message: ivMessage });

  // 4. MAX PAIN DISTANCE (0-1 pt)
  const maxPainDist = Math.abs(chainData.strike - maxPain);
  let maxPainScore = 0;
  let maxPainStatus = 'neutral';
  let maxPainMessage = 'Max pain distance: Unknown';

  if (maxPainDist > 100) {
    maxPainScore = 1;
    maxPainStatus = 'good';
    maxPainMessage = `Max pain: ${maxPainDist.toFixed(0)} pts away (Weak pull)`;
  } else if (maxPainDist > 50) {
    maxPainScore = 0.5;
    maxPainStatus = 'neutral';
    maxPainMessage = `Max pain: ${maxPainDist.toFixed(0)} pts away (Moderate pull)`;
  } else {
    maxPainStatus = 'warning';
    maxPainMessage = `Max pain: ${maxPainDist.toFixed(0)} pts away (Strong pull - caution)`;
  }

  score += maxPainScore;
  signals.push({ type: 'maxpain', status: maxPainStatus, message: maxPainMessage });

  // 5. SMART MONEY FLOW (0-1 pt)
  let smartMoneyScore = 0;
  let smartMoneyStatus = 'neutral';
  let smartMoneyMessage = 'Smart money: Neutral flow';

  if (deltaOi > 0 && oi > 100000) {
    smartMoneyScore = 1;
    smartMoneyStatus = 'strong';
    smartMoneyMessage = `Smart money: Building ${chainData.side} (${(deltaOi/1000).toFixed(0)}k OI added)`;
  } else if (deltaOi < 0) {
    smartMoneyStatus = 'warning';
    smartMoneyMessage = `Smart money: Unwinding ${chainData.side} (${(deltaOi/1000).toFixed(0)}k OI removed)`;
  }

  score += smartMoneyScore;
  signals.push({ type: 'flow', status: smartMoneyStatus, message: smartMoneyMessage });

  // 6. WALL STRENGTH (0-1 pt)
  const oiShare = (oi / totalOi) * 100;
  let wallScore = 0;
  let wallStatus = 'neutral';
  let wallMessage = 'Wall strength: Moderate';

  if (oiShare < 2) {
    wallScore = 1;
    wallStatus = 'good';
    wallMessage = `Wall: ${oiShare.toFixed(1)}% OI (Weak resistance - breakout likely)`;
  } else if (oiShare > 5) {
    wallScore = -0.5;
    wallStatus = 'warning';
    wallMessage = `Wall: ${oiShare.toFixed(1)}% OI (Strong resistance)`;
  } else {
    wallMessage = `Wall: ${oiShare.toFixed(1)}% OI (Moderate resistance)`;
  }

  score += wallScore;
  signals.push({ type: 'wall', status: wallStatus, message: wallMessage });

  // 7. SESSION TIMING (already calculated above, 1-2 pts)
  score += sessionScore.score;
  signals.push({ type: 'timing', status: sessionScore.status, message: sessionScore.message });

  // 8. ATM PROXIMITY (0-1 pt)
  const atmDist = Math.abs(chainData.strike - spot);
  let atmScore = 0;
  let atmStatus = 'neutral';
  let atmMessage = 'ATM proximity: Far from spot';

  if (atmDist < 100) {
    atmScore = 1;
    atmStatus = 'good';
    atmMessage = `Strike ${atmDist.toFixed(0)} pts from spot (Very close)`;
  } else if (atmDist < 200) {
    atmScore = 0.5;
    atmStatus = 'neutral';
    atmMessage = `Strike ${atmDist.toFixed(0)} pts from spot (Close)`;
  } else {
    atmMessage = `Strike ${atmDist.toFixed(0)} pts from spot (Far)`;
  }

  score += atmScore;
  signals.push({ type: 'atm', status: atmStatus, message: atmMessage });

  // 9. DTE PENALTY (FIXED: Missing in original code)
  // Penalize options close to expiry due to high theta risk
  const { minutesToExpiry } = require('../utils/time.js');
  const dteMinutes = minutesToExpiry(chainData.expiry || '');
  let dtePenalty = 0;
  let dteStatus = 'good';
  let dteMessage = 'Time to expiry: Adequate';

  if (Number.isFinite(dteMinutes)) {
    const dteDays = dteMinutes / (60 * 24);
    
    if (dteDays < 1) {
      // Less than 1 day: High theta decay risk
      dtePenalty = -2;
      dteStatus = 'danger';
      dteMessage = `DTE: ${dteDays.toFixed(1)} days (Very high theta risk - AVOID)`;
    } else if (dteDays < 3) {
      // 1-3 days: Moderate theta risk
      dtePenalty = -1;
      dteStatus = 'warning';
      dteMessage = `DTE: ${dteDays.toFixed(1)} days (High theta risk)`;
    } else if (dteDays < 7) {
      // 3-7 days: Acceptable for intraday
      dteStatus = 'neutral';
      dteMessage = `DTE: ${dteDays.toFixed(1)} days (Moderate theta)`;
    } else {
      // 7+ days: Good time value
      dteStatus = 'good';
      dteMessage = `DTE: ${dteDays.toFixed(1)} days (Low theta risk)`;
    }
  }

  score += dtePenalty;
  signals.push({ type: 'dte', status: dteStatus, message: dteMessage });

  // Clamp score to 0-10 range
  const totalScore = Math.max(0, Math.min(10, score));

  // Determine confidence
  let confidence = 'LOW';
  if (totalScore >= 7) {
    confidence = 'HIGH';
  } else if (totalScore >= 5) {
    confidence = 'MODERATE';
  }

  // Calculate entry, target, stop loss
  const entry = chainData.ltp;
  let target = entry >= 50 ? entry + 25 : entry + 20;
  const optionConfig = config.OPTION_BUYER || {};
  const stopLossValue = calculateDynamicStopLoss({
    entry,
    side: chainData.side,
    strike: chainData.strike,
    strikeStep,
    baseStopLossPct: optionConfig.BASE_STOP_LOSS_PCT,
    minStopLossPct: optionConfig.MIN_STOP_LOSS_PCT,
    wallStepTightenPct: optionConfig.WALL_STEP_TIGHTEN_PCT,
    wallDistanceMaxSteps: optionConfig.WALL_DISTANCE_MAX_STEPS,
    supportWalls: wallContext.supportWalls,
    resistanceWalls: wallContext.resistanceWalls
  });
  const stopLoss = Number.isFinite(stopLossValue) ? stopLossValue : entry * 0.65;
  const rrRatio = ((target - entry) / (entry - stopLoss)).toFixed(1);

  // Adjust target if R:R is too low
  if (parseFloat(rrRatio) < 1.5) {
    target = entry + (entry - stopLoss) * 1.8; // Aim for 1.8:1 minimum
  }

  return {
    action: `BUY ${chainData.side} @ ${chainData.strike} STRIKE`,
    strike: chainData.strike,
    side: chainData.side,
    entry: parseFloat(entry.toFixed(2)),
    target: parseFloat(target.toFixed(2)),
    stopLoss: parseFloat(stopLoss.toFixed(2)),
    rrRatio: ((target - entry) / (entry - stopLoss)).toFixed(1),
    confidence,
    score: totalScore.toFixed(1),
    totalScore, // for sorting
    signals,
    oi,
    volume,
    iv: ivData?.iv || chainData.iv || 0,
    triggeredAt: now
  };
}

function calculateSessionTimingScore(hour, minute) {
  // High volatility windows: 9:30-10:30 AM, 2:00-3:30 PM
  const timeValue = hour + minute / 60;
  
  if ((timeValue >= 9.5 && timeValue < 10.5) || (timeValue >= 14 && timeValue < 15.5)) {
    return {
      score: 2,
      status: 'strong',
      message: `Session: ${hour}:${minute.toString().padStart(2, '0')} (High volatility window)`
    };
  }
  
  return {
    score: 1,
    status: 'neutral',
    message: `Session: ${hour}:${minute.toString().padStart(2, '0')} (Normal hours)`
  };
}

export function getOverallConfidence(recommendations) {
  if (!recommendations || recommendations.length === 0) {
    return '0.0';
  }
  
  // Average of top 3 scores
  const avgScore = recommendations.reduce((sum, r) => sum + r.totalScore, 0) / recommendations.length;
  return avgScore.toFixed(1);
}

function buildLatestMap(db, { table, underlying, expiry, minute_ts }) {
  const rows = db.prepare(`
    SELECT t.*
    FROM ${table} t
    JOIN (
      SELECT strike, side, MAX(minute_ts) AS minute_ts
      FROM ${table}
      WHERE underlying = ? AND expiry = ? AND minute_ts <= ?
      GROUP BY strike, side
    ) latest
      ON t.strike = latest.strike
     AND t.side = latest.side
     AND t.minute_ts = latest.minute_ts
    WHERE t.underlying = ? AND t.expiry = ?
  `).all(underlying, expiry, minute_ts, underlying, expiry);

  return new Map(rows.map(row => [`${row.strike}-${row.side}`, row]));
}

function loadWallContext(db, { underlying, expiry, minute_ts }) {
  const latestWallMinute = db.prepare(`
    SELECT MAX(minute_ts) AS minute_ts
    FROM wall_state_min
    WHERE underlying = ? AND expiry = ? AND minute_ts <= ?
  `).get(underlying, expiry, minute_ts);

  if (!latestWallMinute?.minute_ts) {
    return { supportWalls: [], resistanceWalls: [] };
  }

  const wallRows = db.prepare(`
    SELECT strike, side
    FROM wall_state_min
    WHERE underlying = ? AND expiry = ? AND minute_ts = ?
      AND class IN ('STRONG', 'HOLD')
  `).all(underlying, expiry, latestWallMinute.minute_ts);

  const supportWalls = wallRows
    .filter(row => row.side === "PE")
    .map(row => Number(row.strike))
    .filter(Number.isFinite)
    .sort((a, b) => a - b);

  const resistanceWalls = wallRows
    .filter(row => row.side === "CE")
    .map(row => Number(row.strike))
    .filter(Number.isFinite)
    .sort((a, b) => a - b);

  return { supportWalls, resistanceWalls };
}
