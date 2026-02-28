import pino from 'pino';
import { EventEmitter } from 'events';
import { orderRepository } from '../repositories/index.js';
import { tradePriceRepository } from '../repositories/tradePriceRepository.js';
import {
  Order,
  Match,
  OrderStatus,
  Side,
  OrderType,
} from '../types/index.js';

const logger = pino({ name: 'MongoOrderMatcher' });

/**
 * MongoDB-backed Order Matcher
 * 
 * This service handles order matching using MongoDB as the persistent store.
 * Orders are stored in MongoDB and retrieved for matching when new orders arrive.
 */
export class MongoOrderMatcher extends EventEmitter {
  
  /**
   * Process an incoming order:
   * 1. Find matching orders from MongoDB
   * 2. Match in memory
   * 3. Update MongoDB with results
   * 4. Store unmatched remainder
   */
  async processOrder(order: Order): Promise<{
    matches: Match[];
    fullyFilled: boolean;
    storedInBook: boolean;
  }> {
    const matches: Match[] = [];
    let fullyFilled = false;
    let storedInBook = false;

    logger.info({
      orderId: order.id,
      marketId: order.marketId.toString(),
      side: order.side === Side.LONG ? 'LONG' : 'SHORT',
      size: order.size.toString(),
      limitPrice: order.limitPrice.toString(),
      orderType: OrderType[order.orderType],
    }, 'Processing order');

    // Market orders - match immediately
    if (order.orderType === OrderType.MARKET) {
      const result = await this.matchMarketOrder(order);
      matches.push(...result);
      
      if (order.remainingSize === 0n) {
        order.status = OrderStatus.FILLED;
        fullyFilled = true;
      } else {
        // Market orders that can't be filled are cancelled
        order.status = OrderStatus.CANCELLED;
        this.emit('orderCancelled', order);
      }
    }

    // Limit orders - match then store remainder
    if (order.orderType === OrderType.LIMIT) {
      const result = await this.matchLimitOrder(order);
      matches.push(...result);

      if (order.remainingSize === 0n) {
        order.status = OrderStatus.FILLED;
        fullyFilled = true;
      } else {
        // Store unmatched remainder in MongoDB
        order.status = OrderStatus.PENDING;
        await orderRepository.insertOrder(order);
        storedInBook = true;
        
        this.emit('orderAdded', order);
        logger.info({
          orderId: order.id,
          remainingSize: order.remainingSize.toString(),
        }, 'Order added to book');
      }
    }

    // Stop orders - store waiting for trigger
    if (order.orderType === OrderType.STOP_MARKET || order.orderType === OrderType.STOP_LIMIT) {
      order.status = OrderStatus.PENDING;
      await orderRepository.insertOrder(order);
      storedInBook = true;
      this.emit('orderAdded', order);
    }

    // Emit matches
    for (const match of matches) {
      this.emit('match', match);
    }

    logger.info({
      orderId: order.id,
      matchCount: matches.length,
      fullyFilled,
      storedInBook,
    }, 'Order processed');

    return { matches, fullyFilled, storedInBook };
  }

  /**
   * Match a market order against orders in MongoDB
   */
  private async matchMarketOrder(takerOrder: Order): Promise<Match[]> {
    // For market orders, use a very high/low limit price to match any available order
    const effectivePrice = takerOrder.side === Side.LONG
      ? BigInt('0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF') // Max price for buys
      : 0n; // Min price for sells

    return this.matchAgainstBook(takerOrder, effectivePrice);
  }

  /**
   * Match a limit order against orders in MongoDB
   */
  private async matchLimitOrder(takerOrder: Order): Promise<Match[]> {
    return this.matchAgainstBook(takerOrder, takerOrder.limitPrice);
  }

  /**
   * Core matching logic - fetches orders from MongoDB and matches
   */
  private async matchAgainstBook(
    takerOrder: Order,
    limitPrice: bigint
  ): Promise<Match[]> {
    const matches: Match[] = [];
    const orderUpdates: Array<{
      orderId: string;
      remainingSize: bigint;
      status: OrderStatus;
    }> = [];

    // Fetch matching orders from MongoDB
    const makerOrders = await orderRepository.findMatchingOrders(
      takerOrder.marketId,
      takerOrder.side,
      limitPrice,
      100 // Fetch up to 100 matching orders
    );

    logger.debug({
      takerOrderId: takerOrder.id,
      makerOrderCount: makerOrders.length,
    }, 'Found maker orders');

    // Process matches
    for (const makerOrder of makerOrders) {
      if (takerOrder.remainingSize === 0n) break;

      // Skip self-trade
      if (makerOrder.trader === takerOrder.trader) continue;

      // Determine execution price (maker's price - price improvement for taker)
      const executionPrice = makerOrder.limitPrice;

      // Determine match size
      const matchSize = takerOrder.remainingSize < makerOrder.remainingSize
        ? takerOrder.remainingSize
        : makerOrder.remainingSize;

      // Create match record
      const match: Match = {
        id: `${Date.now()}-${Math.random().toString(36).substr(2, 9)}`,
        makerOrder,
        takerOrder,
        executionPrice,
        executionSize: matchSize,
        makerFee: 0n, // Calculated by contract
        takerFee: 0n,
        timestamp: Date.now(),
      };
      matches.push(match);

      // Update order sizes
      takerOrder.remainingSize -= matchSize;
      makerOrder.remainingSize -= matchSize;

      // Update taker status
      if (takerOrder.remainingSize === 0n) {
        takerOrder.status = OrderStatus.FILLED;
      } else {
        takerOrder.status = OrderStatus.PARTIALLY_FILLED;
      }

      // Track maker order updates
      if (makerOrder.remainingSize === 0n) {
        makerOrder.status = OrderStatus.FILLED;
        orderUpdates.push({
          orderId: makerOrder.id,
          remainingSize: 0n,
          status: OrderStatus.FILLED,
        });
      } else {
        makerOrder.status = OrderStatus.PARTIALLY_FILLED;
        orderUpdates.push({
          orderId: makerOrder.id,
          remainingSize: makerOrder.remainingSize,
          status: OrderStatus.PARTIALLY_FILLED,
        });
      }

      logger.info({
        matchId: match.id,
        maker: makerOrder.trader,
        taker: takerOrder.trader,
        price: executionPrice.toString(),
        size: matchSize.toString(),
      }, 'Match created');

      // Record trade price to MongoDB
      tradePriceRepository.recordTradePrice(
        takerOrder.intent.marketId.toString(),
        executionPrice.toString(),
        Date.now()
      ).catch(err => logger.error({ err }, 'Failed to record trade price'));
    }

    // Bulk update maker orders in MongoDB
    if (orderUpdates.length > 0) {
      await orderRepository.bulkUpdateOrders(orderUpdates);
      
      // Delete fully filled orders
      for (const update of orderUpdates) {
        if (update.status === OrderStatus.FILLED) {
          await orderRepository.deleteOrder(update.orderId);
        }
      }
    }

    return matches;
  }

  /**
   * Cancel an order
   */
  async cancelOrder(orderId: string): Promise<Order | null> {
    const order = await orderRepository.cancelOrder(orderId);
    
    if (order) {
      this.emit('orderCancelled', order);
    }
    
    return order;
  }

  /**
   * Get orders by trader
   */
  async getOrdersByTrader(trader: `0x${string}`): Promise<Order[]> {
    return orderRepository.getOrdersByTrader(trader);
  }

  /**
   * Get order by ID
   */
  async getOrderById(orderId: string): Promise<Order | null> {
    return orderRepository.getOrderById(orderId);
  }

  /**
   * Get pending orders for a market
   */
  async getPendingOrders(marketId: bigint): Promise<Order[]> {
    return orderRepository.getPendingOrdersByMarket(marketId);
  }

  /**
   * Get order book depth
   */
  async getOrderBookDepth(marketId: bigint, levels: number = 10) {
    return orderRepository.getOrderBookDepth(marketId, levels);
  }

  /**
   * Clean up expired orders
   */
  async cleanupExpiredOrders(): Promise<number> {
    const expiredCount = await orderRepository.cleanupExpiredOrders();
    
    if (expiredCount > 0) {
      this.emit('ordersExpired', { count: expiredCount });
    }
    
    return expiredCount;
  }

  /**
   * Check and trigger stop orders based on price
   */
  async checkStopOrders(marketId: bigint, price: bigint): Promise<Order[]> {
    // TODO: Implement stop order triggering from MongoDB
    // For now, return empty - stop orders need additional logic
    return [];
  }

  /**
   * Get statistics
   */
  async getStats() {
    return orderRepository.getStats();
  }
}

// Export singleton instance
export const mongoOrderMatcher = new MongoOrderMatcher();
