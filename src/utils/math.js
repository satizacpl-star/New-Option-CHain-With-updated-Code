export function clamp(x, lo, hi) { return Math.max(lo, Math.min(hi, x)); }
export function clamp01(x) { return clamp(x, 0, 1); }
export function sign(n) { return n>0?1:n<0?-1:0; }
export function computePersistence(last5Deltas, currentDelta) {
  const s0 = sign(currentDelta);
  if (s0===0) return 0;
  let same=0,total=0;
  for (const d of last5Deltas) {
    const s=sign(d);
    if (s===0) continue;
    total++; if (s===s0) same++;
  }
  return total===0?0:same/total;
}
export function buildNorm(build, ref) {
  if (ref<=0) return 0;
  return clamp(build/ref,0,1);
}

export function getKRaw(prevMinuteTs, minuteTs) {
  if (!Number.isFinite(prevMinuteTs) || !Number.isFinite(minuteTs)) return 1;
  const diff = Math.max(0, minuteTs - prevMinuteTs);
  return Math.max(1, Math.floor(diff / 60000));
}

export function emaWithTime(prev, x, alpha, k = 1) {
  if (prev == null || !Number.isFinite(prev)) return x;
  if (!Number.isFinite(x)) return prev;
  const kk = Math.min(Math.max(1, Number(k) || 1), 5);
  const alphaEff = 1 - Math.pow(1 - alpha, kk);
  return prev + alphaEff * (x - prev);
}

export function zScore(value, values) {
  if (!values || values.length === 0) return null;
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const variance = values.reduce((sum, val) => sum + Math.pow(val - mean, 2), 0) / values.length;
  const std = Math.sqrt(variance);
  if (std === 0) return 0;
  return (value - mean) / std;
}
