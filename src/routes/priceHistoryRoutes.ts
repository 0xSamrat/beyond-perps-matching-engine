/**
 * Price History API Routes (MongoDB)
 * 
 * REST endpoints for fetching historical price data from MongoDB:
 * 
 * GET /api/v1/prices/history/:marketId         - Get price history ticks
 * GET /api/v1/prices/history/:marketId/candles - Get OHLCV candles for charts
 * GET /api/v1/prices/history/:marketId/latest  - Get latest price + 24h stats
 * GET /api/v1/prices/history/:marketId/sparkline - Get recent prices for sparkline
 * GET /api/v1/prices/history/markets           - Get all market summaries
 */

import type { FastifyInstance } from 'fastify';
import { priceHistoryRepository, PriceCandle } from '../repositories/priceHistoryRepository.js';

/**
 * Route parameters
 */
interface MarketParams {
  marketId: string;
}

/**
 * History query parameters
 */
interface HistoryQuery {
  startTime?: string;
  endTime?: string;
  limit?: string;
}

/**
 * Candle query parameters
 */
interface CandleQuery {
  resolution?: '1m' | '5m' | '15m' | '1h' | '4h' | '1d';
  startTime?: string;
  endTime?: string;
  limit?: string;
}

/**
 * Register price history routes
 */
export async function registerPriceHistoryRoutes(app: FastifyInstance): Promise<void> {
  
  /**
   * GET /api/v1/prices/history/markets
   * 
   * Get all market price summaries
   */
  app.get('/api/v1/prices/history/markets', async (_request, reply) => {
    try {
      const summaries = await priceHistoryRepository.getAllMarketSummaries();
      
      // Add market names
      const marketNames: Record<string, string> = {
        '1': 'ETH-GAS',
        '2': 'NFT-FLOOR',
        '3': 'MEME-INDEX',
      };
      
      const markets = summaries.map(s => ({
        ...s,
        name: marketNames[s.marketId] || `Market ${s.marketId}`,
      }));
      
      return {
        success: true,
        data: markets,
      };
    } catch (error) {
      console.error('[PriceHistoryAPI] Error getting market summaries:', error);
      return reply.status(500).send({
        success: false,
        error: 'Failed to get market summaries',
      });
    }
  });
  
  /**
   * GET /api/v1/prices/history/:marketId
   * 
   * Get historical price ticks for a market
   */
  app.get<{
    Params: MarketParams;
    Querystring: HistoryQuery;
  }>('/api/v1/prices/history/:marketId', async (request, reply) => {
    try {
      const { marketId } = request.params;
      const { startTime, endTime, limit } = request.query;
      
      const prices = await priceHistoryRepository.getPriceHistory(marketId, {
        startTime: startTime ? parseInt(startTime) : undefined,
        endTime: endTime ? parseInt(endTime) : undefined,
        limit: limit ? parseInt(limit) : 1000,
      });
      
      return {
        success: true,
        data: {
          marketId,
          count: prices.length,
          prices: prices.map(p => ({
            price: p.price,
            priceUsd: p.priceUsd,
            timestamp: p.timestamp,
            source: p.source,
          })),
        },
      };
    } catch (error) {
      console.error('[PriceHistoryAPI] Error getting price history:', error);
      return reply.status(500).send({
        success: false,
        error: 'Failed to get price history',
      });
    }
  });
  
  /**
   * GET /api/v1/prices/history/:marketId/latest
   * 
   * Get latest price and 24h statistics
   */
  app.get<{
    Params: MarketParams;
  }>('/api/v1/prices/history/:marketId/latest', async (request, reply) => {
    try {
      const { marketId } = request.params;
      
      const summary = await priceHistoryRepository.getLatestPrice(marketId);
      
      if (!summary) {
        return reply.status(404).send({
          success: false,
          error: `No price data found for market ${marketId}`,
        });
      }
      
      // Add market name
      const marketNames: Record<string, string> = {
        '1': 'ETH-GAS',
        '2': 'NFT-FLOOR',
        '3': 'MEME-INDEX',
      };
      
      return {
        success: true,
        data: {
          ...summary,
          name: marketNames[marketId] || `Market ${marketId}`,
        },
      };
    } catch (error) {
      console.error('[PriceHistoryAPI] Error getting latest price:', error);
      return reply.status(500).send({
        success: false,
        error: 'Failed to get latest price',
      });
    }
  });
  
  /**
   * GET /api/v1/prices/history/:marketId/candles
   * 
   * Get OHLCV candles for charting (TradingView compatible)
   */
  app.get<{
    Params: MarketParams;
    Querystring: CandleQuery;
  }>('/api/v1/prices/history/:marketId/candles', async (request, reply) => {
    try {
      const { marketId } = request.params;
      const { resolution = '1h', startTime, endTime, limit } = request.query;
      
      const candles = await priceHistoryRepository.getCandles(marketId, resolution, {
        startTime: startTime ? parseInt(startTime) : undefined,
        endTime: endTime ? parseInt(endTime) : undefined,
        limit: limit ? parseInt(limit) : 500,
      });
      
      // Format for TradingView / charting libraries
      const formattedCandles = candles.map(c => ({
        time: Math.floor(c.timestamp / 1000),  // Unix seconds for TradingView
        open: parseFloat(c.open) / 1e18,
        high: parseFloat(c.high) / 1e18,
        low: parseFloat(c.low) / 1e18,
        close: parseFloat(c.close) / 1e18,
        volume: parseFloat(c.volume || '0'),
      })).reverse();  // Oldest first for charts
      
      return {
        success: true,
        data: {
          marketId,
          resolution,
          count: formattedCandles.length,
          candles: formattedCandles,
        },
      };
    } catch (error) {
      console.error('[PriceHistoryAPI] Error getting candles:', error);
      return reply.status(500).send({
        success: false,
        error: 'Failed to get candles',
      });
    }
  });
  
  /**
   * GET /api/v1/prices/history/:marketId/sparkline
   * 
   * Get recent prices for sparkline mini-charts
   */
  app.get<{
    Params: MarketParams;
    Querystring: { points?: string };
  }>('/api/v1/prices/history/:marketId/sparkline', async (request, reply) => {
    try {
      const { marketId } = request.params;
      const points = parseInt(request.query.points || '50');
      
      const prices = await priceHistoryRepository.getRecentPrices(marketId, points);
      
      return {
        success: true,
        data: {
          marketId,
          prices,
        },
      };
    } catch (error) {
      console.error('[PriceHistoryAPI] Error getting sparkline:', error);
      return reply.status(500).send({
        success: false,
        error: 'Failed to get sparkline data',
      });
    }
  });
  
  console.log('[PriceHistoryAPI] MongoDB price history routes registered');
}

export default registerPriceHistoryRoutes;
