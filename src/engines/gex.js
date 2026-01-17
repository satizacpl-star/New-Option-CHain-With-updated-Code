/**
 * GEX / Gamma Profile Engine
 * Computes net GEX, gamma walls, and gamma flip level
 */

import { getDb } from "../db.js";
import { getConfig } from "../config/defaults.js";
import { parseExpiryToMs } from "../utils/time.js";
import { normalizeIv } from "../utils/common.js";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { computeGamma } = require("../core/pricing.js");
const MS_IN_YEAR = 365 * 24 * 60 * 60 * 1000;

/**
 * Compute GEX profile for current snapshot
 */
async function computeGexProfile({ minuteTs, underlying, expiry, spot, atmStrike, db }) {
  const database = db || getDb();
  const config = getConfig();
  const atmWindow = config.TECHNICAL?.ATM_WINDOW || 20;
  const strikeStep = config.TECHNICAL?.STRIKE_STEP || 50;

  try {
    const expiryMs = parseExpiryToMs(expiry);
    const timeToExpiryMs = Number.isFinite(expiryMs) ? expiryMs - minuteTs : null;
    const T = Number.isFinite(timeToExpiryMs) && timeToExpiryMs > 0 ? timeToExpiryMs / MS_IN_YEAR : 0;
    if (!Number.isFinite(T) || T <= 0) {
      return { profile: [], flipLevel: null };
    }
    const pricingConfig = config.PRICING || {};
    const r = Number(pricingConfig.RISK_FREE_RATE ?? 0);
    const q = Number(pricingConfig.DIVIDEND_YIELD ?? 0);
    const ivThreshold = Number(pricingConfig.IV_PERCENT_THRESHOLD ?? 1.5);

    // Get chain data
    const minStrike = atmStrike - atmWindow * strikeStep;
    const maxStrike = atmStrike + atmWindow * strikeStep;

    const chainData = database
      .prepare(
        `
      SELECT cm.strike, cm.side, cm.oi
      FROM chain_min cm
      WHERE cm.minute_ts = ? AND cm.underlying = ? AND cm.expiry = ?
        AND cm.strike BETWEEN ? AND ?
      ORDER BY cm.strike
    `
      )
      .all(minuteTs, underlying, expiry, minStrike, maxStrike);

    if (chainData.length === 0) {
      console.log(`[GEX] No chain data found for ${underlying} ${expiry}`);
      return { profile: [], flipLevel: null };
    }

    const ivRows = database.prepare(
      `
        SELECT t.strike, t.side, t.iv
        FROM iv_track t
        JOIN (
          SELECT strike, side, MAX(minute_ts) AS minute_ts
          FROM iv_track
          WHERE underlying = ? AND expiry = ? AND minute_ts <= ?
          GROUP BY strike, side
        ) latest
          ON t.strike = latest.strike
         AND t.side = latest.side
         AND t.minute_ts = latest.minute_ts
        WHERE t.underlying = ? AND t.expiry = ?
      `
    ).all(underlying, expiry, minuteTs, underlying, expiry);

    const ivMap = new Map(ivRows.map(row => [`${row.strike}-${row.side}`, row.iv]));

    // Group by strike
    const strikeMap = new Map();
    for (const row of chainData) {
      if (!strikeMap.has(row.strike)) {
        strikeMap.set(row.strike, { strike: row.strike, ceOi: 0, peOi: 0, ceIv: null, peIv: null });
      }
      if (row.side === "CE") strikeMap.get(row.strike).ceOi = row.oi;
      if (row.side === "PE") strikeMap.get(row.strike).peOi = row.oi;
    }

    // Compute gamma for each strike
    const gexProfile = [];
    for (const [strike, data] of strikeMap.entries()) {
      const ceIv = normalizeIv(ivMap.get(`${strike}-CE`));
      const peIv = normalizeIv(ivMap.get(`${strike}-PE`));
      const ceGamma = Number.isFinite(ceIv) ? computeGamma(spot, strike, r, q, ceIv, T) * data.ceOi : 0;
      const peGamma = Number.isFinite(peIv) ? computeGamma(spot, strike, r, q, peIv, T) * data.peOi : 0;
      
      // Net GEX: Dealer positioning (dealers are short options)
      // Dealers hedge by buying/selling underlying based on gamma exposure
      // Positive GEX = dealers buy on dips, sell on rallies (stabilizing)
      // Negative GEX = dealers sell on dips, buy on rallies (destabilizing)
      // Formula: For each strike, if spot moves up:
      //   - CE gamma is negative for dealers (they're short calls)
      //   - PE gamma is positive for dealers (they're short puts)
      // Net dealer GEX = -(ceGamma - peGamma) = peGamma - ceGamma
      const netGex = peGamma - ceGamma;

      gexProfile.push({
        strike,
        ceGamma,
        peGamma,
        netGex
      });
    }

    // Find gamma flip level (where net GEX crosses zero)
    gexProfile.sort((a, b) => a.strike - b.strike);
    let flipLevel = null;
    for (let i = 0; i < gexProfile.length - 1; i++) {
      if (gexProfile[i].netGex * gexProfile[i + 1].netGex < 0) {
        // Linear interpolation
        const x0 = gexProfile[i].strike;
        const x1 = gexProfile[i + 1].strike;
        const y0 = gexProfile[i].netGex;
        const y1 = gexProfile[i + 1].netGex;
        flipLevel = x0 - y0 * (x1 - x0) / (y1 - y0);
        break;
      }
    }

    // Identify gamma walls (local maxima in |GEX|)
    const threshold = Math.max(...gexProfile.map(p => Math.abs(p.netGex))) * 0.5;
    for (const p of gexProfile) {
      p.isGammaWall = Math.abs(p.netGex) > threshold;
      p.wallType = p.isGammaWall ? (p.strike > spot ? "RESISTANCE" : "SUPPORT") : null;
    }

    // Store in database
    const insertStmt = database.prepare(`
      INSERT OR REPLACE INTO gex_profile
      (minute_ts, underlying, expiry, strike, net_gex, ce_gamma, pe_gamma, is_gamma_wall, wall_type, gamma_flip_level)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const insertMany = database.transaction(() => {
      for (const p of gexProfile) {
        insertStmt.run(
          minuteTs,
          underlying,
          expiry,
          p.strike,
          p.netGex,
          p.ceGamma,
          p.peGamma,
          p.isGammaWall ? 1 : 0,
          p.wallType,
          flipLevel
        );
      }
    });

    insertMany();

    const walls = gexProfile.filter(p => p.isGammaWall);
    console.log(`[GEX] ✓ Computed profile: ${gexProfile.length} strikes, ${walls.length} walls, flip level: ${flipLevel?.toFixed(0) || 'N/A'}`);

    return {
      profile: gexProfile,
      flipLevel,
      walls,
      updatedTs: minuteTs
    };
  } catch (err) {
    console.error(`[GEX] Error computing profile:`, err);
    throw err;
  }
}

/**
 * Get latest GEX profile
 */
function getLatestGexProfile(underlying, expiry) {
  const db = getDb();
  const data = db
    .prepare(
      `
    SELECT * FROM gex_profile
    WHERE underlying = ? AND expiry = ?
    ORDER BY minute_ts DESC, strike
    LIMIT 100
  `
    )
    .all(underlying, expiry);

  if (data.length === 0) return null;

  const latest = data[0].minute_ts;
  const latestData = data.filter(d => d.minute_ts === latest);
  const walls = latestData.filter(d => d.is_gamma_wall === 1);

  return {
    profile: latestData.map(d => ({
      strike: d.strike,
      netGex: d.net_gex,
      ceGamma: d.ce_gamma,
      peGamma: d.pe_gamma,
      isWall: d.is_gamma_wall === 1,
      wallType: d.wall_type
    })),
    walls,
    flipLevel: latestData[0].gamma_flip_level,
    updatedTs: latest
  };
}

export {
  computeGexProfile,
  getLatestGexProfile
};
