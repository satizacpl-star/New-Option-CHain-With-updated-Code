export function isMarketOpenIST(nowMs = Date.now()) {
  const d = new Date(nowMs);
  const utc = nowMs + d.getTimezoneOffset() * 60000;
  const ist = new Date(utc + 330 * 60000);

  const day = ist.getDay();
  if (day === 0 || day === 6) return false;

  const mins = ist.getHours() * 60 + ist.getMinutes();
  const open = 9 * 60 + 15;
  const close = 15 * 60 + 30;
  return mins >= open && mins <= close;
}

export function istMinuteStartTs(nowMs = Date.now()) {
  return Math.floor(nowMs / 60000) * 60000;
}

export function evalNoTradeGate({ flags, spread_pct = null, oi_total = null, volume_total = null, slippage_pct = null }) {
  const reasons = [];
  if (!flags?.market_open) reasons.push("MARKET_CLOSED");
  if (flags?.spot_stale) reasons.push("SPOT_STALE");
  if (flags?.chain_stale) reasons.push("CHAIN_STALE");
  if (flags?.missing_oc) reasons.push("MISSING_OC");

  const maxSpread = Number(process.env.MAX_SPREAD_PCT || 2.0);
  if (spread_pct != null && Number.isFinite(spread_pct) && spread_pct > maxSpread) {
    reasons.push(`SPREAD_GT_${maxSpread}`);
  }

  const minOi = Number(process.env.MIN_OI || 0);
  if (minOi > 0 && oi_total != null && Number.isFinite(oi_total) && oi_total < minOi) {
    reasons.push(`OI_LT_${minOi}`);
  }

  const minVolume = Number(process.env.MIN_VOLUME || 0);
  if (minVolume > 0 && volume_total != null && Number.isFinite(volume_total) && volume_total < minVolume) {
    reasons.push(`VOLUME_LT_${minVolume}`);
  }

  const maxSlippage = Number(process.env.MAX_SLIPPAGE_PCT || maxSpread);
  if (slippage_pct != null && Number.isFinite(slippage_pct) && slippage_pct > maxSlippage) {
    reasons.push(`SLIPPAGE_GT_${maxSlippage}`);
  }
  return { allowed: reasons.length === 0, reasons };
}

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

export function getTodScale(tsMs) {
  const ist = new Date(tsMs + IST_OFFSET_MS);
  const hh = ist.getUTCHours();
  const mm = ist.getUTCMinutes();
  const t = hh * 100 + mm;

  if (t >= 915 && t <= 930) return 1.4;
  if (t > 930 && t < 1445) return 1.0;
  if (t >= 1445 && t <= 1530) return 1.2;
  return 1.0;
}

const MONTHS = {
  JAN: 0, FEB: 1, MAR: 2, APR: 3, MAY: 4, JUN: 5,
  JUL: 6, AUG: 7, SEP: 8, OCT: 9, NOV: 10, DEC: 11
};

export function parseExpiryToMs(expiry) {
  if (!expiry) return null;
  if (typeof expiry === "number" && Number.isFinite(expiry)) return expiry;
  const asString = String(expiry).trim();
  const isoMatch = asString.match(/^(\d{4})[-/](\d{2})[-/](\d{2})$/);
  if (isoMatch) {
    const year = Number(isoMatch[1]);
    const mon = Number(isoMatch[2]) - 1;
    const day = Number(isoMatch[3]);
    if (Number.isFinite(year) && Number.isFinite(mon) && Number.isFinite(day)) {
      return Date.UTC(year, mon, day, 15, 30) - IST_OFFSET_MS;
    }
  }

  const parsed = Date.parse(asString);
  if (Number.isFinite(parsed)) return parsed;

  const match = asString.toUpperCase().match(/^(\d{1,2})([A-Z]{3})(\d{2,4})$/);
  if (match) {
    const day = Number(match[1]);
    const mon = MONTHS[match[2]];
    let year = Number(match[3]);
    if (year < 100) year += 2000;
    if (Number.isFinite(day) && Number.isFinite(mon) && Number.isFinite(year)) {
      const expiryUtcMs = Date.UTC(year, mon, day, 15, 30) - IST_OFFSET_MS;
      return expiryUtcMs;
    }
  }

  const dashMatch = asString.toUpperCase().match(/^(\d{1,2})-([A-Z]{3})-(\d{2,4})$/);
  if (dashMatch) {
    const day = Number(dashMatch[1]);
    const mon = MONTHS[dashMatch[2]];
    let year = Number(dashMatch[3]);
    if (year < 100) year += 2000;
    if (Number.isFinite(day) && Number.isFinite(mon) && Number.isFinite(year)) {
      const expiryUtcMs = Date.UTC(year, mon, day, 15, 30) - IST_OFFSET_MS;
      return expiryUtcMs;
    }
  }

  return null;
}

export function minutesToExpiry(expiry, nowMs = Date.now()) {
  const expiryMs = parseExpiryToMs(expiry);
  if (!Number.isFinite(expiryMs)) return null;
  return Math.floor((expiryMs - nowMs) / 60000);
}

/**
 * Calculates Year Fraction (T) for Black-Scholes using ACT/365 convention.
 * Ensures consistent day-count logic across the application.
 */
export function getYearFraction(expiry, nowMs = Date.now()) {
  const expiryMs = parseExpiryToMs(expiry);
  if (!Number.isFinite(expiryMs)) return 0;
  
  const diffMs = expiryMs - nowMs;
  if (diffMs <= 0) return 0;
  
  const MS_PER_YEAR = 365 * 24 * 60 * 60 * 1000;
  return diffMs / MS_PER_YEAR;
}