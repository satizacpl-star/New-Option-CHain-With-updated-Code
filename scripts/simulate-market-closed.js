import Database from "better-sqlite3";

const dbPath = process.env.DB_PATH || "./data/app.sqlite";
const apiUrl = process.env.API_URL || "http://localhost:3005/api/v1/latest";

const db = new Database(dbPath);

const lastGood = db.prepare("SELECT value_json FROM latest_cache WHERE key='last_good_snapshot'").get();
if (!lastGood) {
  console.error("No last_good_snapshot found. Wait for a successful poll first.");
  process.exit(1);
}

db.prepare("DELETE FROM latest_cache WHERE key IN ('option_chain', 'summary')").run();
console.log("Cleared latest option_chain/summary to simulate market closed.");

try {
  const res = await fetch(apiUrl, { headers: { "cache-control": "no-cache" } });
  const body = await res.json();
  console.log("Latest response:", JSON.stringify(body, null, 2));
} catch (err) {
  console.error("Failed to fetch latest snapshot:", err);
  process.exit(1);
}
