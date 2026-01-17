/**
 * Execution Gates Engine
 * Validates trade signals against multiple criteria
 */

import { getDb } from "../db.js";
import { getConfig } from "../config/defaults.js";

/**
 * Compute execution gates for all contracts
 */
async function computeExecutionGates({ minuteTs, underlying, expiry, atmStrike }) {
  const db = getDb();
  const config = getConfig();
  const atmWindow = config.ATM_WINDOW || 10;

  const minStrike = atmStrike - atmWindow * config.STRIKE_STEP;
  const maxStrike = atmStrike + atmWindow * config.STRIKE_STEP;

  // Get chain data
  const chainData = db
    .prepare(
      `
    SELECT cr.strike, cr.side, cm.volume, cm.spread_pct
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

  if (chainData.length === 0) {
    return { gates: [] };
  }

  // Get regime data
  const regime = db
    .prepare(
      `
    SELECT regime FROM gamma_regime
    WHERE underlying = ? AND expiry = ? AND minute_ts = ?
  `
    )
    .get(underlying, expiry, minuteTs);

  const currentRegime = regime?.regime || "UNKNOWN";

  // Get decay alerts
  const decayAlerts = db
    .prepare(
      `
    SELECT strike, side FROM premium_decay
    WHERE underlying = ? AND expiry = ? AND minute_ts = ?
      AND is_decay_trap = 1
  `
    )
    .all(underlying, expiry, minuteTs);

  const decayMap = new Map();
  for (const alert of decayAlerts) {
    const key = `${alert.strike}_${alert.side}`;
    decayMap.set(key, true);
  }

  // Thresholds
  const maxSpreadPct = config.MAX_SPREAD_PCT || 2.0;
  const minVolume = config.MIN_VOLUME || 10;
  const ltpStaleThresholdMs = config.LTP_STALE_MS || 60000; // 1 minute

  const gates = [];
  const insertStmt = db.prepare(`
    INSERT OR REPLACE INTO execution_gates
    (minute_ts, underlying, expiry, strike, side, spread_check, volume_check, ltp_stale_check, regime_check, decay_check, overall_valid, reason)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const insertMany = db.transaction(() => {
    for (const row of chainData) {
      const key = `${row.strike}_${row.side}`;

      // Gate 1: Spread check
      const spreadCheck = row.spread_pct <= maxSpreadPct;

      // Gate 2: Volume check
      const volumeCheck = row.volume >= minVolume;

      // Gate 3: LTP stale check (assume not stale if data is current)
      const ltpStaleCheck = true; // Would need last update timestamp

      // Gate 4: Regime check (not CHOP unless scalp mode)
      const regimeCheck = currentRegime !== "CHOP";

      // Gate 5: Decay check
      const decayCheck = !decayMap.has(key);

      // Overall validity
      const overallValid =
        spreadCheck &&
        volumeCheck &&
        ltpStaleCheck &&
        regimeCheck &&
        decayCheck;

      // Reason for invalidity
      const reasons = [];
      if (!spreadCheck) reasons.push("spread too wide");
      if (!volumeCheck) reasons.push("low volume");
      if (!ltpStaleCheck) reasons.push("stale LTP");
      if (!regimeCheck) reasons.push("CHOP regime");
      if (!decayCheck) reasons.push("decay trap");

      const reason = reasons.length > 0 ? reasons.join(", ") : "valid";

      gates.push({
        strike: row.strike,
        side: row.side,
        spreadCheck,
        volumeCheck,
        ltpStaleCheck,
        regimeCheck,
        decayCheck,
        overallValid,
        reason
      });

      insertStmt.run(
        minuteTs,
        underlying,
        expiry,
        row.strike,
        row.side,
        spreadCheck ? 1 : 0,
        volumeCheck ? 1 : 0,
        ltpStaleCheck ? 1 : 0,
        regimeCheck ? 1 : 0,
        decayCheck ? 1 : 0,
        overallValid ? 1 : 0,
        reason
      );
    }
  });

  insertMany();

  return {
    gates,
    validContracts: gates.filter(g => g.overallValid),
    invalidContracts: gates.filter(g => !g.overallValid),
    updatedTs: minuteTs
  };
}

/**
 * Get latest execution gates
 */
function getLatestExecutionGates(underlying, expiry) {
  const db = getDb();
  const data = db
    .prepare(
      `
    SELECT * FROM execution_gates
    WHERE underlying = ? AND expiry = ?
    ORDER BY minute_ts DESC, strike, side
    LIMIT 100
  `
    )
    .all(underlying, expiry);

  if (data.length === 0) return null;

  const latest = data[0].minute_ts;
  const latestData = data.filter(d => d.minute_ts === latest);

  return {
    gates: latestData,
    validContracts: latestData.filter(d => d.overall_valid === 1),
    invalidContracts: latestData.filter(d => d.overall_valid === 0),
    updatedTs: latest
  };
}

export {
  computeExecutionGates,
  getLatestExecutionGates
};
