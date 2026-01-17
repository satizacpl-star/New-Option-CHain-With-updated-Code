/**
 * Implied Volatility Solver
 * Robust solver using Brent method with bracketing for guaranteed convergence
 * Handles prices outside theoretical bounds gracefully
 */

const pricing = require('./pricing');

// ============================================================================
// Constants
// ============================================================================

const IV_SOLVER_CONFIG = {
  MIN_VOL: 0.001,      // 0.1% minimum volatility
  MAX_VOL: 5.0,        // 500% maximum volatility (bracket)
  TOL_ABSOLUTE: 1e-8,  // Absolute tolerance on price
  TOL_RELATIVE: 1e-6,  // Relative tolerance on vol
  MAX_ITERATIONS: 100,
  INITIAL_GUESS: 0.25, // 25% default IV
  VEGA_THRESHOLD: 1e-10 // Minimum vega for Newton step
};

// ============================================================================
// Arbitrage Bounds Checker
// ============================================================================

export function computePriceBounds(S, K, r, q, T, optionType) {
  const exp_qT = Math.exp(-q * T);
  const exp_rT = Math.exp(-r * T);

  if (optionType.toLowerCase() === 'call') {
    const intrinsic = Math.max(S - K, 0);
    return { min: intrinsic, max: S * exp_qT, intrinsic, type: 'call' };
  } else {
    const intrinsic = Math.max(K - S, 0);
    return { min: intrinsic, max: K * exp_rT, intrinsic, type: 'put' };
  }
}

export function validateMarketPrice(marketPrice, S, K, r, q, T, optionType, tolerance = 1e-10) {
  const bounds = computePriceBounds(S, K, r, q, T, optionType);
  const violations = [];
  if (marketPrice < bounds.min - tolerance) violations.push(`Price ${marketPrice} < intrinsic ${bounds.min}`);
  if (marketPrice > bounds.max + tolerance) violations.push(`Price ${marketPrice} > upper bound ${bounds.max}`);
  
  return { valid: violations.length === 0, violations, bounds };
}

// ============================================================================
// Internal Solvers
// ============================================================================

function computePrice(sigma, S, K, r, q, T, optionType) {
  const result = pricing.blackScholesPrice(S, K, r, q, sigma, T, optionType);
  return result.valid ? result.price : NaN;
}

function objectiveFunction(sigma, S, K, r, q, T, marketPrice, optionType) {
  return computePrice(sigma, S, K, r, q, T, optionType) - marketPrice;
}

function vega(sigma, S, K, r, q, T) {
  return pricing.computeVega(S, K, r, q, sigma, T, false);
}

export function findBracket(S, K, r, q, T, marketPrice, optionType) {
  let minVol = IV_SOLVER_CONFIG.MIN_VOL;
  let maxVol = IV_SOLVER_CONFIG.MAX_VOL;

  let f_min = objectiveFunction(minVol, S, K, r, q, T, marketPrice, optionType);
  let f_max = objectiveFunction(maxVol, S, K, r, q, T, marketPrice, optionType);

  if (f_min * f_max < 0) return { bracketed: true, minVol, maxVol, f_min, f_max, iterations: 0 };

  let iterations = 0;
  while (iterations < 20) {
    if (Math.abs(f_min) < Math.abs(f_max)) {
      minVol = Math.max(IV_SOLVER_CONFIG.MIN_VOL, minVol * 0.5);
      f_min = objectiveFunction(minVol, S, K, r, q, T, marketPrice, optionType);
    } else {
      maxVol = Math.min(IV_SOLVER_CONFIG.MAX_VOL, maxVol * 2);
      f_max = objectiveFunction(maxVol, S, K, r, q, T, marketPrice, optionType);
    }
    if (f_min * f_max < 0) return { bracketed: true, minVol, maxVol, f_min, f_max, iterations };
    iterations++;
  }
  return { bracketed: false, minVol, maxVol, f_min, f_max, iterations, error: 'Could not find bracket' };
}

export function brentMethod(S, K, r, q, T, marketPrice, optionType) {
  const bracket = findBracket(S, K, r, q, T, marketPrice, optionType);
  if (!bracket.bracketed) return { converged: false, sigma: NaN, error: bracket.error, iterations: bracket.iterations };

  let a = bracket.minVol, b = bracket.maxVol;
  let fa = bracket.f_min, fb = bracket.f_max;

  if (Math.abs(fa) < Math.abs(fb)) { [a, b] = [b, a]; [fa, fb] = [fb, fa]; }

  let c = a, fc = fa, mflag = true, s, fs, iterations = 0;

  while (iterations < IV_SOLVER_CONFIG.MAX_ITERATIONS) {
    if (fa !== fc && fb !== fc) {
      s = a * fb * fc / ((fa - fb) * (fa - fc)) + b * fa * fc / ((fb - fa) * (fb - fc)) + c * fa * fb / ((fc - fa) * (fc - fb));
    } else {
      s = b - fb * (b - a) / (fb - fa);
    }

    const midpoint = (3 * a + b) / 4;
    if ((s < midpoint && s > b) || (s > midpoint && s < b) || (mflag && Math.abs(s - b) >= Math.abs(b - c) / 2) || (!mflag && Math.abs(s - b) >= Math.abs(c - 0) / 2)) {
      s = (a + b) / 2; mflag = true;
    } else {
      mflag = false;
    }

    fs = objectiveFunction(s, S, K, r, q, T, marketPrice, optionType);
    if (Math.abs(fs) < IV_SOLVER_CONFIG.TOL_ABSOLUTE) return { converged: true, sigma: s, price: computePrice(s, S, K, r, q, T, optionType), error: Math.abs(fs), iterations, method: 'Brent' };

    if (fa * fs < 0) { b = s; fb = fs; } else { a = s; fa = fs; }
    if (Math.abs(fa) < Math.abs(fb)) { [a, b] = [b, a]; [fa, fb] = [fb, fa]; }
    c = a; fc = fa;

    if (Math.abs(b - a) / Math.max(Math.abs(a), Math.abs(b)) < IV_SOLVER_CONFIG.TOL_RELATIVE) {
      return { converged: true, sigma: b, price: computePrice(b, S, K, r, q, T, optionType), error: Math.abs(fb), iterations, method: 'Brent (rel tol)' };
    }
    iterations++;
  }
  return { converged: false, sigma: b, price: computePrice(b, S, K, r, q, T, optionType), error: Math.abs(fb), iterations, method: 'Brent', warning: 'Max iterations reached' };
}

export function newtonMethod(S, K, r, q, T, marketPrice, optionType, initialGuess = null) {
  let sigma = initialGuess || IV_SOLVER_CONFIG.INITIAL_GUESS;
  let iterations = 0;

  while (iterations < IV_SOLVER_CONFIG.MAX_ITERATIONS) {
    const f = objectiveFunction(sigma, S, K, r, q, T, marketPrice, optionType);
    const v = vega(sigma, S, K, r, q, T);

    if (Math.abs(v) < IV_SOLVER_CONFIG.VEGA_THRESHOLD) return { converged: false, sigma: NaN, error: 'Vega too small', iterations, method: 'Newton' };

    const sigma_new = sigma - f / v;
    if (sigma_new < IV_SOLVER_CONFIG.MIN_VOL || sigma_new > IV_SOLVER_CONFIG.MAX_VOL) return { converged: false, sigma: NaN, error: 'Newton step out of bounds', iterations, method: 'Newton' };

    if (Math.abs(f) < IV_SOLVER_CONFIG.TOL_ABSOLUTE) return { converged: true, sigma: sigma_new, price: computePrice(sigma_new, S, K, r, q, T, optionType), error: Math.abs(f), iterations, method: 'Newton' };
    
    sigma = sigma_new;
    iterations++;
  }
  return { converged: false, sigma, error: Math.abs(objectiveFunction(sigma, S, K, r, q, T, marketPrice, optionType)), iterations, method: 'Newton', warning: 'Max iterations' };
}

export function solveIV(marketPrice, S, K, r, q, T, optionType) {
  if (!Number.isFinite(marketPrice) || marketPrice < 0) return { valid: false, sigma: NaN, error: `Invalid market price: ${marketPrice}` };
  
  const priceValidation = validateMarketPrice(marketPrice, S, K, r, q, T, optionType);
  if (!priceValidation.valid) return { valid: false, sigma: NaN, error: `Price violates arbitrage bounds`, bounds: priceValidation.bounds };

  const result = brentMethod(S, K, r, q, T, marketPrice, optionType);
  if (!result.converged) return { valid: false, sigma: NaN, error: result.error, iterations: result.iterations, method: 'Brent' };

  return { valid: true, sigma: result.sigma, price: result.price, error: result.error, iterations: result.iterations, method: result.method, roundTripError: Math.abs(result.price - marketPrice) };
}

export function solveIVBatch(marketPrices, S, K, r, q, T, optionType) {
  return marketPrices.map(price => solveIV(price, S, K, r, q, T, optionType));
}

// ============================================================================
// Exports
// ============================================================================

module.exports = {
  solveIV,
  solveIVBatch,
  computePriceBounds,
  validateMarketPrice,
  brentMethod,
  newtonMethod,
  findBracket,
  IV_SOLVER_CONFIG
};
