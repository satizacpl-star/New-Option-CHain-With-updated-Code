import { evalNoTradeGate } from "../utils/time.js";

const DEFAULT_LIMITS = {
  walls: 50,
  sellerflow: 50,
  cluster: 50,
  wallChanges: 50
};

const WALL_CHANGE_TYPES = ["WALL_SCORE_UP", "WALL_SCORE_DOWN", "WALL_MIGRATE", "WALL_FLIP"];

function parseJson(value) {
  if (!value) return null;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function summaryFromOptionChain(payload) {
  if (!payload) return null;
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

function formatTimeLabel(ts) {
  if (!ts) return "--";
  return new Date(ts).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" });
}

function safeNumber(value) {
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

function calcSpreadPct({ bid, ask }) {
  const bidNum = safeNumber(bid);
  const askNum = safeNumber(ask);
  if (bidNum == null || askNum == null || askNum <= 0) return null;
  const mid = (bidNum + askNum) / 2;
  if (!Number.isFinite(mid) || mid <= 0) return null;
  return ((askNum - bidNum) / mid) * 100;
}

function computeExecutionGuard(summary, optionRows) {
  const rows = Array.isArray(optionRows) ? optionRows : [];
  const spreads = rows.map(row => calcSpreadPct(row)).filter(Number.isFinite);
  const spread_pct = spreads.length ? Math.max(...spreads) : null;
  const oiValues = rows.map(row => safeNumber(row.oi)).filter(Number.isFinite);
  const volumeValues = rows.map(row => safeNumber(row.volume)).filter(Number.isFinite);
  const oi_total = oiValues.reduce((sum, value) => sum + value, 0);
  const volume_total = volumeValues.reduce((sum, value) => sum + value, 0);
  const oi_min = oiValues.length ? Math.min(...oiValues) : null;
  const volume_min = volumeValues.length ? Math.min(...volumeValues) : null;
  const max_slippage = spread_pct;
  const gate = evalNoTradeGate({
    flags: summary?.flags,
    spread_pct,
    oi_total,
    volume_total,
    slippage_pct: max_slippage
  });

  return {
    rows: [
      {
        spread_pct,
        oi_min,
        volume_min,
        max_slippage,
        tradable: gate.allowed ? "YES" : "NO"
      }
    ]
  };
}

function buildHeatmapLayer(db, context, limit = 12) {
  if (!context?.underlying || !context?.expiry) {
    return { xAxis: [], yAxis: [], data: [], rows: [] };
  }
  const minuteRows = db.prepare(
    "SELECT minute_ts FROM minute_meta WHERE underlying=? AND expiry=? ORDER BY minute_ts DESC LIMIT ?"
  ).all(context.underlying, context.expiry, limit).map(row => row.minute_ts).reverse();
  if (!minuteRows.length) return { xAxis: [], yAxis: [], data: [], rows: [] };

  const placeholders = minuteRows.map(() => "?").join(",");
  const rows = db.prepare(
    `SELECT minute_ts, strike, score
     FROM seller_flow_min
     WHERE underlying=? AND expiry=? AND minute_ts IN (${placeholders})
     ORDER BY minute_ts ASC`
  ).all(context.underlying, context.expiry, ...minuteRows);

  const strikes = Array.from(new Set(rows.map(row => row.strike))).sort((a, b) => a - b);
  const xAxis = minuteRows.map(formatTimeLabel);
  const yAxis = strikes;
  const minuteIndex = new Map(minuteRows.map((ts, index) => [ts, index]));
  const strikeIndex = new Map(strikes.map((strike, index) => [strike, index]));
  const data = rows.map(row => ([
    minuteIndex.get(row.minute_ts),
    strikeIndex.get(row.strike),
    safeNumber(row.score) ?? 0
  ])).filter(entry => entry[0] != null && entry[1] != null);

  const tableRows = rows.map(row => ({
    time: formatTimeLabel(row.minute_ts),
    strike: row.strike,
    seller_flow: row.score
  }));

  return {
    xAxis,
    yAxis,
    data,
    rows: tableRows,
    min: data.length ? Math.min(...data.map(entry => entry[2])) : 0,
    max: data.length ? Math.max(...data.map(entry => entry[2])) : 1
  };
}

function buildSpotWallBands(db, context, limit = 20) {
  if (!context?.underlying || !context?.expiry) {
    return { timestamps: [], spot: [], callWall: [], putWall: [], rows: [] };
  }
  const metaRows = db.prepare(
    "SELECT minute_ts, spot FROM minute_meta WHERE underlying=? AND expiry=? ORDER BY minute_ts DESC LIMIT ?"
  ).all(context.underlying, context.expiry, limit).reverse();
  if (!metaRows.length) return { timestamps: [], spot: [], callWall: [], putWall: [], rows: [] };

  const minuteRows = metaRows.map(row => row.minute_ts);
  const placeholders = minuteRows.map(() => "?").join(",");
  const wallRows = db.prepare(
    `SELECT minute_ts, strike, side, score_ema AS wall_score
     FROM wall_state_min
     WHERE underlying=? AND expiry=? AND minute_ts IN (${placeholders})
     ORDER BY score_ema DESC`
  ).all(context.underlying, context.expiry, ...minuteRows);

  const byMinute = new Map(
    metaRows.map(row => [row.minute_ts, {
      spot: safeNumber(row.spot),
      callWall: null,
      putWall: null,
      callScore: Number.NEGATIVE_INFINITY,
      putScore: Number.NEGATIVE_INFINITY
    }])
  );

  for (const row of wallRows) {
    const bucket = byMinute.get(row.minute_ts);
    if (!bucket) continue;
    const score = safeNumber(row.wall_score);
    if (row.side === "CE" && score != null && score > bucket.callScore) {
      bucket.callScore = score;
      bucket.callWall = row.strike;
    }
    if (row.side === "PE" && score != null && score > bucket.putScore) {
      bucket.putScore = score;
      bucket.putWall = row.strike;
    }
  }

  const timestamps = metaRows.map(row => formatTimeLabel(row.minute_ts));
  const spot = metaRows.map(row => safeNumber(row.spot));
  const callWall = metaRows.map(row => byMinute.get(row.minute_ts)?.callWall ?? null);
  const putWall = metaRows.map(row => byMinute.get(row.minute_ts)?.putWall ?? null);
  const rows = metaRows.map(row => ({
    time: formatTimeLabel(row.minute_ts),
    spot: safeNumber(row.spot),
    call_wall: byMinute.get(row.minute_ts)?.callWall ?? null,
    put_wall: byMinute.get(row.minute_ts)?.putWall ?? null
  }));

  return { timestamps, spot, callWall, putWall, rows };
}

function eventDetail(type, payload) {
  switch (type) {
    case "REVERSAL_TRIGGER":
      return `Reversal ${payload?.dir ?? ""} conf ${payload?.confidence ?? "--"}`.trim();
    case "NO_TRADE":
      return `Blocked: ${(payload?.reasons || []).join(", ") || "--"}`;
    case "DATA_QUALITY":
      return payload?.err ? `Data: ${payload.err}` : "Data quality warning";
    case "WALL_SCORE_UP":
    case "WALL_SCORE_DOWN":
    case "WALL_FLIP":
    case "WALL_MIGRATE":
      return payload?.reason || payload?.status || "--";
    default:
      return payload ? JSON.stringify(payload).slice(0, 120) : "--";
  }
}

function buildEventsLayer(db, context, limit = 30) {
  if (!context?.underlying || !context?.expiry) {
    return { timestamps: [], values: [], rows: [] };
  }
  const rows = db.prepare(
    "SELECT * FROM events WHERE underlying=? AND expiry=? ORDER BY ts DESC LIMIT ?"
  ).all(context.underlying, context.expiry, limit);
  const normalized = rows.map(row => {
    const payload = parseJson(row.payload_json);
    return {
      time: formatTimeLabel(row.ts),
      type: row.type,
      strike: row.strike ?? payload?.strike ?? null,
      detail: eventDetail(row.type, payload),
      payload
    };
  }).reverse();

  return {
    timestamps: normalized.map(row => row.time),
    values: normalized.map(row => safeNumber(row.strike) ?? 0),
    rows: normalized.map(({ time, type, strike, detail }) => ({ time, type, strike, detail }))
  };
}

function buildReversalEngine(db, context, limit = 20) {
  if (!context?.underlying || !context?.expiry) return { rows: [] };
  const rows = db.prepare(
    "SELECT * FROM events WHERE underlying=? AND expiry=? AND type='REVERSAL_TRIGGER' ORDER BY ts DESC LIMIT ?"
  ).all(context.underlying, context.expiry, limit);
  return {
    rows: rows.map(row => {
      const payload = parseJson(row.payload_json) || {};
      return {
        side: payload.dir ?? payload.failed_side ?? "--",
        confidence: payload.confidence ?? null,
        invalidation: payload.invalidation ?? "--",
        triggered_at: formatTimeLabel(row.ts),
        reason: payload.wall_status ? `Wall ${payload.wall_status}` : "--"
      };
    })
  };
}

function buildModuleLatest({ snapshot, context, fallbackTs }) {
  const rows = [];
  const ts = context?.minute_ts || fallbackTs || Date.now();

  const wall = snapshot?.walls?.[0];
  if (wall) {
    rows.push({
      module: "Walls",
      signal: `${wall.side || ""} ${wall.strike || ""}`.trim(),
      value: wall.wall_score ?? wall.score ?? null,
      timestamp: formatTimeLabel(ts)
    });
  }

  const seller = snapshot?.sellerflow?.[0];
  if (seller) {
    rows.push({
      module: "SellerFlow",
      signal: `${seller.side || ""} ${seller.strike || ""}`.trim(),
      value: seller.score ?? null,
      timestamp: formatTimeLabel(ts)
    });
  }

  const cluster = snapshot?.cluster?.[0];
  if (cluster) {
    rows.push({
      module: "Cluster",
      signal: cluster.flag ?? "--",
      value: cluster.dominance ?? null,
      timestamp: formatTimeLabel(ts)
    });
  }

  const derivedRows = snapshot?.derived?.rows || [];
  if (derivedRows.length) {
    const deltaSum = derivedRows.reduce((sum, row) => sum + (safeNumber(row.delta_oi_sum5) ?? 0), 0);
    rows.push({
      module: "Derived ΔOI",
      signal: "Sum ΔOI(5)",
      value: deltaSum,
      timestamp: formatTimeLabel(ts)
    });
  }

  const lastEvent = snapshot?.wallChanges?.[0];
  if (lastEvent) {
    rows.push({
      module: "Wall Change",
      signal: lastEvent.type ?? "--",
      value: lastEvent.strike ?? null,
      timestamp: formatTimeLabel(lastEvent.ts)
    });
  }

  return rows;
}

function buildModuleTrends(db, context) {
  if (!context?.underlying || !context?.expiry) return [];
  const minutes = db.prepare(
    "SELECT minute_ts FROM minute_meta WHERE underlying=? AND expiry=? ORDER BY minute_ts DESC LIMIT 2"
  ).all(context.underlying, context.expiry).map(row => row.minute_ts);
  if (!minutes.length) return [];
  const currentMinute = minutes[0];
  const previousMinute = minutes[1] ?? null;

  function trendRow(module, current, previous) {
    const delta = (current != null && previous != null) ? current - previous : null;
    const direction = delta == null ? "flat" : delta > 0 ? "up" : delta < 0 ? "down" : "flat";
    return { module, direction, score: delta, window: "1m" };
  }

  const currentWall = db.prepare(
    "SELECT score_ema AS wall_score FROM wall_state_min WHERE underlying=? AND expiry=? AND minute_ts=? ORDER BY score_ema DESC LIMIT 1"
  ).get(context.underlying, context.expiry, currentMinute)?.wall_score ?? null;
  const previousWall = previousMinute
    ? db.prepare(
      "SELECT score_ema AS wall_score FROM wall_state_min WHERE underlying=? AND expiry=? AND minute_ts=? ORDER BY score_ema DESC LIMIT 1"
    ).get(context.underlying, context.expiry, previousMinute)?.wall_score ?? null
    : null;

  const currentSeller = db.prepare(
    "SELECT score FROM seller_flow_min WHERE underlying=? AND expiry=? AND minute_ts=? ORDER BY score DESC LIMIT 1"
  ).get(context.underlying, context.expiry, currentMinute)?.score ?? null;
  const previousSeller = previousMinute
    ? db.prepare(
      "SELECT score FROM seller_flow_min WHERE underlying=? AND expiry=? AND minute_ts=? ORDER BY score DESC LIMIT 1"
    ).get(context.underlying, context.expiry, previousMinute)?.score ?? null
    : null;

  const currentCluster = db.prepare(
    "SELECT ABS(dominance) AS dominance FROM cluster_min WHERE underlying=? AND expiry=? AND minute_ts=? ORDER BY ABS(dominance) DESC LIMIT 1"
  ).get(context.underlying, context.expiry, currentMinute)?.dominance ?? null;
  const previousCluster = previousMinute
    ? db.prepare(
      "SELECT ABS(dominance) AS dominance FROM cluster_min WHERE underlying=? AND expiry=? AND minute_ts=? ORDER BY ABS(dominance) DESC LIMIT 1"
    ).get(context.underlying, context.expiry, previousMinute)?.dominance ?? null
    : null;

  return [
    trendRow("Walls", currentWall, previousWall),
    trendRow("SellerFlow", currentSeller, previousSeller),
    trendRow("Cluster", currentCluster, previousCluster)
  ];
}

function latestMinute(db, underlying, expiry) {
  return db.prepare(
    "SELECT minute_ts FROM minute_meta WHERE underlying=? AND expiry=? ORDER BY minute_ts DESC LIMIT 2"
  ).get(underlying, expiry)?.minute_ts || null;
}

function latestMinuteFallback(db) {
  return db.prepare(
    "SELECT minute_ts, underlying, expiry FROM minute_meta ORDER BY minute_ts DESC LIMIT 2"
  ).get() || null;
}

function resolveContext(db, underlying, expiry) {
  if (underlying && expiry) {
    return { underlying, expiry, minute_ts: latestMinute(db, underlying, expiry) };
  }
  const fallback = latestMinuteFallback(db);
  if (!fallback) return { underlying: "", expiry: "", minute_ts: null };
  return { underlying: fallback.underlying, expiry: fallback.expiry, minute_ts: fallback.minute_ts };
}

function withFallbackRows(rows, fallbackRows) {
  if (rows && rows.length) return rows;
  if (fallbackRows && fallbackRows.length) return fallbackRows;
  return rows || [];
}

function withFallbackPayload(payload, fallbackPayload) {
  if (payload?.rows?.length) return payload;
  if (fallbackPayload) return fallbackPayload;
  return payload || { meta: null, rows: [] };
}

export function readLatestCache(db, key) {
  const row = db.prepare("SELECT value_json, updated_ts FROM latest_cache WHERE key=?").get(key);
  if (!row) return null;
  return { value: parseJson(row.value_json), updated_ts: row.updated_ts };
}

export function readLastGoodSnapshot(db) {
  const row = db.prepare("SELECT value_json FROM latest_cache WHERE key='last_good_snapshot'").get();
  return row ? parseJson(row.value_json) : null;
}

export function composeLatestSnapshot({
  db,
  now = Date.now(),
  underlying,
  expiry,
  window = 5,
  limits = {},
  fallbackSnapshot = null
}) {
  const limitConfig = { ...DEFAULT_LIMITS, ...limits };
  const summaryRow = readLatestCache(db, "summary");
  const optionRow = readLatestCache(db, "option_chain");

  let summary = summaryRow?.value ?? null;
  let optionChainPayload = optionRow?.value ?? null;

  if (!summary && optionChainPayload) summary = summaryFromOptionChain(optionChainPayload);
  if (!summary && fallbackSnapshot?.summary) summary = fallbackSnapshot.summary;
  if (!optionChainPayload && fallbackSnapshot?.optionChain?.meta) optionChainPayload = fallbackSnapshot.optionChain.meta;

  const resolvedUnderlying = underlying || summary?.underlying || optionChainPayload?.underlying || fallbackSnapshot?.summary?.underlying || "";
  const resolvedExpiry = expiry || summary?.expiry || optionChainPayload?.expiry || fallbackSnapshot?.summary?.expiry || "";

  const context = resolveContext(db, resolvedUnderlying, resolvedExpiry);

  const derivedMeta = context.minute_ts
    ? db.prepare(
      "SELECT spot, atm_strike, strike_step FROM minute_meta WHERE minute_ts=? AND underlying=? AND expiry=?"
    ).get(context.minute_ts, context.underlying, context.expiry)
    : null;

  let derivedPayload = { meta: null, rows: [] };
  if (derivedMeta) {
    const derivedWindow = Math.max(1, Math.min(50, Number(window) || 5));
    const fromStrike = derivedMeta.atm_strike - derivedWindow * derivedMeta.strike_step;
    const toStrike = derivedMeta.atm_strike + derivedWindow * derivedMeta.strike_step;
    const derivedRows = db.prepare(
      `SELECT * FROM chain_min
       WHERE underlying=? AND expiry=? AND minute_ts=? AND strike BETWEEN ? AND ?
       ORDER BY strike ASC, side ASC`
    ).all(context.underlying, context.expiry, context.minute_ts, fromStrike, toStrike);
    derivedPayload = { meta: { ...derivedMeta, window: derivedWindow }, rows: derivedRows };
  }

  const walls = context.minute_ts
    ? db.prepare(
      `SELECT w.*, w.score_ema AS wall_score, cm.oi AS oi, cm.volume AS volume
       FROM wall_state_min w
       LEFT JOIN chain_min cm
         ON cm.minute_ts=w.minute_ts AND cm.underlying=w.underlying AND cm.expiry=w.expiry
        AND cm.strike=w.strike AND cm.side=w.side
       WHERE w.underlying=? AND w.expiry=? AND w.minute_ts=?
       ORDER BY w.score_ema DESC LIMIT ?`
    ).all(context.underlying, context.expiry, context.minute_ts, limitConfig.walls)
    : [];

  const cluster = context.minute_ts
    ? db.prepare(
      "SELECT * FROM cluster_min WHERE underlying=? AND expiry=? AND minute_ts=? ORDER BY ABS(dominance) DESC LIMIT ?"
    ).all(context.underlying, context.expiry, context.minute_ts, limitConfig.cluster)
    : [];

  const sellerflow = context.minute_ts
    ? db.prepare(
      `SELECT sf.*, cm.oi AS oi, cm.delta_oi_sum5 AS delta
       FROM seller_flow_min sf
       LEFT JOIN chain_min cm
         ON cm.minute_ts=sf.minute_ts AND cm.underlying=sf.underlying AND cm.expiry=sf.expiry
        AND cm.strike=sf.strike AND cm.side=sf.side
       WHERE sf.underlying=? AND sf.expiry=? AND sf.minute_ts=?
       ORDER BY sf.score DESC LIMIT ?`
    ).all(context.underlying, context.expiry, context.minute_ts, limitConfig.sellerflow)
    : [];

  const wallChanges = context.underlying && context.expiry
    ? db.prepare(
      `SELECT * FROM events
       WHERE underlying=? AND expiry=? AND type IN (${WALL_CHANGE_TYPES.map(() => "?").join(",")})
       ORDER BY ts DESC LIMIT ?`
    ).all(context.underlying, context.expiry, ...WALL_CHANGE_TYPES, limitConfig.wallChanges)
      .map(row => ({ ...row, payload: parseJson(row.payload_json) }))
    : [];

  const optionChain = optionChainPayload
    ? { meta: optionChainPayload, rows: optionChainPayload?.rows || [] }
    : { meta: null, rows: [] };

  const mergedDerived = withFallbackPayload(derivedPayload, fallbackSnapshot?.snapshot?.derived ?? fallbackSnapshot?.derived);

  const uiLayer = {
    heatmap: buildHeatmapLayer(db, context),
    spotWallBands: buildSpotWallBands(db, context),
    events: buildEventsLayer(db, context),
    modules: {
      latest: buildModuleLatest({
        snapshot: {
          walls: withFallbackRows(walls, fallbackSnapshot?.snapshot?.walls ?? fallbackSnapshot?.walls),
          sellerflow: withFallbackRows(sellerflow, fallbackSnapshot?.snapshot?.sellerflow ?? fallbackSnapshot?.sellerflow),
          cluster: withFallbackRows(cluster, fallbackSnapshot?.snapshot?.cluster ?? fallbackSnapshot?.cluster),
          derived: mergedDerived,
          wallChanges: withFallbackRows(wallChanges, fallbackSnapshot?.snapshot?.wallChanges ?? fallbackSnapshot?.wallChanges)
        },
        context,
        fallbackTs: fallbackSnapshot?.snapshotTs
      }),
      trend: buildModuleTrends(db, context)
    }
  };

  const executionGuard = computeExecutionGuard(summary, optionChainPayload?.rows || []);
  const reversalEngine = buildReversalEngine(db, context);

  const snapshot = {
    summary,
    walls: withFallbackRows(walls, fallbackSnapshot?.snapshot?.walls ?? fallbackSnapshot?.walls),
    sellerflow: withFallbackRows(sellerflow, fallbackSnapshot?.snapshot?.sellerflow ?? fallbackSnapshot?.sellerflow),
    cluster: withFallbackRows(cluster, fallbackSnapshot?.snapshot?.cluster ?? fallbackSnapshot?.cluster),
    derived: mergedDerived,
    optionChain: withFallbackPayload(optionChain, fallbackSnapshot?.snapshot?.optionChain ?? fallbackSnapshot?.optionChain),
    wallChanges: withFallbackRows(wallChanges, fallbackSnapshot?.snapshot?.wallChanges ?? fallbackSnapshot?.wallChanges),
    reversalEngine,
    executionGuard,
    uiLayer
  };

  const asOfTs = optionChainPayload?.data_ts_ms
    ?? optionChainPayload?.ts_ms
    ?? summary?.summary_updated_ts
    ?? summary?.ts_ms
    ?? fallbackSnapshot?.asOfTs
    ?? null;

  return { snapshot, asOfTs, now };
}
