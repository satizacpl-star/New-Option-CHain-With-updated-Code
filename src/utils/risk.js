export function calculateDynamicStopLoss({
  entry,
  side,
  strike,
  strikeStep,
  baseStopLossPct,
  minStopLossPct,
  wallStepTightenPct,
  wallDistanceMaxSteps,
  supportWalls = [],
  resistanceWalls = []
}) {
  const entryValue = Number(entry);
  if (!Number.isFinite(entryValue) || entryValue <= 0) {
    return null;
  }

  const step = Number(strikeStep) > 0 ? Number(strikeStep) : 1;
  const base = Number(baseStopLossPct);
  const min = Number(minStopLossPct);
  const tighten = Number(wallStepTightenPct);
  const maxSteps = Number(wallDistanceMaxSteps);

  let riskPct = Number.isFinite(base) ? base : 0.35;
  const minPct = Number.isFinite(min) ? min : 0.2;
  const tightenPct = Number.isFinite(tighten) ? tighten : 0.02;
  const maxStep = Number.isFinite(maxSteps) ? maxSteps : 5;

  const strikeValue = Number(strike);
  if (Number.isFinite(strikeValue) && step > 0) {
    // FIXED: CE buyers need resistance walls above (price ceiling)
    // PE buyers need support walls below (price floor)
    if (side === "CE") {
      // Call buyers: Look for resistance walls ABOVE the strike
      // If price hits resistance, call value decreases
      const wall = findNearestAbove(resistanceWalls, strikeValue);
      if (Number.isFinite(wall)) {
        const distanceSteps = Math.max(0, (wall - strikeValue) / step);
        const adjustment = Math.min(distanceSteps, maxStep) * tightenPct;
        riskPct = Math.max(minPct, riskPct - adjustment);
      }
    } else if (side === "PE") {
      // Put buyers: Look for support walls BELOW the strike
      // If price hits support, put value decreases
      const wall = findNearestBelow(supportWalls, strikeValue);
      if (Number.isFinite(wall)) {
        const distanceSteps = Math.max(0, (strikeValue - wall) / step);
        const adjustment = Math.min(distanceSteps, maxStep) * tightenPct;
        riskPct = Math.max(minPct, riskPct - adjustment);
      }
    }
  }

  return entryValue * (1 - riskPct);
}

function findNearestBelow(sortedWalls, strike) {
  if (!Array.isArray(sortedWalls) || sortedWalls.length === 0) return null;
  for (let i = sortedWalls.length - 1; i >= 0; i -= 1) {
    const wall = Number(sortedWalls[i]);
    if (Number.isFinite(wall) && wall <= strike) return wall;
  }
  return null;
}

function findNearestAbove(sortedWalls, strike) {
  if (!Array.isArray(sortedWalls) || sortedWalls.length === 0) return null;
  for (let i = 0; i < sortedWalls.length; i += 1) {
    const wall = Number(sortedWalls[i]);
    if (Number.isFinite(wall) && wall >= strike) return wall;
  }
  return null;
}
