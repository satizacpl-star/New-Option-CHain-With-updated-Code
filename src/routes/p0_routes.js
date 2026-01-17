/**
 * P0 Extended Features API Routes
 * Mandatory charts and option buyer survival modules
 */

import { scoreOptionBuyerStrikes, getOverallConfidence } from '../engines/optionBuyerScore.js';

function formatTimestamp(ts) {
  if (!ts) return null;
  const date = new Date(ts);
  return {
    iso: date.toISOString(),
    time: date.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }),
    date: date.toLocaleDateString('en-IN'),
    timestamp: ts
  };
}

export function addP0Routes(router, db) {
  function getSummary() {
    const row = db.prepare("SELECT value_json FROM latest_cache WHERE key='summary'").get();
    return row ? JSON.parse(row.value_json) : null;
  }

  // Trade Recommendation Dashboard - Combined Signals
  router.get("/v1/buyer/combined-signals", (req, res) => {
    const summary = getSummary();
    const underlying = String(req.query.underlying || summary?.underlying || "");
    const expiry = String(req.query.expiry || summary?.expiry || "");
    const spot = Number(summary?.spot || 0);

    if (!underlying || !expiry || !spot) {
      return res.json({
        recommendations: [],
        overallConfidence: "0.0",
        timestamp: Date.now(),
        spot: 0,
        maxPain: 0,
        message: "Insufficient data. Waiting for market data..."
      });
    }

    try {
      const recommendations = scoreOptionBuyerStrikes(db, underlying, expiry, spot);
      const overallConfidence = getOverallConfidence(recommendations);

      // Get max pain for response
      const maxPainRow = db.prepare(`
        SELECT max_pain FROM session_meta
        WHERE underlying = ? AND expiry = ?
        ORDER BY minute_ts DESC LIMIT 1
      `).get(underlying, expiry);
      const maxPain = maxPainRow?.max_pain || spot;

      // Remove totalScore from response (used only for sorting)
      const cleanedRecommendations = recommendations.map(r => {
        const { totalScore, ...rest } = r;
        return rest;
      });

      res.json({
        recommendations: cleanedRecommendations,
        overallConfidence,
        timestamp: Date.now(),
        spot,
        maxPain,
        message: cleanedRecommendations.length === 0 
          ? "No High-Confidence Trades Available. Waiting for optimal market conditions..." 
          : null
      });
    } catch (error) {
      console.error('Error in combined-signals:', error);
      res.status(500).json({
        recommendations: [],
        overallConfidence: "0.0",
        timestamp: Date.now(),
        spot,
        error: "Error calculating recommendations"
      });
    }
  });

  // GEX / Gamma Profile
  router.get("/v1/p0/gex-profile", (req, res) => {
    const summary = getSummary();
    const underlying = String(req.query.underlying || summary?.underlying || "");
    const expiry = String(req.query.expiry || summary?.expiry || "");

    const profile = db.prepare(`
      SELECT * FROM gex_profile
      WHERE underlying=? AND expiry=?
      ORDER BY minute_ts DESC, strike
      LIMIT 100
    `).all(underlying, expiry);

    if (!profile.length) {
      return res.json({ profile: [], topWalls: { above: [], below: [] }, flipLevel: null, updatedAt: null });
    }

    const latest = profile[0].minute_ts;
    const latestProfile = profile.filter(p => p.minute_ts === latest);
    const walls = latestProfile.filter(p => p.is_gamma_wall === 1);

    res.json({
      profile: latestProfile.map(p => ({
        strike: p.strike,
        netGex: p.net_gex,
        ceGamma: p.ce_gamma,
        peGamma: p.pe_gamma,
        isWall: p.is_gamma_wall === 1,
        wallType: p.wall_type
      })),
      topWalls: {
        above: walls.filter(w => w.wall_type === "RESISTANCE").slice(0, 3),
        below: walls.filter(w => w.wall_type === "SUPPORT").slice(0, 3)
      },
      flipLevel: latestProfile[0].gamma_flip_level,
      updatedAt: formatTimestamp(latest)
    });
  });

  // IV Smile / Skew
  router.get("/v1/p0/iv-smile", (req, res) => {
    const summary = getSummary();
    const underlying = String(req.query.underlying || summary?.underlying || "");
    const expiry = String(req.query.expiry || summary?.expiry || "");

    const ivData = db.prepare(`
      SELECT * FROM iv_smile
      WHERE underlying=? AND expiry=?
      ORDER BY minute_ts DESC, strike, side
      LIMIT 100
    `).all(underlying, expiry);

    if (!ivData.length) {
      return res.json({ smile: { CE: [], PE: [] }, skewMetrics: null, updatedAt: null });
    }

    const latest = ivData[0].minute_ts;
    const latestData = ivData.filter(d => d.minute_ts === latest);
    const ceData = latestData.filter(d => d.side === "CE");
    const peData = latestData.filter(d => d.side === "PE");
    const atmData = latestData.find(d => d.skew_slope !== null);

    res.json({
      smile: {
        CE: ceData.map(d => ({ strike: d.strike, iv: d.iv })),
        PE: peData.map(d => ({ strike: d.strike, iv: d.iv }))
      },
      skewMetrics: atmData ? {
        skewSlope: atmData.skew_slope,
        smirkSteepness: atmData.smirk_steepness,
        smirkZscore: atmData.smirk_zscore,
        signal: atmData.smirk_zscore && Math.abs(atmData.smirk_zscore) > 1.5 ? "Skew steepening - reversal fuel" : null
      } : null,
      updatedAt: formatTimestamp(latest)
    });
  });

  // Vol/OI Time-Series
  router.get("/v1/p0/vol-oi-timeseries", (req, res) => {
    const summary = getSummary();
    const underlying = String(req.query.underlying || summary?.underlying || "");
    const expiry = String(req.query.expiry || summary?.expiry || "");
    const atmStrike = Number(req.query.atmStrike || summary?.atm_strike || 0);
    const windowMinutes = Number(req.query.window || 60);

    const latestRow = db.prepare(`
      SELECT minute_ts FROM vol_oi_timeseries
      WHERE underlying=? AND expiry=? AND strike=?
      ORDER BY minute_ts DESC
      LIMIT 1
    `).get(underlying, expiry, atmStrike);
    const anchorTs = latestRow?.minute_ts ?? Date.now();
    const startTs = anchorTs - windowMinutes * 60 * 1000;

    const data = db.prepare(`
      SELECT * FROM vol_oi_timeseries
      WHERE underlying=? AND expiry=? AND strike=?
        AND minute_ts >= ?
      ORDER BY minute_ts ASC
    `).all(underlying, expiry, atmStrike, startTs);

    const ceData = data.filter(d => d.side === "CE");
    const peData = data.filter(d => d.side === "PE");
    const spikes = data.filter(d => d.is_spike === 1);

    res.json({
      timeseries: {
        CE: ceData.map(d => ({ ts: d.minute_ts, volOi: d.vol_to_oi, roc5m: d.roc_5m })),
        PE: peData.map(d => ({ ts: d.minute_ts, volOi: d.vol_to_oi, roc5m: d.roc_5m }))
      },
      spikes: spikes.map(s => ({
        ts: s.minute_ts,
        strike: s.strike,
        side: s.side,
        volOi: s.vol_to_oi,
        roc5m: s.roc_5m,
        label: "Impulse",
        time: formatTimestamp(s.minute_ts)
      })),
      updatedAt: data.length > 0 ? formatTimestamp(data[data.length - 1].minute_ts) : null
    });
  });

  // Liquidity Vacuum
  router.get("/v1/p0/liquidity-vacuum", (req, res) => {
    const summary = getSummary();
    const underlying = String(req.query.underlying || summary?.underlying || "");
    const expiry = String(req.query.expiry || summary?.expiry || "");
    const atmStrike = Number(req.query.atmStrike || summary?.atm_strike || 0);
    const windowMinutes = Number(req.query.window || 60);

    const latestRow = db.prepare(`
      SELECT minute_ts FROM liquidity_spread
      WHERE underlying=? AND expiry=? AND strike=?
      ORDER BY minute_ts DESC
      LIMIT 1
    `).get(underlying, expiry, atmStrike);
    const anchorTs = latestRow?.minute_ts ?? Date.now();
    const startTs = anchorTs - windowMinutes * 60 * 1000;

    const data = db.prepare(`
      SELECT * FROM liquidity_spread
      WHERE underlying=? AND expiry=? AND strike=?
        AND minute_ts >= ?
      ORDER BY minute_ts ASC
    `).all(underlying, expiry, atmStrike, startTs);

    const ceData = data.filter(d => d.side === "CE");
    const peData = data.filter(d => d.side === "PE");
    const vacuums = data.filter(d => d.is_vacuum === 1);

    res.json({
      history: {
        CE: ceData.map(d => ({ ts: d.minute_ts, spreadPct: d.spread_pct, depthImbalance: d.depth_imbalance })),
        PE: peData.map(d => ({ ts: d.minute_ts, spreadPct: d.spread_pct, depthImbalance: d.depth_imbalance }))
      },
      vacuums: vacuums.map(v => ({
        ts: v.minute_ts,
        strike: v.strike,
        side: v.side,
        spreadPct: v.spread_pct,
        reason: v.vacuum_reason,
        time: formatTimestamp(v.minute_ts)
      })),
      currentVacuum: vacuums.length > 0 ? vacuums[vacuums.length - 1] : null,
      blockNewEntries: vacuums.length > 0,
      updatedAt: data.length > 0 ? formatTimestamp(data[data.length - 1].minute_ts) : null
    });
  });

  // Premium Movers
  router.get("/v1/p0/premium-movers", (req, res) => {
    const summary = getSummary();
    const underlying = String(req.query.underlying || summary?.underlying || "");
    const expiry = String(req.query.expiry || summary?.expiry || "");

    const data = db.prepare(`
      SELECT * FROM premium_movers
      WHERE underlying=? AND expiry=?
      ORDER BY minute_ts DESC, ABS(pct_chg_5m) DESC
      LIMIT 50
    `).all(underlying, expiry);

    if (!data.length) {
      return res.json({ topGainers: [], topLosers: [], updatedAt: null });
    }

    const latest = data[0].minute_ts;
    const latestData = data.filter(d => d.minute_ts === latest && d.passes_liquidity_gate === 1);

    res.json({
      topGainers: latestData
        .filter(d => (d.pct_chg_5m || 0) > 0)
        .sort((a, b) => b.pct_chg_5m - a.pct_chg_5m)
        .slice(0, 10)
        .map(d => ({
          strike: d.strike,
          side: d.side,
          ltp: d.ltp,
          pctChg1m: d.pct_chg_1m,
          pctChg5m: d.pct_chg_5m,
          volume: d.volume,
          deltaOi: d.delta_oi,
          spreadPct: d.spread_pct,
          iv: d.iv
        })),
      topLosers: latestData
        .filter(d => (d.pct_chg_5m || 0) < 0)
        .sort((a, b) => a.pct_chg_5m - b.pct_chg_5m)
        .slice(0, 10)
        .map(d => ({
          strike: d.strike,
          side: d.side,
          ltp: d.ltp,
          pctChg1m: d.pct_chg_1m,
          pctChg5m: d.pct_chg_5m,
          volume: d.volume,
          deltaOi: d.delta_oi,
          spreadPct: d.spread_pct,
          iv: d.iv
        })),
      updatedAt: formatTimestamp(latest)
    });
  });

  // PCR Trend Strength
  router.get("/v1/p0/pcr-trend", (req, res) => {
    const summary = getSummary();
    const underlying = String(req.query.underlying || summary?.underlying || "");
    const expiry = String(req.query.expiry || summary?.expiry || "");
    const windowMinutes = Number(req.query.window || 60);

    const now = Date.now();
    const startTs = now - windowMinutes * 60 * 1000;

    const data = db.prepare(`
      SELECT * FROM pcr_trend
      WHERE underlying=? AND expiry=?
        AND minute_ts >= ?
      ORDER BY minute_ts ASC
    `).all(underlying, expiry, startTs);

    const reversals = data.filter(d => d.is_reversal === 1);
    const latest = data.length > 0 ? data[data.length - 1] : null;

    res.json({
      history: data.map(d => ({
        ts: d.minute_ts,
        pcrValue: d.pcr_value,
        velocity: d.pcr_velocity,
        acceleration: d.pcr_acceleration,
        trendStrength: d.trend_strength_zscore
      })),
      reversals: reversals.map(r => ({
        ts: r.minute_ts,
        direction: r.reversal_direction,
        pcrValue: r.pcr_value,
        velocity: r.pcr_velocity,
        time: formatTimestamp(r.minute_ts)
      })),
      latest: latest ? {
        pcrValue: latest.pcr_value,
        velocity: latest.pcr_velocity,
        acceleration: latest.pcr_acceleration,
        trendStrength: latest.trend_strength_zscore,
        isReversal: latest.is_reversal === 1,
        reversalDirection: latest.reversal_direction,
        time: formatTimestamp(latest.minute_ts)
      } : null,
      updatedAt: latest ? formatTimestamp(latest.minute_ts) : null
    });
  });

  // Momentum Velocity
  router.get("/v1/p0/momentum-velocity", (req, res) => {
    const summary = getSummary();
    const underlying = String(req.query.underlying || summary?.underlying || "");
    const expiry = String(req.query.expiry || summary?.expiry || "");
    const atmStrike = Number(req.query.atmStrike || summary?.atm_strike || 0);

    const data = db.prepare(`
      SELECT * FROM momentum_velocity
      WHERE underlying=? AND expiry=? AND strike=?
      ORDER BY minute_ts DESC
      LIMIT 2
    `).all(underlying, expiry, atmStrike);

    res.json({
      momentum: data.map(d => ({
        ts: d.minute_ts,
        strike: d.strike,
        side: d.side,
        premium: d.premium,
        velocity: d.velocity_60s,
        acceleration: d.acceleration,
        spreadStable: d.spread_stable === 1,
        notInDecayTrap: d.not_in_decay_trap === 1,
        entryAllowed: d.entry_allowed === 1,
        time: formatTimestamp(d.minute_ts)
      })),
      updatedAt: data.length > 0 ? formatTimestamp(data[0].minute_ts) : null
    });
  });

  // Gamma Regime
  router.get("/v1/p0/gamma-regime", (req, res) => {
    const summary = getSummary();
    const underlying = String(req.query.underlying || summary?.underlying || "");
    const expiry = String(req.query.expiry || summary?.expiry || "");

    const data = db.prepare(`
      SELECT * FROM gamma_regime
      WHERE underlying=? AND expiry=?
      ORDER BY minute_ts DESC
      LIMIT 1
    `).get(underlying, expiry);

    if (!data) {
      return res.json({ regime: null, metrics: null, updatedAt: null });
    }

    res.json({
      regime: data.regime,
      metrics: {
        gexConcentration: data.gex_concentration,
        spotToFlipDistance: data.spot_to_flip_distance,
        realizedMoveExpansion: data.realized_move_expansion,
        isChop: data.is_chop === 1,
        isExpand: data.is_expand === 1
      },
      updatedAt: formatTimestamp(data.minute_ts)
    });
  });

  // Premium Decay Alert
  router.get("/v1/p0/premium-decay", (req, res) => {
    const summary = getSummary();
    const underlying = String(req.query.underlying || summary?.underlying || "");
    const expiry = String(req.query.expiry || summary?.expiry || "");
    const atmStrike = Number(req.query.atmStrike || summary?.atm_strike || 0);

    const data = db.prepare(`
      SELECT * FROM premium_decay
      WHERE underlying=? AND expiry=? AND strike=?
        AND is_decay_trap = 1
      ORDER BY minute_ts DESC
      LIMIT 5
    `).all(underlying, expiry, atmStrike);

    res.json({
      decayAlerts: data.map(d => ({
        ts: d.minute_ts,
        strike: d.strike,
        side: d.side,
        spotMove: d.spot_move,
        premiumMove: d.premium_move,
        decayCause: d.decay_cause,
        thetaImpact: d.theta_impact,
        ivCrushPct: d.iv_crush_pct,
        spreadExpansionPct: d.spread_expansion_pct,
        exitRecommended: d.exit_recommended === 1,
        time: formatTimestamp(d.minute_ts)
      })),
      updatedAt: data.length > 0 ? formatTimestamp(data[0].minute_ts) : null
    });
  });

  // Execution Gates
  router.get("/v1/p0/execution-gates", (req, res) => {
    const summary = getSummary();
    const underlying = String(req.query.underlying || summary?.underlying || "");
    const expiry = String(req.query.expiry || summary?.expiry || "");

    const data = db.prepare(`
      SELECT * FROM execution_gates
      WHERE underlying=? AND expiry=?
      ORDER BY minute_ts DESC, strike, side
      LIMIT 100
    `).all(underlying, expiry);

    if (!data.length) {
      return res.json({ gates: [], validContracts: [], invalidContracts: [], updatedAt: null });
    }

    const latest = data[0].minute_ts;
    const latestData = data.filter(d => d.minute_ts === latest);

    res.json({
      gates: latestData.map(d => ({
        strike: d.strike,
        side: d.side,
        spreadCheck: d.spread_check === 1,
        volumeCheck: d.volume_check === 1,
        ltpStaleCheck: d.ltp_stale_check === 1,
        regimeCheck: d.regime_check === 1,
        decayCheck: d.decay_check === 1,
        overallValid: d.overall_valid === 1,
        reason: d.reason
      })),
      validContracts: latestData.filter(d => d.overall_valid === 1),
      invalidContracts: latestData.filter(d => d.overall_valid === 0),
      updatedAt: formatTimestamp(latest)
    });
  });
}
