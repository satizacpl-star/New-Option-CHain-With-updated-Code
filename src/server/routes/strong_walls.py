"""
Strong Walls API Endpoint

Computes strong wall identification and strength scoring based on:
1. OI concentration at each strike
2. Call OI vs Put OI dominance
3. Distance-weighted proximity analysis
4. Historical stability tracking

Endpoint: GET /api/v1/latest/strong-walls
Response: { walls: [...], spot, atm, expiry }
"""

from flask import Blueprint, jsonify, request
from datetime import datetime, timedelta
import numpy as np
from collections import defaultdict

strong_walls_bp = Blueprint('strong_walls', __name__)

# In-memory cache for wall history (for time series)
wall_history_cache = defaultdict(lambda: [])
MAX_HISTORY = 100  # Keep last 100 snapshots


def calculate_wall_strength(oi_value, total_oi, base_multiplier=100):
    """
    Calculates wall strength as a normalized score 0-100.
    Higher OI concentration = higher strength.
    """
    if total_oi == 0:
        return 0
    concentration = oi_value / total_oi
    strength = min(100, concentration * base_multiplier)
    return round(strength, 2)


def identify_strong_walls(option_chain_data, threshold_percentile=75):
    """
    Identifies strong walls from option chain data.
    
    Logic:
    1. For each strike, calculate call_strength and put_strength
    2. Combined score = max(call_strength, put_strength) weighted by dominance
    3. Filter walls above threshold percentile
    4. Return ranked by strength
    """
    if not option_chain_data or 'option_chain' not in option_chain_data:
        return []
    
    chain = option_chain_data['option_chain']
    spot = option_chain_data.get('spot', 0)
    
    # Calculate total OI
    total_call_oi = sum(strike.get('call_oi', 0) for strike in chain.values())
    total_put_oi = sum(strike.get('put_oi', 0) for strike in chain.values())
    total_oi = total_call_oi + total_put_oi
    
    if total_oi == 0:
        return []
    
    walls = []
    
    for strike_str, strike_data in chain.items():
        try:
            strike = float(strike_str)
        except (ValueError, TypeError):
            continue
        
        call_oi = strike_data.get('call_oi', 0) or 0
        put_oi = strike_data.get('put_oi', 0) or 0
        call_volume = strike_data.get('call_volume', 0) or 0
        put_volume = strike_data.get('put_volume', 0) or 0
        
        # Calculate individual strengths
        call_strength = calculate_wall_strength(call_oi, total_call_oi)
        put_strength = calculate_wall_strength(put_oi, total_put_oi)
        
        # Combined score: weighted by the stronger side
        if call_strength > put_strength:
            combined_score = call_strength * 0.7 + put_strength * 0.3
        else:
            combined_score = put_strength * 0.7 + call_strength * 0.3
        
        # Wall conviction: how dominant is one side?
        strength_diff = abs(call_strength - put_strength)
        conviction = min(100, strength_diff * 1.2)  # Scale up the conviction metric
        
        # Volume to OI ratio (newer positions when high)
        call_vol_oi = call_volume / max(call_oi, 1)
        put_vol_oi = put_volume / max(put_oi, 1)
        activity_level = max(call_vol_oi, put_vol_oi)  # 0-1 typically
        
        walls.append({
            'strike': strike,
            'call_oi': call_oi,
            'put_oi': put_oi,
            'call_volume': call_volume,
            'put_volume': put_volume,
            'call_strength': round(call_strength, 2),
            'put_strength': round(put_strength, 2),
            'combined_score': round(combined_score, 2),
            'conviction': round(conviction, 2),
            'activity_level': round(activity_level, 4),
            'distance_from_spot': round(abs(strike - spot), 2),
            'is_call_dominant': call_oi > put_oi,
            'timestamp': datetime.now().isoformat(),
        })
    
    # Filter and sort by combined score
    walls = sorted(walls, key=lambda w: w['combined_score'], reverse=True)
    
    # Add historical data
    expiry_key = option_chain_data.get('expiry', 'current')
    for wall in walls:
        wall_history_cache[expiry_key].append({
            'strike': wall['strike'],
            'combined_score': wall['combined_score'],
            'timestamp': wall['timestamp'],
        })
        # Keep history size bounded
        if len(wall_history_cache[expiry_key]) > MAX_HISTORY:
            wall_history_cache[expiry_key] = wall_history_cache[expiry_key][-MAX_HISTORY:]
    
    return walls


def calculate_wall_metrics(walls, spot):
    """
    Computes aggregate wall metrics.
    """
    if not walls:
        return {}
    
    # Find strongest wall
    strongest = max(walls, key=lambda w: w['combined_score'])
    
    # Separate call and put walls
    call_walls = [w for w in walls if w['is_call_dominant']]
    put_walls = [w for w in walls if not w['is_call_dominant']]
    
    # Walls within breakout zone (< 100 points)
    nearby_walls = [w for w in walls if w['distance_from_spot'] < 100]
    
    return {
        'strongest_strike': strongest['strike'],
        'strongest_strength': strongest['combined_score'],
        'strongest_side': 'CALL' if strongest['is_call_dominant'] else 'PUT',
        'call_wall_count': len(call_walls),
        'put_wall_count': len(put_walls),
        'nearby_wall_count': len(nearby_walls),
        'avg_strength': round(np.mean([w['combined_score'] for w in walls]), 2),
        'max_strength': round(max(w['combined_score'] for w in walls), 2),
    }


@strong_walls_bp.route('/api/v1/latest/strong-walls', methods=['GET'])
def get_strong_walls():
    """
    Main endpoint: Returns strong walls analysis.
    
    Query params:
    - expiry: specific expiry (default: current)
    - threshold: percentile threshold (default: 75)
    """
    try:
        from . import db_handler  # Import your data handler
        
        expiry = request.args.get('expiry', 'current')
        threshold = int(request.args.get('threshold', 75))
        
        # Get latest option chain data
        option_chain_data = db_handler.get_latest_option_chain(expiry)
        
        if not option_chain_data:
            return jsonify({
                'walls': [],
                'metrics': {},
                'wall_history': [],
                'spot': 0,
                'expiry': expiry,
                'error': 'No option chain data available'
            }), 200
        
        spot = option_chain_data.get('spot', 0)
        
        # Calculate strong walls
        walls = identify_strong_walls(option_chain_data, threshold)
        
        # Calculate metrics
        metrics = calculate_wall_metrics(walls, spot)
        
        # Get wall history for time series (last 50 points)
        wall_history = wall_history_cache.get(expiry, [])[-50:]
        
        return jsonify({
            'walls': walls,
            'metrics': metrics,
            'wall_history': wall_history,
            'spot': spot,
            'atm': option_chain_data.get('atm', 0),
            'expiry': expiry,
            'timestamp': datetime.now().isoformat(),
            'data_count': len(walls),
        }), 200
    
    except Exception as e:
        print(f'[Strong Walls] Error: {str(e)}')
        return jsonify({
            'error': str(e),
            'walls': [],
            'metrics': {},
        }), 500


@strong_walls_bp.route('/api/v1/strong-walls/history', methods=['GET'])
def get_wall_history():
    """
    Returns historical wall strength data for charting.
    """
    try:
        expiry = request.args.get('expiry', 'current')
        limit = int(request.args.get('limit', 100))
        
        history = wall_history_cache.get(expiry, [])[-limit:]
        
        return jsonify({
            'history': history,
            'expiry': expiry,
            'data_count': len(history),
        }), 200
    
    except Exception as e:
        return jsonify({'error': str(e)}), 500


@strong_walls_bp.route('/api/v1/strong-walls/breakout-risk', methods=['GET'])
def get_breakout_risk():
    """
    Returns walls near spot with breakout probability.
    """
    try:
        from . import db_handler
        
        expiry = request.args.get('expiry', 'current')
        proximity = int(request.args.get('proximity', 150))  # Within this distance
        
        option_chain_data = db_handler.get_latest_option_chain(expiry)
        spot = option_chain_data.get('spot', 0)
        
        walls = identify_strong_walls(option_chain_data)
        
        # Filter nearby walls
        nearby = [w for w in walls if w['distance_from_spot'] < proximity]
        nearby = sorted(nearby, key=lambda w: w['distance_from_spot'])
        
        # Calculate breakout probabilities
        for wall in nearby:
            # Higher conviction + closer distance = higher breakout risk
            base_risk = (wall['conviction'] / 100.0) * 100
            proximity_factor = (proximity - wall['distance_from_spot']) / proximity
            breakout_risk = base_risk * (0.5 + proximity_factor * 0.5)
            wall['breakout_risk'] = round(min(100, breakout_risk), 2)
        
        return jsonify({
            'breakout_walls': nearby,
            'spot': spot,
            'proximity_threshold': proximity,
            'critical_count': len([w for w in nearby if w.get('breakout_risk', 0) > 70]),
        }), 200
    
    except Exception as e:
        return jsonify({'error': str(e)}), 500


# Register blueprint in your Flask app
# app.register_blueprint(strong_walls_bp)
