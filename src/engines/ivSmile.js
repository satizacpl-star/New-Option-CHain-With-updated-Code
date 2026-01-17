/**
 * IV Smile / Skew Engine
 * Computes IV smile, skew slope, and smirk steepness
 */

import { getDb } from "../db.js";
import { getConfig } from "../config/defaults.js";
import { zScore } from "../utils/math.js";

/**
 * Compute IV from option premium (Black-Scholes approximation)
 * Simplified proxy: IV ≈ premium / (spot * sqrt(T))
 */
function computeIvProxy(premium, spot, strike, daysToExpiry, side) {
  if (!premium || premium <= 0) return null;
  const T = daysToExpiry / 365;
  if (T <= 0) return null;
  if (!side) return null;

  const normSide = String(side).toUpperCase();
  const intrinsic =
    normSide === "CE"
      ? Math.max(0, spot - strike)
      : normSide === "PE"
        ? Math.max(0, strike - spot)
        : null;
  if (intrinsic === null) return null;
  const timeValue = Math.max(0, premium - intrinsic);
  
  // Simplified IV proxy
  const iv = (timeValue / spot) / Math.sqrt(T) * 100;
  return Math.max(0, Math.min(200, iv)); // Cap between 0-200%
}

/**
 * Compute IV smile for current snapshot
 */
async function computeIvSmile({ minuteTs, underlying, expiry, spot, atmStrike, db }) {
  const database = db || getDb();
  const config = getConfig();
  const atmWindow = config.TECHNICAL?.ATM_WINDOW || 20;
  const strikeStep = config.TECHNICAL?.STRIKE_STEP || 50;

  try {
    // Calculate days to expiry
    const expiryDate = new Date(expiry);
    const currentDate = new Date(minuteTs);
    const daysToExpiry = Math.max(1, (expiryDate - currentDate) / (1000 * 60 * 60 * 24));

    // Get chain data with bid/ask for IV calculation
    const minStrike = atmStrike - atmWindow * strikeStep;
    const maxStrike = atmStrike + atmWindow * strikeStep;

    const chainData = database
      .prepare(
        `
      SELECT cr.strike, cr.side, cr.bid, cr.ask, cm.oi, cm.volume
      FROM chain_raw cr
      JOIN chain_min cm ON cr.minute_ts = cm.minute_ts 
        AND cr.underlying = cm.underlying 
        AND cr.expiry = cm.expiry
        AND cr.strike = cm.strike 
        AND cr.side = cm.side
      WHERE cr.minute_ts = ? AND cr.underlying = ? AND cr.expiry = ?
        AND cr.strike BETWEEN ? AND ?
      ORDER BY cr.strike, cr.side
    `
      )
      .all(minuteTs, underlying, expiry, minStrike, maxStrike);

    if (chainData.length === 0) {
      console.log(`[IV] No chain data found for ${underlying} ${expiry} at ${new Date(minuteTs).toISOString()}`);
      return { smile: [], skewMetrics: null };
    }

    // Compute IV for each strike/side
    const ivData = [];
    for (const row of chainData) {
      const midPrice = row.bid && row.ask ? (row.bid + row.ask) / 2 : null;
      if (!midPrice || midPrice <= 0) continue;

      const iv = computeIvProxy(midPrice, spot, row.strike, daysToExpiry, row.side);
      if (iv === null) continue;

      ivData.push({
        strike: row.strike,
        side: row.side,
        iv,
        midPrice,
        oi: row.oi,
        volume: row.volume
      });
    }

    if (ivData.length === 0) {
      console.log(`[IV] No valid IV data computed for ${underlying} ${expiry}`);
      return { smile: [], skewMetrics: null };
    }

    // Group by strike
    const strikeMap = new Map();
    for (const row of ivData) {
      if (!strikeMap.has(row.strike)) {
        strikeMap.set(row.strike, { strike: row.strike, CE: null, PE: null });
      }
      strikeMap.get(row.strike)[row.side] = row;
    }

    // Compute skew slope around ATM
    const atmData = strikeMap.get(atmStrike);
    let skewSlope = null;
    if (atmData && atmData.CE && atmData.PE) {
      skewSlope = atmData.PE.iv - atmData.CE.iv;
    }

    // Get historical IV data for z-score calculation
    const historicalIv = database
      .prepare(
        `
      SELECT skew_slope FROM iv_smile
      WHERE underlying = ? AND expiry = ? AND strike = ?
        AND minute_ts >= ? AND minute_ts < ?
      ORDER BY minute_ts DESC
      LIMIT 60
    `
      )
      .all(underlying, expiry, atmStrike, minuteTs - 60 * 60 * 1000, minuteTs);

    const skewValues = historicalIv.map(h => h.skew_slope).filter(v => v !== null);
    const smirkZscore = skewValues.length > 10 && skewSlope !== null
      ? zScore(skewSlope, skewValues)
      : null;

    // Store in database
    const insertStmt = database.prepare(`
      INSERT OR REPLACE INTO iv_smile
      (minute_ts, underlying, expiry, strike, side, iv, skew_slope, smirk_steepness, smirk_zscore)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const insertMany = database.transaction(() => {
      for (const row of ivData) {
        const isAtm = row.strike === atmStrike;
        insertStmt.run(
          minuteTs,
          underlying,
          expiry,
          row.strike,
          row.side,
          row.iv,
          isAtm ? skewSlope : null,
          isAtm ? Math.abs(skewSlope || 0) : null,
          isAtm ? smirkZscore : null
        );
      }
    });

    insertMany();

    console.log(`[IV] ✓ Computed smile for ${underlying} ${expiry}: ${ivData.length} data points, skew slope: ${skewSlope?.toFixed(2) || 'N/A'}`);

    // Prepare output
    const ceSmile = ivData.filter(d => d.side === "CE").sort((a, b) => a.strike - b.strike);
    const peSmile = ivData.filter(d => d.side === "PE").sort((a, b) => a.strike - b.strike);

    return {
      smile: {
        CE: ceSmile.map(d => ({ strike: d.strike, iv: d.iv })),
        PE: peSmile.map(d => ({ strike: d.strike, iv: d.iv }))
      },
      skewMetrics: {
        skewSlope,
        smirkSteepness: skewSlope ? Math.abs(skewSlope) : null,
        smirkZscore,
        signal: smirkZscore && Math.abs(smirkZscore) > 1.5
          ? "Skew steepening - reversal fuel"
          : null
      },
      updatedTs: minuteTs
    };
  } catch (err) {
    console.error(`[IV] Error computing smile:`, err);
    throw err;
  }
}

/**
 * Get latest IV smile
 */
function getLatestIvSmile(underlying, expiry) {
  const db = getDb();
  const data = db
    .prepare(
      `
    SELECT * FROM iv_smile
    WHERE underlying = ? AND expiry = ?
    ORDER BY minute_ts DESC, strike, side
    LIMIT 100
  `
    )
    .all(underlying, expiry);

  if (data.length === 0) return null;

  const latest = data[0];
  const ceData = data.filter(d => d.side === "CE" && d.minute_ts === latest.minute_ts);
  const peData = data.filter(d => d.side === "PE" && d.minute_ts === latest.minute_ts);

  const atmData = data.find(d => d.skew_slope !== null);

  return {
    smile: {
      CE: ceData.map(d => ({ strike: d.strike, iv: d.iv })),
      PE: peData.map(d => ({ strike: d.strike, iv: d.iv }))
    },
    skewMetrics: atmData
      ? {
          skewSlope: atmData.skew_slope,
          smirkSteepness: atmData.smirk_steepness,
          smirkZscore: atmData.smirk_zscore
        }
      : null,
    updatedTs: latest.minute_ts
  };
}

export {
  computeIvSmile,
  getLatestIvSmile
};
