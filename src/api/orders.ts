import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { z } from 'zod';
import { matchingEngine } from '../engine/index.js';
import { priceService } from '../services/index.js';
import {
  Order,
  OrderType,
  Side,
  OrderStatus,
  SubmitOrderRequest,
} from '../types/index.js';
import pino from 'pino';

const logger = pino({ name: 'OrderRoutes' });

// Validation schemas
const submitOrderSchema = z.object({
  trader: z.string().regex(/^0x[a-fA-F0-9]{40}$/),
  marketId: z.string(),
  side: z.enum(['LONG', 'SHORT']),
  orderType: z.enum(['MARKET', 'LIMIT', 'STOP_MARKET', 'STOP_LIMIT']),
  size: z.string(),
  limitPrice: z.string().optional(),
  triggerPrice: z.string().optional(),
  leverage: z.number().min(1).max(100),
  slippageBps: z.number().optional().default(100),
  reduceOnly: z.boolean().optional().default(false),
  permit: z.object({
    token: z.string().regex(/^0x[a-fA-F0-9]{40}$/),
    amount: z.string(),
    nonce: z.string(),
    deadline: z.string(),
  }),
  intent: z.object({
    nonce: z.string(),
    deadline: z.string(),
  }),
  signature: z.string().regex(/^0x[a-fA-F0-9]+$/),
});

const cancelOrderSchema = z.object({
  marketId: z.string(),
  orderId: z.string(),
});

export async function orderRoutes(fastify: FastifyInstance): Promise<void> {
  /**
   * Submit a new order
   */
  fastify.post('/submit', async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      const body = submitOrderSchema.parse(request.body);

      // Generate order ID
      const orderId = `${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;

      // Parse order type
      const orderTypeMap: Record<string, OrderType> = {
        MARKET: OrderType.MARKET,
        LIMIT: OrderType.LIMIT,
        STOP_MARKET: OrderType.STOP_MARKET,
        STOP_LIMIT: OrderType.STOP_LIMIT,
      };

      // Parse side
      const sideMap: Record<string, Side> = {
        LONG: Side.LONG,
        SHORT: Side.SHORT,
      };

      // Get current price for market orders
      const marketId = BigInt(body.marketId);
      let limitPrice = body.limitPrice ? BigInt(body.limitPrice) : 0n;
      
      if (body.orderType === 'MARKET' && limitPrice === 0n) {
        const currentPrice = priceService.getPrice(marketId);
        if (currentPrice) {
          // Set limit price with slippage for market orders
          const slippage = BigInt(body.slippageBps);
          limitPrice = body.side === 'LONG'
            ? (currentPrice * (10000n + slippage)) / 10000n
            : (currentPrice * (10000n - slippage)) / 10000n;
        }
      }

      // Build order object
      const order: Order = {
        id: orderId,
        trader: body.trader as `0x${string}`,
        marketId,
        side: sideMap[body.side],
        orderType: orderTypeMap[body.orderType],
        size: BigInt(body.size),
        remainingSize: BigInt(body.size),
        limitPrice,
        triggerPrice: body.triggerPrice ? BigInt(body.triggerPrice) : 0n,
        leverage: BigInt(body.leverage),
        slippageBps: BigInt(body.slippageBps),
        reduceOnly: body.reduceOnly,
        status: OrderStatus.PENDING,
        permit: {
          permitted: {
            token: body.permit.token as `0x${string}`,
            amount: BigInt(body.permit.amount),
          },
          nonce: BigInt(body.permit.nonce),
          deadline: BigInt(body.permit.deadline),
        },
        intent: {
          marketId,
          orderType: orderTypeMap[body.orderType],
          side: sideMap[body.side],
          size: BigInt(body.size),
          limitPrice,
          triggerPrice: body.triggerPrice ? BigInt(body.triggerPrice) : 0n,
          leverage: BigInt(body.leverage),
          slippageBps: BigInt(body.slippageBps),
          reduceOnly: body.reduceOnly,
          nonce: BigInt(body.intent.nonce),
          deadline: BigInt(body.intent.deadline),
        },
        signature: body.signature as `0x${string}`,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };

      // Check if this should go to LP or order book
      const book = matchingEngine.getOrderBook(marketId);
      const depth = book.getDepth(1);
      
      // If no liquidity in book, route to LP
      if (depth.bids.length === 0 && depth.asks.length === 0) {
        matchingEngine.submitLPTrade(order);
        
        return reply.send({
          success: true,
          orderId,
          status: 'FILLED_LP',
          message: 'Order filled against LP pool',
        });
      }

      // Submit to matching engine
      const { matches } = matchingEngine.submitOrder(order);

      logger.info({
        orderId,
        trader: body.trader,
        matches: matches.length,
        status: order.status,
      }, 'Order processed');

      return reply.send({
        success: true,
        orderId,
        status: order.status,
        matches: matches.map((m) => ({
          matchId: m.id,
          price: m.executionPrice.toString(),
          size: m.executionSize.toString(),
        })),
      });
    } catch (error) {
      if (error instanceof z.ZodError) {
        return reply.status(400).send({
          success: false,
          error: 'Validation error',
          details: error.errors,
        });
      }
      
      logger.error({ error }, 'Error submitting order');
      return reply.status(500).send({
        success: false,
        error: 'Internal server error',
      });
    }
  });

  /**
   * Cancel an order
   */
  fastify.post('/cancel', async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      const body = cancelOrderSchema.parse(request.body);
      
      const order = matchingEngine.cancelOrder(
        BigInt(body.marketId),
        body.orderId
      );

      if (!order) {
        return reply.status(404).send({
          success: false,
          error: 'Order not found',
        });
      }

      return reply.send({
        success: true,
        orderId: order.id,
        status: order.status,
      });
    } catch (error) {
      if (error instanceof z.ZodError) {
        return reply.status(400).send({
          success: false,
          error: 'Validation error',
          details: error.errors,
        });
      }
      
      logger.error({ error }, 'Error cancelling order');
      return reply.status(500).send({
        success: false,
        error: 'Internal server error',
      });
    }
  });

  /**
   * Get orders for a trader
   */
  fastify.get('/trader/:address', async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      const { address } = request.params as { address: string };
      const { marketId } = request.query as { marketId?: string };

      const orders = matchingEngine.getTraderOrders(
        address as `0x${string}`,
        marketId ? BigInt(marketId) : undefined
      );

      return reply.send({
        success: true,
        orders: orders.map((o) => ({
          orderId: o.id,
          marketId: o.marketId.toString(),
          side: o.side === Side.LONG ? 'LONG' : 'SHORT',
          orderType: OrderType[o.orderType],
          size: o.size.toString(),
          remainingSize: o.remainingSize.toString(),
          limitPrice: o.limitPrice.toString(),
          status: o.status,
          createdAt: o.createdAt,
        })),
      });
    } catch (error) {
      logger.error({ error }, 'Error getting trader orders');
      return reply.status(500).send({
        success: false,
        error: 'Internal server error',
      });
    }
  });

  /**
   * Submit LP trade directly
   */
  fastify.post('/lp-trade', async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      const body = submitOrderSchema.parse(request.body);

      const orderId = `lp-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
      const marketId = BigInt(body.marketId);

      const orderTypeMap: Record<string, OrderType> = {
        MARKET: OrderType.MARKET,
        LIMIT: OrderType.LIMIT,
        STOP_MARKET: OrderType.STOP_MARKET,
        STOP_LIMIT: OrderType.STOP_LIMIT,
      };

      const sideMap: Record<string, Side> = {
        LONG: Side.LONG,
        SHORT: Side.SHORT,
      };

      const currentPrice = priceService.getPrice(marketId);
      if (!currentPrice) {
        return reply.status(400).send({
          success: false,
          error: 'No price available for market',
        });
      }

      const order: Order = {
        id: orderId,
        trader: body.trader as `0x${string}`,
        marketId,
        side: sideMap[body.side],
        orderType: OrderType.MARKET,
        size: BigInt(body.size),
        remainingSize: BigInt(body.size),
        limitPrice: body.limitPrice ? BigInt(body.limitPrice) : currentPrice,
        triggerPrice: body.triggerPrice ? BigInt(body.triggerPrice) : 0n,
        leverage: BigInt(body.leverage),
        slippageBps: BigInt(body.slippageBps),
        reduceOnly: body.reduceOnly,
        status: OrderStatus.PENDING,
        permit: {
          permitted: {
            token: body.permit.token as `0x${string}`,
            amount: BigInt(body.permit.amount),
          },
          nonce: BigInt(body.permit.nonce),
          deadline: BigInt(body.permit.deadline),
        },
        intent: {
          marketId,
          orderType: orderTypeMap[body.orderType],
          side: sideMap[body.side],
          size: BigInt(body.size),
          // Use the signed values from the request, not server-generated values
          limitPrice: body.limitPrice ? BigInt(body.limitPrice) : currentPrice,
          triggerPrice: body.triggerPrice ? BigInt(body.triggerPrice) : 0n,
          leverage: BigInt(body.leverage),
          slippageBps: BigInt(body.slippageBps),
          reduceOnly: body.reduceOnly,
          nonce: BigInt(body.intent.nonce),
          deadline: BigInt(body.intent.deadline),
        },
        signature: body.signature as `0x${string}`,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };

      matchingEngine.submitLPTrade(order);

      return reply.send({
        success: true,
        orderId,
        status: 'QUEUED',
        executionPrice: currentPrice.toString(),
        message: 'LP trade queued for settlement',
      });
    } catch (error) {
      if (error instanceof z.ZodError) {
        return reply.status(400).send({
          success: false,
          error: 'Validation error',
          details: error.errors,
        });
      }
      
      logger.error({ error }, 'Error submitting LP trade');
      return reply.status(500).send({
        success: false,
        error: 'Internal server error',
      });
    }
  });
}
