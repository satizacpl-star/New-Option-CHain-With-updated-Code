import { connectSpotWS } from "../dhanWsSpot.js";
import { createTokenBucket } from "../ratelimit.js";
import { isMarketOpenIST, istMinuteStartTs, evalNoTradeGate } from "../utils/time.js";
import { ocStrikeKeysToNumbers, detectStrikeStep, calcATM, pickNumStrict, getOcRow } from "../utils/oc.js";
import { makeEventEmitter } from "../utils/events.js";
import { writeRawChainSnapshot } from "../storage/parquet.js";
import { composeLatestSnapshot, readLastGoodSnapshot, readLatestCache } from "./snapshot.js";
import { persistRawChainSnapshot, processMinute } from "./processor.js";

const BID_KEYS = ["bid_price", "bid", "best_bid_price", "best_bid", "bidPrice", "bestBidPrice", "bestBid", "buy_price", "buyPrice", "bidprice", "best_bid_rate", "bestBidRate"];
const ASK_KEYS = ["ask_price", "ask", "best_ask_price", "best_ask", "askPrice", "bestAskPrice", "bestAsk", "sell_price", "sellPrice", "askprice", "best_ask_rate", "bestAskRate"];
const BID_QTY_KEYS = ["bid_qty", "bidQty", "best_bid_qty", "bestBidQty", "bid_quantity", "bidQuantity", "buy_qty", "buyQty", "bidSize", "bestBidSize"];
const ASK_QTY_KEYS = ["ask_qty", "askQty", "best_ask_qty", "bestAskQty", "ask_quantity", "askQuantity", "sell_qty", "sellQty", "askSize", "bestAskSize"];
const LTP_KEYS = ["ltp", "last_price", "lastPrice", "last_traded_price", "lastTradedPrice"];
const OI_KEYS = ["oi", "open_interest", "openInterest"];
const GAMMA_KEYS = ["gamma", "Gamma", "gamma_value", "gammaValue", "gamma_val", "gammaVal"];
const VOLUME_KEYS = ["volume", "vol", "trade_volume", "tradeVolume"];
const IV_KEYS = ["iv", "implied_volatility", "impliedVolatility"];
const CHANGE_KEYS = ["change", "net_change", "netChange", "price_change", "priceChange", "chg", "absChange", "absoluteChange", "absolute_change"];
const CHANGE_PCT_KEYS = ["change_percent", "changePercent", "pchange", "pChange", "pct_change", "pctChange", "percent_change", "percentChange"];
const PREV_CLOSE_KEYS = ["prev_close", "prevClose", "previous_close", "previousClose", "close", "closingPrice", "last_close", "lastClose"];
const CE_KEYS = ["ce", "CE", "call", "CALL", "call_options", "callOptions"];
const PE_KEYS = ["pe", "PE", "put", "PUT", "put_options", "putOptions"];

function pickNumFromKeys(obj, keys) {
  for (const key of keys) {
    const n = Number(obj?.[key]);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function pickLeg(row, keys) {
  for (const key of keys) {
    if (row?.[key]) return row[key];
  }
  return null;
}

function pickDepthPrice(entries) {
  if (!entries) return null;
  const list = Array.isArray(entries) ? entries : (entries?.levels || entries?.rows || []);
  if (!Array.isArray(list)) return null;
  for (const entry of list) {
    const price = pickNumFromKeys(entry, ["price", "rate", "bidPrice", "askPrice", "bid", "ask", "bestPrice"]);
    if (Number.isFinite(price)) return price;
  }
  return null;
}

function pickBestBidAsk(leg) {
  if (!leg) return { bid: null, ask: null };
  const bid = pickNumFromKeys(leg, BID_KEYS);
  const ask = pickNumFromKeys(leg, ASK_KEYS);
  if (Number.isFinite(bid) || Number.isFinite(ask)) {
    return {
      bid: Number.isFinite(bid) ? bid : null,
      ask: Number.isFinite(ask) ? ask : null
    };
  }
  const depth = leg.depth ?? leg.market_depth ?? leg.marketDepth ?? leg.order_book ?? leg.orderBook ?? null;
  const depthBid = pickDepthPrice(depth?.buy ?? depth?.bids ?? depth?.bid ?? depth?.Buy ?? depth?.Bids);
  const depthAsk = pickDepthPrice(depth?.sell ?? depth?.asks ?? depth?.ask ?? depth?.Sell ?? depth?.Asks);
  return {
    bid: Number.isFinite(depthBid) ? depthBid : null,
    ask: Number.isFinite(depthAsk) ? depthAsk : null
  };
}

function pickChangeValue(leg) {
  if (!leg) return null;
  const direct = pickNumFromKeys(leg, CHANGE_KEYS);
  if (Number.isFinite(direct)) return direct;
  const ltp = pickNumFromKeys(leg, LTP_KEYS);
  const pct = pickNumFromKeys(leg, CHANGE_PCT_KEYS);
  if (Number.isFinite(ltp) && Number.isFinite(pct)) {
    return (ltp * pct) / 100;
  }
  const prevClose = pickNumFromKeys(leg, PREV_CLOSE_KEYS);
  if (Number.isFinite(ltp) && Number.isFinite(prevClose)) {
    return ltp - prevClose;
  }
  return null;
}

function buildOptionChainRows(oc, strikes) {
  if (!oc || !strikes?.length) return [];
  const rows = [];
  const sorted = strikes.slice().sort((a, b) => a - b);
  for (const strike of sorted) {
    const row = getOcRow(oc, strike);
    if (!row) continue;
    const ce = pickLeg(row, CE_KEYS);
    const pe = pickLeg(row, PE_KEYS);
    if (ce) {
      const { bid, ask } = pickBestBidAsk(ce);
      const gamma = pickNumFromKeys(ce, GAMMA_KEYS) ?? pickNumFromKeys(ce?.greeks, GAMMA_KEYS);
      rows.push({
        strike,
        side: "CE",
        ltp: pickNumFromKeys(ce, LTP_KEYS),
        oi: pickNumFromKeys(ce, OI_KEYS),
        volume: pickNumFromKeys(ce, VOLUME_KEYS),
        bid,
        ask,
        bidQty: pickNumFromKeys(ce, BID_QTY_KEYS),
        askQty: pickNumFromKeys(ce, ASK_QTY_KEYS),
        iv: pickNumFromKeys(ce, IV_KEYS),
        gamma,
        change: pickChangeValue(ce)
      });
    }
    if (pe) {
      const { bid, ask } = pickBestBidAsk(pe);
      const gamma = pickNumFromKeys(pe, GAMMA_KEYS) ?? pickNumFromKeys(pe?.greeks, GAMMA_KEYS);
      rows.push({
        strike,
        side: "PE",
        ltp: pickNumFromKeys(pe, LTP_KEYS),
        oi: pickNumFromKeys(pe, OI_KEYS),
        volume: pickNumFromKeys(pe, VOLUME_KEYS),
        bid,
        ask,
        bidQty: pickNumFromKeys(pe, BID_QTY_KEYS),
        askQty: pickNumFromKeys(pe, ASK_QTY_KEYS),
        iv: pickNumFromKeys(pe, IV_KEYS),
        gamma,
        change: pickChangeValue(pe)
      });
    }
  }
  return rows;
}

function estimateLegSpreadPct(leg) {
  if (!leg) return null;
  const { bid, ask } = pickBestBidAsk(leg);
  if (!Number.isFinite(bid) || !Number.isFinite(ask)) return null;
  if (ask <= 0) return null;
  const mid = (bid + ask) / 2;
  if (!Number.isFinite(mid) || mid <= 0) return null;
  return ((ask - bid) / mid) * 100;
}

function estimateRowSlippagePct(row) {
  if (!row) return null;
  const ce = estimateLegSpreadPct(row.ce);
  const pe = estimateLegSpreadPct(row.pe);
  const values = [ce, pe].filter(Number.isFinite);
  if (!values.length) return null;
  return Math.max(...values);
}

function pickStrikesToUse(ocStrikes, atmStrike, strikeStep, atmWindow) {
  if (!ocStrikes.length || !Number.isFinite(atmStrike)) return [];
  const fromStrike = atmStrike - atmWindow * strikeStep;
  const toStrike = atmStrike + atmWindow * strikeStep;
  let strikesToUse = ocStrikes.filter((s) => s >= fromStrike && s <= toStrike);

  if (strikesToUse.length < (atmWindow * 2 + 1)) {
    const sorted = ocStrikes.slice().sort((a, b) => Math.abs(a - atmStrike) - Math.abs(b - atmStrike));
    strikesToUse = sorted.slice(0, atmWindow * 2 + 1).sort((a, b) => a - b);
  }
  return strikesToUse;
}

function estimateSlippagePct({ oc, strikes, atmStrike }) {
  if (!oc || !strikes?.length || !Number.isFinite(atmStrike)) return null;
  const sorted = strikes.slice().sort((a, b) => Math.abs(a - atmStrike) - Math.abs(b - atmStrike));
  for (const strike of sorted.slice(0, 5)) {
    const row = getOcRow(oc, strike);
    if (!row) continue;
    const slippage = estimateRowSlippagePct(row);
    if (Number.isFinite(slippage)) return slippage;
  }
  return null;
}

function normalizeExpiries(rawExpiries) {
  const list = Array.isArray(rawExpiries) ? rawExpiries : [];
  const cleaned = list.map((value) => String(value).trim()).filter(Boolean);
  const unique = Array.from(new Set(cleaned));
  unique.sort((a, b) => new Date(a) - new Date(b));
  return unique;
}

function computeChainMetrics({ oc, spot, atmWindow }) {
  if (!oc || !Number.isFinite(spot)) {
    return { oi_total: null, volume_total: null, spread_pct: null, slippage_pct: null, strike_step: null, atm_strike: null, strikesToUse: [] };
  }

  const ocStrikes = ocStrikeKeysToNumbers(oc);
  const strike_step = detectStrikeStep(ocStrikes);
  const atm_strike = calcATM(spot, strike_step);
  const strikesToUse = pickStrikesToUse(ocStrikes, atm_strike, strike_step, atmWindow);

  let oi_total = 0;
  let volume_total = 0;
  for (const strike of strikesToUse) {
    const row = getOcRow(oc, strike);
    if (!row) continue;
    if (row.ce) {
      oi_total += pickNumStrict(row.ce, "oi");
      volume_total += pickNumStrict(row.ce, "volume");
    }
    if (row.pe) {
      oi_total += pickNumStrict(row.pe, "oi");
      volume_total += pickNumStrict(row.pe, "volume");
    }
  }

  const slippage_pct = estimateSlippagePct({ oc, strikes: strikesToUse, atmStrike: atm_strike });

  return {
    oi_total,
    volume_total,
    spread_pct: slippage_pct,
    slippage_pct,
    strike_step,
    atm_strike,
    strikesToUse
  };
}

export function startPoller({
  db,
  dhan,
  sseBroadcast,
  config
}) {
  const {
    underlying,
    UnderlyingSeg,
    UnderlyingScrip,
    pollSec,
    ATM_WINDOW,
    rawSnapshotSec,
    DEBUG_OC,
    accessToken,
    clientId,
    expiry: configuredExpiry
  } = config;

  const { emitEvent, emitEventOncePerMinute } = makeEventEmitter({ db, underlying, sseBroadcast });

  // -------------------- Runtime state --------------------
  let latestSpot = { ts_ms: 0, ltp: null };
  let pollerTimer = null;

  let latestChain = { ts_ms: 0, expiry: null, spot: null, oc: null };
  let lastGoodChain = null;
  let lastPoll = { ts_ms: 0, ok: false, err: null, http429: false };
  let latestChainDebug = { keys: [], ocType: null, ocLen: 0, sample: null, topKeys: [], rawDataKeys: [] };
  let lastWriteDebug = null;
  let lastWrittenMinuteTs = 0;
  let lastRawSnapshotTs = 0;

  const expiryCacheStmt = db.prepare(
    "INSERT INTO latest_cache(key, value_json, updated_ts) VALUES(?, ?, ?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json, updated_ts=excluded.updated_ts"
  );

  function getExpiryCacheKey() {
    return `expiries:${config.instrument || config.underlying || "default"}`;
  }

  function readExpiryCacheList() {
    const cached = readLatestCache(db, getExpiryCacheKey());
    return normalizeExpiries(cached?.value?.expiries ?? cached?.value ?? []);
  }

  function writeExpiryCacheList(expiries, meta = {}) {
    expiryCacheStmt.run(getExpiryCacheKey(), JSON.stringify({ expiries, ...meta }), Date.now());
  }

  // ---- REST poll protection ----
  const chainBucket = createTokenBucket({ capacity: 2, refillPerSec: 1 / 60 });
  let chainInFlight = false;
  let chainCooldownUntil = 0;

  async function refreshExpiryIfNeeded() {
    if (latestChain.expiry) return;

    if (configuredExpiry) {
      latestChain.expiry = configuredExpiry;
      emitEvent("INFO", { msg: "Expiry selected", expiry: configuredExpiry, source: "config" }, { expiry: configuredExpiry });
      return;
    }

    const cachedOption = readLatestCache(db, "option_chain");
    const cachedSnapshot = readLastGoodSnapshot(db);
    const cachedExpiry =
      cachedOption?.value?.expiry ??
      cachedSnapshot?.snapshot?.summary?.expiry ??
      cachedSnapshot?.snapshot?.optionChain?.meta?.expiry ??
      cachedSnapshot?.summary?.expiry ??
      cachedSnapshot?.optionChain?.meta?.expiry ??
      null;
    if (cachedExpiry) {
      latestChain.expiry = cachedExpiry;
      emitEvent("INFO", { msg: "Expiry selected", expiry: cachedExpiry, source: "cache" }, { expiry: cachedExpiry });
      return;
    }

    const cachedExpiries = readExpiryCacheList();
    if (cachedExpiries.length) {
      latestChain.expiry = cachedExpiries[0];
      emitEvent("INFO", { msg: "Expiry selected", expiry: cachedExpiries[0], source: "expiry_cache" }, { expiry: cachedExpiries[0] });
      return;
    }

    const resp = await dhan.expiryList({ UnderlyingScrip, UnderlyingSeg });
    const expiries = normalizeExpiries(resp?.data || resp?.Data || resp?.expiries || []);
    
    if (!expiries.length) {
      throw new Error("No expiries returned from Dhan API");
    }

    const first = expiries[0];
    writeExpiryCacheList(expiries, { source: "dhan", fetched_ts: Date.now() });

    latestChain.expiry = first;
    emitEvent("INFO", { msg: "Near expiry auto-selected", expiry: first, source: "dhan" }, { expiry: first });
  }

  async function pollOptionChainOnce() {
    const now0 = Date.now();
    if (now0 < chainCooldownUntil) return;
    if (chainInFlight) return;
    chainInFlight = true;

    await chainBucket.take(1);

    try {
      try {
        await refreshExpiryIfNeeded();
      } catch (err) {
        lastPoll = { ts_ms: Date.now(), ok: false, err: String(err?.message || err), http429: false };
        emitEvent("DATA_QUALITY", { err: lastPoll.err, scope: "expiry" }, { expiry: latestChain.expiry });
        return;
      }

      if (!latestChain.expiry) {
        lastPoll = { ts_ms: Date.now(), ok: false, err: "Missing expiry", http429: false };
        emitEvent("DATA_QUALITY", { err: lastPoll.err, scope: "expiry" }, { expiry: latestChain.expiry });
        return;
      }

      const now = Date.now();
      const resp = await dhan.optionChain({ UnderlyingScrip, UnderlyingSeg, Expiry: latestChain.expiry });

      const rawSpot = resp?.data?.last_price ?? resp?.data?.LastPrice ?? null;
      const spot = Number.isFinite(Number(rawSpot)) ? Number(rawSpot) : null;
      const oc =
        resp?.data?.oc ??
        resp?.data?.OC ??
        resp?.data?.option_chain ??
        resp?.data?.optionChain ??
        resp?.data?.OptionChain ??
        null;

      const ocKeys = ocStrikeKeysToNumbers(oc);
      const hasOcData = ocKeys.length > 0 || (Array.isArray(oc) && oc.length > 0);
      if (hasOcData) {
        latestChain = { ts_ms: now, expiry: latestChain.expiry, spot, oc };
        lastGoodChain = latestChain;
      }
      lastPoll = { ts_ms: now, ok: true, err: null, http429: false };

      if (DEBUG_OC) {
        const topKeys = resp && typeof resp === "object" ? Object.keys(resp) : [];
        const rawDataKeys = resp?.data && typeof resp.data === "object" ? Object.keys(resp.data) : [];
        const ocType = Array.isArray(oc) ? "array" : oc && typeof oc === "object" ? "object" : typeof oc;
        const ocObjKeys = oc && typeof oc === "object" && !Array.isArray(oc) ? Object.keys(oc) : [];
        const ocKeyNums = ocKeys.slice().sort((a, b) => a - b);
        const ocLen = Array.isArray(oc) ? oc.length : oc && typeof oc === "object" ? ocObjKeys.length : 0;
        const sampleKey = ocObjKeys.length ? ocObjKeys[0] : null;
        const sample = Array.isArray(oc) ? oc[0] : (oc && typeof oc === "object" && sampleKey != null) ? oc[sampleKey] : null;

        latestChainDebug = { keys: rawDataKeys, ocType, ocLen, sampleKey, firstKeys: ocObjKeys.slice(0, 10), minKey: ocKeyNums.length ? ocKeyNums[0] : null, maxKey: ocKeyNums.length ? ocKeyNums[ocKeyNums.length - 1] : null, sample, topKeys, rawDataKeys };
      }

      const market_open = isMarketOpenIST(now);
      const spotAge = now - (latestSpot.ts_ms || 0);
      const chainAge = now - (latestChain.ts_ms || 0);

      const chainForUse = hasOcData ? latestChain : (lastGoodChain || latestChain);
      const ocForUse = chainForUse?.oc ?? null;

      const flags = {
        market_open,
        spot_stale: market_open ? spotAge > 10_000 : false,
        chain_stale: market_open ? chainAge > Math.max(120_000, pollSec * 2 * 1000) : false,
        missing_oc: !ocForUse
      };

      if (flags.spot_stale || flags.chain_stale || flags.missing_oc) {
        emitEvent("DATA_QUALITY", { flags, spotAge, chainAge, pollSec }, { expiry: latestChain.expiry });
      }

      if (!ocForUse) {
        return;
      }

      const chainSpot = Number.isFinite(spot) ? spot : Number(chainForUse?.spot);
      const wsSpot = Number(latestSpot?.ltp);
      const spotForMeta = (latestSpot.ts_ms && now - latestSpot.ts_ms <= 10_000 && Number.isFinite(wsSpot)) ? wsSpot : (Number.isFinite(chainSpot) ? chainSpot : null);
      const chainMetrics = computeChainMetrics({ oc: ocForUse, spot: spotForMeta, atmWindow: ATM_WINDOW });
      const optionChainRows = buildOptionChainRows(ocForUse, chainMetrics.strikesToUse);
      const rawChainRows = buildOptionChainRows(ocForUse, ocStrikeKeysToNumbers(ocForUse));

      const summary = {
        ts_ms: now,
        summary_updated_ts: Date.now(),
        underlying,
        expiry: latestChain.expiry,
        spot_ws: Number.isFinite(wsSpot) ? wsSpot : null,
        spot_chain: Number.isFinite(spot) ? spot : null,
        flags
      };
      db.prepare(
        `INSERT INTO latest_cache(key, value_json, updated_ts)
         VALUES('summary', ?, ?)
         ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json, updated_ts=excluded.updated_ts`
      ).run(JSON.stringify(summary), now);
      sseBroadcast("summary", summary);
      db.prepare(
        `INSERT INTO latest_cache(key, value_json, updated_ts)
         VALUES('option_chain', ?, ?)
         ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json, updated_ts=excluded.updated_ts`
      ).run(JSON.stringify({
        ts_ms: now,
        underlying,
        expiry: latestChain.expiry,
        spot: spotForMeta,
        data_ts_ms: chainForUse?.ts_ms ?? null,
        atm_strike: chainMetrics.atm_strike,
        strike_step: chainMetrics.strike_step,
        window: ATM_WINDOW,
        rows: optionChainRows
      }), now);

      const fallbackSnapshot = readLastGoodSnapshot(db);
      const { snapshot, asOfTs } = composeLatestSnapshot({
        db,
        now,
        underlying,
        expiry: latestChain.expiry,
        window: ATM_WINDOW,
        fallbackSnapshot
      });
      db.prepare(
        `INSERT INTO latest_cache(key, value_json, updated_ts)
         VALUES('last_good_snapshot', ?, ?)
         ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json, updated_ts=excluded.updated_ts`
      ).run(JSON.stringify({
        ok: true,
        isStale: false,
        asOfTs,
        snapshotTs: now,
        snapshot
      }), now);

      const minute_ts = istMinuteStartTs(now);
      if (hasOcData && now - lastRawSnapshotTs >= rawSnapshotSec * 1000) {
        try {
          await writeRawChainSnapshot({
            snapshot: {
              ts_ms: now,
              underlying,
              expiry: latestChain.expiry,
              spot,
              oc: latestChain.oc
            }
          });
          persistRawChainSnapshot(db, {
            minute_ts: istMinuteStartTs(now),
            underlying,
            expiry: latestChain.expiry,
            rows: rawChainRows
          });
          lastRawSnapshotTs = now;
        } catch (e) {
          emitEvent("DATA_QUALITY", { err: String(e?.message || e), scope: "parquet_snapshot" }, { expiry: latestChain.expiry });
          lastRawSnapshotTs = now;
        }
      }

      // Always gate (deduped) so you see WHY nothing happens.
      const gate = evalNoTradeGate({
        flags,
        spread_pct: chainMetrics.spread_pct,
        oi_total: chainMetrics.oi_total,
        volume_total: chainMetrics.volume_total,
        slippage_pct: chainMetrics.slippage_pct
      });
      if (!gate.allowed) {
        emitEventOncePerMinute("NO_TRADE", minute_ts, { reasons: gate.reasons, flags }, { expiry: latestChain.expiry });
      }

      // Process 1-minute aggregates via Processor (even when gate closed).
      const spotForWrite = spotForMeta ?? spot ?? latestChain.spot ?? null;
      if (minute_ts !== lastWrittenMinuteTs && latestChain.oc && spotForWrite != null) {
        lastWrittenMinuteTs = minute_ts;
        const procRes = processMinute({
          db,
          underlying,
          expiry: latestChain.expiry,
          oc: latestChain.oc,
          spot: spotForWrite,
          minute_ts,
          flags,
          atmWindow: ATM_WINDOW,
          emitEvent,
          emitEventOncePerMinute,
          sseBroadcast
        });
        lastWriteDebug = {
          ts_ms: Date.now(),
          minute_ts,
          spotForMeta,
          atm_strike: chainMetrics.atm_strike,
          strike_step: chainMetrics.strike_step,
          window: ATM_WINDOW,
          rowsCount: procRes.wrote
        };
      }

    } catch (e) {
      const msg = String(e?.message || e);
      lastPoll = { ts_ms: Date.now(), ok: false, err: msg, http429: false };

      if (msg.includes("429") || msg.includes("Too many requests")) {
        lastPoll.http429 = true;
        chainCooldownUntil = Date.now() + 10 * 60 * 1000;
        emitEvent("NO_TRADE", { reason: "RATE_LIMIT_429", cooldown_ms: 10 * 60 * 1000, err: msg }, { expiry: latestChain.expiry });
      } else {
        emitEvent("DATA_QUALITY", { err: msg }, { expiry: latestChain.expiry });
      }
    } finally {
      chainInFlight = false;
    }
  }

  function startPollerLoop() {
    if (pollerTimer) return;
    pollOptionChainOnce();
    pollerTimer = setInterval(() => pollOptionChainOnce(), pollSec * 1000);
  }

  async function pollNow({ forceExpiryRefresh = false } = {}) {
    if (forceExpiryRefresh) {
      latestChain.expiry = null;
    }
    await pollOptionChainOnce();
    return { ok: lastPoll.ok, lastPoll };
  }

  const ws = connectSpotWS({
    token: accessToken,
    clientId,
    securityId: UnderlyingScrip,
    onTick: (t) => { latestSpot = { ts_ms: t.ts_ms, ltp: t.ltp }; sseBroadcast("spot", latestSpot); },
    onStatus: (s) => sseBroadcast("ws_status", s)
  });

  startPollerLoop();

  return {
    getDebugState: () => ({
      DEBUG_OC,
      lastPoll,
      latestChain: { ts_ms: latestChain.ts_ms, expiry: latestChain.expiry, spot: latestChain.spot },
      latestChainDebug,
      lastWriteDebug
    }),
    pollNow,
    dhan,
    updateContext: ({ underlying: newUnderlying, UnderlyingSeg: newSeg, UnderlyingScrip: newScrip, expiry: newExpiry }) => {
      if (newUnderlying) config.underlying = newUnderlying;
      if (newSeg) config.UnderlyingSeg = newSeg;
      if (newScrip) config.UnderlyingScrip = newScrip;
      if (newExpiry) {
        config.expiry = newExpiry;
        latestChain.expiry = newExpiry;
      } else {
        latestChain.expiry = null; // Force refresh on next poll
      }
      
      // Reset state for new instrument
      latestChain.oc = null;
      latestChain.spot = null;
      lastGoodChain = null;
      
      console.log("Poller context updated:", { 
        underlying: config.underlying, 
        segment: config.UnderlyingSeg, 
        scrip: config.UnderlyingScrip, 
        expiry: config.expiry 
      });
    },
    stop: () => {
      if (pollerTimer) clearInterval(pollerTimer);
      ws?.close?.();
    }
  };
}
