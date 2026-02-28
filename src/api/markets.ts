import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { blockchainService } from '../services/index.js';
import { matchingEngine } from '../engine/index.js';
import { priceService } from '../services/index.js';
import pino from 'pino';

const logger = pino({ name: 'MarketRoutes' });

export async function marketRoutes(fastify: FastifyInstance): Promise<void> {
  /**
   * Get all markets
   */
  fastify.get('/', async (_request: FastifyRequest, reply: FastifyReply) => {
    try {
      const stats = matchingEngine.getStats();
      const markets = [];

      for (const [marketIdStr, bookStats] of Object.entries(stats.markets)) {
        const marketId = BigInt(marketIdStr);
        
        try {
          const config = await blockchainService.getMarketConfig(marketId);
          const [longOI, shortOI] = await blockchainService.getOpenInterest(marketId);
          const priceData = matchingEngine.getPrice(marketId);

          markets.push({
            id: marketIdStr,
            name: config.name,
            symbol: config.symbol,
            isActive: config.isActive,
            maxLeverage: Number(config.maxLeverage),
            currentPrice: priceData?.price.toString() ?? '0',
            bestBid: bookStats.bestBid,
            bestAsk: bookStats.bestAsk,
            spread: bookStats.spread,
            openInterestLong: longOI.toString(),
            openInterestShort: shortOI.toString(),
            totalBidOrders: bookStats.totalBidOrders,
            totalAskOrders: bookStats.totalAskOrders,
          });
        } catch (error) {
          logger.warn({ error, marketId: marketIdStr }, 'Failed to fetch market data');
        }
      }

      return reply.send({
        success: true,
        markets,
      });
    } catch (error) {
      logger.error({ error }, 'Error getting markets');
      return reply.status(500).send({
        success: false,
        error: 'Internal server error',
      });
    }
  });

  /**
   * Get market by ID
   */
  fastify.get('/:marketId', async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      const { marketId } = request.params as { marketId: string };
      const id = BigInt(marketId);

      const config = await blockchainService.getMarketConfig(id);
      const [longOI, shortOI] = await blockchainService.getOpenInterest(id);
      const liquidity = await blockchainService.getAvailableLiquidity(id);
      const priceData = matchingEngine.getPrice(id);
      const book = matchingEngine.getOrderBook(id);
      const depth = book.getDepth(20);

      return reply.send({
        success: true,
        market: {
          id: marketId,
          name: config.name,
          symbol: config.symbol,
          isActive: config.isActive,
          maxLeverage: Number(config.maxLeverage),
          initialMarginBps: Number(config.initialMarginBps),
          maintenanceMarginBps: Number(config.maintenanceMarginBps),
          makerFeeBps: Number(config.makerFeeBps),
          takerFeeBps: Number(config.takerFeeBps),
          currentPrice: priceData?.price.toString() ?? '0',
          priceTimestamp: priceData?.timestamp ?? 0,
          bestBid: book.getBestBid()?.toString() ?? null,
          bestAsk: book.getBestAsk()?.toString() ?? null,
          spread: book.getSpread()?.toString() ?? null,
          midPrice: book.getMidPrice()?.toString() ?? null,
          openInterestLong: longOI.toString(),
          openInterestShort: shortOI.toString(),
          availableLiquidity: liquidity.toString(),
          orderBook: {
            bids: depth.bids.map((l) => ({
              price: l.price.toString(),
              size: l.totalSize.toString(),
              orders: l.orders.length,
            })),
            asks: depth.asks.map((l) => ({
              price: l.price.toString(),
              size: l.totalSize.toString(),
              orders: l.orders.length,
            })),
          },
        },
      });
    } catch (error) {
      logger.error({ error }, 'Error getting market');
      return reply.status(500).send({
        success: false,
        error: 'Internal server error',
      });
    }
  });

  /**
   * Get order book depth
   */
  fastify.get('/:marketId/orderbook', async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      const { marketId } = request.params as { marketId: string };
      const { levels } = request.query as { levels?: string };
      
      const id = BigInt(marketId);
      const numLevels = levels ? parseInt(levels) : 20;

      const depth = matchingEngine.getOrderBookDepth(id, numLevels);

      if (!depth) {
        return reply.status(404).send({
          success: false,
          error: 'Market not found',
        });
      }

      return reply.send({
        success: true,
        marketId,
        bids: depth.bids.map((l) => ({
          price: l.price.toString(),
          size: l.totalSize.toString(),
          orders: l.orders.length,
        })),
        asks: depth.asks.map((l) => ({
          price: l.price.toString(),
          size: l.totalSize.toString(),
          orders: l.orders.length,
        })),
      });
    } catch (error) {
      logger.error({ error }, 'Error getting order book');
      return reply.status(500).send({
        success: false,
        error: 'Internal server error',
      });
    }
  });

  /**
   * Get current price
   */
  fastify.get('/:marketId/price', async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      const { marketId } = request.params as { marketId: string };
      const id = BigInt(marketId);

      const priceData = matchingEngine.getPrice(id);
      const book = matchingEngine.getOrderBook(id);

      return reply.send({
        success: true,
        marketId,
        indexPrice: priceData?.price.toString() ?? '0',
        indexTimestamp: priceData?.timestamp ?? 0,
        bestBid: book.getBestBid()?.toString() ?? null,
        bestAsk: book.getBestAsk()?.toString() ?? null,
        midPrice: book.getMidPrice()?.toString() ?? null,
        spread: book.getSpread()?.toString() ?? null,
      });
    } catch (error) {
      logger.error({ error }, 'Error getting price');
      return reply.status(500).send({
        success: false,
        error: 'Internal server error',
      });
    }
  });

  /**
   * Set price (updates both in-memory and on-chain oracle)
   */
  fastify.post('/:marketId/price', async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      const { marketId } = request.params as { marketId: string };
      const { price, onchainOnly } = request.body as { price: string; onchainOnly?: boolean };
      
      const id = BigInt(marketId);
      const priceValue = BigInt(price);
      
      // Update in-memory price service (for matching engine)
      if (!onchainOnly) {
        priceService.setMockPrice(id, priceValue);
      }
      
      // Update on-chain oracle adapter
      try {
        const txHash = await blockchainService.updateOraclePrice(id, priceValue);
        logger.info({ marketId, price, txHash }, 'On-chain oracle price updated');
        
        return reply.send({
          success: true,
          marketId,
          price,
          txHash,
        });
      } catch (oracleError: any) {
        logger.error({ error: oracleError }, 'Failed to update on-chain oracle');
        // Still return success for in-memory update
        return reply.send({
          success: true,
          marketId,
          price,
          warning: 'In-memory price updated but on-chain oracle failed: ' + (oracleError?.shortMessage || oracleError?.message),
        });
      }
    } catch (error) {
      logger.error({ error }, 'Error setting price');
      return reply.status(500).send({
        success: false,
        error: 'Internal server error',
      });
    }
  });
}
