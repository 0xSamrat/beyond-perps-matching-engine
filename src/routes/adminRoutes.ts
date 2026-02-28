import { Hono } from 'hono';
import { z } from 'zod';
import { zValidator } from '@hono/zod-validator';
import pino from 'pino';
import { marketRepository, type MarketDocument, type OracleConfig } from '../repositories/marketRepository.js';
import {
  oracleFeedsService,
  createGasPriceFeed,
  createGoldApiFeed,
  createCustomApiFeed,
} from '../services/oracleFeeds.js';
import { matchingEngine } from '../engine/index.js';
import { config } from '../config/index.js';

const logger = pino({ name: 'AdminRoutes' });

// ============ Validation Schemas ============

const oracleConfigSchema = z.object({
  oracleType: z.enum(['OPERATOR', 'PYTH', 'CUSTOM', 'COMPOSITE']),
  operatorConfig: z.object({
    feedType: z.enum(['gas_price', 'gold_api', 'custom_api']),
    // Gas price
    rpcUrl: z.string().optional(),
    chainId: z.number().optional(),
    priceMultiplier: z.string().optional(),
    // Gold API
    apiKey: z.string().optional(),
    metal: z.enum(['XAU', 'XAG', 'XPT', 'XPD']).optional(),
    currency: z.string().optional(),
    priceField: z.string().optional(),
    // Custom API
    apiUrl: z.string().optional(),
    headers: z.record(z.string()).optional(),
    method: z.enum(['GET', 'POST']).optional(),
    body: z.string().optional(),
    priceJsonPath: z.string().optional(),
    priceDecimals: z.number().optional(),
    // Common
    updateIntervalMs: z.number().min(1000).optional(),
  }).optional(),
  pythFeedId: z.string().optional(),
  customOracleAddress: z.string().optional(),
  componentMarkets: z.array(z.number()).optional(),
  weights: z.array(z.number()).optional(),
  maxStaleness: z.number().min(60).default(300),
  maxDeviationBps: z.number().min(0).max(10000).default(1000),
});

const fundingConfigSchema = z.object({
  intervalSeconds: z.number().min(60).default(3600),
  maxFundingRate: z.string().default('10000000000000000'), // 1e16 = 1%
  minFundingRate: z.string().default('-10000000000000000'),
  fundingRateMultiplier: z.string().default('1000000000000000'), // 1e15
});

const lpPoolConfigSchema = z.object({
  minLiquidity: z.string().default('1000000000'), // 1000 USDC
});

const createMarketSchema = z.object({
  // Basic info
  name: z.string().min(1).max(50),
  symbol: z.string().min(1).max(20).transform(s => s.toUpperCase()),
  description: z.string().max(500).optional(),
  icon: z.string().optional(),
  
  // Market parameters
  maxLeverage: z.number().min(1).max(100).default(20),
  initialMarginBps: z.number().min(100).max(10000).default(1000),
  maintenanceMarginBps: z.number().min(50).max(5000).default(500),
  makerFeeBps: z.number().min(0).max(100).default(2),
  takerFeeBps: z.number().min(0).max(100).default(5),
  maxPositionSize: z.string().default('1000000000000000000000000'), // 1M with 18 decimals
  maxOpenInterest: z.string().default('10000000000000000000000000'), // 10M with 18 decimals
  fundingRateMultiplier: z.string().default('1000000000000000'), // 1e15
  minOrderSize: z.string().default('10000000000000000'), // 0.01 with 18 decimals
  
  // Oracle
  oracle: oracleConfigSchema,
  
  // Funding
  funding: fundingConfigSchema.optional(),
  
  // LP Pool
  lpPool: lpPoolConfigSchema.optional(),
  
  // Display
  pricePrecision: z.number().min(0).max(18).default(2),
  sizePrecision: z.number().min(0).max(18).default(4),
  category: z.enum(['crypto', 'commodity', 'forex', 'index', 'exotic']).default('exotic'),
  tags: z.array(z.string()).default([]),
});

const updateMarketSchema = createMarketSchema.partial().omit({ symbol: true });

// ============ Middleware ============

// Simple admin authentication middleware
// In production, use proper authentication (JWT, wallet signature, etc.)
const adminAuth = async (c: any, next: () => Promise<void>) => {
  const adminAddress = c.req.header('X-Admin-Address');
  const adminSignature = c.req.header('X-Admin-Signature');
  
  // For development: allow if admin address matches config
  if (config.admin.walletAddress) {
    if (adminAddress?.toLowerCase() !== config.admin.walletAddress.toLowerCase()) {
      return c.json({ error: 'Unauthorized: Invalid admin address' }, 401);
    }
  }
  
  // TODO: In production, verify signature
  // const message = `Admin action: ${c.req.method} ${c.req.path}`;
  // const isValid = await verifySignature(message, adminSignature, adminAddress);
  
  await next();
};

// ============ Routes ============

export const adminRoutes = new Hono();

// Apply admin auth to all routes
adminRoutes.use('/*', adminAuth);

/**
 * GET /admin/markets
 * Get all markets (including inactive)
 */
adminRoutes.get('/markets', async (c) => {
  try {
    const includeInactive = c.req.query('includeInactive') === 'true';
    const markets = await marketRepository.getAllMarkets(includeInactive);
    
    return c.json({
      success: true,
      data: markets,
    });
  } catch (error) {
    logger.error({ error }, 'Failed to get markets');
    return c.json({ error: 'Failed to get markets' }, 500);
  }
});

/**
 * GET /admin/markets/:marketId
 * Get market by ID
 */
adminRoutes.get('/markets/:marketId', async (c) => {
  try {
    const marketId = parseInt(c.req.param('marketId'));
    const market = await marketRepository.getMarketById(marketId);
    
    if (!market) {
      return c.json({ error: 'Market not found' }, 404);
    }
    
    return c.json({
      success: true,
      data: market,
    });
  } catch (error) {
    logger.error({ error }, 'Failed to get market');
    return c.json({ error: 'Failed to get market' }, 500);
  }
});

/**
 * GET /admin/markets/next-id
 * Get next available market ID
 */
adminRoutes.get('/markets/next-id', async (c) => {
  try {
    const nextId = await marketRepository.getNextMarketId();
    
    return c.json({
      success: true,
      data: { nextMarketId: nextId },
    });
  } catch (error) {
    logger.error({ error }, 'Failed to get next market ID');
    return c.json({ error: 'Failed to get next market ID' }, 500);
  }
});

/**
 * POST /admin/markets
 * Create a new market
 */
adminRoutes.post('/markets', zValidator('json', createMarketSchema), async (c) => {
  try {
    const data = c.req.valid('json');
    const adminAddress = c.req.header('X-Admin-Address') || 'unknown';
    
    // Check if symbol already exists
    if (await marketRepository.symbolExists(data.symbol)) {
      return c.json({ error: `Symbol ${data.symbol} already exists` }, 400);
    }
    
    // Get next market ID
    const marketId = await marketRepository.getNextMarketId();
    
    // Create market document
    const market: Omit<MarketDocument, '_id' | 'createdAt' | 'updatedAt'> = {
      marketId,
      name: data.name,
      symbol: data.symbol,
      description: data.description,
      icon: data.icon,
      isActive: true,
      
      maxLeverage: data.maxLeverage,
      initialMarginBps: data.initialMarginBps,
      maintenanceMarginBps: data.maintenanceMarginBps,
      makerFeeBps: data.makerFeeBps,
      takerFeeBps: data.takerFeeBps,
      maxPositionSize: data.maxPositionSize,
      maxOpenInterest: data.maxOpenInterest,
      fundingRateMultiplier: data.fundingRateMultiplier,
      minOrderSize: data.minOrderSize,
      
      oracle: data.oracle as OracleConfig,
      
      funding: data.funding || {
        intervalSeconds: 3600,
        maxFundingRate: '10000000000000000',
        minFundingRate: '-10000000000000000',
        fundingRateMultiplier: '1000000000000000',
      },
      
      lpPool: data.lpPool || {
        minLiquidity: '1000000000',
      },
      
      createdBy: adminAddress,
      deployedOnChain: false,
      
      pricePrecision: data.pricePrecision,
      sizePrecision: data.sizePrecision,
      category: data.category,
      tags: data.tags,
    };
    
    // Save to MongoDB
    const savedMarket = await marketRepository.createMarket(market);
    
    // Register oracle feed if OPERATOR type
    if (data.oracle.oracleType === 'OPERATOR' && data.oracle.operatorConfig) {
      registerOracleFeed(savedMarket);
    }
    
    // Order book is created on-demand when first order is submitted
    // No need to explicitly register market in matching engine
    
    logger.info({
      marketId,
      symbol: data.symbol,
      oracleType: data.oracle.oracleType,
    }, 'Market created');
    
    return c.json({
      success: true,
      data: savedMarket,
      message: `Market ${data.symbol} created with ID ${marketId}. Use the deploy endpoint to configure on-chain.`,
    }, 201);
  } catch (error) {
    logger.error({ error }, 'Failed to create market');
    return c.json({ error: 'Failed to create market' }, 500);
  }
});

/**
 * PUT /admin/markets/:marketId
 * Update a market
 */
adminRoutes.put('/markets/:marketId', zValidator('json', updateMarketSchema), async (c) => {
  try {
    const marketId = parseInt(c.req.param('marketId'));
    const updates = c.req.valid('json');
    
    const existing = await marketRepository.getMarketById(marketId);
    if (!existing) {
      return c.json({ error: 'Market not found' }, 404);
    }
    
    const success = await marketRepository.updateMarket(marketId, updates);
    
    if (!success) {
      return c.json({ error: 'Failed to update market' }, 500);
    }
    
    // Re-register oracle feed if config changed
    if (updates.oracle?.oracleType === 'OPERATOR' && updates.oracle?.operatorConfig) {
      const updatedMarket = await marketRepository.getMarketById(marketId);
      if (updatedMarket) {
        oracleFeedsService.disableFeed(BigInt(marketId));
        registerOracleFeed(updatedMarket);
      }
    }
    
    const updatedMarket = await marketRepository.getMarketById(marketId);
    
    return c.json({
      success: true,
      data: updatedMarket,
    });
  } catch (error) {
    logger.error({ error }, 'Failed to update market');
    return c.json({ error: 'Failed to update market' }, 500);
  }
});

/**
 * POST /admin/markets/:marketId/toggle
 * Toggle market active status
 */
adminRoutes.post('/markets/:marketId/toggle', async (c) => {
  try {
    const marketId = parseInt(c.req.param('marketId'));
    
    const existing = await marketRepository.getMarketById(marketId);
    if (!existing) {
      return c.json({ error: 'Market not found' }, 404);
    }
    
    const newStatus = !existing.isActive;
    await marketRepository.setMarketActive(marketId, newStatus);
    
    // Enable/disable oracle feed
    if (newStatus) {
      oracleFeedsService.enableFeed(BigInt(marketId));
    } else {
      oracleFeedsService.disableFeed(BigInt(marketId));
    }
    
    return c.json({
      success: true,
      data: { marketId, isActive: newStatus },
    });
  } catch (error) {
    logger.error({ error }, 'Failed to toggle market');
    return c.json({ error: 'Failed to toggle market' }, 500);
  }
});

/**
 * POST /admin/markets/:marketId/deploy
 * Generate deployment data for on-chain market creation
 * This returns the data needed to deploy via admin wallet
 */
adminRoutes.post('/markets/:marketId/deploy', async (c) => {
  try {
    const marketId = parseInt(c.req.param('marketId'));
    
    const market = await marketRepository.getMarketById(marketId);
    if (!market) {
      return c.json({ error: 'Market not found' }, 404);
    }
    
    if (market.deployedOnChain) {
      return c.json({ error: 'Market already deployed on-chain' }, 400);
    }
    
    // Generate the calldata for on-chain deployment
    // Admin will call these functions from their wallet
    const deploymentData = generateDeploymentData(market);
    
    return c.json({
      success: true,
      data: {
        marketId,
        symbol: market.symbol,
        deploymentSteps: deploymentData,
        instructions: [
          '1. Connect your admin wallet',
          '2. Execute each transaction in order',
          '3. After all transactions confirm, call /admin/markets/:marketId/confirm-deploy with the tx hashes',
        ],
      },
    });
  } catch (error) {
    logger.error({ error }, 'Failed to generate deployment data');
    return c.json({ error: 'Failed to generate deployment data' }, 500);
  }
});

/**
 * POST /admin/markets/:marketId/confirm-deploy
 * Confirm that market has been deployed on-chain
 */
adminRoutes.post('/markets/:marketId/confirm-deploy', async (c) => {
  try {
    const marketId = parseInt(c.req.param('marketId'));
    const body = await c.req.json();
    const txHash = body.txHash as string;
    
    if (!txHash) {
      return c.json({ error: 'txHash required' }, 400);
    }
    
    const market = await marketRepository.getMarketById(marketId);
    if (!market) {
      return c.json({ error: 'Market not found' }, 404);
    }
    
    await marketRepository.markDeployed(marketId, txHash);
    
    return c.json({
      success: true,
      data: { marketId, deployedOnChain: true, txHash },
    });
  } catch (error) {
    logger.error({ error }, 'Failed to confirm deployment');
    return c.json({ error: 'Failed to confirm deployment' }, 500);
  }
});

/**
 * POST /admin/oracle/trigger/:marketId
 * Manually trigger a price update for a market
 */
adminRoutes.post('/oracle/trigger/:marketId', async (c) => {
  try {
    const marketId = parseInt(c.req.param('marketId'));
    
    await oracleFeedsService.triggerUpdate(BigInt(marketId));
    
    const priceData = oracleFeedsService.getPrice(BigInt(marketId));
    
    return c.json({
      success: true,
      data: {
        marketId,
        price: priceData?.price.toString(),
        timestamp: priceData?.timestamp,
      },
    });
  } catch (error) {
    logger.error({ error }, 'Failed to trigger price update');
    return c.json({ error: 'Failed to trigger price update' }, 500);
  }
});

/**
 * GET /admin/oracle/feeds
 * Get all registered oracle feeds
 */
adminRoutes.get('/oracle/feeds', async (c) => {
  try {
    const feeds = oracleFeedsService.getFeeds();
    
    const feedsWithPrices = feeds.map(feed => {
      const priceData = oracleFeedsService.getPrice(feed.marketId);
      return {
        ...feed,
        marketId: feed.marketId.toString(),
        currentPrice: priceData?.price.toString(),
        lastUpdate: priceData?.timestamp,
      };
    });
    
    return c.json({
      success: true,
      data: feedsWithPrices,
    });
  } catch (error) {
    logger.error({ error }, 'Failed to get oracle feeds');
    return c.json({ error: 'Failed to get oracle feeds' }, 500);
  }
});

/**
 * POST /admin/oracle/submit-onchain
 * Toggle on-chain price submission
 */
adminRoutes.post('/oracle/submit-onchain', async (c) => {
  try {
    const body = await c.req.json();
    const enabled = body.enabled === true;
    
    oracleFeedsService.setSubmitOnChain(enabled);
    
    return c.json({
      success: true,
      data: { submitOnChain: enabled },
    });
  } catch (error) {
    logger.error({ error }, 'Failed to update on-chain submission');
    return c.json({ error: 'Failed to update on-chain submission' }, 500);
  }
});

// ============ Helper Functions ============

function registerOracleFeed(market: MarketDocument): void {
  const { oracle, marketId, symbol } = market;
  
  if (oracle.oracleType !== 'OPERATOR' || !oracle.operatorConfig) {
    return;
  }
  
  const operatorConfig = oracle.operatorConfig;
  
  switch (operatorConfig.feedType) {
    case 'gas_price':
      if (operatorConfig.rpcUrl && operatorConfig.chainId) {
        const feed = createGasPriceFeed(
          BigInt(marketId),
          symbol,
          operatorConfig.rpcUrl,
          operatorConfig.chainId,
          {
            updateIntervalMs: operatorConfig.updateIntervalMs,
            priceMultiplier: operatorConfig.priceMultiplier ? BigInt(operatorConfig.priceMultiplier) : undefined,
            enabled: true,
          }
        );
        oracleFeedsService.registerFeed(feed);
      }
      break;
      
    case 'gold_api':
      if (operatorConfig.apiKey) {
        const feed = createGoldApiFeed(
          BigInt(marketId),
          symbol,
          operatorConfig.apiKey,
          {
            metal: operatorConfig.metal as 'XAU' | 'XAG' | 'XPT' | 'XPD',
            currency: operatorConfig.currency,
            priceField: operatorConfig.priceField as 'price' | 'price_gram_24k' | 'price_gram_22k',
            updateIntervalMs: operatorConfig.updateIntervalMs,
            enabled: true,
          }
        );
        oracleFeedsService.registerFeed(feed);
      }
      break;
      
    case 'custom_api':
      if (operatorConfig.apiUrl && operatorConfig.priceJsonPath) {
        const feed = createCustomApiFeed(
          BigInt(marketId),
          symbol,
          operatorConfig.apiUrl,
          operatorConfig.priceJsonPath,
          {
            method: operatorConfig.method,
            headers: operatorConfig.headers,
            body: operatorConfig.body,
            priceDecimals: operatorConfig.priceDecimals,
            updateIntervalMs: operatorConfig.updateIntervalMs,
            enabled: true,
          }
        );
        oracleFeedsService.registerFeed(feed);
      }
      break;
  }
  
  logger.info({
    marketId,
    symbol,
    feedType: operatorConfig.feedType,
  }, 'Oracle feed registered');
}

function generateDeploymentData(market: MarketDocument) {
  const PRECISION = '1000000000000000000'; // 1e18
  
  return {
    // Step 1: Create market in MarketManager
    createMarket: {
      contract: 'MarketManager',
      function: 'createMarket',
      args: {
        marketId: market.marketId,
        config: {
          name: market.name,
          symbol: market.symbol,
          isActive: market.isActive,
          maxLeverage: market.maxLeverage,
          initialMarginBps: market.initialMarginBps,
          maintenanceMarginBps: market.maintenanceMarginBps,
          makerFeeBps: market.makerFeeBps,
          takerFeeBps: market.takerFeeBps,
          maxPositionSize: market.maxPositionSize,
          maxOpenInterest: market.maxOpenInterest,
          fundingRateMultiplier: market.fundingRateMultiplier,
          minOrderSize: market.minOrderSize,
        },
      },
    },
    
    // Step 2: Configure oracle in OracleAdapter
    configureOracle: getOracleDeploymentData(market),
    
    // Step 3: Configure funding in FundingManager
    configureFunding: {
      contract: 'FundingManager',
      function: 'configureFunding',
      args: {
        marketId: market.marketId,
        intervalSeconds: market.funding.intervalSeconds,
        maxFundingRate: market.funding.maxFundingRate,
        minFundingRate: market.funding.minFundingRate,
        fundingRateMultiplier: market.funding.fundingRateMultiplier,
      },
    },
    
    // Step 4: Configure LP pool in LPVault
    configureLPPool: {
      contract: 'LPVault',
      function: 'configureDefaultPool',
      args: {
        marketId: market.marketId,
        minLiquidity: market.lpPool.minLiquidity,
      },
    },
  };
}

function getOracleDeploymentData(market: MarketDocument) {
  const oracle = market.oracle;
  
  switch (oracle.oracleType) {
    case 'OPERATOR':
      return {
        contract: 'OracleAdapter',
        function: 'configureOperatorOracle',
        args: {
          marketId: market.marketId,
          maxStaleness: oracle.maxStaleness,
          maxDeviationBps: oracle.maxDeviationBps,
        },
      };
      
    case 'PYTH':
      return {
        contract: 'OracleAdapter',
        function: 'configurePythOracle',
        args: {
          marketId: market.marketId,
          pythFeedId: oracle.pythFeedId,
          maxStaleness: oracle.maxStaleness,
          maxDeviationBps: oracle.maxDeviationBps,
        },
      };
      
    case 'CUSTOM':
      return {
        contract: 'OracleAdapter',
        function: 'configureCustomOracle',
        args: {
          marketId: market.marketId,
          customOracle: oracle.customOracleAddress,
          maxStaleness: oracle.maxStaleness,
          maxDeviationBps: oracle.maxDeviationBps,
        },
      };
      
    case 'COMPOSITE':
      return {
        contract: 'OracleAdapter',
        function: 'configureCompositeOracle',
        args: {
          marketId: market.marketId,
          componentMarkets: oracle.componentMarkets,
          weights: oracle.weights,
          maxStaleness: oracle.maxStaleness,
        },
      };
      
    default:
      return null;
  }
}

export default adminRoutes;
