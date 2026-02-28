/**
 * Price History Repository
 * 
 * MongoDB storage for historical price data with efficient time-series queries.
 * Optimized for:
 * - Fetching price history by market ID
 * - Time-range queries for charts
 * - OHLCV aggregations for candlestick charts
 * 
 * Collections:
 * - price_ticks: Individual price points (high granularity)
 * - price_candles_1m: 1-minute OHLCV candles
 * - price_candles_1h: 1-hour OHLCV candles  
 * - price_candles_1d: Daily OHLCV candles
 */

import { Collection, Db, Document } from 'mongodb';
import { mongoDBService } from '../services/mongodb.js';
import pino from 'pino';

const logger = pino({ name: 'PriceHistoryRepository' });

/**
 * Individual price tick
 */
export interface PriceTick {
  marketId: string;
  price: string;           // Price in wei (string for precision)
  priceUsd: number;        // Price in USD (for quick queries)
  timestamp: number;       // Unix timestamp in ms
  source: 'oracle' | 'settlement' | 'operator' | 'external';
  blockNumber?: number;
  txHash?: string;
}

/**
 * OHLCV Candle
 */
export interface PriceCandle {
  marketId: string;
  timestamp: number;       // Candle start time (Unix ms)
  resolution: '1m' | '5m' | '15m' | '1h' | '4h' | '1d';
  open: string;
  high: string;
  low: string;
  close: string;
  volume: string;          // Trading volume in the period
  trades: number;          // Number of trades/updates
}

/**
 * Market price summary
 */
export interface MarketPriceSummary {
  marketId: string;
  currentPrice: string;
  priceUsd: number;
  lastUpdated: number;
  change24h: number;       // Percentage change
  high24h: string;
  low24h: string;
  volume24h: string;
}

/**
 * Price History Repository
 */
class PriceHistoryRepository {
  private db: Db | null = null;
  private ticksCollection: Collection<PriceTick> | null = null;
  private candlesCollection: Collection<PriceCandle> | null = null;
  private summaryCollection: Collection<MarketPriceSummary> | null = null;
  private isInitialized = false;
  
  /**
   * Initialize the repository and create indexes
   */
  async initialize(): Promise<void> {
    if (this.isInitialized) return;
    
    const db = mongoDBService.getDb();
    this.db = db;
    this.ticksCollection = db.collection<PriceTick>('price_ticks');
    this.candlesCollection = db.collection<PriceCandle>('price_candles');
    this.summaryCollection = db.collection<MarketPriceSummary>('price_summary');
    
    // Create indexes for efficient queries
    await this.createIndexes();
    
    this.isInitialized = true;
    logger.info('Price history repository initialized');
  }
  
  /**
   * Create indexes for efficient queries
   */
  private async createIndexes(): Promise<void> {
    if (!this.ticksCollection || !this.candlesCollection || !this.summaryCollection) return;
    
    // Price ticks indexes
    await this.ticksCollection.createIndex(
      { marketId: 1, timestamp: -1 },
      { name: 'market_time_idx' }
    );
    
    await this.ticksCollection.createIndex(
      { timestamp: 1 },
      { name: 'timestamp_idx', expireAfterSeconds: 7 * 24 * 60 * 60 } // TTL: 7 days for ticks
    );
    
    // Price candles indexes
    await this.candlesCollection.createIndex(
      { marketId: 1, resolution: 1, timestamp: -1 },
      { name: 'market_resolution_time_idx' }
    );
    
    // Summary index
    await this.summaryCollection.createIndex(
      { marketId: 1 },
      { name: 'market_idx', unique: true }
    );
    
    logger.info('Price history indexes created');
  }
  
  /**
   * Record a new price tick
   */
  async recordPrice(
    marketId: string,
    price: string,
    priceUsdOverride?: number,
    timestampMs?: number,
    source: 'oracle' | 'settlement' | 'operator' | 'external' = 'operator',
    blockNumber?: number,
    txHash?: string
  ): Promise<void> {
    if (!this.ticksCollection) {
      await this.initialize();
    }
    
    const timestamp = timestampMs ?? Date.now();
    const priceUsd = priceUsdOverride ?? this.weiToUsd(price);
    
    const tick: PriceTick = {
      marketId,
      price,
      priceUsd,
      timestamp,
      source,
      blockNumber,
      txHash,
    };
    
    await this.ticksCollection!.insertOne(tick);
    
    // Update market summary
    await this.updateMarketSummary(marketId, price, priceUsd, timestamp);
    
    // Update candles
    await this.updateCandles(marketId, price, timestamp);
  }
  
  /**
   * Update market price summary
   */
  private async updateMarketSummary(
    marketId: string,
    price: string,
    priceUsd: number,
    timestamp: number
  ): Promise<void> {
    if (!this.summaryCollection) return;
    
    const now = Date.now();
    const oneDayAgo = now - 24 * 60 * 60 * 1000;
    
    // Get 24h stats
    const stats24h = await this.ticksCollection!.aggregate([
      {
        $match: {
          marketId,
          timestamp: { $gte: oneDayAgo }
        }
      },
      {
        $group: {
          _id: null,
          high: { $max: '$priceUsd' },
          low: { $min: '$priceUsd' },
          firstPrice: { $first: '$priceUsd' },
          count: { $sum: 1 }
        }
      }
    ]).toArray();
    
    const stats = stats24h[0] || { high: priceUsd, low: priceUsd, firstPrice: priceUsd };
    const change24h = stats.firstPrice > 0 
      ? ((priceUsd - stats.firstPrice) / stats.firstPrice) * 100 
      : 0;
    
    await this.summaryCollection.updateOne(
      { marketId },
      {
        $set: {
          currentPrice: price,
          priceUsd,
          lastUpdated: timestamp,
          change24h,
          high24h: this.usdToWei(stats.high),
          low24h: this.usdToWei(stats.low),
        },
        $setOnInsert: {
          marketId,
          volume24h: '0',
        }
      },
      { upsert: true }
    );
  }
  
  /**
   * Update OHLCV candles
   */
  private async updateCandles(
    marketId: string,
    price: string,
    timestamp: number
  ): Promise<void> {
    if (!this.candlesCollection) return;
    
    const resolutions: Array<{ res: PriceCandle['resolution']; ms: number }> = [
      { res: '1m', ms: 60 * 1000 },
      { res: '5m', ms: 5 * 60 * 1000 },
      { res: '15m', ms: 15 * 60 * 1000 },
      { res: '1h', ms: 60 * 60 * 1000 },
      { res: '4h', ms: 4 * 60 * 60 * 1000 },
      { res: '1d', ms: 24 * 60 * 60 * 1000 },
    ];
    
    for (const { res, ms } of resolutions) {
      const candleStart = Math.floor(timestamp / ms) * ms;
      
      // Check if candle exists
      const existing = await this.candlesCollection.findOne({
        marketId,
        resolution: res,
        timestamp: candleStart,
      });
      
      if (existing) {
        // Update existing candle
        const updates: Record<string, unknown> = {
          close: price,
          trades: existing.trades + 1,
        };
        
        // Update high if price is higher
        if (BigInt(price) > BigInt(existing.high)) {
          updates.high = price;
        }
        
        // Update low if price is lower
        if (BigInt(price) < BigInt(existing.low)) {
          updates.low = price;
        }
        
        await this.candlesCollection.updateOne(
          { _id: existing._id },
          { $set: updates }
        );
      } else {
        // Create new candle
        await this.candlesCollection.insertOne({
          marketId,
          resolution: res,
          timestamp: candleStart,
          open: price,
          high: price,
          low: price,
          close: price,
          volume: '0',
          trades: 1,
        });
      }
    }
  }
  
  /**
   * Get latest price for a market
   */
  async getLatestPrice(marketId: string): Promise<MarketPriceSummary | null> {
    if (!this.summaryCollection) {
      await this.initialize();
    }
    
    return this.summaryCollection!.findOne({ marketId });
  }
  
  /**
   * Get price history for a market
   */
  async getPriceHistory(
    marketId: string,
    options: {
      startTime?: number;
      endTime?: number;
      limit?: number;
    } = {}
  ): Promise<PriceTick[]> {
    if (!this.ticksCollection) {
      await this.initialize();
    }
    
    const { startTime, endTime, limit = 1000 } = options;
    
    const query: Document = { marketId };
    
    if (startTime || endTime) {
      query.timestamp = {};
      if (startTime) query.timestamp.$gte = startTime;
      if (endTime) query.timestamp.$lte = endTime;
    }
    
    return this.ticksCollection!
      .find(query)
      .sort({ timestamp: -1 })
      .limit(limit)
      .toArray();
  }
  
  /**
   * Get OHLCV candles for a market
   */
  async getCandles(
    marketId: string,
    resolution: PriceCandle['resolution'] = '1h',
    options: {
      startTime?: number;
      endTime?: number;
      limit?: number;
    } = {}
  ): Promise<PriceCandle[]> {
    if (!this.candlesCollection) {
      await this.initialize();
    }
    
    const { startTime, endTime, limit = 500 } = options;
    
    const query: Document = { marketId, resolution };
    
    if (startTime || endTime) {
      query.timestamp = {};
      if (startTime) query.timestamp.$gte = startTime;
      if (endTime) query.timestamp.$lte = endTime;
    }
    
    return this.candlesCollection!
      .find(query)
      .sort({ timestamp: -1 })
      .limit(limit)
      .toArray();
  }
  
  /**
   * Get all market summaries
   */
  async getAllMarketSummaries(): Promise<MarketPriceSummary[]> {
    if (!this.summaryCollection) {
      await this.initialize();
    }
    
    return this.summaryCollection!.find({}).toArray();
  }
  
  /**
   * Get recent prices for a market (for sparkline charts)
   */
  async getRecentPrices(
    marketId: string,
    count: number = 100
  ): Promise<Array<{ timestamp: number; price: number }>> {
    if (!this.ticksCollection) {
      await this.initialize();
    }
    
    const ticks = await this.ticksCollection!
      .find({ marketId })
      .sort({ timestamp: -1 })
      .limit(count)
      .project({ timestamp: 1, priceUsd: 1 })
      .toArray();
    
    return ticks.map(t => ({
      timestamp: t.timestamp,
      price: t.priceUsd,
    })).reverse();
  }
  
  /**
   * Convert wei string to USD number
   */
  private weiToUsd(wei: string): number {
    // Price is in 18 decimals
    const value = BigInt(wei);
    // Convert to a number with reasonable precision
    return Number(value) / 1e18;
  }
  
  /**
   * Convert USD number to wei string
   */
  private usdToWei(usd: number): string {
    return BigInt(Math.round(usd * 1e18)).toString();
  }
}

// Singleton instance
export const priceHistoryRepository = new PriceHistoryRepository();
export default priceHistoryRepository;
