import fs from "fs";
import path from "path";
import { execFile } from "child_process";
import { promisify } from "util";

const execFileAsync = promisify(execFile);

function ensureDir(dir) {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

export function resolveHistoryDbPath(dbPath = "./data/history.duckdb") {
  const abs = path.resolve(process.cwd(), dbPath);
  ensureDir(path.dirname(abs));
  return abs;
}

export function buildParquetScanSql(parquetGlob) {
  const escaped = parquetGlob.replace(/'/g, "''");
  return `SELECT * FROM parquet_scan('${escaped}')`;
}

export async function runDuckDbQuery({ dbPath = "./data/history.duckdb", sql }) {
  const abs = resolveHistoryDbPath(dbPath);
  const result = await execFileAsync("duckdb", [abs, "-c", sql]);
  return result.stdout;
}
