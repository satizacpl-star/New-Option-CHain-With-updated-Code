import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { makeApiRouter } from "../routes/api.js";
import { makeDepthRouter } from "../routes/depth.js";

export function startServer({ db, sseChannel, poller, config }) {
  const app = express();
  const { port, underlying, pollSec } = config;

  app.use(express.json({ limit: "1mb" }));
  const publicDir = fileURLToPath(new URL("../ui/public", import.meta.url));
  const vendorDir = fileURLToPath(new URL("../../node_modules/echarts/dist", import.meta.url));

  // --- NEW DEBUG ROUTE START ---
  app.get("/api/instruments/:segment", async (req, res) => {
    try {
      const segment = req.params.segment.toUpperCase();
      const data = await poller.dhan.getInstruments(segment);
      
      // FIX: Set Content-Type to text/plain so browser displays CSV correctly
      res.setHeader("Content-Type", "text/plain"); 
      res.send(data);
    } catch (err) {
      res.status(500).json({ error: err.message, stack: err.stack });
    }
  });
  // --- NEW DEBUG ROUTE END ---

  app.get("/health", (req, res) => {
    const state = poller.getDebugState();
    const hasData = db.prepare("SELECT COUNT(*) as count FROM latest_cache WHERE key='option_chain'").get();
    const lastPollOk = state.lastPoll?.ok ?? false;
    const lastPollTs = state.lastPoll?.ts_ms ?? null;
    const timeSinceLastPoll = lastPollTs ? Date.now() - lastPollTs : null;
    const isHealthy = lastPollOk && hasData.count > 0;
    
    res.json({ 
      ok: isHealthy,
      underlying, 
      pollSec,
      status: {
        lastPollSuccess: lastPollOk,
        lastPollTimestamp: lastPollTs,
        secondsSinceLastPoll: timeSinceLastPoll ? Math.floor(timeSinceLastPoll / 1000) : null,
        hasDataInCache: hasData.count > 0,
        lastError: state.lastPoll?.err ?? null
      }
    });
  });
  
  app.get("/api/v1/status", (req, res) => {
    const state = poller.getDebugState();
    const cacheKeys = db.prepare("SELECT key, updated_ts FROM latest_cache").all();
    const lastPollTs = state.lastPoll?.ts_ms ?? null;
    const timeSinceLastPoll = lastPollTs ? Date.now() - lastPollTs : null;
    
    res.json({
      ts_ms: Date.now(),
      poller: {
        lastPoll: state.lastPoll,
        latestChain: state.latestChain,
        timeSinceLastPollSec: timeSinceLastPoll ? Math.floor(timeSinceLastPoll / 1000) : null
      },
      cache: cacheKeys.map(row => ({
        key: row.key,
        updated_ts: row.updated_ts,
        age_sec: Math.floor((Date.now() - row.updated_ts) / 1000)
      })),
      config: {
        underlying,
        pollSec,
        expiry: config.expiry
      }
    });
  });
  
  app.get("/api/v1/debug/chain", (req, res) => {
    const state = poller.getDebugState();
    res.json({ ts_ms: Date.now(), DEBUG_OC: state.DEBUG_OC, lastPoll: state.lastPoll, latestChain: state.latestChain, debug: state.latestChainDebug });
  });
  app.get("/api/v1/debug/write", (req, res) => res.json(poller.getDebugState().lastWriteDebug));
  app.use("/ui", express.static(publicDir));
  app.use("/vendor/echarts", express.static(vendorDir));
  app.use("/api", makeApiRouter({ db, config, poller }));
  app.use("/api/depth", makeDepthRouter({ config, sseChannel, db }));
  app.get("/sse/updates", sseChannel.sseHandler);
  app.get("/", (req, res) => res.sendFile(path.join(publicDir, "index.html")));
  app.listen(port, () => console.log(`Server http://localhost:${port}`));
}
