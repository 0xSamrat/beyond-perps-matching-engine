/**
 * Test Order Matching with MongoDB Persistence
 * 
 * Demonstrates:
 * 1. Insert a limit order (stored in MongoDB)
 * 2. Submit a matching order (matches against MongoDB orders)
 * 3. Verify the match and settlement
 * 
 * Run with: npx tsx src/examples/test-mongo-matching.ts
 */

import dotenv from 'dotenv';
dotenv.config();

import { mongoDBService } from '../services/mongodb.js';
import { orderRepository } from '../repositories/orderRepository.js';
import { mongoOrderMatcher } from '../engine/mongoMatcher.js';
import { Order, OrderStatus, Side, OrderType } from '../types/index.js';

function createOrder(params: {
  id: string;
  trader: `0x${string}`;
  side: Side;
  price: bigint;
  size: bigint;
  deadline?: bigint;
}): Order {
  const now = Date.now();
  const deadline = params.deadline ?? BigInt(Math.floor(now / 1000) + 3600);
  const nonce = BigInt(Math.floor(now + Math.random() * 1000000));
  
  return {
    id: params.id,
    trader: params.trader,
    marketId: 1n,
    side: params.side,
    orderType: OrderType.LIMIT,
    size: params.size,
    remainingSize: params.size,
    limitPrice: params.price,
    triggerPrice: 0n,
    leverage: 10n,
    slippageBps: 50n,
    reduceOnly: false,
    status: OrderStatus.PENDING,
    createdAt: now,
    updatedAt: now,
    intent: {
      marketId: 1n,
      orderType: OrderType.LIMIT,
      side: params.side,
      size: params.size,
      limitPrice: params.price,
      triggerPrice: 0n,
      leverage: 10n,
      slippageBps: 50n,
      reduceOnly: false,
      nonce,
      deadline,
    },
    permit: {
      permitted: {
        token: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48' as `0x${string}`,
        amount: 1000000000n,
      },
      nonce: nonce + 1n,
      deadline,
    },
    signature: '0x1234' as `0x${string}`,
  };
}

async function main() {
  console.log('🔗 Testing Order Matching with MongoDB...\n');
  console.log('='.repeat(60) + '\n');

  try {
    // Connect to MongoDB
    await mongoDBService.connect();
    await orderRepository.createIndexes();
    console.log('✅ Connected to MongoDB\n');

    // Clean up any existing test orders
    console.log('🧹 Cleaning up existing test orders...');
    const db = mongoDBService.getDb();
    await db.collection('orders').deleteMany({ orderId: /^test-match-/ });
    console.log('✅ Cleanup complete\n');

    // Step 1: Create maker orders (SELL orders at different prices)
    console.log('📝 Step 1: Creating maker orders (SELL orders)...\n');
    
    const makerOrders = [
      createOrder({
        id: 'test-match-sell-1',
        trader: '0xAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
        side: Side.SHORT,
        price: 3500_000000n, // $3500
        size: 500_000000n,   // 0.5 units
      }),
      createOrder({
        id: 'test-match-sell-2',
        trader: '0xBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB',
        side: Side.SHORT,
        price: 3510_000000n, // $3510
        size: 1000_000000n,  // 1 unit
      }),
      createOrder({
        id: 'test-match-sell-3',
        trader: '0xCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC',
        side: Side.SHORT,
        price: 3520_000000n, // $3520
        size: 2000_000000n,  // 2 units
      }),
    ];

    for (const order of makerOrders) {
      await orderRepository.insertOrder(order);
      console.log(`   ✓ SELL order: ${order.id} @ $${Number(order.limitPrice) / 1000000}`);
    }
    console.log();

    // Show order book before matching
    console.log('📊 Order Book BEFORE matching:');
    const depthBefore = await orderRepository.getOrderBookDepth(1n, 10);
    console.log(`   Bids (BUY):  ${depthBefore.bids.length} levels`);
    console.log(`   Asks (SELL): ${depthBefore.asks.length} levels`);
    for (const ask of depthBefore.asks) {
      console.log(`      SELL @ $${Number(ask.price) / 1000000}: ${ask.totalSize} (${ask.orderCount} orders)`);
    }
    console.log();

    // Step 2: Submit a taker BUY order that matches
    console.log('📝 Step 2: Submitting taker BUY order...\n');
    
    const takerOrder = createOrder({
      id: 'test-match-buy-1',
      trader: '0xDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDD',
      side: Side.LONG,
      price: 3515_000000n, // $3515 - willing to buy up to this price
      size: 1200_000000n,  // 1.2 units
    });

    console.log(`   BUY order: ${takerOrder.id}`);
    console.log(`   Limit Price: $${Number(takerOrder.limitPrice) / 1000000}`);
    console.log(`   Size: ${Number(takerOrder.size) / 1000000} units\n`);

    // Process the order through MongoDB matcher
    const result = await mongoOrderMatcher.processOrder(takerOrder);

    console.log('🎯 Matching Result:');
    console.log(`   Matches: ${result.matches.length}`);
    console.log(`   Fully Filled: ${result.fullyFilled}`);
    console.log(`   Stored in Book: ${result.storedInBook}\n`);

    // Show match details
    if (result.matches.length > 0) {
      console.log('📋 Match Details:');
      for (const match of result.matches) {
        console.log(`   Match ID: ${match.id}`);
        console.log(`   Maker: ${match.makerOrder.trader.slice(0, 10)}...`);
        console.log(`   Taker: ${match.takerOrder.trader.slice(0, 10)}...`);
        console.log(`   Price: $${Number(match.executionPrice) / 1000000}`);
        console.log(`   Size: ${Number(match.executionSize) / 1000000} units`);
        console.log();
      }
    }

    // Show order book after matching
    console.log('📊 Order Book AFTER matching:');
    const depthAfter = await orderRepository.getOrderBookDepth(1n, 10);
    console.log(`   Bids (BUY):  ${depthAfter.bids.length} levels`);
    console.log(`   Asks (SELL): ${depthAfter.asks.length} levels`);
    for (const ask of depthAfter.asks) {
      console.log(`      SELL @ $${Number(ask.price) / 1000000}: ${ask.totalSize} (${ask.orderCount} orders)`);
    }
    console.log();

    // Check remaining order status
    console.log('📋 Order Status Check:');
    for (const maker of makerOrders) {
      const order = await orderRepository.getOrderById(maker.id);
      if (order) {
        console.log(`   ${maker.id}: ${order.status} (remaining: ${Number(order.remainingSize) / 1000000})`);
      } else {
        console.log(`   ${maker.id}: FULLY FILLED (deleted)`);
      }
    }
    console.log();

    // Final stats
    const stats = await orderRepository.getStats();
    console.log('📊 Final Statistics:');
    console.log(`   Total Orders: ${stats.totalOrders}`);
    console.log(`   Pending: ${stats.pendingOrders}`);
    console.log(`   Filled: ${stats.filledOrders}`);
    console.log(`   Partial Fills: ${stats.totalOrders - stats.pendingOrders - stats.filledOrders - stats.cancelledOrders - stats.expiredOrders}`);
    console.log();

    // Cleanup
    console.log('🧹 Cleaning up test orders...');
    await db.collection('orders').deleteMany({ orderId: /^test-match-/ });
    
    console.log('\n' + '='.repeat(60));
    console.log('✅ Order matching test completed successfully!');
    console.log('='.repeat(60) + '\n');

  } catch (error) {
    console.error('❌ Error:', error);
  } finally {
    await mongoDBService.disconnect();
  }
}

main();
