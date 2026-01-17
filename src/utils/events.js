export function makeEventEmitter({ db, underlying, sseBroadcast }) {
  function emitEvent(type, payload, { expiry = null, strike = null, side = null, minute_ts = null } = {}) {
    const ts = Date.now();
    const bucketedMinute = Number.isFinite(minute_ts) ? minute_ts : Math.floor(ts / 60000) * 60000;
    const event_key = `${type}|${underlying}|${expiry || ""}|${bucketedMinute}|${strike ?? ""}|${side ?? ""}`;
    const info = db.prepare(
      `INSERT OR IGNORE INTO events(event_key, ts, underlying, expiry, strike, type, payload_json)
       VALUES(?,?,?,?,?,?,?)`
    ).run(event_key, ts, underlying, expiry, strike, type, JSON.stringify(payload));
    if (info.changes === 1) {
      sseBroadcast("events", { event_key, ts, underlying, expiry, strike, type, payload });
    }
  }

  function emitEventOncePerMinute(eventType, minute_ts, payload, { expiry = null, strike = null } = {}) {
    if (!minute_ts || !expiry) return;
    const info = db.prepare(`
      INSERT OR IGNORE INTO minute_event_gate(minute_ts, underlying, expiry, event_type)
      VALUES(?,?,?,?)
    `).run(minute_ts, underlying, expiry, eventType);
    if (info.changes !== 1) return;
    emitEvent(eventType, payload, { expiry, strike, minute_ts });
  }

  return { emitEvent, emitEventOncePerMinute };
}
