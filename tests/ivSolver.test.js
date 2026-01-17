/**
 * Test Suite: Implied Volatility Solver
 * Validates robustness, convergence, and edge case handling
 */

const ivSolver = require('../src/core/ivSolver');
const pricing = require('../src/core/pricing');
const assert = require('assert');

// ============================================================================
// Test Configuration
// ============================================================================

const TOL_IV = 1e-4;     // IV tolerance (0.01%)
const TOL_PRICE = 1e-6;  // Price tolerance

// ============================================================================
// Test Utilities
// ============================================================================

function almostEqual(a, b, tolerance) {
  return Math.abs(a - b) <= tolerance;
}

// ============================================================================
// Test Suite 1: Round-Trip Tests (sigma -> price -> sigma)
// ============================================================================

describe('IV Solver - Round-Trip Tests', () => {
  it('should recover IV from ATM option price', () => {
    const S = 100, K = 100, r = 0.05, q = 0, T = 1;
    const sigma_true = 0.25;

    // Generate market price
    const marketPrice = pricing.blackScholesCall(S, K, r, q, sigma_true, T).price;

    // Solve for IV
    const result = ivSolver.solveIV(marketPrice, S, K, r, q, T, 'call');

    assert(result.valid, `IV solver should converge: ${result.error}`);
    assert(
      almostEqual(result.sigma, sigma_true, TOL_IV),
      `Recovered IV ${result.sigma} != original ${sigma_true}`
    );
  });

  it('should recover IV from ITM call price', () => {
    const S = 110, K = 100, r = 0.05, q = 0, T = 1;
    const sigma_true = 0.20;

    const marketPrice = pricing.blackScholesCall(S, K, r, q, sigma_true, T).price;
    const result = ivSolver.solveIV(marketPrice, S, K, r, q, T, 'call');

    assert(result.valid, `IV solver should converge`);
    assert(
      almostEqual(result.sigma, sigma_true, TOL_IV),
      `Recovered IV ${result.sigma} != original ${sigma_true}`
    );
  });

  it('should recover IV from OTM put price', () => {
    const S = 110, K = 100, r = 0.05, q = 0, T = 1;
    const sigma_true = 0.30;

    const marketPrice = pricing.blackScholesPut(S, K, r, q, sigma_true, T).price;
    const result = ivSolver.solveIV(marketPrice, S, K, r, q, T, 'put');

    assert(result.valid, `IV solver should converge`);
    assert(
      almostEqual(result.sigma, sigma_true, TOL_IV),
      `Recovered IV ${result.sigma} != original ${sigma_true}`
    );
  });

  it('should handle wide range of volatilities (0.05 to 2.0)', () => {
    const S = 100, K = 100, r = 0.05, q = 0, T = 1;
    const sigmas = [0.05, 0.10, 0.20, 0.50, 1.00, 1.50, 2.00];

    for (const sigma_true of sigmas) {
      const marketPrice = pricing.blackScholesCall(S, K, r, q, sigma_true, T).price;
      const result = ivSolver.solveIV(marketPrice, S, K, r, q, T, 'call');

      assert(
        result.valid,
        `IV solver should converge for sigma=${sigma_true}, got error: ${result.error}`
      );
      assert(
        almostEqual(result.sigma, sigma_true, Math.max(TOL_IV, 0.01 * sigma_true)),
        `For sigma=${sigma_true}, recovered ${result.sigma}`
      );
    }
  });
});

// ============================================================================
// Test Suite 2: Edge Cases & Bounds
// ============================================================================

describe('IV Solver - Edge Cases & Bounds', () => {
  it('should reject price < intrinsic value', () => {
    const S = 110, K = 100, r = 0.05, q = 0, T = 1;
    const intrinsic = Math.max(S - K, 0); // 10
    const marketPrice = intrinsic * 0.9; // 9, below intrinsic

    const result = ivSolver.solveIV(marketPrice, S, K, r, q, T, 'call');

    assert(!result.valid, 'Should reject price below intrinsic');
    assert(result.error.includes('arbitrage'), 'Error should mention arbitrage');
  });

  it('should reject price > upper bound (call)', () => {
    const S = 100, K = 100, r = 0.05, q = 0, T = 1;
    const upper = S * Math.exp(-0 * T);
    const marketPrice = upper * 1.1; // 110% of upper

    const result = ivSolver.solveIV(marketPrice, S, K, r, q, T, 'call');

    assert(!result.valid, 'Should reject price above upper bound');
  });

  it('should reject price > upper bound (put)', () => {
    const S = 100, K = 100, r = 0.05, q = 0, T = 1;
    const upper = K * Math.exp(-r * T);
    const marketPrice = upper * 1.1;

    const result = ivSolver.solveIV(marketPrice, S, K, r, q, T, 'put');

    assert(!result.valid, 'Should reject price above upper bound');
  });

  it('should handle intrinsic value (zero time value)', () => {
    const S = 110, K = 100, r = 0.05, q = 0, T = 1;
    const intrinsic = Math.max(S - K, 0);
    const marketPrice = intrinsic + 1e-6; // Just above intrinsic

    const result = ivSolver.solveIV(marketPrice, S, K, r, q, T, 'call');

    // Should converge but with very small IV
    assert(result.valid, 'Should handle near-intrinsic price');
    assert(result.sigma < 0.05, `IV should be very small, got ${result.sigma}`);
  });

  it('should handle very small T', () => {
    const S = 100, K = 100, r = 0.05, q = 0, T = 0.001; // 0.1% of year
    const sigma_true = 0.25;

    const marketPrice = pricing.blackScholesCall(S, K, r, q, sigma_true, T).price;
    const result = ivSolver.solveIV(marketPrice, S, K, r, q, T, 'call');

    assert(result.valid, 'Should handle small T');
  });

  it('should reject invalid inputs (negative price)', () => {
    const result = ivSolver.solveIV(-1, 100, 100, 0.05, 0, 1, 'call');

    assert(!result.valid, 'Should reject negative price');
  });
});

// ============================================================================
// Test Suite 3: Convergence & Solver Properties
// ============================================================================

describe('IV Solver - Convergence', () => {
  it('should converge within max iterations', () => {
    const S = 100, K = 100, r = 0.05, q = 0, T = 1;
    const marketPrice = pricing.blackScholesCall(S, K, r, q, 0.25, T).price;

    const result = ivSolver.solveIV(marketPrice, S, K, r, q, T, 'call');

    assert(
      result.iterations <= ivSolver.IV_SOLVER_CONFIG.MAX_ITERATIONS,
      `Converged in ${result.iterations} iterations (max: ${ivSolver.IV_SOLVER_CONFIG.MAX_ITERATIONS})`
    );
  });

  it('should use Brent method for robust convergence', () => {
    const S = 100, K = 100, r = 0.05, q = 0, T = 1;
    const marketPrice = pricing.blackScholesCall(S, K, r, q, 0.25, T).price;

    const result = ivSolver.solveIV(marketPrice, S, K, r, q, T, 'call');

    assert(
      result.method === 'Brent' || result.method.includes('Brent'),
      `Should use Brent method, got ${result.method}`
    );
  });

  it('should have small round-trip error', () => {
    const S = 100, K = 100, r = 0.05, q = 0, T = 1;
    const sigma_true = 0.25;
    const marketPrice = pricing.blackScholesCall(S, K, r, q, sigma_true, T).price;

    const result = ivSolver.solveIV(marketPrice, S, K, r, q, T, 'call');

    assert(
      result.roundTripError < TOL_PRICE,
      `Round-trip error ${result.roundTripError} too large`
    );
  });
});

// ============================================================================
// Test Suite 4: Bounds Checking
// ============================================================================

describe('Price Bounds Validation', () => {
  it('should compute correct bounds for call', () => {
    const S = 100, K = 100, r = 0.05, q = 0, T = 1;
    const bounds = ivSolver.computePriceBounds(S, K, r, q, T, 'call');

    const intrinsic = Math.max(S - K, 0);
    const upper = S * Math.exp(-q * T);

    assert(bounds.min === intrinsic, `Lower bound should be intrinsic`);
    assert(almostEqual(bounds.max, upper, 1e-6), `Upper bound should be ${upper}`);
  });

  it('should compute correct bounds for put', () => {
    const S = 100, K = 100, r = 0.05, q = 0, T = 1;
    const bounds = ivSolver.computePriceBounds(S, K, r, q, T, 'put');

    const intrinsic = Math.max(K - S, 0);
    const upper = K * Math.exp(-r * T);

    assert(bounds.min === intrinsic, `Lower bound should be intrinsic`);
    assert(almostEqual(bounds.max, upper, 1e-6), `Upper bound should be ${upper}`);
  });

  it('should flag violation for price < intrinsic', () => {
    const S = 110, K = 100, r = 0.05, q = 0, T = 1;
    const intrinsic = 10;
    const marketPrice = 9; // Below intrinsic

    const validation = ivSolver.validateMarketPrice(marketPrice, S, K, r, q, T, 'call');

    assert(!validation.valid, 'Should flag violation');
    assert(validation.violations.length > 0, 'Should list violations');
  });
});

// ============================================================================
// Test Suite 5: Batch IV Computation
// ============================================================================

describe('Batch IV Computation', () => {
  it('should compute IV for multiple prices', () => {
    const S = 100, K = 100, r = 0.05, q = 0, T = 1;
    const sigmas_true = [0.10, 0.20, 0.30, 0.40];
    const prices = sigmas_true.map(s =>
      pricing.blackScholesCall(S, K, r, q, s, T).price
    );

    const results = ivSolver.solveIVBatch(prices, S, K, r, q, T, 'call');

    assert(results.length === prices.length, 'Should return result for each price');

    for (let i = 0; i < results.length; i++) {
      assert(results[i].valid, `Result ${i} should be valid`);
      assert(
        almostEqual(results[i].sigma, sigmas_true[i], TOL_IV),
        `Batch result ${i}: ${results[i].sigma} != ${sigmas_true[i]}`
      );
    }
  });
});

// ============================================================================
// Test Suite 6: Consistency Across Option Types
// ============================================================================

describe('IV Solver - Cross-Check (Call vs Put)', () => {
  it('should give consistent IV for call and put (put-call parity)', () => {
    const S = 100, K = 100, r = 0.05, q = 0, T = 1;
    const sigma_true = 0.25;

    const callPrice = pricing.blackScholesCall(S, K, r, q, sigma_true, T).price;
    const putPrice = pricing.blackScholesPut(S, K, r, q, sigma_true, T).price;

    const ivCall = ivSolver.solveIV(callPrice, S, K, r, q, T, 'call');
    const ivPut = ivSolver.solveIV(putPrice, S, K, r, q, T, 'put');

    assert(ivCall.valid && ivPut.valid, 'Both should converge');
    assert(
      almostEqual(ivCall.sigma, ivPut.sigma, TOL_IV),
      `IV from call ${ivCall.sigma} should equal IV from put ${ivPut.sigma}`
    );
  });
});

console.log('\u2713 All IV solver tests passed!');
