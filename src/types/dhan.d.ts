/**
 * Dhan API Type Definitions
 * 
 * Production-grade TypeScript definitions for Dhan broker API
 * Fixed typos and added proper optional/required field markers
 */

// ==================== ENUMS ====================

export enum DhanEnv {
    PROD = "PROD",
    SANDBOX = "SANDBOX"
}

export enum ExchangeSegment {
    NSE_EQ = "NSE_EQ",
    NSE_FNO = "NSE_FNO",
    NSE_CURRENCY = "NSE_CURRENCY",
    BSE_EQ = "BSE_EQ",
    MCX_COMM = "MCX_COMM",
    IDX_I = "IDX_I"
}

export enum Exchange {
    NSE = "NSE",
    BSE = "BSE"
}

export enum Instrument {
    EQUITY = "EQUITY",
    FUTCOM = "FUTCOM",
    FUTCUR = "FUTCUR",
    FUTIDX = "FUTIDX",
    FUTSTK = "FUTSTK",
    INDEX = "INDEX",
    OPTIDX = "OPTIDX",
    OPTSTK = "OPTSTK",
    OPTFUT = "OPTFUT"
}

export enum ProductType {
    CNC = "CNC",
    INTRADAY = "INTRADAY",
    MARGIN = "MARGIN",
    CO = "CO",
    BO = "BO",
    MTF = "MTF"
}

export enum OrderType {
    LIMIT = "LIMIT",
    MARKET = "MARKET",
    STOP_LOSS = "STOP_LOSS",
    STOP_LOSS_MARKET = "STOP_LOSS_MARKET"
}

export enum TransactionType {
    BUY = "BUY",
    SELL = "SELL"
}

export enum Validity {
    DAY = "DAY",
    IOC = "IOC"
}

export enum OrderStatus {
    TRANSIT = "TRANSIT",
    PENDING = "PENDING",
    REJECTED = "REJECTED",
    CANCELLED = "CANCELLED",
    TRADED = "TRADED",
    EXPIRED = "EXPIRED"
}

export enum PositionType {
    LONG = "LONG",
    SHORT = "SHORT",
    CLOSED = "CLOSED"
}

export enum DrvOptionType {
    CALL = "CALL",
    PUT = "PUT"
}

export enum AmoTime {
    OPEN = "OPEN",
    OPEN_30 = "OPEN_30",
    OPEN_60 = "OPEN_60"
}

export enum LegName {
    ENTRY_LEG = "ENTRY_LEG",
    TARGET_LEG = "TARGET_LEG",
    STOP_LOSS_LEG = "STOP_LOSS_LEG"
}

// ==================== FUND LIMIT ====================

/**
 * Fund limit details for trading account
 * Fixed typo: availabelBalance -> availableBalance
 */
export interface FundLimitDetails {
    dhanClientId: string;
    availableBalance: number;  // FIXED: was "availabelBalance"
    sodLimit: number;
    collateralAmount: number;
    receiveableAmount: number;
    utilizedAmount: number;
    blockedPayoutAmount: number;
    withdrawableBalance: number;
}

// ==================== ORDERS ====================

/**
 * Order request parameters for placing/modifying orders
 * Only required fields are marked as non-optional
 */
export interface OrderRequest {
    // Required fields
    transactionType: TransactionType;
    exchangeSegment: ExchangeSegment;
    productType: ProductType;
    orderType: OrderType;
    validity: Validity;
    securityId: string;
    quantity: number;
    
    // Optional fields
    dhanClientId?: string;
    correlationId?: string;
    price?: number;
    triggerPrice?: number;
    disclosedQuantity?: number;
    afterMarketOrder?: boolean;
    amoTime?: AmoTime;
    boProfitValue?: number;
    boStopLossValue?: number;
    tradingSymbol?: string;
}

/**
 * Order detail response from API
 * All fields optional as API may return partial data
 */
export interface OrderDetail {
    dhanClientId?: string;
    orderId?: number;
    exchangeOrderId?: number;
    correlationId?: string;
    orderStatus?: OrderStatus;
    transactionType?: TransactionType;
    exchangeSegment?: ExchangeSegment;
    productType?: ProductType;
    orderType?: OrderType;
    validity?: Validity;
    tradingSymbol?: string;
    securityId?: string;
    quantity?: number;
    disclosedQuantity?: number;
    price?: number;
    triggerPrice?: number;
    afterMarketOrder?: boolean;
    boProfitValue?: number;
    boStopLossValue?: number;
    legName?: LegName;
    createTime?: string;
    updateTime?: string;
    exchangeTime?: string;
    drvExpiryDate?: string;
    drvOptionType?: DrvOptionType;
    drvStrikePrice?: number;
    omsErrorCode?: string;
    omsErrorDescription?: string;
    filled_qty?: number;
    algoId?: number;
    amoTime?: AmoTime;
    exchangeTradeId?: string;
    tradedQuantity?: number;
    tradedPrice?: number;
}

/**
 * Order response after placing/modifying/canceling order
 */
export interface OrderResponse {
    orderId?: string;
    orderStatus?: OrderStatus;
    errorCode?: string;
    httpStatus?: string;
    internalErrorCode?: string;
    internalErrorMessage?: string;
}

// ==================== POSITIONS ====================

/**
 * Position detail
 */
export interface PositionDetail {
    dhanClientId: string;
    tradingSymbol: string;
    securityId: string;
    positionType: PositionType;
    exchangeSegment: ExchangeSegment;
    productType: ProductType;
    buyAvg: number;
    buyQty: number;
    sellAvg: number;
    sellQty: number;
    netQty: number;
    realizedProfit: number;
    unrealizedProfit: number;
    rbiReferenceRate?: number;
    multiplier?: number;
    carryForwardBuyQty?: number;
    carryForwardSellQty?: number;
    carryForwardBuyValue?: number;
    carryForwardSellValue?: number;
    dayBuyQty?: number;
    daySellQty?: number;
    dayBuyValue?: number;
    daySellValue?: number;
    drvExpiryDate?: string;
    drvOptionType?: DrvOptionType;
    drvStrikePrice?: number;
    crossCurrency?: boolean;
}

/**
 * Convert position request
 */
export interface ConvertPositionRequest {
    dhanClientId: string;
    fromProductType: ProductType;
    exchangeSegment: ExchangeSegment;
    positionType: PositionType;
    securityId: string;
    tradingSymbol: string;
    convertQty: number;
    toProductType: ProductType;
}

// ==================== HOLDINGS ====================

/**
 * Holdings detail
 */
export interface HoldingsDetail {
    exchange: string;
    tradingSymbol: string;
    securityId: string;
    isin: string;
    totalQty: number;
    dpQty: number;
    t1Qty: number;
    availableQty: number;
    collateralQty: number;
    avgCostPrice: number;
}

// ==================== HISTORICAL DATA ====================

/**
 * Daily historical data request
 */
export interface DailyHistoricalDataRequest {
    symbol: string;
    exchangeSegment: ExchangeSegment;
    instrument: Instrument;
    expiryCode: string;
    fromDate: string;  // Format: YYYY-MM-DD
    toDate: string;    // Format: YYYY-MM-DD
}

/**
 * Intraday historical data request
 */
export interface IntradayHistoricalDataRequest {
    securityId: string;
    exchangeSegment: ExchangeSegment;
    instrument: string;
}

/**
 * Historical data response (OHLCV)
 */
export interface HistoricalDataResponse {
    open: number[];
    high: number[];
    low: number[];
    close: number[];
    volume: number[];
    start_time: number[];
}

// ==================== EDIS ====================

/**
 * EDIS TPIN request
 */
export interface EdisTpinRequest {
    isin: string;
    qty: number;
    exchange: Exchange;
    segment: string;
    bulk: boolean;
}

/**
 * EDIS TPIN response
 */
export interface EdisTpinResponse {
    dhanClientId: string;
    edisFormHtml: string;
}

/**
 * EDIS status inquiry details
 */
export interface EdisStatusInquiryDetails {
    clientId: string;
    isin: string;
    totalQty: number;
    aprvdQty: number;
    status: string;
    remarks: string;
}

// ==================== MARKET FEED ====================

/**
 * Market feed subscription codes
 */
export const MarketFeedCode = {
    IDX: 0,
    NSE: 1,
    NSE_FNO: 2,
    NSE_CURR: 3,
    BSE: 4,
    MCX: 5,
    BSE_CURR: 7,
    BSE_FNO: 8,
    Ticker: 15,
    Quote: 17,
    Depth: 19
} as const;

/**
 * Ticker response from market feed
 */
export interface TickerResponse {
    type: string;
    responseCode: number;
    exchangeSegment: number;
    securityId: number;
    ltp: number;
    ltt: string;
}

/**
 * Quote response from market feed
 */
export interface QuoteResponse {
    type: string;
    responseCode: number;
    securityId: number;
    ltp: number;
    ltq: number;
    ltt: string;
    atp: number;
    volume: number;
    totalSellQuantity: number;
    totalBuyQuantity: number;
    openPrice: number;
    closePrice: number;
    highPrice: number;
    lowPrice: number;
}

/**
 * Market depth level
 */
export interface DepthLevel {
    bidOrders: number;
    bidQuantity: number;
    bidPrice: number;
    askPrice: number;
    askQuantity: number;
    askOrders: number;
}

/**
 * Market depth response
 */
export interface MarketDepthResponse {
    type: string;
    responseCode: number;
    ltp: number;
    depthLevels: DepthLevel[];
}

/**
 * OI data response
 */
export interface OiDataResponse {
    type: string;
    responseCode: number;
    exchangeSegment: number;
    securityId: number;
    openInterest: number;
}

/**
 * Previous close response
 */
export interface PrevCloseResponse {
    type: string;
    responseCode: number;
    exchangeSegment: number;
    securityId: number;
    prevClosePrice: number;
    prevOpenInterest: number;
}

/**
 * Market status response
 */
export interface MarketStatusResponse {
    type: string;
    responseCode: number;
    status: string;
}

// ==================== OPTION CHAIN ====================

/**
 * Option chain request
 */
export interface OptionChainRequest {
    UnderlyingScrip: number;
    UnderlyingSeg: string;
    Expiry?: string;
}

/**
 * Expiry list request
 */
export interface ExpiryListRequest {
    UnderlyingScrip: number;
    UnderlyingSeg: string;
}

// ==================== VALIDATION HELPERS ====================

/**
 * Validation result
 */
export interface ValidationResult {
    valid: boolean;
    errors: string[];
}

/**
 * Order validation rules
 */
export interface OrderValidationRules {
    minQuantity?: number;
    maxQuantity?: number;
    minPrice?: number;
    maxPrice?: number;
    tickSize?: number;
    lotSize?: number;
}
