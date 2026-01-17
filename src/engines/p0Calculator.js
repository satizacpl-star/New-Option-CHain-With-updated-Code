/**
 * P0 Analytics Calculator
 * Computes IV smile, Vol/OI trends, liquidity metrics, and premium tracking
 * from existing chain_min data
 */

import { createRequire } from "node:module";
import { getConfig } from "../config/defaults.js";
import { parseExpiryToMs } from "../utils/time.js";
import { normalizeIv } from "../utils/common.js";

const require = createRequire(import.meta.url);
const { computeGamma } = require("../core/pricing.js");
const MS_IN_YEAR = 365 * 24 * 60 * 60 * 1000;

export class P0Calculator {
  constructor(db) {
    this.db = db;
    this.config = getConfig();
  }

  /**
   * Main calculation entry point
   * Called by poller after chain_min is updated
   */
  calculate({ underlying, expiry, minute_ts, spot, atm_strike }) {
    if (!underlying || !expiry || !minute_ts) {
      console.log('[P0 Calculator] Skipping - missing context');
      return;
    }

    try {
      // Get current chain data
      const chainData = this.db.prepare(`
        SELECT * FROM chain_min
        WHERE underlying = ? AND expiry = ? AND minute_ts = ?
        ORDER BY strike, side
      `).all(underlying, expiry, minute_ts);

      if (chainData.length === 0) {
        console.log('[P0 Calculator] No chain data found');
        return;
      }

      // Calculate each P0 metric
      this.calculateIVSmile(chainData, underlying, expiry, minute_ts, atm_strike);
      this.calculateVolOITimeseries(chainData, underlying, expiry, minute_ts, atm_strike);
      this.calculateLiquiditySpread(chainData, underlying, expiry, minute_ts);
      this.calculatePremiumMovers(chainData, underlying, expiry, minute_ts);
      this.calculatePCRTrend(underlying, expiry, minute_ts);
      this.calculateGEXProfile(chainData, underlying, expiry, minute_ts, spot);

      console.log(`[P0 Calculator] Completed for ${underlying} ${expiry} at ${new Date(minute_ts).toLocaleTimeString('en-IN')}`);
    } catch (error) {
      console.error('[P0 Calculator] Error:', error);
    }
  }

  /**
   * Calculate IV Smile and Skew
   */
  calculateIVSmile(chainData, underlying, expiry, minute_ts, atm_strike) {
    const stmt = this.db.prepare(`
      INSERT OR REPLACE INTO iv_smile 
      (minute_ts, underlying, expiry, strike, side, iv, skew_slope, smirk_steepness, smirk_zscore)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    // Group by side
    const ceData = chainData.filter(d => d.side === 'CE' && d.iv);
    const peData = chainData.filter(d => d.side === 'PE' && d.iv);

    // Calculate skew slope (OTM vs ATM)
    let ceSkew = null, peSkew = null;
    if (ceData.length >= 2 && atm_strike) {
      const atmCE = ceData.find(d => d.strike === atm_strike);
      const otmCE = ceData.find(d => d.strike > atm_strike + 200);
      if (atmCE && otmCE && atmCE.iv && otmCE.iv) {
        ceSkew = (otmCE.iv - atmCE.iv) / (otmCE.strike - atmCE.strike);
      }
    }

    if (peData.length >= 2 && atm_strike) {
      const atmPE = peData.find(d => d.strike === atm_strike);
      const otmPE = peData.find(d => d.strike < atm_strike - 200);
      if (atmPE && otmPE && atmPE.iv && otmPE.iv) {
        peSkew = (otmPE.iv - atmPE.iv) / (atmPE.strike - otmPE.strike);
      }
    }

    // Calculate smirk steepness (put skew steeper than call skew)
    const smirkSteepness = (peSkew && ceSkew) ? Math.abs(peSkew) / Math.abs(ceSkew) : null;
    const smirkZscore = smirkSteepness ? (smirkSteepness - 1.5) / 0.3 : null; // Simplified z-score

    // Insert data for all strikes
    [...ceData, ...peData].forEach(d => {
      stmt.run(
        minute_ts,
        underlying,
        expiry,
        d.strike,
        d.side,
        d.iv,
        d.side === 'CE' ? ceSkew : peSkew,
        smirkSteepness,
        smirkZscore
      );
    });
  }

  /**
   * Calculate Vol/OI Time Series
   */
  calculateVolOITimeseries(chainData, underlying, expiry, minute_ts, atm_strike) {
    if (!atm_strike) return;

    const stmt = this.db.prepare(`
      INSERT OR REPLACE INTO vol_oi_timeseries 
      (minute_ts, underlying, expiry, strike, side, vol_to_oi, roc_5m, is_spike)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);

    // Get historical data for rate of change calculation
    const fiveMinAgo = minute_ts - 5 * 60 * 1000;
    const historicalData = this.db.prepare(`
      SELECT strike, side, vol_to_oi FROM vol_oi_timeseries
      WHERE underlying = ? AND expiry = ? AND strike = ? AND minute_ts >= ?
      ORDER BY minute_ts DESC
    `).all(underlying, expiry, atm_strike, fiveMinAgo);

    // Focus on ATM strikes
    const atmData = chainData.filter(d => Math.abs(d.strike - atm_strike) <= 100);

    atmData.forEach(d => {
      const volOI = d.vol_to_oi || 0;
      
      // Calculate 5m rate of change
      const historical = historicalData.find(h => h.strike === d.strike && h.side === d.side);
      const roc5m = historical && historical.vol_to_oi ? 
        ((volOI - historical.vol_to_oi) / historical.vol_to_oi) * 100 : 0;

      // Detect spikes (>200% change or Vol/OI > 3)
      const isSpike = (Math.abs(roc5m) > 200 || volOI > 3) ? 1 : 0;

      stmt.run(
        minute_ts,
        underlying,
        expiry,
        d.strike,
        d.side,
        volOI,
        roc5m,
        isSpike
      );
    });
  }

  /**
   * Calculate Liquidity Spread
   */
  calculateLiquiditySpread(chainData, underlying, expiry, minute_ts) {
    const stmt = this.db.prepare(`
      INSERT OR REPLACE INTO liquidity_spread 
      (minute_ts, underlying, expiry, strike, side, spread_pct, bid_depth, ask_depth, depth_imbalance, is_vacuum, vacuum_reason)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const depthSnapshot = this.getLatestDepthSnapshot(underlying, minute_ts);
    const bidDepth = depthSnapshot?.bid_depth ?? null;
    const askDepth = depthSnapshot?.ask_depth ?? null;
    const depthImbalanceValue = depthSnapshot?.depth_imbalance ?? 0;

    chainData.forEach(d => {
      const bid = Number.isFinite(d.bid) ? d.bid : 0;
      const ask = Number.isFinite(d.ask) ? d.ask : 0;
      const ltp = d.ltp || 0;
      
      // Calculate spread percentage
      const spreadPct = Number.isFinite(d.spread_pct) ? d.spread_pct : ltp > 0 && Number.isFinite(d.ask) && Number.isFinite(d.bid)
        ? ((d.ask - d.bid) / ltp) * 100
        : 0;

      // Detect liquidity vacuum
      const isVacuum = spreadPct > 10 || (ask - bid) > 5 ? 1 : 0;
      const vacuumReason = spreadPct > 10 ? 'WIDE_SPREAD' : 
                           (ask - bid) > 5 ? 'LARGE_ABSOLUTE_SPREAD' : null;

      stmt.run(
        minute_ts,
        underlying,
        expiry,
        d.strike,
        d.side,
        spreadPct,
        bidDepth,
        askDepth,
        depthImbalanceValue,
        isVacuum,
        vacuumReason
      );
    });
  }

  /**
   * Calculate Premium Movers
   */
  calculatePremiumMovers(chainData, underlying, expiry, minute_ts) {
    const stmt = this.db.prepare(`
      INSERT OR REPLACE INTO premium_movers 
      (minute_ts, underlying, expiry, strike, side, ltp, pct_chg_1m, pct_chg_5m, volume, delta_oi, spread_pct, iv, passes_liquidity_gate)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    // Get historical LTP for percentage change calculation
    const oneMinAgo = minute_ts - 1 * 60 * 1000;
    const fiveMinAgo = minute_ts - 5 * 60 * 1000;

    const historicalLTP = this.db.prepare(`
      SELECT strike, side, ltp, minute_ts FROM chain_min
      WHERE underlying = ? AND expiry = ? AND minute_ts >= ?
      ORDER BY minute_ts DESC
    `).all(underlying, expiry, fiveMinAgo);

    chainData.forEach(d => {
      const ltp = d.ltp || 0;
      
      // Find historical LTP
      const ltp1m = historicalLTP.find(h => 
        h.strike === d.strike && h.side === d.side && Math.abs(h.minute_ts - oneMinAgo) < 30000
      );
      const ltp5m = historicalLTP.find(h => 
        h.strike === d.strike && h.side === d.side && Math.abs(h.minute_ts - fiveMinAgo) < 30000
      );

      const pctChg1m = ltp1m && ltp1m.ltp ? ((ltp - ltp1m.ltp) / ltp1m.ltp) * 100 : 0;
      const pctChg5m = ltp5m && ltp5m.ltp ? ((ltp - ltp5m.ltp) / ltp5m.ltp) * 100 : 0;

      // Calculate spread
      const spreadPct = Number.isFinite(d.spread_pct) ? d.spread_pct : ltp > 0 && Number.isFinite(d.ask) && Number.isFinite(d.bid)
        ? (((d.ask || 0) - (d.bid || 0)) / ltp) * 100
        : 0;

      // Liquidity gate check
      const passesGate = (
        ltp >= 5 && 
        spreadPct < 15 && 
        (d.volume || 0) >= 100 && 
        (d.oi || 0) >= 1000
      ) ? 1 : 0;

      stmt.run(
        minute_ts,
        underlying,
        expiry,
        d.strike,
        d.side,
        ltp,
        pctChg1m,
        pctChg5m,
        d.volume || 0,
        d.delta_oi || 0,
        spreadPct,
        d.iv,
        passesGate
      );
    });
  }

  /**
   * Calculate PCR Trend
   */
  calculatePCRTrend(underlying, expiry, minute_ts) {
    // Get recent PCR values
    const recentPCR = this.db.prepare(`
      SELECT 
        minute_ts,
        SUM(CASE WHEN side = 'CE' THEN oi ELSE 0 END) as call_oi,
        SUM(CASE WHEN side = 'PE' THEN oi ELSE 0 END) as put_oi
      FROM chain_min
      WHERE underlying = ? AND expiry = ? AND minute_ts >= ?
      GROUP BY minute_ts
      ORDER BY minute_ts DESC
      LIMIT 10
    `).all(underlying, expiry, minute_ts - 10 * 60 * 1000);

    if (recentPCR.length < 2) return;

    const current = recentPCR[0];
    const prev1 = recentPCR[1] || current;
    const prev2 = recentPCR[2] || prev1;

    const pcrCurrent = current.call_oi > 0 ? current.put_oi / current.call_oi : 0;
    const pcrPrev1 = prev1.call_oi > 0 ? prev1.put_oi / prev1.call_oi : 0;
    const pcrPrev2 = prev2.call_oi > 0 ? prev2.put_oi / prev2.call_oi : 0;

    // Calculate velocity and acceleration
    const velocity = pcrCurrent - pcrPrev1;
    const acceleration = velocity - (pcrPrev1 - pcrPrev2);

    // Trend strength (simplified z-score)
    const avgPCR = recentPCR.reduce((sum, r) => {
      const pcr = r.call_oi > 0 ? r.put_oi / r.call_oi : 0;
      return sum + pcr;
    }, 0) / recentPCR.length;
    const trendStrength = (pcrCurrent - avgPCR) / 0.1; // Simplified

    // Detect reversals
    // PCR interpretation: Lower PCR = Bullish, Higher PCR = Bearish
    // Positive acceleration = PCR rising faster = Bearish
    // Negative acceleration = PCR falling faster = Bullish
    const isReversal = Math.abs(acceleration) > 0.05 ? 1 : 0;
    const reversalDirection = acceleration > 0 ? 'BEARISH' : acceleration < 0 ? 'BULLISH' : null;

    this.db.prepare(`
      INSERT OR REPLACE INTO pcr_trend 
      (minute_ts, underlying, expiry, pcr_value, pcr_velocity, pcr_acceleration, trend_strength_zscore, is_reversal, reversal_direction)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      minute_ts,
      underlying,
      expiry,
      pcrCurrent,
      velocity,
      acceleration,
      trendStrength,
      isReversal,
      reversalDirection
    );
  }

  /**
   * Calculate GEX Profile (simplified - using OI as proxy for gamma)
   */
  calculateGEXProfile(chainData, underlying, expiry, minute_ts, spot) {
    if (!spot) return;

    const stmt = this.db.prepare(`
      INSERT OR REPLACE INTO gex_profile 
      (minute_ts, underlying, expiry, strike, net_gex, ce_gamma, pe_gamma, is_gamma_wall, wall_type, gamma_flip_level)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const ivRows = this.loadLatestIv(underlying, expiry, minute_ts);
    const ivMap = new Map(ivRows.map(row => [`${row.strike}-${row.side}`, row.iv]));

    const T = this.getYearsToExpiry(expiry, minute_ts);
    if (!Number.isFinite(T) || T <= 0) {
      return;
    }

    const pricingConfig = this.config.PRICING || {};
    const r = Number(pricingConfig.RISK_FREE_RATE ?? 0);
    const q = Number(pricingConfig.DIVIDEND_YIELD ?? 0);
    const ivThreshold = Number(pricingConfig.IV_PERCENT_THRESHOLD ?? 1.5);

    // Group by strike
    const strikeMap = new Map();
    chainData.forEach(d => {
      if (!strikeMap.has(d.strike)) {
        strikeMap.set(d.strike, { strike: d.strike, ceOI: 0, peOI: 0, ceIv: null, peIv: null });
      }
      const strike = strikeMap.get(d.strike);
      if (d.side === 'CE') {
        strike.ceOI = d.oi || 0;
        strike.ceIv = ivMap.get(`${d.strike}-CE`);
      } else {
        strike.peOI = d.oi || 0;
        strike.peIv = ivMap.get(`${d.strike}-PE`);
      }
    });

    // Calculate net GEX (using OI as proxy)
    const strikes = Array.from(strikeMap.values());
    const maxOI = Math.max(...strikes.map(s => s.ceOI + s.peOI));

    strikes.forEach(s => {
      const ceIv = normalizeIv(s.ceIv);
      const peIv = normalizeIv(s.peIv);
      const ceGamma = Number.isFinite(ceIv) ? computeGamma(spot, s.strike, r, q, ceIv, T) * s.ceOI : 0;
      const peGamma = Number.isFinite(peIv) ? computeGamma(spot, s.strike, r, q, peIv, T) * s.peOI : 0;
      
      // Net GEX: Dealer positioning (same formula as gex.js)
      const netGex = peGamma - ceGamma;

      // Detect gamma walls (high OI concentration)
      const totalOI = s.ceOI + s.peOI;
      const isWall = totalOI > maxOI * 0.7 ? 1 : 0;
      const wallType = s.strike > spot ? 'RESISTANCE' : 'SUPPORT';

      stmt.run(
        minute_ts,
        underlying,
        expiry,
        s.strike,
        netGex,
        ceGamma,
        peGamma,
        isWall,
        isWall ? wallType : null,
        spot // Simplified - actual flip level requires more complex calculation
      );
    });
  }

  /**
   * Clean old data (keep last 24 hours)
   */
  cleanup() {
    const cutoff = Date.now() - 24 * 60 * 60 * 1000;
    const tables = [
      'iv_smile', 'vol_oi_timeseries', 'liquidity_spread',
      'premium_movers', 'pcr_trend', 'gex_profile',
      'momentum_velocity', 'gamma_regime', 'premium_decay', 'execution_gates'
    ];

    tables.forEach(table => {
      try {
        this.db.prepare(`DELETE FROM ${table} WHERE minute_ts < ?`).run(cutoff);
      } catch (e) {
        // Table might not exist yet
      }
    });
  }

  getYearsToExpiry(expiry, minute_ts) {
    const expiryMs = parseExpiryToMs(expiry);
    if (!Number.isFinite(expiryMs)) return null;
    const timeToExpiryMs = expiryMs - minute_ts;
    if (!Number.isFinite(timeToExpiryMs) || timeToExpiryMs <= 0) return 0;
    return timeToExpiryMs / MS_IN_YEAR;
  }

  loadLatestIv(underlying, expiry, minute_ts) {
    try {
      return this.db.prepare(`
        SELECT t.strike, t.side, t.iv
        FROM iv_track t
        JOIN (
          SELECT strike, side, MAX(minute_ts) AS minute_ts
          FROM iv_track
          WHERE underlying = ? AND expiry = ? AND minute_ts <= ?
          GROUP BY strike, side
        ) latest
          ON t.strike = latest.strike
         AND t.side = latest.side
         AND t.minute_ts = latest.minute_ts
        WHERE t.underlying = ? AND t.expiry = ?
      `).all(underlying, expiry, minute_ts, underlying, expiry);
    } catch (err) {
      return [];
    }
  }

  getLatestDepthSnapshot(underlying, minute_ts) {
    const maxAge = Number(this.config.DEPTH?.SNAPSHOT_MAX_AGE_MS ?? 60000);
    try {
      const row = this.db.prepare(`
        SELECT ts, bid_depth, ask_depth, depth_imbalance
        FROM market_depth_snapshot
        WHERE underlying = ? AND ts <= ?
        ORDER BY ts DESC
        LIMIT 1
      `).get(underlying, minute_ts);
      if (!row) return null;
      if (Number.isFinite(maxAge) && row.ts < minute_ts - maxAge) return null;
      return row;
    } catch {
      return null;
    }
  }
}
