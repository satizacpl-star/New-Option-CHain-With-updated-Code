import WebSocket from 'ws';
import { Buffer } from 'buffer';

/*
 * DhanBinaryFeed - Final Fix
 * 1. FIXES 400 ERROR: Adds 'Authorization' header to WebSocket handshake.
 * 2. FIXES DISCONNECTS: Implements the specific "Hybrid" binary protocol found in marketfeed.ts
 * (Auth uses V1 Header, Subscription uses V2 Header).
 */

const WSS_URL = 'wss://api-feed.dhan.co';
const RETRY_INTERVAL = 5000;

// --- Constants ---
export const TICKER = 15;
export const QUOTE = 17;
export const DEPTH = 19;

// Aliases for Poller compatibility
export const Ticker = TICKER;
export const Quote = QUOTE;
export const Depth = DEPTH;

// Exchange Segments
export const IDX = 0;
export const NSE_EQ = 1;
export const NSE_FNO = 2;
export const NSE_CURR = 3;
export const BSE_EQ = 4;
export const MCX = 5;
export const BSE_CURR = 7;
export const BSE_FNO = 8;

// --- Response Models ---
class OiDataResponse {
    constructor(type, responseCode, exchangeSegment, securityId, openInterest) {
        this.type = type;
        this.responseCode = responseCode;
        this.exchangeSegment = exchangeSegment;
        this.securityId = securityId;
        this.openInterest = openInterest;
    }
}

class MarketDepthResponse {
    constructor(type, responseCode, ltp, depthLevels) {
        this.type = type;
        this.responseCode = responseCode;
        this.ltp = ltp;
        this.depthLevels = depthLevels;
    }
}

class TickerResponse {
    constructor(type, responseCode, exchangeSegment, securityId, ltp, ltt) {
        this.type = type;
        this.responseCode = responseCode;
        this.exchangeSegment = exchangeSegment;
        this.securityId = securityId;
        this.ltp = ltp;
        this.ltt = ltt;
    }
}

export class DhanBinaryFeed {
    constructor(clientId, accessToken, instruments = [], subscriptionCode = Quote, onConnect = null, onMessage = null, onClose = null) {
        this.clientId = clientId;
        this.accessToken = accessToken;
        this.instruments = instruments;
        this.subscriptionCode = subscriptionCode;
        this.onConnect = onConnect;
        this.onMessage = onMessage;
        this.onCloseCallback = onClose;
        this.ws = null;
        this.reconnectTimer = null;
    }

    async connect() {
        if (!this.accessToken || !this.clientId) {
            console.error('DhanBinaryFeed: Missing Access Token or Client ID');
            return;
        }

        console.log('DhanBinaryFeed: Connecting to', WSS_URL);
        
        // FIX: The server requires the Bearer token in the Upgrade Headers
        this.ws = new WebSocket(WSS_URL, {
            headers: {
                'Authorization': `Bearer ${this.accessToken}`
            }
        });

        this.ws.on('open', async () => {
            console.log('DhanBinaryFeed: Socket Open. Sending Auth...');
            await this.authorize();
        });

        this.ws.on('message', (data) => {
            if (Buffer.isBuffer(data)) {
                const packet = this.parsePacket(data);
                if (packet && this.onMessage) this.onMessage(packet);
            }
        });

        this.ws.on('error', (error) => {
            console.error('DhanBinaryFeed: WebSocket error:', error.message);
        });

        this.ws.on('close', (code, reason) => {
            console.log(`DhanBinaryFeed: Closed (Code: ${code})`);
            if (this.onCloseCallback) this.onCloseCallback(code, reason);
            this.scheduleReconnect();
        });
    }

    scheduleReconnect() {
        if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
        this.reconnectTimer = setTimeout(() => {
            console.log(`DhanBinaryFeed: Reconnecting...`);
            this.connect();
        }, RETRY_INTERVAL);
    }

    async close() {
        if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
        if (this.ws) {
            this.ws.removeAllListeners();
            this.ws.close();
        }
    }

    /**
     * AUTHORIZATION (Header Format V1)
     * 1-byte Code, 2-byte Length, ClientID at Offset 3
     */
    async authorize() {
        try {
            // 1. Payload
            let apiAccessToken = Buffer.from(this.accessToken, 'utf-8');
            apiAccessToken = this.padWithZeros(apiAccessToken, 500);
            const authenticationType = Buffer.from("2P", 'utf-8');
            const payload = Buffer.concat([apiAccessToken, authenticationType]);

            // 2. Header (V1 Format - Strictly matching marketfeed.ts authorize method)
            const feedRequestCode = 11;
            const messageLength = 83 + payload.length;
            
            const header = Buffer.alloc(83);
            header.writeUInt8(feedRequestCode, 0);      // Offset 0: 1 Byte Code
            header.writeUInt16LE(messageLength, 1);     // Offset 1: 2 Byte Length
            
            let clientIdBuffer = Buffer.from(this.clientId, 'utf-8');
            clientIdBuffer = this.padWithZeros(clientIdBuffer, 30);
            clientIdBuffer.copy(header, 3, 0, 30);      // Offset 3: Client ID

            const dhanAuth = Buffer.alloc(50, 0);
            dhanAuth.copy(header, 33, 0, 50);

            // 3. Send
            const packet = Buffer.concat([header, payload]);
            this.ws.send(packet);
            console.log("DhanBinaryFeed: Auth Packet Sent (Size: " + packet.length + ")");

            if (this.onConnect) this.onConnect(this);

        } catch (error) {
            console.error(`DhanBinaryFeed: Auth Failed: ${error}`);
        }
    }

    /**
     * SUBSCRIPTION (Header Format V2)
     * 2-byte Code, 4-byte Length, ClientID at Offset 6
     */
    async subscribe(code, instruments) {
        if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
        
        // Dedupe
        const unique = new Map();
        instruments.forEach(i => {
            const seg = Array.isArray(i) ? i[0] : i.exchangeSegment;
            const id = Array.isArray(i) ? i[1] : i.securityId;
            if(seg && id) unique.set(`${seg}:${id}`, { exchangeSegment: seg, securityId: id });
        });
        const finalInstruments = Array.from(unique.values());

        // Batching
        const batchSize = 100;
        for (let i = 0; i < finalInstruments.length; i += batchSize) {
            const batch = finalInstruments.slice(i, i + batchSize);
            const packet = this.createSubscriptionPacket(code, batch, true);
            this.ws.send(packet);
            console.log(`DhanBinaryFeed: Subscribed to ${batch.length} instruments (Code ${code})`);
        }
    }

    createSubscriptionPacket(code, instruments, isSubscribe) {
        const actualCode = isSubscribe ? code : code + 1;
        const numInstruments = instruments.length;
        
        // Header (V2 Format - Strictly matching marketfeed.ts createHeader method)
        const header = Buffer.alloc(83);
        header.writeInt16LE(actualCode, 0); // Offset 0: 2 Byte Code
        
        // Size = Header(83) + Count(4) + Instruments(N*21) + Padding(M*21)
        const totalSize = 83 + 4 + (100 * 21); // Always pad to 100 instruments
        header.writeInt32LE(totalSize, 2);  // Offset 2: 4 Byte Length
        
        header.write(this.clientId, 6, 'utf-8'); // Offset 6: Client ID

        // Count
        const countBuffer = Buffer.alloc(4);
        countBuffer.writeInt32LE(numInstruments, 0);

        // Instruments
        let instBuffer = Buffer.alloc(0);
        instruments.forEach(inst => {
            const row = Buffer.alloc(21);
            row.writeUInt8(inst.exchangeSegment, 0);
            row.write(String(inst.securityId), 1, 'utf-8'); // ID starts at offset 1 inside the 21 bytes
            instBuffer = Buffer.concat([instBuffer, row]);
        });
        
        // Padding (fill up to 100)
        const paddingCount = 100 - numInstruments;
        const padding = Buffer.alloc(paddingCount * 21);
        
        return Buffer.concat([header, countBuffer, instBuffer, padding]);
    }

    padWithZeros(buffer, length) {
        if (buffer.length >= length) return buffer.slice(0, length);
        const padding = Buffer.alloc(length - buffer.length, 0);
        return Buffer.concat([buffer, padding]);
    }

    parsePacket(data) {
        if (data.length < 1) return null;
        const code = data.readUInt8(0);
        
        switch (code) {
            case 2: return this.processTickerPacket(data);
            case 3: return this.processMarketDepthPacket(data);
            case 5: return this.processOIDataPacket(data);
            case 50: return this.processDisconnect(data);
            default: return null;
        }
    }

    processOIDataPacket(data) {
        if (data.length < 12) return null;
        return new OiDataResponse(
            'OI Data Packet',
            data.readUInt8(0),
            data.readUInt8(1),
            data.readUInt32LE(4),
            data.readUInt32LE(8)
        );
    }

    processTickerPacket(data) {
        if (data.length < 16) return null;
        return new TickerResponse(
            'Ticker Packet',
            data.readUInt8(0),
            data.readUInt8(1),
            data.readUInt32LE(4),
            parseFloat(data.readFloatLE(8).toFixed(2)),
            new Date(data.readUInt32LE(12) * 1000).toISOString()
        );
    }

    processMarketDepthPacket(data) {
        // marketfeed.ts specific parsing logic
        const headerLength = 13;
        const depthLevelSize = 20;
        
        if (data.length < headerLength) return null;

        const ltp = data.readFloatLE(8);
        const levels = []; 
        
        for (let i = 0; i < 5; i++) {
            let offset = headerLength + i * depthLevelSize;
            offset = offset - 1; // Logic from marketfeed.ts

            if (offset + depthLevelSize > data.length) break;
            
            levels.push({
                bidPrice: data.readFloatLE(offset + 12),
                askPrice: data.readFloatLE(offset + 16),
                bidQty: data.readInt32LE(offset),
                askQty: data.readInt32LE(offset + 4),
                bidOrders: data.readInt16LE(offset + 8),
                askOrders: data.readInt16LE(offset + 10)
            });
        }
        
        return new MarketDepthResponse('Market Depth Packet', data.readUInt8(0), ltp, levels);
    }

    processDisconnect(data) {
        const code = data.length > 10 ? data.readUInt16LE(8) : 0;
        console.warn(`DhanBinaryFeed: Server Disconnect Code ${code}`);
        this.close();
    }
}