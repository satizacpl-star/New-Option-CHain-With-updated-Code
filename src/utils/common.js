/**
 * Common Utility Functions
 * Shared across multiple modules to eliminate code duplication
 */

/**
 * Calculate median of an array of numbers
 * @param {number[]} values - Array of numeric values
 * @returns {number} Median value
 */
export function median(values) {
  if (!Array.isArray(values) || values.length === 0) {
    return 0;
  }
  
  const nums = values.filter(Number.isFinite).slice().sort((a, b) => a - b);
  if (nums.length === 0) return 0;
  
  const mid = Math.floor(nums.length / 2);
  return nums.length % 2 !== 0 ? nums[mid] : (nums[mid - 1] + nums[mid]) / 2;
}

/**
 * Normalize implied volatility to decimal format
 * Handles both percentage (>1) and decimal (<1) IV values
 * 
 * @param {number} iv - Raw IV value
 * @returns {number|null} Normalized IV in decimal format (e.g., 0.20 for 20% IV), or null if invalid
 */
export function normalizeIv(iv) {
  const value = Number(iv);
  
  // Validate input
  if (!Number.isFinite(value)) return null;
  if (value <= 0) return null;
  
  // If IV is already in decimal format (0 < iv <= 1), return as-is
  if (value > 0 && value <= 1) {
    return value;
  }
  
  // If IV is in percentage format (> 1), convert to decimal
  // Example: 25 -> 0.25, 150 -> 1.50
  if (value > 1 && value <= 500) {
    return value / 100;
  }
  
  // If IV is unreasonably high (> 500%), treat as invalid
  if (value > 500) {
    console.warn(`[normalizeIv] Unreasonably high IV value: ${value}, treating as invalid`);
    return null;
  }
  
  return null;
}

/**
 * Calculate z-score of a value against a dataset
 * @param {number} value - Value to calculate z-score for
 * @param {number[]} dataset - Array of values for comparison
 * @returns {number|null} Z-score or null if insufficient data
 */
export function zScore(value, dataset) {
  if (!Array.isArray(dataset) || dataset.length < 2) {
    return null;
  }
  
  const validValues = dataset.filter(Number.isFinite);
  if (validValues.length < 2) return null;
  
  const mean = validValues.reduce((sum, v) => sum + v, 0) / validValues.length;
  const variance = validValues.reduce((sum, v) => sum + Math.pow(v - mean, 2), 0) / validValues.length;
  const stdDev = Math.sqrt(variance);
  
  if (stdDev === 0) return 0;
  
  return (value - mean) / stdDev;
}

/**
 * Clamp a value between 0 and 1
 * @param {number} value - Value to clamp
 * @returns {number} Clamped value
 */
export function clamp01(value) {
  return Math.max(0, Math.min(1, value));
}

/**
 * Clamp a value between min and max
 * @param {number} value - Value to clamp
 * @param {number} min - Minimum value
 * @param {number} max - Maximum value
 * @returns {number} Clamped value
 */
export function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

/**
 * Calculate exponential moving average with time adjustment
 * @param {number|null} prevEma - Previous EMA value
 * @param {number} newValue - New value to incorporate
 * @param {number} alpha - Smoothing factor (0-1)
 * @param {number} k - Time adjustment factor
 * @returns {number} Updated EMA
 */
export function emaWithTime(prevEma, newValue, alpha, k = 1) {
  if (!Number.isFinite(newValue)) return prevEma || 0;
  if (!Number.isFinite(prevEma) || prevEma === null) return newValue;
  
  const adjustedAlpha = Math.min(1, alpha * k);
  return adjustedAlpha * newValue + (1 - adjustedAlpha) * prevEma;
}

/**
 * Calculate time-based k factor for EMA adjustment
 * @param {number} prevTs - Previous timestamp in milliseconds
 * @param {number} currentTs - Current timestamp in milliseconds
 * @returns {number} k factor (1 = normal, >1 = larger gap)
 */
export function getKRaw(prevTs, currentTs) {
  if (!Number.isFinite(prevTs) || !Number.isFinite(currentTs)) return 1;
  
  const deltaMs = currentTs - prevTs;
  const expectedDeltaMs = 60000; // 1 minute
  
  return Math.max(1, deltaMs / expectedDeltaMs);
}

/**
 * Safe division with fallback
 * @param {number} numerator 
 * @param {number} denominator 
 * @param {number} fallback - Value to return if division is invalid
 * @returns {number}
 */
export function safeDivide(numerator, denominator, fallback = 0) {
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator)) return fallback;
  if (denominator === 0) return fallback;
  
  const result = numerator / denominator;
  return Number.isFinite(result) ? result : fallback;
}

/**
 * Format number to fixed decimal places
 * @param {number} value 
 * @param {number} decimals 
 * @returns {number}
 */
export function toFixed(value, decimals = 2) {
  if (!Number.isFinite(value)) return 0;
  return Number(value.toFixed(decimals));
}
