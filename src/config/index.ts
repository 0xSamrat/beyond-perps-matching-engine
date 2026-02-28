import { z } from 'zod';
import dotenv from 'dotenv';

dotenv.config();

const envSchema = z.object({
  // Server
  PORT: z.string().default('3000'),
  HOST: z.string().default('0.0.0.0'),
  
  // Blockchain
  RPC_URL: z.string(),
  CHAIN_ID: z.string().default('56'),
  
  // Contracts
  PERP_ROUTER_ADDRESS: z.string(),
  ACCOUNT_MANAGER_ADDRESS: z.string(),
  MARKET_MANAGER_ADDRESS: z.string(),
  ORACLE_ADAPTER_ADDRESS: z.string(),
  LP_VAULT_ADDRESS: z.string(),
  FUNDING_MANAGER_ADDRESS: z.string().optional(),
  USDC_ADDRESS: z.string(),
  PERMIT2_ADDRESS: z.string().default('0x000000000022D473030F116dDEE9F6B43aC78BA3'),
  
  // Operator
  OPERATOR_PRIVATE_KEY: z.string(),
  
  // Redis (optional)
  REDIS_URL: z.string().optional(),
  
  // MongoDB
  MONGODB_URI: z.string(),
  MONGODB_DB_NAME: z.string().default('beyond_perps'),
  
  // Matching Engine
  BATCH_INTERVAL_MS: z.string().default('1000'),
  MAX_BATCH_SIZE: z.string().default('50'),
  PRICE_STALENESS_MS: z.string().default('5000'),
  
  // Oracle Feeds
  ORACLE_SUBMIT_ONCHAIN: z.string().default('false'),
  ORACLE_UPDATE_INTERVAL_MS: z.string().default('3600000'), // 1 hour default
  
  // Gas Price Feed RPCs (optional, comma-separated for multiple chains)
  BNB_TESTNET_RPC_URL: z.string().optional(),
  ETH_MAINNET_RPC_URL: z.string().optional(),
  ETH_SEPOLIA_RPC_URL: z.string().optional(),
  
  // Gold API
  GOLD_API_KEY: z.string().optional(),
  
  // Admin
  ADMIN_WALLET_ADDRESS: z.string().optional(),
});

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  console.error('❌ Invalid environment variables:', parsed.error.format());
  process.exit(1);
}

export const config = {
  server: {
    port: parseInt(parsed.data.PORT),
    host: parsed.data.HOST,
  },
  blockchain: {
    rpcUrl: parsed.data.RPC_URL,
    chainId: parseInt(parsed.data.CHAIN_ID),
  },
  contracts: {
    perpRouter: parsed.data.PERP_ROUTER_ADDRESS as `0x${string}`,
    accountManager: parsed.data.ACCOUNT_MANAGER_ADDRESS as `0x${string}`,
    marketManager: parsed.data.MARKET_MANAGER_ADDRESS as `0x${string}`,
    oracleAdapter: parsed.data.ORACLE_ADAPTER_ADDRESS as `0x${string}`,
    lpVault: parsed.data.LP_VAULT_ADDRESS as `0x${string}`,
    fundingManager: parsed.data.FUNDING_MANAGER_ADDRESS as `0x${string}` | undefined,
    usdc: parsed.data.USDC_ADDRESS as `0x${string}`,
    permit2: parsed.data.PERMIT2_ADDRESS as `0x${string}`,
  },
  operator: {
    privateKey: parsed.data.OPERATOR_PRIVATE_KEY as `0x${string}`,
  },
  redis: {
    url: parsed.data.REDIS_URL,
  },
  mongodb: {
    uri: parsed.data.MONGODB_URI,
    dbName: parsed.data.MONGODB_DB_NAME,
  },
  matchingEngine: {
    batchIntervalMs: parseInt(parsed.data.BATCH_INTERVAL_MS),
    maxBatchSize: parseInt(parsed.data.MAX_BATCH_SIZE),
    stalenessMs: parseInt(parsed.data.PRICE_STALENESS_MS),
  },
  oracleFeeds: {
    submitOnChain: parsed.data.ORACLE_SUBMIT_ONCHAIN === 'true',
    updateIntervalMs: parseInt(parsed.data.ORACLE_UPDATE_INTERVAL_MS),
    bnbTestnetRpcUrl: parsed.data.BNB_TESTNET_RPC_URL,
    ethMainnetRpcUrl: parsed.data.ETH_MAINNET_RPC_URL,
    ethSepoliaRpcUrl: parsed.data.ETH_SEPOLIA_RPC_URL,
    goldApiKey: parsed.data.GOLD_API_KEY,
  },
  admin: {
    walletAddress: parsed.data.ADMIN_WALLET_ADDRESS as `0x${string}` | undefined,
  },
};
