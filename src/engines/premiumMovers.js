/**
 * Premium Movers Engine
 * Tracks top gainers/losers by premium % change with liquidity gates
 */

import { getDb } from "../db.js";
import { getConfig } from "../config/defaults.js";

/**
 * Compute premium movers (top gainers/losers)
 */
async function computePremiumMovers({ minuteTs, underlying, expiry, atmStrike, db }) {
  const database = db || getDb();
  const config = getConfig();
  const atmWindow = config.ATM_WINDOW || 10;

  // Get current chain data with LTP
  const minStrike = atmStrike - atmWindow * config.STRIKE_STEP;
  const maxStrike = atmStrike + atmWindow * config.STRIKE_STEP;

  const currentData = database
    .prepare(
      `
    SELECT cr.strike, cr.side, cr.bid, cr.ask, 
           cm.volume, cm.delta_oi, cm.spread_pct
    FROM chain_raw cr
    JOIN chain_min cm ON cr.minute_ts = cm.minute_ts 
      AND cr.underlying = cm.underlying 
      AND cr.expiry = cm.expiry
      AND cr.strike = cm.strike 
      AND cr.side = cm.side
    WHERE cr.minute_ts = ? AND cr.underlying = ? AND cr.expiry = ?
      AND cr.strike BETWEEN ? AND ?
  `
    )
    .all(minuteTs, underlying, expiry, minStrike, maxStrike);

  if (currentData.length === 0) {
    console.log(`[PremiumMovers] No current data found for ${underlying} ${expiry}`);
    return { movers: [] };
  }

  // Get 1-min and 5-min historical data
  const ts1m = minuteTs - 1 * 60 * 1000;
  const ts5m = minuteTs - 5 * 60 * 1000;

  const hist1m = database
    .prepare(
      `
    SELECT strike, side, bid, ask
    FROM chain_raw
    WHERE underlying = ? AND expiry = ?
      AND minute_ts >= ? AND minute_ts < ?
      AND strike BETWEEN ? AND ?
    ORDER BY minute_ts DESC
  `
    )
    .all(underlying, expiry, ts1m, minuteTs, minStrike, maxStrike);

  const hist5m = database
    .prepare(
      `
    SELECT strike, side, bid, ask
    FROM chain_raw
    WHERE underlying = ? AND expiry = ?
      AND minute_ts >= ? AND minute_ts < ?
      AND strike BETWEEN ? AND ?
    ORDER BY minute_ts DESC
  `
    )
    .all(underlying, expiry, ts5m, minuteTs, minStrike, maxStrike);

  // Build maps for historical data
  const hist1mMap = new Map();
  const hist5mMap = new Map();

  for (const row of hist1m) {
    const key = `${row.strike}_${row.side}`;
    if (!hist1mMap.has(key)) {
      hist1mMap.set(key, row);
    }
  }

  for (const row of hist5m) {
    const key = `${row.strike}_${row.side}`;
    if (!hist5mMap.has(key)) {
      hist5mMap.set(key, row);
    }
  }

  // Get IV data if available
  const ivData = database
    .prepare(
      `
    SELECT strike, side, iv
    FROM iv_smile
    WHERE underlying = ? AND expiry = ? AND minute_ts = ?
      AND strike BETWEEN ? AND ?
  `
    )
    .all(underlying, expiry, minuteTs, minStrike, maxStrike);

  const ivMap = new Map();
  for (const row of ivData) {
    const key = `${row.strike}_${row.side}`;
    ivMap.set(key, row.iv);
  }

  // Liquidity gates
  const maxSpreadPct = config.MAX_SPREAD_PCT || 2.0;
  const minVolume = config.MIN_VOLUME || 10;

  const movers = [];
  const insertStmt = database.prepare(`
    INSERT OR REPLACE INTO premium_movers
    (minute_ts, underlying, expiry, strike, side, ltp, pct_chg_1m, pct_chg_5m, volume, delta_oi, spread_pct, iv, passes_liquidity_gate)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const insertMany = database.transaction(() => {
    for (const row of currentData) {
      const ltp = row.bid && row.ask ? (row.bid + row.ask) / 2 : null;
      if (!ltp) continue;

      const key = `${row.strike}_${row.side}`;
      const hist1 = hist1mMap.get(key);
      const hist5 = hist5mMap.get(key);

      // Calculate % changes
      let pctChg1m = null;
      if (hist1 && hist1.bid && hist1.ask) {
        const ltp1m = (hist1.bid + hist1.ask) / 2;
        if (ltp1m > 0) {
          pctChg1m = ((ltp - ltp1m) / ltp1m) * 100;
        }
      }

      let pctChg5m = null;
      if (hist5 && hist5.bid && hist5.ask) {
        const ltp5m = (hist5.bid + hist5.ask) / 2;
        if (ltp5m > 0) {
          pctChg5m = ((ltp - ltp5m) / ltp5m) * 100;
        }
      }

      const iv = ivMap.get(key) || null;
      const spreadPct = row.spread_pct || 0;

      // Liquidity gate check
      const passesGate =
        spreadPct <= maxSpreadPct &&
        row.volume >= minVolume;

      movers.push({
        strike: row.strike,
        side: row.side,
        ltp,
        pctChg1m,
        pctChg5m,
        volume: row.volume,
        deltaOi: row.delta_oi,
        spreadPct,
        iv,
        passesGate
      });

      insertStmt.run(
        minuteTs,
        underlying,
        expiry,
        row.strike,
        row.side,
        ltp,
        pctChg1m,
        pctChg5m,
        row.volume,
        row.delta_oi,
        spreadPct,
        iv,
        passesGate ? 1 : 0
      );
    }
  });

  insertMany();

  // Sort by 5m % change
  movers.sort((a, b) => Math.abs(b.pctChg5m || 0) - Math.abs(a.pctChg5m || 0));

  const validMovers = movers.filter(m => m.passesGate);
  const topGainers = movers.filter(m => m.passesGate && (m.pctChg5m || 0) > 0).slice(0, 10);
  const topLosers = movers.filter(m => m.passesGate && (m.pctChg5m || 0) < 0).slice(0, 10);

  console.log(`[PremiumMovers] ✓ Computed: ${validMovers.length} valid movers, ${topGainers.length} gainers, ${topLosers.length} losers`);

  return {
    movers: validMovers,
    topGainers,
    topLosers,
    updatedTs: minuteTs
  };
}

/**
 * Get latest premium movers
 */
function getLatestPremiumMovers(underlying, expiry) {
  const db = getDb();
  const data = db
    .prepare(
      `
    SELECT * FROM premium_movers
    WHERE underlying = ? AND expiry = ?
    ORDER BY minute_ts DESC, ABS(pct_chg_5m) DESC
    LIMIT 50
  `
    )
    .all(underlying, expiry);

  if (data.length === 0) return null;

  const latest = data[0].minute_ts;
  const latestData = data.filter(d => d.minute_ts === latest && d.passes_liquidity_gate === 1);

  return {
    topGainers: latestData
      .filter(d => (d.pct_chg_5m || 0) > 0)
      .sort((a, b) => b.pct_chg_5m - a.pct_chg_5m)
      .slice(0, 10),
    topLosers: latestData
      .filter(d => (d.pct_chg_5m || 0) < 0)
      .sort((a, b) => a.pct_chg_5m - b.pct_chg_5m)
      .slice(0, 10),
    updatedTs: latest
  };
}

export {
  computePremiumMovers,
  getLatestPremiumMovers
};
