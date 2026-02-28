import { Collection, ObjectId, Filter, UpdateFilter, BulkWriteResult } from 'mongodb';
import pino from 'pino';
import { mongoDBService } from '../services/mongodb.js';
import { Order, OrderStatus, Side, OrderType } from '../types/index.js';

const logger = pino({ name: 'OrderRepository' });

/**
 * MongoDB document structure for orders
 */
export interface OrderDocument {
  _id?: ObjectId;
  orderId: string;
  trader: string;
  marketId: string;
  side: number;
  orderType: number;
  size: string;
  remainingSize: string;
  limitPrice: string;
  triggerPrice: string;
  leverage: string;
  slippageBps: string;
  reduceOnly: boolean;
  status: string;
  deadline: number;
  createdAt: Date;
  updatedAt: Date;
  
  // Full order data for settlement
  intent: {
    marketId: string;
    orderType: number;
    side: number;
    size: string;
    limitPrice: string;
    triggerPrice: string;
    leverage: string;
    slippageBps: string;
    reduceOnly: boolean;
    nonce: string;
    deadline: string;
  };
  permit: {
    permitted: {
      token: string;
      amount: string;
    };
    nonce: string;
    deadline: string;
  };
  signature: string;
}

/**
 * Order Repository - CRUD operations for orders in MongoDB
 */
class OrderRepository {
  private collectionName = 'orders';
  private indexesCreated = false;

  /**
   * Get the orders collection
   */
  private getCollection(): Collection<OrderDocument> {
    return mongoDBService.getCollection<OrderDocument>(this.collectionName);
  }

  /**
   * Create indexes for efficient querying
   * Should be called once on startup
   */
  async createIndexes(): Promise<void> {
    if (this.indexesCreated) return;

    const collection = this.getCollection();

    try {
      // Primary matching index - CRITICAL for performance
      await collection.createIndex(
        {
          marketId: 1,
          side: 1,
          status: 1,
          limitPrice: 1,
          createdAt: 1,
        },
        { name: 'matching_index' }
      );
      logger.info('Created matching_index');

      // Trader orders lookup
      await collection.createIndex(
        { trader: 1, status: 1 },
        { name: 'trader_orders_index' }
      );
      logger.info('Created trader_orders_index');

      // Unique order ID
      await collection.createIndex(
        { orderId: 1 },
        { unique: true, name: 'order_id_unique' }
      );
      logger.info('Created order_id_unique index');

      // TTL index for automatic expiry (deadline is Unix timestamp in seconds)
      // MongoDB TTL uses Date objects, so we'll handle expiry manually
      await collection.createIndex(
        { deadline: 1 },
        { name: 'deadline_index' }
      );
      logger.info('Created deadline_index');

      this.indexesCreated = true;
      logger.info('All indexes created successfully');
    } catch (error) {
      logger.error({ error }, 'Error creating indexes');
      throw error;
    }
  }

  /**
   * Convert Order to MongoDB document
   */
  private orderToDocument(order: Order): OrderDocument {
    return {
      orderId: order.id,
      trader: order.trader,
      marketId: order.marketId.toString(),
      side: order.side,
      orderType: order.orderType,
      size: order.size.toString(),
      remainingSize: order.remainingSize.toString(),
      limitPrice: order.limitPrice.toString(),
      triggerPrice: order.triggerPrice.toString(),
      leverage: order.leverage.toString(),
      slippageBps: order.slippageBps.toString(),
      reduceOnly: order.reduceOnly,
      status: order.status,
      deadline: Number(order.intent.deadline),
      createdAt: new Date(order.createdAt),
      updatedAt: new Date(order.updatedAt),
      intent: {
        marketId: order.intent.marketId.toString(),
        orderType: order.intent.orderType,
        side: order.intent.side,
        size: order.intent.size.toString(),
        limitPrice: order.intent.limitPrice.toString(),
        triggerPrice: order.intent.triggerPrice.toString(),
        leverage: order.intent.leverage.toString(),
        slippageBps: order.intent.slippageBps.toString(),
        reduceOnly: order.intent.reduceOnly,
        nonce: order.intent.nonce.toString(),
        deadline: order.intent.deadline.toString(),
      },
      permit: {
        permitted: {
          token: order.permit.permitted.token,
          amount: order.permit.permitted.amount.toString(),
        },
        nonce: order.permit.nonce.toString(),
        deadline: order.permit.deadline.toString(),
      },
      signature: order.signature,
    };
  }

  /**
   * Convert MongoDB document to Order
   */
  private documentToOrder(doc: OrderDocument): Order {
    return {
      id: doc.orderId,
      trader: doc.trader as `0x${string}`,
      marketId: BigInt(doc.marketId),
      side: doc.side as Side,
      orderType: doc.orderType as OrderType,
      size: BigInt(doc.size),
      remainingSize: BigInt(doc.remainingSize),
      limitPrice: BigInt(doc.limitPrice),
      triggerPrice: BigInt(doc.triggerPrice),
      leverage: BigInt(doc.leverage),
      slippageBps: BigInt(doc.slippageBps),
      reduceOnly: doc.reduceOnly,
      status: doc.status as OrderStatus,
      createdAt: doc.createdAt.getTime(),
      updatedAt: doc.updatedAt.getTime(),
      intent: {
        marketId: BigInt(doc.intent.marketId),
        orderType: doc.intent.orderType as OrderType,
        side: doc.intent.side as Side,
        size: BigInt(doc.intent.size),
        limitPrice: BigInt(doc.intent.limitPrice),
        triggerPrice: BigInt(doc.intent.triggerPrice),
        leverage: BigInt(doc.intent.leverage),
        slippageBps: BigInt(doc.intent.slippageBps),
        reduceOnly: doc.intent.reduceOnly,
        nonce: BigInt(doc.intent.nonce),
        deadline: BigInt(doc.intent.deadline),
      },
      permit: {
        permitted: {
          token: doc.permit.permitted.token as `0x${string}`,
          amount: BigInt(doc.permit.permitted.amount),
        },
        nonce: BigInt(doc.permit.nonce),
        deadline: BigInt(doc.permit.deadline),
      },
      signature: doc.signature as `0x${string}`,
    };
  }

  /**
   * Insert a new order
   */
  async insertOrder(order: Order): Promise<void> {
    const doc = this.orderToDocument(order);
    await this.getCollection().insertOne(doc);
    logger.debug({ orderId: order.id }, 'Order inserted');
  }

  /**
   * Insert multiple orders (batch)
   */
  async insertOrders(orders: Order[]): Promise<void> {
    if (orders.length === 0) return;
    
    const docs = orders.map((o) => this.orderToDocument(o));
    await this.getCollection().insertMany(docs);
    logger.debug({ count: orders.length }, 'Orders inserted');
  }

  /**
   * Get order by ID
   */
  async getOrderById(orderId: string): Promise<Order | null> {
    const doc = await this.getCollection().findOne({ orderId });
    return doc ? this.documentToOrder(doc) : null;
  }

  /**
   * Get orders by trader
   */
  async getOrdersByTrader(
    trader: string,
    status?: OrderStatus
  ): Promise<Order[]> {
    const filter: Filter<OrderDocument> = { trader };
    if (status) {
      filter.status = status;
    }
    
    const docs = await this.getCollection().find(filter).toArray();
    return docs.map((d) => this.documentToOrder(d));
  }

  /**
   * Find matching orders for an incoming order
   * This is the CRITICAL method for order matching
   * 
   * For LONG orders: Find SHORT orders with price <= incoming limit price
   * For SHORT orders: Find LONG orders with price >= incoming limit price
   */
  async findMatchingOrders(
    marketId: bigint,
    incomingSide: Side,
    incomingLimitPrice: bigint,
    limit: number = 100
  ): Promise<Order[]> {
    const now = Math.floor(Date.now() / 1000);
    const oppositeSide = incomingSide === Side.LONG ? Side.SHORT : Side.LONG;
    
    const filter: Filter<OrderDocument> = {
      marketId: marketId.toString(),
      side: oppositeSide,
      status: OrderStatus.PENDING,
      deadline: { $gt: now },
    };

    // Price condition depends on order side
    if (incomingSide === Side.LONG) {
      // Buyer wants lowest sell prices <= their limit
      filter.limitPrice = { $lte: incomingLimitPrice.toString() };
    } else {
      // Seller wants highest buy prices >= their limit
      filter.limitPrice = { $gte: incomingLimitPrice.toString() };
    }

    // Sort by price-time priority
    const sortDirection = incomingSide === Side.LONG ? 1 : -1;
    
    const docs = await this.getCollection()
      .find(filter)
      .sort({ limitPrice: sortDirection, createdAt: 1 })
      .limit(limit)
      .toArray();

    logger.debug({
      marketId: marketId.toString(),
      incomingSide,
      oppositeSide,
      matchCount: docs.length,
    }, 'Found matching orders');

    return docs.map((d) => this.documentToOrder(d));
  }

  /**
   * Get all pending orders for a market
   */
  async getPendingOrdersByMarket(marketId: bigint): Promise<Order[]> {
    const now = Math.floor(Date.now() / 1000);
    
    const docs = await this.getCollection()
      .find({
        marketId: marketId.toString(),
        status: OrderStatus.PENDING,
        deadline: { $gt: now },
      })
      .sort({ createdAt: 1 })
      .toArray();

    return docs.map((d) => this.documentToOrder(d));
  }

  /**
   * Update order remaining size (partial fill)
   */
  async updateOrderRemainingSize(
    orderId: string,
    newRemainingSize: bigint,
    newStatus: OrderStatus
  ): Promise<void> {
    await this.getCollection().updateOne(
      { orderId },
      {
        $set: {
          remainingSize: newRemainingSize.toString(),
          status: newStatus,
          updatedAt: new Date(),
        },
      }
    );
    logger.debug({ orderId, newRemainingSize: newRemainingSize.toString(), newStatus }, 'Order updated');
  }

  /**
   * Update order status
   */
  async updateOrderStatus(orderId: string, status: OrderStatus): Promise<void> {
    await this.getCollection().updateOne(
      { orderId },
      {
        $set: {
          status,
          updatedAt: new Date(),
        },
      }
    );
    logger.debug({ orderId, status }, 'Order status updated');
  }

  /**
   * Cancel an order
   */
  async cancelOrder(orderId: string): Promise<Order | null> {
    const doc = await this.getCollection().findOneAndUpdate(
      { orderId, status: OrderStatus.PENDING },
      {
        $set: {
          status: OrderStatus.CANCELLED,
          updatedAt: new Date(),
        },
      },
      { returnDocument: 'after' }
    );

    if (doc) {
      logger.info({ orderId }, 'Order cancelled');
      return this.documentToOrder(doc);
    }
    return null;
  }

  /**
   * Delete an order (after fill)
   */
  async deleteOrder(orderId: string): Promise<void> {
    await this.getCollection().deleteOne({ orderId });
    logger.debug({ orderId }, 'Order deleted');
  }

  /**
   * Bulk update orders (for batch matching)
   */
  async bulkUpdateOrders(
    updates: Array<{
      orderId: string;
      remainingSize: bigint;
      status: OrderStatus;
    }>
  ): Promise<BulkWriteResult> {
    if (updates.length === 0) {
      return { ok: 1, insertedCount: 0, matchedCount: 0, modifiedCount: 0, deletedCount: 0, upsertedCount: 0, insertedIds: {}, upsertedIds: {} } as BulkWriteResult;
    }

    const operations = updates.map((u) => ({
      updateOne: {
        filter: { orderId: u.orderId },
        update: {
          $set: {
            remainingSize: u.remainingSize.toString(),
            status: u.status,
            updatedAt: new Date(),
          },
        },
      },
    }));

    const result = await this.getCollection().bulkWrite(operations);
    logger.debug({ modifiedCount: result.modifiedCount }, 'Bulk update completed');
    return result;
  }

  /**
   * Clean up expired orders
   */
  async cleanupExpiredOrders(): Promise<number> {
    const now = Math.floor(Date.now() / 1000);
    
    const result = await this.getCollection().updateMany(
      {
        status: OrderStatus.PENDING,
        deadline: { $lt: now },
      },
      {
        $set: {
          status: OrderStatus.EXPIRED,
          updatedAt: new Date(),
        },
      }
    );

    if (result.modifiedCount > 0) {
      logger.info({ expiredCount: result.modifiedCount }, 'Expired orders cleaned up');
    }

    return result.modifiedCount;
  }

  /**
   * Get order book depth for a market
   */
  async getOrderBookDepth(
    marketId: bigint,
    levels: number = 10
  ): Promise<{
    bids: Array<{ price: string; totalSize: string; orderCount: number }>;
    asks: Array<{ price: string; totalSize: string; orderCount: number }>;
  }> {
    const now = Math.floor(Date.now() / 1000);
    const collection = this.getCollection();

    // Aggregate bids (LONG orders) - highest prices first
    const bidsAgg = await collection
      .aggregate([
        {
          $match: {
            marketId: marketId.toString(),
            side: Side.LONG,
            status: OrderStatus.PENDING,
            deadline: { $gt: now },
          },
        },
        {
          $group: {
            _id: '$limitPrice',
            totalSize: { $sum: { $toLong: '$remainingSize' } },
            orderCount: { $sum: 1 },
          },
        },
        { $sort: { _id: -1 } },
        { $limit: levels },
      ])
      .toArray();

    // Aggregate asks (SHORT orders) - lowest prices first
    const asksAgg = await collection
      .aggregate([
        {
          $match: {
            marketId: marketId.toString(),
            side: Side.SHORT,
            status: OrderStatus.PENDING,
            deadline: { $gt: now },
          },
        },
        {
          $group: {
            _id: '$limitPrice',
            totalSize: { $sum: { $toLong: '$remainingSize' } },
            orderCount: { $sum: 1 },
          },
        },
        { $sort: { _id: 1 } },
        { $limit: levels },
      ])
      .toArray();

    return {
      bids: bidsAgg.map((b) => ({
        price: b._id as string,
        totalSize: b.totalSize.toString(),
        orderCount: b.orderCount,
      })),
      asks: asksAgg.map((a) => ({
        price: a._id as string,
        totalSize: a.totalSize.toString(),
        orderCount: a.orderCount,
      })),
    };
  }

  /**
   * Get statistics
   */
  async getStats(): Promise<{
    totalOrders: number;
    pendingOrders: number;
    filledOrders: number;
    cancelledOrders: number;
    expiredOrders: number;
  }> {
    const collection = this.getCollection();

    const [total, pending, filled, cancelled, expired] = await Promise.all([
      collection.countDocuments(),
      collection.countDocuments({ status: OrderStatus.PENDING }),
      collection.countDocuments({ status: OrderStatus.FILLED }),
      collection.countDocuments({ status: OrderStatus.CANCELLED }),
      collection.countDocuments({ status: OrderStatus.EXPIRED }),
    ]);

    return {
      totalOrders: total,
      pendingOrders: pending,
      filledOrders: filled,
      cancelledOrders: cancelled,
      expiredOrders: expired,
    };
  }
}

// Export singleton instance
export const orderRepository = new OrderRepository();
