import { EventEmitter } from 'events';
import pino from 'pino';
import { OrderBook } from './orderbook.js';
import { mongoOrderMatcher } from './mongoMatcher.js';
import { blockchainService } from '../services/blockchain.js';
import { config } from '../config/index.js';
import {
  Order,
  Match,
  Settlement,
  SettlementType,
  LPSettlement,
  MatchedSettlement,
  Deposit,
  PriceData,
  OrderStatus,
  Side,
  OrderType,
} from '../types/index.js';

const logger = pino({ name: 'MatchingEngine' });

/**
 * MatchingEngine coordinates order matching across multiple markets
 * and handles settlement batching
 */
export class MatchingEngine extends EventEmitter {
  private orderBooks: Map<bigint, OrderBook>;
  private prices: Map<bigint, PriceData>;
  private pendingDeposits: Deposit[];
  private pendingSettlements: Settlement[];
  private batchTimer: NodeJS.Timeout | null = null;
  private expiryTimer: NodeJS.Timeout | null = null;
  private isProcessing: boolean = false;

  constructor() {
    super();
    this.orderBooks = new Map();
    this.prices = new Map();
    this.pendingDeposits = [];
    this.pendingSettlements = [];
  }

  /**
   * Initialize the matching engine
   */
  async initialize(): Promise<void> {
    logger.info('Initializing matching engine...');
    
    // Start batch processing timer
    this.startBatchTimer();
    
    // Start order expiry timer (check every 10 seconds)
    this.startExpiryTimer();
    
    logger.info('Matching engine initialized');
  }

  /**
   * Start the batch processing timer
   */
  private startBatchTimer(): void {
    this.batchTimer = setInterval(async () => {
      await this.processBatch();
    }, config.matchingEngine.batchIntervalMs);
  }

  /**
   * Start the order expiry timer
   * Checks for expired orders every 10 seconds
   */
  private startExpiryTimer(): void {
    const EXPIRY_CHECK_INTERVAL_MS = 10_000; // 10 seconds
    
    this.expiryTimer = setInterval(() => {
      this.checkAllExpiredOrders();
    }, EXPIRY_CHECK_INTERVAL_MS);
  }

  /**
   * Check all order books for expired orders
   */
  private checkAllExpiredOrders(): void {
    let totalExpired = 0;
    
    // Check in-memory order books
    for (const [marketId, book] of this.orderBooks) {
      const expiredOrders = book.checkExpiredOrders();
      totalExpired += expiredOrders.length;
      
      // Forward expiry events
      for (const order of expiredOrders) {
        this.emit('orderExpired', order);
      }
    }
    
    // Check MongoDB for expired orders
    mongoOrderMatcher.cleanupExpiredOrders().then((mongoExpired) => {
      totalExpired += mongoExpired;
      if (totalExpired > 0) {
        logger.info({ totalExpired, mongoExpired }, 'Expired orders cleaned up');
      }
    }).catch((err) => {
      logger.error({ error: err }, 'Error cleaning up MongoDB expired orders');
    });
  }

  /**
   * Stop the batch processing timer
   */
  stop(): void {
    if (this.batchTimer) {
      clearInterval(this.batchTimer);
      this.batchTimer = null;
    }
    if (this.expiryTimer) {
      clearInterval(this.expiryTimer);
      this.expiryTimer = null;
    }
  }

  /**
   * Get or create order book for a market
   */
  getOrderBook(marketId: bigint): OrderBook {
    if (!this.orderBooks.has(marketId)) {
      const book = new OrderBook(marketId);
      
      // Forward events
      book.on('match', (match: Match) => {
        this.handleMatch(match);
      });
      
      book.on('orderAdded', (order: Order) => {
        this.emit('orderAdded', order);
      });
      
      book.on('orderCancelled', (order: Order) => {
        this.emit('orderCancelled', order);
      });
      
      book.on('stopTriggered', (order: Order) => {
        // Re-submit triggered stop order
        this.submitOrder(order);
      });
      
      this.orderBooks.set(marketId, book);
    }
    
    return this.orderBooks.get(marketId)!;
  }

  /**
   * Update price for a market
   */
  updatePrice(marketId: bigint, price: bigint, timestamp: number): void {
    const oldPrice = this.prices.get(marketId);
    
    this.prices.set(marketId, {
      marketId,
      price,
      timestamp,
      confidence: 0n,
    });

    // Check stop orders when price changes
    const book = this.orderBooks.get(marketId);
    if (book) {
      const triggeredOrders = book.checkStopOrders(price);
      for (const order of triggeredOrders) {
        this.submitOrder(order);
      }
    }

    this.emit('priceUpdate', { marketId, price, timestamp });
    logger.debug({ marketId: marketId.toString(), price: price.toString() }, 'Price updated');
  }

  /**
   * Get current price for a market
   */
  getPrice(marketId: bigint): PriceData | undefined {
    return this.prices.get(marketId);
  }

  /**
   * Submit a new order (in-memory, legacy)
   */
  submitOrder(order: Order): { matches: Match[]; orderId: string; error?: string } {
    // Check if order has already expired
    const now = BigInt(Math.floor(Date.now() / 1000));
    if (order.intent.deadline > 0n && order.intent.deadline < now) {
      logger.warn({
        orderId: order.id,
        deadline: order.intent.deadline.toString(),
        now: now.toString(),
      }, 'Order rejected: already expired');
      
      order.status = OrderStatus.EXPIRED;
      this.emit('orderRejected', { order, reason: 'Order deadline has already passed' });
      
      return { matches: [], orderId: order.id, error: 'Order deadline has already passed' };
    }

    logger.info({
      orderId: order.id,
      trader: order.trader,
      marketId: order.marketId.toString(),
      side: order.side,
      size: order.size.toString(),
      deadline: order.intent.deadline.toString(),
    }, 'Order submitted');

    const book = this.getOrderBook(order.marketId);
    const matches = book.addOrder(order);

    this.emit('orderSubmitted', order);

    return { matches, orderId: order.id };
  }

  /**
   * Submit a new order with MongoDB persistence
   * This is the recommended method for production use
   */
  async submitOrderWithPersistence(order: Order): Promise<{
    matches: Match[];
    orderId: string;
    error?: string;
    storedInBook: boolean;
  }> {
    // Check if order has already expired
    const now = BigInt(Math.floor(Date.now() / 1000));
    if (order.intent.deadline > 0n && order.intent.deadline < now) {
      logger.warn({
        orderId: order.id,
        deadline: order.intent.deadline.toString(),
        now: now.toString(),
      }, 'Order rejected: already expired');
      
      order.status = OrderStatus.EXPIRED;
      this.emit('orderRejected', { order, reason: 'Order deadline has already passed' });
      
      return { matches: [], orderId: order.id, error: 'Order deadline has already passed', storedInBook: false };
    }

    logger.info({
      orderId: order.id,
      trader: order.trader,
      marketId: order.marketId.toString(),
      side: order.side,
      size: order.size.toString(),
      deadline: order.intent.deadline.toString(),
    }, 'Order submitted (MongoDB)');

    // Process order using MongoDB matcher
    const result = await mongoOrderMatcher.processOrder(order);

    // Create settlements for matches
    for (const match of result.matches) {
      const settlement = this.createMatchedSettlement(match);
      this.pendingSettlements.push(settlement);
      this.emit('match', match);
    }

    this.emit('orderSubmitted', order);

    return {
      matches: result.matches,
      orderId: order.id,
      storedInBook: result.storedInBook,
    };
  }

  /**
   * Cancel an order (in-memory)
   */
  cancelOrder(marketId: bigint, orderId: string): Order | null {
    const book = this.orderBooks.get(marketId);
    if (!book) return null;

    return book.cancelOrder(orderId);
  }

  /**
   * Cancel an order with MongoDB persistence
   */
  async cancelOrderWithPersistence(orderId: string): Promise<Order | null> {
    const order = await mongoOrderMatcher.cancelOrder(orderId);
    
    if (order) {
      this.emit('orderCancelled', order);
    }
    
    return order;
  }

  /**
   * Get orders by trader from MongoDB
   */
  async getTraderOrdersFromDB(trader: `0x${string}`): Promise<Order[]> {
    return mongoOrderMatcher.getOrdersByTrader(trader);
  }

  /**
   * Get order book depth from MongoDB
   */
  async getOrderBookDepthFromDB(marketId: bigint, levels: number = 10) {
    return mongoOrderMatcher.getOrderBookDepth(marketId, levels);
  }

  /**
   * Handle a match event
   */
  private handleMatch(match: Match): void {
    logger.info({
      matchId: match.id,
      maker: match.makerOrder.trader,
      taker: match.takerOrder.trader,
      price: match.executionPrice.toString(),
      size: match.executionSize.toString(),
    }, 'Match created');

    // Create settlement for the match
    const settlement = this.createMatchedSettlement(match);
    this.pendingSettlements.push(settlement);

    this.emit('match', match);
  }

  /**
   * Submit a deposit
   */
  submitDeposit(deposit: Deposit): void {
    logger.info({
      depositor: deposit.depositor,
      amount: deposit.permit.permitted.amount.toString(),
    }, 'Deposit submitted');

    this.pendingDeposits.push(deposit);
    this.emit('depositSubmitted', deposit);
  }

  /**
   * Submit an LP trade (trade against LP pool)
   */
  submitLPTrade(order: Order): void {
    const priceData = this.prices.get(order.marketId);
    if (!priceData) {
      logger.error({ marketId: order.marketId.toString() }, 'No price data for LP trade');
      order.status = OrderStatus.REJECTED;
      this.emit('orderRejected', order, 'No price data available');
      return;
    }

    // Check price staleness
    if (Date.now() - priceData.timestamp > config.matchingEngine.stalenessMs) {
      logger.error({ marketId: order.marketId.toString() }, 'Stale price for LP trade');
      order.status = OrderStatus.REJECTED;
      this.emit('orderRejected', order, 'Price data is stale');
      return;
    }

    // Create LP settlement
    const settlement = this.createLPSettlement(order, priceData.price);
    this.pendingSettlements.push(settlement);

    order.status = OrderStatus.FILLED;
    this.emit('lpTrade', order);
    
    logger.info({
      orderId: order.id,
      trader: order.trader,
      price: priceData.price.toString(),
      size: order.size.toString(),
    }, 'LP trade queued');
  }

  /**
   * Create a matched settlement from a match
   */
  private createMatchedSettlement(match: Match): Settlement {
    const data: MatchedSettlement = {
      maker: match.makerOrder.trader,
      makerPermit: match.makerOrder.permit,
      makerSignature: match.makerOrder.signature,
      makerIntent: match.makerOrder.intent,
      taker: match.takerOrder.trader,
      takerPermit: match.takerOrder.permit,
      takerSignature: match.takerOrder.signature,
      takerIntent: match.takerOrder.intent,
      executionPrice: match.executionPrice,
      executionSize: match.executionSize,
    };

    return {
      settlementType: SettlementType.MATCHED,
      data,
    };
  }

  /**
   * Create an LP settlement
   */
  private createLPSettlement(order: Order, oraclePrice: bigint): Settlement {
    const data: LPSettlement = {
      trader: order.trader,
      permit: order.permit,
      signature: order.signature,
      intent: order.intent,
      oraclePrice,
      executionSize: order.size,
    };

    return {
      settlementType: SettlementType.LP,
      data,
    };
  }

  /**
   * Process pending deposits and settlements
   */
  private async processBatch(): Promise<void> {
    if (this.isProcessing) {
      logger.debug('Batch processing already in progress, skipping');
      return;
    }

    this.isProcessing = true;

    try {
      // Process deposits
      if (this.pendingDeposits.length > 0) {
        await this.processDeposits();
      }

      // Process settlements
      if (this.pendingSettlements.length > 0) {
        await this.processSettlements();
      }
    } catch (error) {
      logger.error({ error }, 'Error processing batch');
    } finally {
      this.isProcessing = false;
    }
  }

  /**
   * Process pending deposits
   */
  private async processDeposits(): Promise<void> {
    const deposits = this.pendingDeposits.splice(0, config.matchingEngine.maxBatchSize);
    
    if (deposits.length === 0) return;

    logger.info({ count: deposits.length }, 'Processing deposit batch');

    try {
      const txHash = await blockchainService.depositBatch(deposits);
      logger.info({ txHash, count: deposits.length }, 'Deposit batch submitted');

      // Wait for confirmation
      const receipt = await blockchainService.waitForTransaction(txHash);
      
      if (receipt.status === 'success') {
        logger.info({ txHash, blockNumber: receipt.blockNumber }, 'Deposit batch confirmed');
        this.emit('depositBatchConfirmed', { txHash, deposits });
      } else {
        logger.error({ txHash }, 'Deposit batch failed');
        // Re-queue deposits
        this.pendingDeposits.unshift(...deposits);
        this.emit('depositBatchFailed', { txHash, deposits });
      }
    } catch (error) {
      logger.error({ error }, 'Error submitting deposit batch');
      // Re-queue deposits
      this.pendingDeposits.unshift(...deposits);
    }
  }

  /**
   * Process pending settlements
   */
  private async processSettlements(): Promise<void> {
    const settlements = this.pendingSettlements.splice(0, config.matchingEngine.maxBatchSize);
    
    if (settlements.length === 0) return;

    logger.info({ count: settlements.length }, 'Processing settlement batch');

    try {
      const txHash = await blockchainService.settleBatch(settlements);
      logger.info({ txHash, count: settlements.length }, 'Settlement batch submitted');

      // Wait for confirmation
      const receipt = await blockchainService.waitForTransaction(txHash);
      
      if (receipt.status === 'success') {
        logger.info({ txHash, blockNumber: receipt.blockNumber }, 'Settlement batch confirmed');
        this.emit('settlementBatchConfirmed', { txHash, settlements });
      } else {
        logger.error({ txHash }, 'Settlement batch failed');
        this.emit('settlementBatchFailed', { txHash, settlements });
      }
    } catch (error: any) {
      // Log full error details
      const errorDetails = {
        message: error?.message,
        shortMessage: error?.shortMessage,
        cause: error?.cause?.message || error?.cause?.shortMessage,
        data: error?.data,
        reason: error?.reason,
      };
      logger.error({ error: errorDetails }, 'Error submitting settlement batch');
      // Note: Don't re-queue failed settlements as signatures may be invalid
    }
  }

  /**
   * Force process pending items immediately
   */
  async flushBatch(): Promise<void> {
    await this.processBatch();
  }

  /**
   * Get statistics
   */
  getStats() {
    const bookStats: Record<string, ReturnType<OrderBook['getStats']>> = {};
    
    for (const [marketId, book] of this.orderBooks) {
      bookStats[marketId.toString()] = book.getStats();
    }

    return {
      markets: bookStats,
      pendingDeposits: this.pendingDeposits.length,
      pendingSettlements: this.pendingSettlements.length,
      isProcessing: this.isProcessing,
    };
  }

  /**
   * Get order book depth for a market
   */
  getOrderBookDepth(marketId: bigint, levels: number = 10) {
    const book = this.orderBooks.get(marketId);
    if (!book) return null;
    
    return book.getDepth(levels);
  }

  /**
   * Get orders for a trader
   */
  getTraderOrders(trader: `0x${string}`, marketId?: bigint): Order[] {
    if (marketId !== undefined) {
      const book = this.orderBooks.get(marketId);
      return book ? book.getOrdersByTrader(trader) : [];
    }

    const allOrders: Order[] = [];
    for (const book of this.orderBooks.values()) {
      allOrders.push(...book.getOrdersByTrader(trader));
    }
    return allOrders;
  }
}

// Singleton instance
export const matchingEngine = new MatchingEngine();
