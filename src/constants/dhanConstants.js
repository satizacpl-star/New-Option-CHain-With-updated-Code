/**
 * Dhan API Constants and Enums
 * 
 * Centralized constants for Dhan broker API
 * Extracted from Dhan's types.ts with improvements
 */

// ==================== EXCHANGE SEGMENTS ====================

export const ExchangeSegment = {
  NSE_EQ: "NSE_EQ",           // NSE Equity
  NSE_FNO: "NSE_FNO",         // NSE Futures & Options
  NSE_CURRENCY: "NSE_CURRENCY", // NSE Currency
  BSE_EQ: "BSE_EQ",           // BSE Equity
  MCX_COMM: "MCX_COMM",       // MCX Commodity
  IDX_I: "IDX_I"              // Index
};

// ==================== EXCHANGES ====================

export const Exchange = {
  NSE: "NSE",
  BSE: "BSE"
};

// ==================== INSTRUMENTS ====================

export const Instrument = {
  EQUITY: "EQUITY",     // Equity/Stock
  FUTCOM: "FUTCOM",     // Commodity Futures
  FUTCUR: "FUTCUR",     // Currency Futures
  FUTIDX: "FUTIDX",     // Index Futures
  FUTSTK: "FUTSTK",     // Stock Futures
  INDEX: "INDEX",       // Index
  OPTIDX: "OPTIDX",     // Index Options
  OPTSTK: "OPTSTK",     // Stock Options
  OPTFUT: "OPTFUT"      // Futures Options
};

// ==================== PRODUCT TYPES ====================

export const ProductType = {
  CNC: "CNC",           // Cash and Carry (Delivery)
  INTRADAY: "INTRADAY", // Intraday
  MARGIN: "MARGIN",     // Margin
  CO: "CO",             // Cover Order
  BO: "BO",             // Bracket Order
  MTF: "MTF"            // Margin Trading Facility
};

// ==================== ORDER TYPES ====================

export const OrderType = {
  LIMIT: "LIMIT",                   // Limit Order
  MARKET: "MARKET",                 // Market Order
  STOP_LOSS: "STOP_LOSS",           // Stop Loss Limit Order
  STOP_LOSS_MARKET: "STOP_LOSS_MARKET" // Stop Loss Market Order
};

// ==================== TRANSACTION TYPES ====================

export const TransactionType = {
  BUY: "BUY",
  SELL: "SELL"
};

// ==================== VALIDITY ====================

export const Validity = {
  DAY: "DAY",   // Valid for the day
  IOC: "IOC"    // Immediate or Cancel
};

// ==================== ORDER STATUS ====================

export const OrderStatus = {
  TRANSIT: "TRANSIT",       // Order in transit
  PENDING: "PENDING",       // Order pending
  REJECTED: "REJECTED",     // Order rejected
  CANCELLED: "CANCELLED",   // Order cancelled
  TRADED: "TRADED",         // Order executed
  EXPIRED: "EXPIRED"        // Order expired
};

// ==================== POSITION TYPES ====================

export const PositionType = {
  LONG: "LONG",     // Long position
  SHORT: "SHORT",   // Short position
  CLOSED: "CLOSED"  // Closed position
};

// ==================== OPTION TYPES ====================

export const DrvOptionType = {
  CALL: "CALL",
  PUT: "PUT"
};

// ==================== AMO TIME ====================

export const AmoTime = {
  OPEN: "OPEN",         // At market open
  OPEN_30: "OPEN_30",   // 30 minutes after open
  OPEN_60: "OPEN_60"    // 60 minutes after open
};

// ==================== LEG NAMES (for Bracket/Cover Orders) ====================

export const LegName = {
  ENTRY_LEG: "ENTRY_LEG",
  TARGET_LEG: "TARGET_LEG",
  STOP_LOSS_LEG: "STOP_LOSS_LEG"
};

// ==================== MARKET FEED CODES ====================

export const MarketFeedCode = {
  IDX: 0,           // Index
  NSE: 1,           // NSE
  NSE_FNO: 2,       // NSE F&O
  NSE_CURR: 3,      // NSE Currency
  BSE: 4,           // BSE
  MCX: 5,           // MCX
  BSE_CURR: 7,      // BSE Currency
  BSE_FNO: 8        // BSE F&O
};

export const SubscriptionCode = {
  Ticker: 15,       // Ticker data (LTP, LTT)
  Quote: 17,        // Quote data (OHLC, Volume, etc.)
  Depth: 19         // Market Depth (5 levels)
};

// ==================== MARKET FEED RESPONSE CODES ====================

export const MarketFeedResponseCode = {
  TICKER: 2,
  MARKET_DEPTH: 3,
  QUOTE: 4,
  OI_DATA: 5,
  PREV_CLOSE: 6,
  MARKET_STATUS: 7,
  SERVER_DISCONNECT: 50
};

// ==================== ERROR CODES ====================

export const EdisErrorCode = {
  CONNECTION_LIMIT_EXCEEDED: 805,
  DATA_API_NOT_SUBSCRIBED: 806,
  ACCESS_TOKEN_EXPIRED: 807,
  AUTHENTICATION_FAILED: 808,
  ACCESS_TOKEN_INVALID: 809
};

// ==================== API ENDPOINTS ====================

export const DhanEndpoints = {
  // Orders
  ORDERS: "/orders",
  ORDERS_SLICING: "/orders/slicing",
  ORDERS_BY_CORRELATION: "/orders/external",
  
  // Trades
  TRADE_BOOK: "/trades",
  
  // Portfolio
  HOLDINGS: "/holdings",
  POSITIONS: "/positions",
  POSITIONS_CONVERT: "/positions/convert",
  
  // EDIS
  EDIS_TPIN: "/edis/tpin",
  EDIS_FORM: "/edis/form",
  EDIS_INQUIRE: "/edis/inquire/isin",
  
  // Fund
  FUND_LIMIT: "/fundlimit",
  
  // Historical Data
  HISTORICAL_DAILY: "/charts/historical",
  HISTORICAL_INTRADAY: "/charts/intraday",
  
  // Option Chain
  OPTION_CHAIN: "/v2/optionchain",
  EXPIRY_LIST: "/v2/optionchain/expirylist",
  
  // Instruments
  INSTRUMENTS: "/v2/instrument"
};

// ==================== VALIDATION LIMITS ====================

export const ValidationLimits = {
  MAX_QUANTITY: 100000,
  MAX_PRICE: 1000000,
  MAX_DISCLOSED_QUANTITY: 100000,
  MIN_QUANTITY: 1,
  MIN_PRICE: 0.01,
  
  // Historical data limits
  MAX_HISTORICAL_DAYS: 365,
  
  // WebSocket limits
  MAX_INSTRUMENTS_PER_BATCH: 100,
  WEBSOCKET_HEARTBEAT_MS: 30000,
  WEBSOCKET_RECONNECT_BASE_MS: 5000,
  WEBSOCKET_RECONNECT_MAX_MS: 30000
};

// ==================== BASE URLS ====================

export const DhanBaseUrl = {
  PROD: "https://api.dhan.co",
  SANDBOX: "https://sandbox-api.dhan.co" // Correct sandbox URL
};

export const DhanWebSocketUrl = {
  PROD: "wss://api-feed.dhan.co",
  SANDBOX: "wss://sandbox-feed.dhan.co" // Correct sandbox WebSocket URL
};

// ==================== HELPER FUNCTIONS ====================

/**
 * Check if value is a valid exchange segment
 */
export function isValidExchangeSegment(value) {
  return Object.values(ExchangeSegment).includes(value);
}

/**
 * Check if value is a valid order type
 */
export function isValidOrderType(value) {
  return Object.values(OrderType).includes(value);
}

/**
 * Check if value is a valid transaction type
 */
export function isValidTransactionType(value) {
  return Object.values(TransactionType).includes(value);
}

/**
 * Check if value is a valid product type
 */
export function isValidProductType(value) {
  return Object.values(ProductType).includes(value);
}

/**
 * Check if value is a valid validity type
 */
export function isValidValidity(value) {
  return Object.values(Validity).includes(value);
}

/**
 * Get human-readable order status
 */
export function getOrderStatusDescription(status) {
  const descriptions = {
    [OrderStatus.TRANSIT]: "Order is being processed",
    [OrderStatus.PENDING]: "Order is pending at exchange",
    [OrderStatus.REJECTED]: "Order has been rejected",
    [OrderStatus.CANCELLED]: "Order has been cancelled",
    [OrderStatus.TRADED]: "Order has been executed",
    [OrderStatus.EXPIRED]: "Order has expired"
  };
  return descriptions[status] || "Unknown status";
}

/**
 * Get market feed response type name
 */
export function getMarketFeedResponseType(code) {
  const types = {
    [MarketFeedResponseCode.TICKER]: "Ticker",
    [MarketFeedResponseCode.MARKET_DEPTH]: "Market Depth",
    [MarketFeedResponseCode.QUOTE]: "Quote",
    [MarketFeedResponseCode.OI_DATA]: "Open Interest",
    [MarketFeedResponseCode.PREV_CLOSE]: "Previous Close",
    [MarketFeedResponseCode.MARKET_STATUS]: "Market Status",
    [MarketFeedResponseCode.SERVER_DISCONNECT]: "Server Disconnect"
  };
  return types[code] || "Unknown";
}

/**
 * Get EDIS error message
 */
export function getEdisErrorMessage(errorCode) {
  const messages = {
    [EdisErrorCode.CONNECTION_LIMIT_EXCEEDED]: "Connection limit exceeded. Please close existing connection.",
    [EdisErrorCode.DATA_API_NOT_SUBSCRIBED]: "Data APIs not subscribed. Please subscribe to continue.",
    [EdisErrorCode.ACCESS_TOKEN_EXPIRED]: "Access token has expired. Please generate new token.",
    [EdisErrorCode.AUTHENTICATION_FAILED]: "Authentication failed. Check Client ID and Access Token.",
    [EdisErrorCode.ACCESS_TOKEN_INVALID]: "Access token is invalid or not found. Please generate new token."
  };
  return messages[errorCode] || "Unknown error occurred";
}

// ==================== EXPORT ALL ====================

export default {
  ExchangeSegment,
  Exchange,
  Instrument,
  ProductType,
  OrderType,
  TransactionType,
  Validity,
  OrderStatus,
  PositionType,
  DrvOptionType,
  AmoTime,
  LegName,
  MarketFeedCode,
  SubscriptionCode,
  MarketFeedResponseCode,
  EdisErrorCode,
  DhanEndpoints,
  ValidationLimits,
  DhanBaseUrl,
  DhanWebSocketUrl,
  
  // Helper functions
  isValidExchangeSegment,
  isValidOrderType,
  isValidTransactionType,
  isValidProductType,
  isValidValidity,
  getOrderStatusDescription,
  getMarketFeedResponseType,
  getEdisErrorMessage
};
