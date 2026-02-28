import { Order, Side, OrderStatus, OrderType, Match, PriceData } from '../types/index.js';
import { EventEmitter } from 'events';
import pino from 'pino';

const logger = pino({ name: 'OrderBook' });

export interface OrderBookLevel {
  price: bigint;
  orders: Order[];
  totalSize: bigint;
}

/**
 * OrderBook manages orders for a single market
 * Uses price-time priority matching
 */
export class OrderBook extends EventEmitter {
  private marketId: bigint;
  private bids: Map<bigint, OrderBookLevel>; // Buy orders (sorted descending by price)
  private asks: Map<bigint, OrderBookLevel>; // Sell orders (sorted ascending by price)
  private ordersById: Map<string, Order>;
  private ordersByTrader: Map<`0x${string}`, Set<string>>;
  
  // Best prices
  private bestBid: bigint | null = null;
  private bestAsk: bigint | null = null;

  constructor(marketId: bigint) {
    super();
    this.marketId = marketId;
    this.bids = new Map();
    this.asks = new Map();
    this.ordersById = new Map();
    this.ordersByTrader = new Map();
  }

  /**
   * Add a new order to the book
   */
  addOrder(order: Order): Match[] {
    const matches: Match[] = [];

    // Validate order
    if (order.marketId !== this.marketId) {
      throw new Error(`Order market ${order.marketId} does not match book market ${this.marketId}`);
    }

    // For market orders, attempt immediate matching
    if (order.orderType === OrderType.MARKET) {
      const result = this.matchMarketOrder(order);
      matches.push(...result);
      
      // If fully filled, return
      if (order.remainingSize === 0n) {
        order.status = OrderStatus.FILLED;
        return matches;
      }
      
      // Market orders that can't be filled are cancelled
      order.status = OrderStatus.CANCELLED;
      this.emit('orderCancelled', order);
      return matches;
    }

    // For limit orders, check for matching first
    if (order.orderType === OrderType.LIMIT) {
      const result = this.matchLimitOrder(order);
      matches.push(...result);
      
      // If fully filled, return
      if (order.remainingSize === 0n) {
        order.status = OrderStatus.FILLED;
        return matches;
      }
      
      // Add remaining to book
      this.insertOrder(order);
    }

    // Stop orders go into the book waiting for trigger
    if (order.orderType === OrderType.STOP_MARKET || order.orderType === OrderType.STOP_LIMIT) {
      this.insertOrder(order);
    }

    return matches;
  }

  /**
   * Match a market order against the book
   */
  private matchMarketOrder(order: Order): Match[] {
    const matches: Match[] = [];
    const book = order.side === Side.LONG ? this.asks : this.bids;
    const sortedPrices = this.getSortedPrices(book, order.side === Side.LONG);

    for (const price of sortedPrices) {
      if (order.remainingSize === 0n) break;

      // Check slippage
      if (order.side === Side.LONG && price > this.applySlippage(order.limitPrice, order.slippageBps, true)) {
        break;
      }
      if (order.side === Side.SHORT && price < this.applySlippage(order.limitPrice, order.slippageBps, false)) {
        break;
      }

      const level = book.get(price)!;
      const levelMatches = this.matchAtLevel(order, level, price);
      matches.push(...levelMatches);

      // Clean up empty levels
      if (level.orders.length === 0) {
        book.delete(price);
      }
    }

    this.updateBestPrices();
    return matches;
  }

  /**
   * Match a limit order against the book
   */
  private matchLimitOrder(order: Order): Match[] {
    const matches: Match[] = [];
    const book = order.side === Side.LONG ? this.asks : this.bids;
    const sortedPrices = this.getSortedPrices(book, order.side === Side.LONG);

    for (const price of sortedPrices) {
      if (order.remainingSize === 0n) break;

      // Check if price is acceptable
      if (order.side === Side.LONG && price > order.limitPrice) {
        break;
      }
      if (order.side === Side.SHORT && price < order.limitPrice) {
        break;
      }

      const level = book.get(price)!;
      const levelMatches = this.matchAtLevel(order, level, price);
      matches.push(...levelMatches);

      // Clean up empty levels
      if (level.orders.length === 0) {
        book.delete(price);
      }
    }

    this.updateBestPrices();
    return matches;
  }

  /**
   * Match at a specific price level
   */
  private matchAtLevel(takerOrder: Order, level: OrderBookLevel, price: bigint): Match[] {
    const matches: Match[] = [];
    const ordersToRemove: number[] = [];

    for (let i = 0; i < level.orders.length && takerOrder.remainingSize > 0n; i++) {
      const makerOrder = level.orders[i];
      
      // Skip if same trader (no self-trade)
      if (makerOrder.trader === takerOrder.trader) continue;

      const matchSize = takerOrder.remainingSize < makerOrder.remainingSize
        ? takerOrder.remainingSize
        : makerOrder.remainingSize;

      // Create match
      const match: Match = {
        id: `${Date.now()}-${Math.random().toString(36).substr(2, 9)}`,
        makerOrder,
        takerOrder,
        executionPrice: price,
        executionSize: matchSize,
        makerFee: 0n, // Calculated by contract
        takerFee: 0n,
        timestamp: Date.now(),
      };
      matches.push(match);

      // Update order sizes
      takerOrder.remainingSize -= matchSize;
      makerOrder.remainingSize -= matchSize;
      level.totalSize -= matchSize;

      // Update statuses
      if (takerOrder.remainingSize === 0n) {
        takerOrder.status = OrderStatus.FILLED;
      } else {
        takerOrder.status = OrderStatus.PARTIALLY_FILLED;
      }

      if (makerOrder.remainingSize === 0n) {
        makerOrder.status = OrderStatus.FILLED;
        ordersToRemove.push(i);
        this.ordersById.delete(makerOrder.id);
        this.removeFromTraderOrders(makerOrder.trader, makerOrder.id);
      } else {
        makerOrder.status = OrderStatus.PARTIALLY_FILLED;
      }

      this.emit('match', match);
    }

    // Remove filled orders from level (reverse order to maintain indices)
    for (let i = ordersToRemove.length - 1; i >= 0; i--) {
      level.orders.splice(ordersToRemove[i], 1);
    }

    return matches;
  }

  /**
   * Insert order into the appropriate side of the book
   */
  private insertOrder(order: Order): void {
    const book = order.side === Side.LONG ? this.bids : this.asks;
    const price = order.limitPrice;

    if (!book.has(price)) {
      book.set(price, {
        price,
        orders: [],
        totalSize: 0n,
      });
    }

    const level = book.get(price)!;
    level.orders.push(order);
    level.totalSize += order.remainingSize;

    this.ordersById.set(order.id, order);
    this.addToTraderOrders(order.trader, order.id);

    order.status = OrderStatus.PENDING;
    this.updateBestPrices();
    
    this.emit('orderAdded', order);
    logger.info({ orderId: order.id, price: price.toString(), side: order.side }, 'Order added to book');
  }

  /**
   * Cancel an order
   */
  cancelOrder(orderId: string): Order | null {
    const order = this.ordersById.get(orderId);
    if (!order) return null;

    const book = order.side === Side.LONG ? this.bids : this.asks;
    const level = book.get(order.limitPrice);

    if (level) {
      const index = level.orders.findIndex((o) => o.id === orderId);
      if (index !== -1) {
        level.orders.splice(index, 1);
        level.totalSize -= order.remainingSize;
        
        if (level.orders.length === 0) {
          book.delete(order.limitPrice);
        }
      }
    }

    this.ordersById.delete(orderId);
    this.removeFromTraderOrders(order.trader, orderId);
    order.status = OrderStatus.CANCELLED;
    this.updateBestPrices();

    this.emit('orderCancelled', order);
    logger.info({ orderId }, 'Order cancelled');
    
    return order;
  }

  /**
   * Get all orders for a trader
   */
  getOrdersByTrader(trader: `0x${string}`): Order[] {
    const orderIds = this.ordersByTrader.get(trader);
    if (!orderIds) return [];

    return Array.from(orderIds)
      .map((id) => this.ordersById.get(id))
      .filter((o): o is Order => o !== undefined);
  }

  /**
   * Get order by ID
   */
  getOrder(orderId: string): Order | undefined {
    return this.ordersById.get(orderId);
  }

  /**
   * Check and remove expired orders based on deadline
   * Returns list of expired orders
   */
  checkExpiredOrders(): Order[] {
    const expiredOrders: Order[] = [];
    const now = BigInt(Math.floor(Date.now() / 1000));

    for (const order of this.ordersById.values()) {
      // Check if order has expired (deadline is in seconds)
      if (order.intent.deadline > 0n && order.intent.deadline < now) {
        expiredOrders.push(order);
      }
    }

    // Remove expired orders from the book
    for (const order of expiredOrders) {
      const book = order.side === Side.LONG ? this.bids : this.asks;
      const level = book.get(order.limitPrice);

      if (level) {
        const index = level.orders.findIndex((o) => o.id === order.id);
        if (index !== -1) {
          level.orders.splice(index, 1);
          level.totalSize -= order.remainingSize;

          if (level.orders.length === 0) {
            book.delete(order.limitPrice);
          }
        }
      }

      this.ordersById.delete(order.id);
      this.removeFromTraderOrders(order.trader, order.id);
      order.status = OrderStatus.EXPIRED;

      this.emit('orderExpired', order);
      logger.info({ orderId: order.id, deadline: order.intent.deadline.toString() }, 'Order expired');
    }

    if (expiredOrders.length > 0) {
      this.updateBestPrices();
    }

    return expiredOrders;
  }

  /**
   * Check and trigger stop orders based on price
   */
  checkStopOrders(price: bigint): Order[] {
    const triggeredOrders: Order[] = [];
    
    // Check all orders for stop triggers
    for (const order of this.ordersById.values()) {
      if (order.orderType !== OrderType.STOP_MARKET && order.orderType !== OrderType.STOP_LIMIT) {
        continue;
      }

      let triggered = false;
      
      // Long stop orders trigger when price goes above trigger
      if (order.side === Side.LONG && price >= order.triggerPrice) {
        triggered = true;
      }
      // Short stop orders trigger when price goes below trigger
      if (order.side === Side.SHORT && price <= order.triggerPrice) {
        triggered = true;
      }

      if (triggered) {
        // Remove from current location
        this.cancelOrder(order.id);
        
        // Convert to market/limit order
        if (order.orderType === OrderType.STOP_MARKET) {
          order.orderType = OrderType.MARKET;
        } else {
          order.orderType = OrderType.LIMIT;
        }
        
        triggeredOrders.push(order);
        this.emit('stopTriggered', order);
        logger.info({ orderId: order.id, triggerPrice: order.triggerPrice.toString() }, 'Stop order triggered');
      }
    }

    return triggeredOrders;
  }

  /**
   * Get order book depth
   */
  getDepth(levels: number = 10): { bids: OrderBookLevel[]; asks: OrderBookLevel[] } {
    const bidPrices = this.getSortedPrices(this.bids, false).slice(0, levels);
    const askPrices = this.getSortedPrices(this.asks, true).slice(0, levels);

    return {
      bids: bidPrices.map((p) => this.bids.get(p)!),
      asks: askPrices.map((p) => this.asks.get(p)!),
    };
  }

  /**
   * Get best bid/ask
   */
  getBestBid(): bigint | null {
    return this.bestBid;
  }

  getBestAsk(): bigint | null {
    return this.bestAsk;
  }

  getSpread(): bigint | null {
    if (this.bestBid === null || this.bestAsk === null) return null;
    return this.bestAsk - this.bestBid;
  }

  getMidPrice(): bigint | null {
    if (this.bestBid === null || this.bestAsk === null) return null;
    return (this.bestBid + this.bestAsk) / 2n;
  }

  // ============ Helper Methods ============

  private getSortedPrices(book: Map<bigint, OrderBookLevel>, ascending: boolean): bigint[] {
    const prices = Array.from(book.keys());
    return prices.sort((a, b) => {
      if (ascending) {
        return a < b ? -1 : a > b ? 1 : 0;
      } else {
        return a > b ? -1 : a < b ? 1 : 0;
      }
    });
  }

  private updateBestPrices(): void {
    const bidPrices = this.getSortedPrices(this.bids, false);
    const askPrices = this.getSortedPrices(this.asks, true);
    
    this.bestBid = bidPrices.length > 0 ? bidPrices[0] : null;
    this.bestAsk = askPrices.length > 0 ? askPrices[0] : null;
  }

  private applySlippage(price: bigint, slippageBps: bigint, isLong: boolean): bigint {
    const slippageMultiplier = isLong 
      ? 10000n + slippageBps 
      : 10000n - slippageBps;
    return (price * slippageMultiplier) / 10000n;
  }

  private addToTraderOrders(trader: `0x${string}`, orderId: string): void {
    if (!this.ordersByTrader.has(trader)) {
      this.ordersByTrader.set(trader, new Set());
    }
    this.ordersByTrader.get(trader)!.add(orderId);
  }

  private removeFromTraderOrders(trader: `0x${string}`, orderId: string): void {
    const orders = this.ordersByTrader.get(trader);
    if (orders) {
      orders.delete(orderId);
      if (orders.size === 0) {
        this.ordersByTrader.delete(trader);
      }
    }
  }

  /**
   * Get statistics
   */
  getStats() {
    return {
      marketId: this.marketId.toString(),
      totalBidOrders: Array.from(this.bids.values()).reduce((acc, l) => acc + l.orders.length, 0),
      totalAskOrders: Array.from(this.asks.values()).reduce((acc, l) => acc + l.orders.length, 0),
      totalBidVolume: Array.from(this.bids.values()).reduce((acc, l) => acc + l.totalSize, 0n).toString(),
      totalAskVolume: Array.from(this.asks.values()).reduce((acc, l) => acc + l.totalSize, 0n).toString(),
      bestBid: this.bestBid?.toString() ?? null,
      bestAsk: this.bestAsk?.toString() ?? null,
      spread: this.getSpread()?.toString() ?? null,
    };
  }
}
