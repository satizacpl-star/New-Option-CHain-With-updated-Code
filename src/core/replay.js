import path from "path";
import { buildParquetScanSql, runDuckDbQuery } from "../storage/duckdb.js";

function parseOcJson(value) {
  if (value == null) return null;
  if (typeof value === "object") return value;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function normalizeParquetGlob({ baseDir, underlying, expiry }) {
  const resolved = path.resolve(process.cwd(), baseDir, underlying, expiry, "**", "*.parquet");
  return resolved.replace(/\\/g, "/");
}

function buildSnapshotQuery({ baseDir, underlying, expiry, startTs, endTs }) {
  const glob = normalizeParquetGlob({ baseDir, underlying, expiry });
  const scanSql = buildParquetScanSql(glob);
  const filters = [];
  if (Number.isFinite(startTs)) filters.push(`ts_ms >= ${Number(startTs)}`);
  if (Number.isFinite(endTs)) filters.push(`ts_ms <= ${Number(endTs)}`);
  const whereClause = filters.length ? `WHERE ${filters.join(" AND ")}` : "";
  return `COPY (SELECT * FROM (${scanSql}) ${whereClause} ORDER BY ts_ms ASC) TO STDOUT (FORMAT JSON);`;
}

function normalizeSnapshot(row) {
  return {
    ts_ms: Number(row.ts_ms),
    underlying: row.underlying,
    expiry: row.expiry,
    spot: row.spot == null ? null : Number(row.spot),
    oc: parseOcJson(row.oc_json)
  };
}

export async function loadParquetSnapshots({
  baseDir = "./data/parquet",
  underlying,
  expiry,
  startTs = null,
  endTs = null,
  dbPath
}) {
  if (!underlying) throw new Error("Missing underlying");
  if (!expiry) throw new Error("Missing expiry");

  const sql = buildSnapshotQuery({ baseDir, underlying, expiry, startTs, endTs });
  const raw = await runDuckDbQuery({ dbPath, sql });
  if (!raw || !raw.trim()) return [];

  const rows = JSON.parse(raw);
  return rows.map(normalizeSnapshot);
}

export async function* replaySnapshots(opts) {
  const rows = await loadParquetSnapshots(opts);
  for (const row of rows) {
    yield row;
  }
}
