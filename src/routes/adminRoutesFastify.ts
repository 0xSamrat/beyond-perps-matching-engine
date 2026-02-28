import { FastifyInstance } from 'fastify';
import { z } from 'zod';
import pino from 'pino';
import { marketRepository, type MarketDocument, type OracleConfig } from '../repositories/marketRepository.js';
import {
  oracleFeedsService,
  createGasPriceFeed,
  createGoldApiFeed,
  createCustomApiFeed,
} from '../services/oracleFeeds.js';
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

// ============ Route Registration ============

export async function registerAdminRoutes(fastify: FastifyInstance) {
  // Admin auth hook
  fastify.addHook('preHandler', async (request, reply) => {
    const adminAddress = request.headers['x-admin-address'] as string;
    
    // For development: allow if admin address matches config
    if (config.admin.walletAddress) {
      if (adminAddress?.toLowerCase() !== config.admin.walletAddress.toLowerCase()) {
        reply.status(401).send({ error: 'Unauthorized: Invalid admin address' });
        return;
      }
    }
  });

  /**
   * GET /admin/markets
   */
  fastify.get('/markets', async (request, reply) => {
    try {
      const query = request.query as { includeInactive?: string };
      const includeInactive = query.includeInactive === 'true';
      const markets = await marketRepository.getAllMarkets(includeInactive);
      
      return { success: true, data: markets };
    } catch (error) {
      logger.error({ error }, 'Failed to get markets');
      reply.status(500).send({ error: 'Failed to get markets' });
    }
  });

  /**
   * GET /admin/markets/next-id
   */
  fastify.get('/markets/next-id', async (request, reply) => {
    try {
      const nextId = await marketRepository.getNextMarketId();
      return { success: true, data: { nextMarketId: nextId } };
    } catch (error) {
      logger.error({ error }, 'Failed to get next market ID');
      reply.status(500).send({ error: 'Failed to get next market ID' });
    }
  });

  /**
   * GET /admin/markets/:marketId
   */
  fastify.get('/markets/:marketId', async (request, reply) => {
    try {
      const params = request.params as { marketId: string };
      const marketId = parseInt(params.marketId);
      const market = await marketRepository.getMarketById(marketId);
      
      if (!market) {
        reply.status(404).send({ error: 'Market not found' });
        return;
      }
      
      return { success: true, data: market };
    } catch (error) {
      logger.error({ error }, 'Failed to get market');
      reply.status(500).send({ error: 'Failed to get market' });
    }
  });

  /**
   * POST /admin/markets
   */
  fastify.post('/markets', async (request, reply) => {
    try {
      const result = createMarketSchema.safeParse(request.body);
      
      if (!result.success) {
        reply.status(400).send({ error: 'Validation error', details: result.error.format() });
        return;
      }
      
      const data = result.data;
      const adminAddress = request.headers['x-admin-address'] as string || 'unknown';
      
      // Check if symbol already exists
      if (await marketRepository.symbolExists(data.symbol)) {
        reply.status(400).send({ error: `Symbol ${data.symbol} already exists` });
        return;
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
      
      logger.info({
        marketId,
        symbol: data.symbol,
        oracleType: data.oracle.oracleType,
      }, 'Market created');
      
      reply.status(201).send({
        success: true,
        data: savedMarket,
        message: `Market ${data.symbol} created with ID ${marketId}. Use the deploy endpoint to configure on-chain.`,
      });
    } catch (error) {
      logger.error({ error }, 'Failed to create market');
      reply.status(500).send({ error: 'Failed to create market' });
    }
  });

  /**
   * PUT /admin/markets/:marketId
   */
  fastify.put('/markets/:marketId', async (request, reply) => {
    try {
      const params = request.params as { marketId: string };
      const marketId = parseInt(params.marketId);
      const updates = request.body as Partial<MarketDocument>;
      
      const existing = await marketRepository.getMarketById(marketId);
      if (!existing) {
        reply.status(404).send({ error: 'Market not found' });
        return;
      }
      
      const success = await marketRepository.updateMarket(marketId, updates);
      
      if (!success) {
        reply.status(500).send({ error: 'Failed to update market' });
        return;
      }
      
      const updatedMarket = await marketRepository.getMarketById(marketId);
      
      return { success: true, data: updatedMarket };
    } catch (error) {
      logger.error({ error }, 'Failed to update market');
      reply.status(500).send({ error: 'Failed to update market' });
    }
  });

  /**
   * POST /admin/markets/:marketId/toggle
   */
  fastify.post('/markets/:marketId/toggle', async (request, reply) => {
    try {
      const params = request.params as { marketId: string };
      const marketId = parseInt(params.marketId);
      
      const existing = await marketRepository.getMarketById(marketId);
      if (!existing) {
        reply.status(404).send({ error: 'Market not found' });
        return;
      }
      
      const newStatus = !existing.isActive;
      await marketRepository.setMarketActive(marketId, newStatus);
      
      // Enable/disable oracle feed
      if (newStatus) {
        oracleFeedsService.enableFeed(BigInt(marketId));
      } else {
        oracleFeedsService.disableFeed(BigInt(marketId));
      }
      
      return { success: true, data: { marketId, isActive: newStatus } };
    } catch (error) {
      logger.error({ error }, 'Failed to toggle market');
      reply.status(500).send({ error: 'Failed to toggle market' });
    }
  });

  /**
   * POST /admin/markets/:marketId/deploy
   */
  fastify.post('/markets/:marketId/deploy', async (request, reply) => {
    try {
      const params = request.params as { marketId: string };
      const marketId = parseInt(params.marketId);
      
      const market = await marketRepository.getMarketById(marketId);
      if (!market) {
        reply.status(404).send({ error: 'Market not found' });
        return;
      }
      
      if (market.deployedOnChain) {
        reply.status(400).send({ error: 'Market already deployed on-chain' });
        return;
      }
      
      const deploymentData = generateDeploymentData(market);
      
      return {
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
      };
    } catch (error) {
      logger.error({ error }, 'Failed to generate deployment data');
      reply.status(500).send({ error: 'Failed to generate deployment data' });
    }
  });

  /**
   * POST /admin/markets/:marketId/confirm-deploy
   */
  fastify.post('/markets/:marketId/confirm-deploy', async (request, reply) => {
    try {
      const params = request.params as { marketId: string };
      const marketId = parseInt(params.marketId);
      const body = request.body as { txHash?: string };
      const txHash = body.txHash;
      
      if (!txHash) {
        reply.status(400).send({ error: 'txHash required' });
        return;
      }
      
      const market = await marketRepository.getMarketById(marketId);
      if (!market) {
        reply.status(404).send({ error: 'Market not found' });
        return;
      }
      
      await marketRepository.markDeployed(marketId, txHash);
      
      return { success: true, data: { marketId, deployedOnChain: true, txHash } };
    } catch (error) {
      logger.error({ error }, 'Failed to confirm deployment');
      reply.status(500).send({ error: 'Failed to confirm deployment' });
    }
  });

  /**
   * POST /admin/oracle/trigger/:marketId
   */
  fastify.post('/oracle/trigger/:marketId', async (request, reply) => {
    try {
      const params = request.params as { marketId: string };
      const marketId = parseInt(params.marketId);
      
      await oracleFeedsService.triggerUpdate(BigInt(marketId));
      
      const priceData = oracleFeedsService.getPrice(BigInt(marketId));
      
      return {
        success: true,
        data: {
          marketId,
          price: priceData?.price.toString(),
          timestamp: priceData?.timestamp,
        },
      };
    } catch (error) {
      logger.error({ error }, 'Failed to trigger price update');
      reply.status(500).send({ error: 'Failed to trigger price update' });
    }
  });

  /**
   * GET /admin/oracle/feeds
   */
  fastify.get('/oracle/feeds', async (request, reply) => {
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
      
      return { success: true, data: feedsWithPrices };
    } catch (error) {
      logger.error({ error }, 'Failed to get oracle feeds');
      reply.status(500).send({ error: 'Failed to get oracle feeds' });
    }
  });

  /**
   * POST /admin/oracle/submit-onchain
   */
  fastify.post('/oracle/submit-onchain', async (request, reply) => {
    try {
      const body = request.body as { enabled?: boolean };
      const enabled = body.enabled === true;
      
      oracleFeedsService.setSubmitOnChain(enabled);
      
      return { success: true, data: { submitOnChain: enabled } };
    } catch (error) {
      logger.error({ error }, 'Failed to update on-chain submission');
      reply.status(500).send({ error: 'Failed to update on-chain submission' });
    }
  });
}
