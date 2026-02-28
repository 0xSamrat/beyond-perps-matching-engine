/**
 * Trade Price API Routes
 * 
 * Simple REST endpoints for fetching trade prices:
 * 
 * GET /api/v1/trades/prices                    - Get all recent trade prices
 * GET /api/v1/trades/prices/:marketId          - Get trade prices by market
 * GET /api/v1/trades/prices/:marketId/latest   - Get latest trade price
 */

import type { FastifyInstance } from 'fastify';
import { tradePriceRepository } from '../repositories/tradePriceRepository.js';

interface MarketParams {
  marketId: string;
}

interface QueryOptions {
  startTime?: string;
  endTime?: string;
  limit?: string;
}

export async function registerTradePriceRoutes(app: FastifyInstance): Promise<void> {
  
  /**
   * GET /api/v1/trades/prices
   * Get all recent trade prices
   */
  app.get<{ Querystring: { limit?: string } }>(
    '/api/v1/trades/prices',
    async (request) => {
      const limit = parseInt(request.query.limit || '100');
      const trades = await tradePriceRepository.getAllTrades(limit);
      
      return {
        success: true,
        count: trades.length,
        data: trades.map(t => ({
          marketId: t.marketId,
          price: t.price,
          timestamp: t.timestamp,
        })),
      };
    }
  );
  
  /**
   * GET /api/v1/trades/prices/:marketId
   * Get trade prices by market
   */
  app.get<{ Params: MarketParams; Querystring: QueryOptions }>(
    '/api/v1/trades/prices/:marketId',
    async (request) => {
      const { marketId } = request.params;
      const { startTime, endTime, limit } = request.query;
      
      const trades = await tradePriceRepository.getTradesByMarket(marketId, {
        startTime: startTime ? parseInt(startTime) : undefined,
        endTime: endTime ? parseInt(endTime) : undefined,
        limit: limit ? parseInt(limit) : 1000,
      });
      
      return {
        success: true,
        marketId,
        count: trades.length,
        data: trades.map(t => ({
          price: t.price,
          timestamp: t.timestamp,
        })),
      };
    }
  );
  
  /**
   * GET /api/v1/trades/prices/:marketId/latest
   * Get latest trade price for a market
   */
  app.get<{ Params: MarketParams }>(
    '/api/v1/trades/prices/:marketId/latest',
    async (request, reply) => {
      const { marketId } = request.params;
      const trade = await tradePriceRepository.getLatestTradePrice(marketId);
      
      if (!trade) {
        return reply.status(404).send({
          success: false,
          error: `No trades found for market ${marketId}`,
        });
      }
      
      return {
        success: true,
        data: {
          marketId: trade.marketId,
          price: trade.price,
          timestamp: trade.timestamp,
        },
      };
    }
  );
  
  console.log('[TradePriceAPI] Trade price routes registered');
}

export default registerTradePriceRoutes;
