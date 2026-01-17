import WebSocket from "ws";

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function jitter(ms, pct = 0.25) {
  const j = ms * pct;
  return Math.max(0, Math.round(ms + (Math.random() * 2 - 1) * j));
}

export function connectSpotWS({
  token,
  clientId,
  securityId,
  onTick,
  onStatus,
  // Optional: pass your working subscribe payload if you have one.
  subscribeMsg = null,
  heartbeatMs = 15000,
  pongTimeoutMs = 10000,
  reconnectBaseMs = 1000,
  reconnectMaxMs = 30000
}) {
  const url = "wss://api-feed.dhan.co/marketfeed";
  let ws = null;
  let stop = false;
  let hbTimer = null;
  let pongTimer = null;
  let attempt = 0;

  function clearTimers() {
    if (hbTimer) clearInterval(hbTimer);
    hbTimer = null;
    if (pongTimer) clearTimeout(pongTimer);
    pongTimer = null;
  }

  async function reconnect() {
    if (stop) return;
    attempt++;
    const backoff = Math.min(reconnectMaxMs, reconnectBaseMs * Math.pow(2, Math.min(attempt, 6)));
    const wait = jitter(backoff);
    onStatus?.({ ok: false, status: "reconnecting", attempt, wait_ms: wait });
    await sleep(wait);
    if (!stop) connect();
  }

  function connect() {
    clearTimers();

    ws = new WebSocket(url, {
      headers: { "access-token": token, "client-id": clientId }
    });

    ws.on("open", () => {
      attempt = 0;
      onStatus?.({ ok: true, status: "connected" });

      // If you have a known working subscribe message, send it.
      // Otherwise keep connection open; some feeds may auto-stream based on headers.
      if (subscribeMsg) {
        try {
          ws.send(typeof subscribeMsg === "string" ? subscribeMsg : JSON.stringify(subscribeMsg));
        } catch {}
      }

      // Heartbeat: ping -> expect pong; otherwise kill socket so reconnect triggers.
      if (heartbeatMs > 0) {
        hbTimer = setInterval(() => {
          if (!ws || ws.readyState !== WebSocket.OPEN) return;
          try {
            ws.ping();
            if (pongTimer) clearTimeout(pongTimer);
            pongTimer = setTimeout(() => {
              try {
                onStatus?.({ ok: false, status: "pong_timeout" });
                ws.terminate();
              } catch {}
            }, pongTimeoutMs);
          } catch {}
        }, heartbeatMs);
      }
    });

    ws.on("pong", () => {
      if (pongTimer) clearTimeout(pongTimer);
      pongTimer = null;
    });

    ws.on("message", (buf) => {
      try {
        const msg = JSON.parse(buf.toString("utf8"));
        const ltp = Number(msg?.ltp ?? msg?.LTP ?? msg?.last_price ?? msg?.data?.ltp);
        if (Number.isFinite(ltp)) onTick?.({ ts_ms: Date.now(), ltp });
      } catch {}
    });

    ws.on("close", () => {
      onStatus?.({ ok: false, status: "disconnected" });
      clearTimers();
      reconnect();
    });

    ws.on("error", (e) => {
      onStatus?.({ ok: false, status: "error", err: String(e?.message || e) });
    });
  }

  connect();
  return {
    close: () => {
      stop = true;
      clearTimers();
      try { ws?.close?.(); } catch {}
    }
  };
}
