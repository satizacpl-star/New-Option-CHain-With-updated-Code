import express from "express";
import { DhanDepthWorker } from "../dhanDepthWs.js";

export function makeDepthRouter({ config, sseChannel, db }) {
  const r = express.Router();
  r.use(express.json({ limit: "256kb" }));
  const depthDb = db || null;

  let depthWorker = null;
  const depthState = {
    bids: [],
    asks: [],
    securityId: null,
    ts: null,
    level: 20,
    exchangeSegment: null
  };

  if (depthDb) {
    depthDb.exec(`
      CREATE TABLE IF NOT EXISTS market_depth_snapshot(
        ts INTEGER NOT NULL,
        underlying TEXT NOT NULL,
        exchange_segment TEXT,
        security_id TEXT,
        bid_depth INTEGER NOT NULL,
        ask_depth INTEGER NOT NULL,
        depth_imbalance REAL NOT NULL,
        PRIMARY KEY(ts, underlying, security_id)
      );
      CREATE INDEX IF NOT EXISTS idx_depth_snapshot_lookup ON market_depth_snapshot(underlying, ts DESC);
    `);
  }

  const depthInsertStmt = depthDb?.prepare(`
    INSERT OR REPLACE INTO market_depth_snapshot
    (ts, underlying, exchange_segment, security_id, bid_depth, ask_depth, depth_imbalance)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);

  function ensureWorker(level) {
    if (!depthWorker || depthState.level !== level) {
      if (depthWorker) depthWorker.disconnect();
      depthState.level = level;
      depthWorker = new DhanDepthWorker({
        token: config.accessToken,
        clientId: config.clientId,
        level
      });
      depthWorker.onData = (payload) => {
        if (payload.side === "bid") depthState.bids = payload.data;
        if (payload.side === "ask") depthState.asks = payload.data;
        depthState.securityId = payload.securityId;
        depthState.ts = payload.ts;
        if (depthInsertStmt) {
          const summary = summarizeDepth(depthState.bids, depthState.asks);
          depthInsertStmt.run(
            payload.ts,
            config.underlying || "",
            depthState.exchangeSegment,
            String(payload.securityId || ""),
            summary.bidDepth,
            summary.askDepth,
            summary.depthImbalance
          );
        }
        sseChannel.sseBroadcast("depth", payload);
      };
      depthWorker.connect();
    }
    return depthWorker;
  }

  r.post("/subscribe", (req, res) => {
    const { exchangeSegment, securityId, level } = req.body || {};
    if (!exchangeSegment || !securityId) {
      return res.status(400).json({ ok: false, error: "Missing exchangeSegment or securityId" });
    }

    const parsedLevel = Number(level || 20);
    if (![20, 200].includes(parsedLevel)) {
      return res.status(400).json({ ok: false, error: "level must be 20 or 200" });
    }

    try {
      const worker = ensureWorker(parsedLevel);
      depthState.exchangeSegment = exchangeSegment;
      worker.subscribe({ exchangeSegment, securityId });
      return res.json({ ok: true, message: `Subscribed to ${securityId}`, level: parsedLevel });
    } catch (err) {
      return res.status(500).json({ ok: false, error: String(err?.message || err) });
    }
  });

  r.get("/state", (req, res) => {
    res.json({
      ok: true,
      securityId: depthState.securityId,
      exchangeSegment: depthState.exchangeSegment,
      level: depthState.level,
      ts: depthState.ts,
      bids: depthState.bids,
      asks: depthState.asks
    });
  });

  return r;
}

function summarizeDepth(bids, asks) {
  const bidDepth = Array.isArray(bids)
    ? bids.reduce((sum, row) => sum + (Number(row?.quantity) || 0), 0)
    : 0;
  const askDepth = Array.isArray(asks)
    ? asks.reduce((sum, row) => sum + (Number(row?.quantity) || 0), 0)
    : 0;
  const total = bidDepth + askDepth;
  const depthImbalance = total > 0 ? (bidDepth - askDepth) / total : 0;
  return {
    bidDepth,
    askDepth,
    depthImbalance
  };
}
