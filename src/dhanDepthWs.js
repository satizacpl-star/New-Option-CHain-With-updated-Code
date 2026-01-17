import WebSocket from "ws";

const URL_20_DEPTH = "wss://depth-api-feed.dhan.co/twentydepth?token=eyxxxxx&clientId=100xxxxxxx&authType=2";
const URL_200_DEPTH = "wss://full-depth-api.dhan.co/twohundreddepth?token=eyxxxxx&clientId=100xxxxxxx&authType=2";

const HEADER_SIZE = 12;
const LEVEL_SIZE = 16;
const ALT_LEVEL_SIZE = 12;
const PACKET_TYPE_BID = 41;
const PACKET_TYPE_ASK = 51;

export class DhanDepthWorker {
  constructor({ token, clientId, level = 20, reconnectDelayMs = 3000, heartbeatMs = 15000, logger = console }) {
    if (!token || !clientId) throw new Error("Missing Dhan token/clientId");
    if (![20, 200].includes(level)) throw new Error("Depth level must be 20 or 200");
    this.token = token;
    this.clientId = clientId;
    this.level = level;
    this.url = level === 200 ? URL_200_DEPTH : URL_20_DEPTH;
    this.reconnectDelayMs = reconnectDelayMs;
    this.heartbeatMs = heartbeatMs;
    this.logger = logger;
    this.ws = null;
    this.isConnected = false;
    this.shouldReconnect = true;
    this.activeSubscription = null;
    this.onData = null;
    this.lastPong = null;
    this.heartbeatTimer = null;
    this.reconnectTimer = null;
    this.parseFailures = 0;
  }

  connect() {
    this.shouldReconnect = true;
    this.cleanupSocket();

    // AUTH FIX: Credentials in Query Params
    const query = `token=${encodeURIComponent(this.token)}&clientId=${encodeURIComponent(this.clientId)}&authType=2`;
    const wsUrl = `${this.url}?${query}`;

    this.logger.info(`[Depth] Connecting to Dhan Level ${this.level} WS...`);
    this.ws = new WebSocket(wsUrl);

    this.ws.on("open", () => {
      this.logger.info("[Depth] Connected.");
      this.isConnected = true;
      this.lastPong = Date.now();
      this.startHeartbeat();
      if (this.activeSubscription) {
        this.subscribe(this.activeSubscription);
      }
    });

    this.ws.on("message", (data, isBinary) => {
      // DEBUG: Log every incoming message size
      if (isBinary) {
        // this.logger.info(`[Depth] Received Binary: ${data.length} bytes`);
      } else {
        const text = data.toString();
        this.logger.info(`[Depth] Received Text: ${text}`);
      }

      if (!isBinary) {
        this.handleTextMessage(data);
        return;
      }
      const buffer = this.toBuffer(data);
      if (buffer) this.parseBinaryMessage(buffer);
    });

    this.ws.on("pong", () => {
      // this.logger.info("[Depth] Pong received");
      this.lastPong = Date.now();
    });

    this.ws.on("close", (code, reason) => {
      this.logger.warn(`[Depth] Disconnected. Code: ${code}, Reason: ${reason}`);
      this.isConnected = false;
      this.stopHeartbeat();
      if (this.shouldReconnect) {
        this.reconnectTimer = setTimeout(() => this.connect(), this.reconnectDelayMs);
      }
    });

    this.ws.on("error", (err) => {
      this.logger.error("[Depth] Error:", err?.message || err);
    });
  }

  disconnect() {
    this.shouldReconnect = false;
    this.cleanupSocket();
  }

  cleanupSocket() {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.stopHeartbeat();
    if (this.ws) {
      try {
        this.ws.terminate();
      } catch {
        // ignore
      }
    }
    this.ws = null;
    this.isConnected = false;
  }

  startHeartbeat() {
    this.stopHeartbeat();
    this.heartbeatTimer = setInterval(() => {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
      const sincePong = this.lastPong ? Date.now() - this.lastPong : 0;
      if (sincePong > this.heartbeatMs * 2) {
        this.logger.warn("[Depth] Heartbeat timeout. Terminating socket.");
        this.ws.terminate();
        return;
      }
      try {
        this.ws.ping();
      } catch {
        this.ws.terminate();
      }
    }, this.heartbeatMs);
  }

  stopHeartbeat() {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  subscribe({ exchangeSegment, securityId }) {
    if (!exchangeSegment || !securityId) {
      throw new Error("Missing exchangeSegment or securityId");
    }
    this.activeSubscription = { exchangeSegment, securityId };
    if (!this.isConnected || !this.ws || this.ws.readyState !== WebSocket.OPEN) return;

    const request = {
      RequestCode: 23,
      InstrumentCount: 1,
      InstrumentList: [
        {
          ExchangeSegment: exchangeSegment,
          SecurityId: String(securityId)
        }
      ]
    };

    this.logger.info("[Depth] Subscribing:", request);
    this.ws.send(JSON.stringify(request));
  }

  handleTextMessage(data) {
    if (!data) return;
    try {
      const text = typeof data === "string" ? data : data.toString("utf8");
      const parsed = JSON.parse(text);
      if (parsed?.error) {
        this.logger.error("[Depth] Error response:", parsed.error);
      } else if (parsed?.status) {
        this.logger.info("[Depth] Status:", parsed.status);
      }
    } catch {
      const text = typeof data === "string" ? data : data.toString("utf8");
      if (text && text.trim()) {
        this.logger.info("[Depth] Message:", text.trim());
      }
    }
  }

  toBuffer(data) {
    if (!data) return null;
    if (Buffer.isBuffer(data)) return data;
    if (data instanceof ArrayBuffer) return Buffer.from(new Uint8Array(data));
    if (ArrayBuffer.isView(data)) {
      return Buffer.from(data.buffer, data.byteOffset, data.byteLength);
    }
    return null;
  }

  resolveFrame(buffer, offset) {
    const remaining = buffer.length - offset;
    if (remaining < HEADER_SIZE) return null;
    const rawLe = buffer.readUInt16LE(offset);
    const rawBe = buffer.readUInt16BE(offset);
    const candidates = new Set([rawLe, rawLe + 2, rawBe, rawBe + 2]);
    const responseOffsets = [offset + 2, offset + 3];
    for (const totalLen of candidates) {
      if (totalLen < HEADER_SIZE || totalLen > remaining) continue;
      for (const headerSize of [HEADER_SIZE, HEADER_SIZE + 4]) {
        if (totalLen < headerSize) continue;
        for (const responsePos of responseOffsets) {
          if (responsePos >= offset + totalLen) continue;
          const responseCode = buffer.readUInt8(responsePos);
          if (responseCode === PACKET_TYPE_BID || responseCode === PACKET_TYPE_ASK) {
            return { totalLen, headerSize, responsePos };
          }
        }
      }
    }
    return null;
  }

  parseBinaryMessage(buffer) {
    let offset = 0;
    while (offset + HEADER_SIZE <= buffer.length) {
      const frame = this.resolveFrame(buffer, offset);
      if (!frame) {
        this.parseFailures += 1;
        if (this.parseFailures <= 5) {
          this.logger.warn(`[Depth] Unable to parse depth frame. Buffer len: ${buffer.length}, Offset: ${offset}`);
        }
        break;
      }
      this.parseFailures = 0;

      const { totalLen, headerSize, responsePos } = frame;
      const responseCode = buffer.readUInt8(responsePos);
      const securityIdOffset = responsePos + 2;
      const securityId = buffer.readInt32LE(securityIdOffset);
      const payloadLength = totalLen - headerSize;

      if (payloadLength <= 0) {
        offset += totalLen;
        continue;
      }

      const isBid = responseCode === PACKET_TYPE_BID;
      const isAsk = responseCode === PACKET_TYPE_ASK;

      if (isBid || isAsk) {
        // BINARY PARSER FIX: Check for 12-byte alignment first
        const levelSize = payloadLength % ALT_LEVEL_SIZE === 0 ? ALT_LEVEL_SIZE : payloadLength % LEVEL_SIZE === 0 ? LEVEL_SIZE : LEVEL_SIZE;
        
        const availableLevels = Math.floor(payloadLength / levelSize);
        const levelCount = Math.min(this.level, availableLevels);
        
        // DEBUG: Uncomment if still having issues
        // if (levelCount === 0) console.log(`[Depth] Payload ${payloadLength} bytes produced 0 levels (size ${levelSize})`);

        if (levelCount <= 0) {
          offset += totalLen;
          continue;
        }
        const depthData = [];

        let cursor = offset + headerSize;
        for (let i = 0; i < levelCount; i += 1) {
          if (cursor + levelSize > offset + totalLen) break;
          let price = 0;
          let quantity = 0;
          let orders = 0;
          
          if (levelSize === LEVEL_SIZE) {
            price = buffer.readDoubleLE(cursor);
            quantity = buffer.readUInt32LE(cursor + 8);
            orders = buffer.readUInt32LE(cursor + 12);
          } else {
            const rawPrice = buffer.readInt32LE(cursor);
            price = rawPrice / 100;
            quantity = buffer.readUInt32LE(cursor + 4);
            orders = buffer.readUInt32LE(cursor + 8);
          }
          depthData.push({ price, quantity, orders });
          cursor += levelSize;
        }

        if (this.onData) {
          this.onData({
            type: "depth",
            side: isBid ? "bid" : "ask",
            securityId,
            data: depthData,
            ts: Date.now()
          });
        }
      }

      offset += totalLen;
    }
  }
}