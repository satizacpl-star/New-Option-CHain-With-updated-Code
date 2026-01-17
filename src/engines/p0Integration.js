/**
 * P0 Analytics Integration
 * Wraps the P0Calculator and provides hooks for the poller
 */

import { P0Calculator } from './p0Calculator.js';

export class P0Integration {
  constructor(db) {
    this.db = db;
    this.calculator = new P0Calculator(db);
    this.lastCalculation = null;
  }

  /**
   * Call this after chain_min data is written
   * This should be integrated into your poller's data processing pipeline
   */
  onChainDataUpdated({ underlying, expiry, minute_ts, spot, atm_strike }) {
    // Throttle calculations (max once per minute per instrument/expiry)
    const cacheKey = `${underlying}_${expiry}_${minute_ts}`;
    if (this.lastCalculation === cacheKey) {
      return;
    }

    try {
      this.calculator.calculate({ underlying, expiry, minute_ts, spot, atm_strike });
      this.lastCalculation = cacheKey;
    } catch (error) {
      console.error('[P0 Integration] Calculation error:', error);
    }
  }

  /**
   * Clean up old data (call periodically, e.g., once per hour)
   */
  cleanup() {
    try {
      this.calculator.cleanup();
      console.log('[P0 Integration] Cleanup completed');
    } catch (error) {
      console.error('[P0 Integration] Cleanup error:', error);
    }
  }
}
