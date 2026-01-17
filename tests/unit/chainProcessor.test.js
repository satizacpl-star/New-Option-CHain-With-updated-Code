// Unit tests for chainProcessor.js
// Validates metrics calculations, strike selection, and spread estimation

import { buildOptionChainRows, estimateLegSpreadPct, pickStrikesToUse, computeChainMetrics, safeVolToOi } from "../../src/core/chainProcessor.js";

describe("ChainProcessor", () => {
  describe("safeVolToOi", () => {
    it("should return 0 when OI below minimum", () => {
      const result = safeVolToOi(1000, 500);
      expect(result).toBe(0);
    });

    it("should calculate vol/oi ratio correctly", () => {
      const result = safeVolToOi(5000, 10000);
      expect(result).toBeCloseTo(0.5);
    });

    it("should handle null values", () => {
      const result = safeVolToOi(null, null);
      expect(result).toBe(0);
    });
  });

  describe("pickStrikesToUse", () => {
    it("should pick strikes within ATM window", () => {
      const strikes = [17000, 17100, 17200, 17300, 17400, 17500];
      const result = pickStrikesToUse(strikes, 17200, 100, 2);
      expect(result).toContain(17000);
      expect(result).toContain(17200);
      expect(result).toContain(17400);
    });

    it("should fill nearest strikes if not enough in window", () => {
      const strikes = [17000, 17100, 17200];
      const result = pickStrikesToUse(strikes, 17200, 100, 5);
      expect(result.length).toBeLessThanOrEqual(3);
    });

    it("should handle empty strike list", () => {
      const result = pickStrikesToUse([], 17200, 100, 2);
      expect(result).toEqual([]);
    });
  });

  describe("estimateLegSpreadPct", () => {
    it("should calculate spread percentage correctly", () => {
      const leg = { bid: 100, ask: 110 };
      const result = estimateLegSpreadPct(leg);
      expect(result).toBeCloseTo(9.52, 1);
    });

    it("should return null for invalid data", () => {
      expect(estimateLegSpreadPct(null)).toBe(null);
      expect(estimateLegSpreadPct({ bid: 100 })).toBe(null);
      expect(estimateLegSpreadPct({ ask: 0 })).toBe(null);
    });
  });

  describe("buildOptionChainRows", () => {
    it("should extract rows with all required fields", () => {
      const oc = {
        "17200": {
          ce: { ltp: 150, oi: 5000, volume: 1000, iv: 25 },
          pe: { ltp: 50, oi: 3000, volume: 800, iv: 22 }
        }
      };
      const result = buildOptionChainRows(oc, [17200]);
      expect(result.length).toBe(2);
      expect(result[0].side).toBe("CE");
      expect(result[1].side).toBe("PE");
      expect(result[0].oi).toBe(5000);
    });

    it("should handle missing CE or PE", () => {
      const oc = {
        "17200": {
          ce: { ltp: 150, oi: 5000 }
        }
      };
      const result = buildOptionChainRows(oc, [17200]);
      expect(result.length).toBe(1);
      expect(result[0].side).toBe("CE");
    });

    it("should return empty array for invalid input", () => {
      expect(buildOptionChainRows(null, [])).toEqual([]);
      expect(buildOptionChainRows({}, null)).toEqual([]);
      expect(buildOptionChainRows({}, [])).toEqual([]);
    });
  });
});
