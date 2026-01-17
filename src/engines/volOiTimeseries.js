/**
 * Vol/OI Time-Series Engine
 * Tracks ATM Vol/OI ratio over time with spike detection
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
 * Compute Vol/OI time-series for ATM strikes
 */
async function computeVolOiTimeseries({ minuteTs, underlying, expiry, atmStrike, db }) {
  const database = db || getDb();
  const config = getConfig();

  try {
    // Get current ATM data
    const atmData = database
      .prepare(
        `
      SELECT strike, side, volume, oi, vol_to_oi
      FROM chain_min
      WHERE minute_ts = ? AND underlying = ? AND expiry = ?
        AND strike = ?
      ORDER BY side
    `
      )
      .all(minuteTs, underlying, expiry, atmStrike);

    if (atmData.length === 0) {
      console.log(`[Vol/OI] No ATM data found for ${underlying} ${expiry} strike ${atmStrike}`);
      return { timeseries: [], signals: [] };
    }

    const baselineWindowMinutes = config.VOL_OI_BASELINE_WINDOW_MINUTES || 15;
    const spikeMultiplier = config.VOL_OI_SPIKE_MULTIPLIER || 0.5;
    const absoluteFloor = config.VOL_OI_ABSOLUTE_FLOOR || 0.1;
    const baselineStartTs = minuteTs - baselineWindowMinutes * 60 * 1000;

    const baselineData = database
      .prepare(
        `
      SELECT side, vol_to_oi, minute_ts
      FROM vol_oi_timeseries
      WHERE underlying = ? AND expiry = ? AND strike = ?
        AND minute_ts >= ? AND minute_ts < ?
      ORDER BY minute_ts DESC
    `
      )
      .all(underlying, expiry, atmStrike, baselineStartTs, minuteTs);

    const baselineBySide = new Map();
    for (const row of baselineData) {
      if (!baselineBySide.has(row.side)) {
        baselineBySide.set(row.side, []);
      }
      baselineBySide.get(row.side).push(row);
    }

    const lookbackTs = minuteTs - 5 * 60 * 1000;

    const signals = [];
    const insertStmt = database.prepare(`
      INSERT OR REPLACE INTO vol_oi_timeseries
      (minute_ts, underlying, expiry, strike, side, vol_to_oi, roc_5m, is_spike, spike_threshold)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const insertMany = database.transaction(() => {
      for (const row of atmData) {
        const volOi = row.vol_to_oi;
        const history = baselineBySide.get(row.side) || [];
        const recent5m = history.filter(h => h.minute_ts >= lookbackTs);

        let roc5m = null;
        if (recent5m.length > 0) {
          const oldest = recent5m[recent5m.length - 1];
          if (oldest.vol_to_oi > 0) {
            roc5m = ((volOi - oldest.vol_to_oi) / oldest.vol_to_oi) * 100;
          }
        }

        const baselineValues = history.map(h => h.vol_to_oi).filter(v => Number.isFinite(v));
        const baseline = median(baselineValues);
        const spikeThreshold = baseline !== null
          ? Math.max(absoluteFloor, baseline * (1 + spikeMultiplier))
          : null;

        const isSpike = spikeThreshold !== null && volOi >= spikeThreshold;

        if (isSpike) {
          signals.push({
            strike: row.strike,
            side: row.side,
            volOi,
            roc5m,
            label: "Impulse"
          });
        }

        insertStmt.run(
          minuteTs,
          underlying,
          expiry,
          row.strike,
          row.side,
          volOi,
          roc5m,
          isSpike ? 1 : 0,
          spikeThreshold
        );
      }
    });

    insertMany();

    console.log(`[Vol/OI] Computed timeseries for ${underlying} ${expiry} ATM ${atmStrike}: ${signals.length} spikes`);

    return {
      timeseries: atmData.map(d => ({
        strike: d.strike,
        side: d.side,
        volOi: d.vol_to_oi
      })),
      signals,
      updatedTs: minuteTs
    };
  } catch (err) {
    console.error(`[Vol/OI] Error computing timeseries:`, err);
    throw err;
  }
}

/**
 * Get Vol/OI time-series for last N minutes
 */
function getVolOiTimeseries(underlying, expiry, atmStrike, windowMinutes = 60) {
  const db = getDb();
  const latestRow = db.prepare(`
    SELECT minute_ts FROM vol_oi_timeseries
    WHERE underlying = ? AND expiry = ? AND strike = ?
    ORDER BY minute_ts DESC
    LIMIT 1
  `).get(underlying, expiry, atmStrike);
  const anchorTs = latestRow?.minute_ts ?? Date.now();
  const startTs = anchorTs - windowMinutes * 60 * 1000;

  const data = db
    .prepare(
      `
    SELECT * FROM vol_oi_timeseries
    WHERE underlying = ? AND expiry = ? AND strike = ?
      AND minute_ts >= ?
    ORDER BY minute_ts ASC
  `
    )
    .all(underlying, expiry, atmStrike, startTs);

  const ceData = data.filter(d => d.side === "CE");
  const peData = data.filter(d => d.side === "PE");

  const spikes = data.filter(d => d.is_spike === 1);

  return {
    timeseries: {
      CE: ceData.map(d => ({
        ts: d.minute_ts,
        volOi: d.vol_to_oi,
        roc5m: d.roc_5m
      })),
      PE: peData.map(d => ({
        ts: d.minute_ts,
        volOi: d.vol_to_oi,
        roc5m: d.roc_5m
      }))
    },
    spikes: spikes.map(s => ({
      ts: s.minute_ts,
      strike: s.strike,
      side: s.side,
      volOi: s.vol_to_oi,
      roc5m: s.roc_5m
    })),
    updatedTs: data.length > 0 ? data[data.length - 1].minute_ts : null
  };
}

export {
  computeVolOiTimeseries,
  getVolOiTimeseries
};
