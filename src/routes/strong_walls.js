/**
 * Strong Walls Route for Express
 * 
 * Computes strong wall identification based on OI concentration and engine state.
 * Now queries wall_state_min table instead of recalculating on every request.
 * 
 * Endpoint: GET /api/v1/latest/strong-walls
 */

import { readLatestCache, readLastGoodSnapshot } from "../core/snapshot.js";

/**
 * Add Strong Walls routes to Express router
 */
export function addStrongWallRoutes(router, db) {
  // Main endpoint: Strong Walls analysis
 r.get("/v1/latest/strong-walls", (req, res) => {
  try {
    const cached = readLastGoodSnapshot(db);
    const { underlying, expiry, minute_ts } = resolveContext(req);
    
    if (!expiry || !underlying || !minute_ts) {
      return res.json({
        walls: [],
        metrics: {},
        wall_history: [],
        spot: 0,
        expiry: "",
        error: "No data available"
      });
    }

    // Get strong walls from wall_state_min table
    const walls = db.prepare(
      `SELECT strike, side, score_ema as score, oi, volume,
              ABS(strike - (SELECT spot FROM minute_meta WHERE minute_ts=? AND underlying=? AND expiry=? LIMIT 1)) as distance_from_spot
       FROM wall_state_min
       WHERE underlying=? AND expiry=? AND minute_ts=?
       ORDER BY score_ema DESC
       LIMIT 50`
    ).all(minute_ts, underlying, expiry, underlying, expiry, minute_ts);

    // Get spot price
    const meta = db.prepare(
      "SELECT spot, atm_strike FROM minute_meta WHERE minute_ts=? AND underlying=? AND expiry=?"
    ).get(minute_ts, underlying, expiry);
    
    const spot = meta?.spot || 0;

    // Calculate metrics
    const callWalls = walls.filter(w => w.side === 'CE');
    const putWalls = walls.filter(w => w.side === 'PE');
    
    const strongest = walls.length > 0 ? walls[0] : null;

    const metrics = {
      strongest_strike: strongest?.strike || 0,
      strongest_score: strongest?.score || 0,
      strongest_side: strongest?.side || 'UNKNOWN',
      call_wall_count: callWalls.length,
      put_wall_count: putWalls.length,
      avg_strength: walls.length > 0 ? walls.reduce((sum, w) => sum + w.score, 0) / walls.length : 0,
      max_strength: strongest?.score || 0
    };

    // Get historical wall data (last 30 minutes)
    const wall_history = db.prepare(
      `SELECT minute_ts as timestamp, MAX(score_ema) as max_score
       FROM wall_state_min
       WHERE underlying=? AND expiry=? AND minute_ts >= ?
       GROUP BY minute_ts
       ORDER BY minute_ts ASC`
    ).all(underlying, expiry, minute_ts - 30 * 60000);

    // Format walls with additional data
    const formattedWalls = walls.map(w => ({
      strike: w.strike,
      side: w.side,
      score: w.score,
      oi: w.oi,
      volume: w.volume,
      distance_from_spot: w.distance_from_spot,
      is_call_dominant: w.side === 'CE',
      status: w.score > 75 ? 'STRONG' : w.score > 50 ? 'BATTLEGROUND' : 'WEAKENING',
      conviction: w.score,
      stability_score: w.score, // Placeholder - you can enhance this
      timestamp: new Date(minute_ts).toISOString()
    }));

    return res.json({
      walls: formattedWalls,
      metrics,
      wall_history,
      spot,
      atm: meta?.atm_strike || 0,
      expiry,
      timestamp: new Date().toISOString(),
      data_count: formattedWalls.length
    });

  } catch (error) {
    console.error('[Strong Walls] Error:', error);
    return res.json({
      walls: [],
      metrics: {},
      wall_history: [],
      spot: 0,
      expiry: "",
      error: error.message
    });
  }
});

  // Breakout risk endpoint (updated to use wall_state_min)
  router.get("/v1/strong-walls/breakout-risk", (req, res) => {
    try {
      const proximity = parseInt(req.query.proximity) || 150;
      
      // Get latest snapshot for metadata
      const optionRow = readLatestCache(db, "option_chain");
      const cached = readLastGoodSnapshot(db);
      
      const spot = optionRow?.value?.spot || cached?.snapshot?.optionChain?.meta?.spot || 0;
      const expiry = optionRow?.value?.expiry || "current";
      const underlying = optionRow?.value?.underlying || "NIFTY";

      // Get latest minute
      const latestMinute = db.prepare(
        `SELECT DISTINCT minute_ts FROM wall_state_min 
         WHERE underlying = ? AND expiry = ? 
         ORDER BY minute_ts DESC LIMIT 1`
      ).get(underlying, expiry);

      if (!latestMinute) {
        return res.json({
          breakout_walls: [],
          spot,
          proximity_threshold: proximity,
          critical_count: 0,
          error: "No wall data available"
        });
      }

      // Fetch walls within proximity
      const wallStmt = db.prepare(`
        SELECT 
          strike, side, score_ema, unwind_pct_5m, v2o_adj, class, oi_ema
        FROM wall_state_min
        WHERE minute_ts = ? AND underlying = ? AND expiry = ?
        ORDER BY score_ema DESC
      `);
      const walls_raw = wallStmt.all(latestMinute.minute_ts, underlying, expiry);

      if (!walls_raw || walls_raw.length === 0) {
        return res.json({
          breakout_walls: [],
          spot,
          proximity_threshold: proximity,
          critical_count: 0
        });
      }

      // Group by strike and filter by proximity
      const strikeMap = new Map();
      for (const wall of walls_raw) {
        const strike = Number(wall.strike);
        const distance = Math.abs(strike - spot);
        
        if (distance >= proximity) continue;
        
        if (!strikeMap.has(strike)) {
          strikeMap.set(strike, {
            strike,
            call_score: 0,
            put_score: 0,
            call_unwind: 0,
            put_unwind: 0,
            call_v2o: 0,
            put_v2o: 0,
            call_class: "WEAKENING",
            put_class: "WEAKENING"
          });
        }

        const data = strikeMap.get(strike);
        if (wall.side === "CE") {
          data.call_score = Number(wall.score_ema) || 0;
          data.call_unwind = Number(wall.unwind_pct_5m) || 0;
          data.call_v2o = Number(wall.v2o_adj) || 0;
          data.call_class = wall.class || "WEAKENING";
        } else if (wall.side === "PE") {
          data.put_score = Number(wall.score_ema) || 0;
          data.put_unwind = Number(wall.unwind_pct_5m) || 0;
          data.put_v2o = Number(wall.v2o_adj) || 0;
          data.put_class = wall.class || "WEAKENING";
        }
      }

      // Calculate breakout risk
      const nearby = [];
      strikeMap.forEach((data) => {
        const distance = Math.abs(data.strike - spot);
        const dominantScore = Math.max(data.call_score, data.put_score);
        const dominantUnwind = Math.max(data.call_unwind, data.put_unwind);
        
        // Risk factors: unwind + proximity + v2o churn
        const unwindRisk = dominantUnwind * 100; // 0-100 based on % unwound
        const proximityFactor = (proximity - distance) / proximity; // 0-1, closer = higher
        const churnRisk = (Math.max(data.call_v2o, data.put_v2o) > 0.5 ? 20 : 0);
        
        const breakout_risk = Math.min(100, unwindRisk * 0.5 + proximityFactor * 30 + churnRisk);

        nearby.push({
          strike: data.strike,
          distance: Math.round(distance * 100) / 100,
          call_score: Math.round(data.call_score * 100) / 100,
          put_score: Math.round(data.put_score * 100) / 100,
          call_unwind: Math.round(data.call_unwind * 10000) / 100,
          put_unwind: Math.round(data.put_unwind * 10000) / 100,
          call_class: data.call_class,
          put_class: data.put_class,
          breakout_risk: Math.round(breakout_risk * 100) / 100
        });
      });

      nearby.sort((a, b) => a.distance - b.distance);
      const critical_count = nearby.filter(w => w.breakout_risk > 70).length;

      res.json({
        breakout_walls: nearby,
        spot,
        proximity_threshold: proximity,
        critical_count,
        data_source: "wall_state_min (engine output)",
        timestamp: new Date().toISOString()
      });

    } catch (error) {
      console.error("[Strong Walls Breakout] Error:", error);
      res.status(500).json({ error: error.message });
    }
  });
}
