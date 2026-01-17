/**
 * Option Buyer Survival Modules
 * 1. Momentum Velocity Score (Premium speedometer)
 * 2. Delta-Neutral / Negative Gamma Zones (Regime Map)
 * 3. Premium Decay Alert (Theta/IV crush detector)
 */

import { getDb } from "../db.js";
import { getConfig } from "../config/defaults.js";

/**
 * 1. Compute Momentum Velocity Score for selected contracts
 */
async function computeMomentumVelocity({ minuteTs, underlying, expiry, atmStrike }) {
  const db = getDb();
  const config = getConfig();

  // Get ATM CE and PE current data
  const currentData = db
    .prepare(
      `
    SELECT cr.strike, cr.side, cr.bid, cr.ask, cm.spread_pct
    FROM chain_raw cr
    JOIN chain_min cm ON cr.minute_ts = cm.minute_ts 
      AND cr.underlying = cm.underlying 
      AND cr.expiry = cm.expiry
      AND cr.strike = cm.strike 
      AND cr.side = cm.side
    WHERE cr.minute_ts = ? AND cr.underlying = ? AND cr.expiry = ?
      AND cr.strike = ?
  `
    )
    .all(minuteTs, underlying, expiry, atmStrike);

  if (currentData.length === 0) {
    return { momentum: [] };
  }

  // Get 60s and 120s historical data for velocity and acceleration
  const ts60s = minuteTs - 60 * 1000;
  const ts120s = minuteTs - 120 * 1000;

  const hist60s = db
    .prepare(
      `
    SELECT strike, side, bid, ask, minute_ts
    FROM chain_raw
    WHERE underlying = ? AND expiry = ? AND strike = ?
      AND minute_ts >= ? AND minute_ts < ?
    ORDER BY minute_ts DESC
  `
    )
    .all(underlying, expiry, atmStrike, ts60s, minuteTs);

  const hist120s = db
    .prepare(
      `
    SELECT strike, side, bid, ask, minute_ts
    FROM chain_raw
    WHERE underlying = ? AND expiry = ? AND strike = ?
      AND minute_ts >= ? AND minute_ts < ?
    ORDER BY minute_ts DESC
  `
    )
    .all(underlying, expiry, atmStrike, ts120s, ts60s);

  // Build maps
  const hist60sMap = new Map();
  const hist120sMap = new Map();

  for (const row of hist60s) {
    const key = row.side;
    if (!hist60sMap.has(key)) {
      hist60sMap.set(key, row);
    }
  }

  for (const row of hist120s) {
    const key = row.side;
    if (!hist120sMap.has(key)) {
      hist120sMap.set(key, row);
    }
  }

  // Check decay trap status
  const decayData = db
    .prepare(
      `
    SELECT strike, side, is_decay_trap
    FROM premium_decay
    WHERE underlying = ? AND expiry = ? AND strike = ?
      AND minute_ts = ?
  `
    )
    .all(underlying, expiry, atmStrike, minuteTs);

  const decayMap = new Map();
  for (const row of decayData) {
    decayMap.set(row.side, row.is_decay_trap === 1);
  }

  const maxSpreadPct = config.MAX_SPREAD_PCT || 2.0;
  const momentum = [];

  const insertStmt = db.prepare(`
    INSERT OR REPLACE INTO momentum_velocity
    (minute_ts, underlying, expiry, strike, side, premium, velocity_60s, acceleration, spread_stable, not_in_decay_trap, entry_allowed)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const insertMany = db.transaction(() => {
    for (const row of currentData) {
      const premium = row.bid && row.ask ? (row.bid + row.ask) / 2 : null;
      if (!premium) continue;

      const hist60 = hist60sMap.get(row.side);
      const hist120 = hist120sMap.get(row.side);

      // Calculate velocity (Δpremium / 60s)
      let velocity = null;
      if (hist60 && hist60.bid && hist60.ask) {
        const premium60 = (hist60.bid + hist60.ask) / 2;
        velocity = premium - premium60;
      }

      // Calculate acceleration (change in velocity)
      let acceleration = null;
      if (hist120 && hist120.bid && hist120.ask && hist60 && hist60.bid && hist60.ask) {
        const premium60 = (hist60.bid + hist60.ask) / 2;
        const premium120 = (hist120.bid + hist120.ask) / 2;
        const prevVelocity = premium60 - premium120;
        if (velocity !== null) {
          acceleration = velocity - prevVelocity;
        }
      }

      const spreadPct = row.spread_pct || 0;
      const spreadStable = spreadPct <= maxSpreadPct;
      const notInDecayTrap = !decayMap.get(row.side);

      // Entry rule: velocity increasing AND spread stable AND not in decay trap
      const entryAllowed =
        velocity !== null &&
        velocity > 0 &&
        acceleration !== null &&
        acceleration > 0 &&
        spreadStable &&
        notInDecayTrap;

      momentum.push({
        strike: row.strike,
        side: row.side,
        premium,
        velocity,
        acceleration,
        spreadStable,
        notInDecayTrap,
        entryAllowed
      });

      insertStmt.run(
        minuteTs,
        underlying,
        expiry,
        row.strike,
        row.side,
        premium,
        velocity,
        acceleration,
        spreadStable ? 1 : 0,
        notInDecayTrap ? 1 : 0,
        entryAllowed ? 1 : 0
      );
    }
  });

  insertMany();

  return {
    momentum,
    updatedTs: minuteTs
  };
}

/**
 * 2. Compute Gamma Regime (Delta-Neutral / Negative Gamma Zones)
 */
async function computeGammaRegime({ minuteTs, underlying, expiry, spot }) {
  const db = getDb();

  // Get GEX data
  const gexData = db
    .prepare(
      `
    SELECT strike, net_gex, gamma_flip_level
    FROM gex_profile
    WHERE underlying = ? AND expiry = ? AND minute_ts = ?
    ORDER BY strike
  `
    )
    .all(underlying, expiry, minuteTs);

  if (gexData.length === 0) {
    return { regime: null };
  }

  // Calculate GEX concentration (variance of net GEX)
  const netGexValues = gexData.map(g => g.net_gex);
  const mean = netGexValues.reduce((a, b) => a + b, 0) / netGexValues.length;
  const variance = netGexValues.reduce((sum, val) => sum + Math.pow(val - mean, 2), 0) / netGexValues.length;
  const concentration = Math.sqrt(variance);

  // Distance to gamma flip level
  const flipLevel = gexData[0].gamma_flip_level;
  const spotToFlipDistance = flipLevel ? Math.abs(spot - flipLevel) : null;

  // Realized move expansion (proxy: recent spot volatility)
  const spotHistory = db
    .prepare(
      `
    SELECT spot, minute_ts
    FROM minute_meta
    WHERE underlying = ? AND expiry = ?
      AND minute_ts >= ? AND minute_ts <= ?
    ORDER BY minute_ts DESC
    LIMIT 10
  `
    )
    .all(underlying, expiry, minuteTs - 10 * 60 * 1000, minuteTs);

  let realizedMoveExpansion = null;
  if (spotHistory.length > 1) {
    const spotValues = spotHistory.map(s => s.spot);
    const spotMean = spotValues.reduce((a, b) => a + b, 0) / spotValues.length;
    const spotStd = Math.sqrt(
      spotValues.reduce((sum, val) => sum + Math.pow(val - spotMean, 2), 0) / spotValues.length
    );
    realizedMoveExpansion = spotStd / spotMean;
  }

  // FIXED: Determine regime with intermediate states
  // Score each factor from 0-1 for smooth transitions
  const concentrationScore = concentration > mean * 0.5 ? 1 : 0;
  const flipDistanceScore = spotToFlipDistance !== null && spotToFlipDistance < spot * 0.02 ? 1 : 0;
  const realizedMoveScore = realizedMoveExpansion !== null && realizedMoveExpansion < 0.01 ? 1 : 0;
  
  // Calculate regime score (0 = EXPAND, 3 = CHOP)
  const regimeScore = concentrationScore + flipDistanceScore + realizedMoveScore;
  
  let regime;
  let isChop = false;
  let isExpand = false;
  let isTransitioning = false;
  let isNeutral = false;
  
  if (regimeScore >= 2.5) {
    regime = "CHOP";
    isChop = true;
  } else if (regimeScore <= 0.5) {
    regime = "EXPAND";
    isExpand = true;
  } else if (regimeScore >= 1.5) {
    regime = "TRANSITIONING_TO_CHOP";
    isTransitioning = true;
  } else if (regimeScore <= 1) {
    regime = "TRANSITIONING_TO_EXPAND";
    isTransitioning = true;
  } else {
    regime = "NEUTRAL";
    isNeutral = true;
  }

  // Store in database
  const insertStmt = db.prepare(`
    INSERT OR REPLACE INTO gamma_regime
    (minute_ts, underlying, expiry, regime, gex_concentration, spot_to_flip_distance, realized_move_expansion, is_chop, is_expand)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  insertStmt.run(
    minuteTs,
    underlying,
    expiry,
    regime,
    concentration,
    spotToFlipDistance,
    realizedMoveExpansion,
    isChop ? 1 : 0,
    isExpand ? 1 : 0
  );
  
  console.log(`[Gamma Regime] ✓ Regime: ${regime}, Score: ${regimeScore.toFixed(1)}/3, Concentration: ${concentration.toFixed(2)}`);

  return {
    regime,
    metrics: {
      gexConcentration: concentration,
      spotToFlipDistance,
      realizedMoveExpansion,
      regimeScore,
      isChop,
      isExpand,
      isTransitioning,
      isNeutral
    },
    updatedTs: minuteTs
  };
}

/**
 * 3. Compute Premium Decay Alert
 */
async function computePremiumDecay({ minuteTs, underlying, expiry, atmStrike, spot }) {
  const db = getDb();

  // Get current and historical spot + premium
  const currentData = db
    .prepare(
      `
    SELECT cr.strike, cr.side, cr.bid, cr.ask
    FROM chain_raw cr
    WHERE cr.minute_ts = ? AND cr.underlying = ? AND cr.expiry = ?
      AND cr.strike = ?
  `
    )
    .all(minuteTs, underlying, expiry, atmStrike);

  if (currentData.length === 0) {
    return { decayAlerts: [] };
  }

  // Get historical data (5 minutes ago)
  const ts5m = minuteTs - 5 * 60 * 1000;
  const histData = db
    .prepare(
      `
    SELECT strike, side, bid, ask
    FROM chain_raw
    WHERE underlying = ? AND expiry = ? AND strike = ?
      AND minute_ts >= ? AND minute_ts < ?
    ORDER BY minute_ts DESC
  `
    )
    .all(underlying, expiry, atmStrike, ts5m, minuteTs);

  const histSpot = db
    .prepare(
      `
    SELECT spot FROM minute_meta
    WHERE underlying = ? AND expiry = ?
      AND minute_ts >= ? AND minute_ts < ?
    ORDER BY minute_ts DESC
    LIMIT 1
  `
    )
    .get(underlying, expiry, ts5m, minuteTs);

  if (!histSpot || histData.length === 0) {
    return { decayAlerts: [] };
  }

  const histMap = new Map();
  for (const row of histData) {
    const key = row.side;
    if (!histMap.has(key)) {
      histMap.set(key, row);
    }
  }

  // Get IV data for IV crush detection
  const ivCurrent = db
    .prepare(
      `
    SELECT strike, side, iv
    FROM iv_smile
    WHERE underlying = ? AND expiry = ? AND strike = ?
      AND minute_ts = ?
  `
    )
    .all(underlying, expiry, atmStrike, minuteTs);

  const ivHist = db
    .prepare(
      `
    SELECT strike, side, iv
    FROM iv_smile
    WHERE underlying = ? AND expiry = ? AND strike = ?
      AND minute_ts >= ? AND minute_ts < ?
    ORDER BY minute_ts DESC
  `
    )
    .all(underlying, expiry, atmStrike, ts5m, minuteTs);

  const ivCurrentMap = new Map();
  const ivHistMap = new Map();

  for (const row of ivCurrent) {
    ivCurrentMap.set(row.side, row.iv);
  }

  for (const row of ivHist) {
    const key = row.side;
    if (!ivHistMap.has(key)) {
      ivHistMap.set(key, row.iv);
    }
  }

  const decayAlerts = [];
  const spotMove = spot - histSpot.spot;

  const insertStmt = db.prepare(`
    INSERT OR REPLACE INTO premium_decay
    (minute_ts, underlying, expiry, strike, side, spot_move, premium_move, is_decay_trap, decay_cause, theta_impact, iv_crush_pct, spread_expansion_pct, exit_recommended)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const insertMany = db.transaction(() => {
    for (const row of currentData) {
      const premium = row.bid && row.ask ? (row.bid + row.ask) / 2 : null;
      if (!premium) continue;

      const hist = histMap.get(row.side);
      if (!hist || !hist.bid || !hist.ask) continue;

      const premiumHist = (hist.bid + hist.ask) / 2;
      const premiumMove = premium - premiumHist;

      // Check for decay trap
      // For CE: spot moves up (favorable) but premium flat/down
      // For PE: spot moves down (favorable) but premium flat/down
      let isDecayTrap = false;
      let decayCause = null;

      if (row.side === "CE" && spotMove > 0 && premiumMove <= 0) {
        isDecayTrap = true;
      } else if (row.side === "PE" && spotMove < 0 && premiumMove <= 0) {
        isDecayTrap = true;
      }

      // Determine cause
      const ivCurr = ivCurrentMap.get(row.side);
      const ivHist = ivHistMap.get(row.side);
      let ivCrushPct = null;
      let thetaImpact = null;
      let spreadExpansionPct = null;

      if (isDecayTrap) {
        // IV crush
        if (ivCurr && ivHist && ivHist > 0) {
          ivCrushPct = ((ivCurr - ivHist) / ivHist) * 100;
          if (ivCrushPct < -5) {
            decayCause = "IV crush";
          }
        }

        // Theta bleed (time decay)
        if (!decayCause) {
          thetaImpact = Math.abs(premiumMove);
          decayCause = "Theta bleed";
        }

        // Spread expansion (check current spread)
        // Not implemented due to lack of historical spread data
      }

      if (isDecayTrap) {
        decayAlerts.push({
          strike: row.strike,
          side: row.side,
          spotMove,
          premiumMove,
          decayCause,
          exitRecommended: true
        });
      }

      insertStmt.run(
        minuteTs,
        underlying,
        expiry,
        row.strike,
        row.side,
        spotMove,
        premiumMove,
        isDecayTrap ? 1 : 0,
        decayCause,
        thetaImpact,
        ivCrushPct,
        spreadExpansionPct,
        isDecayTrap ? 1 : 0
      );
    }
  });

  insertMany();

  return {
    decayAlerts,
    updatedTs: minuteTs
  };
}

/**
 * Get latest option buyer survival data
 */
function getLatestSurvivalData(underlying, expiry, atmStrike) {
  const db = getDb();

  const momentum = db
    .prepare(
      `
    SELECT * FROM momentum_velocity
    WHERE underlying = ? AND expiry = ? AND strike = ?
    ORDER BY minute_ts DESC
    LIMIT 2
  `
    )
    .all(underlying, expiry, atmStrike);

  const regime = db
    .prepare(
      `
    SELECT * FROM gamma_regime
    WHERE underlying = ? AND expiry = ?
    ORDER BY minute_ts DESC
    LIMIT 1
  `
    )
    .get(underlying, expiry);

  const decay = db
    .prepare(
      `
    SELECT * FROM premium_decay
    WHERE underlying = ? AND expiry = ? AND strike = ?
      AND is_decay_trap = 1
    ORDER BY minute_ts DESC
    LIMIT 2
  `
    )
    .all(underlying, expiry, atmStrike);

  return {
    momentum: momentum || [],
    regime: regime || null,
    decayAlerts: decay || [],
    updatedTs: momentum.length > 0 ? momentum[0].minute_ts : null
  };
}

export {
  computeMomentumVelocity,
  computeGammaRegime,
  computePremiumDecay,
  getLatestSurvivalData
};
