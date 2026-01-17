const statusPill = document.getElementById("status-pill");
const lastUpdated = document.getElementById("last-updated");
const staleIndicator = document.getElementById("stale-indicator");
const fetchNowButton = document.getElementById("fetch-now");

const summaryEls = {
  underlying: document.getElementById("summary-underlying"),
  expiry: document.getElementById("summary-expiry"),
  atm: document.getElementById("summary-atm"),
  spot: document.getElementById("summary-spot")
};

const derivedMeta = document.getElementById("derived-meta");
const optionChainMeta = document.getElementById("option-chain-meta");
const netOiWindowSummary = document.getElementById("netoi-window-summary");
const pcrSummary = document.getElementById("pcr-summary");

function initChart(id) {
  const element = document.getElementById(id);
  if (!element) return null;
  return window.echarts.init(element);
}

const charts = {
  walls: initChart("walls-chart"),
  sellerflow: initChart("sellerflow-chart"),
  cluster: initChart("cluster-chart"),
  derived: initChart("derived-chart"),
  heatmap: initChart("heatmap-chart"),
  spotwalls: initChart("spotwalls-chart"),
  events: initChart("events-chart"),
  netoiWindow: initChart("netoi-window-chart"),
  netoiBuckets: initChart("netoi-bucket-chart"),
  pcr: initChart("pcr-chart"),
  oiTotal: initChart("oi-total-chart"),
  sentimentPie: initChart("sentiment-pie-chart"),
  sentimentBar: initChart("sentiment-bar-chart"),
  deltaOi: initChart("delta-oi-chart"),
  premiumHeatmap: initChart("premium-heatmap-chart"),
  volOi: initChart("vol-oi-chart"),
  ivPercentile: initChart("iv-percentile-chart")
};

const tables = {
  walls: document.getElementById("walls-table"),
  sellerflow: document.getElementById("sellerflow-table"),
  cluster: document.getElementById("cluster-table"),
  derived: document.getElementById("derived-table"),
  optionChain: document.getElementById("option-chain-table"),
  wallChanges: document.getElementById("wall-changes-table"),
  reversal: document.getElementById("reversal-table"),
  execution: document.getElementById("execution-table"),
  heatmap: document.getElementById("heatmap-table"),
  spotwalls: document.getElementById("spotwalls-table"),
  events: document.getElementById("events-table"),
  moduleLatest: document.getElementById("module-latest-table"),
  moduleTrend: document.getElementById("module-trend-table"),
  netoiBuckets: document.getElementById("netoi-bucket-table"),
  pcrWindows: document.getElementById("pcr-windows-table"),
  pcrHistory: document.getElementById("pcr-history-table"),
  volOi: document.getElementById("vol-oi-table")
};

const depthElements = {
  bids: document.getElementById("depth-bids"),
  asks: document.getElementById("depth-asks"),
  prices: document.getElementById("depth-prices"),
  status: document.getElementById("depth-status"),
  input: document.getElementById("depth-symbol-input"),
  segment: document.getElementById("depth-segment-input"),
  level: document.getElementById("depth-level-select"),
  btn: document.getElementById("depth-subscribe-btn")
};

const sentimentElements = {
  summary: document.getElementById("sentiment-summary"),
  pcrValue: document.getElementById("sentiment-pcr-value"),
  label: document.getElementById("sentiment-label"),
  putOi: document.getElementById("sentiment-put-oi"),
  callOi: document.getElementById("sentiment-call-oi")
};

const buyerSignalElements = {
  heatmapSummary: document.getElementById("heatmap-summary"),
  heatmapWindowSelect: document.getElementById("heatmap-window-select"),
  premiumSignals: document.getElementById("premium-signals"),
  volOiSignals: document.getElementById("vol-oi-signals"),
  ivPercentileValue: document.getElementById("iv-percentile-value"),
  ivPercentileLabel: document.getElementById("iv-percentile-label"),
  ivRankValue: document.getElementById("iv-rank-value"),
  ivSkewValue: document.getElementById("iv-skew-value"),
  ivSkewLabel: document.getElementById("iv-skew-label"),
  ivSignals: document.getElementById("iv-signals"),
  tradeRecommendations: document.getElementById("trade-recommendations")
};

const reversalSignalElements = {
  combinedReversalScore: document.getElementById("combined-reversal-score"),
  oiMatrix: document.getElementById("oi-matrix"),
  gammaSqueeze: document.getElementById("gamma-squeeze"),
  deltaOiHeatmap: document.getElementById("delta-oi-heatmap"),
  pcrDivergence: document.getElementById("pcr-divergence"),
  ivRankReversal: document.getElementById("iv-rank-reversal")
};

let lastSnapshot = null;
let lastTriggerTs = 0;
let triggerInFlight = false;
let flowAbortController = null;
let flowTimer = null;
let lastFlowContext = { underlying: "", expiry: "" };

// ============================================================
// MARKET DEPTH (L3) - NEW STATE VARIABLES
// ============================================================
let depthState = { bids: [], asks: [], ts: null };
let depthSse = null;
let depthSseConnected = false;
let currentDepthLevel = null;
let depthReconnectAttempts = 0;
let depthReconnectTimer = null;
const MAX_RECONNECT_ATTEMPTS = 5;
const INITIAL_BACKOFF_MS = 1000;
const MAX_DEPTH_ROWS = 1000;

function setStatus(label, isOk) {
  statusPill.textContent = label;
  statusPill.style.color = isOk ? "#7ef7c6" : "#ff8b8b";
}

async function fetchJson(path, options = {}) {
  const res = await fetch(path, {
    headers: { "cache-control": "no-cache", ...(options.headers || {}) },
    signal: options.signal,
    method: options.method,
    body: options.body
  });
  if (!res.ok) {
    throw new Error(`Request failed ${res.status}`);
  }
  return res.json();
}

async function triggerPoller({ forceExpiry = false, source = "manual" } = {}) {
  if (triggerInFlight) return;
  const now = Date.now();
  if (source !== "manual" && now - lastTriggerTs < 15_000) return;

  triggerInFlight = true;
  if (fetchNowButton) {
    fetchNowButton.disabled = true;
    fetchNowButton.textContent = "Fetching...";
  }
  try {
    const query = forceExpiry ? "?forceExpiry=1" : "";
    await fetchJson(`/api/v1/poll/trigger${query}`);
    lastTriggerTs = Date.now();
  } catch (err) {
    console.error(err);
  } finally {
    triggerInFlight = false;
    if (fetchNowButton) {
      fetchNowButton.disabled = false;
      fetchNowButton.textContent = "Fetch now";
    }
  }
}

function formatValue(value) {
  if (value === null || value === undefined) return "--";
  if (typeof value === "number") {
    return new Intl.NumberFormat("en-IN", { maximumFractionDigits: 2 }).format(value);
  }
  return String(value);
}

function formatNumber(value, digits = 0) {
  if (value === null || value === undefined || Number.isNaN(value)) return "--";
  return new Intl.NumberFormat("en-IN", { maximumFractionDigits: digits }).format(value);
}

function formatSigned(value, digits = 0) {
  if (value === null || value === undefined || Number.isNaN(value)) return "--";
  const formatted = formatNumber(Math.abs(value), digits);
  return value > 0 ? `+${formatted}` : value < 0 ? `-${formatted}` : formatted;
}

function formatIstTime(ts) {
  if (!ts) return "--";
  const d = new Date(ts);
  const utc = ts + d.getTimezoneOffset() * 60000;
  const ist = new Date(utc + 330 * 60000);
  return ist.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" });
}

// ============================================================
// MARKET DEPTH (L3) - NEW UTILITY FUNCTIONS
// ============================================================

/**
 * Calculate bid-ask spread statistics
 */
function calculateSpread(bids, asks) {
  if (!bids?.length || !asks?.length) return null;
  
  const bidPrice = bids[0]?.price;
  const askPrice = asks[0]?.price;
  
  if (!bidPrice || !askPrice || Number.isNaN(bidPrice) || Number.isNaN(askPrice)) {
    return null;
  }
  
  const midPrice = (bidPrice + askPrice) / 2;
  const spread = Math.abs(askPrice - bidPrice);
  const spreadBps = (spread / midPrice) * 10000;
  const spreadPct = (spread / midPrice) * 100;
  
  return {
    bid: bidPrice.toFixed(2),
    ask: askPrice.toFixed(2),
    spread: spread.toFixed(2),
    spreadPct: spreadPct.toFixed(3),
    spreadBps: spreadBps.toFixed(0),
    midPrice: midPrice.toFixed(2),
    bidQty: formatQuantity(bids[0]?.quantity || 0),
    askQty: formatQuantity(asks[0]?.quantity || 0),
    bidOrders: bids[0]?.orders || 0,
    askOrders: asks[0]?.orders || 0
  };
}

/**
 * Format quantity with K/M abbreviations
 */
function formatQuantity(qty) {
  if (!qty || qty === 0) return "0";
  if (Number.isNaN(qty)) return "--";
  
  if (qty >= 1000000) {
    return (qty / 1000000).toFixed(1) + "M";
  }
  if (qty >= 1000) {
    return (qty / 1000).toFixed(1) + "K";
  }
  return formatNumber(qty, 0);
}

/**
 * Format price with instrument-aware decimal precision
 */
function formatPrice(price, instrument = null) {
  if (!price || Number.isNaN(price)) return "--";
  
  let decimals = 2;
  if (instrument) {
    if (instrument.includes("CRUDE")) decimals = 2;
    else if (instrument.includes("GOLD")) decimals = 0;
    else if (instrument.includes("SILVER")) decimals = 2;
    else if (instrument.includes("NIFTY") || instrument.includes("BANK")) decimals = 1;
  }
  
  return price.toFixed(decimals);
}

// ============================================================
// MARKET DEPTH (L3) - ENHANCED renderDepthTable()
// ============================================================

function renderDepthTable() {
  if (!depthElements.bids || !depthElements.asks || !depthElements.prices) return;
  
  const bids = depthState.bids || [];
  const asks = depthState.asks || [];
  
  const spreadInfo = calculateSpread(bids, asks);
  
  const maxQty = Math.max(
    ...bids.map(row => row.quantity || 0),
    ...asks.map(row => row.quantity || 0),
    1
  );

  depthElements.bids.innerHTML = bids.map(row => {
    const width = ((row.quantity || 0) / maxQty) * 100;
    return `
      <div class="depth-row bid">
        <div class="depth-bar" style="width:${width}%; background:#7ef7c6;"></div>
        <span class="depth-orders">${formatNumber(row.orders || 0)}</span>
        <span class="depth-quantity">${formatQuantity(row.quantity)}</span>
        <span class="depth-price" style="font-weight:700;">${formatPrice(row.price, currentDepthLevel ? 'NIFTY' : null)}</span>
      </div>`;
  }).join("");

  depthElements.asks.innerHTML = asks.map(row => {
    const width = ((row.quantity || 0) / maxQty) * 100;
    return `
      <div class="depth-row ask">
        <span class="depth-price" style="font-weight:700;">${formatPrice(row.price, currentDepthLevel ? 'NIFTY' : null)}</span>
        <span class="depth-quantity">${formatQuantity(row.quantity)}</span>
        <span class="depth-orders">${formatNumber(row.orders || 0)}</span>
        <div class="depth-bar" style="width:${width}%; background:#ff8b8b;"></div>
      </div>`;
  }).join("");

  const maxRows = Math.max(bids.length, asks.length);
  const priceRows = [];
  for (let i = 0; i < maxRows; i += 1) {
    const bidPrice = bids[i]?.price ?? "";
    const askPrice = asks[i]?.price ?? "";
    const display = bidPrice || askPrice ? formatPrice(bidPrice || askPrice, currentDepthLevel ? 'NIFTY' : null) : "";
    priceRows.push(`<div class="depth-row"><span>${display}</span></div>`);
  }
  depthElements.prices.innerHTML = priceRows.join("");

  if (depthElements.status) {
    let statusText = "";
    
    if (spreadInfo) {
      statusText = `Bid: ${spreadInfo.bid} | Ask: ${spreadInfo.ask} | Spread: ${spreadInfo.spread}pts (${spreadInfo.spreadBps}bps)`;
      if (currentDepthLevel) {
        statusText += ` | L${currentDepthLevel}`;
      }
    }
    
    if (depthState.ts) {
      statusText += ` | Updated: ${formatIstTime(depthState.ts)}`;
    } else {
      statusText = statusText || "Waiting for stream...";
    }
    
    depthElements.status.textContent = statusText;
  }
}

// ============================================================
// MARKET DEPTH (L3) - ENHANCED handleDepthPayload() WITH VALIDATION
// ============================================================

function handleDepthPayload(payload) {
  if (!payload) return;
  if (payload.type !== "depth") return;
  
  if (payload.side && !["bid", "ask"].includes(payload.side)) {
    console.warn("Invalid depth side:", payload.side);
    return;
  }
  
  if (!Array.isArray(payload.data)) {
    console.warn("Payload data is not an array");
    return;
  }
  
  const validRows = payload.data.filter(row => {
    if (!row) return false;
    const hasValidPrice = typeof row.price === "number" && row.price > 0 && !Number.isNaN(row.price);
    const hasValidQty = typeof row.quantity === "number" && row.quantity >= 0 && !Number.isNaN(row.quantity);
    const hasValidOrders = typeof row.orders === "number" && row.orders >= 0 && !Number.isNaN(row.orders);
    return hasValidPrice && hasValidQty && hasValidOrders;
  });
  
  if (validRows.length === 0) {
    console.warn("No valid rows in depth payload");
    return;
  }
  
  if (payload.side === "bid") {
    depthState.bids = validRows.slice(0, MAX_DEPTH_ROWS);
  } else if (payload.side === "ask") {
    depthState.asks = validRows.slice(0, MAX_DEPTH_ROWS);
  }
  
  depthState.ts = payload.ts || Date.now();
  renderDepthTable();
}

// ============================================================
// MARKET DEPTH (L3) - ENHANCED connectDepthSse() WITH RECONNECTION
// ============================================================

function connectDepthSse() {
  if (depthSseConnected || !depthElements.bids) return;
  
  depthSseConnected = true;
  depthSse = new EventSource("/sse/updates");
  
  depthSse.addEventListener("depth", event => {
    try {
      depthReconnectAttempts = 0;
      const payload = JSON.parse(event.data);
      handleDepthPayload(payload);
    } catch (err) {
      console.error("Depth SSE parse error:", err);
    }
  });
  
  depthSse.onerror = () => {
    depthSseConnected = false;
    depthReconnectAttempts++;
    depthSse?.close();
    
    if (depthElements.status) {
      if (depthReconnectAttempts < MAX_RECONNECT_ATTEMPTS) {
        const backoffMs = Math.min(
          INITIAL_BACKOFF_MS * Math.pow(2, depthReconnectAttempts - 1),
          10000
        );
        const backoffSec = (backoffMs / 1000).toFixed(1);
        depthElements.status.textContent = `⚠️ Reconnecting in ${backoffSec}s... (${depthReconnectAttempts}/${MAX_RECONNECT_ATTEMPTS})`;
        
        if (depthReconnectTimer) clearTimeout(depthReconnectTimer);
        depthReconnectTimer = setTimeout(() => connectDepthSse(), backoffMs);
      } else {
        depthElements.status.textContent = "❌ Connection lost. Max retries exceeded. Refresh page to reconnect.";
      }
    }
  };
}

// ============================================================
// MARKET DEPTH (L3) - ENHANCED subscribeDepth() WITH LEVEL TRACKING
// ============================================================

async function subscribeDepth() {
  if (!depthElements.input || !depthElements.segment || !depthElements.level) return;
  
  const securityId = depthElements.input.value.trim();
  const exchangeSegment = depthElements.segment.value.trim();
  const level = Number(depthElements.level.value || 20);
  
  if (!securityId || !exchangeSegment) {
    if (depthElements.status) {
      depthElements.status.textContent = "Enter security ID and segment.";
    }
    return;
  }
  
  if (![20, 200].includes(level)) {
    if (depthElements.status) {
      depthElements.status.textContent = "Depth level must be 20 or 200.";
    }
    return;
  }
  
  try {
    if (depthElements.status) {
      depthElements.status.textContent = "Subscribing...";
    }
    
    await fetchJson("/api/depth/subscribe", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ securityId, exchangeSegment, level })
    });
    
    currentDepthLevel = level;
    depthReconnectAttempts = 0;
    
    if (depthElements.status) {
      depthElements.status.textContent = `Subscribed to L${level}. Waiting for data...`;
    }
    
    connectDepthSse();
  } catch (err) {
    if (depthElements.status) {
      depthElements.status.textContent = `Error: ${err.message}`;
    }
  }
}

// ============================================================
// MARKET DEPTH (L3) - NEW unsubscribeDepth() FUNCTION
// ============================================================

async function unsubscribeDepth() {
  try {
    if (depthSse) {
      depthSse.close();
      depthSseConnected = false;
    }
    
    if (depthReconnectTimer) {
      clearTimeout(depthReconnectTimer);
      depthReconnectTimer = null;
    }
    
    try {
      await fetchJson("/api/depth/unsubscribe", { method: "POST" });
    } catch (err) {
      console.warn("Unsubscribe API error:", err);
    }
    
    depthState = { bids: [], asks: [], ts: null };
    currentDepthLevel = null;
    depthReconnectAttempts = 0;
    
    renderDepthTable();
    
    if (depthElements.status) {
      depthElements.status.textContent = "Unsubscribed successfully";
    }
  } catch (err) {
    console.error("Unsubscribe error:", err);
    if (depthElements.status) {
      depthElements.status.textContent = `Unsubscribe error: ${err.message}`;
    }
  }
}

function pickStrike(row) {
  return row.strike ?? row.strike_price ?? row.strikePrice ?? row.strike_price_atm ?? row.price ?? null;
}

function pickScore(row) {
  return row.wall_score ?? row.score ?? row.dominance ?? row.value ?? null;
}

function buildTable(container, rows, preferredColumns) {
  if (!container) return;
  if (!rows || rows.length === 0) {
    container.innerHTML = "<div class=\"empty\">No rows available.</div>";
    return;
  }
  const columns = preferredColumns?.length ? preferredColumns : Object.keys(rows[0]);
  const header = columns.map(col => `<th>${col}</th>`).join("");
  const body = rows
    .map(row => {
      const cells = columns.map(col => `<td>${formatValue(row[col])}</td>`).join("");
      return `<tr>${cells}</tr>`;
    })
    .join("");
  container.innerHTML = `<table><thead><tr>${header}</tr></thead><tbody>${body}</tbody></table>`;
}

function buildBarChart(chart, rows, label, color) {
  if (!chart) return;
  if (!rows || rows.length === 0) {
    chart.clear();
    chart.setOption({
      title: { text: "No data", left: "center", top: "middle", textStyle: { color: "#8b93a7" } }
    });
    return;
  }
  const data = rows
    .map(row => ({ strike: pickStrike(row), score: Number(pickScore(row)) }))
    .filter(row => row.strike !== null && !Number.isNaN(row.score))
    .sort((a, b) => a.strike - b.strike);
  chart.setOption({
    grid: { left: 50, right: 20, top: 20, bottom: 40 },
    tooltip: { trigger: "axis" },
    xAxis: {
      type: "category",
      data: data.map(row => row.strike),
      axisLine: { lineStyle: { color: "#273046" } }
    },
    yAxis: {
      type: "value",
      axisLine: { lineStyle: { color: "#273046" } },
      splitLine: { lineStyle: { color: "#1f2638" } }
    },
    series: [
      {
        name: label,
        type: "bar",
        data: data.map(row => row.score),
        itemStyle: { color }
      }
    ]
  });
}

function buildDerivedChart(chart, rows) {
  if (!chart) return;
  if (!rows || rows.length === 0) {
    chart.clear();
    chart.setOption({
      title: { text: "No data", left: "center", top: "middle", textStyle: { color: "#8b93a7" } }
    });
    return;
  }
  const strikes = Array.from(new Set(rows.map(row => Number(pickStrike(row))))).filter(Number.isFinite).sort((a, b) => a - b);
  const seriesData = {
    CE: new Map(),
    PE: new Map()
  };
  rows.forEach(row => {
    const strike = Number(pickStrike(row));
    if (!Number.isFinite(strike)) return;
    const side = row.side || row.option_type || row.type;
    const value = Number(row.delta_oi_sum5 ?? row.delta_oi_sum_5 ?? row.smoothed_delta_oi ?? 0);
    if (side === "CE" || side === "PE") {
      seriesData[side].set(strike, Number.isFinite(value) ? value : 0);
    }
  });
  chart.setOption({
    grid: { left: 50, right: 20, top: 30, bottom: 40 },
    tooltip: { trigger: "axis" },
    legend: { data: ["CE ΔOI(5)", "PE ΔOI(5)"], textStyle: { color: "#8b93a7" } },
    xAxis: {
      type: "category",
      data: strikes,
      axisLine: { lineStyle: { color: "#273046" } }
    },
    yAxis: {
      type: "value",
      axisLine: { lineStyle: { color: "#273046" } },
      splitLine: { lineStyle: { color: "#1f2638" } }
    },
    series: [
      {
        name: "CE ΔOI(5)",
        type: "bar",
        data: strikes.map(strike => seriesData.CE.get(strike) ?? 0),
        itemStyle: { color: "#7ef7c6" }
      },
      {
        name: "PE ΔOI(5)",
        type: "bar",
        data: strikes.map(strike => seriesData.PE.get(strike) ?? 0),
        itemStyle: { color: "#ffce73" }
      }
    ]
  });
}

function buildHeatmapChart(chart, payload) {
  if (!chart) return;
  const xAxis = payload?.xAxis || [];
  const yAxis = payload?.yAxis || [];
  const data = payload?.data || [];
  if (!xAxis.length || !yAxis.length || !data.length) {
    chart.clear();
    chart.setOption({
      title: { text: "No data", left: "center", top: "middle", textStyle: { color: "#8b93a7" } }
    });
    return;
  }
  chart.setOption({
    grid: { left: 60, right: 20, top: 40, bottom: 40 },
    tooltip: { position: "top" },
    xAxis: { type: "category", data: xAxis, axisLine: { lineStyle: { color: "#273046" } } },
    yAxis: { type: "category", data: yAxis, axisLine: { lineStyle: { color: "#273046" } } },
    visualMap: {
      min: payload?.min ?? 0,
      max: payload?.max ?? 1,
      calculable: true,
      orient: "horizontal",
      left: "center",
      bottom: 0,
      textStyle: { color: "#8b93a7" }
    },
    series: [
      {
        name: "SellerFlow",
        type: "heatmap",
        data,
        emphasis: {
          itemStyle: {
            borderColor: "#fff",
            borderWidth: 1
          }
        }
      }
    ]
  });
}

function buildSpotWallChart(chart, payload) {
  if (!chart) return;
  const timestamps = payload?.timestamps || [];
  const spot = payload?.spot || [];
  const callWall = payload?.callWall || [];
  const putWall = payload?.putWall || [];
  if (!timestamps.length || !spot.length) {
    chart.clear();
    chart.setOption({
      title: { text: "No data", left: "center", top: "middle", textStyle: { color: "#8b93a7" } }
    });
    return;
  }
  chart.setOption({
    grid: { left: 50, right: 20, top: 30, bottom: 40 },
    tooltip: { trigger: "axis" },
    legend: { data: ["Spot", "Call Wall", "Put Wall"], textStyle: { color: "#8b93a7" } },
    xAxis: { type: "category", data: timestamps, axisLine: { lineStyle: { color: "#273046" } } },
    yAxis: { type: "value", axisLine: { lineStyle: { color: "#273046" } }, splitLine: { lineStyle: { color: "#1f2638" } } },
    series: [
      { name: "Spot", type: "line", data: spot, itemStyle: { color: "#4dd4ff" } },
      { name: "Call Wall", type: "line", data: callWall, itemStyle: { color: "#7ef7c6" } },
      { name: "Put Wall", type: "line", data: putWall, itemStyle: { color: "#ff8b8b" } }
    ]
  });
}

function buildEventChart(chart, payload) {
  if (!chart) return;
  const timestamps = payload?.timestamps || [];
  const values = payload?.values || [];
  if (!timestamps.length || !values.length) {
    chart.clear();
    chart.setOption({
      title: { text: "No data", left: "center", top: "middle", textStyle: { color: "#8b93a7" } }
    });
    return;
  }
  chart.setOption({
    grid: { left: 50, right: 20, top: 30, bottom: 40 },
    tooltip: { trigger: "axis" },
    xAxis: { type: "category", data: timestamps, axisLine: { lineStyle: { color: "#273046" } } },
    yAxis: { type: "value", axisLine: { lineStyle: { color: "#273046" } }, splitLine: { lineStyle: { color: "#1f2638" } } },
    series: [
      {
        name: "Event",
        type: "scatter",
        data: values,
        symbolSize: 10,
        itemStyle: { color: "#ffce73" }
      }
    ]
  });
}

function buildNetOiWindowChart(chart, flows) {
  if (!chart) return;
  const labels = ["3m", "6m", "15m", "30m", "60m"];
  const values = labels.map(label => flows?.[label] ?? null);
  const hasData = values.some(value => value !== null && value !== undefined);
  if (!hasData) {
    chart.clear();
    chart.setOption({
      title: { text: "No history yet", left: "center", top: "middle", textStyle: { color: "#8b93a7" } }
    });
    return;
  }
  chart.setOption({
    grid: { left: 50, right: 20, top: 30, bottom: 40 },
    tooltip: { trigger: "axis" },
    xAxis: { type: "category", data: labels, axisLine: { lineStyle: { color: "#273046" } } },
    yAxis: { type: "value", axisLine: { lineStyle: { color: "#273046" } }, splitLine: { lineStyle: { color: "#1f2638" } } },
    series: [
      {
        name: "Net OI Flow",
        type: "bar",
        data: values,
        itemStyle: {
          color: params => (params.value > 0 ? "#7ef7c6" : params.value < 0 ? "#ff8b8b" : "#8b93a7")
        }
      }
    ]
  });
}

function buildNetOiBucketChart(chart, buckets) {
  if (!chart) return;
  if (!buckets?.length) {
    chart.clear();
    chart.setOption({
      title: { text: "No history yet", left: "center", top: "middle", textStyle: { color: "#8b93a7" } }
    });
    return;
  }
  const labels = buckets.map(row => formatIstTime(row.ts_ms));
  chart.setOption({
    grid: { left: 50, right: 20, top: 30, bottom: 40 },
    tooltip: { trigger: "axis" },
    legend: { data: ["Net ΔOI", "ΔPut", "ΔCall"], textStyle: { color: "#8b93a7" } },
    xAxis: { type: "category", data: labels, axisLine: { lineStyle: { color: "#273046" } } },
    yAxis: { type: "value", axisLine: { lineStyle: { color: "#273046" } }, splitLine: { lineStyle: { color: "#1f2638" } } },
    series: [
      { name: "Net ΔOI", type: "line", data: buckets.map(row => row.net), itemStyle: { color: "#4dd4ff" } },
      { name: "ΔPut", type: "line", data: buckets.map(row => row.dPut), itemStyle: { color: "#7ef7c6" } },
      { name: "ΔCall", type: "line", data: buckets.map(row => row.dCall), itemStyle: { color: "#ffce73" } }
    ]
  });
}

function buildPcrChart(chart, buckets) {
  if (!chart) return;
  if (!buckets?.length) {
    chart.clear();
    chart.setOption({
      title: { text: "No history yet", left: "center", top: "middle", textStyle: { color: "#8b93a7" } }
    });
    return;
  }
  const labels = buckets.map(row => formatIstTime(row.ts_ms));
  const pcrSeries = buckets.map(row => (row.callOI ? row.putOI / row.callOI : null));
  chart.setOption({
    grid: { left: 50, right: 20, top: 30, bottom: 40 },
    tooltip: { trigger: "axis" },
    xAxis: { type: "category", data: labels, axisLine: { lineStyle: { color: "#273046" } } },
    yAxis: { type: "value", axisLine: { lineStyle: { color: "#273046" } }, splitLine: { lineStyle: { color: "#1f2638" } } },
    series: [
      {
        name: "PCR",
        type: "line",
        data: pcrSeries,
        itemStyle: { color: "#ffce73" }
      }
    ]
  });
}

function buildOiTotalChart(chart, buckets) {
  if (!chart) return;
  if (!buckets?.length) {
    chart.clear();
    chart.setOption({
      title: { text: "No history yet", left: "center", top: "middle", textStyle: { color: "#8b93a7" } }
    });
    return;
  }
  const labels = buckets.map(row => formatIstTime(row.ts_ms));
  chart.setOption({
    grid: { left: 50, right: 20, top: 30, bottom: 40 },
    tooltip: { trigger: "axis" },
    legend: { data: ["Call OI", "Put OI"], textStyle: { color: "#8b93a7" } },
    xAxis: { type: "category", data: labels, axisLine: { lineStyle: { color: "#273046" } } },
    yAxis: { type: "value", axisLine: { lineStyle: { color: "#273046" } }, splitLine: { lineStyle: { color: "#1f2638" } } },
    series: [
      { name: "Call OI", type: "line", data: buckets.map(row => row.callOI), itemStyle: { color: "#ff8b8b" } },
      { name: "Put OI", type: "line", data: buckets.map(row => row.putOI), itemStyle: { color: "#7ef7c6" } }
    ]
  });
}

function buildNetOiBucketTable(container, buckets) {
  if (!container) return;
  if (!buckets?.length) {
    container.innerHTML = "<div class=\"empty\">No history yet.</div>";
    return;
  }
  const header = [
    "Time",
    "Call OI",
    "Put OI",
    "ΔCall (3m)",
    "ΔPut (3m)",
    "Net Δ"
  ].map(col => `<th>${col}</th>`).join("");
  const body = buckets
    .map(row => `
      <tr>
        <td>${formatIstTime(row.ts_ms)}</td>
        <td>${formatNumber(row.callOI)}</td>
        <td>${formatNumber(row.putOI)}</td>
        <td>${formatSigned(row.dCall)}</td>
        <td>${formatSigned(row.dPut)}</td>
        <td>${formatSigned(row.net)}</td>
      </tr>
    `)
    .join("");
  container.innerHTML = `<table><thead><tr>${header}</tr></thead><tbody>${body}</tbody></table>`;
}

function normalizeExecutionRows(payload) {
  if (!payload) return [];
  if (Array.isArray(payload.rows)) return payload.rows;
  if (Array.isArray(payload)) return payload;
  if (typeof payload !== "object") return [];
  return [
    {
      spread_pct: payload.spread_pct ?? payload.spreadPercent ?? payload.spread,
      oi_min: payload.oi_min ?? payload.oiMin,
      volume_min: payload.volume_min ?? payload.volumeMin,
      max_slippage: payload.max_slippage ?? payload.maxSlippage ?? payload.slippage_est,
      tradable: payload.tradable ?? payload.tradableYesNo ?? payload.is_tradable ?? payload.isTradable
    }
  ];
}

function renderSummary(summary) {
  summaryEls.underlying.textContent = formatValue(summary?.underlying || summary?.UnderlyingName);
  summaryEls.expiry.textContent = formatValue(summary?.expiry || summary?.ExpiryDate);
  summaryEls.atm.textContent = formatValue(summary?.atm_strike || summary?.atm || summary?.AtmStrike);
  summaryEls.spot.textContent = formatValue(summary?.spot || summary?.spot_price || summary?.Spot);
}

function formatWallChangeDetail(event) {
  const payload = event?.payload || {};
  switch (event?.type) {
    case "WALL_SCORE_UP":
      return `Score +${formatValue(payload.delta_score)} (${formatValue(payload.prev_wall_score)} → ${formatValue(payload.wall_score)})`;
    case "WALL_SCORE_DOWN":
      return `Score ${formatValue(payload.delta_score)} (${formatValue(payload.prev_wall_score)} → ${formatValue(payload.wall_score)})`;
    case "WALL_FLIP":
      return `Status ${formatValue(payload.prevStatus)} → ${formatValue(payload.status)}`;
    case "WALL_MIGRATE":
      return `Migrated ${formatValue(payload.prevStrike)} → ${formatValue(payload.strike)}`;
    default:
      return "--";
  }
}

function renderSnapshot(payload) {
  const snapshot = payload?.snapshot || {};
  lastSnapshot = snapshot;
  renderSummary(snapshot.summary);
  if (snapshot?.summary?.underlying && snapshot?.summary?.expiry) {
    lastFlowContext = { underlying: snapshot.summary.underlying, expiry: snapshot.summary.expiry };
  }

  const walls = snapshot.walls || [];
  const sellerflow = snapshot.sellerflow || [];
  const cluster = snapshot.cluster || [];
  const derivedPayload = snapshot.derived || { meta: null, rows: [] };
  const optionChainPayload = snapshot.optionChain || { meta: null, rows: [] };
  const wallChanges = snapshot.wallChanges || [];
  const reversalPayload = snapshot.reversalEngine || {};
  const executionPayload = snapshot.executionGuard || {};
  const uiLayerPayload = snapshot.uiLayer || {};

  buildBarChart(charts.walls, walls, "Wall score", "#7ef7c6");
  buildBarChart(charts.sellerflow, sellerflow, "Seller flow", "#4dd4ff");
  buildBarChart(charts.cluster, cluster, "Dominance", "#ffce73");

  buildTable(tables.walls, walls, ["strike", "wall_score", "side", "oi", "volume"]);
  buildTable(tables.sellerflow, sellerflow, ["strike", "score", "delta", "oi", "side"]);
  buildTable(tables.cluster, cluster, ["strike", "dominance", "side", "oi", "volume"]);

  const derivedRows = derivedPayload?.rows || [];
  const derivedMetaData = derivedPayload?.meta || null;
  if (derivedMetaData) {
    derivedMeta.textContent = `Rolling ΔOI(5), ΔOI%, Vol/OI ±${derivedMetaData.window} strikes (ATM ${formatValue(derivedMetaData.atm_strike)}, step ${formatValue(derivedMetaData.strike_step)})`;
  } else {
    derivedMeta.textContent = "Rolling ΔOI(5), ΔOI%, Vol/OI near ATM.";
  }
  buildDerivedChart(charts.derived, derivedRows);
  buildTable(tables.derived, derivedRows, [
    "strike",
    "side",
    "oi",
    "volume",
    "delta_oi",
    "delta_oi_sum5",
    "delta_oi_pct",
    "vol_to_oi"
  ]);

  const optionMeta = optionChainPayload?.meta || null;
  const optionRows = optionChainPayload?.rows || [];
  if (optionMeta?.atm_strike) {
    optionChainMeta.textContent = `ATM ${formatValue(optionMeta.atm_strike)} ±${formatValue(optionMeta.window)} strikes (step ${formatValue(optionMeta.strike_step)}, spot ${formatValue(optionMeta.spot)})`;
  } else {
    optionChainMeta.textContent = "Latest strikes near ATM from Dhan.";
  }
  buildTable(tables.optionChain, optionRows, [
    "strike",
    "side",
    "ltp",
    "oi",
    "volume",
    "bid",
    "ask",
    "iv",
    "change"
  ]);

  const wallRows = (wallChanges || []).map(event => ({
    time: new Date(event.ts).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", second: "2-digit" }),
    type: event.type,
    strike: event.strike ?? event.payload?.strike ?? "--",
    side: event.payload?.side ?? "--",
    detail: formatWallChangeDetail(event)
  }));
  buildTable(tables.wallChanges, wallRows, ["time", "type", "strike", "side", "detail"]);

  const reversalRows = reversalPayload?.rows || reversalPayload?.signals || [];
  buildTable(tables.reversal, reversalRows, ["side", "confidence", "invalidation", "triggered_at", "reason"]);

  const executionRows = normalizeExecutionRows(executionPayload);
  buildTable(tables.execution, executionRows, ["spread_pct", "oi_min", "volume_min", "max_slippage", "tradable"]);

  buildHeatmapChart(charts.heatmap, uiLayerPayload?.heatmap);
  buildTable(tables.heatmap, uiLayerPayload?.heatmap?.rows || [], ["time", "strike", "seller_flow"]);

  buildSpotWallChart(charts.spotwalls, uiLayerPayload?.spotWallBands);
  buildTable(tables.spotwalls, uiLayerPayload?.spotWallBands?.rows || [], ["time", "spot", "call_wall", "put_wall"]);

  buildEventChart(charts.events, uiLayerPayload?.events);
  const eventRows = uiLayerPayload?.events?.rows || [];
  buildTable(tables.events, eventRows, ["time", "type", "strike", "detail"]);

  buildTable(tables.moduleLatest, uiLayerPayload?.modules?.latest || [], ["module", "signal", "value", "timestamp"]);
  buildTable(tables.moduleTrend, uiLayerPayload?.modules?.trend || [], ["module", "direction", "score", "window"]);
}

function renderFlowSummary(payload) {
  const latest = payload?.latest || null;
  const buckets = payload?.buckets || [];
  buildNetOiWindowChart(charts.netoiWindow, latest?.netFlows);
  buildNetOiBucketChart(charts.netoiBuckets, buckets);
  buildPcrChart(charts.pcr, buckets);
  buildOiTotalChart(charts.oiTotal, buckets);
  buildNetOiBucketTable(tables.netoiBuckets, buckets);

  if (netOiWindowSummary) {
    const callOi = latest?.totalCallOI ?? null;
    const putOi = latest?.totalPutOI ?? null;
    const pcr = latest?.pcr ?? null;
    netOiWindowSummary.textContent = `Total Call OI: ${formatNumber(callOi)} | Total Put OI: ${formatNumber(putOi)} | PCR: ${formatNumber(pcr, 2)}`;
  }
  if (pcrSummary) {
    const pcr = latest?.pcr ?? null;
    pcrSummary.textContent = `PCR: ${formatNumber(pcr, 2)} (as of ${formatIstTime(latest?.ts_ms)})`;
  }
}

async function resolveFlowContext() {
  if (lastFlowContext?.underlying && lastFlowContext?.expiry) return lastFlowContext;
  try {
    const summary = await fetchJson("/api/v1/latest/summary");
    lastFlowContext = { underlying: summary?.underlying || "", expiry: summary?.expiry || "" };
  } catch (err) {
    console.error(err);
  }
  return lastFlowContext;
}

async function loadFlowSummary() {
  if (flowAbortController) flowAbortController.abort();
  const controller = new AbortController();
  flowAbortController = controller;
  try {
    const context = await resolveFlowContext();
    const params = new URLSearchParams();
    if (context?.underlying) params.set("underlying", context.underlying);
    if (context?.expiry) params.set("expiry", context.expiry);
    params.set("bucket", "3m");
    const url = `/api/v1/flow/summary${params.toString() ? `?${params}` : ""}`;
    const payload = await fetchJson(url, { signal: controller.signal });
    renderFlowSummary(payload);
  } catch (err) {
    if (err?.name !== "AbortError") {
      console.error(err);
      renderFlowSummary({ latest: null, buckets: [] });
    }
  }
}

function startFlowPolling() {
  if (flowTimer) return;
  loadFlowSummary();
  flowTimer = setInterval(loadFlowSummary, 12_000);
}

// Market Sentiment Charts
function buildSentimentPieChart(chart, data) {
  if (!chart) return;
  if (!data?.current) {
    chart.clear();
    chart.setOption({
      title: { text: "No data", left: "center", top: "middle", textStyle: { color: "#8b93a7" } }
    });
    return;
  }
  const putOI = data.current.putOI || 0;
  const callOI = data.current.callOI || 0;
  chart.setOption({
    tooltip: {
      trigger: "item",
      formatter: "{a} <br/>{b}: {c} ({d}%)"
    },
    legend: {
      orient: "vertical",
      left: "left",
      textStyle: { color: "#8b93a7" }
    },
    series: [
      {
        name: "Open Interest",
        type: "pie",
        radius: ["40%", "70%"],
        avoidLabelOverlap: false,
        itemStyle: {
          borderRadius: 10,
          borderColor: "#0e111a",
          borderWidth: 2
        },
        label: {
          show: true,
          formatter: "{b}\n{d}%",
          color: "#e6edf3"
        },
        emphasis: {
          label: {
            show: true,
            fontSize: 16,
            fontWeight: "bold"
          }
        },
        data: [
          { value: putOI, name: "Put OI", itemStyle: { color: "#7ef7c6" } },
          { value: callOI, name: "Call OI", itemStyle: { color: "#ff8b8b" } }
        ]
      }
    ]
  });
}

function buildSentimentBarChart(chart, data) {
  if (!chart) return;
  if (!data?.current) {
    chart.clear();
    chart.setOption({
      title: { text: "No data", left: "center", top: "middle", textStyle: { color: "#8b93a7" } }
    });
    return;
  }
  const putOI = data.current.putOI || 0;
  const callOI = data.current.callOI || 0;
  chart.setOption({
    grid: { left: 80, right: 20, top: 30, bottom: 40 },
    tooltip: { trigger: "axis", axisPointer: { type: "shadow" } },
    xAxis: {
      type: "value",
      axisLine: { lineStyle: { color: "#273046" } },
      splitLine: { lineStyle: { color: "#1f2638" } }
    },
    yAxis: {
      type: "category",
      data: ["Put OI", "Call OI"],
      axisLine: { lineStyle: { color: "#273046" } }
    },
    series: [
      {
        name: "Open Interest",
        type: "bar",
        data: [
          { value: putOI, itemStyle: { color: "#7ef7c6" } },
          { value: callOI, itemStyle: { color: "#ff8b8b" } }
        ],
        label: {
          show: true,
          position: "right",
          formatter: params => formatNumber(params.value),
          color: "#e6edf3"
        }
      }
    ]
  });
}

function buildDeltaOiChart(chart, data) {
  if (!chart) return;
  if (!data?.history?.length) {
    chart.clear();
    chart.setOption({
      title: { text: "No history yet", left: "center", top: "middle", textStyle: { color: "#8b93a7" } }
    });
    return;
  }
  const history = data.history.slice().reverse();
  const labels = history.map(row => formatIstTime(row.ts_ms));
  chart.setOption({
    grid: { left: 60, right: 20, top: 30, bottom: 40 },
    tooltip: { trigger: "axis" },
    legend: { data: ["PCR", "Δ Call OI", "Δ Put OI"], textStyle: { color: "#8b93a7" } },
    xAxis: { type: "category", data: labels, axisLine: { lineStyle: { color: "#273046" } } },
    yAxis: [
      {
        type: "value",
        name: "PCR",
        position: "left",
        axisLine: { lineStyle: { color: "#273046" } },
        splitLine: { lineStyle: { color: "#1f2638" } }
      },
      {
        type: "value",
        name: "OI Change",
        position: "right",
        axisLine: { lineStyle: { color: "#273046" } },
        splitLine: { show: false }
      }
    ],
    series: [
      {
        name: "PCR",
        type: "line",
        yAxisIndex: 0,
        data: history.map(row => row.pcr),
        itemStyle: { color: "#ffce73" },
        smooth: true
      },
      {
        name: "Δ Call OI",
        type: "bar",
        yAxisIndex: 1,
        data: history.map(row => row.deltaCallOI),
        itemStyle: { color: "#ff8b8b" }
      },
      {
        name: "Δ Put OI",
        type: "bar",
        yAxisIndex: 1,
        data: history.map(row => row.deltaPutOI),
        itemStyle: { color: "#7ef7c6" }
      }
    ]
  });
}

function buildPcrWindowsTable(container, windows) {
  if (!container) return;
  if (!windows?.length) {
    container.innerHTML = "<div class=\"empty\">No window data available.</div>";
    return;
  }
  const header = ["Window", "Compared To", "Δ Call OI", "Δ Put OI", "Δ (Put−Call)", "Dominance"]
    .map(col => `<th>${col}</th>`).join("");
  const body = windows
    .map(row => `
      <tr>
        <td>${row.window}</td>
        <td>${row.comparedTo}</td>
        <td>${row.deltaCallOI !== null ? formatSigned(row.deltaCallOI) : "—"}</td>
        <td>${row.deltaPutOI !== null ? formatSigned(row.deltaPutOI) : "—"}</td>
        <td>${row.netDelta !== null ? formatSigned(row.netDelta) : "—"}</td>
        <td>${row.dominance}</td>
      </tr>
    `)
    .join("");
  container.innerHTML = `<table><thead><tr>${header}</tr></thead><tbody>${body}</tbody></table>`;
}

function buildPcrHistoryTable(container, history) {
  if (!container) return;
  if (!history?.length) {
    container.innerHTML = "<div class=\"empty\">No history available.</div>";
    return;
  }
  const header = ["Time", "PCR", "Put OI", "Call OI", "Diff", "ΔPCR", "Change", "Dominance", "Sentiment"]
    .map(col => `<th>${col}</th>`).join("");
  const body = history
    .map(row => {
      const time = new Date(row.ts_ms).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
      const deltaPutOI = row.deltaPutOI !== undefined ? formatSigned(row.deltaPutOI) : "—";
      const deltaCallOI = row.deltaCallOI !== undefined ? formatSigned(row.deltaCallOI) : "—";
      return `
        <tr>
          <td>${time}</td>
          <td>${row.pcr !== null ? row.pcr.toFixed(2) : "—"}</td>
          <td>${formatNumber(row.putOI)} (${deltaPutOI})</td>
          <td>${formatNumber(row.callOI)} (${deltaCallOI})</td>
          <td>${formatSigned(row.diff)}</td>
          <td>${row.deltaPcr !== null ? row.deltaPcr.toFixed(2) : "—"}</td>
          <td>${row.change}</td>
          <td>${row.dominance}</td>
          <td>${row.sentiment}</td>
        </tr>
      `;
    })
    .join("");
  container.innerHTML = `<table><thead><tr>${header}</tr></thead><tbody>${body}</tbody></table>`;
}

function renderSentimentData(data) {
  if (!data?.current) {
    if (sentimentElements.summary) sentimentElements.summary.textContent = "PCR: -- | Sentiment: --";
    if (sentimentElements.pcrValue) sentimentElements.pcrValue.textContent = "--";
    if (sentimentElements.label) sentimentElements.label.textContent = "--";
    if (sentimentElements.putOi) sentimentElements.putOi.textContent = "--";
    if (sentimentElements.callOi) sentimentElements.callOi.textContent = "--";
    return;
  }
  
  const current = data.current;
  const pcr = current.pcr !== null ? current.pcr.toFixed(2) : "--";
  const sentiment = current.sentiment || "--";
  
  if (sentimentElements.summary) {
    sentimentElements.summary.textContent = `PCR: ${pcr} | Sentiment: ${sentiment}`;
  }
  if (sentimentElements.pcrValue) {
    sentimentElements.pcrValue.textContent = pcr;
  }
  if (sentimentElements.label) {
    sentimentElements.label.textContent = sentiment;
    sentimentElements.label.className = "sentiment-label " + sentiment.toLowerCase();
  }
  if (sentimentElements.putOi) {
    sentimentElements.putOi.textContent = formatNumber(current.putOI);
  }
  if (sentimentElements.callOi) {
    sentimentElements.callOi.textContent = formatNumber(current.callOI);
  }
  
  buildSentimentPieChart(charts.sentimentPie, data);
  buildSentimentBarChart(charts.sentimentBar, data);
  buildDeltaOiChart(charts.deltaOi, data);
  buildPcrWindowsTable(tables.pcrWindows, data.windows);
  buildPcrHistoryTable(tables.pcrHistory, data.history);
}

let sentimentTimer = null;
let sentimentAbortController = null;

async function loadSentimentData() {
  if (sentimentAbortController) sentimentAbortController.abort();
  const controller = new AbortController();
  sentimentAbortController = controller;
  try {
    const context = await resolveFlowContext();
    const params = new URLSearchParams();
    if (context?.underlying) params.set("underlying", context.underlying);
    if (context?.expiry) params.set("expiry", context.expiry);
    const url = `/api/v1/pcr/history${params.toString() ? `?${params}` : ""}`;
    const payload = await fetchJson(url, { signal: controller.signal });
    renderSentimentData(payload);
  } catch (err) {
    if (err?.name !== "AbortError") {
      console.error(err);
      renderSentimentData({ current: null, history: [], windows: [] });
    }
  }
}

function startSentimentPolling() {
  if (sentimentTimer) return;
  loadSentimentData();
  sentimentTimer = setInterval(loadSentimentData, 60_000);
}

// Option Buyer Signals Charts
function buildPremiumHeatmap(chart, data, window) {
  if (!chart) return;
  if (!data?.heatmap?.length) {
    chart.clear();
    chart.setOption({
      title: { text: "No premium data yet", left: "center", top: "middle", textStyle: { color: "#8b93a7" } }
    });
    return;
  }

  const strikes = [...new Set(data.heatmap.flatMap(h => h.strikes.map(s => `${s.strike} ${s.side}`)))].sort();
  const times = data.heatmap.map(h => formatIstTime(h.ts_ms));
  
  const heatmapData = [];
  data.heatmap.forEach((timeSlot, timeIdx) => {
    timeSlot.strikes.forEach(strike => {
      const strikeIdx = strikes.indexOf(`${strike.strike} ${strike.side}`);
      if (strikeIdx >= 0 && strike.pct_change != null) {
        heatmapData.push([timeIdx, strikeIdx, strike.pct_change.toFixed(2)]);
      }
    });
  });

  chart.setOption({
    tooltip: {
      position: "top",
      formatter: params => {
        const [timeIdx, strikeIdx, value] = params.data;
        return `${times[timeIdx]}<br/>${strikes[strikeIdx]}<br/>Change: ${value}%`;
      }
    },
    grid: { left: 100, right: 20, top: 30, bottom: 60 },
    xAxis: {
      type: "category",
      data: times,
      splitArea: { show: true },
      axisLabel: { rotate: 45, color: "#8b93a7" }
    },
    yAxis: {
      type: "category",
      data: strikes,
      splitArea: { show: true },
      axisLabel: { color: "#8b93a7" }
    },
    visualMap: {
      min: -10,
      max: 10,
      calculable: true,
      orient: "horizontal",
      left: "center",
      bottom: "0",
      inRange: {
        color: ["#ff6b6b", "#ffce73", "#7ef7c6"]
      },
      textStyle: { color: "#8b93a7" }
    },
    series: [
      {
        name: "Premium Change %",
        type: "heatmap",
        data: heatmapData,
        label: { show: false },
        emphasis: {
          itemStyle: {
            shadowBlur: 10,
            shadowColor: "rgba(0, 0, 0, 0.5)"
          }
        }
      }
    ]
  });
}

function buildVolOiChart(chart, data) {
  if (!chart) return;
  if (!data?.data?.length) {
    chart.clear();
    chart.setOption({
      title: { text: "No Vol/OI data yet", left: "center", top: "middle", textStyle: { color: "#8b93a7" } }
    });
    return;
  }

  const latest = data.data[0];
  const callStrikes = latest.strikes.filter(s => s.side === "CE").sort((a, b) => a.strike - b.strike);
  const putStrikes = latest.strikes.filter(s => s.side === "PE").sort((a, b) => a.strike - b.strike);

  const strikes = callStrikes.map(s => s.strike);
  const callVolOi = callStrikes.map(s => s.vol_oi_ratio);
  const putVolOi = putStrikes.map(s => s.vol_oi_ratio);

  chart.setOption({
    grid: { left: 60, right: 60, top: 50, bottom: 40 },
    tooltip: { trigger: "axis" },
    legend: { data: ["Call Vol/OI", "Put Vol/OI", "Threshold (2.0)"], textStyle: { color: "#8b93a7" } },
    xAxis: {
      type: "category",
      data: strikes,
      axisLabel: { rotate: 45, color: "#8b93a7" }
    },
    yAxis: {
      type: "value",
      name: "Vol/OI Ratio",
      axisLine: { lineStyle: { color: "#273046" } },
      splitLine: { lineStyle: { color: "#1f2638" } }
    },
    series: [
      {
        name: "Call Vol/OI",
        type: "bar",
        data: callVolOi,
        itemStyle: { color: "#ff8b8b" }
      },
      {
        name: "Put Vol/OI",
        type: "bar",
        data: putVolOi,
        itemStyle: { color: "#7ef7c6" }
      },
      {
        name: "Threshold (2.0)",
        type: "line",
        data: strikes.map(() => 2.0),
        lineStyle: { color: "#ffce73", type: "dashed", width: 2 },
        symbol: "none"
      }
    ]
  });
}

function buildIvPercentileChart(chart, data) {
  if (!chart) return;
  if (!data?.history?.length) {
    chart.clear();
    chart.setOption({
      title: { text: "No IV history yet", left: "center", top: "middle", textStyle: { color: "#8b93a7" } }
    });
    return;
  }

  const labels = data.history.map(row => formatIstTime(row.minute_ts));
  const ivPercentiles = data.history.map(row => row.iv_percentile);
  const atmCallIV = data.history.map(row => row.atm_call_iv);
  const atmPutIV = data.history.map(row => row.atm_put_iv);

  chart.setOption({
    grid: { left: 60, right: 60, top: 50, bottom: 40 },
    tooltip: { trigger: "axis" },
    legend: { data: ["IV Percentile", "ATM Call IV", "ATM Put IV"], textStyle: { color: "#8b93a7" } },
    xAxis: {
      type: "category",
      data: labels,
      axisLabel: { rotate: 45, color: "#8b93a7" }
    },
    yAxis: [
      {
        type: "value",
        name: "IV Percentile",
        position: "left",
        axisLine: { lineStyle: { color: "#273046" } },
        splitLine: { lineStyle: { color: "#1f2638" } }
      },
      {
        type: "value",
        name: "IV Value",
        position: "right",
        axisLine: { lineStyle: { color: "#273046" } },
        splitLine: { show: false }
      }
    ],
    series: [
      {
        name: "IV Percentile",
        type: "line",
        yAxisIndex: 0,
        data: ivPercentiles,
        itemStyle: { color: "#4dd4ff" },
        smooth: true,
        areaStyle: { opacity: 0.3 }
      },
      {
        name: "ATM Call IV",
        type: "line",
        yAxisIndex: 1,
        data: atmCallIV,
        itemStyle: { color: "#ff8b8b" },
        smooth: true
      },
      {
        name: "ATM Put IV",
        type: "line",
        yAxisIndex: 1,
        data: atmPutIV,
        itemStyle: { color: "#7ef7c6" },
        smooth: true
      }
    ]
  });
}

function renderSignalBox(container, signals, type) {
  if (!container) return;
  if (!signals?.length) {
    container.innerHTML = '<div class="empty-signals">No signals detected</div>';
    return;
  }

  const html = signals.map(signal => `
    <div class="signal-item ${signal.strength.toLowerCase()}">
      <span class="signal-badge ${signal.strength.toLowerCase()}">${signal.strength}</span>
      <div class="signal-text">${signal.message || signal.type}</div>
      <div class="signal-meta">${signal.strike ? `Strike: ${signal.strike} ${signal.side}` : ""}</div>
    </div>
  `).join("");

  container.innerHTML = html;
}

function formatTriggerTimestamp(timestamp) {
  if (!timestamp) return "Unknown";
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return "Unknown";
  const dateLabel = date.toLocaleDateString("en-IN");
  const timeLabel = date.toLocaleTimeString("en-IN", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false
  });
  return `${dateLabel} ${timeLabel}`;
}

async function renderTradeRecommendations() {
  if (!buyerSignalElements.tradeRecommendations) return;
  
  try {
    const context = await resolveFlowContext();
    const params = new URLSearchParams();
    if (context?.underlying) params.set("underlying", context.underlying);
    if (context?.expiry) params.set("expiry", context.expiry);
    
    const data = await fetchJson(`/api/v1/buyer/combined-signals?${params}`);
    
    if (!data?.recommendations?.length) {
      buyerSignalElements.tradeRecommendations.innerHTML = `
        <div class="no-recommendations">
          <div class="no-recommendations-title">No High-Confidence Trades Available</div>
          <div class="no-recommendations-text">
            Waiting for optimal market conditions...<br/>
            The system is analyzing premium momentum, Vol/OI ratios, and IV levels.<br/>
            Check back in a few minutes or during high volatility windows (9:30-10:30 AM, 2:00-3:30 PM).
          </div>
        </div>
      `;
      return;
    }
    
    const overallScore = parseFloat(data.overallConfidence);
    const overallLabel = overallScore >= 7 ? "HIGH CONFIDENCE" : overallScore >= 5 ? "MODERATE CONFIDENCE" : "LOW CONFIDENCE";
    
    let html = `
      <div class="overall-confidence-banner">
        <div class="overall-confidence-title">Trade Confidence Score</div>
        <div class="overall-confidence-score">${data.overallConfidence}/10</div>
        <div class="overall-confidence-subtitle">${overallLabel}</div>
      </div>
    `;
    
    data.recommendations.forEach((rec, index) => {
      const confidenceClass = rec.confidence.toLowerCase().replace(" ", "-");
      const rankClass = `rank-${index + 1}`;
      const triggerTimestamp = rec.triggeredAt ?? data.timestamp;
      const triggerLabel = formatTriggerTimestamp(triggerTimestamp);
      
      html += `
        <div class="recommendation-card ${confidenceClass}-confidence">
          <div class="recommendation-rank ${rankClass}">#${index + 1}</div>
          
          <div class="recommendation-header">
            <div class="recommendation-title">
              ${rec.side === "CE" ? "📈" : "📉"} ${rec.action}
              <span class="recommendation-badge ${confidenceClass}">${rec.confidence}</span>
            </div>
            <div class="recommendation-trigger">
              Triggered: <span>${triggerLabel}</span>
            </div>
            <div class="confidence-display">
              <div class="confidence-score-large">${rec.score}</div>
              <div class="confidence-label">Score</div>
            </div>
          </div>
          
          <div class="trade-action-box">
            <div class="trade-action-title">Recommended Trade Parameters</div>
            <div class="trade-params">
              <div class="trade-param">
                <div class="trade-param-label">Entry Price</div>
                <div class="trade-param-value entry">₹${rec.entry}</div>
              </div>
              <div class="trade-param">
                <div class="trade-param-label">Target</div>
                <div class="trade-param-value target">₹${rec.target}</div>
              </div>
              <div class="trade-param">
                <div class="trade-param-label">Stop Loss</div>
                <div class="trade-param-value stoploss">₹${rec.stopLoss}</div>
              </div>
              <div class="trade-param">
                <div class="trade-param-label">Risk:Reward</div>
                <div class="trade-param-value rr">1:${rec.rrRatio}</div>
              </div>
            </div>
          </div>
          
          <div class="signals-grid">
      `;
      
      rec.signals.forEach(signal => {
        html += `
          <div class="signal-row ${signal.status}">
            <div class="signal-icon"></div>
            <div class="signal-message">${signal.message}</div>
          </div>
        `;
      });
      
      html += `
          </div>
        </div>
      `;
    });
    
    buyerSignalElements.tradeRecommendations.innerHTML = html;
  } catch (err) {
    console.error("Error loading trade recommendations:", err);
    if (buyerSignalElements.tradeRecommendations) {
      buyerSignalElements.tradeRecommendations.innerHTML = `
        <div class="no-recommendations">
          <div class="no-recommendations-title">Unable to Load Recommendations</div>
          <div class="no-recommendations-text">
            ${err.message || "Please try again in a moment."}
          </div>
        </div>
      `;
    }
  }
}

function renderBuyerSignals(premiumData, volOiData, ivData) {
  const window = buyerSignalElements.heatmapWindowSelect?.value || "5m";
  buildPremiumHeatmap(charts.premiumHeatmap, premiumData, window);

  const premiumSignals = [];
  if (premiumData?.heatmap?.length) {
    const latest = premiumData.heatmap[0];
    latest.strikes.forEach(s => {
      if (s.pct_change > 10) {
        premiumSignals.push({
          type: "PREMIUM_SURGE",
          message: `${s.strike} ${s.side} premium surged ${s.pct_change.toFixed(1)}%`,
          strength: s.pct_change > 20 ? "STRONG" : "MODERATE",
          strike: s.strike,
          side: s.side
        });
      }
    });
  }
  renderSignalBox(buyerSignalElements.premiumSignals, premiumSignals, "premium");

  buildVolOiChart(charts.volOi, volOiData);
  renderSignalBox(buyerSignalElements.volOiSignals, volOiData?.signals || [], "voloi");

  buildIvPercentileChart(charts.ivPercentile, ivData);
  
  if (ivData?.current) {
    const current = ivData.current;
    if (buyerSignalElements.ivPercentileValue) {
      buyerSignalElements.ivPercentileValue.textContent = current.iv_percentile ? `${current.iv_percentile.toFixed(1)}%` : "--";
    }
    if (buyerSignalElements.ivPercentileLabel) {
      const label = current.iv_percentile < 30 ? "Low" : current.iv_percentile > 70 ? "High" : "Moderate";
      const className = current.iv_percentile >= 20 && current.iv_percentile <= 50 ? "favorable" : current.iv_percentile > 80 ? "expensive" : "neutral";
      buyerSignalElements.ivPercentileLabel.textContent = label;
      buyerSignalElements.ivPercentileLabel.className = `iv-label ${className}`;
    }
    if (buyerSignalElements.ivRankValue) {
      buyerSignalElements.ivRankValue.textContent = current.iv_rank ? current.iv_rank.toFixed(2) : "--";
    }
    if (buyerSignalElements.ivSkewValue) {
      buyerSignalElements.ivSkewValue.textContent = current.iv_skew ? current.iv_skew.toFixed(2) : "--";
    }
    if (buyerSignalElements.ivSkewLabel) {
      const skewLabel = current.iv_skew > 5 ? "Put Bias" : current.iv_skew < -5 ? "Call Bias" : "Neutral";
      buyerSignalElements.ivSkewLabel.textContent = skewLabel;
      buyerSignalElements.ivSkewLabel.className = "iv-label neutral";
    }
  }
  
  renderSignalBox(buyerSignalElements.ivSignals, ivData?.signals || [], "iv");

  renderTradeRecommendations();
}

let buyerSignalsTimer = null;
let buyerSignalsAbortController = null;

async function loadBuyerSignals() {
  if (buyerSignalsAbortController) buyerSignalsAbortController.abort();
  const controller = new AbortController();
  buyerSignalsAbortController = controller;
  
  try {
    const context = await resolveFlowContext();
    const params = new URLSearchParams();
    if (context?.underlying) params.set("underlying", context.underlying);
    if (context?.expiry) params.set("expiry", context.expiry);
    
    const window = buyerSignalElements.heatmapWindowSelect?.value || "5m";
    params.set("window", window);
    
    const [premiumData, volOiData, ivData] = await Promise.all([
      fetchJson(`/api/v1/buyer/premium-heatmap?${params}`, { signal: controller.signal }),
      fetchJson(`/api/v1/buyer/vol-oi-divergence?${params}`, { signal: controller.signal }),
      fetchJson(`/api/v1/buyer/iv-percentile?${params}`, { signal: controller.signal })
    ]);
    
    renderBuyerSignals(premiumData, volOiData, ivData);
  } catch (err) {
    if (err?.name !== "AbortError") {
      console.error(err);
      renderBuyerSignals({}, {}, {});
    }
  }
}

function startBuyerSignalsPolling() {
  if (buyerSignalsTimer) return;
  loadBuyerSignals();
  buyerSignalsTimer = setInterval(loadBuyerSignals, 30_000);
}

if (buyerSignalElements.heatmapWindowSelect) {
  buyerSignalElements.heatmapWindowSelect.addEventListener("change", () => {
    loadBuyerSignals();
  });
}

let reversalSignalsTimer = null;
let reversalSignalsAbortController = null;

async function loadReversalSignals() {
  if (reversalSignalsAbortController) reversalSignalsAbortController.abort();
  const controller = new AbortController();
  reversalSignalsAbortController = controller;
  
  try {
    const context = await resolveFlowContext();
    const params = new URLSearchParams();
    if (context?.underlying) params.set("underlying", context.underlying);
    if (context?.expiry) params.set("expiry", context.expiry);
    
    const data = await fetchJson(`/api/v1/reversal/all-signals?${params}`, { signal: controller.signal });
    renderReversalSignals(data);
  } catch (err) {
    if (err?.name !== "AbortError") {
      console.error("Error loading reversal signals:", err);
      renderReversalSignals({});
    }
  }
}

function renderReversalSignals(data) {
  if (!data || data.error) {
    Object.values(reversalSignalElements).forEach(el => {
      if (el) el.innerHTML = `
        <div class="no-reversal-data">
          <div class="no-reversal-data-title">No Reversal Data Available</div>
          <div class="no-reversal-data-text">
            ${data?.error || "Waiting for market data..."}<br/>
            Check back in a few minutes.
          </div>
        </div>
      `;
    });
    return;
  }

  if (reversalSignalElements.combinedReversalScore) {
    const confidenceClass = data.reversalConfidence?.toLowerCase() || "low";
    let html = `
      <div class="reversal-score-display">${data.combinedReversalScore || 0}/10</div>
      <div class="reversal-confidence-label ${confidenceClass}">${data.reversalConfidence || "LOW"} CONFIDENCE</div>
    `;
    
    if (data.reversalSignals?.length > 0) {
      html += '<div class="reversal-signals-list">';
      data.reversalSignals.forEach(signal => {
        html += `<div class="reversal-signal-item">${signal}</div>`;
      });
      html += '</div>';
    }
    
    reversalSignalElements.combinedReversalScore.innerHTML = html;
  }

  if (reversalSignalElements.oiMatrix && data.oiMatrix) {
    const matrix = data.oiMatrix;
    let html = '';
    
    html += '<div class="oi-quadrant bullish">';
    html += '<div class="oi-quadrant-header">📈 Long Buildup (Bullish)</div>';
    if (matrix.longBuildup?.length > 0) {
      html += '<div class="oi-strike-list">';
      matrix.longBuildup.forEach(item => {
        html += `
          <div class="oi-strike-item">
            <div class="oi-strike-info">
              <div class="oi-strike-number">${item.strike} ${item.side}</div>
              <div class="oi-strike-detail">OI Change: +${(item.oiChange / 1000000).toFixed(2)}M (+${item.oiChangePct}%)</div>
            </div>
            <span class="oi-strength-badge ${item.strength.toLowerCase()}">${item.strength}</span>
          </div>
        `;
      });
      html += '</div>';
    } else {
      html += '<div class="oi-strike-detail">No significant long buildup detected</div>';
    }
    html += '</div>';
    
    html += '<div class="oi-quadrant bearish">';
    html += '<div class="oi-quadrant-header">📉 Short Buildup (Bearish)</div>';
    if (matrix.shortBuildup?.length > 0) {
      html += '<div class="oi-strike-list">';
      matrix.shortBuildup.forEach(item => {
        html += `
          <div class="oi-strike-item">
            <div class="oi-strike-info">
              <div class="oi-strike-number">${item.strike} ${item.side}</div>
              <div class="oi-strike-detail">OI Change: +${(item.oiChange / 1000000).toFixed(2)}M (+${item.oiChangePct}%)</div>
            </div>
            <span class="oi-strength-badge ${item.strength.toLowerCase()}">${item.strength}</span>
          </div>
        `;
      });
      html += '</div>';
    } else {
      html += '<div class="oi-strike-detail">No significant short buildup detected</div>';
    }
    html += '</div>';
    
    html += '<div class="oi-quadrant bearish">';
    html += '<div class="oi-quadrant-header">⚠️ Long Unwinding (Bearish)</div>';
    if (matrix.longUnwinding?.length > 0) {
      html += '<div class="oi-strike-list">';
      matrix.longUnwinding.forEach(item => {
        html += `
          <div class="oi-strike-item">
            <div class="oi-strike-info">
              <div class="oi-strike-number">${item.strike} ${item.side}</div>
              <div class="oi-strike-detail">OI Change: ${(item.oiChange / 1000000).toFixed(2)}M (${item.oiChangePct}%)</div>
            </div>
            <span class="oi-strength-badge ${item.strength.toLowerCase()}">${item.strength}</span>
          </div>
        `;
      });
      html += '</div>';
    } else {
      html += '<div class="oi-strike-detail">No significant long unwinding detected</div>';
    }
    html += '</div>';
    
    html += '<div class="oi-quadrant bullish">';
    html += '<div class="oi-quadrant-header">✅ Short Unwinding (Bullish)</div>';
    if (matrix.shortUnwinding?.length > 0) {
      html += '<div class="oi-strike-list">';
      matrix.shortUnwinding.forEach(item => {
        html += `
          <div class="oi-strike-item">
            <div class="oi-strike-info">
              <div class="oi-strike-number">${item.strike} ${item.side}</div>
              <div class="oi-strike-detail">OI Change: ${(item.oiChange / 1000000).toFixed(2)}M (${item.oiChangePct}%)</div>
            </div>
            <span class="oi-strength-badge ${item.strength.toLowerCase()}">${item.strength}</span>
          </div>
        `;
      });
      html += '</div>';
    } else {
      html += '<div class="oi-strike-detail">No significant short unwinding detected</div>';
    }
    html += '</div>';
    
    reversalSignalElements.oiMatrix.innerHTML = html;
  }

  if (reversalSignalElements.gammaSqueeze && data.gammaSqueezeSignal) {
    const gamma = data.gammaSqueezeSignal;
    const activeClass = gamma.squeezeActive ? "active" : "";
    
    let html = `
      <div class="gamma-squeeze-alert ${activeClass}">
        <div class="gamma-squeeze-title">${gamma.squeezeActive ? "🔥 GAMMA SQUEEZE DETECTED!" : "No Gamma Squeeze"}</div>
        <div class="gamma-squeeze-probability">${gamma.squeezeProbability}%</div>
        <div>Squeeze Probability</div>
      </div>
      
      <div class="gamma-squeeze-details">
        <div class="gamma-detail-item">
          <div class="gamma-detail-label">Max Gamma Strike</div>
          <div class="gamma-detail-value">${gamma.maxGammaStrike}</div>
        </div>
        <div class="gamma-detail-item">
          <div class="gamma-detail-label">Current Spot</div>
          <div class="gamma-detail-value">${gamma.currentSpot}</div>
        </div>
        <div class="gamma-detail-item">
          <div class="gamma-detail-label">Distance</div>
          <div class="gamma-detail-value">${gamma.distance} pts</div>
        </div>
        <div class="gamma-detail-item">
          <div class="gamma-detail-label">Squeeze Direction</div>
          <div class="gamma-detail-value">${gamma.squeezeDirection}</div>
        </div>
        <div class="gamma-detail-item">
          <div class="gamma-detail-label">Expected Move</div>
          <div class="gamma-detail-value">${gamma.expectedMove} pts</div>
        </div>
        <div class="gamma-detail-item">
          <div class="gamma-detail-label">Gamma Exposure</div>
          <div class="gamma-detail-value">${gamma.maxGammaValue}B</div>
        </div>
      </div>
      
      <div class="gamma-recommendation">
        → ${gamma.recommendation}
      </div>
    `;
    
    reversalSignalElements.gammaSqueeze.innerHTML = html;
  }

  if (reversalSignalElements.deltaOiHeatmap && data.deltaOiSignals) {
    let html = '<table class="delta-oi-table">';
    html += '<thead><tr>';
    html += '<th>Strike</th><th>Call Δ OI</th><th>Put Δ OI</th><th>Net Δ OI</th><th>Signal</th>';
    html += '</tr></thead><tbody>';
    
    if (data.deltaOiSignals.length > 0) {
      data.deltaOiSignals.forEach(item => {
        const signalClass = item.signal.toLowerCase().replace("_", "-");
        html += '<tr>';
        html += `<td><strong>${item.strike}</strong></td>`;
        html += `<td>${(item.callDeltaOi / 1000000).toFixed(2)}M</td>`;
        html += `<td>${(item.putDeltaOi / 1000000).toFixed(2)}M</td>`;
        html += `<td><strong>${(item.netDeltaOi / 1000000).toFixed(2)}M</strong></td>`;
        html += `<td><span class="delta-oi-signal-badge ${signalClass}">${item.signal.replace("_", " ")}</span></td>`;
        html += '</tr>';
      });
    } else {
      html += '<tr><td colspan="5" style="text-align:center;padding:40px;">No significant institutional flow detected</td></tr>';
    }
    
    html += '</tbody></table>';
    reversalSignalElements.deltaOiHeatmap.innerHTML = html;
  }

  if (reversalSignalElements.pcrDivergence && data.pcrDivergenceSignal) {
    const pcr = data.pcrDivergenceSignal;
    const extremeClass = pcr.extreme === "EXTREMELY_BULLISH" ? "bullish" : pcr.extreme === "EXTREMELY_BEARISH" ? "bearish" : "";
    
    let html = '<div class="pcr-current-status">';
    html += `
      <div class="pcr-status-card">
        <div class="pcr-status-label">Current PCR</div>
        <div class="pcr-status-value">${pcr.currentPcr}</div>
      </div>
      <div class="pcr-status-card">
        <div class="pcr-status-label">Trend</div>
        <div class="pcr-status-value">${pcr.trend}</div>
      </div>
      <div class="pcr-status-card">
        <div class="pcr-status-label">Sentiment</div>
        <div class="pcr-status-value">${pcr.extreme.replace("_", " ")}</div>
      </div>
      <div class="pcr-status-card">
        <div class="pcr-status-label">Reversal Probability</div>
        <div class="pcr-status-value">${pcr.reversalProbability}%</div>
      </div>
    </div>`;
    
    if (pcr.reversalSignal !== "NO_SIGNAL") {
      html += `
        <div class="pcr-extreme-alert ${extremeClass}">
          <div style="font-size:1.5rem;font-weight:700;margin-bottom:12px;">🚨 REVERSAL SIGNAL</div>
          <div style="font-size:1.2rem;">${pcr.reversalSignal.replace("_", " ")}</div>
          <div style="margin-top:12px;font-size:0.95rem;opacity:0.8;">
            ${pcr.extreme === "EXTREMELY_BULLISH" ? "Market too bullish, expect pullback" : "Market too bearish, expect bounce"}
          </div>
        </div>
      `;
    }
    
    reversalSignalElements.pcrDivergence.innerHTML = html;
  }

  if (reversalSignalElements.ivRankReversal && data.ivRankSignal) {
    const iv = data.ivRankSignal;
    const zoneClass = iv.zone.toLowerCase().replace("_", "-");
    
    let html = `
      <div class="iv-rank-gauge">
        <div class="iv-rank-value-display">${iv.ivPercentile}%</div>
        <div class="iv-rank-zone-label ${zoneClass}">${iv.zone.replace("_", " ")}</div>
      </div>
      
      <div class="iv-rank-details">
        <div class="iv-rank-detail-card">
          <div class="iv-rank-detail-label">IV Rank</div>
          <div class="iv-rank-detail-value">${iv.ivRank}%</div>
        </div>
        <div class="iv-rank-detail-card">
          <div class="iv-rank-detail-label">ATM Call IV</div>
          <div class="iv-rank-detail-value">${iv.atmCallIv}%</div>
        </div>
        <div class="iv-rank-detail-card">
          <div class="iv-rank-detail-label">ATM Put IV</div>
          <div class="iv-rank-detail-value">${iv.atmPutIv}%</div>
        </div>
        <div class="iv-rank-detail-card">
          <div class="iv-rank-detail-label">Expansion Probability</div>
          <div class="iv-rank-detail-value">${iv.expansionProbability}%</div>
        </div>
        <div class="iv-rank-detail-card">
          <div class="iv-rank-detail-label">Expected IV Move</div>
          <div class="iv-rank-detail-value">${iv.expectedIvMove}</div>
        </div>
        <div class="iv-rank-detail-card">
          <div class="iv-rank-detail-label">Signal</div>
          <div class="iv-rank-detail-value">${iv.signal.replace("_", " ")}</div>
        </div>
      </div>
    `;
    
    if (iv.zone === "BUY_ZONE") {
      html += `
        <div class="iv-expansion-alert">
          <div style="font-size:1.3rem;font-weight:700;margin-bottom:12px;">✅ IV EXPANSION ZONE</div>
          <div style="font-size:1rem;">Options are cheap! IV likely to expand ${iv.expectedIvMove}</div>
          <div style="margin-top:12px;font-size:0.9rem;opacity:0.8;">
            Buy options now and profit from IV expansion even if spot doesn't move much
          </div>
        </div>
      `;
    } else if (iv.zone === "SELL_ZONE") {
      html += `
        <div class="iv-expansion-alert" style="border-color:#ff8b8b;background:rgba(255,139,139,0.1);">
          <div style="font-size:1.3rem;font-weight:700;margin-bottom:12px;color:#ff8b8b;">⚠️ IV CONTRACTION ZONE</div>
          <div style="font-size:1rem;">Options are expensive! IV likely to contract ${iv.expectedIvMove}</div>
          <div style="margin-top:12px;font-size:0.9rem;opacity:0.8;">
            Avoid buying options now. Wait for IV to drop to 20-50% range.
          </div>
        </div>
      `;
    }
    
    reversalSignalElements.ivRankReversal.innerHTML = html;
  }
}

function startReversalSignalsPolling() {
  if (reversalSignalsTimer) return;
  loadReversalSignals();
  reversalSignalsTimer = setInterval(loadReversalSignals, 30_000);
}

function updateStaleIndicator(payload) {
  if (payload?.isStale) {
    const asOf = payload.asOfTs
      ? new Date(payload.asOfTs).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", second: "2-digit" })
      : "--";
    const staleMinutes = payload.staleAgeSec ? Math.max(0, Math.floor(payload.staleAgeSec / 60)) : 0;
    staleIndicator.innerHTML = `As of ${asOf}<span class=\"badge\">Stale: ${staleMinutes} min</span>`;
    staleIndicator.classList.remove("hidden");
  } else {
    staleIndicator.classList.add("hidden");
    staleIndicator.innerHTML = "";
  }
}

async function refresh() {
  try {
    const payload = await fetchJson("/api/v1/latest");
    if (!payload?.ok) {
      if (payload?.reason === "NO_SNAPSHOT_YET") {
        renderSnapshot({ snapshot: {} });
        setStatus("No Snapshot", false);
        staleIndicator.classList.add("hidden");
        triggerPoller({ forceExpiry: true, source: "auto" });
      }
      return;
    }
    renderSnapshot(payload);
    updateStaleIndicator(payload);
    setStatus(payload.isStale ? "Stale" : "Live", !payload.isStale);
    const timeLabel = new Date().toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" });
    lastUpdated.textContent = `Last update: ${timeLabel}`;
  } catch (err) {
    console.error(err);
    if (lastSnapshot) {
      renderSnapshot({ snapshot: lastSnapshot });
    }
    setStatus("Error", false);
  }
}

refresh();
startFlowPolling();
startSentimentPolling();
startBuyerSignalsPolling();
startReversalSignalsPolling();
setInterval(refresh, 30_000);

if (fetchNowButton) {
  fetchNowButton.addEventListener("click", () => triggerPoller({ forceExpiry: true, source: "manual" }));
}

if (window.InstrumentSelector) {
  window.InstrumentSelector.onInstrumentChange(async (instrument, expiry, instrumentDetails) => {
    console.log("Instrument/Expiry changed, refreshing data...", { instrument, expiry });
    
    lastSnapshot = null;
    lastFlowContext = {
      underlying: instrumentDetails?.displayName || instrument || "",
      expiry: expiry || ""
    };
    setStatus("Switching...", false);
    
    await triggerPoller({ forceExpiry: true, source: "manual" });
    
    await refresh();
    
    if (typeof startFlowPolling === 'function') startFlowPolling();
    if (typeof startSentimentPolling === 'function') startSentimentPolling();
    if (typeof startBuyerSignalsPolling === 'function') startBuyerSignalsPolling();
    if (typeof startReversalSignalsPolling === 'function') startReversalSignalsPolling();
    
    const activeTab = document.querySelector(".tab-button.is-active")?.dataset.tab;
    if (activeTab === 'p0-analytics' && p0Analytics) {
      p0Analytics.init();
    }
  });
}
const tabButtons = document.querySelectorAll("[data-tab]");
const tabPanels = document.querySelectorAll("[data-panel]");

let p0Analytics = null;
if (window.P0Analytics) {
  p0Analytics = new window.P0Analytics();
}

function setActiveTab(tabName) {
  tabButtons.forEach(button => {
    const isActive = button.dataset.tab === tabName;
    button.classList.toggle("is-active", isActive);
    button.setAttribute("aria-selected", isActive ? "true" : "false");
  });
  tabPanels.forEach(panel => {
    panel.classList.toggle("is-active", panel.dataset.panel === tabName);
  });
  
  if (tabName === 'p0-analytics') {
    if (p0Analytics && !p0Analytics.isActive) {
      p0Analytics.init();
    }
  } else {
    if (p0Analytics && p0Analytics.isActive) {
      p0Analytics.destroy();
    }
  }
  
  Object.values(charts).forEach(chart => {
    if (chart) chart.resize();
  });
  
  if (tabName === 'p0-analytics' && p0Analytics && p0Analytics.charts) {
    Object.values(p0Analytics.charts).forEach(chart => {
      if (chart && chart.resize) chart.resize();
    });
  }
}

tabButtons.forEach(button => {
  button.addEventListener("click", () => setActiveTab(button.dataset.tab));
});

if (depthElements.btn) {
  depthElements.btn.addEventListener("click", subscribeDepth);
}

// ============================================================
// MARKET DEPTH (L3) - EVENT LISTENERS FOR NEW FUNCTIONS
// ============================================================

const depthUnsubscribeBtn = document.getElementById("depth-unsubscribe-btn");
if (depthUnsubscribeBtn) {
  depthUnsubscribeBtn.addEventListener("click", unsubscribeDepth);
}

window.addEventListener("beforeunload", () => {
  if (depthSse) {
    depthSse.close();
  }
  if (depthReconnectTimer) {
    clearTimeout(depthReconnectTimer);
  }
});

window.addEventListener("resize", () => {
  Object.values(charts).forEach(chart => {
    if (chart) chart.resize();
  });
});
// [FIX] Listen for instrument changes to reset context and reload data
if (window.InstrumentSelector) {
  window.InstrumentSelector.onInstrumentChange((newInstrumentKey, instrumentDetails) => {
    console.log("Instrument changed to:", newInstrumentKey);
    
    // 1. Reset the cached context so resolveFlowContext() fetches the new underlying
    lastFlowContext = null; 
    lastSnapshot = null;

    // 2. Clear existing charts visually to indicate loading
    Object.values(charts).forEach(chart => {
      if (chart) chart.clear();
    });

    // 3. Reset UI status
    setStatus("Switching...", true);
    if (summaryEls.underlying) summaryEls.underlying.textContent = "Loading...";

    // 4. Force a poll immediately after a short delay to allow backend to switch
    setTimeout(() => {
      triggerPoller({ forceExpiry: true, source: "manual" }).then(() => {
        refresh();
        loadFlowSummary();
        loadSentimentData();
        loadBuyerSignals();
        loadReversalSignals();
      });
    }, 500);
  });
}