/**
 * Instrument Registry
 * Centralized configuration for all tradeable instruments on Dhan
 * 
 * Add new instruments here to extend support beyond NIFTY
 */

const SCRIP_OVERRIDES = (() => {
  const raw = process.env.DHAN_SCRIP_OVERRIDES;
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch (err) {
    console.warn("Invalid DHAN_SCRIP_OVERRIDES JSON:", err);
    return {};
  }
})();

function applyOverrides(key, instrument) {
  const override = SCRIP_OVERRIDES?.[key];
  if (Number.isFinite(Number(override))) {
    return { ...instrument, scrip: Number(override) };
  }
  return instrument;
}

export const INSTRUMENTS = {
  NIFTY: {
    name: 'Nifty 50',
    displayName: 'NIFTY 50 INDEX',
    description: 'NSE Nifty 50 Index Options',
    segment: 'IDX_I',
    scrip: 13,
    category: 'INDEX',
    exchange: 'NSE',
    underlyingType: 'INDEX',
    minStrike: 100,
    maxStrike: 30000,
    strikeStep: 100,
    emoji: '📊',
    color: '#00d4ff',
    icon: 'chart-line'
  },
  
  BANKNIFTY: {
    name: 'Bank Nifty',
    displayName: 'BANKNIFTY INDEX',
    description: 'NSE Bank Nifty Index Options',
    segment: 'IDX_I',
    scrip: 25,
    category: 'INDEX',
    exchange: 'NSE',
    underlyingType: 'INDEX',
    minStrike: 100,
    maxStrike: 80000,
    strikeStep: 100,
    emoji: '🏦',
    color: '#7c3aed',
    icon: 'building'
  },
  
  CRUDE_OIL: {
    name: 'Crude Oil INDIA',
    displayName: 'CRUDEOIL INDIA (INTRADAY)',
    description: 'MCX Crude Oil Futures - Intraday Trading',
    segment: 'MCXFO', // MCX Futures
    scrip: 107, // Crude Oil INTRADAY
    category: 'COMMODITY',
    exchange: 'MCX',
    underlyingType: 'FUTURES',
    minStrike: 50,
    maxStrike: 15000,
    strikeStep: 10,
    multiplier: 100, // Contract multiplier
    emoji: '🛢️',
    color: '#ff6b35',
    icon: 'droplet'
  },
  
  NATURAL_GAS: {
    name: 'Natural Gas INDIA',
    displayName: 'NATURALGAS INDIA (INTRADAY)',
    description: 'MCX Natural Gas Futures - Intraday Trading',
    segment: 'MCXFO',
    scrip: 111, // Natural Gas INTRADAY
    category: 'COMMODITY',
    exchange: 'MCX',
    underlyingType: 'FUTURES',
    minStrike: 100,
    maxStrike: 1000,
    strikeStep: 1,
    multiplier: 1,
    emoji: '💨',
    color: '#06b6d4',
    icon: 'wind'
  },
  
  GOLD: {
    name: 'Gold INDIA',
    displayName: 'GOLD INDIA (INTRADAY)',
    description: 'MCX Gold Futures - Intraday Trading',
    segment: 'MCXFO',
    scrip: 104, // Gold INTRADAY
    category: 'COMMODITY',
    exchange: 'MCX',
    underlyingType: 'FUTURES',
    minStrike: 100,
    maxStrike: 100000,
    strikeStep: 10,
    multiplier: 1,
    emoji: '🪙',
    color: '#fbbf24',
    icon: 'coins'
  },
  
  SILVER: {
    name: 'Silver INDIA',
    displayName: 'SILVER INDIA (INTRADAY)',
    description: 'MCX Silver Futures - Intraday Trading',
    segment: 'MCXFO',
    scrip: 105, // Silver INTRADAY
    category: 'COMMODITY',
    exchange: 'MCX',
    underlyingType: 'FUTURES',
    minStrike: 100,
    maxStrike: 200000,
    strikeStep: 10,
    multiplier: 1,
    emoji: '🥈',
    color: '#c0c0c0',
    icon: 'ring'
  }
};

export function getInstrument(name) {
  const key = String(name || 'NIFTY').toUpperCase();
  const base = INSTRUMENTS[key] || INSTRUMENTS.NIFTY;
  return applyOverrides(key, base);
}

export function getAllInstruments() {
  return Object.entries(INSTRUMENTS).map(([key, value]) => ({
    key,
    ...applyOverrides(key, value)
  }));
}

export function getInstrumentBySegmentScrip(segment, scrip) {
  return Object.values(INSTRUMENTS).find(
    instr => instr.segment === segment && instr.scrip === scrip
  );
}
