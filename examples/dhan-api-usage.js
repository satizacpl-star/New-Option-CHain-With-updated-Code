/**
 * Dhan API Usage Examples
 * 
 * Production-grade examples demonstrating how to use the enhanced Dhan API integration
 * with proper error handling, validation, and best practices
 */

import dotenv from 'dotenv';
import { DhanRest } from '../src/dhanRest.js';
import {
  ExchangeSegment,
  OrderType,
  ProductType,
  TransactionType,
  Validity
} from '../src/constants/dhanConstants.js';
import {
  validateOrderParams,
  validateSecurityId,
  formatValidationErrors
} from '../src/utils/dhanValidation.js';

dotenv.config();

// ==================== SETUP ====================

const clientId = process.env.DHAN_CLIENT_ID;
const accessToken = process.env.DHAN_ACCESS_TOKEN;

if (!clientId || !accessToken) {
  console.error('ERROR: Missing DHAN_CLIENT_ID or DHAN_ACCESS_TOKEN in environment variables');
  process.exit(1);
}

const dhan = new DhanRest({ clientId, accessToken });

// ==================== EXAMPLE 1: Get Fund Limits ====================

async function getFundLimitsExample() {
  console.log('\n========== Example 1: Get Fund Limits ==========');
  
  try {
    const fundLimit = await dhan.getFundLimit();
    
    console.log('Fund Limit Details:');
    console.log(`  Client ID: ${fundLimit.dhanClientId}`);
    console.log(`  Available Balance: ₹${fundLimit.availableBalance?.toFixed(2)}`);
    console.log(`  SOD Limit: ₹${fundLimit.sodLimit?.toFixed(2)}`);
    console.log(`  Utilized Amount: ₹${fundLimit.utilizedAmount?.toFixed(2)}`);
    console.log(`  Withdrawable Balance: ₹${fundLimit.withdrawableBalance?.toFixed(2)}`);
    
    return fundLimit;
  } catch (error) {
    console.error('Error fetching fund limits:', error.message);
    if (error.status) {
      console.error(`HTTP Status: ${error.status}`);
    }
  }
}

// ==================== EXAMPLE 2: Get Holdings ====================

async function getHoldingsExample() {
  console.log('\n========== Example 2: Get Holdings ==========');
  
  try {
    const holdings = await dhan.getHoldings();
    
    if (!holdings || holdings.length === 0) {
      console.log('No holdings found');
      return [];
    }
    
    console.log(`Total Holdings: ${holdings.length}\n`);
    
    holdings.forEach((holding, index) => {
      console.log(`${index + 1}. ${holding.tradingSymbol}`);
      console.log(`   Security ID: ${holding.securityId}`);
      console.log(`   Total Qty: ${holding.totalQty}`);
      console.log(`   Available Qty: ${holding.availableQty}`);
      console.log(`   Avg Cost: ₹${holding.avgCostPrice?.toFixed(2)}`);
      console.log(`   Exchange: ${holding.exchange}`);
      console.log('');
    });
    
    return holdings;
  } catch (error) {
    console.error('Error fetching holdings:', error.message);
  }
}

// ==================== EXAMPLE 3: Get Positions ====================

async function getPositionsExample() {
  console.log('\n========== Example 3: Get Positions ==========');
  
  try {
    const positions = await dhan.getPositions();
    
    if (!positions || positions.length === 0) {
      console.log('No open positions');
      return [];
    }
    
    console.log(`Total Positions: ${positions.length}\n`);
    
    positions.forEach((position, index) => {
      const pnl = position.realizedProfit + position.unrealizedProfit;
      const pnlColor = pnl >= 0 ? '✅' : '❌';
      
      console.log(`${index + 1}. ${position.tradingSymbol} (${position.positionType})`);
      console.log(`   Net Qty: ${position.netQty}`);
      console.log(`   Buy Avg: ₹${position.buyAvg?.toFixed(2)} | Sell Avg: ₹${position.sellAvg?.toFixed(2)}`);
      console.log(`   ${pnlColor} P&L: ₹${pnl.toFixed(2)} (Realized: ₹${position.realizedProfit?.toFixed(2)}, Unrealized: ₹${position.unrealizedProfit?.toFixed(2)})`);
      console.log(`   Product: ${position.productType}`);
      console.log('');
    });
    
    return positions;
  } catch (error) {
    console.error('Error fetching positions:', error.message);
  }
}

// ==================== EXAMPLE 4: Place Order with Validation ====================

async function placeOrderExample() {
  console.log('\n========== Example 4: Place Order (with Validation) ==========');
  
  // Example order parameters
  const orderParams = {
    securityId: "1333",  // Example: Reliance Industries
    transactionType: TransactionType.BUY,
    exchangeSegment: ExchangeSegment.NSE_EQ,
    productType: ProductType.INTRADAY,
    orderType: OrderType.LIMIT,
    validity: Validity.DAY,
    quantity: 1,
    price: 2500.50,
    disclosedQuantity: 0
  };
  
  console.log('Order Parameters:');
  console.log(JSON.stringify(orderParams, null, 2));
  
  // Validate before placing order
  const validation = validateOrderParams(orderParams);
  
  if (!validation.valid) {
    console.error('\n❌ Order Validation Failed:');
    console.error(formatValidationErrors(validation.errors));
    return null;
  }
  
  console.log('\n✅ Order validation passed');
  
  // Uncomment to actually place order (be careful in production!)
  /*
  try {
    const response = await dhan.placeOrder(orderParams);
    
    console.log('\n✅ Order Placed Successfully:');
    console.log(`  Order ID: ${response.orderId}`);
    console.log(`  Status: ${response.orderStatus}`);
    
    return response;
  } catch (error) {
    console.error('\n❌ Error placing order:', error.message);
    if (error.status) {
      console.error(`HTTP Status: ${error.status}`);
    }
  }
  */
  
  console.log('\n⚠️  Order placement is commented out for safety');
  console.log('   Uncomment the code to actually place orders');
}

// ==================== EXAMPLE 5: Get All Orders ====================

async function getAllOrdersExample() {
  console.log('\n========== Example 5: Get All Orders ==========');
  
  try {
    const orders = await dhan.getAllOrders();
    
    if (!orders || orders.length === 0) {
      console.log('No orders found for today');
      return [];
    }
    
    console.log(`Total Orders: ${orders.length}\n`);
    
    orders.forEach((order, index) => {
      console.log(`${index + 1}. ${order.tradingSymbol || 'N/A'}`);
      console.log(`   Order ID: ${order.orderId}`);
      console.log(`   Status: ${order.orderStatus}`);
      console.log(`   Type: ${order.transactionType} ${order.orderType}`);
      console.log(`   Qty: ${order.quantity} | Price: ₹${order.price?.toFixed(2) || 'N/A'}`);
      console.log(`   Product: ${order.productType}`);
      console.log('');
    });
    
    return orders;
  } catch (error) {
    console.error('Error fetching orders:', error.message);
  }
}

// ==================== EXAMPLE 6: Get Trade Book ====================

async function getTradeBookExample() {
  console.log('\n========== Example 6: Get Trade Book ==========');
  
  try {
    const trades = await dhan.getTradeBook();
    
    if (!trades || trades.length === 0) {
      console.log('No trades executed today');
      return [];
    }
    
    console.log(`Total Trades: ${trades.length}\n`);
    
    trades.forEach((trade, index) => {
      console.log(`${index + 1}. ${trade.tradingSymbol || 'N/A'}`);
      console.log(`   Trade ID: ${trade.exchangeTradeId || 'N/A'}`);
      console.log(`   Order ID: ${trade.orderId}`);
      console.log(`   Type: ${trade.transactionType}`);
      console.log(`   Qty: ${trade.tradedQuantity} @ ₹${trade.tradedPrice?.toFixed(2)}`);
      console.log(`   Time: ${trade.exchangeTime || 'N/A'}`);
      console.log('');
    });
    
    return trades;
  } catch (error) {
    console.error('Error fetching trade book:', error.message);
  }
}

// ==================== EXAMPLE 7: Get Historical Data ====================

async function getHistoricalDataExample() {
  console.log('\n========== Example 7: Get Historical Data ==========');
  
  const today = new Date();
  const thirtyDaysAgo = new Date(today);
  thirtyDaysAgo.setDate(today.getDate() - 30);
  
  const request = {
    symbol: "NIFTY",
    exchangeSegment: ExchangeSegment.IDX_I,
    instrument: "INDEX",
    expiryCode: "0",
    fromDate: thirtyDaysAgo.toISOString().split('T')[0],
    toDate: today.toISOString().split('T')[0]
  };
  
  console.log('Historical Data Request:');
  console.log(JSON.stringify(request, null, 2));
  
  try {
    const data = await dhan.getDailyHistoricalData(request);
    
    if (!data || !data.close || data.close.length === 0) {
      console.log('No historical data available');
      return null;
    }
    
    console.log(`\n✅ Received ${data.close.length} candles\n`);
    
    // Show first 5 candles
    const numToShow = Math.min(5, data.close.length);
    console.log('Sample Data (first 5 candles):');
    
    for (let i = 0; i < numToShow; i++) {
      const date = new Date(data.start_time[i] * 1000).toISOString().split('T')[0];
      console.log(`  ${date}: O=${data.open[i]} H=${data.high[i]} L=${data.low[i]} C=${data.close[i]} V=${data.volume[i]}`);
    }
    
    // Calculate some stats
    const closes = data.close;
    const high = Math.max(...closes);
    const low = Math.min(...closes);
    const last = closes[closes.length - 1];
    
    console.log(`\nStats:`);
    console.log(`  High: ${high}`);
    console.log(`  Low: ${low}`);
    console.log(`  Last: ${last}`);
    console.log(`  Change: ${((last - closes[0]) / closes[0] * 100).toFixed(2)}%`);
    
    return data;
  } catch (error) {
    console.error('Error fetching historical data:', error.message);
  }
}

// ==================== EXAMPLE 8: Circuit Breaker Demo ====================

async function circuitBreakerDemo() {
  console.log('\n========== Example 8: Circuit Breaker Demo ==========');
  
  console.log('The DhanRest client has built-in circuit breakers.');
  console.log('If an endpoint fails repeatedly, the circuit opens and');
  console.log('subsequent requests fail fast without hitting the API.\n');
  
  console.log('Circuit Breaker Configuration:');
  console.log(`  Fail Threshold: ${process.env.REST_CB_FAILS || 5} failures`);
  console.log(`  Window: ${(Number(process.env.REST_CB_WINDOW_MS || 60000) / 1000)}s`);
  console.log(`  Open Duration: ${(Number(process.env.REST_CB_OPEN_MS || 120000) / 1000)}s`);
  console.log('\nEach endpoint has its own independent circuit breaker.');
}

// ==================== EXAMPLE 9: Error Handling Best Practices ====================

async function errorHandlingExample() {
  console.log('\n========== Example 9: Error Handling Best Practices ==========');
  
  try {
    // Intentionally invalid order to demonstrate error handling
    const invalidOrder = {
      securityId: "INVALID",
      transactionType: "INVALID_TYPE",
      quantity: -1  // Invalid quantity
    };
    
    // Validate first
    const validation = validateOrderParams(invalidOrder);
    
    if (!validation.valid) {
      console.log('✅ Validation caught errors before API call:');
      validation.errors.forEach((error, index) => {
        console.log(`   ${index + 1}. ${error}`);
      });
      return;
    }
    
    // If validation passed (it won't in this case), API call would happen here
    // await dhan.placeOrder(invalidOrder);
    
  } catch (error) {
    // Handle different error types
    if (error.name === 'ValidationError') {
      console.error('Validation Error:', error.message);
    } else if (error.status === 401) {
      console.error('Authentication Error: Check your access token');
    } else if (error.status === 429) {
      console.error('Rate Limit Error: Too many requests');
    } else if (error.code === 'CIRCUIT_OPEN') {
      console.error('Circuit Breaker Open: Endpoint is temporarily unavailable');
    } else {
      console.error('Unexpected Error:', error.message);
    }
  }
}

// ==================== MAIN EXECUTION ====================

async function runAllExamples() {
  console.log('╔════════════════════════════════════════════════════════════╗');
  console.log('║     Dhan API Integration - Production Examples             ║');
  console.log('╚════════════════════════════════════════════════════════════╝');
  
  try {
    // Run examples sequentially
    await getFundLimitsExample();
    await getHoldingsExample();
    await getPositionsExample();
    await getAllOrdersExample();
    await getTradeBookExample();
    await getHistoricalDataExample();
    await placeOrderExample();
    await circuitBreakerDemo();
    await errorHandlingExample();
    
    console.log('\n╔════════════════════════════════════════════════════════════╗');
    console.log('║     All Examples Completed Successfully!                   ║');
    console.log('╚════════════════════════════════════════════════════════════╝\n');
    
  } catch (error) {
    console.error('\n❌ Fatal Error:', error.message);
    process.exit(1);
  }
}

// Run examples if this file is executed directly
if (import.meta.url === `file://${process.argv[1]}`) {
  runAllExamples();
}

// Export for use in other modules
export {
  getFundLimitsExample,
  getHoldingsExample,
  getPositionsExample,
  placeOrderExample,
  getAllOrdersExample,
  getTradeBookExample,
  getHistoricalDataExample,
  circuitBreakerDemo,
  errorHandlingExample
};
