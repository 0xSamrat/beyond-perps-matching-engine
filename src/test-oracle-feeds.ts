/**
 * Test Oracle Feeds
 * 
 * This script tests both oracle price feeds:
 * 1. Gas Price feed (from BNB Testnet RPC)
 * 2. Gold API feed (from goldapi.io)
 * 
 * Run: npx ts-node --esm src/test-oracle-feeds.ts
 */

import { createPublicClient, http, formatGwei, type Chain } from 'viem';

const PRICE_PRECISION = 10n ** 18n;

// ============ Test Gas Price Feed ============

async function testGasPriceFeed() {
  console.log('\n========================================');
  console.log('  Testing Gas Price Feed');
  console.log('========================================\n');

  const rpcUrls = [
    { name: 'BNB Testnet', url: 'https://data-seed-prebsc-1-s1.binance.org:8545', chainId: 97 },
    { name: 'ETH Mainnet (public)', url: 'https://eth.llamarpc.com', chainId: 1 },
    { name: 'ETH Sepolia', url: 'https://rpc.sepolia.org', chainId: 11155111 },
  ];

  for (const rpc of rpcUrls) {
    try {
      console.log(`\n📡 Fetching gas price from ${rpc.name}...`);
      console.log(`   RPC URL: ${rpc.url}`);
      
      const chainConfig: Chain = {
        id: rpc.chainId,
        name: rpc.name,
        nativeCurrency: { name: 'Native', symbol: 'ETH', decimals: 18 },
        rpcUrls: {
          default: { http: [rpc.url] },
        },
      };

      const client = createPublicClient({
        chain: chainConfig,
        transport: http(rpc.url),
      });

      const gasPrice = await client.getGasPrice();
      
      console.log(`   ✅ Gas Price (wei): ${gasPrice.toString()}`);
      console.log(`   ✅ Gas Price (gwei): ${formatGwei(gasPrice)}`);
      console.log(`   ✅ Price (18 decimals): ${gasPrice.toString()}`);
      
    } catch (error) {
      console.log(`   ❌ Error: ${(error as Error).message}`);
    }
  }
}

// ============ Test Gold API Feed ============

async function testGoldApiFeed() {
  console.log('\n========================================');
  console.log('  Testing Gold API Feed');
  console.log('========================================\n');

  const apiKey = 'goldapi-15ewwosmm5q81ab-io';
  const metals = ['XAU', 'XAG'] as const;
  const currency = 'USD';

  for (const metal of metals) {
    try {
      console.log(`\n📡 Fetching ${metal}/${currency} price from goldapi.io...`);
      
      const url = `https://www.goldapi.io/api/${metal}/${currency}`;
      
      const response = await fetch(url, {
        method: 'GET',
        headers: {
          'x-access-token': apiKey,
        },
      });

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}: ${response.statusText}`);
      }

      const data = await response.json() as Record<string, unknown>;
      
      console.log(`   ✅ Response received:`);
      console.log(`      - Metal: ${data.metal}`);
      console.log(`      - Currency: ${data.currency}`);
      console.log(`      - Price (USD/oz): $${data.price}`);
      console.log(`      - Price (gram 24k): $${data.price_gram_24k}`);
      console.log(`      - Timestamp: ${data.timestamp}`);
      console.log(`      - Change: ${data.ch} (${data.chp}%)`);
      
      // Convert to 18 decimals
      const priceValue = data.price as number;
      const price18d = BigInt(Math.round(priceValue * 1e18));
      console.log(`      - Price (18 decimals): ${price18d.toString()}`);
      
    } catch (error) {
      console.log(`   ❌ Error: ${(error as Error).message}`);
    }
  }
}

// ============ Test Custom API Feed ============

async function testCustomApiFeed() {
  console.log('\n========================================');
  console.log('  Testing Custom API Feed (example)');
  console.log('========================================\n');

  // Example: CoinGecko API (free, no key required)
  try {
    console.log('📡 Fetching BTC price from CoinGecko API...');
    
    const url = 'https://api.coingecko.com/api/v3/simple/price?ids=bitcoin&vs_currencies=usd';
    
    const response = await fetch(url);
    
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}: ${response.statusText}`);
    }

    const data = await response.json() as Record<string, { usd: number }>;
    
    console.log(`   ✅ BTC/USD Price: $${data.bitcoin.usd}`);
    
    const price18d = BigInt(Math.round(data.bitcoin.usd * 1e18));
    console.log(`   ✅ Price (18 decimals): ${price18d.toString()}`);
    
  } catch (error) {
    console.log(`   ❌ Error: ${(error as Error).message}`);
  }
}

// ============ Main ============

async function main() {
  console.log('╔════════════════════════════════════════╗');
  console.log('║     Oracle Feeds Test Script           ║');
  console.log('║     Testing Price Data Sources         ║');
  console.log('╚════════════════════════════════════════╝');

  await testGasPriceFeed();
  await testGoldApiFeed();
  await testCustomApiFeed();

  console.log('\n========================================');
  console.log('  Test Complete!');
  console.log('========================================\n');
  
  console.log('📋 Summary:');
  console.log('   - Gas price feeds: Fetches eth_gasPrice from any EVM RPC');
  console.log('   - Gold API feeds: Fetches XAU/XAG prices from goldapi.io');
  console.log('   - Custom API feeds: Can fetch from any REST API with JSON response');
  console.log('');
  console.log('⏰ Update Interval: Configure updateIntervalMs (30 min = 1800000 ms)');
  console.log('');
}

main().catch(console.error);
