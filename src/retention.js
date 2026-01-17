function istNowMs() {
  const now = Date.now();
  const d = new Date(now);
  const utcMs = now + d.getTimezoneOffset() * 60000;
  return utcMs + 330 * 60000;
}

function istMinuteStartFromIstMs(istMs) {
  const ist = new Date(istMs);
  ist.setSeconds(0, 0);
  return ist.getTime();
}

export function runRetention(db, {
  retainDaysMinutes = Number(process.env.RETAIN_MINUTES_DAYS || 7),
  retainDaysEvents = Number(process.env.RETAIN_EVENTS_DAYS || 14)
} = {}) {
  const nowIst = istNowMs();

  const cutoffMinutesIst = nowIst - retainDaysMinutes * 86400000;
  const cutoffMinuteIstFloor = istMinuteStartFromIstMs(cutoffMinutesIst);

  // Convert IST minute-start back to UTC epoch ms like the rest of the app stores.
  const cutoffMinuteUtc = cutoffMinuteIstFloor - 330 * 60000;

  const cutoffEventsUtc = Date.now() - retainDaysEvents * 86400000;

  const stmts = [
    "DELETE FROM chain_min WHERE minute_ts < ?",
    "DELETE FROM minute_meta WHERE minute_ts < ?",
    "DELETE FROM wall_state_min WHERE minute_ts < ?",
    "DELETE FROM cluster_min WHERE minute_ts < ?",
    "DELETE FROM seller_flow_min WHERE minute_ts < ?",
    "DELETE FROM chain_raw WHERE minute_ts < ?",
    "DELETE FROM minute_event_gate WHERE minute_ts < ?"
  ];

  const tx = db.transaction(() => {
    for (const sql of stmts) db.prepare(sql).run(cutoffMinuteUtc);
    db.prepare("DELETE FROM events WHERE ts < ?").run(cutoffEventsUtc);
  });

  tx();

  // Keep it cheap: don't VACUUM every time. Expose a manual flag.
  if (String(process.env.RETENTION_VACUUM || "0") === "1") {
    try { db.exec("VACUUM"); } catch {}
  }

  return { cutoffMinuteUtc, cutoffEventsUtc, retainDaysMinutes, retainDaysEvents };
}

export function startRetention(db) {
  const run = () => {
    try {
      const r = runRetention(db);
      // No SSE spam. Log once.
      console.log("RETENTION", r);
    } catch (e) {
      console.log("RETENTION_ERR", String(e?.message || e));
    }
  };

  run();
  const everyMs = Number(process.env.RETENTION_EVERY_MS || 6 * 60 * 60 * 1000); // 6h
  return setInterval(run, everyMs);
}
