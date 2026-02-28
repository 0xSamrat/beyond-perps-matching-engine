/**
 * Example: AI Agent Trading on Beyond Perps
 * 
 * This example shows how an AI agent can:
 * 1. Connect to the matching engine
 * 2. Monitor prices via WebSocket
 * 3. Execute trades with Permit2 signatures
 * 4. Track positions and PnL
 */

import { BeyondPerpsClient } from '../sdk/index.js';

// Configuration
const config = {
  apiUrl: 'http://localhost:3000/api/v1',
  wsUrl: 'ws://localhost:3000/api/v1/ws/stream',
  rpcUrl: process.env.RPC_URL!,
  privateKey: process.env.AGENT_PRIVATE_KEY as `0x${string}`,
  usdcAddress: '0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d' as `0x${string}`, // BSC USDC
  chainId: 56,
};

// Market IDs
const MARKETS = {
  ETH_GAS: 1,
  NFT_FLOOR: 2,
  MEME_INDEX: 3,
};

async function main() {
  console.log('🤖 Starting AI Trading Agent...\n');

  // Initialize client
  const client = new BeyondPerpsClient(config);
  console.log(`Agent Address: ${client.address}`);

  // Connect WebSocket
  await client.connect();
  console.log('✅ WebSocket connected\n');

  // Subscribe to price updates
  client.subscribe('prices');
  client.subscribeToUserEvents();

  // Track prices
  const prices: Record<number, bigint> = {};

  client.onMessage((data) => {
    if (data.type === 'price') {
      const marketId = parseInt(data.marketId as string);
      prices[marketId] = BigInt(data.price as string);
      console.log(`📊 Price update: Market ${marketId} = ${formatPrice(prices[marketId])}`);
    }

    if (data.type === 'fill') {
      console.log(`✅ Order filled: ${data.size} @ ${data.price} (${data.role})`);
    }

    if (data.type === 'lpFill') {
      console.log(`✅ LP fill: ${data.size} on market ${data.marketId}`);
    }
  });

  // Wait for initial prices
  await sleep(3000);

  // Check account
  const account = await client.getAccount();
  console.log('\n📊 Account Status:');
  console.log(`  Collateral: ${formatUSDC(BigInt(account.collateral))} USDC`);
  console.log(`  Available: ${formatUSDC(BigInt(account.availableBalance))} USDC`);
  console.log(`  Positions: ${account.positions.length}`);

  // Example: Simple trading strategy
  await runTradingStrategy(client, prices);

  // Keep running
  console.log('\n🔄 Agent running... Press Ctrl+C to stop');
  await new Promise(() => {}); // Keep alive
}

/**
 * Example trading strategy
 */
async function runTradingStrategy(
  client: BeyondPerpsClient,
  prices: Record<number, bigint>
) {
  console.log('\n📈 Running Trading Strategy...\n');

  const marketId = MARKETS.ETH_GAS;
  const currentPrice = prices[marketId];

  if (!currentPrice) {
    console.log('⏳ Waiting for price data...');
    return;
  }

  // Check current position
  try {
    const position = await client.getPosition(marketId);
    const size = BigInt(position.size);

    if (size === 0n) {
      console.log('No position, looking for entry...');
      
      // Example: Simple momentum strategy
      // In real life, this would be more sophisticated
      const shouldGoLong = Math.random() > 0.5; // Placeholder logic

      if (shouldGoLong) {
        console.log('📈 Opening LONG position...');
        const result = await client.openPosition({
          marketId,
          side: 'LONG',
          size: 1n * 10n ** 18n, // 1 unit
          leverage: 5,
          depositAmount: 100n * 10n ** 6n, // 100 USDC
        });
        console.log(`Order submitted: ${result.orderId} - ${result.status}`);
      } else {
        console.log('📉 Opening SHORT position...');
        const result = await client.openPosition({
          marketId,
          side: 'SHORT',
          size: 1n * 10n ** 18n,
          leverage: 5,
          depositAmount: 100n * 10n ** 6n,
        });
        console.log(`Order submitted: ${result.orderId} - ${result.status}`);
      }
    } else {
      console.log(`Current position: ${formatSize(size)} @ ${formatPrice(BigInt(position.avgEntryPrice))}`);
      console.log(`Unrealized PnL: ${formatUSDC(BigInt(position.unrealizedPnL))} USDC`);

      // Example: Take profit at 5% gain
      const pnlPercent = (Number(position.unrealizedPnL) / Number(position.avgEntryPrice)) * 100;
      
      if (pnlPercent > 5) {
        console.log('🎯 Taking profit...');
        const result = await client.closePosition(marketId, 0n); // Close entire position
        console.log(`Close order: ${result.orderId} - ${result.status}`);
      } else if (pnlPercent < -3) {
        console.log('🛑 Cutting loss...');
        const result = await client.closePosition(marketId, 0n);
        console.log(`Close order: ${result.orderId} - ${result.status}`);
      }
    }
  } catch (error) {
    console.error('Strategy error:', error);
  }
}

// Helpers
function formatPrice(price: bigint): string {
  return `${Number(price) / 1e18} gwei`;
}

function formatSize(size: bigint): string {
  const abs = size < 0n ? -size : size;
  const sign = size < 0n ? 'SHORT' : 'LONG';
  return `${sign} ${Number(abs) / 1e18}`;
}

function formatUSDC(amount: bigint): string {
  return (Number(amount) / 1e6).toFixed(2);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Run
main().catch(console.error);
