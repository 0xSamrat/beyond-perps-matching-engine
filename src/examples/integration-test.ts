/**
 * Integration Test for Beyond Perps Matching Engine
 * 
 * This script tests the full flow:
 * 1. Connect to matching engine API
 * 2. Submit deposits
 * 3. Submit orders
 * 4. Verify settlements
 * 
 * Prerequisites:
 * 1. Anvil running with forked mainnet
 * 2. Contracts deployed (run Deploy.s.sol)
 * 3. Matching engine running (npm run dev)
 */

import {
  createWalletClient,
  createPublicClient,
  http,
  parseAbi,
  keccak256,
  encodeAbiParameters,
  parseAbiParameters,
  formatUnits,
  concat,
  toHex,
  encodePacked,
} from 'viem';
import { privateKeyToAccount, sign } from 'viem/accounts';
import { mainnet } from 'viem/chains';

// Configuration
const RPC_URL = 'http://localhost:8545';
const API_URL = 'http://localhost:3000/api/v1';

// Mainnet addresses
const USDC = '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48' as const;
const PERMIT2 = '0x000000000022D473030F116dDEE9F6B43aC78BA3' as const;

// Test accounts - MUST be EOAs with no code on mainnet
// The standard Anvil test accounts have contracts deployed on mainnet
// so we use fresh random accounts for signature verification to work
const ACCOUNTS = {
  deployer: {
    address: '0xFE1CB90bE43e60f0e20d348B6699a1558B2b0143' as const,
    privateKey: '0xa10d44b7ecc35c119c9ea915b6a955426b349c1d3042fcaaede8efa6f65d7d97' as const,
  },
  operator: {
    address: '0xFE1CB90bE43e60f0e20d348B6699a1558B2b0143' as const,  // Same as deployer
    privateKey: '0xa10d44b7ecc35c119c9ea915b6a955426b349c1d3042fcaaede8efa6f65d7d97' as const,
  },
  // Fresh accounts with no code on mainnet
  trader1: {
    address: '0xdc4b9BD11ddeD6BA0283f3dC9DafC5De153055d7' as const,
    privateKey: '0x9a98fa99ec75cc4af91c81419ee77e06f6df5c5644e1a5d702c560a18c8bde64' as const,
  },
  trader2: {
    address: '0x2b41096D01cCEF3637c6b8f714ad0aaDa299ee60' as const,
    privateKey: '0xa84fc3a5bd8a40854df1ff6613258256b990decaba4a33843ad6c3651f40b1fb' as const,
  },
  lpProvider: {
    address: '0x21541Ed926a0E8A1377b86ACDcE0071E9B3D5B51' as const,
    privateKey: '0x69c147d75eabefec3bc663967dedabcfea0843c9f5a80246f9d1f98b1ac49eb7' as const,
  },
};

// Market constants
const ETH_GAS_MARKET_ID = 1n;
const INITIAL_GAS_PRICE = 30n * 10n ** 18n; // 30 gwei in 18 decimals
const PRECISION = 10n ** 18n;
const USDC_DECIMALS = 6;

// Contract addresses (CREATE2 Deterministic)
const CONTRACTS = {
  perpRouter: '0x069dC28F2CF064560aB1C53Af00C2477E4D4c3e0' as `0x${string}`,
  accountManager: '0x3cFA4ADef94403909215B1d07F6fD4034A427519' as `0x${string}`,
  marketManager: '0xc1eCeCDcEb401a9FbcCfA0b2d9cfaDfCD2D76c59' as `0x${string}`,
  oracleAdapter: '0xfACEfDB95Ec3eC65645FD18c7F094a6AF7DD143a' as `0x${string}`,
  lpVault: '0x9B4421e8D800A74BFF844c8DE6309865E08cab57' as `0x${string}`,
};

// Permit2 domain separator - computed on-chain
let PERMIT2_DOMAIN_SEPARATOR: `0x${string}`;

// Type hashes for Permit2
const _TOKEN_PERMISSIONS_TYPEHASH = keccak256(
  toHex('TokenPermissions(address token,uint256 amount)')
);

// The witness type string must match EXACTLY what PerpRouter passes to Permit2
const DEPOSIT_PERMIT2_WITNESS_TYPE = 
  'DepositIntent witness)' +
  'DepositIntent(uint256 nonce,uint256 deadline)' +
  'TokenPermissions(address token,uint256 amount)';

const TRADE_PERMIT2_WITNESS_TYPE = 
  'TradeIntent witness)' +
  'TokenPermissions(address token,uint256 amount)' +
  'TradeIntent(uint256 marketId,uint8 orderType,uint8 side,uint256 size,uint256 limitPrice,uint256 triggerPrice,uint256 leverage,uint256 slippageBps,bool reduceOnly,uint256 nonce,uint256 deadline)';

// Full typehash for PermitWitnessTransferFrom with witness
const _PERMIT_TRANSFER_FROM_WITNESS_TYPEHASH_STUB = 
  'PermitWitnessTransferFrom(TokenPermissions permitted,address spender,uint256 nonce,uint256 deadline,';

const FULL_DEPOSIT_TYPEHASH = keccak256(
  toHex(_PERMIT_TRANSFER_FROM_WITNESS_TYPEHASH_STUB + DEPOSIT_PERMIT2_WITNESS_TYPE)
);

const FULL_TRADE_TYPEHASH = keccak256(
  toHex(_PERMIT_TRANSFER_FROM_WITNESS_TYPEHASH_STUB + TRADE_PERMIT2_WITNESS_TYPE)
);

// Intent type hashes
const DEPOSIT_INTENT_TYPEHASH = keccak256(
  toHex('DepositIntent(uint256 nonce,uint256 deadline)')
);

const TRADE_INTENT_TYPEHASH = keccak256(
  toHex('TradeIntent(uint256 marketId,uint8 orderType,uint8 side,uint256 size,uint256 limitPrice,uint256 triggerPrice,uint256 leverage,uint256 slippageBps,bool reduceOnly,uint256 nonce,uint256 deadline)')
);

const WITHDRAW_INTENT_TYPEHASH = keccak256(
  toHex('WithdrawIntent(uint256 amount,address recipient,uint256 nonce,uint256 deadline)')
);

// PerpRouter EIP-712 domain (for withdrawal signatures)
let PERP_ROUTER_DOMAIN_SEPARATOR: `0x${string}` = '0x';

async function main() {
  console.log('============================================');
  console.log('  Beyond Perps - Integration Test');
  console.log('============================================\n');

  // Setup clients
  const publicClient = createPublicClient({
    chain: { ...mainnet, id: 1 },
    transport: http(RPC_URL),
  });

  // Check anvil is running
  try {
    const blockNumber = await publicClient.getBlockNumber();
    console.log(`✅ Connected to Anvil (block: ${blockNumber})`);
  } catch {
    console.error('❌ Cannot connect to Anvil. Make sure it\'s running on', RPC_URL);
    process.exit(1);
  }

  // Get Permit2 domain separator
  const permit2Abi = parseAbi(['function DOMAIN_SEPARATOR() view returns (bytes32)']);
  PERMIT2_DOMAIN_SEPARATOR = await publicClient.readContract({
    address: PERMIT2,
    abi: permit2Abi,
    functionName: 'DOMAIN_SEPARATOR',
  }) as `0x${string}`;
  console.log(`✅ Permit2 domain separator: ${PERMIT2_DOMAIN_SEPARATOR.slice(0, 10)}...`);

  // Get PerpRouter domain separator for withdrawal signatures
  const perpRouterAbi = parseAbi(['function DOMAIN_SEPARATOR() view returns (bytes32)']);
  PERP_ROUTER_DOMAIN_SEPARATOR = await publicClient.readContract({
    address: CONTRACTS.perpRouter,
    abi: perpRouterAbi,
    functionName: 'DOMAIN_SEPARATOR',
  }) as `0x${string}`;
  console.log(`✅ PerpRouter domain separator: ${PERP_ROUTER_DOMAIN_SEPARATOR.slice(0, 10)}...`);

  // Check matching engine is running
  try {
    const health = await fetch(`${API_URL}/system/health`);
    if (!health.ok) throw new Error('Health check failed');
    console.log('✅ Matching engine is running');
  } catch {
    console.error('❌ Cannot connect to matching engine. Make sure it\'s running.');
    console.error('   Run: cd matching-engine && npm run dev');
    process.exit(1);
  }

  // Step 1: Setup - Deal USDC to traders and approve Permit2
  console.log('\n=== Step 1: Setup ===\n');
  await setupTraders(publicClient);

  // Step 2: Add LP liquidity
  console.log('\n=== Step 2: Add LP Liquidity ===\n');
  await addLPLiquidity(publicClient);

  // Step 3: Set initial price
  console.log('\n=== Step 3: Set Initial Price ===\n');
  await setPrice(ETH_GAS_MARKET_ID, INITIAL_GAS_PRICE);

  // Step 4: Submit deposits via API
  console.log('\n=== Step 4: Submit Deposits ===\n');
  await submitDeposits();

  // Wait for batch processing
  await sleep(3000);

  // Step 5: Check account balances
  console.log('\n=== Step 5: Check Balances ===\n');
  await checkBalances();

  // Step 6: Submit trades
  console.log('\n=== Step 6: Submit Trades ===\n');
  await submitTrades();

  // Wait for settlement
  await sleep(3000);

  // Step 7: Check positions
  console.log('\n=== Step 7: Check Positions ===\n');
  await checkPositions();

  // Step 8: Move price and check PnL
  console.log('\n=== Step 8: Price Movement ===\n');
  const newPrice = 35n * 10n ** 18n; // 35 gwei
  await setPrice(ETH_GAS_MARKET_ID, newPrice);
  await sleep(1000);
  await checkPositions();

  // Step 9: Test withdrawal
  console.log('\n=== Step 9: Test Withdrawal ===\n');
  await testWithdrawal(publicClient);

  console.log('\n============================================');
  console.log('  Integration Test Complete!');
  console.log('============================================\n');
}

async function setupTraders(publicClient: ReturnType<typeof createPublicClient>) {
  const usdcAbi = parseAbi([
    'function balanceOf(address) view returns (uint256)',
    'function approve(address, uint256) returns (bool)',
    'function allowance(address, address) view returns (uint256)',
  ]);

  for (const [name, account] of Object.entries(ACCOUNTS)) {
    if (name === 'deployer' || name === 'operator') continue;

    const walletClient = createWalletClient({
      account: privateKeyToAccount(account.privateKey),
      chain: { ...mainnet, id: 1 },
      transport: http(RPC_URL),
    });

    const amount = 100_000n * 10n ** BigInt(USDC_DECIMALS);
    
    // First, deal ETH to the account for gas (needed for approve tx)
    try {
      const ethAmount = 10n * 10n ** 18n; // 10 ETH
      await fetch(RPC_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          method: 'anvil_setBalance',
          params: [account.address, `0x${ethAmount.toString(16)}`],
          id: 1,
        }),
      });
      console.log(`✅ ${name}: Dealt 10 ETH for gas`);
    } catch (e) {
      console.log(`⚠️  ${name}: Could not deal ETH:`, e);
    }
    
    // Deal USDC using Anvil's anvil_setStorageAt
    // USDC balance slot is 9
    try {
      const balanceSlot = keccak256(
        encodeAbiParameters(
          parseAbiParameters('address, uint256'),
          [account.address as `0x${string}`, 9n]
        )
      );
      
      // Set balance via anvil_setStorageAt
      await fetch(RPC_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          method: 'anvil_setStorageAt',
          params: [
            USDC,
            balanceSlot,
            encodeAbiParameters(parseAbiParameters('uint256'), [amount]),
          ],
          id: 1,
        }),
      });
      
      // Verify balance
      const balance = await publicClient.readContract({
        address: USDC,
        abi: usdcAbi,
        functionName: 'balanceOf',
        args: [account.address as `0x${string}`],
      });
      
      console.log(`✅ ${name}: Dealt ${formatUnits(balance, USDC_DECIMALS)} USDC`);
    } catch (e) {
      console.log(`⚠️  ${name}: Could not deal USDC:`, e);
    }
    
    // Approve Permit2
    try {
      const hash = await walletClient.writeContract({
        address: USDC,
        abi: usdcAbi,
        functionName: 'approve',
        args: [PERMIT2, 2n ** 256n - 1n],
      });
      
      // Wait for the transaction to be mined
      await publicClient.waitForTransactionReceipt({ hash });
      
      // Verify allowance
      const allowance = await publicClient.readContract({
        address: USDC,
        abi: usdcAbi,
        functionName: 'allowance',
        args: [account.address as `0x${string}`, PERMIT2],
      });
      
      console.log(`✅ ${name}: Approved Permit2 (allowance: ${formatUnits(allowance, USDC_DECIMALS)})`);
    } catch (e: any) {
      console.log(`⚠️  ${name}: Could not approve Permit2:`, e.message || e);
    }
  }
}

async function addLPLiquidity(publicClient: ReturnType<typeof createPublicClient>) {
  const lpAccount = ACCOUNTS.lpProvider;
  const depositAmount = 50_000n * 10n ** BigInt(USDC_DECIMALS); // 50k USDC
  
  const usdcAbi = parseAbi([
    'function approve(address, uint256) returns (bool)',
    'function balanceOf(address) view returns (uint256)',
  ]);
  
  const lpVaultAbi = parseAbi([
    'function deposit(uint256 marketId, uint256 amount) returns (uint256 shares)',
    'function getPoolState(uint256 marketId) view returns (uint256 totalLiquidity, uint256 availableLiquidity, uint256 totalShares, int256 accumulatedPnL, uint256 lastUpdateTime)',
  ]);
  
  const walletClient = createWalletClient({
    account: privateKeyToAccount(lpAccount.privateKey),
    chain: { ...mainnet, id: 1 },
    transport: http(RPC_URL),
  });
  
  try {
    // Check LP provider USDC balance
    const balance = await publicClient.readContract({
      address: USDC,
      abi: usdcAbi,
      functionName: 'balanceOf',
      args: [lpAccount.address as `0x${string}`],
    });
    
    console.log(`LP Provider USDC balance: ${formatUnits(balance, USDC_DECIMALS)}`);
    
    if (balance < depositAmount) {
      console.log(`⚠️  LP Provider needs more USDC (has ${formatUnits(balance, USDC_DECIMALS)}, needs ${formatUnits(depositAmount, USDC_DECIMALS)})`);
      return;
    }
    
    // Approve LPVault to spend USDC
    const approveHash = await walletClient.writeContract({
      address: USDC,
      abi: usdcAbi,
      functionName: 'approve',
      args: [CONTRACTS.lpVault, depositAmount],
    });
    await publicClient.waitForTransactionReceipt({ hash: approveHash });
    console.log(`✅ LP Provider approved LPVault`);
    
    // Deposit to LPVault for market 1
    const depositHash = await walletClient.writeContract({
      address: CONTRACTS.lpVault,
      abi: lpVaultAbi,
      functionName: 'deposit',
      args: [ETH_GAS_MARKET_ID, depositAmount],
    });
    await publicClient.waitForTransactionReceipt({ hash: depositHash });
    console.log(`✅ LP Provider deposited ${formatUnits(depositAmount, USDC_DECIMALS)} USDC to Market ${ETH_GAS_MARKET_ID}`);
    
    // Verify pool state
    const poolState = await publicClient.readContract({
      address: CONTRACTS.lpVault,
      abi: lpVaultAbi,
      functionName: 'getPoolState',
      args: [ETH_GAS_MARKET_ID],
    });
    
    console.log(`✅ Pool State: totalLiquidity=${formatUnits(poolState[0], USDC_DECIMALS)}, availableLiquidity=${formatUnits(poolState[1], USDC_DECIMALS)}`);
    
  } catch (e: any) {
    console.log(`⚠️  LP liquidity deposit failed:`, e.message || e);
  }
}

async function setPrice(marketId: bigint, price: bigint) {
  try {
    const response = await fetch(`${API_URL}/markets/${marketId}/price`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ price: price.toString() }),
    });
    
    if (response.ok) {
      console.log(`✅ Set price for market ${marketId}: ${formatUnits(price, 18)} gwei`);
    } else {
      console.log(`⚠️  Could not set price: ${await response.text()}`);
    }
  } catch (e) {
    console.log(`⚠️  Price update failed:`, e);
  }
}

async function submitDeposits() {
  for (const [name, account] of Object.entries(ACCOUNTS)) {
    if (name === 'deployer' || name === 'operator' || name === 'lpProvider') continue;

    const depositAmount = 10_000n * 10n ** BigInt(USDC_DECIMALS); // 10k USDC
    const deadline = BigInt(Math.floor(Date.now() / 1000) + 3600);
    const nonce = BigInt(Date.now());

    // Sign deposit permit using exact Permit2 format
    const signature = await signDepositPermit(
      account.privateKey,
      {
        token: USDC,
        amount: depositAmount,
      },
      nonce,
      deadline,
      { nonce: nonce + 1n, deadline }
    );

    // Submit to API
    try {
      const response = await fetch(`${API_URL}/deposits/submit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          depositor: account.address,
          permit: {
            token: USDC,
            amount: depositAmount.toString(),
            nonce: nonce.toString(),
            deadline: deadline.toString(),
          },
          intent: {
            nonce: (nonce + 1n).toString(),
            deadline: deadline.toString(),
          },
          signature,
        }),
      });

      const result = await response.json();
      console.log(`${name}: Deposit submitted -`, (result as { status: string }).status);
    } catch (e) {
      console.log(`${name}: Deposit failed -`, e);
    }
  }
}

async function submitTrades() {
  // Trader1: LONG position
  await submitTrade(ACCOUNTS.trader1, 'LONG', 1n * PRECISION, 10);
  
  // Trader2: SHORT position
  await submitTrade(ACCOUNTS.trader2, 'SHORT', 1n * PRECISION, 10);
}

async function submitTrade(
  account: { address: string; privateKey: `0x${string}` },
  side: 'LONG' | 'SHORT',
  size: bigint,
  leverage: number
) {
  const deadline = BigInt(Math.floor(Date.now() / 1000) + 3600);
  const nonce = BigInt(Date.now());
  
  const limitPrice = side === 'LONG' 
    ? INITIAL_GAS_PRICE * 110n / 100n  // 10% above for long
    : INITIAL_GAS_PRICE * 90n / 100n;  // 10% below for short

  const signature = await signTradePermit(
    account.privateKey,
    { token: USDC, amount: 0n },
    nonce,
    deadline,
    {
      marketId: ETH_GAS_MARKET_ID,
      orderType: 0, // MARKET
      side: side === 'LONG' ? 0 : 1,
      size,
      limitPrice,
      triggerPrice: 0n,
      leverage: BigInt(leverage),
      slippageBps: 100n,
      reduceOnly: false,
      nonce: nonce + 1n,
      deadline,
    }
  );

  try {
    const response = await fetch(`${API_URL}/orders/lp-trade`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        trader: account.address,
        marketId: ETH_GAS_MARKET_ID.toString(),
        side,
        orderType: 'MARKET',
        size: size.toString(),
        limitPrice: limitPrice.toString(),
        leverage,
        slippageBps: 100,
        reduceOnly: false,
        permit: {
          token: USDC,
          amount: '0',
          nonce: nonce.toString(),
          deadline: deadline.toString(),
        },
        intent: {
          nonce: (nonce + 1n).toString(),
          deadline: deadline.toString(),
        },
        signature,
      }),
    });

    const result = await response.json();
    console.log(`${account.address.slice(0, 8)}...: ${side} order -`, (result as { status: string }).status);
  } catch (e) {
    console.log(`Trade failed:`, e);
  }
}

async function checkBalances() {
  for (const [name, account] of Object.entries(ACCOUNTS)) {
    if (name === 'deployer' || name === 'operator' || name === 'lpProvider') continue;

    try {
      const response = await fetch(`${API_URL}/accounts/${account.address}/collateral`);
      const data = await response.json() as { collateral: string; availableBalance: string };
      
      console.log(`${name}:`);
      console.log(`  Collateral: ${formatUnits(BigInt(data.collateral), USDC_DECIMALS)} USDC`);
      console.log(`  Available: ${formatUnits(BigInt(data.availableBalance), USDC_DECIMALS)} USDC`);
    } catch (e) {
      console.log(`${name}: Could not fetch balance`);
    }
  }
}

async function checkPositions() {
  for (const [name, account] of Object.entries(ACCOUNTS)) {
    if (name === 'deployer' || name === 'operator' || name === 'lpProvider') continue;

    try {
      const response = await fetch(`${API_URL}/accounts/${account.address}/position/${ETH_GAS_MARKET_ID}`);
      const data = await response.json() as { position: { size: string; avgEntryPrice: string; unrealizedPnL: string } };
      
      const pos = data.position;
      const size = BigInt(pos.size);
      
      if (size !== 0n) {
        const posSide = size > 0n ? 'LONG' : 'SHORT';
        const absSize = size > 0n ? size : -size;
        
        console.log(`${name}:`);
        console.log(`  Position: ${posSide} ${formatUnits(absSize, 18)} units`);
        console.log(`  Entry Price: ${formatUnits(BigInt(pos.avgEntryPrice), 18)} gwei`);
        console.log(`  Unrealized PnL: ${formatUnits(BigInt(pos.unrealizedPnL), USDC_DECIMALS)} USDC`);
      } else {
        console.log(`${name}: No position`);
      }
    } catch (e) {
      console.log(`${name}: Could not fetch position`);
    }
  }
}

// ============ Signature Helpers - Exact Permit2 Format ============

/**
 * Sign a deposit permit using the exact Permit2 signature format.
 * This matches how PerpRouter calls Permit2.permitWitnessTransferFrom
 */
async function signDepositPermit(
  privateKey: `0x${string}`,
  permitted: { token: `0x${string}`; amount: bigint },
  nonce: bigint,
  deadline: bigint,
  intent: { nonce: bigint; deadline: bigint }
): Promise<`0x${string}`> {
  // 1. Hash the TokenPermissions struct
  const tokenPermissionsHash = keccak256(
    encodeAbiParameters(
      parseAbiParameters('bytes32, address, uint256'),
      [_TOKEN_PERMISSIONS_TYPEHASH, permitted.token, permitted.amount]
    )
  );

  // 2. Hash the DepositIntent witness (this is what gets passed as `witness` to Permit2)
  const witnessHash = keccak256(
    encodeAbiParameters(
      parseAbiParameters('bytes32, uint256, uint256'),
      [DEPOSIT_INTENT_TYPEHASH, intent.nonce, intent.deadline]
    )
  );

  // 3. Build the full struct hash using the full typehash
  // PermitWitnessTransferFrom(TokenPermissions permitted, address spender, uint256 nonce, uint256 deadline, DepositIntent witness)
  const structHash = keccak256(
    encodeAbiParameters(
      parseAbiParameters('bytes32, bytes32, address, uint256, uint256, bytes32'),
      [
        FULL_DEPOSIT_TYPEHASH,
        tokenPermissionsHash,
        CONTRACTS.perpRouter,  // spender
        nonce,
        deadline,
        witnessHash
      ]
    )
  );

  // 4. Build the EIP-712 digest
  const digest = keccak256(
    concat([
      toHex('\x19\x01'),
      PERMIT2_DOMAIN_SEPARATOR,
      structHash
    ])
  );

  // 5. Sign the digest
  const sig = await sign({ hash: digest, privateKey });
  
  // Convert to packed signature format (r, s, v)
  return concat([sig.r, sig.s, toHex(sig.v ?? 27n, { size: 1 })]) as `0x${string}`;
}

/**
 * Sign a trade permit using the exact Permit2 signature format.
 */
async function signTradePermit(
  privateKey: `0x${string}`,
  permitted: { token: `0x${string}`; amount: bigint },
  nonce: bigint,
  deadline: bigint,
  intent: {
    marketId: bigint;
    orderType: number;
    side: number;
    size: bigint;
    limitPrice: bigint;
    triggerPrice: bigint;
    leverage: bigint;
    slippageBps: bigint;
    reduceOnly: boolean;
    nonce: bigint;
    deadline: bigint;
  }
): Promise<`0x${string}`> {
  // 1. Hash the TokenPermissions struct
  const tokenPermissionsHash = keccak256(
    encodeAbiParameters(
      parseAbiParameters('bytes32, address, uint256'),
      [_TOKEN_PERMISSIONS_TYPEHASH, permitted.token, permitted.amount]
    )
  );

  // 2. Hash the TradeIntent witness
  const witnessHash = keccak256(
    encodeAbiParameters(
      parseAbiParameters('bytes32, uint256, uint8, uint8, uint256, uint256, uint256, uint256, uint256, bool, uint256, uint256'),
      [
        TRADE_INTENT_TYPEHASH,
        intent.marketId,
        intent.orderType,
        intent.side,
        intent.size,
        intent.limitPrice,
        intent.triggerPrice,
        intent.leverage,
        intent.slippageBps,
        intent.reduceOnly,
        intent.nonce,
        intent.deadline,
      ]
    )
  );

  // 3. Build the full struct hash
  const structHash = keccak256(
    encodeAbiParameters(
      parseAbiParameters('bytes32, bytes32, address, uint256, uint256, bytes32'),
      [
        FULL_TRADE_TYPEHASH,
        tokenPermissionsHash,
        CONTRACTS.perpRouter,
        nonce,
        deadline,
        witnessHash
      ]
    )
  );

  // 4. Build the EIP-712 digest
  const digest = keccak256(
    concat([
      toHex('\x19\x01'),
      PERMIT2_DOMAIN_SEPARATOR,
      structHash
    ])
  );

  // 5. Sign the digest
  const sig = await sign({ hash: digest, privateKey });
  
  return concat([sig.r, sig.s, toHex(sig.v ?? 27n, { size: 1 })]) as `0x${string}`;
}

async function signWithdrawIntent(
  privateKey: `0x${string}`,
  intent: {
    amount: bigint;
    recipient: `0x${string}`;
    nonce: bigint;
    deadline: bigint;
  }
): Promise<`0x${string}`> {
  // Build the struct hash
  const structHash = keccak256(
    encodeAbiParameters(
      parseAbiParameters('bytes32, uint256, address, uint256, uint256'),
      [
        WITHDRAW_INTENT_TYPEHASH,
        intent.amount,
        intent.recipient,
        intent.nonce,
        intent.deadline,
      ]
    )
  );

  // Build the EIP-712 digest using PerpRouter domain
  // Format: 0x1901 || domainSeparator || structHash
  const digest = keccak256(
    concat([
      '0x1901' as `0x${string}`,
      PERP_ROUTER_DOMAIN_SEPARATOR,
      structHash
    ])
  );

  // Sign the digest
  const sig = await sign({ hash: digest, privateKey });
  
  return concat([sig.r, sig.s, toHex(sig.v ?? 27n, { size: 1 })]) as `0x${string}`;
}

async function testWithdrawal(publicClient: ReturnType<typeof createPublicClient>) {
  const account = ACCOUNTS.trader1;
  const withdrawAmount = 1000n * 10n ** BigInt(USDC_DECIMALS); // 1000 USDC
  const deadline = BigInt(Math.floor(Date.now() / 1000) + 3600);
  const nonce = BigInt(Date.now());

  console.log(`Testing withdrawal for ${account.address}`);
  console.log(`  Amount: ${withdrawAmount.toString()} (1000 USDC)`);

  // Check balance before
  const usdcAbi = parseAbi(['function balanceOf(address) view returns (uint256)']);
  const balanceBefore = await publicClient.readContract({
    address: USDC,
    abi: usdcAbi,
    functionName: 'balanceOf',
    args: [account.address as `0x${string}`],
  });
  console.log(`  USDC balance before: ${balanceBefore.toString()}`);

  // Check available balance on-chain
  const availableResponse = await fetch(`${API_URL}/withdrawals/available/${account.address}`);
  const availableData = await availableResponse.json() as { availableBalance: string };
  console.log(`  Available for withdrawal: ${availableData.availableBalance}`);

  // Sign withdrawal intent
  const signature = await signWithdrawIntent(account.privateKey, {
    amount: withdrawAmount,
    recipient: account.address as `0x${string}`,
    nonce,
    deadline,
  });

  // Submit withdrawal via API
  try {
    const response = await fetch(`${API_URL}/withdrawals/submit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        owner: account.address,
        intent: {
          amount: withdrawAmount.toString(),
          recipient: account.address,
          nonce: nonce.toString(),
          deadline: deadline.toString(),
        },
        signature,
      }),
    });

    const result = await response.json() as { success: boolean; txHash?: string; error?: string };
    
    if (result.success) {
      console.log(`✅ Withdrawal submitted! TxHash: ${result.txHash}`);

      // Wait for confirmation
      await sleep(2000);

      // Check balance after
      const balanceAfter = await publicClient.readContract({
        address: USDC,
        abi: usdcAbi,
        functionName: 'balanceOf',
        args: [account.address as `0x${string}`],
      });
      console.log(`  USDC balance after: ${balanceAfter.toString()}`);
      console.log(`  Withdrawn: ${(balanceAfter - balanceBefore).toString()}`);

      if (balanceAfter > balanceBefore) {
        console.log('✅ Withdrawal successful - USDC received!');
      } else {
        console.log('⚠️  Balance unchanged - check transaction');
      }
    } else {
      console.log(`❌ Withdrawal failed: ${result.error}`);
    }
  } catch (e) {
    console.log(`❌ Withdrawal request failed:`, e);
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Run
main().catch(console.error);
