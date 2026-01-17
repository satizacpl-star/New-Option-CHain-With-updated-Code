export function createTokenBucket({ capacity, refillPerSec }) {
  let tokens = capacity;
  let last = Date.now();

  async function take(n = 1) {
    while (true) {
      const now = Date.now();
      const dt = (now - last) / 1000;
      if (dt > 0) {
        tokens = Math.min(capacity, tokens + dt * refillPerSec);
        last = now;
      }
      if (tokens >= n) {
        tokens -= n;
        return true;
      }
      const need = (n - tokens) / refillPerSec;
      await new Promise(r => setTimeout(r, Math.max(50, Math.ceil(need * 1000))));
    }
  }

  return { take };
}
