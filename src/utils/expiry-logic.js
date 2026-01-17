/**
 * Core expiry selection logic
 * Standardized for both Frontend (via copy/import) and Backend/Tests
 */

function getCurrentIstDate(now = new Date()) {
  // Convert UTC to IST (UTC+5:30)
  // 5.5 hours * 60 min * 60 sec * 1000 ms = 19800000 ms
  const utc = now.getTime() + (now.getTimezoneOffset() * 60000);
  const istDate = new Date(utc + (330 * 60000));
  return istDate.toISOString().split('T')[0]; // YYYY-MM-DD
}

function getNearestExpiry(expiries, now = new Date()) {
  if (!Array.isArray(expiries) || expiries.length === 0) return null;
  
  // Sort expiries just in case (Dhan usually sorts, but be safe)
  const sorted = [...expiries].sort((a, b) => new Date(a) - new Date(b));
  
  const todayIst = getCurrentIstDate(now);
  
  // Find first expiry >= today
  const futureExpiries = sorted.filter(exp => exp >= todayIst);
  
  if (futureExpiries.length > 0) {
    return futureExpiries[0];
  }
  
  // If all are in past, return the latest one (fallback)
  return sorted[sorted.length - 1];
}

module.exports = { getNearestExpiry, getCurrentIstDate };