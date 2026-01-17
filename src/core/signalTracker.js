/**
 * Signal Tracking System
 * 
 * Manages trade signal lifecycle:
 * 1. Signal confirmation (requires 3+ consecutive minutes)
 * 2. Signal persistence (stores in database)
 * 3. Outcome monitoring (tracks target/stop/expiry)
 * 4. Performance metrics (win rate, P&L)
 */

import { randomUUID } from "crypto";

export class SignalTracker {
  constructor(db) {
    this.db = db;
  }

  /**
   * Update signal confirmation tracking
   * Called every minute with current high-confidence signals
   */
  updateConfirmations(signals, currentSpot) {
    const now = Date.now();
    const minuteTs = Math.floor(now / 60000) * 60000;

    signals.forEach(signal => {
      const confirmationId = `${signal.underlying}_${signal.expiry}_${signal.strike}_${signal.side}`;
      
      // Check if confirmation already exists
      const existing = this.db.prepare(`
        SELECT * FROM signal_confirmations
        WHERE confirmation_id = ?
        AND signal_fired = 0
        ORDER BY minute_ts DESC
        LIMIT 1
      `).get(confirmationId);

      if (existing) {
        // Check if this is consecutive (within 2 minutes of last seen)
        const timeDiff = minuteTs - existing.last_seen_ts;
        const isConsecutive = timeDiff <= 120000; // 2 minutes tolerance

        if (isConsecutive) {
          // Update existing confirmation
          const newCount = existing.consecutive_count + 1;
          const isConfirmed = newCount >= 3;

          this.db.prepare(`
            UPDATE signal_confirmations
            SET consecutive_count = ?,
                last_seen_ts = ?,
                is_confirmed = ?,
                confidence_score = ?,
                spot = ?,
                updated_ts = ?
            WHERE confirmation_id = ?
          `).run(newCount, minuteTs, isConfirmed ? 1 : 0, signal.confidenceScore, currentSpot, now, confirmationId);

          // Fire signal if confirmed and not already fired
          if (isConfirmed && !existing.signal_fired) {
            this.fireSignal(signal, existing, currentSpot);
          }
        } else {
          // Gap detected, reset confirmation
          this.db.prepare(`
            INSERT OR REPLACE INTO signal_confirmations(
              confirmation_id, minute_ts, underlying, expiry, strike, side,
              signal_type, confidence_score, spot, consecutive_count,
              first_seen_ts, last_seen_ts, is_confirmed, signal_fired,
              created_ts, updated_ts
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, 0, 0, ?, ?)
          `).run(
            confirmationId, minuteTs, signal.underlying, signal.expiry,
            signal.strike, signal.side, signal.signalType, signal.confidenceScore,
            currentSpot, minuteTs, minuteTs, now, now
          );
        }
      } else {
        // New confirmation
        this.db.prepare(`
          INSERT INTO signal_confirmations(
            confirmation_id, minute_ts, underlying, expiry, strike, side,
            signal_type, confidence_score, spot, consecutive_count,
            first_seen_ts, last_seen_ts, is_confirmed, signal_fired,
            created_ts, updated_ts
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, 0, 0, ?, ?)
        `).run(
          confirmationId, minuteTs, signal.underlying, signal.expiry,
          signal.strike, signal.side, signal.signalType, signal.confidenceScore,
          currentSpot, minuteTs, minuteTs, now, now
        );
      }
    });
  }

  /**
   * Fire a confirmed signal
   */
  fireSignal(signal, confirmation, currentSpot) {
    const now = Date.now();
    const signalId = randomUUID();
    const expiryTs = now + (30 * 60 * 1000); // 30 minutes expiry

    this.db.prepare(`
      INSERT INTO trade_signals(
        signal_id, fired_ts, underlying, expiry, strike, side, signal_type,
        confidence_score, confidence_level, entry_price, entry_spot,
        target_price, stop_loss, risk_reward_ratio, signal_reasons_json,
        status, expiry_ts, created_ts, updated_ts
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE', ?, ?, ?)
    `).run(
      signalId, now, signal.underlying, signal.expiry, signal.strike, signal.side,
      signal.signalType, signal.confidenceScore, signal.confidenceLevel,
      signal.entryPrice, currentSpot, signal.targetPrice, signal.stopLoss,
      signal.riskRewardRatio, JSON.stringify(signal.reasons),
      expiryTs, now, now
    );

    // Mark confirmation as fired
    this.db.prepare(`
      UPDATE signal_confirmations
      SET signal_fired = 1, signal_id = ?, updated_ts = ?
      WHERE confirmation_id = ?
    `).run(signalId, now, confirmation.confirmation_id);

    console.log(`🔔 Signal fired: ${signal.signalType} ${signal.strike}${signal.side} @ ₹${signal.entryPrice} (Confidence: ${signal.confidenceScore.toFixed(1)})`);
  }

  /**
   * Monitor active signals and update their status
   */
  monitorActiveSignals(optionChainRows) {
    const now = Date.now();
    
    const activeSignals = this.db.prepare(`
      SELECT * FROM trade_signals
      WHERE status = 'ACTIVE'
      ORDER BY fired_ts DESC
    `).all();

    activeSignals.forEach(signal => {
      // Find current price
      const currentOption = optionChainRows.find(
        opt => opt.strike === signal.strike && opt.side === signal.side
      );

      if (!currentOption) {
        // Option not found, might be expired or delisted
        return;
      }

      const currentPrice = currentOption.ltp;
      const pnlPoints = currentPrice - signal.entry_price;
      const pnlPercent = (pnlPoints / signal.entry_price) * 100;

      // Check if target hit
      if (currentPrice >= signal.target_price) {
        this.updateSignalOutcome(signal.signal_id, 'TARGET_HIT', 'WIN', currentPrice, pnlPoints, pnlPercent);
        return;
      }

      // Check if stop loss hit
      if (currentPrice <= signal.stop_loss) {
        this.updateSignalOutcome(signal.signal_id, 'STOP_HIT', 'LOSS', currentPrice, pnlPoints, pnlPercent);
        return;
      }

      // Check if expired
      if (now >= signal.expiry_ts) {
        const outcome = pnlPoints > 0 ? 'WIN' : pnlPoints < 0 ? 'LOSS' : 'EXPIRED';
        this.updateSignalOutcome(signal.signal_id, 'EXPIRED', outcome, currentPrice, pnlPoints, pnlPercent);
        return;
      }
    });
  }

  /**
   * Update signal outcome
   */
  updateSignalOutcome(signalId, status, outcome, exitPrice, pnlPoints, pnlPercent) {
    const now = Date.now();

    this.db.prepare(`
      UPDATE trade_signals
      SET status = ?,
          outcome = ?,
          exit_price = ?,
          exit_ts = ?,
          pnl_points = ?,
          pnl_percent = ?,
          updated_ts = ?
      WHERE signal_id = ?
    `).run(status, outcome, exitPrice, now, pnlPoints, pnlPercent, now, signalId);

    console.log(`📊 Signal ${signalId.substring(0, 8)}: ${status} - ${outcome} (P&L: ${pnlPoints > 0 ? '+' : ''}${pnlPoints.toFixed(1)} points, ${pnlPercent > 0 ? '+' : ''}${pnlPercent.toFixed(1)}%)`);

    // Update performance metrics
    this.updatePerformanceMetrics();
  }

  /**
   * Update daily performance metrics
   */
  updatePerformanceMetrics() {
    const today = new Date().toISOString().split('T')[0];

    const stats = this.db.prepare(`
      SELECT
        COUNT(*) as total_signals,
        SUM(CASE WHEN status = 'ACTIVE' THEN 1 ELSE 0 END) as active_signals,
        SUM(CASE WHEN status != 'ACTIVE' THEN 1 ELSE 0 END) as completed_signals,
        SUM(CASE WHEN outcome = 'WIN' THEN 1 ELSE 0 END) as wins,
        SUM(CASE WHEN outcome = 'LOSS' THEN 1 ELSE 0 END) as losses,
        SUM(CASE WHEN outcome = 'EXPIRED' THEN 1 ELSE 0 END) as expired,
        AVG(CASE WHEN outcome IN ('WIN', 'LOSS') THEN pnl_points END) as avg_pnl_points,
        AVG(CASE WHEN outcome IN ('WIN', 'LOSS') THEN pnl_percent END) as avg_pnl_percent,
        SUM(CASE WHEN outcome IN ('WIN', 'LOSS') THEN pnl_points ELSE 0 END) as total_pnl_points,
        MAX(pnl_points) as best_trade_points,
        MIN(pnl_points) as worst_trade_points,
        SUM(CASE WHEN confidence_level = 'HIGH' THEN 1 ELSE 0 END) as high_conf_signals,
        SUM(CASE WHEN confidence_level = 'HIGH' AND outcome = 'WIN' THEN 1 ELSE 0 END) as high_conf_wins
      FROM trade_signals
      WHERE DATE(fired_ts / 1000, 'unixepoch') = ?
    `).get(today);

    const winRate = stats.completed_signals > 0 ? (stats.wins / stats.completed_signals) * 100 : null;
    const highConfWinRate = stats.high_conf_signals > 0 ? (stats.high_conf_wins / stats.high_conf_signals) * 100 : null;

    this.db.prepare(`
      INSERT OR REPLACE INTO signal_performance(
        metric_date, total_signals, active_signals, completed_signals,
        wins, losses, expired, win_rate, avg_pnl_points, avg_pnl_percent,
        total_pnl_points, best_trade_points, worst_trade_points,
        high_conf_signals, high_conf_wins, high_conf_win_rate, updated_ts
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      today, stats.total_signals, stats.active_signals, stats.completed_signals,
      stats.wins, stats.losses, stats.expired, winRate, stats.avg_pnl_points,
      stats.avg_pnl_percent, stats.total_pnl_points, stats.best_trade_points,
      stats.worst_trade_points, stats.high_conf_signals, stats.high_conf_wins,
      highConfWinRate, Date.now()
    );
  }

  /**
   * Get active signals
   */
  getActiveSignals() {
    return this.db.prepare(`
      SELECT * FROM trade_signals
      WHERE status = 'ACTIVE'
      ORDER BY fired_ts DESC
    `).all();
  }

  /**
   * Get signal history
   */
  getSignalHistory(limit = 50) {
    return this.db.prepare(`
      SELECT * FROM trade_signals
      ORDER BY fired_ts DESC
      LIMIT ?
    `).all(limit);
  }

  /**
   * Get performance metrics
   */
  getPerformanceMetrics(days = 7) {
    return this.db.prepare(`
      SELECT * FROM signal_performance
      ORDER BY metric_date DESC
      LIMIT ?
    `).all(days);
  }
}
