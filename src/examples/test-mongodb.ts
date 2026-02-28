/**
 * Test MongoDB Connection and Order Repository
 * 
 * Run with: npx tsx src/examples/test-mongodb.ts
 */

import dotenv from 'dotenv';
dotenv.config();

import { mongoDBService } from '../services/mongodb.js';
import { orderRepository } from '../repositories/orderRepository.js';
import { Order, OrderStatus, Side, OrderType } from '../types/index.js';

async function main() {
  console.log('🔗 Testing MongoDB Connection...\n');

  try {
    // Connect to MongoDB
    await mongoDBService.connect();
    console.log('✅ Connected to MongoDB\n');

    // Create indexes
    await orderRepository.createIndexes();
    console.log('✅ Indexes created\n');

    // Health check
    const healthy = await mongoDBService.healthCheck();
    console.log(`✅ Health check: ${healthy ? 'PASSED' : 'FAILED'}\n`);

    // Get stats
    const stats = await orderRepository.getStats();
    console.log('📊 Order Statistics:');
    console.log(`   Total Orders: ${stats.totalOrders}`);
    console.log(`   Pending: ${stats.pendingOrders}`);
    console.log(`   Filled: ${stats.filledOrders}`);
    console.log(`   Cancelled: ${stats.cancelledOrders}`);
    console.log(`   Expired: ${stats.expiredOrders}\n`);

    // Create a test order
    const testOrder: Order = {
      id: `test-${Date.now()}`,
      trader: '0x1234567890123456789012345678901234567890' as `0x${string}`,
      marketId: 1n,
      side: Side.LONG,
      orderType: OrderType.LIMIT,
      size: 1000000000000000000n, // 1 ETH
      remainingSize: 1000000000000000000n,
      limitPrice: 3500000000n, // $3500
      triggerPrice: 0n,
      leverage: 10n,
      slippageBps: 50n,
      reduceOnly: false,
      status: OrderStatus.PENDING,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      intent: {
        marketId: 1n,
        orderType: OrderType.LIMIT,
        side: Side.LONG,
        size: 1000000000000000000n,
        limitPrice: 3500000000n,
        triggerPrice: 0n,
        leverage: 10n,
        slippageBps: 50n,
        reduceOnly: false,
        nonce: BigInt(Date.now()),
        deadline: BigInt(Math.floor(Date.now() / 1000) + 3600), // 1 hour
      },
      permit: {
        permitted: {
          token: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48' as `0x${string}`,
          amount: 1000000000n, // 1000 USDC
        },
        nonce: BigInt(Date.now()),
        deadline: BigInt(Math.floor(Date.now() / 1000) + 3600),
      },
      signature: '0x1234' as `0x${string}`,
    };

    console.log('📝 Inserting test order...');
    await orderRepository.insertOrder(testOrder);
    console.log(`✅ Order inserted: ${testOrder.id}\n`);

    // Retrieve the order
    const retrieved = await orderRepository.getOrderById(testOrder.id);
    if (retrieved) {
      console.log('📖 Retrieved order:');
      console.log(`   ID: ${retrieved.id}`);
      console.log(`   Market: ${retrieved.marketId}`);
      console.log(`   Side: ${retrieved.side === Side.LONG ? 'LONG' : 'SHORT'}`);
      console.log(`   Price: ${retrieved.limitPrice}`);
      console.log(`   Size: ${retrieved.remainingSize}\n`);
    }

    // Test finding matching orders (opposite side)
    console.log('🔍 Finding matching orders for SHORT order at $3600...');
    const matchingOrders = await orderRepository.findMatchingOrders(
      1n,
      Side.SHORT, // Looking for LONG orders to match with
      3600000000n // $3600 limit
    );
    console.log(`✅ Found ${matchingOrders.length} matching order(s)\n`);

    // Get order book depth
    console.log('📊 Order book depth for market 1:');
    const depth = await orderRepository.getOrderBookDepth(1n, 5);
    console.log(`   Bids: ${depth.bids.length} level(s)`);
    console.log(`   Asks: ${depth.asks.length} level(s)\n`);

    // Clean up - cancel the test order
    console.log('🗑️  Cancelling test order...');
    await orderRepository.cancelOrder(testOrder.id);
    console.log('✅ Order cancelled\n');

    // Final stats
    const finalStats = await orderRepository.getStats();
    console.log('📊 Final Statistics:');
    console.log(`   Total Orders: ${finalStats.totalOrders}`);
    console.log(`   Pending: ${finalStats.pendingOrders}`);
    console.log(`   Cancelled: ${finalStats.cancelledOrders}\n`);

    console.log('✅ All MongoDB tests passed!\n');

  } catch (error) {
    console.error('❌ Error:', error);
  } finally {
    await mongoDBService.disconnect();
    console.log('🔌 Disconnected from MongoDB');
  }
}

main();
