const ocIndexCache = new WeakMap();

function pickStrikeFromRow(row) {
  if (!row || typeof row !== "object") return null;
  const candidates = [
    row.strike,
    row.strike_price,
    row.strikePrice,
    row.Strike,
    row.StrikePrice
  ];
  for (const candidate of candidates) {
    const n = Number(candidate);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function buildStrikeIndex(ocObj) {
  if (!ocObj || typeof ocObj !== "object") return null;
  if (ocIndexCache.has(ocObj)) return ocIndexCache.get(ocObj);
  const index = new Map();

  if (Array.isArray(ocObj)) {
    for (const row of ocObj) {
      const strike = pickStrikeFromRow(row);
      if (Number.isFinite(strike)) {
        index.set(strike, row);
      }
    }
  } else {
    for (const [key, row] of Object.entries(ocObj)) {
      const strike = Number(key);
      if (Number.isFinite(strike)) {
        index.set(strike, row);
      }
    }
  }

  ocIndexCache.set(ocObj, index);
  return index;
}

export function ocStrikeKeysToNumbers(ocObj) {
  const index = buildStrikeIndex(ocObj);
  if (!index) return [];
  return Array.from(index.keys()).sort((a,b)=>a-b);
}
export function detectStrikeStep(strikes) {
  const arr = [...new Set(strikes)].sort((a,b)=>a-b);
  if (arr.length < 2) return 50;
  let best = Infinity;
  for (let i=1;i<arr.length;i++) {
    const diff = arr[i]-arr[i-1];
    if (diff>0 && diff<best) best=diff;
  }
  return best===Infinity?50:best;
}
export function calcATM(spot, step) { return Math.round(spot/step)*step; }
export function pickNumStrict(x, key) {
  const n = Number(x?.[key]);
  return Number.isFinite(n) ? n : 0;
}
export function getOcRow(oc, strikeNum) {
  if (!oc) return null;
  const strike = Number(strikeNum);
  if (!Number.isFinite(strike)) return null;
  const index = buildStrikeIndex(oc);
  if (!index) return null;
  if (index.has(strike)) return index.get(strike);
  for (const [key, row] of index.entries()) {
    if (Math.abs(key - strike) <= 0.0001) return row;
  }
  return null;
}
