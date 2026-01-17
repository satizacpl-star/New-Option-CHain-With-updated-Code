/**
 * Liquidity Vacuum Engine
 * Detects wide spreads and depth imbalances that signal poor liquidity
 */

import { getDb } from "../db.js";
import { getConfig } from "../config/defaults.js";

function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[mid - 1] + sorted[mid]) / 2
    : sorted[mid];
}

/**
 * Compute liquidity spread metrics
 */
async function computeLiquidityVacuum({ minuteTs, underlying, expiry, atmStrike, db }) {
  const database = db || getDb();
  const config = getConfig();

  try {
    // Get ATM data with bid/ask
    const atmData = database
      .prepare(
        `
      SELECT cr.strike, cr.side, cr.bid, cr.ask, cm.volume, cm.oi
      FROM chain_raw cr
      JOIN chain_min cm ON cr.minute_ts = cm.minute_ts
        AND cr.underlying = cm.underlying
        AND cr.expiry = cm.expiry
        AND cr.strike = cm.strike
        AND cr.side = cm.side
      WHERE cr.minute_ts = ? AND cr.underlying = ? AND cr.expiry = ?
        AND cr.strike = ?
      ORDER BY cr.side
    `
      )
      .all(minuteTs, underlying, expiry, atmStrike);

    if (atmData.length === 0) {
      console.log(`[Liquidity] No ATM data found for ${underlying} ${expiry} strike ${atmStrike}`);
      return { vacuums: [], blockNewEntries: false };
    }

    const baselineWindowMinutes = config.LIQUIDITY_BASELINE_WINDOW_MINUTES || 15;
    const spreadThresholdPct = config.LIQUIDITY_SPREAD_MAX_PCT || 5;
    const spreadExpansionPct = config.LIQUIDITY_SPREAD_EXPANSION_PCT || 0.5;
    const baselineStartTs = minuteTs - baselineWindowMinutes * 60 * 1000;

    const vacuums = [];
    const depthSnapshot = getDepthSnapshot(database, { underlying, minuteTs, config });
    const bidDepth = depthSnapshot?.bid_depth ?? null;
    const askDepth = depthSnapshot?.ask_depth ?? null;
    const depthImbalanceValue = depthSnapshot?.depth_imbalance ?? 0;
    const insertStmt = database.prepare(`
      INSERT OR REPLACE INTO liquidity_spread
      (minute_ts, underlying, expiry, strike, side, bid, ask, spread_pct, bid_depth, ask_depth, depth_imbalance, is_vacuum, vacuum_reason)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const insertMany = database.transaction(() => {
      for (const row of atmData) {
        const { bid, ask, side, strike } = row;
        if (!bid || !ask || bid <= 0 || ask <= 0) continue;

        const mid = (bid + ask) / 2;
        const spreadPct = ((ask - bid) / mid) * 100;

        const recent = database.prepare(`
          SELECT spread_pct, minute_ts
          FROM liquidity_spread
          WHERE underlying = ? AND expiry = ? AND strike = ? AND side = ?
            AND minute_ts >= ? AND minute_ts < ?
          ORDER BY minute_ts DESC
        `).all(underlying, expiry, strike, side, baselineStartTs, minuteTs);

        const baselineValues = recent.map(r => r.spread_pct).filter(v => Number.isFinite(v));
        const baseline = median(baselineValues);
        const prev1 = recent[0]?.spread_pct ?? null;
        const prev2 = recent[1]?.spread_pct ?? null;
        const rising = Number.isFinite(prev1) && Number.isFinite(prev2)
          ? prev1 > prev2 && spreadPct > prev1
          : false;

        const spreadExpanded = baseline !== null && baseline > 0
          ? spreadPct >= baseline * (1 + spreadExpansionPct)
          : false;

        // Vacuum detection
        const isVacuum = spreadPct >= spreadThresholdPct && spreadExpanded && rising;
        const vacuumReason = isVacuum ? "Wide spread detected" : null;

        if (isVacuum) {
          vacuums.push({
            strike,
            side,
            spreadPct,
            reason: vacuumReason
          });
        }

        insertStmt.run(
          minuteTs,
          underlying,
          expiry,
          strike,
          side,
          bid,
          ask,
          spreadPct,
          bidDepth,
          askDepth,
          depthImbalanceValue,
          isVacuum ? 1 : 0,
          vacuumReason
        );
      }
    });

    insertMany();

    const blockNewEntries = vacuums.length > 0;
    console.log(`[Liquidity] Computed for ${underlying} ${expiry} ATM ${atmStrike}: ${vacuums.length} vacuums detected`);

    return {
      vacuums,
      blockNewEntries,
      currentVacuum: vacuums.length > 0 ? vacuums[0] : null,
      updatedTs: minuteTs
    };
  } catch (err) {
    console.error(`[Liquidity] Error computing vacuum:`, err);
    throw err;
  }
}

/**
 * Get liquidity vacuum history
 */
function getLiquidityVacuum(underlying, expiry, atmStrike, windowMinutes = 60) {
  const db = getDb();
  const latestRow = db.prepare(`
    SELECT minute_ts FROM liquidity_spread
    WHERE underlying = ? AND expiry = ? AND strike = ?
    ORDER BY minute_ts DESC
    LIMIT 1
  `).get(underlying, expiry, atmStrike);
  const anchorTs = latestRow?.minute_ts ?? Date.now();
  const startTs = anchorTs - windowMinutes * 60 * 1000;

  const data = db
    .prepare(
      `
    SELECT * FROM liquidity_spread
    WHERE underlying = ? AND expiry = ? AND strike = ?
      AND minute_ts >= ?
    ORDER BY minute_ts ASC
  `
    )
    .all(underlying, expiry, atmStrike, startTs);

  const ceData = data.filter(d => d.side === "CE");
  const peData = data.filter(d => d.side === "PE");
  const vacuums = data.filter(d => d.is_vacuum === 1);

  return {
    history: {
      CE: ceData.map(d => ({
        ts: d.minute_ts,
        spreadPct: d.spread_pct,
        depthImbalance: d.depth_imbalance
      })),
      PE: peData.map(d => ({
        ts: d.minute_ts,
        spreadPct: d.spread_pct,
        depthImbalance: d.depth_imbalance
      }))
    },
    vacuums: vacuums.map(v => ({
      ts: v.minute_ts,
      strike: v.strike,
      side: v.side,
      spreadPct: v.spread_pct,
      reason: v.vacuum_reason
    })),
    currentVacuum: vacuums.length > 0 ? vacuums[vacuums.length - 1] : null,
    blockNewEntries: vacuums.length > 0,
    updatedTs: data.length > 0 ? data[data.length - 1].minute_ts : null
  };
}

export {
  computeLiquidityVacuum,
  getLiquidityVacuum
};

function getDepthSnapshot(database, { underlying, minuteTs, config }) {
  const maxAge = Number(config.DEPTH?.SNAPSHOT_MAX_AGE_MS ?? 60000);
  try {
    const row = database.prepare(`
      SELECT ts, bid_depth, ask_depth, depth_imbalance
      FROM market_depth_snapshot
      WHERE underlying = ? AND ts <= ?
      ORDER BY ts DESC
      LIMIT 1
    `).get(underlying, minuteTs);
    if (!row) return null;
    if (Number.isFinite(maxAge) && row.ts < minuteTs - maxAge) return null;
    return row;
  } catch {
    return null;
  }
}
