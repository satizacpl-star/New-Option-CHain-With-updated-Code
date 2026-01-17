export function computeAndPersistClusterForMinute(db, { minute_ts, underlying, expiry }) {
  const rows = db.prepare(
    `SELECT strike, side, delta_oi_sum5
     FROM chain_min
     WHERE minute_ts=? AND underlying=? AND expiry=?`
  ).all(minute_ts, underlying, expiry);
  if (!rows?.length) return { wrote: 0 };

  const m = new Map();
  for (const r of rows) {
    const k = Number(r.strike);
    if (!m.has(k)) m.set(k, { CE: 0, PE: 0 });
    m.get(k)[r.side] = Number(r.delta_oi_sum5 || 0);
  }

  const strikes = Array.from(m.keys()).sort((a,b)=>a-b);
  const idxOf = new Map(strikes.map((s,i)=>[s,i]));

  const ins = db.prepare(`
    INSERT INTO cluster_min(minute_ts, underlying, expiry, base_strike, dominance, flag, reasons_json)
    VALUES(?,?,?,?,?,?,?)
    ON CONFLICT(minute_ts, underlying, expiry, base_strike) DO UPDATE SET
      dominance=excluded.dominance,
      flag=excluded.flag,
      reasons_json=excluded.reasons_json
  `);

  let wrote = 0;
  const weights = [0.1, 0.2, 0.4, 0.2, 0.1];
  for (const base of strikes) {
    const i = idxOf.get(base);
    let flowCE=0, flowPE=0;
    const used=[];
    let weightSum = 0;
    for (let j=i-2;j<=i+2;j++) {
      if (j<0||j>=strikes.length) continue;
      const s=strikes[j];
      const v=m.get(s);
      const weight = weights[j - (i - 2)] ?? 0;
      flowCE += weight * Number(v.CE||0);
      flowPE += weight * Number(v.PE||0);
      weightSum += weight;
      used.push(s);
    }
    const normCE = weightSum ? flowCE / weightSum : flowCE;
    const normPE = weightSum ? flowPE / weightSum : flowPE;
    const denom = Math.max(Math.abs(normCE)+Math.abs(normPE),1);
    const dominance = (normCE-normPE)/denom;

    let flag="RANGE";
    if (dominance>=0.30) flag="CE_DOM";
    else if (dominance<=-0.30) flag="PE_DOM";

    ins.run(minute_ts, underlying, expiry, base, dominance, flag, JSON.stringify({ flowCE: normCE, flowPE: normPE, used, weightSum:Number(weightSum.toFixed(2)) }));
    wrote++;
  }
  return { wrote };
}
