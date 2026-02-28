/**
 * Test Oracle Feeds Integration
 * 
 * This script tests the full oracle feeds service with:
 * 1. BNB Gas Price feed
 * 2. Gold (XAU/USD) feed
 * 
 * It simulates what happens when the server runs with 30-minute update intervals.
 * 
 * Run: npx tsx src/test-oracle-integration.ts
 */

import { 
  OracleFeedsService, 
  createGasPriceFeed, 
  createGoldApiFeed,
  type OracleFeed 
} from './services/oracleFeeds.js';

// 30 minutes in milliseconds
const THIRTY_MINUTES_MS = 30 * 60 * 1000;

// For testing, we'll use 5 seconds
const TEST_INTERVAL_MS = 5000;

async function main() {
  console.log('╔════════════════════════════════════════════════════════╗');
  console.log('║     Oracle Feeds Integration Test                      ║');
  console.log('║     Testing: BNB Gas Price + Gold API                  ║');
  console.log('╚════════════════════════════════════════════════════════╝');
  console.log('');

  // Create oracle feeds service (don't submit on-chain for testing)
  const oracleFeedsService = new OracleFeedsService(false);

  // ============ Register BNB Gas Price Feed ============
  console.log('📝 Registering BNB Gas Price Feed...');
  const bnbGasFeed = createGasPriceFeed(
    1n,  // marketId
    'BNB-GAS',
    'https://data-seed-prebsc-1-s1.binance.org:8545',
    97,  // BNB Testnet chainId
    {
      updateIntervalMs: TEST_INTERVAL_MS, // 5 seconds for testing (30 min in prod)
      enabled: true,
    }
  );
  oracleFeedsService.registerFeed(bnbGasFeed);
  console.log('   ✅ BNB Gas Feed registered (Market ID: 1)\n');

  // ============ Register Gold API Feed ============
  console.log('📝 Registering Gold (XAU/USD) Feed...');
  const goldFeed = createGoldApiFeed(
    2n,  // marketId
    'XAU-USD',
    'goldapi-15ewwosmm5q81ab-io',
    {
      metal: 'XAU',
      currency: 'USD',
      priceField: 'price',
      updateIntervalMs: TEST_INTERVAL_MS, // 5 seconds for testing (30 min in prod)
      enabled: true,
    }
  );
  oracleFeedsService.registerFeed(goldFeed);
  console.log('   ✅ Gold Feed registered (Market ID: 2)\n');

  // ============ Listen for price updates ============
  let bnbUpdateCount = 0;
  let goldUpdateCount = 0;

  oracleFeedsService.on('priceUpdated', (data) => {
    const timestamp = new Date(data.timestamp * 1000).toISOString();
    const priceFormatted = formatPrice(data.price, data.feedType);
    
    console.log(`\n🔔 PRICE UPDATE [${timestamp}]`);
    console.log(`   Market ID: ${data.marketId}`);
    console.log(`   Symbol: ${data.symbol}`);
    console.log(`   Feed Type: ${data.feedType}`);
    console.log(`   Price: ${priceFormatted}`);
    console.log(`   Raw (18 decimals): ${data.price.toString()}`);

    if (data.symbol === 'BNB-GAS') bnbUpdateCount++;
    if (data.symbol === 'XAU-USD') goldUpdateCount++;
  });

  // ============ Start the service ============
  console.log('🚀 Starting Oracle Feeds Service...');
  console.log(`   Update interval: ${TEST_INTERVAL_MS / 1000} seconds (testing)`);
  console.log(`   Production interval: ${THIRTY_MINUTES_MS / 1000 / 60} minutes`);
  console.log('');
  console.log('   Waiting for price updates...');
  console.log('   (Press Ctrl+C to stop)\n');

  oracleFeedsService.start();

  // ============ Run for 20 seconds then stop ============
  await new Promise(resolve => setTimeout(resolve, 20000));

  console.log('\n========================================');
  console.log('  Stopping Oracle Feeds Service');
  console.log('========================================\n');

  oracleFeedsService.stop();

  // ============ Summary ============
  console.log('📊 Test Summary:');
  console.log(`   BNB Gas updates received: ${bnbUpdateCount}`);
  console.log(`   Gold updates received: ${goldUpdateCount}`);
  console.log('');

  // Get final prices
  const bnbPrice = oracleFeedsService.getPrice(1n);
  const goldPrice = oracleFeedsService.getPrice(2n);

  console.log('💰 Final Prices:');
  if (bnbPrice) {
    console.log(`   BNB Gas: ${formatPrice(bnbPrice.price, 'gas_price')}`);
  }
  if (goldPrice) {
    console.log(`   Gold (XAU/USD): ${formatPrice(goldPrice.price, 'gold_api')}`);
  }

  console.log('\n✅ Integration test complete!\n');
  console.log('📋 Production Configuration:');
  console.log('   Default interval is 1 hour (set via ORACLE_UPDATE_INTERVAL_MS env var)');
  console.log('   Current config: 3600000 ms (1 hour)');
  console.log('');
}

function formatPrice(price: bigint, feedType: string): string {
  const priceNum = Number(price) / 1e18;
  
  if (feedType === 'gas_price') {
    // Gas price - show in gwei
    const gwei = Number(price) / 1e9;
    return `${gwei.toFixed(2)} gwei (${priceNum.toFixed(10)} ETH)`;
  } else if (feedType === 'gold_api') {
    return `$${priceNum.toFixed(2)} USD/oz`;
  }
  return priceNum.toFixed(6);
}

main().catch(console.error);
