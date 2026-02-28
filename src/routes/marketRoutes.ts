import { Hono } from 'hono';
import pino from 'pino';
import { marketRepository } from '../repositories/marketRepository.js';
import { oracleFeedsService } from '../services/oracleFeeds.js';
import { matchingEngine } from '../engine/index.js';

const logger = pino({ name: 'MarketRoutes' });

export const marketRoutes = new Hono();

/**
 * GET /api/v1/markets
 * Get all active markets
 */
marketRoutes.get('/', async (c) => {
  try {
    const markets = await marketRepository.getAllMarkets(false);
    
    // Enrich with current price data
    const enrichedMarkets = markets.map(market => {
      const priceData = oracleFeedsService.getPrice(BigInt(market.marketId));
      const enginePrice = matchingEngine.getPrice(BigInt(market.marketId));
      
      return {
        marketId: market.marketId,
        name: market.name,
        symbol: market.symbol,
        description: market.description,
        icon: market.icon,
        category: market.category,
        tags: market.tags,
        
        // Trading parameters
        maxLeverage: market.maxLeverage,
        makerFeeBps: market.makerFeeBps,
        takerFeeBps: market.takerFeeBps,
        minOrderSize: market.minOrderSize,
        
        // Display settings
        pricePrecision: market.pricePrecision,
        sizePrecision: market.sizePrecision,
        
        // Current price data
        price: priceData?.price.toString() || enginePrice?.price.toString() || null,
        lastPriceUpdate: priceData?.timestamp || null,
        
        // Status
        isActive: market.isActive,
        deployedOnChain: market.deployedOnChain,
      };
    });
    
    return c.json({
      success: true,
      data: enrichedMarkets,
    });
  } catch (error) {
    logger.error({ error }, 'Failed to get markets');
    return c.json({ error: 'Failed to get markets' }, 500);
  }
});

/**
 * GET /api/v1/markets/:marketId
 * Get market by ID
 */
marketRoutes.get('/:marketId', async (c) => {
  try {
    const marketId = parseInt(c.req.param('marketId'));
    const market = await marketRepository.getMarketById(marketId);
    
    if (!market || !market.isActive) {
      return c.json({ error: 'Market not found' }, 404);
    }
    
    const priceData = oracleFeedsService.getPrice(BigInt(marketId));
    const enginePrice = matchingEngine.getPrice(BigInt(marketId));
    const orderBook = matchingEngine.getOrderBook(BigInt(marketId));
    const depth = orderBook.getDepth(10);
    
    return c.json({
      success: true,
      data: {
        marketId: market.marketId,
        name: market.name,
        symbol: market.symbol,
        description: market.description,
        icon: market.icon,
        category: market.category,
        tags: market.tags,
        
        // Trading parameters
        maxLeverage: market.maxLeverage,
        initialMarginBps: market.initialMarginBps,
        maintenanceMarginBps: market.maintenanceMarginBps,
        makerFeeBps: market.makerFeeBps,
        takerFeeBps: market.takerFeeBps,
        maxPositionSize: market.maxPositionSize,
        maxOpenInterest: market.maxOpenInterest,
        minOrderSize: market.minOrderSize,
        
        // Display settings
        pricePrecision: market.pricePrecision,
        sizePrecision: market.sizePrecision,
        
        // Price data
        price: priceData?.price.toString() || enginePrice?.price.toString() || null,
        lastPriceUpdate: priceData?.timestamp || null,
        
        // Order book summary
        orderBook: {
          bestBid: orderBook.getBestBid()?.toString() || null,
          bestAsk: orderBook.getBestAsk()?.toString() || null,
          bidCount: depth.bids.length,
          askCount: depth.asks.length,
        },
        
        // Status
        isActive: market.isActive,
        deployedOnChain: market.deployedOnChain,
      },
    });
  } catch (error) {
    logger.error({ error }, 'Failed to get market');
    return c.json({ error: 'Failed to get market' }, 500);
  }
});

/**
 * GET /api/v1/markets/symbol/:symbol
 * Get market by symbol
 */
marketRoutes.get('/symbol/:symbol', async (c) => {
  try {
    const symbol = c.req.param('symbol').toUpperCase();
    const market = await marketRepository.getMarketBySymbol(symbol);
    
    if (!market || !market.isActive) {
      return c.json({ error: 'Market not found' }, 404);
    }
    
    // Redirect to market by ID
    return c.redirect(`/api/v1/markets/${market.marketId}`);
  } catch (error) {
    logger.error({ error }, 'Failed to get market by symbol');
    return c.json({ error: 'Failed to get market by symbol' }, 500);
  }
});

/**
 * GET /api/v1/markets/category/:category
 * Get markets by category
 */
marketRoutes.get('/category/:category', async (c) => {
  try {
    const category = c.req.param('category') as 'crypto' | 'commodity' | 'forex' | 'index' | 'exotic';
    const validCategories = ['crypto', 'commodity', 'forex', 'index', 'exotic'];
    
    if (!validCategories.includes(category)) {
      return c.json({ error: 'Invalid category' }, 400);
    }
    
    const markets = await marketRepository.getMarketsByCategory(category);
    
    const enrichedMarkets = markets.map(market => {
      const priceData = oracleFeedsService.getPrice(BigInt(market.marketId));
      
      return {
        marketId: market.marketId,
        name: market.name,
        symbol: market.symbol,
        category: market.category,
        price: priceData?.price.toString() || null,
        maxLeverage: market.maxLeverage,
        isActive: market.isActive,
      };
    });
    
    return c.json({
      success: true,
      data: enrichedMarkets,
    });
  } catch (error) {
    logger.error({ error }, 'Failed to get markets by category');
    return c.json({ error: 'Failed to get markets by category' }, 500);
  }
});

/**
 * GET /api/v1/markets/search
 * Search markets
 */
marketRoutes.get('/search', async (c) => {
  try {
    const query = c.req.query('q');
    
    if (!query || query.length < 2) {
      return c.json({ error: 'Query must be at least 2 characters' }, 400);
    }
    
    const markets = await marketRepository.searchMarkets(query);
    
    const results = markets.map(market => ({
      marketId: market.marketId,
      name: market.name,
      symbol: market.symbol,
      category: market.category,
      tags: market.tags,
    }));
    
    return c.json({
      success: true,
      data: results,
    });
  } catch (error) {
    logger.error({ error }, 'Failed to search markets');
    return c.json({ error: 'Failed to search markets' }, 500);
  }
});

export default marketRoutes;
