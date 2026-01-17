import fs from "fs";
import path from "path";
import Database from "better-sqlite3";

/**
 * Run database migrations from src/db/migrations/
 */
function runMigrations(db) {
  const migrationsDir = path.resolve(process.cwd(), "src", "db", "migrations");
  
  if (!fs.existsSync(migrationsDir)) {
    console.log("[DB] No migrations directory found, skipping...");
    return;
  }

  // Create migrations table if it doesn't exist
  db.exec(`
    CREATE TABLE IF NOT EXISTS migrations (
      id INTEGER PRIMARY KEY,
      filename TEXT NOT NULL UNIQUE,
      applied_at INTEGER NOT NULL
    );
  `);

  // Get list of applied migrations
  const appliedMigrations = new Set(
    db.prepare("SELECT filename FROM migrations").all().map(r => r.filename)
  );

  // Get all migration files
  const migrationFiles = fs.readdirSync(migrationsDir)
    .filter(f => f.endsWith(".sql"))
    .sort(); // Apply in alphabetical order (001_, 002_, etc.)

  // Apply pending migrations
  migrationFiles.forEach(filename => {
    if (appliedMigrations.has(filename)) {
      console.log(`[DB Migration] Skipping ${filename} (already applied)`);
      return;
    }

    console.log(`[DB Migration] Applying ${filename}...`);
    const migrationPath = path.join(migrationsDir, filename);
    const migrationSql = fs.readFileSync(migrationPath, "utf8");
    
    try {
      db.exec(migrationSql);
      db.prepare("INSERT INTO migrations (filename, applied_at) VALUES (?, ?)").run(
        filename,
        Date.now()
      );
      console.log(`[DB Migration] ✓ Applied ${filename}`);
    } catch (error) {
      console.error(`[DB Migration] ✗ Failed to apply ${filename}:`, error);
      throw error;
    }
  });

  console.log("[DB Migration] All migrations applied successfully");
}

export function openDb(dbPath = "./data/app.sqlite") {
  const abs = path.resolve(process.cwd(), dbPath);
  const dir = path.dirname(abs);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

  const db = new Database(abs);

  const schemaPath = path.resolve(process.cwd(), "src", "schema.p0.sql");
  const schemaSql = fs.readFileSync(schemaPath, "utf8");
  db.exec(schemaSql);
  
  // Load P0 extended schema
  const schemaP0ExtPath = path.resolve(process.cwd(), "src", "schema.p0_extended.sql");
  if (fs.existsSync(schemaP0ExtPath)) {
    const schemaP0ExtSql = fs.readFileSync(schemaP0ExtPath, "utf8");
    db.exec(schemaP0ExtSql);
  }

  // Run migrations (this includes P0 analytics tables)
  runMigrations(db);

  const eventsCols = db.prepare("PRAGMA table_info(events)").all();
  const hasEventKey = eventsCols.some(col => col.name === "event_key");
  const hasEventId = eventsCols.some(col => col.name === "event_id");
  if (!hasEventKey && hasEventId) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS events_new(
        event_key TEXT PRIMARY KEY,
        ts INTEGER NOT NULL,
        underlying TEXT NOT NULL,
        expiry TEXT,
        strike INTEGER,
        type TEXT NOT NULL,
        payload_json TEXT NOT NULL
      );
    `);
    db.exec(`
      INSERT OR IGNORE INTO events_new(event_key, ts, underlying, expiry, strike, type, payload_json)
      SELECT event_id, ts, underlying, expiry, strike, type, payload_json FROM events;
    `);
    db.exec("DROP TABLE events;");
    db.exec("ALTER TABLE events_new RENAME TO events;");
    db.exec("CREATE INDEX IF NOT EXISTS idx_events_ts ON events(ts);");
    db.exec("CREATE INDEX IF NOT EXISTS idx_events_type_ts ON events(type, ts);");
  }

  const chainCols = db.prepare("PRAGMA table_info(chain_min)").all();
  if (chainCols.length) {
    const chainColNames = new Set(chainCols.map(col => col.name));
    const chainAdds = [
      "new_build INTEGER NOT NULL DEFAULT 0",
      "oi_ema REAL",
      "dOI_ema REAL",
      "vol_ema REAL",
      "spread_pct REAL"
    ];
    for (const add of chainAdds) {
      const name = add.split(" ")[0];
      if (!chainColNames.has(name)) {
        db.exec(`ALTER TABLE chain_min ADD COLUMN ${add}`);
      }
    }
  }

  const wallCols = db.prepare("PRAGMA table_info(wall_state_min)").all();
  if (wallCols.length) {
    const wallColNames = new Set(wallCols.map(col => col.name));
    const wallAdds = [
      "peak_score REAL",
      "lock_until_ts INTEGER",
      "last_minute_ts INTEGER",
      "v2o_adj REAL",
      "gap REAL",
      "persist REAL",
      "dOI_ema REAL",
      "unwind_pct_5m REAL",
      "oi_ema REAL",
      "vol_ema REAL"
    ];
    for (const add of wallAdds) {
      const name = add.split(" ")[0];
      if (!wallColNames.has(name)) {
        db.exec(`ALTER TABLE wall_state_min ADD COLUMN ${add}`);
      }
    }
   }
  return db;
}

let dbInstance = null;

export function getDb() {
  if (!dbInstance) {
    dbInstance = openDb();
  }
  return dbInstance;
}
