/**
 * Application Defaults & Thresholds
 */

const DEFAULT_CONFIG = {
  // Core gates and filtering
  LIQUIDITY_GATES: {
    MIN_VOLUME: 5,
    MIN_OI: 100,
    MAX_SPREAD_PCT: 0.5,
    MIN_LTP: 10,
    STALE_LTP_SECS: 300
  },

  // Instrument Defaults
  INSTRUMENT_DEFAULTS: {
    // Index options (NIFTY, BANKNIFTY)
    IDX_I: {
      defaultATMWindow: 5,
      premiumScale: 1.0,
      defaultExpiry: 'WEEKLY' // or DATE
    },
    // MCX Commodities (CRUDE, GAS, GOLD, SILVER)
    MCXFO: {
      defaultATMWindow: 3,
      premiumScale: 0.5,
      defaultExpiry: 'DAILY'
    }
  },

  // Scoring defaults (Option Buyer)
  SCORING: {
    HIGH_CONFIDENCE_THRESHOLD: 7.0,
    MODERATE_CONFIDENCE_THRESHOLD: 5.0,
    PREMIUM_MOMENTUM_WINDOW: 60000, // 60 seconds
    SESSION_START_IST: 9.5, // 9:30 AM
    SESSION_END_IST: 15.5, // 3:30 PM
    HIGH_VOL_WINDOWS: [
      { start: 9.5, end: 10.5 },  // 9:30-10:30 AM
      { start: 14, end: 15.5 }    // 2:00-3:30 PM
    ]
  },

  // Retention policies
  RETENTION: {
    CHAIN_MIN_HOURS: 2,
    CHAIN_RAW_HOURS: 24,
    SIGNAL_TRACKING_DAYS: 7,
    SESSION_META_DAYS: 30
  },

  // Technical defaults for analysis
  TECHNICAL: {
    ATM_WINDOW: 20,           // Number of strikes around ATM
    STRIKE_STEP: 50,          // Default strike interval (updated per instrument)
    CLUSTER_DISTANCE: 100,    // Distance to consider clusters
    WALL_SCORE_THRESHOLD: 5.0 // Minimum score for wall identification
  },
  WALLS: {
    OI_ALPHA: 2 / (10 + 1),
    DOI_ALPHA: 2 / (5 + 1),
    SCORE_ALPHA: 0.3333,
    VOL_ALPHA: 0.3333,
    Z0: 0.5,
    Z_SCALE: 3.0
  },

  PRICING: {
    RISK_FREE_RATE: 0.05,
    DIVIDEND_YIELD: 0.013, // FIXED: NIFTY has ~1.3% dividend yield (was 0.0)
    IV_PERCENT_THRESHOLD: 1.5
  },

  OPTION_BUYER: {
    BASE_STOP_LOSS_PCT: 0.35,
    MIN_STOP_LOSS_PCT: 0.2,
    WALL_STEP_TIGHTEN_PCT: 0.02,
    WALL_DISTANCE_MAX_STEPS: 5
  },

  DEPTH: {
    SNAPSHOT_MAX_AGE_MS: 60000
  },

  // P0 signal thresholds
  VOL_OI_BASELINE_WINDOW_MINUTES: 15,
  VOL_OI_SPIKE_MULTIPLIER: 0.5, // 50% above baseline
  VOL_OI_ABSOLUTE_FLOOR: 0.1,
  LIQUIDITY_BASELINE_WINDOW_MINUTES: 15,
  LIQUIDITY_SPREAD_MAX_PCT: 5, // percent
  LIQUIDITY_SPREAD_EXPANSION_PCT: 0.5 // 50% above baseline
};

/**
 * Get configuration object (can be extended in future for environment-specific overrides)
 * @returns {Object} Configuration object
 */
function getConfig() {
  return DEFAULT_CONFIG;
}

/**
 * Get specific config section
 * @param {string} section - Configuration section name
 * @returns {Object} Configuration section or null if not found
 */
function getConfigSection(section) {
  return DEFAULT_CONFIG[section] || null;
}

// Export both named and default for flexibility
export { getConfig, getConfigSection, DEFAULT_CONFIG };
export default DEFAULT_CONFIG;
