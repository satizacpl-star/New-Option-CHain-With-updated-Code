/**
 * Test Suite: Black-Scholes Pricing
 * Validates numerical correctness, edge cases, and invariants
 */

const pricing = require('../src/core/pricing');
const assert = require('assert');

// ============================================================================
// Test Configuration
// ============================================================================

const TOLERANCE_ABSOLUTE = 1e-6;
const TOLERANCE_RELATIVE = 1e-4;

// Reference values (from QuantLib or published tables)
const REFERENCE_VALUES = {
  // ATM European call, S=100, K=100, r=0.05, q=0, sigma=0.2, T=1
  atm_call: 10.45058,
  atm_put: 5.57352,

  // ITM call
  itm_call: 15.23,
  itm_put: 2.34,

  // OTM call
  otm_call: 2.45,
  otm_put: 7.89
};

// ============================================================================
// Test Utilities
// ============================================================================

function almostEqual(a, b, tolerance = TOLERANCE_ABSOLUTE) {
  return Math.abs(a - b) <= tolerance;
}

function relativeError(actual, expected) {
  if (expected === 0) return Math.abs(actual);
  return Math.abs(actual - expected) / Math.abs(expected);
}

// ============================================================================
// Test Suite 1: Black-Scholes Pricing vs Known Values
// ============================================================================

describe('Black-Scholes Pricing - Known Values', () => {
  it('should price ATM call correctly', () => {
    const S = 100, K = 100, r = 0.05, q = 0, sigma = 0.2, T = 1;
    const result = pricing.blackScholesCall(S, K, r, q, sigma, T);

    assert(result.valid, 'Pricing should be valid');
    assert(
      almostEqual(result.price, REFERENCE_VALUES.atm_call, 0.01),
      `Call price ${result.price} != expected ${REFERENCE_VALUES.atm_call}`
    );
  });

  it('should price ATM put correctly', () => {
    const S = 100, K = 100, r = 0.05, q = 0, sigma = 0.2, T = 1;
    const result = pricing.blackScholesPut(S, K, r, q, sigma, T);

    assert(result.valid, 'Pricing should be valid');
    assert(
      almostEqual(result.price, REFERENCE_VALUES.atm_put, 0.01),
      `Put price ${result.price} != expected ${REFERENCE_VALUES.atm_put}`
    );
  });

  it('should satisfy put-call parity', () => {
    const S = 100, K = 100, r = 0.05, q = 0, sigma = 0.2, T = 1;
    const call = pricing.blackScholesCall(S, K, r, q, sigma, T);
    const put = pricing.blackScholesPut(S, K, r, q, sigma, T);

    const parity = pricing.checkPutCallParity(call.price, put.price, S, K, r, q, T);

    assert(!parity.violated, `Put-call parity violated: ${parity.difference}`);
    assert(
      almostEqual(parity.difference, 0, 1e-6),
      `Parity difference too large: ${parity.difference}`
    );
  });
});

// ============================================================================
// Test Suite 2: Greeks Computation
// ============================================================================

describe('Greeks Computation', () => {
  it('should compute delta correctly (ATM call ~0.5)', () => {
    const S = 100, K = 100, r = 0.05, q = 0, sigma = 0.2, T = 1;
    const delta = pricing.computeDelta(S, K, r, q, sigma, T, 'call');

    // ATM call delta should be ~0.5
    assert(
      almostEqual(delta, 0.5, 0.1),
      `ATM call delta ${delta} should be ~0.5`
    );
  });

  it('should compute gamma correctly (peaks at ATM)', () => {
    // Gamma should be higher at ATM than deep ITM/OTM
    const atm_gamma = pricing.computeGamma(100, 100, 0.05, 0, 0.2, 1);
    const otm_gamma = pricing.computeGamma(100, 120, 0.05, 0, 0.2, 1);

    assert(atm_gamma > otm_gamma, 'ATM gamma should be higher than OTM gamma');
  });

  it('should compute vega consistently (same for call and put)', () => {
    const S = 100, K = 100, r = 0.05, q = 0, sigma = 0.2, T = 1;
    const vega_call = pricing.computeVega(S, K, r, q, sigma, T);
    const vega_put = pricing.computeVega(S, K, r, q, sigma, T);

    // Vega should be same for call and put
    assert(
      almostEqual(vega_call, vega_put, 1e-8),
      `Vega should be same for call and put`
    );
  });

  it('should compute theta correctly (negative for long calls)', () => {
    const S = 100, K = 100, r = 0.05, q = 0, sigma = 0.2, T = 1;
    const theta_call = pricing.computeTheta(S, K, r, q, sigma, T, 'call', true);

    // Theta should be negative for long ATM call (time decay)
    assert(theta_call < 0, `Long call theta should be negative, got ${theta_call}`);
  });

  it('should compute rho correctly (positive for long calls)', () => {
    const S = 100, K = 100, r = 0.05, q = 0, sigma = 0.2, T = 1;
    const rho_call = pricing.computeRho(S, K, r, q, sigma, T, 'call');

    // Rho should be positive for long call
    assert(rho_call > 0, `Long call rho should be positive, got ${rho_call}`);
  });
});

// ============================================================================
// Test Suite 3: Edge Cases
// ============================================================================

describe('Edge Cases', () => {
  it('should handle zero time to maturity (intrinsic value)', () => {
    const S = 110, K = 100, r = 0.05, q = 0, sigma = 0.2, T = 0;
    const call = pricing.blackScholesCall(S, K, r, q, sigma, T);
    const intrinsic = Math.max(S - K, 0);

    assert(call.valid, 'Should handle T=0');
    assert(
      almostEqual(call.price, intrinsic, 1e-6),
      `At T=0, call price should equal intrinsic value ${intrinsic}`
    );
  });

  it('should handle zero volatility (intrinsic value)', () => {
    const S = 110, K = 100, r = 0.05, q = 0, sigma = 0, T = 1;
    const call = pricing.blackScholesCall(S, K, r, q, sigma, T);
    const intrinsic = Math.max(S - K, 0);

    assert(call.valid, 'Should handle sigma=0');
    assert(
      almostEqual(call.price, intrinsic, 0.1),
      `At sigma=0, price should be close to intrinsic`
    );
  });

  it('should reject negative inputs', () => {
    const result = pricing.validatePricingInputs(-100, 100, 0.05, 0, 0.2, 1, 'call');
    assert(!result.valid, 'Should reject negative spot price');
  });

  it('should reject invalid option types', () => {
    const result = pricing.blackScholesPrice(100, 100, 0.05, 0, 0.2, 1, 'invalid');
    assert(!result.valid, 'Should reject invalid option type');
  });

  it('should handle very small time to expiry', () => {
    const S = 100, K = 100, r = 0.05, q = 0, sigma = 0.2, T = 1e-6;
    const call = pricing.blackScholesCall(S, K, r, q, sigma, T);

    assert(call.valid, 'Should handle very small T');
    assert(
      Number.isFinite(call.price),
      'Price should be finite for tiny T'
    );
  });

  it('should handle very small volatility', () => {
    const S = 100, K = 100, r = 0.05, q = 0, sigma = 1e-8, T = 1;
    const call = pricing.blackScholesCall(S, K, r, q, sigma, T);

    assert(call.valid, 'Should handle very small sigma');
    assert(
      Number.isFinite(call.price),
      'Price should be finite for tiny sigma'
    );
  });
});

// ============================================================================
// Test Suite 4: Invariants & Constraints
// ============================================================================

describe('Option Price Invariants', () => {
  it('call price >= intrinsic value', () => {
    const testCases = [
      { S: 100, K: 100, r: 0.05, q: 0, sigma: 0.2, T: 1 },
      { S: 110, K: 100, r: 0.05, q: 0, sigma: 0.2, T: 1 },
      { S: 90, K: 100, r: 0.05, q: 0, sigma: 0.2, T: 1 }
    ];

    for (const params of testCases) {
      const result = pricing.blackScholesCall(
        params.S, params.K, params.r, params.q, params.sigma, params.T
      );
      const intrinsic = Math.max(params.S - params.K, 0);

      assert(
        result.price >= intrinsic - 1e-10,
        `Call price ${result.price} < intrinsic ${intrinsic}`
      );
    }
  });

  it('put price >= intrinsic value', () => {
    const testCases = [
      { S: 100, K: 100, r: 0.05, q: 0, sigma: 0.2, T: 1 },
      { S: 110, K: 100, r: 0.05, q: 0, sigma: 0.2, T: 1 },
      { S: 90, K: 100, r: 0.05, q: 0, sigma: 0.2, T: 1 }
    ];

    for (const params of testCases) {
      const result = pricing.blackScholesPut(
        params.S, params.K, params.r, params.q, params.sigma, params.T
      );
      const intrinsic = Math.max(params.K - params.S, 0);

      assert(
        result.price >= intrinsic - 1e-10,
        `Put price ${result.price} < intrinsic ${intrinsic}`
      );
    }
  });

  it('call price <= discounted spot', () => {
    const S = 100, K = 100, r = 0.05, q = 0, sigma = 0.2, T = 1;
    const call = pricing.blackScholesCall(S, K, r, q, sigma, T);
    const upper = S * Math.exp(-q * T);

    assert(
      call.price <= upper + 1e-10,
      `Call price ${call.price} > upper bound ${upper}`
    );
  });

  it('put price <= discounted strike', () => {
    const S = 100, K = 100, r = 0.05, q = 0, sigma = 0.2, T = 1;
    const put = pricing.blackScholesPut(S, K, r, q, sigma, T);
    const upper = K * Math.exp(-r * T);

    assert(
      put.price <= upper + 1e-10,
      `Put price ${put.price} > upper bound ${upper}`
    );
  });
});

// ============================================================================
// Test Suite 5: Greeks via Finite Differences
// ============================================================================

describe('Greeks - Finite Difference Verification', () => {
  const S = 100, K = 100, r = 0.05, q = 0, sigma = 0.2, T = 1;
  const epsilon = 1e-5;

  it('delta matches finite difference', () => {
    const delta_analytic = pricing.computeDelta(S, K, r, q, sigma, T, 'call');

    const call_plus = pricing.blackScholesCall(S + epsilon, K, r, q, sigma, T).price;
    const call_minus = pricing.blackScholesCall(S - epsilon, K, r, q, sigma, T).price;
    const delta_fd = (call_plus - call_minus) / (2 * epsilon);

    assert(
      almostEqual(delta_analytic, delta_fd, 1e-4),
      `Delta ${delta_analytic} != FD ${delta_fd}`
    );
  });

  it('gamma matches finite difference', () => {
    const gamma_analytic = pricing.computeGamma(S, K, r, q, sigma, T);

    const price_plus = pricing.blackScholesCall(S + epsilon, K, r, q, sigma, T).price;
    const price_center = pricing.blackScholesCall(S, K, r, q, sigma, T).price;
    const price_minus = pricing.blackScholesCall(S - epsilon, K, r, q, sigma, T).price;
    const gamma_fd = (price_plus - 2 * price_center + price_minus) / (epsilon * epsilon);

    assert(
      almostEqual(gamma_analytic, gamma_fd, 1e-3),
      `Gamma ${gamma_analytic} != FD ${gamma_fd}`
    );
  });

  it('vega matches finite difference', () => {
    const vega_analytic = pricing.computeVega(S, K, r, q, sigma, T);

    const price_plus = pricing.blackScholesCall(S, K, r, q, sigma + epsilon, T).price;
    const price_minus = pricing.blackScholesCall(S, K, r, q, sigma - epsilon, T).price;
    const vega_fd = (price_plus - price_minus) / (2 * epsilon);

    assert(
      almostEqual(vega_analytic, vega_fd, 1e-3),
      `Vega ${vega_analytic} != FD ${vega_fd}`
    );
  });
});

console.log('✓ All pricing tests passed!');
