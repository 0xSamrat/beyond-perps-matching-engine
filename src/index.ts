import Fastify from 'fastify';
import cors from '@fastify/cors';
import websocket from '@fastify/websocket';
import pino from 'pino';

import { config } from './config/index.js';
import { matchingEngine } from './engine/index.js';
import { priceService, mongoDBService, oracleFeedsService } from './services/index.js';
import { orderRepository, marketRepository } from './repositories/index.js';
import { priceHistoryRepository } from './repositories/priceHistoryRepository.js';
import { tradePriceRepository } from './repositories/tradePriceRepository.js';
import { registerPriceHistoryRoutes } from './routes/priceHistoryRoutes.js';
import { registerTradePriceRoutes } from './routes/tradePriceRoutes.js';
import { registerAdminRoutes } from './routes/adminRoutesFastify.js';
import {
  orderRoutes,
  depositRoutes,
  withdrawalRoutes,
  marketRoutes,
  accountRoutes,
  systemRoutes,
  websocketRoutes,
  getClientCount,
} from './api/index.js';

const logger = pino({ name: 'Server' });

async function main() {
  logger.info('Starting Beyond Perps Matching Engine...');

  // Create Fastify instance
  const fastify = Fastify({
    logger: {
      level: 'info',
    },
  });

  // Register plugins
  await fastify.register(cors, {
    origin: true,
    methods: ['GET', 'POST', 'PUT', 'DELETE'],
  });

  await fastify.register(websocket);

  // Register API routes
  await fastify.register(orderRoutes, { prefix: '/api/v1/orders' });
  await fastify.register(depositRoutes, { prefix: '/api/v1/deposits' });
  await fastify.register(withdrawalRoutes, { prefix: '/api/v1/withdrawals' });
  await fastify.register(marketRoutes, { prefix: '/api/v1/markets' });
  await fastify.register(accountRoutes, { prefix: '/api/v1/accounts' });
  await fastify.register(systemRoutes, { prefix: '/api/v1/system' });
  await fastify.register(websocketRoutes, { prefix: '/api/v1/ws' });

  // Root endpoint
  fastify.get('/', async () => {
    return {
      name: 'Beyond Perps Matching Engine',
      version: '1.0.0',
      description: 'Trade Perpetuals on Markets That Don\'t Exist Yet',
      endpoints: {
        orders: '/api/v1/orders',
        deposits: '/api/v1/deposits',
        markets: '/api/v1/markets',
        accounts: '/api/v1/accounts',
        system: '/api/v1/system',
        websocket: '/api/v1/ws/stream',
        priceHistory: {
          markets: '/api/v1/prices/history/markets',
          history: '/api/v1/prices/history/:marketId',
          latest: '/api/v1/prices/history/:marketId/latest',
          candles: '/api/v1/prices/history/:marketId/candles',
          sparkline: '/api/v1/prices/history/:marketId/sparkline',
        },
        tradePrices: {
          all: '/api/v1/trades/prices',
          byMarket: '/api/v1/trades/prices/:marketId',
          latest: '/api/v1/trades/prices/:marketId/latest',
        },
        admin: {
          markets: '/admin/markets',
          createMarket: 'POST /admin/markets',
          oracleFeeds: '/admin/oracle/feeds',
          triggerPriceUpdate: 'POST /admin/oracle/trigger/:marketId',
        },
      },
    };
  });

  // Register admin routes
  await fastify.register(registerAdminRoutes, { prefix: '/admin' });

  // Initialize MongoDB
  await mongoDBService.connect();
  await orderRepository.createIndexes();
  await priceHistoryRepository.initialize();
  await tradePriceRepository.initialize();
  await marketRepository.initialize();
  logger.info('MongoDB initialized with indexes');

  // Register price history routes (MongoDB-based)
  await registerPriceHistoryRoutes(fastify);
  await registerTradePriceRoutes(fastify);

  // Initialize matching engine
  await matchingEngine.initialize();

  // Initialize oracle feeds from database
  await initializeOracleFeeds();

  // Register example price feeds (legacy, for backwards compatibility)
  registerExampleFeeds();

  // Start price service
  priceService.start();

  // Start oracle feeds service
  oracleFeedsService.setSubmitOnChain(config.oracleFeeds.submitOnChain);
  oracleFeedsService.start();

  // Graceful shutdown
  const shutdown = async () => {
    logger.info('Shutting down...');
    
    matchingEngine.stop();
    priceService.stop();
    oracleFeedsService.stop();
    await mongoDBService.disconnect();
    
    await fastify.close();
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  // Start server
  try {
    await fastify.listen({
      port: config.server.port,
      host: config.server.host,
    });

    logger.info(`Server listening on http://${config.server.host}:${config.server.port}`);
    logger.info('WebSocket available at ws://localhost:' + config.server.port + '/api/v1/ws/stream');
    
    // Log stats periodically
    setInterval(() => {
      const stats = matchingEngine.getStats();
      logger.info({
        pendingDeposits: stats.pendingDeposits,
        pendingSettlements: stats.pendingSettlements,
        wsClients: getClientCount(),
      }, 'Engine stats');
    }, 30000);

  } catch (error) {
    logger.error({ error }, 'Failed to start server');
    process.exit(1);
  }
}

/**
 * Register example price feeds for testing
 */
function registerExampleFeeds() {
  const updateInterval = config.oracleFeeds.updateIntervalMs; // 1 hour default from config
  
  // ETH Gas Fee Index
  priceService.registerFeed({
    marketId: 1n,
    symbol: 'ETH-GAS',
    source: 'operator',
    updateIntervalMs: updateInterval,
  });

  // NFT Floor Index (example)
  priceService.registerFeed({
    marketId: 2n,
    symbol: 'NFT-FLOOR',
    source: 'operator',
    updateIntervalMs: updateInterval,
  });

  // Meme Index (example)
  priceService.registerFeed({
    marketId: 3n,
    symbol: 'MEME-INDEX',
    source: 'operator',
    updateIntervalMs: updateInterval,
  });

  // Set initial mock prices for testing
  priceService.setMockPrice(1n, 30n * 10n ** 18n); // 30 gwei
  priceService.setMockPrice(2n, 50n * 10n ** 18n); // 50 ETH floor
  priceService.setMockPrice(3n, 1000n * 10n ** 18n); // Index at 1000
}

/**
 * Initialize oracle feeds from database markets
 * This loads all OPERATOR oracle markets and registers their feeds
 */
async function initializeOracleFeeds() {
  try {
    const operatorMarkets = await marketRepository.getOperatorMarkets();
    
    for (const market of operatorMarkets) {
      const { oracle, marketId, symbol } = market;
      
      if (!oracle.operatorConfig) continue;
      
      const operatorConfig = oracle.operatorConfig;
      
      switch (operatorConfig.feedType) {
        case 'gas_price':
          if (operatorConfig.rpcUrl && operatorConfig.chainId) {
            const { createGasPriceFeed } = await import('./services/oracleFeeds.js');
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
          if (operatorConfig.apiKey || config.oracleFeeds.goldApiKey) {
            const { createGoldApiFeed } = await import('./services/oracleFeeds.js');
            const feed = createGoldApiFeed(
              BigInt(marketId),
              symbol,
              operatorConfig.apiKey || config.oracleFeeds.goldApiKey!,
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
            const { createCustomApiFeed } = await import('./services/oracleFeeds.js');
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
      
      // Order books are created on-demand when first order is submitted
      // No need to explicitly register market in matching engine
    }
    
    logger.info({ count: operatorMarkets.length }, 'Oracle feeds initialized from database');
  } catch (error) {
    logger.error({ error }, 'Failed to initialize oracle feeds from database');
  }
}

// Run
main().catch((error) => {
  logger.error({ error }, 'Fatal error');
  process.exit(1);
});
