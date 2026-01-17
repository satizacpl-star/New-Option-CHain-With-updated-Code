// ChainProcessor: Handles option chain data fetching, validation, and metrics calculation
// Extracted from poller.js to improve testability and maintainability

import { ocStrikeKeysToNumbers, detectStrikeStep, calcATM, pickNumStrict, getOcRow } from "../utils/oc.js";

const BID_KEYS = ["bid_price", "bid", "best_bid_price", "best_bid", "bidPrice", "bestBidPrice", "bestBid", "buy_price", "buyPrice", "bidprice", "best_bid_rate", "bestBidRate"];
const ASK_KEYS = ["ask_price", "ask", "best_ask_price", "best_ask", "askPrice", "bestAskPrice", "bestAsk", "sell_price", "sellPrice", "askprice", "best_ask_rate", "bestAskRate"];
const BID_QTY_KEYS = ["bid_qty", "bidQty", "best_bid_qty", "bestBidQty", "bid_quantity", "bidQuantity", "buy_qty", "buyQty", "bidSize", "bestBidSize"];
const ASK_QTY_KEYS = ["ask_qty", "askQty", "best_ask_qty", "bestAskQty", "ask_quantity", "askQuantity", "sell_qty", "sellQty", "askSize", "bestAskSize"];
const LTP_KEYS = ["ltp", "last_price", "lastPrice", "last_traded_price", "lastTradedPrice"];
const OI_KEYS = ["oi", "open_interest", "openInterest"];
const VOLUME_KEYS = ["volume", "vol", "trade_volume", "tradeVolume"];
const IV_KEYS = ["iv", "implied_volatility", "impliedVolatility"];
const GAMMA_KEYS = ["gamma", "Gamma", "gamma_value", "gammaValue", "gamma_val", "gammaVal"];
const CHANGE_KEYS = ["change", "net_change", "netChange", "price_change", "priceChange", "chg", "absChange", "absoluteChange", "absolute_change"];
const CHANGE_PCT_KEYS = ["change_percent", "changePercent", "pchange", "pChange", "pct_change", "pctChange", "percent_change", "percentChange"];
const PREV_CLOSE_KEYS = ["prev_close", "prevClose", "previous_close", "previousClose", "close", "closingPrice", "last_close", "lastClose"];
const CE_KEYS = ["ce", "CE", "call", "CALL", "call_options", "callOptions"];
const PE_KEYS = ["pe", "PE", "put", "PUT", "put_options", "putOptions"];

export function pickNumFromKeys(obj, keys) {
  for (const key of keys) {
    const n = Number(obj?.[key]);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

export function pickLeg(row, keys) {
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

export function buildOptionChainRows(oc, strikes) {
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

export function estimateLegSpreadPct(leg) {
  if (!leg) return null;
  const { bid, ask } = pickBestBidAsk(leg);
  
  if (!Number.isFinite(bid) || !Number.isFinite(ask)) return null;
  if (ask <= 0) return null;
  
  const mid = (bid + ask) / 2;
  if (!Number.isFinite(mid) || mid <= 0) return null;
  
  return ((ask - bid) / mid) * 100;
}

export function estimateRowSlippagePct(row) {
  if (!row) return null;
  const ce = estimateLegSpreadPct(row.ce);
  const pe = estimateLegSpreadPct(row.pe);
  const values = [ce, pe].filter(Number.isFinite);
  
  if (!values.length) return null;
  return Math.max(...values);
}

export function pickStrikesToUse(ocStrikes, atmStrike, strikeStep, atmWindow) {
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

export function estimateSlippagePct({ oc, strikes, atmStrike }) {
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

export function computeChainMetrics({ oc, spot, atmWindow }) {
  const spotValue = Number(spot);
  if (!oc || !Number.isFinite(spotValue)) {
    return {
      oi_total: null,
      volume_total: null,
      spread_pct: null,
      slippage_pct: null,
      strike_step: null,
      atm_strike: null,
      strikesToUse: []
    };
  }
  
  const ocStrikes = ocStrikeKeysToNumbers(oc);
  const strike_step = detectStrikeStep(ocStrikes);
  const atm_strike = calcATM(spotValue, strike_step);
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

export function safeVolToOi(vol, oi) {
  const minOi = Number(process.env.MIN_OI_FOR_V2O || 1000);
  const o = Number(oi) || 0;
  const v = Number(vol) || 0;
  
  if (o < minOi) return 0;
  return v / o;
}
