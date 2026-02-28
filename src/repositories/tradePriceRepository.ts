/**
 * Trade Price Repository
 * 
 * Simple storage for trade execution prices.
 * Stores only: marketId, price, timestamp
 */

import { Collection } from 'mongodb';
import { mongoDBService } from '../services/mongodb.js';
import pino from 'pino';

const logger = pino({ name: 'TradePriceRepository' });

/**
 * Trade price record
 */
export interface TradePrice {
  marketId: string;
  price: string;       // Price in wei (string for precision)
  timestamp: number;   // Unix timestamp in ms
}

/**
 * Trade Price Repository
 */
class TradePriceRepository {
  private collection: Collection<TradePrice> | null = null;
  private isInitialized = false;
  
  /**
   * Initialize the repository
   */
  async initialize(): Promise<void> {
    if (this.isInitialized) return;
    
    const db = mongoDBService.getDb();
    this.collection = db.collection<TradePrice>('trade_prices');
    
    // Create index for efficient queries by marketId + timestamp
    await this.collection.createIndex(
      { marketId: 1, timestamp: -1 },
      { name: 'market_time_idx' }
    );
    
    this.isInitialized = true;
    logger.info('Trade price repository initialized');
  }
  
  /**
   * Record a trade price
   */
  async recordTradePrice(
    marketId: string,
    price: string,
    timestamp?: number
  ): Promise<void> {
    if (!this.collection) {
      await this.initialize();
    }
    
    const record: TradePrice = {
      marketId,
      price,
      timestamp: timestamp ?? Date.now(),
    };
    
    await this.collection!.insertOne(record);
    logger.debug({ marketId, price }, 'Trade price recorded');
  }
  
  /**
   * Get trade prices by market ID
   */
  async getTradesByMarket(
    marketId: string,
    options?: {
      startTime?: number;
      endTime?: number;
      limit?: number;
    }
  ): Promise<TradePrice[]> {
    if (!this.collection) {
      await this.initialize();
    }
    
    const query: any = { marketId };
    
    if (options?.startTime || options?.endTime) {
      query.timestamp = {};
      if (options.startTime) query.timestamp.$gte = options.startTime;
      if (options.endTime) query.timestamp.$lte = options.endTime;
    }
    
    return this.collection!
      .find(query)
      .sort({ timestamp: -1 })
      .limit(options?.limit ?? 1000)
      .toArray();
  }
  
  /**
   * Get latest trade price for a market
   */
  async getLatestTradePrice(marketId: string): Promise<TradePrice | null> {
    if (!this.collection) {
      await this.initialize();
    }
    
    return this.collection!.findOne(
      { marketId },
      { sort: { timestamp: -1 } }
    );
  }
  
  /**
   * Get all trade prices (for all markets)
   */
  async getAllTrades(limit: number = 100): Promise<TradePrice[]> {
    if (!this.collection) {
      await this.initialize();
    }
    
    return this.collection!
      .find({})
      .sort({ timestamp: -1 })
      .limit(limit)
      .toArray();
  }
}

export const tradePriceRepository = new TradePriceRepository();
