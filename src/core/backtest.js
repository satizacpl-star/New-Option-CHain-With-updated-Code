import fs from "fs";
import path from "path";
import Database from "better-sqlite3";
import { makeEventEmitter } from "../utils/events.js";
import { istMinuteStartTs } from "../utils/time.js";
import { processMinute } from "./processor.js";
import { replaySnapshots } from "./replay.js";

function openBacktestDb() {
  const db = new Database(":memory:");
  const schemaPath = path.resolve(process.cwd(), "src", "schema.p0.sql");
  const schemaSql = fs.readFileSync(schemaPath, "utf8");
  db.exec(schemaSql);
  return db;
}

function ensureStrategy(strategy) {
  const normalized = String(strategy || "reversal").toLowerCase();
  if (normalized !== "reversal") {
    throw new Error(`Unsupported strategy: ${strategy}`);
  }
  return normalized;
}

function summarizeEvents(db) {
  const rows = db.prepare("SELECT type, COUNT(*) AS count FROM events GROUP BY type ORDER BY type ASC").all();
  const byType = {};
  for (const row of rows) byType[row.type] = row.count;
  return { total: rows.reduce((sum, row) => sum + row.count, 0), byType };
}

export async function runBacktest({
  underlying,
  expiry,
  startTs,
  endTs,
  strategy = "reversal",
  baseDir = "./data/parquet",
  atmWindow = 5,
  dbPath
}) {
  if (!underlying) throw new Error("Missing underlying");
  if (!expiry) throw new Error("Missing expiry");

  const chosenStrategy = ensureStrategy(strategy);
  const windowSize = Number.isFinite(atmWindow) ? Number(atmWindow) : 5;
  const db = openBacktestDb();
  const { emitEvent, emitEventOncePerMinute } = makeEventEmitter({
    db,
    underlying,
    sseBroadcast: () => {}
  });

  let processedSnapshots = 0;
  let processedMinutes = 0;
  let skippedSnapshots = 0;
  let lastMinuteTs = null;

  for await (const snapshot of replaySnapshots({ baseDir, underlying, expiry, startTs, endTs, dbPath })) {
    processedSnapshots++;
    if (!snapshot?.oc) {
      skippedSnapshots++;
      continue;
    }

    const minute_ts = istMinuteStartTs(snapshot.ts_ms);
    if (minute_ts === lastMinuteTs) continue;
    lastMinuteTs = minute_ts;

    const spot = Number(snapshot.spot ?? 0);
    const flags = { market_open: true, spot_stale: false, chain_stale: false, missing_oc: false };

    const procRes = processMinute({
      db,
      underlying,
      expiry,
      oc: snapshot.oc,
      spot,
      minute_ts,
      flags,
      atmWindow: windowSize,
      emitEvent,
      emitEventOncePerMinute,
      sseBroadcast: () => {},
      source: "BACKTEST"
    });

    if (chosenStrategy === "reversal") {
      // Reversal signals are emitted inside processMinute.
    }

    if (procRes?.wrote) {
      processedMinutes++;
    }
  }

  const eventsSummary = summarizeEvents(db);

  return {
    underlying,
    expiry,
    strategy: chosenStrategy,
    start_ts: startTs ?? null,
    end_ts: endTs ?? null,
    processedSnapshots,
    processedMinutes,
    skippedSnapshots,
    events: eventsSummary
  };
}
