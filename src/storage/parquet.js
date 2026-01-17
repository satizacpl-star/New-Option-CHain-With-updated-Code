import fs from "fs";
import path from "path";
import { execFile } from "child_process";
import { promisify } from "util";

const execFileAsync = promisify(execFile);

function ensureDir(dir) {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

function snapshotPartition(tsMs) {
  const date = new Date(tsMs).toISOString().slice(0, 10);
  return date.replace(/-/g, "");
}

export async function writeRawChainSnapshot({
  baseDir = "./data/parquet",
  snapshot
}) {
  const { ts_ms, underlying, expiry, spot, oc } = snapshot;
  const partition = snapshotPartition(ts_ms);
  const dir = path.resolve(process.cwd(), baseDir, underlying, expiry, partition);
  ensureDir(dir);

  const filePath = path.join(dir, `${ts_ms}.parquet`);

  const tempJsonPath = path.join(dir, `${ts_ms}.json`);
  const rows = [{
    ts_ms,
    underlying,
    expiry,
    spot: Number.isFinite(Number(spot)) ? Number(spot) : null,
    oc_json: JSON.stringify(oc ?? null)
  }];
  fs.writeFileSync(tempJsonPath, JSON.stringify(rows));
  try {
    const escapedJson = tempJsonPath.replace(/'/g, "''");
    const escapedOut = filePath.replace(/'/g, "''");
    const sql = `COPY (SELECT * FROM read_json_auto('${escapedJson}')) TO '${escapedOut}' (FORMAT PARQUET);`;

    await execFileAsync("duckdb", [":memory:", "-c", sql]);
  } finally {
    if (fs.existsSync(tempJsonPath)) fs.unlinkSync(tempJsonPath);
  }

  return filePath;
}
