/**
 * Simple Test for Beyond Perps Matching Engine
 * 
 * This test verifies the matching engine API endpoints work correctly
 * without dealing with complex Permit2 signatures.
 * 
 * Prerequisites:
 * 1. Anvil running with forked mainnet
 * 2. Contracts deployed
 * 3. Matching engine running
 */

const API_URL = 'http://localhost:3000/api/v1';

async function main() {
  console.log('============================================');
  console.log('  Beyond Perps - Simple API Test');
  console.log('============================================\n');

  // Test 1: Health check
  console.log('=== Test 1: Health Check ===');
  const health = await fetch(`${API_URL}/system/health`);
  const healthData = await health.json();
  console.log('Health:', JSON.stringify(healthData, null, 2));
  
  // Test 2: Get operator
  console.log('\n=== Test 2: Get Operator ===');
  const operator = await fetch(`${API_URL}/system/operator`);
  const operatorData = await operator.json();
  console.log('Operator:', JSON.stringify(operatorData, null, 2));

  // Test 3: Get markets
  console.log('\n=== Test 3: Get Markets ===');
  const markets = await fetch(`${API_URL}/markets`);
  const marketsData = await markets.json();
  console.log('Markets:', JSON.stringify(marketsData, null, 2));

  // Test 4: Set price for market 1
  console.log('\n=== Test 4: Set Price for Market 1 ===');
  const setPrice = await fetch(`${API_URL}/markets/1/price`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ price: '30000000000000000000' }) // 30 gwei in 18 decimals
  });
  const setPriceData = await setPrice.json();
  console.log('Set Price:', JSON.stringify(setPriceData, null, 2));

  // Test 5: Get price for market 1
  console.log('\n=== Test 5: Get Price for Market 1 ===');
  const getPrice = await fetch(`${API_URL}/markets/1/price`);
  const getPriceData = await getPrice.json();
  console.log('Price:', JSON.stringify(getPriceData, null, 2));

  // Test 6: Check account collateral
  console.log('\n=== Test 6: Get Account Collateral ===');
  const trader = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC';
  const collateral = await fetch(`${API_URL}/accounts/${trader}/collateral`);
  const collateralData = await collateral.json();
  console.log(`Collateral for ${trader.slice(0, 10)}...:`);
  console.log(JSON.stringify(collateralData, null, 2));

  // Test 7: Check order book
  console.log('\n=== Test 7: Get Order Book ===');
  const orderbook = await fetch(`${API_URL}/orders/book/1`);
  const orderbookData = await orderbook.json();
  console.log('Order Book:', JSON.stringify(orderbookData, null, 2));

  console.log('\n============================================');
  console.log('  All API Tests Completed!');
  console.log('============================================\n');
}

main().catch(console.error);
