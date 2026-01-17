/**
 * Black-Scholes Option Pricing Engine
 * Implements robust, numerically stable pricing with comprehensive validation
 * and Greek calculations per feedback specifications.
 * * Note: Uses European option pricing model (Black-Scholes-Merton).
 * American options with early exercise are not supported by this engine.
 */

// ============================================================================
// Robust CDF and PDF Implementation (internal approximation)
// ============================================================================

/**
 * Compute cumulative normal distribution (N(x))
 * Uses mature library implementation with guards against extremes
 */
export function normalCDF(x) {
  // Saturate extremes to avoid numeric overflow/underflow
  if (x > 10) return 1.0;    // P(X <= 10σ) ≈ 1
  if (x < -10) return 0.0;   // P(X <= -10σ) ≈ 0

  const cdf = 0.5 * (1 + erf(x / Math.sqrt(2)));
  if (cdf <= 0) return 0;
  if (cdf >= 1) return 1;
  return cdf;
}

/**
 * Compute probability density (N'(x)) = standard normal PDF
 */
export function normalPDF(x) {
  // Guard against extreme exponents
  const exponent = -0.5 * x * x;
  if (exponent < -700) return 0;  // Prevent underflow
  if (exponent > 0) return Number.MAX_VALUE; // Prevent overflow
  
  return Math.exp(exponent) / Math.sqrt(2 * Math.PI);
}

/**
 * Error function (erf) approximation
 * Used as fallback for CDF computation
 * Approximation from Abramowitz & Stegun (7.1.26)
 */
export function erf(x) {
  const a1 = 0.254829592;
  const a2 = -0.284496736;
  const a3 = 1.421413741;
  const a4 = -1.453152027;
  const a5 = 1.061405429;
  const p = 0.3275911;

  const sign = x >= 0 ? 1 : -1;
  const absX = Math.abs(x);

  const t = 1.0 / (1.0 + p * absX);
  const y = 1.0 - ((((a5 * t + a4) * t + a3) * t + a2) * t + a1) * t * Math.exp(-absX * absX);

  return sign * y;
}

// ============================================================================
// Input Validation & Sanitization (PRE-CONDITIONS)
// ============================================================================

/**
 * Validate option pricing inputs
 * Returns {valid: bool, error: string, sanitized: object}
 */
export function validatePricingInputs(S, K, r, q, sigma, T, optionType) {
  const errors = [];
  const sanitized = { S, K, r, q, sigma, T, optionType };

  if (!Number.isFinite(K) || K <= 0) errors.push(`Invalid strike K=${K}: must be finite and positive`);
  if (!Number.isFinite(S) || S <= 0) errors.push(`Invalid spot S=${S}: must be finite and positive`);
  if (!Number.isFinite(sigma) || sigma < 0) errors.push(`Invalid volatility sigma=${sigma}: must be finite and non-negative`);
  
  if (sigma === 0) {
    // console.warn('[Pricing] Zero volatility: using intrinsic value');
  }

  if (!Number.isFinite(T)) errors.push(`Invalid time T=${T}: must be finite`);
  if (T < 0) errors.push(`Invalid time T=${T}: cannot be negative (past expiry)`);
  
  if (!Number.isFinite(r)) errors.push(`Invalid risk-free rate r=${r}: must be finite`);
  if (!Number.isFinite(q)) errors.push(`Invalid dividend yield q=${q}: must be finite`);
  
  if (!['call', 'put'].includes(optionType?.toLowerCase())) {
    errors.push(`Invalid option type: must be 'call' or 'put'`);
  }

  return {
    valid: errors.length === 0,
    errors,
    sanitized
  };
}

// ============================================================================
// Black-Scholes Pricing (European Options)
// ============================================================================

/**
 * Compute d1 and d2 for Black-Scholes
 */
export function computeD1D2(S, K, r, q, sigma, T) {
  const validation = validatePricingInputs(S, K, r, q, sigma, T, 'call');
  if (!validation.valid) {
    return { valid: false, errors: validation.errors, d1: NaN, d2: NaN };
  }

  // Special case: T <= threshold
  const T_THRESHOLD = 1e-6;
  if (T <= T_THRESHOLD) {
    return {
      valid: true,
      d1: S > K ? Infinity : -Infinity,
      d2: S > K ? Infinity : -Infinity,
      isExpiry: true
    };
  }

  // Special case: sigma -> 0
  const SIGMA_THRESHOLD = 1e-8;
  if (sigma <= SIGMA_THRESHOLD) {
    const intrinsicCall = Math.max(S - K, 0);
    const intrinsicPut = Math.max(K - S, 0);
    return {
      valid: true,
      d1: S > K ? Infinity : -Infinity,
      d2: S > K ? Infinity : -Infinity,
      isZeroVol: true,
      intrinsic: { call: intrinsicCall, put: intrinsicPut }
    };
  }

  try {
    const sqrtT = Math.sqrt(T);
    const logMoneyness = Math.log(S / K);
    const driftTerm = (r - q + 0.5 * sigma * sigma) * T;
    const denominator = sigma * sqrtT;

    const d1 = (logMoneyness + driftTerm) / denominator;
    const d2 = d1 - sigma * sqrtT;

    return {
      valid: true,
      d1,
      d2,
      sqrtT,
      exp_qT: Math.exp(-q * T),
      exp_rT: Math.exp(-r * T),
      logMoneyness,
      driftTerm
    };
  } catch (e) {
    return { valid: false, errors: [`Failed to compute d1/d2: ${e.message}`], d1: NaN, d2: NaN };
  }
}

/**
 * Black-Scholes Call Price
 */
export function blackScholesCall(S, K, r, q, sigma, T) {
  const d = computeD1D2(S, K, r, q, sigma, T);
  if (!d.valid) return { valid: false, errors: d.errors, price: NaN };

  if (d.isExpiry) return { valid: true, price: Math.max(S - K, 0), isExpiry: true };
  if (d.isZeroVol) return { valid: true, price: d.intrinsic.call, isZeroVol: true };

  try {
    const Nd1 = normalCDF(d.d1);
    const Nd2 = normalCDF(d.d2);
    const call = S * d.exp_qT * Nd1 - K * d.exp_rT * Nd2;
    return { valid: true, price: call };
  } catch (e) {
    return { valid: false, errors: [`BS Call computation failed: ${e.message}`], price: NaN };
  }
}

/**
 * Black-Scholes Put Price
 */
export function blackScholesPut(S, K, r, q, sigma, T) {
  const d = computeD1D2(S, K, r, q, sigma, T);
  if (!d.valid) return { valid: false, errors: d.errors, price: NaN };

  if (d.isExpiry) return { valid: true, price: Math.max(K - S, 0), isExpiry: true };
  if (d.isZeroVol) return { valid: true, price: d.intrinsic.put, isZeroVol: true };

  try {
    const N_d1 = normalCDF(-d.d1);
    const N_d2 = normalCDF(-d.d2);
    const put = K * d.exp_rT * N_d2 - S * d.exp_qT * N_d1;
    return { valid: true, price: put };
  } catch (e) {
    return { valid: false, errors: [`BS Put computation failed: ${e.message}`], price: NaN };
  }
}

/**
 * Unified pricing function
 */
export function blackScholesPrice(S, K, r, q, sigma, T, optionType) {
  const type = optionType.toLowerCase();
  if (type === 'call') return blackScholesCall(S, K, r, q, sigma, T);
  if (type === 'put') return blackScholesPut(S, K, r, q, sigma, T);
  return { valid: false, errors: ['Invalid option type'], price: NaN };
}

// ============================================================================
// Greeks Computation (Analytical Formulas)
// ============================================================================

export function computeDelta(S, K, r, q, sigma, T, optionType) {
  const d = computeD1D2(S, K, r, q, sigma, T);
  if (!d.valid || d.isExpiry || d.isZeroVol) {
    if (optionType.toLowerCase() === 'call') return S >= K ? 1.0 : 0.0;
    else return S <= K ? -1.0 : 0.0;
  }
  return optionType.toLowerCase() === 'call' ? d.exp_qT * normalCDF(d.d1) : -d.exp_qT * normalCDF(-d.d1);
}

export function computeGamma(S, K, r, q, sigma, T) {
  const d = computeD1D2(S, K, r, q, sigma, T);
  if (!d.valid) return NaN;
  if (d.isExpiry || d.isZeroVol) return 0;
  const denominator = S * sigma * d.sqrtT;
  return denominator === 0 ? 0 : (d.exp_qT * normalPDF(d.d1)) / denominator;
}

export function computeVega(S, K, r, q, sigma, T, perPoint = false) {
  const d = computeD1D2(S, K, r, q, sigma, T);
  if (!d.valid) return NaN;
  if (d.isExpiry || d.isZeroVol) return 0;
  let vega = S * d.exp_qT * normalPDF(d.d1) * d.sqrtT;
  if (perPoint) vega /= 100;
  return vega;
}

export function computeTheta(S, K, r, q, sigma, T, optionType, perDay = true) {
  const d = computeD1D2(S, K, r, q, sigma, T);
  if (!d.valid) return NaN;
  if (d.isExpiry) return 0;

  const Npd1 = normalPDF(d.d1);
  const Nd1 = normalCDF(d.d1);
  const Nd2 = normalCDF(d.d2);
  let theta;

  if (optionType.toLowerCase() === 'call') {
    theta = -(S * sigma * d.exp_qT * Npd1) / (2 * d.sqrtT) - r * K * d.exp_rT * Nd2 + q * S * d.exp_qT * Nd1;
  } else {
    const N_d1 = normalCDF(-d.d1);
    const N_d2 = normalCDF(-d.d2);
    theta = -(S * sigma * d.exp_qT * Npd1) / (2 * d.sqrtT) + r * K * d.exp_rT * N_d2 - q * S * d.exp_qT * N_d1;
  }
  return perDay ? theta / 365 : theta;
}

export function computeRho(S, K, r, q, sigma, T, optionType) {
  const d = computeD1D2(S, K, r, q, sigma, T);
  if (!d.valid) return NaN;
  if (d.isExpiry) return 0;
  
  if (optionType.toLowerCase() === 'call') return K * T * d.exp_rT * normalCDF(d.d2);
  else return -K * T * d.exp_rT * normalCDF(-d.d2);
}

export function computeAllGreeks(S, K, r, q, sigma, T, optionType) {
  return {
    delta: computeDelta(S, K, r, q, sigma, T, optionType),
    gamma: computeGamma(S, K, r, q, sigma, T),
    vega: computeVega(S, K, r, q, sigma, T),
    theta: computeTheta(S, K, r, q, sigma, T, optionType, true),
    rho: computeRho(S, K, r, q, sigma, T, optionType),
    timestamp: new Date().toISOString()
  };
}

export function checkPutCallParity(callPrice, putPrice, S, K, r, q, T, tolerance = 1e-6) {
  const theoretical = S * Math.exp(-q * T) - K * Math.exp(-r * T);
  const observed = callPrice - putPrice;
  const difference = Math.abs(observed - theoretical);
  return { observed, theoretical, difference, violated: difference > tolerance, tolerance };
}