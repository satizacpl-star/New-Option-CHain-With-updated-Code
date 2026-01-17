import express from "express";
import { runBacktest } from "../core/backtest.js";
import { addP0Routes } from "./p0_routes.js";
import { composeLatestSnapshot, readLastGoodSnapshot, readLatestCache } from "../core/snapshot.js";
import { SignalTracker } from "../core/signalTracker.js";
import { minutesToExpiry } from "../utils/time.js";
import { getAllInstruments, getInstrument } from "../config/instruments.js";
import { calculateDynamicStopLoss } from "../utils/risk.js";

export function makeApiRouter({ db, config, poller }) {
  const r = express.Router();
  const pollSec = Number(config?.pollSec || 60);
  const liquidityGates = config?.LIQUIDITY_GATES || {};
  const expiryCacheStmt = db.prepare(
    "INSERT INTO latest_cache(key, value_json, updated_ts) VALUES(?, ?, ?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json, updated_ts=excluded.updated_ts"
  );

  r.use(express.json({ limit: "1mb" }));
  
  // Initialize signal tracker
  const signalTracker = new SignalTracker(db);

  function normalizeExpiries(rawExpiries) {
    const list = Array.isArray(rawExpiries) ? rawExpiries : [];
    const cleaned = list
      .map((value) => String(value).trim())
      .filter(Boolean);
    const unique = Array.from(new Set(cleaned));
    unique.sort((a, b) => new Date(a) - new Date(b));
    return unique;
  }

  function readExpiryCache(cacheKey) {
    const cached = readLatestCache(db, cacheKey);
    return normalizeExpiries(cached?.value?.expiries ?? cached?.value ?? []);
  }

  function writeExpiryCache(cacheKey, expiries, meta = {}) {
    const payload = { expiries, ...meta };
    expiryCacheStmt.run(cacheKey, JSON.stringify(payload), Date.now());
  }

  function readDbExpiries(underlying) {
    if (!underlying) return [];
    const rows = db.prepare(
      "SELECT DISTINCT expiry FROM minute_meta WHERE underlying=? ORDER BY expiry ASC"
    ).all(underlying);
    return normalizeExpiries(rows.map((row) => row.expiry));
  }

  function evalLiquidityGate({ underlying, ltp, bid, ask, vol5m, oi, spot, strike, expiry }) {
    const gates = liquidityGates[underlying] || liquidityGates.NIFTY;
    if (!gates) return { allowed: true, reasons: [] };
    const reasons = [];
    if (!Number.isFinite(ltp) || ltp < gates.minLtp) reasons.push("LTP_TOO_LOW");
    const spreadPoints = Number.isFinite(bid) && Number.isFinite(ask) ? (ask - bid) : null;
    if (!Number.isFinite(spreadPoints)) {
      reasons.push("SPREAD_UNAVAILABLE");
    } else {
      if (spreadPoints > gates.maxSpreadPts) reasons.push("SPREAD_PTS_TOO_WIDE");
      const spreadPct = ltp > 0 ? (spreadPoints / ltp) * 100 : Number.POSITIVE_INFINITY;
      if (spreadPct > gates.maxSpreadPct) reasons.push("SPREAD_PCT_TOO_WIDE");
    }
    if (!Number.isFinite(vol5m) || vol5m < gates.minVol5m) reasons.push("VOL_5M_TOO_LOW");
    if (!Number.isFinite(oi) || oi < gates.minOI) reasons.push("OI_TOO_LOW");
    if (Number.isFinite(spot) && spot > 0 && Number.isFinite(strike)) {
      const distance = Math.abs(spot - strike);
      if (distance > gates.maxDistancePts) reasons.push("DISTANCE_TOO_FAR");
    } else {
      reasons.push("DISTANCE_UNAVAILABLE");
    }
    const minsToExpiry = minutesToExpiry(expiry);
    if (!Number.isFinite(minsToExpiry)) {
      reasons.push("DTE_UNAVAILABLE");
    } else if (minsToExpiry < gates.minDteMinutes) {
      reasons.push("EXPIRY_TOO_SOON");
    }
    return { allowed: reasons.length === 0, reasons };
  }

  r.get("/v1/poll/trigger", async (req, res) => {
    if (!poller?.pollNow) return res.status(503).json({ ok: false, reason: "POLL_UNAVAILABLE" });
    const forceExpiryRefresh = String(req.query.forceExpiry || "") === "1";
    try {
      const result = await poller.pollNow({ forceExpiryRefresh });
      return res.json({ ok: true, ...result });
    } catch (err) {
      return res.status(500).json({ ok: false, error: String(err?.message || err) });
    }
  });

  r.get("/v1/instruments", (req, res) => {
    res.json(getAllInstruments());
  });

  r.get("/v1/instruments/:key/expiries", async (req, res) => {
    const { key } = req.params;
    const normalizedKey = String(key || "").toUpperCase();
    const instrument = getInstrument(normalizedKey);
    if (!instrument) return res.status(404).json({ ok: false, error: "Instrument not found" });
    
    const cacheKey = `expiries:${key}`;
    try {
      // Use the dhan client from poller or create a temporary one if needed
      const dhanClient = poller?.dhan;
      if (!dhanClient) {
        return res.status(503).json({ ok: false, error: "Dhan API client not initialized" });
      }

      const resp = await dhanClient.expiryList({
        UnderlyingScrip: instrument.scrip, 
        UnderlyingSeg: instrument.segment 
      });
      
      // Normalize response from Dhan API
      const expiries = normalizeExpiries(resp?.data || resp?.Data || resp?.expiries || []);
      
      if (expiries.length) {
        writeExpiryCache(cacheKey, expiries, { source: "dhan", fetched_ts: Date.now() });
        return res.json({ ok: true, expiries });
      }
      throw new Error("Empty expiry list from Dhan");
    } catch (err) {
      console.error(`Error fetching expiries for ${key}:`, err);
      const cachedExpiries = readExpiryCache(cacheKey);
      const dbExpiries = readDbExpiries(instrument.displayName);
      const configExpiry = config?.expiry ? [String(config.expiry)] : [];
      const fallbackExpiries = normalizeExpiries([
        ...cachedExpiries,
        ...dbExpiries,
        ...configExpiry
      ]);

      if (fallbackExpiries.length) {
        return res.json({ ok: true, expiries: fallbackExpiries, source: "cache" });
      }

      res.status(502).json({ ok: false, error: String(err?.message || err), expiries: [] });
    }
  });

  r.post("/v1/context", async (req, res) => {
    const { instrumentKey, expiry } = req.body;
    if (!instrumentKey) return res.status(400).json({ ok: false, error: "Missing instrumentKey" });
    
    const instrument = getInstrument(instrumentKey);
    if (!instrument) return res.status(404).json({ ok: false, error: "Instrument not found" });
    
    try {
      console.log(`Updating context to ${instrumentKey} with expiry ${expiry || 'near'}`);
      
      // Update global config
      config.instrument = instrumentKey;
      config.instrumentDetails = instrument;
      config.underlying = instrument.displayName;
      config.UnderlyingSeg = instrument.segment;
      config.UnderlyingScrip = instrument.scrip;
      config.expiry = expiry || "";
      
      // Update poller
      if (poller?.updateContext) {
        poller.updateContext({
          underlying: instrument.displayName,
          UnderlyingSeg: instrument.segment,
          UnderlyingScrip: instrument.scrip,
          expiry: expiry
        });
      }
      
      // Trigger immediate poll to get fresh data for the new instrument/expiry
      if (poller?.pollNow) {
        // We don't await this to respond faster to the UI, 
        // but we trigger it so the next /latest call gets fresh data
        poller.pollNow({ forceExpiryRefresh: !expiry }).catch(err => {
          console.error("Error in background poll after context update:", err);
        });
      }
      
      res.json({ ok: true, context: { instrumentKey, expiry } });
    } catch (err) {
      console.error("Error updating context:", err);
      res.status(500).json({ ok: false, error: String(err?.message || err) });
    }
  });

  r.get("/v1/latest/summary", (req, res) => {
    const row = db.prepare("SELECT value_json FROM latest_cache WHERE key='summary'").get();
    if (row) return res.json(JSON.parse(row.value_json));
    const ocRow = db.prepare("SELECT value_json FROM latest_cache WHERE key='option_chain'").get();
    if (ocRow) {
      const payload = JSON.parse(ocRow.value_json);
      return res.json({
        ts_ms: payload?.ts_ms ?? null,
        summary_updated_ts: payload?.ts_ms ?? null,
        underlying: payload?.underlying ?? null,
        expiry: payload?.expiry ?? null,
        spot_ws: null,
        spot_chain: payload?.spot ?? null,
        flags: { fallback: true, market_open: false }
      });
    }
    const cached = readLastGoodSnapshot(db);
    if (cached?.snapshot?.summary) return res.json(cached.snapshot.summary);
    if (cached?.summary) return res.json(cached.summary);
    return res.json(null);
  });

  r.get("/v1/latest/option-chain", (req, res) => {
    const row = db.prepare("SELECT value_json FROM latest_cache WHERE key='option_chain'").get();
    const cached = readLastGoodSnapshot(db);
    const payload = row ? JSON.parse(row.value_json) : cached?.snapshot?.optionChain?.meta ?? cached?.optionChain?.meta ?? null;
    if (!payload) return res.json({ meta: null, rows: [] });
    const queryUnderlying = req.query.underlying ? String(req.query.underlying) : null;
    const queryExpiry = req.query.expiry ? String(req.query.expiry) : null;
    if (queryUnderlying && payload?.underlying && payload.underlying !== queryUnderlying) {
      return res.json({ meta: null, rows: [] });
    }
    if (queryExpiry && payload?.expiry && payload.expiry !== queryExpiry) {
      return res.json({ meta: null, rows: [] });
    }
    const cachedRows = cached?.snapshot?.optionChain?.rows ?? cached?.optionChain?.rows ?? [];
    const rows = row ? (payload?.rows?.length ? payload.rows : cachedRows) : cachedRows;
    res.json({ meta: payload, rows });
  });

  r.get("/v1/latest", (req, res) => {
    const now = Date.now();
    const cached = readLastGoodSnapshot(db);
    const optionRow = readLatestCache(db, "option_chain");
    const optionRows = optionRow?.value?.rows || [];
    const hasFreshRows = optionRows.length > 0;
    const ageMs = optionRow?.updated_ts ? now - optionRow.updated_ts : Number.POSITIVE_INFINITY;
    const isFresh = hasFreshRows && ageMs <= pollSec * 2 * 1000;
    if (!cached && !optionRow?.value) {
      console.log("latest_snapshot noSnapshot");
      return res.json({ ok: false, reason: "NO_SNAPSHOT_YET" });
    }

    const queryUnderlying = req.query.underlying ? String(req.query.underlying) : null;
    const queryExpiry = req.query.expiry ? String(req.query.expiry) : null;
    const window = Number(req.query.window || req.query.atmWindow || 5);
    const limits = {
      walls: Number(req.query.wallsLimit || req.query.walls || 50),
      sellerflow: Number(req.query.sellerflowLimit || req.query.sellerflow || 50),
      cluster: Number(req.query.clusterLimit || req.query.cluster || 50),
      wallChanges: Number(req.query.wallChangesLimit || req.query.wallChanges || 50)
    };

    const { snapshot, asOfTs } = composeLatestSnapshot({
      db,
      now,
      underlying: queryUnderlying,
      expiry: queryExpiry,
      window,
      limits,
      fallbackSnapshot: cached
    });
    const staleAgeSec = asOfTs ? Math.max(0, Math.floor((now - asOfTs) / 1000)) : null;
    const payload = {
      ok: true,
      isStale: !isFresh,
      asOfTs,
      staleAgeSec,
      snapshot
    };
    console.log(isFresh ? "latest_snapshot servedFresh" : "latest_snapshot servedCached");
    return res.json(payload);
  });

  function getSummary() {
    const row = db.prepare("SELECT value_json FROM latest_cache WHERE key='summary'").get();
    if (row) return JSON.parse(row.value_json);
    const ocRow = db.prepare("SELECT value_json FROM latest_cache WHERE key='option_chain'").get();
    if (!ocRow) {
      const cached = readLastGoodSnapshot(db);
      return cached?.snapshot?.summary ?? cached?.summary ?? null;
    }
    const payload = JSON.parse(ocRow.value_json);
    return {
      ts_ms: payload?.ts_ms ?? null,
      summary_updated_ts: payload?.ts_ms ?? null,
      underlying: payload?.underlying ?? null,
      expiry: payload?.expiry ?? null,
      spot_ws: null,
      spot_chain: payload?.spot ?? null,
      flags: { fallback: true, market_open: false }
    };
  }

  function latestMinute(underlying, expiry) {
    return db.prepare(
      "SELECT minute_ts FROM minute_meta WHERE underlying=? AND expiry=? ORDER BY minute_ts DESC LIMIT 2"
    ).get(underlying, expiry)?.minute_ts || null;
  }

  function latestMinuteFallback() {
    return db.prepare(
      "SELECT minute_ts, underlying, expiry FROM minute_meta ORDER BY minute_ts DESC LIMIT 2"
    ).get() || null;
  }

  function resolveContext(req) {
    const summary = getSummary();
    const underlying = String(req.query.underlying || summary?.underlying || "");
    const expiry = String(req.query.expiry || summary?.expiry || "");
    if (underlying && expiry) {
      return { underlying, expiry, minute_ts: latestMinute(underlying, expiry) };
    }
    const fallback = latestMinuteFallback();
    if (!fallback) return { underlying: "", expiry: "", minute_ts: null };
    return { underlying: fallback.underlying, expiry: fallback.expiry, minute_ts: fallback.minute_ts };
  }

  r.get("/v1/latest/walls", (req, res) => {
    const limit = Math.max(1, Math.min(500, Number(req.query.limit || 50)));
    const cached = readLastGoodSnapshot(db);
    const { underlying, expiry, minute_ts } = resolveContext(req);
    if (!expiry || !underlying || !minute_ts) {
      return res.json(cached?.snapshot?.walls ?? cached?.walls ?? []);
    }
    const out = db.prepare(
      "SELECT *, score_ema AS wall_score FROM wall_state_min WHERE underlying=? AND expiry=? AND minute_ts=? ORDER BY score_ema DESC LIMIT ?"
    ).all(underlying, expiry, minute_ts, limit);
    if (out.length) return res.json(out);
    return res.json(cached?.snapshot?.walls ?? cached?.walls ?? []);
  });

  r.get("/v1/latest/derived", (req, res) => {
    const cached = readLastGoodSnapshot(db);
    const { underlying, expiry, minute_ts } = resolveContext(req);
    if (!expiry || !underlying || !minute_ts) {
      return res.json(cached?.snapshot?.derived ?? cached?.derived ?? { meta: null, rows: [] });
    }
    const meta = db.prepare(
      "SELECT spot, atm_strike, strike_step FROM minute_meta WHERE minute_ts=? AND underlying=? AND expiry=?"
    ).get(minute_ts, underlying, expiry);
    if (!meta) return res.json(cached?.snapshot?.derived ?? cached?.derived ?? { meta: null, rows: [] });
    const window = Math.max(1, Math.min(50, Number(req.query.window || 5)));
    const fromStrike = meta.atm_strike - window * meta.strike_step;
    const toStrike = meta.atm_strike + window * meta.strike_step;
    const rows = db.prepare(
      `SELECT * FROM chain_min
       WHERE underlying=? AND expiry=? AND minute_ts=? AND strike BETWEEN ? AND ?
       ORDER BY strike ASC, side ASC`
    ).all(underlying, expiry, minute_ts, fromStrike, toStrike);
    if (rows.length) return res.json({ meta: { ...meta, window }, rows });
    return res.json(cached?.snapshot?.derived ?? cached?.derived ?? { meta: null, rows: [] });
  });

  r.get("/v1/latest/cluster", (req, res) => {
    const limit = Math.max(1, Math.min(500, Number(req.query.limit || 50)));
    const cached = readLastGoodSnapshot(db);
    const { underlying, expiry, minute_ts } = resolveContext(req);
    if (!expiry || !underlying || !minute_ts) {
      return res.json(cached?.snapshot?.cluster ?? cached?.cluster ?? []);
    }
    const out = db.prepare(
      "SELECT * FROM cluster_min WHERE underlying=? AND expiry=? AND minute_ts=? ORDER BY ABS(dominance) DESC LIMIT ?"
    ).all(underlying, expiry, minute_ts, limit);
    if (out.length) return res.json(out);
    return res.json(cached?.snapshot?.cluster ?? cached?.cluster ?? []);
  });

  r.get("/v1/latest/sellerflow", (req, res) => {
    const limit = Math.max(1, Math.min(500, Number(req.query.limit || 50)));
    const cached = readLastGoodSnapshot(db);
    const { underlying, expiry, minute_ts } = resolveContext(req);
    if (!expiry || !underlying || !minute_ts) {
      return res.json(cached?.snapshot?.sellerflow ?? cached?.sellerflow ?? []);
    }
    const out = db.prepare(
      "SELECT * FROM seller_flow_min WHERE underlying=? AND expiry=? AND minute_ts=? ORDER BY score DESC LIMIT ?"
    ).all(underlying, expiry, minute_ts, limit);
    if (out.length) return res.json(out);
    return res.json(cached?.snapshot?.sellerflow ?? cached?.sellerflow ?? []);
  });

  r.get("/v1/flow/summary", (req, res) => {
    const summary = getSummary();
    const underlying = String(req.query.underlying || summary?.underlying || "");
    const expiry = String(req.query.expiry || summary?.expiry || "");
    const bucketRaw = String(req.query.bucket || "3m");
    const bucketSec = parseBucketSeconds(bucketRaw) || 180;
    const bucketMs = bucketSec * 1000;
    const window = clampInt(req.query.window ?? req.query.atmWindow ?? config?.ATM_WINDOW ?? 5, 1, 50);
    const strikeWindow = `ATM±${window}`;

    const minuteRows = loadMinuteMeta({ db, underlying, expiry, limit: 360 });
    let totalsByMinute = [];
    if (minuteRows.length) {
      totalsByMinute = computeMinuteTotals({ db, underlying, expiry, window, minuteRows });
    }

    let latestTotals = totalsByMinute[totalsByMinute.length - 1] || null;
    
    // Check if the latest minute data is stale (older than 2 minutes)
    const now = Date.now();
    const latestMinuteAge = latestTotals ? now - latestTotals.minute_ts : Number.POSITIVE_INFINITY;
    const isMinuteDataStale = latestMinuteAge > 120_000; // 2 minutes
    
    // If minute data is missing or stale, try to use option chain data
    if (!latestTotals || isMinuteDataStale) {
      const optionPayload = loadOptionChainFallback();
      if (optionPayload?.rows?.length) {
        const optionChainTotals = computeOptionChainTotals({ payload: optionPayload, window });
        if (optionChainTotals) {
          // If we have stale minute data, append the fresh option chain data
          if (isMinuteDataStale && totalsByMinute.length > 0) {
            totalsByMinute.push(optionChainTotals);
          } else if (!latestTotals) {
            // If no minute data at all, create a minimal time series
            totalsByMinute = [optionChainTotals];
          }
          latestTotals = optionChainTotals;
        }
      }
    }

    const netFlows = computeNetFlows(totalsByMinute, latestTotals?.minute_ts ?? null, [3, 6, 15, 30, 60]);
    const latest = latestTotals
      ? {
        ts_ms: latestTotals.minute_ts,
        totalCallOI: latestTotals.totalCallOI,
        totalPutOI: latestTotals.totalPutOI,
        pcr: latestTotals.totalCallOI ? latestTotals.totalPutOI / latestTotals.totalCallOI : null,
        netFlows
      }
      : {
        ts_ms: null,
        totalCallOI: null,
        totalPutOI: null,
        pcr: null,
        netFlows
      };

    const buckets = buildBuckets({ totalsByMinute, bucketMs });

    res.json({
      meta: {
        underlying,
        expiry,
        strikeWindow,
        bucketSec
      },
      latest,
      buckets
    });

    function loadOptionChainFallback() {
      const optionRow = readLatestCache(db, "option_chain");
      if (optionRow?.value?.rows?.length) return optionRow.value;
      const cached = readLastGoodSnapshot(db);
      if (cached?.snapshot?.optionChain?.rows?.length) {
        return { meta: cached.snapshot.optionChain.meta, rows: cached.snapshot.optionChain.rows };
      }
      if (cached?.optionChain?.rows?.length) {
        return { meta: cached.optionChain.meta, rows: cached.optionChain.rows };
      }
      return null;
    }
  });

  r.get("/v1/latest/events", (req, res) => {
    const limit = Math.max(1, Math.min(500, Number(req.query.limit || 50)));
    const type = req.query.type ? String(req.query.type) : null;
    const rows = type
      ? db.prepare("SELECT * FROM events WHERE type=? ORDER BY ts DESC LIMIT ?").all(type, limit)
      : db.prepare("SELECT * FROM events ORDER BY ts DESC LIMIT ?").all(limit);
    res.json(rows.map(r => ({ ...r, payload: safeJson(r.payload_json) })));
  });

  r.get("/v1/latest/wall-changes", (req, res) => {
    const limit = Math.max(1, Math.min(500, Number(req.query.limit || 50)));
    const cached = readLastGoodSnapshot(db);
    const { underlying, expiry } = resolveContext(req);
    if (!expiry || !underlying) return res.json(cached?.snapshot?.wallChanges ?? cached?.wallChanges ?? []);
    const types = ["WALL_SCORE_UP", "WALL_SCORE_DOWN", "WALL_MIGRATE", "WALL_FLIP"];
    const placeholders = types.map(() => "?").join(",");
    const rows = db.prepare(
      `SELECT * FROM events
       WHERE underlying=? AND expiry=? AND type IN (${placeholders})
       ORDER BY ts DESC LIMIT ?`
    ).all(underlying, expiry, ...types, limit);
    const out = rows.map(r => ({ ...r, payload: safeJson(r.payload_json) }));
    if (out.length) return res.json(out);
    return res.json(cached?.snapshot?.wallChanges ?? cached?.wallChanges ?? []);
  });
  // Strong Walls endpoint
  // **ADD THIS NEW ENDPOINT HERE**
  r.get("/v1/latest/strong-walls", (req, res) => {
    try {
      const cached = readLastGoodSnapshot(db);
      const { underlying, expiry, minute_ts } = resolveContext(req);
      
      if (!expiry || !underlying || !minute_ts) {
        return res.json({
          walls: [],
          metrics: {},
          wall_history: [],
          spot: 0,
          expiry: "",
          error: "No data available"
        });
      }

      // Get spot price first
      const meta = db.prepare(
        "SELECT spot, atm_strike FROM minute_meta WHERE minute_ts=? AND underlying=? AND expiry=?"
      ).get(minute_ts, underlying, expiry);
      
      const spot = meta?.spot || 0;

      // Get strong walls with JOIN to get OI and volume from chain_min
      const walls = db.prepare(
        `SELECT 
          w.strike, 
          w.side, 
          w.score_ema as score,
          COALESCE(c.oi, 0) as oi,
          COALESCE(c.volume, 0) as volume,
          ABS(w.strike - ?) as distance_from_spot
         FROM wall_state_min w
         LEFT JOIN chain_min c ON c.strike = w.strike 
           AND c.side = w.side 
           AND c.underlying = w.underlying 
           AND c.expiry = w.expiry 
           AND c.minute_ts = w.minute_ts
         WHERE w.underlying=? AND w.expiry=? AND w.minute_ts=?
         ORDER BY w.score_ema DESC
         LIMIT 50`
      ).all(spot, underlying, expiry, minute_ts);

      const callWalls = walls.filter(w => w.side === 'CE');
      const putWalls = walls.filter(w => w.side === 'PE');
      const strongest = walls.length > 0 ? walls[0] : null;

      const metrics = {
        strongest_strike: strongest?.strike || 0,
        strongest_score: strongest?.score || 0,
        strongest_side: strongest?.side || 'UNKNOWN',
        call_wall_count: callWalls.length,
        put_wall_count: putWalls.length,
        avg_strength: walls.length > 0 ? walls.reduce((sum, w) => sum + w.score, 0) / walls.length : 0,
        max_strength: strongest?.score || 0
      };

      const wall_history = db.prepare(
        `SELECT minute_ts as timestamp, MAX(score_ema) as max_score
         FROM wall_state_min
         WHERE underlying=? AND expiry=? AND minute_ts >= ?
         GROUP BY minute_ts
         ORDER BY minute_ts ASC`
      ).all(underlying, expiry, minute_ts - 30 * 60000);

      const formattedWalls = walls.map(w => ({
        strike: w.strike,
        side: w.side,
        score: w.score,
        oi: w.oi,
        volume: w.volume,
        distance_from_spot: w.distance_from_spot,
        is_call_dominant: w.side === 'CE',
        status: w.score > 75 ? 'STRONG' : w.score > 50 ? 'BATTLEGROUND' : 'WEAKENING',
        conviction: w.score,
        stability_score: w.score,
        timestamp: new Date(minute_ts).toISOString()
      }));

      return res.json({
        walls: formattedWalls,
        metrics,
        wall_history,
        spot,
        atm: meta?.atm_strike || 0,
        expiry,
        timestamp: new Date().toISOString(),
        data_count: formattedWalls.length
      });

    } catch (error) {
      console.error('[Strong Walls] Error:', error);
      return res.json({
        walls: [],
        metrics: {},
        wall_history: [],
        spot: 0,
        expiry: "",
        error: error.message
      });
    }
  });


  r.get("/v1/pcr/history", (req, res) => {
    const summary = getSummary();
    const underlying = String(req.query.underlying || summary?.underlying || "");
    const expiry = String(req.query.expiry || summary?.expiry || "");
    const limit = Math.max(1, Math.min(500, Number(req.query.limit || 100)));
    const window = clampInt(req.query.window ?? req.query.atmWindow ?? config?.ATM_WINDOW ?? 5, 1, 50);

    // Get minute-level data for PCR calculation
    const minuteRows = loadMinuteMeta({ db, underlying, expiry, limit });
    
    if (!minuteRows.length) {
      // Fallback to option chain if no minute data
      const optionRow = readLatestCache(db, "option_chain");
      if (optionRow?.value?.rows?.length) {
        const payload = optionRow.value;
        const totals = computeOptionChainTotals({ payload, window });
        if (totals) {
          const pcr = totals.totalCallOI ? totals.totalPutOI / totals.totalCallOI : null;
          const sentiment = pcr && pcr < 0.7 ? "Bearish" : pcr && pcr > 1.3 ? "Bullish" : "Neutral";
          const dominance = totals.totalCallOI > totals.totalPutOI ? "Call Writers" : "Put Writers";
          
          return res.json({
            current: {
              ts_ms: totals.minute_ts,
              pcr,
              putOI: totals.totalPutOI,
              callOI: totals.totalCallOI,
              diff: totals.totalPutOI - totals.totalCallOI,
              sentiment,
              dominance
            },
            history: [],
            windows: []
          });
        }
      }
      return res.json({ current: null, history: [], windows: [] });
    }

    // Compute totals for each minute
    const totalsByMinute = computeMinuteTotals({ db, underlying, expiry, window, minuteRows });
    
    // Build history with PCR calculations
    const history = totalsByMinute.map((row, idx) => {
      const pcr = row.totalCallOI ? row.totalPutOI / row.totalCallOI : null;
      const prevRow = idx > 0 ? totalsByMinute[idx - 1] : null;
      const prevPcr = prevRow && prevRow.totalCallOI ? prevRow.totalPutOI / prevRow.totalCallOI : null;
      const deltaPcr = prevPcr !== null && pcr !== null ? pcr - prevPcr : null;
      const change = deltaPcr === null ? "Flat" : deltaPcr > 0 ? "Increase" : deltaPcr < 0 ? "Decrease" : "Flat";
      const sentiment = pcr && pcr < 0.7 ? "Bearish" : pcr && pcr > 1.3 ? "Bullish" : "Neutral";
      const dominance = row.totalCallOI > row.totalPutOI ? "Call Writers" : "Put Writers";
      const deltaCallOI = prevRow ? row.totalCallOI - prevRow.totalCallOI : 0;
      const deltaPutOI = prevRow ? row.totalPutOI - prevRow.totalPutOI : 0;

      return {
        ts_ms: row.minute_ts,
        pcr: pcr !== null ? Number(pcr.toFixed(2)) : null,
        putOI: row.totalPutOI,
        callOI: row.totalCallOI,
        diff: row.totalPutOI - row.totalCallOI,
        deltaPcr: deltaPcr !== null ? Number(deltaPcr.toFixed(2)) : null,
        change,
        dominance,
        sentiment,
        deltaCallOI,
        deltaPutOI
      };
    });

    // Calculate windows (5, 10, 15, 30, 45 minutes)
    const windows = [];
    const latest = history[history.length - 1];
    if (latest) {
      [5, 10, 15, 30, 45].forEach(windowMin => {
        const targetTs = latest.ts_ms - windowMin * 60 * 1000;
        const compareRow = history.find(h => Math.abs(h.ts_ms - targetTs) < 60000);
        if (compareRow) {
          const deltaCallOI = latest.callOI - compareRow.callOI;
          const deltaPutOI = latest.putOI - compareRow.putOI;
          const netDelta = deltaPutOI - deltaCallOI;
          const dominance = Math.abs(deltaCallOI) > Math.abs(deltaPutOI) ? "Call Writers" : "Put Writers";
          windows.push({
            window: `${windowMin} min`,
            comparedTo: new Date(compareRow.ts_ms).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", second: "2-digit" }),
            deltaCallOI,
            deltaPutOI,
            netDelta,
            dominance
          });
        } else {
          windows.push({
            window: `${windowMin} min`,
            comparedTo: "—",
            deltaCallOI: null,
            deltaPutOI: null,
            netDelta: null,
            dominance: "—"
          });
        }
      });
    }

    res.json({
      current: history[history.length - 1] || null,
      history: history.slice(-50).reverse(), // Last 50 entries, most recent first
      windows
    });
  });

  // Option Buyer Signals APIs
  r.get("/v1/buyer/premium-heatmap", (req, res) => {
    const summary = getSummary();
    const underlying = String(req.query.underlying || summary?.underlying || "");
    const expiry = String(req.query.expiry || summary?.expiry || "");
    const window = String(req.query.window || "5m");
    const limit = Math.max(1, Math.min(100, Number(req.query.limit || 20)));

    const windowField = window === "5m" ? "ltp_pct_5m" : window === "10m" ? "ltp_pct_10m" : window === "15m" ? "ltp_pct_15m" : "ltp_pct_30m";
    
    const rows = db.prepare(`
      SELECT minute_ts, strike, side, ltp, ${windowField} as pct_change
      FROM premium_track
      WHERE underlying=? AND expiry=?
      ORDER BY minute_ts DESC
      LIMIT ?
    `).all(underlying, expiry, limit * 50);

    if (!rows.length) {
      return res.json({ heatmap: [], latest_ts: null, window });
    }

    // Group by minute_ts and create heatmap structure
    const byMinute = {};
    rows.forEach(row => {
      if (!byMinute[row.minute_ts]) byMinute[row.minute_ts] = [];
      byMinute[row.minute_ts].push({
        strike: row.strike,
        side: row.side,
        ltp: row.ltp,
        pct_change: row.pct_change
      });
    });

    const timestamps = Object.keys(byMinute).map(Number).sort((a, b) => b - a).slice(0, limit);
    const heatmap = timestamps.map(ts => ({
      ts_ms: ts,
      strikes: byMinute[ts]
    }));

    res.json({
      heatmap,
      latest_ts: timestamps[0] || null,
      window
    });
  });

  r.get("/v1/buyer/vol-oi-divergence", (req, res) => {
    const summary = getSummary();
    const underlying = String(req.query.underlying || summary?.underlying || "");
    const expiry = String(req.query.expiry || summary?.expiry || "");
    const limit = Math.max(1, Math.min(500, Number(req.query.limit || 100)));

    const rows = db.prepare(`
      SELECT minute_ts, strike, side, oi, volume, vol_to_oi, delta_oi
      FROM chain_min
      WHERE underlying=? AND expiry=?
      ORDER BY minute_ts DESC
      LIMIT ?
    `).all(underlying, expiry, limit * 50);

    if (!rows.length) {
      return res.json({ data: [], signals: [], latest_ts: null });
    }

    // Group by minute and calculate signals
    const byMinute = {};
    rows.forEach(row => {
      if (!byMinute[row.minute_ts]) byMinute[row.minute_ts] = [];
      byMinute[row.minute_ts].push({
        strike: row.strike,
        side: row.side,
        oi: row.oi,
        volume: row.volume,
        vol_oi_ratio: row.vol_to_oi,
        delta_oi: row.delta_oi
      });
    });

    const timestamps = Object.keys(byMinute).map(Number).sort((a, b) => b - a).slice(0, limit);
    
    // Generate signals
    const signals = [];
    timestamps.forEach(ts => {
      const strikes = byMinute[ts];
      strikes.forEach(s => {
        // High Vol/OI ratio (>2) with positive delta OI = strong signal
        if (s.vol_oi_ratio > 2 && s.delta_oi > 0) {
          signals.push({
            ts_ms: ts,
            strike: s.strike,
            side: s.side,
            type: "FRESH_POSITIONS",
            strength: s.vol_oi_ratio > 3 ? "STRONG" : "MODERATE",
            vol_oi_ratio: s.vol_oi_ratio,
            delta_oi: s.delta_oi
          });
        }
        // Low Vol/OI ratio (<0.5) = position squaring
        if (s.vol_oi_ratio < 0.5 && s.volume > 0) {
          signals.push({
            ts_ms: ts,
            strike: s.strike,
            side: s.side,
            type: "POSITION_SQUARING",
            strength: "WEAK",
            vol_oi_ratio: s.vol_oi_ratio,
            delta_oi: s.delta_oi
          });
        }
      });
    });

    const data = timestamps.map(ts => ({
      ts_ms: ts,
      strikes: byMinute[ts]
    }));

    res.json({
      data,
      signals: signals.slice(0, 50),
      latest_ts: timestamps[0] || null
    });
  });

  r.get("/v1/buyer/combined-signals", (req, res) => {
    const summary = getSummary();
    const underlying = String(req.query.underlying || summary?.underlying || "");
    const expiry = String(req.query.expiry || summary?.expiry || "");
    const spot = summary?.spot || 0;

    try {
      // Get latest option chain data from JSON
      const ocRow = db.prepare(`SELECT value_json FROM latest_cache WHERE key='option_chain'`).get();
      if (!ocRow) {
        return res.json({ recommendations: [], signals: [], confidence: 0, error: "No option chain data available" });
      }
      
      const ocData = JSON.parse(ocRow.value_json);
      if (!ocData?.rows || ocData.rows.length === 0) {
        return res.json({ recommendations: [], signals: [], confidence: 0, error: "No option chain rows available" });
      }
      
      // Filter by underlying and expiry if needed
      let latestCache = ocData.rows;
      if (underlying && ocData.underlying !== underlying) {
        return res.json({ recommendations: [], signals: [], confidence: 0, error: "Underlying mismatch" });
      }
      if (expiry && ocData.expiry !== expiry) {
        return res.json({ recommendations: [], signals: [], confidence: 0, error: "Expiry mismatch" });
      }

      const latestMinuteRow = db.prepare(
        `SELECT MAX(minute_ts) AS minute_ts
         FROM minute_meta
         WHERE underlying=? AND expiry=?`
      ).get(underlying, expiry);
      const latestMinuteTs = latestMinuteRow?.minute_ts ?? null;
      const vol5mMap = new Map();
      if (latestMinuteTs) {
        const volRows = db.prepare(
          `SELECT strike, side, SUM(volume) AS vol_5m
           FROM chain_min
           WHERE underlying=? AND expiry=? AND minute_ts BETWEEN ? AND ?
           GROUP BY strike, side`
        ).all(underlying, expiry, latestMinuteTs - 4 * 60000, latestMinuteTs);
        volRows.forEach(row => {
          vol5mMap.set(`${row.strike}_${row.side}`, Number(row.vol_5m || 0));
        });
      }

      // Get premium data for momentum analysis (with error handling)
      let premiumRows = [];
      try {
        premiumRows = db.prepare(`
          SELECT strike, side, ltp, ltp_pct_5m
          FROM premium_track
          WHERE underlying=? AND expiry=?
          ORDER BY minute_ts DESC
          LIMIT 100
        `).all(underlying, expiry);
      } catch (err) {
        console.log("premium_track table not found, skipping premium data");
      }

      // Get Vol/OI data (with error handling)
      let volOiRows = [];
      try {
        volOiRows = db.prepare(`
          SELECT strike, side, vol_to_oi, delta_oi
          FROM chain_min
          WHERE underlying=? AND expiry=?
          ORDER BY minute_ts DESC
          LIMIT 100
        `).all(underlying, expiry);
      } catch (err) {
        console.log("chain_min query failed, skipping vol/oi data");
      }

      // Get IV data (with error handling)
      let ivData = null;
      try {
        ivData = db.prepare(`
          SELECT iv_percentile, iv_skew, atm_call_iv, atm_put_iv
          FROM iv_aggregate
          WHERE underlying=? AND expiry=?
          ORDER BY minute_ts DESC
          LIMIT 1
        `).get(underlying, expiry);
      } catch (err) {
        console.log("iv_aggregate table not found, skipping IV data");
      }

      // Calculate max pain using correct formula: strike with minimum total buyer loss
      // Max Pain = strike where option buyers lose the most money at expiry
      // Loss = SUM(CE_OI * max(0, spot - strike)) + SUM(PE_OI * max(0, strike - spot))
      const strikes = [...new Set(latestCache.map(opt => opt.strike))].sort((a, b) => a - b);
      
      let maxPain = spot;
      let minLoss = Number.POSITIVE_INFINITY;
      
      for (const testStrike of strikes) {
        let totalLoss = 0;
        
        // Calculate loss for all options at this strike
        latestCache.forEach(opt => {
          const oi = opt.oi || 0;
          if (oi === 0) return;
          
          if (opt.side === 'CE') {
            // Call buyers lose premium if strike > testStrike, gain intrinsic value if testStrike > strike
            totalLoss += oi * Math.max(0, testStrike - opt.strike);
          } else if (opt.side === 'PE') {
            // Put buyers lose premium if testStrike > strike, gain intrinsic value if strike > testStrike
            totalLoss += oi * Math.max(0, opt.strike - testStrike);
          }
        });
        
        // Max Pain is the strike with minimum buyer loss (maximum seller profit)
        if (totalLoss < minLoss) {
          minLoss = totalLoss;
          maxPain = testStrike;
        }
      }

      // Calculate session timing score (9:30-10:30 AM and 2:00-3:30 PM = high volatility)
      const now = new Date();
      const hour = now.getHours();
      const minute = now.getMinutes();
      const timeScore = (
        (hour === 9 && minute >= 30) || (hour === 10 && minute <= 30) ||
        (hour === 14) || (hour === 15 && minute <= 30)
      ) ? 2 : 1;

      // Build strike scoring map
      const strikeScores = new Map();

      // Score each strike based on multiple factors
      latestCache.forEach(opt => {
        const key = `${opt.strike}_${opt.side}`;
        let score = 0;
        const signals = [];
        const vol5m = vol5mMap.get(key) ?? 0;
        const liquidityGate = evalLiquidityGate({
          underlying,
          ltp: opt.ltp,
          bid: opt.bid,
          ask: opt.ask,
          vol5m,
          oi: opt.oi,
          spot,
          strike: opt.strike,
          expiry
        });
        if (!liquidityGate.allowed) {
          return;
        }

        // 1. Premium momentum (0-2 points)
        const premiumData = premiumRows.find(p => p.strike === opt.strike && p.side === opt.side);
        if (premiumData?.ltp_pct_5m) {
          if (premiumData.ltp_pct_5m > 20) {
            score += 2;
            signals.push({ type: "premium", status: "strong", message: `Premium Change: +${premiumData.ltp_pct_5m.toFixed(1)}% (Strong momentum)` });
          } else if (premiumData.ltp_pct_5m > 10) {
            score += 1.5;
            signals.push({ type: "premium", status: "good", message: `Premium Change: +${premiumData.ltp_pct_5m.toFixed(1)}% (Good momentum)` });
          } else if (premiumData.ltp_pct_5m < -10) {
            score -= 1;
            signals.push({ type: "premium", status: "warning", message: `Premium Change: ${premiumData.ltp_pct_5m.toFixed(1)}% (Losing momentum)` });
          }
        }

        // 2. Vol/OI ratio (0-2 points)
        const volOiData = volOiRows.find(v => v.strike === opt.strike && v.side === opt.side);
        if (volOiData?.vol_to_oi) {
          if (volOiData.vol_to_oi > 3 && volOiData.delta_oi > 0) {
            score += 2;
            signals.push({ type: "voloi", status: "strong", message: `Vol/OI Ratio: ${volOiData.vol_to_oi.toFixed(1)} (Fresh positions)` });
          } else if (volOiData.vol_to_oi > 2 && volOiData.delta_oi > 0) {
            score += 1.5;
            signals.push({ type: "voloi", status: "good", message: `Vol/OI Ratio: ${volOiData.vol_to_oi.toFixed(1)} (Building positions)` });
          } else if (volOiData.vol_to_oi < 0.5) {
            score -= 1;
            signals.push({ type: "voloi", status: "warning", message: `Vol/OI Ratio: ${volOiData.vol_to_oi.toFixed(1)} (Position squaring)` });
          }
        }

        // 3. IV Percentile (0-2 points)
        if (ivData?.iv_percentile) {
          if (ivData.iv_percentile >= 20 && ivData.iv_percentile <= 50) {
            score += 2;
            signals.push({ type: "iv", status: "strong", message: `IV Percentile: ${ivData.iv_percentile.toFixed(0)}% (Good entry zone)` });
          } else if (ivData.iv_percentile > 80) {
            score -= 1;
            signals.push({ type: "iv", status: "warning", message: `IV Percentile: ${ivData.iv_percentile.toFixed(0)}% (Expensive options)` });
          } else {
            signals.push({ type: "iv", status: "neutral", message: `IV Percentile: ${ivData.iv_percentile.toFixed(0)}% (Moderate)` });
          }
        }

        // 4. Max Pain distance (0-1 point)
        const maxPainDist = Math.abs(opt.strike - maxPain);
        if (maxPainDist < 50) {
          signals.push({ type: "maxpain", status: "warning", message: `Max Pain: ${maxPainDist.toFixed(0)} points away (Strong pull)` });
        } else if (maxPainDist < 100) {
          score += 0.5;
          signals.push({ type: "maxpain", status: "neutral", message: `Max Pain: ${maxPainDist.toFixed(0)} points away (Moderate pull)` });
        } else {
          score += 1;
          signals.push({ type: "maxpain", status: "good", message: `Max Pain: ${maxPainDist.toFixed(0)} points away (Weak pull)` });
        }

        // 5. Smart Money flow (delta OI analysis) (0-1 point)
        if (volOiData?.delta_oi) {
          if (volOiData.delta_oi > 0 && opt.oi > 100000) {
            score += 1;
            signals.push({ type: "flow", status: "strong", message: `Smart Money: Buying ${opt.side === "CE" ? "Calls" : "Puts"} (Institutional flow)` });
          } else if (volOiData.delta_oi < 0) {
            signals.push({ type: "flow", status: "neutral", message: `Smart Money: Selling ${opt.side === "CE" ? "Calls" : "Puts"} (Unwinding)` });
          }
        }

        // 6. Wall Strength (OI concentration) (0-1 point)
        const totalOi = latestCache.reduce((sum, o) => sum + (o.oi || 0), 0);
        const oiShare = totalOi > 0 ? (opt.oi / totalOi) * 100 : 0;
        if (oiShare > 5) {
          score -= 0.5;
          signals.push({ type: "wall", status: "warning", message: `Wall Strength: Strong resistance (${oiShare.toFixed(1)}% OI)` });
        } else if (oiShare < 2) {
          score += 1;
          signals.push({ type: "wall", status: "good", message: `Wall Strength: Weak resistance (Breakout likely)` });
        } else {
          signals.push({ type: "wall", status: "neutral", message: `Wall Strength: Moderate resistance` });
        }

        // 7. Session timing
        score += timeScore;
        if (timeScore === 2) {
          signals.push({ type: "timing", status: "strong", message: `Session: ${hour}:${minute.toString().padStart(2, '0')} (High volatility window)` });
        } else {
          signals.push({ type: "timing", status: "neutral", message: `Session: ${hour}:${minute.toString().padStart(2, '0')} (Moderate volatility)` });
        }

        // 8. ATM proximity bonus (0-1 point)
        const atmDist = Math.abs(opt.strike - spot);
        if (atmDist < 100) {
          score += 1;
        } else if (atmDist < 200) {
          score += 0.5;
        }

        strikeScores.set(key, {
          strike: opt.strike,
          side: opt.side,
          ltp: opt.ltp,
          oi: opt.oi,
          volume: opt.volume,
          iv: opt.iv,
          score: Math.max(0, Math.min(10, score)),
          signals
        });
      });

      // Get top 3 recommendations
      const sortedStrikes = Array.from(strikeScores.values())
        .sort((a, b) => b.score - a.score)
        .slice(0, 3);

      const responseTimestamp = Date.now();

      const latestMeta = db.prepare(`
        SELECT minute_ts, strike_step
        FROM minute_meta
        WHERE underlying = ? AND expiry = ?
        ORDER BY minute_ts DESC LIMIT 1
      `).get(underlying, expiry);
      const wallContext = loadWallContext(db, { underlying, expiry, minute_ts: latestMeta?.minute_ts });
      const strikeStep = Number(latestMeta?.strike_step) || 1;
      const optionConfig = config?.OPTION_BUYER || {};

      // Calculate trade parameters for each recommendation
      const recommendations = sortedStrikes.map(strike => {
        const entry = strike.ltp;
        const stopLossValue = calculateDynamicStopLoss({
          entry,
          side: strike.side,
          strike: strike.strike,
          strikeStep,
          baseStopLossPct: optionConfig.BASE_STOP_LOSS_PCT,
          minStopLossPct: optionConfig.MIN_STOP_LOSS_PCT,
          wallStepTightenPct: optionConfig.WALL_STEP_TIGHTEN_PCT,
          wallDistanceMaxSteps: optionConfig.WALL_DISTANCE_MAX_STEPS,
          supportWalls: wallContext.supportWalls,
          resistanceWalls: wallContext.resistanceWalls
        });
        const stopLoss = Number.isFinite(stopLossValue) ? stopLossValue : entry * 0.65;
        const target = entry + (entry >= 50 ? 25 : 20); // 20-25 points target based on premium
        const risk = entry - stopLoss;
        const reward = target - entry;
        const rrRatio = risk > 0 ? reward / risk : 0;

        const confidence = strike.score >= 7 ? "HIGH" : strike.score >= 5 ? "MODERATE" : "LOW";
        const action = strike.side === "CE" ? "BUY CALL" : "BUY PUT";

        return {
          action: `${action} @ ${strike.strike} STRIKE`,
          strike: strike.strike,
          side: strike.side,
          entry: Math.round(entry * 100) / 100,
          target: Math.round(target * 100) / 100,
          stopLoss: Math.round(stopLoss * 100) / 100,
          rrRatio: rrRatio.toFixed(1),
          confidence,
          score: strike.score.toFixed(1),
          signals: strike.signals,
          oi: strike.oi,
          volume: strike.volume,
          iv: strike.iv,
          triggeredAt: responseTimestamp
        };
      });

      // Overall confidence (average of top 3 scores)
      const overallConfidence = recommendations.length > 0
        ? recommendations.reduce((sum, r) => sum + parseFloat(r.score), 0) / recommendations.length
        : 0;

      res.json({
        recommendations,
        overallConfidence: overallConfidence.toFixed(1),
        timestamp: responseTimestamp,
        spot,
        maxPain
      });
    } catch (err) {
      console.error("Error in combined signals:", err);
      res.json({ recommendations: [], signals: [], confidence: 0, error: err.message });
    }
  });

  r.get("/v1/reversal/all-signals", (req, res) => {
    const summary = getSummary();
    const underlying = String(req.query.underlying || summary?.underlying || "");
    const expiry = String(req.query.expiry || summary?.expiry || "");
    const summarySpot = Number(summary?.spot_ws ?? summary?.spot_chain);

    try {
      // Get latest option chain data from JSON
      const ocRow = db.prepare(`SELECT value_json FROM latest_cache WHERE key='option_chain'`).get();
      if (!ocRow) {
        return res.json({ error: "No option chain data available", combinedReversalScore: 0, reversalConfidence: "LOW", reversalSignals: [] });
      }
      
      const ocData = JSON.parse(ocRow.value_json);
      if (!ocData?.rows || ocData.rows.length === 0) {
        return res.json({ error: "No option chain rows available", combinedReversalScore: 0, reversalConfidence: "LOW", reversalSignals: [] });
      }
      
      // Filter by underlying and expiry if needed
      let latestCache = ocData.rows;
      if (underlying && ocData.underlying !== underlying) {
        return res.json({ error: "Underlying mismatch", combinedReversalScore: 0, reversalConfidence: "LOW", reversalSignals: [] });
      }
      if (expiry && ocData.expiry !== expiry) {
        return res.json({ error: "Expiry mismatch", combinedReversalScore: 0, reversalConfidence: "LOW", reversalSignals: [] });
      }

      const ocSpot = Number(ocData?.spot);
      let spot = Number.isFinite(summarySpot) ? summarySpot : (Number.isFinite(ocSpot) ? ocSpot : 0);
      if (!Number.isFinite(spot) || spot <= 0) {
        const spotRow = db.prepare(
          "SELECT spot FROM minute_meta WHERE underlying=? AND expiry=? ORDER BY minute_ts DESC LIMIT 1"
        ).get(underlying, expiry);
        if (Number.isFinite(spotRow?.spot)) spot = spotRow.spot;
      }

      const latestMinuteRow = db.prepare(
        "SELECT minute_ts FROM minute_meta WHERE underlying=? AND expiry=? ORDER BY minute_ts DESC LIMIT 1"
      ).get(underlying, expiry);
      const latestMinuteTs = latestMinuteRow?.minute_ts ?? null;
      const deltaOiRows = latestMinuteTs ? db.prepare(
        `SELECT strike, side, delta_oi, delta_oi_sum5
         FROM chain_min
         WHERE underlying=? AND expiry=? AND minute_ts=?`
      ).all(underlying, expiry, latestMinuteTs) : [];
      const deltaOiByStrikeSide = new Map();
      deltaOiRows.forEach(row => {
        const strike = Number(row.strike);
        const side = String(row.side || "");
        const deltaOiValue = Number.isFinite(row.delta_oi_sum5) ? row.delta_oi_sum5 : row.delta_oi;
        if (!Number.isFinite(strike) || !side) return;
        deltaOiByStrikeSide.set(`${strike}_${side}`, Number.isFinite(deltaOiValue) ? deltaOiValue : 0);
      });

      // Get historical data for OI buildup analysis (last 5 minutes)
      const fiveMinAgo = Date.now() - 5 * 60 * 1000;
      const historicalOi = db.prepare(`
        SELECT strike, side, oi, minute_ts
        FROM chain_min
        WHERE underlying=? AND expiry=? AND minute_ts >= ?
        ORDER BY minute_ts ASC
      `).all(underlying, expiry, fiveMinAgo);

      // Get spot price history for price change calculation
      const spotHistory = db.prepare(`
        SELECT spot, minute_ts
        FROM minute_meta
        WHERE underlying=? AND expiry=? AND minute_ts >= ?
        ORDER BY minute_ts ASC
      `).all(underlying, expiry, fiveMinAgo);

      const oldSpot = spotHistory.length > 0 ? spotHistory[0].spot : spot;
      const priceChange = spot - oldSpot;

      // 1. OI BUILDUP MATRIX
      const oiMatrix = { longBuildup: [], shortBuildup: [], longUnwinding: [], shortUnwinding: [] };
      
      latestCache.forEach(opt => {
        const historical = historicalOi.find(h => h.strike === opt.strike && h.side === opt.side);
        if (!historical) return;
        
        const oiChange = opt.oi - historical.oi;
        const oiChangePct = historical.oi > 0 ? (oiChange / historical.oi) * 100 : 0;
        
        if (Math.abs(oiChangePct) < 2) return; // Filter noise
        
        const item = {
          strike: opt.strike,
          side: opt.side,
          oiChange,
          oiChangePct: oiChangePct.toFixed(1),
          ltp: opt.ltp
        };
        
        // Classify into quadrants
        if (opt.side === "CE") {
          if (oiChange > 0 && priceChange > 0) {
            oiMatrix.longBuildup.push({ ...item, signal: "BULLISH", strength: oiChange > 500000 ? "STRONG" : "MODERATE" });
          } else if (oiChange < 0 && priceChange < 0) {
            oiMatrix.longUnwinding.push({ ...item, signal: "BEARISH", strength: Math.abs(oiChange) > 500000 ? "STRONG" : "MODERATE" });
          }
        } else if (opt.side === "PE") {
          if (oiChange > 0 && priceChange < 0) {
            oiMatrix.shortBuildup.push({ ...item, signal: "BEARISH", strength: oiChange > 500000 ? "STRONG" : "MODERATE" });
          } else if (oiChange < 0 && priceChange > 0) {
            oiMatrix.shortUnwinding.push({ ...item, signal: "BULLISH", strength: Math.abs(oiChange) > 500000 ? "STRONG" : "MODERATE" });
          }
        }
      });

      // Sort by OI change magnitude
      Object.keys(oiMatrix).forEach(key => {
        oiMatrix[key].sort((a, b) => Math.abs(b.oiChange) - Math.abs(a.oiChange));
        oiMatrix[key] = oiMatrix[key].slice(0, 5); // Top 5 per quadrant
      });

      // 2. GAMMA SQUEEZE DETECTOR
      const gammaExposure = latestCache.map(opt => {
        const gamma = Number(opt.gamma);
        const oi = Number(opt.oi);
        return {
          strike: opt.strike,
          side: opt.side,
          gamma,
          oi,
          gammaExposure: Number.isFinite(gamma) && Number.isFinite(oi) ? gamma * oi : null
        };
      });

      // Group by strike and sum gamma exposure
      const gammaByStrike = {};
      let gammaEntries = 0;
      gammaExposure.forEach(g => {
        if (!Number.isFinite(g.gammaExposure)) return;
        if (!gammaByStrike[g.strike]) gammaByStrike[g.strike] = 0;
        gammaByStrike[g.strike] += g.gammaExposure;
        gammaEntries += 1;
      });

      const gammaStrikeKeys = Object.keys(gammaByStrike);
      const hasGammaData = gammaEntries > 0 && gammaStrikeKeys.length > 0;
      let gammaSqueezeSignal = null;
      if (!hasGammaData || !Number.isFinite(spot) || spot <= 0) {
        gammaSqueezeSignal = {
          maxGammaStrike: null,
          maxGammaValue: "0.00",
          currentSpot: Number.isFinite(spot) ? spot : 0,
          distance: "0.0",
          squeezeActive: false,
          squeezeDirection: "NEUTRAL",
          squeezeProbability: "0",
          expectedMove: "0",
          recommendation: hasGammaData ? "Spot data unavailable" : "Gamma data unavailable"
        };
      } else {
        const maxGammaStrike = gammaStrikeKeys.reduce((max, strike) =>
          Math.abs(gammaByStrike[strike]) > Math.abs(gammaByStrike[max]) ? strike : max
        , gammaStrikeKeys[0]);

        const maxGammaValue = gammaByStrike[maxGammaStrike] || 0;
        const maxGammaStrikeNum = parseFloat(maxGammaStrike);
        const distanceToMaxGamma = Math.abs(spot - maxGammaStrikeNum);
        const squeezeActive = distanceToMaxGamma < 20;
        const squeezeDirection = spot < maxGammaStrikeNum ? "UP" : "DOWN";
        const squeezeProbability = squeezeActive ? Math.max(70, 100 - distanceToMaxGamma * 2) : 0;

        gammaSqueezeSignal = {
          maxGammaStrike: maxGammaStrikeNum,
          maxGammaValue: maxGammaValue.toFixed(2),
          currentSpot: spot,
          distance: distanceToMaxGamma.toFixed(1),
          squeezeActive,
          squeezeDirection,
          squeezeProbability: squeezeProbability.toFixed(0),
          expectedMove: squeezeActive ? distanceToMaxGamma.toFixed(0) : 0,
          recommendation: squeezeActive ? `BUY ${squeezeDirection === "UP" ? "CALL" : "PUT"} @ ${maxGammaStrike}` : "No squeeze detected"
        };
      }
      const squeezeActive = Boolean(gammaSqueezeSignal.squeezeActive);
      const squeezeProbability = Number(gammaSqueezeSignal.squeezeProbability);
      const squeezeDirection = String(gammaSqueezeSignal.squeezeDirection || "NEUTRAL");

      // 3. DELTA-WEIGHTED OI HEATMAP
      const deltaOiHeatmap = latestCache.map(opt => {
        const spotBase = Number.isFinite(spot) && spot > 0 ? spot : opt.strike;
        const delta = Math.abs(opt.strike - spotBase) / spotBase; // Normalized distance
        const weight = 1 / (1 + delta * 10); // Closer strikes get higher weight
        const deltaOi = deltaOiByStrikeSide.get(`${opt.strike}_${opt.side}`) ?? 0;
        const deltaWeightedOi = deltaOi * weight;
        
        return {
          strike: opt.strike,
          side: opt.side,
          deltaOi,
          deltaWeightedOi: deltaWeightedOi.toFixed(0),
          ltp: opt.ltp,
          oi: opt.oi,
          volume: opt.volume
        };
      });

      // Group by strike and calculate net delta OI
      const netDeltaOi = {};
      deltaOiHeatmap.forEach(item => {
        if (!netDeltaOi[item.strike]) netDeltaOi[item.strike] = { call: 0, put: 0, net: 0 };
        if (item.side === "CE") {
          netDeltaOi[item.strike].call = item.deltaOi;
        } else {
          netDeltaOi[item.strike].put = item.deltaOi;
        }
        netDeltaOi[item.strike].net = netDeltaOi[item.strike].call - netDeltaOi[item.strike].put;
      });

      const deltaOiSignals = Object.keys(netDeltaOi)
        .map(strike => ({
          strike: parseFloat(strike),
          callDeltaOi: netDeltaOi[strike].call,
          putDeltaOi: netDeltaOi[strike].put,
          netDeltaOi: netDeltaOi[strike].net,
          signal: netDeltaOi[strike].net > 5000000 ? "STRONG_BUY" : netDeltaOi[strike].net > 2000000 ? "BUY" : netDeltaOi[strike].net < -5000000 ? "STRONG_SELL" : netDeltaOi[strike].net < -2000000 ? "SELL" : "NEUTRAL"
        }))
        .filter(s => s.signal !== "NEUTRAL")
        .sort((a, b) => Math.abs(b.netDeltaOi) - Math.abs(a.netDeltaOi))
        .slice(0, 10);

      // 4. PCR DIVERGENCE INDICATOR
      const totalCallOi = latestCache.filter(o => o.side === "CE").reduce((sum, o) => sum + o.oi, 0);
      const totalPutOi = latestCache.filter(o => o.side === "PE").reduce((sum, o) => sum + o.oi, 0);
      const currentPcr = totalCallOi > 0 ? totalPutOi / totalCallOi : 0;

      // PCR trend analysis (simplified since we don't have historical PCR data)
      // In a production system, you would store PCR history in a separate table
      const pcrTrend = currentPcr < 0.70 ? "DECREASING" : currentPcr > 0.90 ? "INCREASING" : "STABLE";

      const pcrExtreme = currentPcr < 0.50 ? "EXTREMELY_BULLISH" : currentPcr > 1.20 ? "EXTREMELY_BEARISH" : "NEUTRAL";
      const pcrReversalSignal = currentPcr < 0.50 ? "BUY_PUTS" : currentPcr > 1.20 ? "BUY_CALLS" : "NO_SIGNAL";
      const pcrReversalProbability = currentPcr < 0.50 ? Math.min(95, (0.50 - currentPcr) * 200) : currentPcr > 1.20 ? Math.min(95, (currentPcr - 1.20) * 200) : 0;

      const pcrDivergenceSignal = {
        currentPcr: currentPcr.toFixed(2),
        trend: pcrTrend,
        extreme: pcrExtreme,
        reversalSignal: pcrReversalSignal,
        reversalProbability: pcrReversalProbability.toFixed(0)
      };

      // 5. IV RANK REVERSAL ZONES (with error handling)
      let ivData = null;
      try {
        ivData = db.prepare(`
          SELECT iv_percentile, iv_rank, atm_call_iv, atm_put_iv, minute_ts
          FROM iv_aggregate
          WHERE underlying=? AND expiry=?
          ORDER BY minute_ts DESC
          LIMIT 1
        `).get(underlying, expiry);
      } catch (err) {
        console.log("iv_aggregate table not found in reversal signals, skipping IV data");
      }

      const ivRankSignal = ivData ? {
        ivPercentile: ivData.iv_percentile,
        ivRank: ivData.iv_rank,
        atmCallIv: ivData.atm_call_iv,
        atmPutIv: ivData.atm_put_iv,
        zone: ivData.iv_percentile < 20 ? "BUY_ZONE" : ivData.iv_percentile > 80 ? "SELL_ZONE" : "NEUTRAL_ZONE",
        signal: ivData.iv_percentile < 20 ? "BUY_OPTIONS" : ivData.iv_percentile > 80 ? "AVOID_BUYING" : "MODERATE",
        expansionProbability: ivData.iv_percentile < 20 ? 85 : ivData.iv_percentile > 80 ? 85 : 50,
        expectedIvMove: ivData.iv_percentile < 20 ? `+${(42 - ivData.iv_percentile).toFixed(0)}%` : ivData.iv_percentile > 80 ? `-${(ivData.iv_percentile - 42).toFixed(0)}%` : "0%"
      } : null;

      // COMBINED REVERSAL SCORE
      let reversalScore = 0;
      const reversalSignals = [];

      // OI Matrix contribution
      if (oiMatrix.longBuildup.length > 0 && oiMatrix.longBuildup[0].strength === "STRONG") {
        reversalScore += 2;
        reversalSignals.push("Strong Long Buildup (Bullish)");
      }
      if (oiMatrix.shortBuildup.length > 0 && oiMatrix.shortBuildup[0].strength === "STRONG") {
        reversalScore += 2;
        reversalSignals.push("Strong Short Buildup (Bearish)");
      }

      // Gamma squeeze contribution
      if (squeezeActive && squeezeProbability > 80) {
        reversalScore += 3;
        reversalSignals.push(`Gamma Squeeze ${squeezeDirection} (${squeezeProbability}% prob)`);
      }

      // Delta OI contribution
      if (deltaOiSignals.length > 0 && deltaOiSignals[0].signal.includes("STRONG")) {
        reversalScore += 2;
        reversalSignals.push(`Strong Institutional Flow (${deltaOiSignals[0].signal})`);
      }

      // PCR contribution
      if (pcrReversalProbability > 70) {
        reversalScore += 2;
        reversalSignals.push(`PCR Extreme (${pcrExtreme})`);
      }

      // IV Rank contribution
      if (ivRankSignal && ivRankSignal.expansionProbability > 80) {
        reversalScore += 1;
        reversalSignals.push(`IV ${ivRankSignal.zone}`);
      }

      const combinedReversalScore = Math.min(10, reversalScore);
      const reversalConfidence = combinedReversalScore >= 7 ? "HIGH" : combinedReversalScore >= 5 ? "MODERATE" : "LOW";

      res.json({
        oiMatrix,
        gammaSqueezeSignal,
        deltaOiSignals,
        pcrDivergenceSignal,
        ivRankSignal,
        combinedReversalScore,
        reversalConfidence,
        reversalSignals,
        spot,
        timestamp: Date.now()
      });
    } catch (err) {
      console.error("Error in reversal signals:", err);
      res.json({ error: err.message, signals: [] });
    }
  });

  r.get("/v1/buyer/iv-percentile", (req, res) => {
    const summary = getSummary();
    const underlying = String(req.query.underlying || summary?.underlying || "");
    const expiry = String(req.query.expiry || summary?.expiry || "");
    const limit = Math.max(1, Math.min(500, Number(req.query.limit || 100)));

    const aggRows = db.prepare(`
      SELECT minute_ts, atm_call_iv, atm_put_iv, iv_skew, avg_call_iv, avg_put_iv, iv_percentile, iv_rank
      FROM iv_aggregate
      WHERE underlying=? AND expiry=?
      ORDER BY minute_ts DESC
      LIMIT ?
    `).all(underlying, expiry, limit);

    if (!aggRows.length) {
      return res.json({ history: [], current: null, signals: [] });
    }

    const current = aggRows[0];
    const history = aggRows.reverse();

    // Generate IV-based signals
    const signals = [];
    
    // IV Expansion signal (good time to buy)
    if (current.iv_percentile >= 20 && current.iv_percentile <= 50) {
      signals.push({
        type: "IV_EXPANSION_ZONE",
        message: "IV in favorable range for option buying",
        strength: "STRONG",
        iv_percentile: current.iv_percentile
      });
    }

    // IV Too High warning
    if (current.iv_percentile > 80) {
      signals.push({
        type: "IV_TOO_HIGH",
        message: "IV at extreme levels, options expensive",
        strength: "WARNING",
        iv_percentile: current.iv_percentile
      });
    }

    // IV Skew signal
    if (current.iv_skew && Math.abs(current.iv_skew) > 5) {
      signals.push({
        type: current.iv_skew > 0 ? "PUT_IV_HIGHER" : "CALL_IV_HIGHER",
        message: current.iv_skew > 0 ? "Market expects downside, consider Puts" : "Market expects upside, consider Calls",
        strength: "MODERATE",
        iv_skew: current.iv_skew
      });
    }

    res.json({
      history,
      current: {
        ts_ms: current.minute_ts,
        atm_call_iv: current.atm_call_iv,
        atm_put_iv: current.atm_put_iv,
        iv_skew: current.iv_skew,
        avg_call_iv: current.avg_call_iv,
        avg_put_iv: current.avg_put_iv,
        iv_percentile: current.iv_percentile,
        iv_rank: current.iv_rank
      },
      signals
    });
  });

  r.get("/v1/backtest", async (req, res) => {
    const underlying = String(req.query.underlying || req.query.symbol || "");
    const expiry = String(req.query.expiry || "");
    const strategy = String(req.query.strategy || "reversal");
    const startTs = parseTimestamp(req.query.start ?? req.query.start_ts ?? null);
    const endTs = parseTimestamp(req.query.end ?? req.query.end_ts ?? null);
    const baseDir = req.query.baseDir ? String(req.query.baseDir) : undefined;
    const rawWindow = req.query.atmWindow ?? null;
    const parsedWindow = rawWindow == null ? null : Number(rawWindow);
    const atmWindow = Number.isFinite(parsedWindow) ? parsedWindow : undefined;

    if (!underlying || !expiry) {
      return res.status(400).json({ error: "Missing required params: underlying, expiry" });
    }

    try {
      const result = await runBacktest({
        underlying,
        expiry,
        strategy,
        startTs,
        endTs,
        baseDir,
        atmWindow
      });
      return res.json(result);
    } catch (err) {
      return res.status(500).json({ error: String(err?.message || err) });
    }
  });

  // Signal Tracking Endpoints
  
  r.get("/v1/signals/active", (req, res) => {
    try {
      const activeSignals = signalTracker.getActiveSignals();
      res.json({ signals: activeSignals });
    } catch (err) {
      console.error("Error fetching active signals:", err);
      res.json({ signals: [] });
    }
  });

  r.get("/v1/signals/history", (req, res) => {
    try {
      const limit = parseInt(req.query.limit) || 50;
      const history = signalTracker.getSignalHistory(limit);
      res.json({ history });
    } catch (err) {
      console.error("Error fetching signal history:", err);
      res.json({ history: [] });
    }
  });

  r.get("/v1/signals/performance", (req, res) => {
    try {
      const days = parseInt(req.query.days) || 7;
      const metrics = signalTracker.getPerformanceMetrics(days);
      res.json({ metrics });
    } catch (err) {
      console.error("Error fetching performance metrics:", err);
      res.json({ metrics: [] });
    }
  });

  r.post("/v1/signals/monitor", (req, res) => {
    try {
      // Get latest option chain for monitoring
      const ocRow = db.prepare(`SELECT value_json FROM latest_cache WHERE key='option_chain'`).get();
      if (!ocRow) {
        return res.json({ ok: false, error: "No option chain data" });
      }
      
      const ocData = JSON.parse(ocRow.value_json);
      signalTracker.monitorActiveSignals(ocData.rows || []);
      
      res.json({ ok: true, monitored: true });
    } catch (err) {
      console.error("Error monitoring signals:", err);
      res.json({ ok: false, error: err.message });
    }
  });

  // Add P0 Extended Features routes
  addP0Routes(r, db);

  return r;
}

function loadWallContext(db, { underlying, expiry, minute_ts }) {
  if (!minute_ts) return { supportWalls: [], resistanceWalls: [] };
  const latestWallMinute = db.prepare(`
    SELECT MAX(minute_ts) AS minute_ts
    FROM wall_state_min
    WHERE underlying = ? AND expiry = ? AND minute_ts <= ?
  `).get(underlying, expiry, minute_ts);

  if (!latestWallMinute?.minute_ts) {
    return { supportWalls: [], resistanceWalls: [] };
  }

  const wallRows = db.prepare(`
    SELECT strike, side
    FROM wall_state_min
    WHERE underlying = ? AND expiry = ? AND minute_ts = ?
      AND class IN ('STRONG', 'HOLD')
  `).all(underlying, expiry, latestWallMinute.minute_ts);

  const supportWalls = wallRows
    .filter(row => row.side === "PE")
    .map(row => Number(row.strike))
    .filter(Number.isFinite)
    .sort((a, b) => a - b);

  const resistanceWalls = wallRows
    .filter(row => row.side === "CE")
    .map(row => Number(row.strike))
    .filter(Number.isFinite)
    .sort((a, b) => a - b);

  return { supportWalls, resistanceWalls };
}

function safeJson(s) { try { return JSON.parse(s); } catch { return null; } }

function clampInt(value, min, max) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return min;
  return Math.max(min, Math.min(max, Math.trunc(parsed)));
}

function parseBucketSeconds(value) {
  if (!value) return null;
  const raw = String(value).trim();
  if (/^\d+m$/i.test(raw)) {
    return Number(raw.slice(0, -1)) * 60;
  }
  if (/^\d+$/.test(raw)) {
    return Number(raw);
  }
  return null;
}

function loadMinuteMeta({ db, underlying, expiry, limit = 360 }) {
  if (!underlying || !expiry) return [];
  return db.prepare(
    "SELECT minute_ts, atm_strike, strike_step FROM minute_meta WHERE underlying=? AND expiry=? ORDER BY minute_ts DESC LIMIT ?"
  ).all(underlying, expiry, limit).reverse();
}

function computeMinuteTotals({ db, underlying, expiry, window, minuteRows }) {
  const totals = [];
  const stmt = db.prepare(
    `SELECT SUM(oi) AS total_oi
     FROM chain_min
     WHERE minute_ts=? AND underlying=? AND expiry=? AND strike BETWEEN ? AND ? AND side=?`
  );
  minuteRows.forEach(row => {
    const fromStrike = row.atm_strike - window * row.strike_step;
    const toStrike = row.atm_strike + window * row.strike_step;
    const call = stmt.get(row.minute_ts, underlying, expiry, fromStrike, toStrike, "CE")?.total_oi ?? 0;
    const put = stmt.get(row.minute_ts, underlying, expiry, fromStrike, toStrike, "PE")?.total_oi ?? 0;
    totals.push({
      minute_ts: row.minute_ts,
      totalCallOI: Number(call) || 0,
      totalPutOI: Number(put) || 0
    });
  });
  return totals;
}

function computeOptionChainTotals({ payload, window }) {
  const meta = payload?.meta ?? payload ?? null;
  const rows = payload?.rows ?? [];
  if (!rows.length) return null;
  const hasRange = Number.isFinite(meta?.atm_strike) && Number.isFinite(meta?.strike_step);
  const fromStrike = hasRange ? meta.atm_strike - window * meta.strike_step : null;
  const toStrike = hasRange ? meta.atm_strike + window * meta.strike_step : null;
  let totalCallOI = 0;
  let totalPutOI = 0;
  rows.forEach(row => {
    const strike = Number(row.strike ?? row.strike_price ?? row.strikePrice);
    if (hasRange && Number.isFinite(strike)) {
      if (strike < fromStrike || strike > toStrike) return;
    }
    const side = row.side ?? row.option_type ?? row.type;
    const oi = Number(row.oi ?? row.open_interest ?? row.openInterest);
    if (!Number.isFinite(oi)) return;
    if (side === "CE") totalCallOI += oi;
    if (side === "PE") totalPutOI += oi;
  });
  return {
    minute_ts: meta?.ts_ms ?? meta?.minute_ts ?? Date.now(),
    totalCallOI,
    totalPutOI
  };
}

function computeNetFlows(totalsByMinute, latestMinuteTs, windows) {
  const lookup = new Map(totalsByMinute.map(row => [row.minute_ts, row]));
  const latest = latestMinuteTs != null ? lookup.get(latestMinuteTs) : null;
  const out = {};
  windows.forEach(windowMin => {
    const key = `${windowMin}m`;
    if (!latest) {
      out[key] = null;
      return;
    }
    const prev = lookup.get(latest.minute_ts - windowMin * 60000);
    if (!prev) {
      out[key] = null;
      return;
    }
    const dCall = latest.totalCallOI - prev.totalCallOI;
    const dPut = latest.totalPutOI - prev.totalPutOI;
    out[key] = dPut - dCall;
  });
  return out;
}

function buildBuckets({ totalsByMinute, bucketMs }) {
  if (!totalsByMinute.length) return [];
  const lookup = new Map(totalsByMinute.map(row => [row.minute_ts, row]));
  const buckets = [];
  totalsByMinute.forEach(row => {
    const bucketEnd = Math.floor(row.minute_ts / bucketMs) * bucketMs;
    if (bucketEnd !== row.minute_ts) return;
    const prev = lookup.get(bucketEnd - bucketMs);
    if (!prev) {
      // If no previous bucket exists, create a bucket with current values and zero deltas
      buckets.push({
        ts_ms: row.minute_ts,
        callOI: row.totalCallOI,
        putOI: row.totalPutOI,
        dCall: 0,
        dPut: 0,
        net: 0
      });
      return;
    }
    const dCall = row.totalCallOI - prev.totalCallOI;
    const dPut = row.totalPutOI - prev.totalPutOI;
    buckets.push({
      ts_ms: row.minute_ts,
      callOI: row.totalCallOI,
      putOI: row.totalPutOI,
      dCall,
      dPut,
      net: dPut - dCall
    });
  });
  return buckets;
}

function parseTimestamp(value) {
  if (value == null || value === "") return null;
  const asNumber = Number(value);
  if (Number.isFinite(asNumber)) return asNumber;
  const parsed = Date.parse(String(value));
  return Number.isFinite(parsed) ? parsed : null;
}