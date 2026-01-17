// Dhan REST client with:
// - global fetch (Node 18+)
// - exponential backoff retry for transient errors (429/5xx/408)
// - per-endpoint circuit breaker (CLOSED -> OPEN -> HALF_OPEN)
// Dhan REST client with:
// - global fetch (Node 18+)
// - exponential backoff retry for transient errors (429/5xx/408)
// - per-endpoint circuit breaker (CLOSED -> OPEN -> HALF_OPEN)

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function jitter(ms, pct = 0.2) {
  const j = ms * pct;
  return Math.max(0, Math.round(ms + (Math.random() * 2 - 1) * j));
}

function isTransientStatus(status) {
  return status === 429 || status === 408 || (status >= 500 && status <= 599);
}

function parseRetryAfterMs(res) {
  try {
    const ra = res.headers.get("retry-after");
    if (!ra) return null;
    const n = Number(ra);
    if (Number.isFinite(n) && n > 0) return n * 1000;
    const dt = Date.parse(ra);
    if (Number.isFinite(dt)) return Math.max(0, dt - Date.now());
  } catch {
    // ignore
  }
  return null;
}

class CircuitBreaker {
  constructor({ failThreshold = 5, windowMs = 60_000, openMs = 120_000 } = {}) {
    this.failThreshold = failThreshold;
    this.windowMs = windowMs;
    this.openMs = openMs;

    this.state = "CLOSED"; // CLOSED | OPEN | HALF_OPEN
    this.failCount = 0;
    this.windowStart = 0;
    this.openUntil = 0;
    this.halfOpenInFlight = false;
  }

  canRequest(now = Date.now()) {
    if (this.state === "OPEN") {
      if (now >= this.openUntil) {
        this.state = "HALF_OPEN";
        this.halfOpenInFlight = false;
        return true;
      }
      return false;
    }
    if (this.state === "HALF_OPEN") {
      if (this.halfOpenInFlight) return false;
      this.halfOpenInFlight = true;
      return true;
    }
    return true; // CLOSED
  }

  onSuccess() {
    this.state = "CLOSED";
    this.failCount = 0;
    this.windowStart = 0;
    this.openUntil = 0;
    this.halfOpenInFlight = false;
  }

  onFailure(now = Date.now()) {
    if (this.windowStart === 0 || now - this.windowStart > this.windowMs) {
      this.windowStart = now;
      this.failCount = 0;
    }

    this.failCount += 1;

    if (this.state === "HALF_OPEN") {
      this.state = "OPEN";
      this.openUntil = now + this.openMs;
      this.halfOpenInFlight = false;
      return;
    }

    if (this.failCount >= this.failThreshold) {
      this.state = "OPEN";
      this.openUntil = now + this.openMs;
    }

    this.halfOpenInFlight = false;
  }
}

export class DhanRest {
  constructor({ clientId, accessToken, baseUrl = "https://api.dhan.co" } = {}) {
    this.clientId = clientId;
    this.accessToken = accessToken;
    this.baseUrl = baseUrl.replace(/\/$/, "");

    // One breaker per endpoint name.
    this.breakers = new Map();

    // Defaults; can be tuned via env.
    this.retry = {
      attempts: Number(process.env.REST_RETRY_ATTEMPTS || 4),
      baseDelayMs: Number(process.env.REST_RETRY_BASE_MS || 250),
      maxDelayMs: Number(process.env.REST_RETRY_MAX_MS || 5000)
    };
    this.breakerCfg = {
      failThreshold: Number(process.env.REST_CB_FAILS || 5),
      windowMs: Number(process.env.REST_CB_WINDOW_MS || 60_000),
      openMs: Number(process.env.REST_CB_OPEN_MS || 120_000)
    };
  }

  _breaker(key) {
    if (!this.breakers.has(key)) {
      this.breakers.set(key, new CircuitBreaker(this.breakerCfg));
    }
    return this.breakers.get(key);
  }

  /**
   * Internal request handler that supports different response parsers (JSON, Text, etc)
   */
  async _request(breakerKey, method, path, bodyObj, { suppressFailureStatuses = [] } = {}, parser = (res) => res.json()) {
    const b = this._breaker(breakerKey);
    const now = Date.now();
    if (!b.canRequest(now)) {
      const err = new Error(`Circuit OPEN for ${breakerKey}`);
      err.code = "CIRCUIT_OPEN";
      err.breakerKey = breakerKey;
      throw err;
    }

    const url = `${this.baseUrl}${path}`;
    const headers = {
      "Content-Type": "application/json",
      "client-id": this.clientId,
      "access-token": this.accessToken
    };

    const timeoutMs = Number(process.env.REST_TIMEOUT_MS || 10000);
    const maxAttempts = Math.max(1, this.retry.attempts | 0);
    let attempt = 0;
    let lastErr = null;

    while (attempt < maxAttempts) {
      attempt++;
      try {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), timeoutMs);
        let res;
        try {
          res = await fetch(url, {
            method,
            headers,
            body: bodyObj ? JSON.stringify(bodyObj) : undefined,
            signal: controller.signal
          });
        } finally {
          clearTimeout(timeout);
        }

        if (!res.ok) {
          const status = res.status;
          const text = await res.text().catch(() => "");

          if (isTransientStatus(status) && attempt < maxAttempts) {
            const ra = parseRetryAfterMs(res);
            const base = Math.min(this.retry.maxDelayMs, this.retry.baseDelayMs * 2 ** (attempt - 1));
            await sleep(jitter(ra ?? base));
            continue;
          }

          const err = new Error(`HTTP ${status} ${path}: ${text.slice(0, 200)}`);
          err.status = status;
          err.body = text;
          if (suppressFailureStatuses.includes(status)) {
            err.suppressBreaker = true;
          }
          throw err;
        }

        // Use the provided parser (defaults to .json(), but can be .text())
        const result = await parser(res);
        b.onSuccess();
        return result;
      } catch (e) {
        lastErr = e;
        const suppressBreaker = Boolean(e?.suppressBreaker);

        // network errors can be transient
        const isTransient = !e?.status;
        if (isTransient && attempt < maxAttempts) {
          const base = Math.min(this.retry.maxDelayMs, this.retry.baseDelayMs * 2 ** (attempt - 1));
          await sleep(jitter(base));
          continue;
        }

        if (!suppressBreaker) {
          b.onFailure();
        }
        // HALF_OPEN inFlight flag reset handled in breaker
        throw lastErr;
      }
    }

    if (!lastErr?.suppressBreaker) {
      b.onFailure();
    }
    throw lastErr || new Error("Unknown REST error");
  }

  // Wrapper for standard JSON requests
  _requestJson(breakerKey, method, path, bodyObj, options) {
    return this._request(breakerKey, method, path, bodyObj, options, (res) => res.json());
  }

  // ----- Public API -----
  async expiryList({ UnderlyingScrip, UnderlyingSeg } = {}) {
    if (!Number.isFinite(Number(UnderlyingScrip)) || !UnderlyingSeg) {
      throw new Error("Missing required UnderlyingScrip/UnderlyingSeg for expiryList");
    }
    const body = { UnderlyingScrip, UnderlyingSeg };
    const envPaths = process.env.DHAN_EXPIRY_PATHS;
    const paths = envPaths
      ? envPaths.split(",").map((entry) => entry.trim()).filter(Boolean)
      : ["/v2/optionchain/expirylist"];

    let lastErr = null;
    for (const path of paths) {
      try {
        return await this._requestJson("expiryList", "POST", path, body, {
          suppressFailureStatuses: [404]
        });
      } catch (err) {
        if (err?.status === 404) {
          lastErr = err;
          continue;
        }
        throw err;
      }
    }

    throw lastErr || new Error("No expiry endpoint responded");
  }

  optionChain({ UnderlyingScrip, UnderlyingSeg, Expiry } = {}) {
    return this._requestJson(
      "optionChain",
      "POST",
      "/v2/optionchain",
      { UnderlyingScrip, UnderlyingSeg, Expiry }
    );
  }

  /**
   * Fetch Scrip Master (returns CSV text)
   * We pass a parser function to use .text() instead of .json()
   */
  getInstruments(exchangeSegment) {
    if (!exchangeSegment) {
      throw new Error("Missing exchangeSegment");
    }
    return this._request(
      "getInstruments", 
      "GET", 
      `/v2/instrument/${exchangeSegment}`, 
      null, 
      {}, 
      (res) => res.text() // <--- Fix: Parse as text
    );
  }

  // ==================== FUND & ACCOUNT ENDPOINTS ====================

  /**
   * Get fund limits and account balance
   * @returns {Promise<FundLimitDetails>}
   */
  async getFundLimit() {
    return this._requestJson("fundLimit", "GET", "/fundlimit");
  }

  // ==================== HOLDINGS & POSITIONS ====================

  /**
   * Get all holdings (delivered stocks)
   * @returns {Promise<HoldingsDetail[]>}
   */
  async getHoldings() {
    return this._requestJson("holdings", "GET", "/holdings");
  }

  /**
   * Get all positions (open positions including F&O)
   * @returns {Promise<PositionDetail[]>}
   */
  async getPositions() {
    return this._requestJson("positions", "GET", "/positions");
  }

  /**
   * Convert position between INTRADAY and DELIVERY
   * @param {ConvertPositionRequest} conversionRequest
   * @returns {Promise<OrderResponse>}
   */
  async convertPosition(conversionRequest) {
    if (!conversionRequest.securityId) {
      throw new Error("securityId is required for position conversion");
    }
    if (!Number.isFinite(conversionRequest.convertQty) || conversionRequest.convertQty <= 0) {
      throw new Error("convertQty must be a positive number");
    }
    if (!conversionRequest.fromProductType || !conversionRequest.toProductType) {
      throw new Error("fromProductType and toProductType are required");
    }
    if (conversionRequest.fromProductType === conversionRequest.toProductType) {
      throw new Error("fromProductType and toProductType must be different");
    }

    return this._requestJson("convertPosition", "POST", "/positions/convert", conversionRequest);
  }

  // ==================== ORDER MANAGEMENT ====================

  /**
   * Place a new order
   * @param {OrderRequest} orderDetail - Order parameters
   * @returns {Promise<OrderResponse>}
   */
  async placeOrder(orderDetail) {
    // Basic validation
    if (!orderDetail.securityId) {
      throw new Error("securityId is required");
    }
    if (!orderDetail.transactionType) {
      throw new Error("transactionType is required (BUY/SELL)");
    }
    if (!Number.isFinite(orderDetail.quantity) || orderDetail.quantity <= 0) {
      throw new Error("quantity must be a positive number");
    }
    if (orderDetail.orderType === "LIMIT" && !Number.isFinite(orderDetail.price)) {
      throw new Error("price is required for LIMIT orders");
    }
    if ((orderDetail.orderType === "STOP_LOSS" || orderDetail.orderType === "STOP_LOSS_MARKET") 
        && !Number.isFinite(orderDetail.triggerPrice)) {
      throw new Error("triggerPrice is required for STOP_LOSS orders");
    }

    return this._requestJson("placeOrder", "POST", "/orders", orderDetail);
  }

  /**
   * Modify an existing pending order
   * @param {string|number} orderId - Order ID to modify
   * @param {OrderRequest} orderDetail - Modified order parameters
   * @returns {Promise<OrderResponse>}
   */
  async modifyOrder(orderId, orderDetail) {
    if (!orderId) {
      throw new Error("orderId is required");
    }
    return this._requestJson("modifyOrder", "PUT", `/orders/${orderId}`, orderDetail);
  }

  /**
   * Cancel a pending order
   * @param {string|number} orderId - Order ID to cancel
   * @returns {Promise<OrderResponse>}
   */
  async cancelOrder(orderId) {
    if (!orderId) {
      throw new Error("orderId is required");
    }
    return this._requestJson("cancelOrder", "DELETE", `/orders/${orderId}`);
  }

  /**
   * Place slice order (for orders exceeding freeze quantity)
   * @param {OrderRequest} orderDetail - Order parameters
   * @returns {Promise<OrderResponse>}
   */
  async placeSliceOrder(orderDetail) {
    if (!orderDetail.securityId) {
      throw new Error("securityId is required");
    }
    if (!Number.isFinite(orderDetail.quantity) || orderDetail.quantity <= 0) {
      throw new Error("quantity must be a positive number");
    }
    return this._requestJson("placeSliceOrder", "POST", "/orders/slicing", orderDetail);
  }

  /**
   * Get all orders for the day
   * @returns {Promise<OrderDetail[]>}
   */
  async getAllOrders() {
    return this._requestJson("allOrders", "GET", "/orders");
  }

  /**
   * Get order details by order ID
   * @param {string|number} orderId - Order ID
   * @returns {Promise<OrderDetail>}
   */
  async getOrderById(orderId) {
    if (!orderId) {
      throw new Error("orderId is required");
    }
    return this._requestJson("orderById", "GET", `/orders/${orderId}`);
  }

  /**
   * Get order by correlation ID (user-specified tag)
   * @param {string} correlationId - Correlation ID
   * @returns {Promise<OrderDetail>}
   */
  async getOrderByCorrelationId(correlationId) {
    if (!correlationId) {
      throw new Error("correlationId is required");
    }
    return this._requestJson("orderByCorrelation", "GET", `/orders/external/${correlationId}`);
  }

  // ==================== TRADE BOOK ====================

  /**
   * Get all trades executed today
   * @returns {Promise<OrderDetail[]>}
   */
  async getTradeBook() {
    return this._requestJson("tradeBook", "GET", "/trades");
  }

  /**
   * Get trades for a specific order
   * @param {string|number} orderId - Order ID
   * @returns {Promise<OrderDetail[]>}
   */
  async getTradesByOrderId(orderId) {
    if (!orderId) {
      throw new Error("orderId is required");
    }
    return this._requestJson("tradesByOrderId", "GET", `/trades/${orderId}`);
  }

  // ==================== HISTORICAL DATA ====================

  /**
   * Get daily historical OHLCV data
   * @param {DailyHistoricalDataRequest} request
   * @returns {Promise<HistoricalDataResponse>}
   */
  async getDailyHistoricalData(request) {
    if (!request.symbol) {
      throw new Error("symbol is required");
    }
    if (!request.exchangeSegment) {
      throw new Error("exchangeSegment is required");
    }
    if (!request.fromDate || !request.toDate) {
      throw new Error("fromDate and toDate are required (format: YYYY-MM-DD)");
    }

    return this._requestJson("historicalDaily", "POST", "/charts/historical", request);
  }

  /**
   * Get intraday minute-level OHLCV data
   * @param {IntradayHistoricalDataRequest} request
   * @returns {Promise<HistoricalDataResponse>}
   */
  async getIntradayHistoricalData(request) {
    if (!request.securityId) {
      throw new Error("securityId is required");
    }
    if (!request.exchangeSegment) {
      throw new Error("exchangeSegment is required");
    }

    return this._requestJson("historicalIntraday", "POST", "/charts/intraday", request);
  }

  // ==================== EDIS (Electronic Delivery Instruction Slip) ====================

  /**
   * Generate TPIN for EDIS
   * @returns {Promise<Object>}
   */
  async generateEdisTpin() {
    return this._requestJson("edisTpin", "GET", "/edis/tpin");
  }

  /**
   * Submit EDIS TPIN form
   * @param {EdisTpinRequest} tpinRequest
   * @returns {Promise<EdisTpinResponse>}
   */
  async submitEdisTpinForm(tpinRequest) {
    if (!tpinRequest.isin) {
      throw new Error("isin is required");
    }
    if (!Number.isFinite(tpinRequest.qty) || tpinRequest.qty <= 0) {
      throw new Error("qty must be a positive number");
    }

    return this._requestJson("edisTpinForm", "POST", "/edis/form", tpinRequest);
  }

  /**
   * Check EDIS status for ISIN
   * @returns {Promise<EdisStatusInquiryDetails>}
   */
  async getEdisStatusInquiry() {
    return this._requestJson("edisInquiry", "GET", "/edis/inquire/isin");
  }
}