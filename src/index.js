import dotenv from "dotenv";
dotenv.config({ override: true });

import defaults from "./config/defaults.js";
import { getInstrument } from "./config/instruments.js";
import { openDb } from "./db.js";
import { DhanRest } from "./dhanRest.js";
import { startRetention } from "./retention.js";
import { createSseChannel } from "./server/sse.js";
import { startPoller } from "./core/poller.js";
import { startServer } from "./server/index.js";

// Authoritative application entrypoint.
// Multi-instrument support: NIFTY, BANKNIFTY, CRUDE OIL, etc.
// -------------------- ENV --------------------
const env = process.env;
const port = Number(env.PORT || 3005);

const clientId = env.DHAN_CLIENT_ID;
const accessToken = env.DHAN_ACCESS_TOKEN;
if (!clientId || !accessToken) throw new Error("Missing DHAN_CLIENT_ID / DHAN_ACCESS_TOKEN");

// Get instrument config (default: NIFTY)
const instrumentName = env.INSTRUMENT || env.UNDERLYING_NAME || "NIFTY";
const instrument = getInstrument(instrumentName);

// Use environment overrides or fall back to instrument defaults
const underlying = env.UNDERLYING_NAME || instrument.displayName;
const UnderlyingSeg = env.UNDERLYING_SEG || instrument.segment;
const UnderlyingScrip = Number(env.UNDERLYING_SCRIP || instrument.scrip);

const pollSec = Math.max(10, Number(env.POLL_SEC || 60));
const configuredExpiry = env.EXPIRY || env.EXPIRY_DATE || "";
const ATM_WINDOW = Math.max(3, Math.min(15, Number(env.ATM_WINDOW || 5)));
const rawSnapshotSec = Math.max(180, Number(env.RAW_SNAPSHOT_SEC || 300));
const DEBUG_OC = String(env.DEBUG_OC || "0") === "1";

console.log("\n🚀 Application Startup", {
  instrument: instrument.name,
  displayName: instrument.displayName,
  segment: UnderlyingSeg,
  scrip: UnderlyingScrip,
  category: instrument.category,
  exchange: instrument.exchange,
  pollInterval: `${pollSec}s`,
  port,
  ATM_WINDOW,
  DEBUG_OC
});

// -------------------- DB / API clients --------------------
const db = openDb(env.DB_PATH || `./data/${instrumentName.toLowerCase()}.sqlite`);
startRetention(db);
const dhan = new DhanRest({ clientId, accessToken });

const sseChannel = createSseChannel();

const config = {
  port,
  instrument: instrumentName,
  instrumentDetails: instrument,
  underlying,
  UnderlyingSeg,
  UnderlyingScrip,
  expiry: configuredExpiry,
  pollSec,
  ATM_WINDOW,
  rawSnapshotSec,
  DEBUG_OC,
  accessToken,
  clientId,
  LIQUIDITY_GATES: defaults.LIQUIDITY_GATES,
  INSTRUMENT_DEFAULTS: defaults.INSTRUMENT_DEFAULTS[UnderlyingSeg] || defaults.INSTRUMENT_DEFAULTS.IDX_I
};

const poller = startPoller({ db, dhan, sseBroadcast: sseChannel.sseBroadcast, config });
startServer({ db, sseChannel, poller, config });
