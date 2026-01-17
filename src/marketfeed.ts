import {WebSocket} from 'ws';
import {Buffer} from 'buffer';
import {
  DepthLevel,
  MarketDepthResponse,
  MarketStatusResponse,
  OiDataResponse,
  PrevCloseResponse,
  QuoteResponse,
  TickerResponse
} from "./types";

const WSS_URL = 'wss://api-feed.dhan.co';

export const IDX = 0;
export const NSE = 1;
export const NSE_FNO = 2;
export const NSE_CURR = 3;
export const BSE = 4;
export const MCX = 5;
export const BSE_CURR = 7;
export const BSE_FNO = 8;

export const Ticker = 15;
export const Quote = 17;
export const Depth = 19;

const INITIAL_RETRY_INTERVAL = 5000;
const MAX_RETRY_INTERVAL = 30000;

class DhanSDKHelper {
  sdkInstance: any;

  constructor(sdkInstance: any) {
    this.sdkInstance = sdkInstance;
  }

  async onConnectionEstablished(websocket: WebSocket) {
    if (this.sdkInstance.onConnect) {
      await this.sdkInstance.onConnect(this.sdkInstance);
    }
  }

  async onMessageReceived(response: any) {
    if (this.sdkInstance.onMessage) {
      await this.sdkInstance.onMessage(this.sdkInstance, response);
    }
  }

  async onClose(websocket: WebSocket, closeStatus: any = null, closeMsg: any = null) {
    console.log(`DhanBinaryFeed: Closed (Code: ${closeStatus})`);
    websocket.close();
    this.sdkInstance.ws = null;
  }
}

export class DhanFeed {
  clientId: string;
  accessToken: string;
  instruments: any[];
  subscriptionCode: number;
  private onConnect: any;
  private onMessage: any;
  private onClose: any;
  private ws: WebSocket | null;
  private sdkHelper: DhanSDKHelper;
  private retryInterval: number;
  private retryCount: number;
  private isConnecting: boolean;

  constructor(
    clientId: string,
    accessToken: string,
    instruments: any[],
    subscriptionCode: number,
    onConnect: any = null,
    onMessage: any = null,
    onClose: any = null
  ) {
    this.clientId = clientId;
    this.accessToken = accessToken;
    this.instruments = instruments;
    this.subscriptionCode = subscriptionCode;
    this.onConnect = onConnect;
    this.onMessage = onMessage;
    this.onClose = onClose;
    this.ws = null;
    this.sdkHelper = new DhanSDKHelper(this);
    this.retryInterval = INITIAL_RETRY_INTERVAL;
    this.retryCount = 0;
    this.isConnecting = false;
  }

  padWithZeros(buffer: Buffer, length: number): Buffer {
    if (buffer.length < length) {
      const padding = Buffer.alloc(length - buffer.length, 0);
      return Buffer.concat([buffer, padding]);
    }
    return buffer;
  }

  async authorize(): Promise<void> {
    try {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
        throw new Error('WebSocket is not open');
      }

      console.log('DhanBinaryFeed: Authorizing your token...');
      
      let apiAccessToken = Buffer.from(this.accessToken, 'utf-8');
      apiAccessToken = this.padWithZeros(apiAccessToken, 500);

      const authenticationType = Buffer.from('2P', 'utf-8');
      const payload = Buffer.concat([apiAccessToken, authenticationType]);

      const feedRequestCode = 11;
      const messageLength = 83 + apiAccessToken.length + authenticationType.length;

      let clientIdBuffer = Buffer.from(this.clientId, 'utf-8');
      clientIdBuffer = this.padWithZeros(clientIdBuffer, 30);

      const dhanAuth = Buffer.alloc(50, 0);
      const header = Buffer.alloc(83);

      header.writeUInt8(feedRequestCode, 0);
      header.writeUInt16LE(messageLength, 1);
      clientIdBuffer.copy(header, 3, 0, 30);
      dhanAuth.copy(header, 33, 0, 50);

      const authorizationPacket = Buffer.concat([header, payload]);

      await new Promise<void>((resolve, reject) => {
        this.ws!.send(authorizationPacket, (err) => {
          if (err) reject(err);
          else resolve();
        });
      });

      console.log('DhanBinaryFeed: Authorization packet sent!');
    } catch (error) {
      console.log(`DhanBinaryFeed: Authorization failed: ${error}`);
      throw error;
    }
  }

  async connect() {
    if (this.isConnecting) {
      console.log('DhanBinaryFeed: Connection already in progress...');
      return;
    }

    if (this.accessToken === '' || this.clientId === '') {
      console.error('DhanBinaryFeed: Access Token or Client ID is missing');
      return;
    }

    this.isConnecting = true;
    console.log(`DhanBinaryFeed: Connecting to ${WSS_URL}...`);

    try {
      // Create WebSocket without any headers - Dhan doesn't use Bearer token auth
      this.ws = new WebSocket(WSS_URL);

      this.ws.on('error', (error: any) => {
        this.isConnecting = false;
        const errorMsg = error.message || error.toString();
        
        if (errorMsg.includes('400')) {
          console.log('DhanBinaryFeed: WebSocket Error: Unexpected server response: 400');
        } else {
          console.error(`DhanBinaryFeed: WebSocket Error: ${errorMsg}`);
        }
        
        this.scheduleReconnect();
      });

      this.ws.on('open', async () => {
        this.isConnecting = false;
        console.log('DhanBinaryFeed: WebSocket connection established');
        
        try {
          await this.authorize();
          console.log('DhanBinaryFeed: Authorized successfully');
          this.retryInterval = INITIAL_RETRY_INTERVAL;
          this.retryCount = 0;
          await this.sdkHelper.onConnectionEstablished(this.ws!);
        } catch (authError) {
          console.log(`DhanBinaryFeed: Authorization failed: ${authError}`);
          this.ws?.close();
          this.scheduleReconnect();
        }
      });

      this.ws.on('message', async (data: any) => {
        try {
          let response;
          const responseCode = data.readUInt8(0);

          switch (responseCode) {
            case 2:
              response = this.processTickerPacket(data);
              break;
            case 3:
              response = this.processMarketDepthPacket(data);
              break;
            case 4:
              response = this.processQuotePacket(data);
              break;
            case 5:
              response = this.processOIDataPacket(data);
              break;
            case 6:
              response = this.processPrevClosePacket(data);
              break;
            case 7:
              response = this.processMarketStatusPacket(data);
              break;
            case 50:
              this.processServerDisConnectionPacket(data);
              break;
            default:
              console.warn(`DhanBinaryFeed: Unknown response code: ${responseCode}`);
              response = null;
          }

          if (response) {
            await this.sdkHelper.onMessageReceived(response);
          }
        } catch (msgError) {
          console.error(`DhanBinaryFeed: Error processing message: ${msgError}`);
        }
      });

      this.ws.on('close', async (code, reason) => {
        this.isConnecting = false;
        console.log(`DhanBinaryFeed: Closed (Code: ${code})`);
        await this.sdkHelper.onClose(this.ws!, code, reason?.toString());
        this.scheduleReconnect();
      });
    } catch (error) {
      this.isConnecting = false;
      console.error(`DhanBinaryFeed: Connection failed: ${error}`);
      this.scheduleReconnect();
    }
  }

  private scheduleReconnect() {
    this.retryCount++;
    const delay = Math.min(
      this.retryInterval * Math.pow(1.5, this.retryCount - 1),
      MAX_RETRY_INTERVAL
    );
    
    console.log(`DhanBinaryFeed: Reconnecting in ${Math.floor(delay / 1000)} seconds...`);
    setTimeout(() => {
      console.log('DhanBinaryFeed: Reconnecting...');
      this.connect();
    }, delay);
  }

  async close() {
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
  }

  private async send(payload: any) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      await new Promise<void>((resolve, reject) => {
        this.ws!.send(payload, (err) => {
          if (err) reject(err);
          else resolve();
        });
      });
    }
  }

  private createHeader(feedRequestCode: number, messageLength: number, clientId: string) {
    const header = Buffer.alloc(83);
    header.writeUInt8(feedRequestCode, 0);
    header.writeUInt16LE(messageLength, 1);
    header.write(clientId, 3, 30, 'utf-8');
    return header;
  }

  private async subscribeSymbols(feedRequestCode: number, symbols: any[]) {
    const uniqueSymbolsSet = new Set(this.instruments);
    symbols.forEach(symbol => uniqueSymbolsSet.add(symbol));
    this.instruments = Array.from(uniqueSymbolsSet);

    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      const packet = this.createSubscriptionPacket(symbols, feedRequestCode, true);
      await this.send(packet);
    }
  }

  async subscribe(feedRequestCode: number, symbols: any[]) {
    const partitions = Math.ceil(symbols.length / 100);
    for (let i = 0; i < partitions; i++) {
      const start = i * 100;
      const end = Math.min((i + 1) * 100, symbols.length);
      const symbolBatch = symbols.slice(start, end);
      await this.subscribeSymbols(feedRequestCode, symbolBatch);
    }
  }

  private createSubscriptionPacket(
    instruments: [number, string][],
    feedRequestCode: number,
    status: boolean
  ): Buffer {
    const numInstruments = instruments.length;
    const actualFeedRequestCode = status ? this.subscriptionCode : this.subscriptionCode + 1;
    const header = this.createHeader(
      actualFeedRequestCode,
      83 + 4 + numInstruments * 21,
      this.clientId
    );

    const numInstrumentsBytes = Buffer.alloc(4);
    numInstrumentsBytes.writeInt32LE(numInstruments, 0);

    let instrumentInfo = Buffer.alloc(0);
    instruments.forEach(([exchangeSegment, securityId]) => {
      const segmentBuffer = Buffer.alloc(1);
      segmentBuffer.writeUInt8(exchangeSegment, 0);

      const securityIdBuffer = Buffer.alloc(20);
      securityIdBuffer.write(securityId, 0, 'utf-8');

      instrumentInfo = Buffer.concat([instrumentInfo, segmentBuffer, securityIdBuffer]);
    });

    const padding = Buffer.alloc((100 - numInstruments) * 21);
    instrumentInfo = Buffer.concat([instrumentInfo, padding]);

    const subscriptionPacket = Buffer.concat([header, numInstrumentsBytes, instrumentInfo]);
    return subscriptionPacket;
  }

  async unsubscribe(feedRequestCode: number, symbols: any) {
    this.instruments = this.instruments.filter(
      instrument =>
        !symbols.some(
          symbol =>
            symbol[0] === instrument[0] && symbol[1] === instrument[1]
        )
    );

    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      console.log('DhanBinaryFeed: Unsubscribing from:', symbols);
      const unsubscribePacket = this.createUnsubscribePacket(feedRequestCode, symbols);
      await this.send(unsubscribePacket);
      console.log('DhanBinaryFeed: Remaining subscribed instruments:', this.instruments);
    }
  }

  private createUnsubscribePacket(
    feedRequestCode: number,
    instruments: [number, string][]
  ): Buffer {
    const numInstruments = instruments.length;
    const unsubscribeCode = feedRequestCode + 1;
    const header = this.createHeader(
      unsubscribeCode,
      83 + 4 + numInstruments * 21,
      this.clientId
    );

    const numInstrumentsBytes = Buffer.alloc(4);
    numInstrumentsBytes.writeInt32LE(numInstruments, 0);

    let instrumentInfo = Buffer.alloc(0);
    instruments.forEach(([exchangeSegment, securityId]) => {
      const segmentBuffer = Buffer.alloc(1);
      segmentBuffer.writeUInt8(exchangeSegment, 0);

      const securityIdBuffer = Buffer.alloc(20);
      securityIdBuffer.write(securityId, 0, 'utf-8');

      instrumentInfo = Buffer.concat([instrumentInfo, segmentBuffer, securityIdBuffer]);
    });

    const padding = Buffer.alloc((100 - numInstruments) * 21);
    instrumentInfo = Buffer.concat([instrumentInfo, padding]);

    return Buffer.concat([header, numInstrumentsBytes, instrumentInfo]);
  }

  private processTickerPacket(data: Buffer): TickerResponse {
    if (data.length >= 16) {
      const responseCode = data.readUInt8(0);
      const exchangeSegment = data.readUInt8(1);
      const securityId = data.readUInt32LE(4);
      const ltp = data.readFloatLE(8);
      const ltt = data.readUInt32LE(12);

      const tickerResponse: TickerResponse = new TickerResponse(
        'Ticker Packet',
        responseCode,
        exchangeSegment,
        securityId,
        Number(ltp.toFixed(2)),
        new Date(ltt * 1000).toISOString()
      );

      return tickerResponse;
    }
  }

  private processPrevClosePacket(data: Buffer): PrevCloseResponse {
    if (data.length >= 16) {
      const responseCode = data.readUInt8(0);
      const exchangeSegment = data.readUInt8(1);
      const securityId = data.readUInt32LE(4);
      const prevClosePrice = data.readFloatLE(8);
      const prevOpenInterest = data.readUInt32LE(12);

      const prevCloseResponse: PrevCloseResponse = new PrevCloseResponse(
        'Prev Close Packet',
        responseCode,
        exchangeSegment,
        securityId,
        Number(prevClosePrice.toFixed(2)),
        prevOpenInterest
      );

      return prevCloseResponse;
    }
  }

  private processMarketStatusPacket(data: Buffer): MarketStatusResponse {
    if (data.length >= 1) {
      const responseCode = data.readUInt8(0);
      const status = responseCode === 7 ? 'Market Open' : 'Market Close';

      const marketStatusResponse: MarketStatusResponse = new MarketStatusResponse(
        'Market Status Packet',
        responseCode,
        status
      );

      return marketStatusResponse;
    }
  }

  private processQuotePacket(data: Buffer): QuoteResponse {
    if (data.length >= 50) {
      const quoteResponse: QuoteResponse = new QuoteResponse(
        'Quote Packet',
        data.readUInt8(0),
        data.readUInt32LE(4),
        data.readFloatLE(8),
        data.readUInt16LE(12),
        new Date(data.readUInt32LE(14) * 1000).toISOString(),
        data.readFloatLE(18),
        data.readUInt32LE(22),
        data.readUInt32LE(26),
        data.readUInt32LE(30),
        data.readFloatLE(34),
        data.readFloatLE(38),
        data.readFloatLE(42),
        data.readFloatLE(46)
      );

      return quoteResponse;
    }
  }

  private processOIDataPacket(data: Buffer): OiDataResponse {
    if (data.length >= 12) {
      const oiData: OiDataResponse = new OiDataResponse(
        'OI Data Packet',
        data.readUInt8(0),
        data.readUInt8(1),
        data.readUInt32LE(4),
        data.readUInt32LE(8)
      );

      return oiData;
    }
  }

  private processMarketDepthPacket(data: Buffer): MarketDepthResponse {
    const headerLength = 13;
    const depthLevelSize = 20;
    const maxDepthLevels = 5;

    if (data.length < headerLength) {
      console.warn('Market Depth packet data is too short for header');
      return;
    }

    const result: MarketDepthResponse = new MarketDepthResponse(
      'Market Depth Packet',
      data.readUInt8(0),
      data.readFloatLE(8),
      []
    );

    for (let i = 0; i < 5; i++) {
      let offset = headerLength + i * depthLevelSize;
      offset = offset - 1;

      if (offset + depthLevelSize > data.length) break;

      const depthLevel: DepthLevel = new DepthLevel(
        data.readInt16LE(offset + 8),
        data.readInt32LE(offset),
        data.readFloatLE(offset + 12),
        data.readFloatLE(offset + 16),
        data.readInt32LE(offset + 4),
        data.readInt16LE(offset + 10)
      );

      result.depthLevels.push(depthLevel);
    }

    if (data.length < headerLength + maxDepthLevels * depthLevelSize) {
      console.warn(
        `Market Depth packet data is shorter than expected. Expected at least ${
          headerLength + maxDepthLevels * depthLevelSize
        } bytes, received ${data.length} bytes.`
      );
    }

    return result;
  }

  private processServerDisConnectionPacket(data: Buffer) {
    const errorCode = data.readUInt16LE(8);

    switch (errorCode) {
      case 805:
        console.log(
          'DhanBinaryFeed: Connection limit exceeded, Please close existing connection to create new connection'
        );
        break;
      case 806:
        console.log(
          'DhanBinaryFeed: Data APIs not subscribed, Please subscribe to continue using Market Feed APIs'
        );
        break;
      case 807:
        console.log(
          'DhanBinaryFeed: Access token is expired, Please generate new access token'
        );
        break;
      case 808:
        console.log(
          'DhanBinaryFeed: Authentication Failed - Check Client ID and Access Token'
        );
        break;
      case 809:
        console.log(
          'DhanBinaryFeed: Access token is invalid or not found, Please generate new access token'
        );
        break;
      default:
        console.log(
          `DhanBinaryFeed: Disconnected with error code: ${errorCode}`
        );
    }

    this.close();
  }
}
