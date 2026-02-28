import { EventEmitter } from 'events';
import pino from 'pino';
import { blockchainService } from './blockchain.js';
import { matchingEngine } from '../engine/index.js';
import { priceHistoryRepository } from '../repositories/priceHistoryRepository.js';

const logger = pino({ name: 'PriceService' });

interface PriceFeed {
  marketId: bigint;
  symbol: string;
  source: 'operator' | 'external';
  updateIntervalMs: number;
}

/**
 * PriceService manages price feeds for all markets
 * Fetches prices from external sources and updates the oracle
 */
export class PriceService extends EventEmitter {
  private feeds: Map<bigint, PriceFeed>;
  private timers: Map<bigint, NodeJS.Timeout>;
  private mockPrices: Map<bigint, bigint>; // For testing

  constructor() {
    super();
    this.feeds = new Map();
    this.timers = new Map();
    this.mockPrices = new Map();
  }

  /**
   * Register a price feed for a market
   */
  registerFeed(feed: PriceFeed): void {
    this.feeds.set(feed.marketId, feed);
    logger.info({
      marketId: feed.marketId.toString(),
      symbol: feed.symbol,
      source: feed.source,
    }, 'Price feed registered');
  }

  /**
   * Start all price feeds
   */
  start(): void {
    for (const [marketId, feed] of this.feeds) {
      this.startFeed(marketId, feed);
    }
    logger.info('Price service started');
  }

  /**
   * Stop all price feeds
   */
  stop(): void {
    for (const timer of this.timers.values()) {
      clearInterval(timer);
    }
    this.timers.clear();
    logger.info('Price service stopped');
  }

  /**
   * Start a single price feed
   */
  private startFeed(marketId: bigint, feed: PriceFeed): void {
    const timer = setInterval(async () => {
      await this.fetchAndUpdatePrice(marketId, feed);
    }, feed.updateIntervalMs);

    this.timers.set(marketId, timer);

    // Fetch immediately
    this.fetchAndUpdatePrice(marketId, feed);
  }

  /**
   * Fetch price and update oracle
   */
  private async fetchAndUpdatePrice(marketId: bigint, feed: PriceFeed): Promise<void> {
    try {
      let price: bigint;

      if (feed.source === 'external') {
        price = await this.fetchExternalPrice(feed.symbol);
      } else {
        // Use mock price or fetch from chain
        price = this.mockPrices.get(marketId) ?? await this.fetchChainPrice(marketId);
      }

      const timestamp = Math.floor(Date.now() / 1000);

      // Update matching engine (in-memory only for local testing)
      matchingEngine.updatePrice(marketId, price, timestamp * 1000);

      // Record to MongoDB price history for charts
      await priceHistoryRepository.recordPrice(
        marketId.toString(),
        price.toString(),
        undefined,
        timestamp * 1000,
        feed.source
      );

      // Skip on-chain price updates for local testing
      // On-chain prices are set via the test scripts directly
      // if (feed.source === 'operator') {
      //   await this.updateOnChainPrice(marketId, price, BigInt(timestamp));
      // }

      this.emit('priceUpdated', { marketId, price, timestamp });
    } catch (error) {
      logger.error({ error, marketId: marketId.toString() }, 'Failed to update price');
    }
  }

  /**
   * Fetch price from external API
   */
  private async fetchExternalPrice(symbol: string): Promise<bigint> {
    // Implement external price fetching here
    // Examples: CoinGecko, CoinMarketCap, Chainlink, etc.
    
    // For now, return mock data
    // You would replace this with actual API calls
    
    const mockPrices: Record<string, bigint> = {
      'ETH-GAS': 30n * 10n ** 18n, // 30 gwei
      'NFT-FLOOR': 50n * 10n ** 18n, // 50 ETH
      'MEME-INDEX': 1000n * 10n ** 18n, // Index value
    };

    return mockPrices[symbol] ?? 0n;
  }

  /**
   * Fetch price from on-chain oracle
   */
  private async fetchChainPrice(marketId: bigint): Promise<bigint> {
    try {
      const [price] = await blockchainService.getPrice(marketId);
      return price;
    } catch {
      return 0n;
    }
  }

  /**
   * Update price on-chain via operator signature
   */
  private async updateOnChainPrice(
    marketId: bigint,
    price: bigint,
    timestamp: bigint
  ): Promise<void> {
    try {
      const signature = await blockchainService.signPriceUpdate(marketId, price, timestamp);
      await blockchainService.updateOperatorPrice(marketId, price, timestamp, signature);
      
      logger.debug({
        marketId: marketId.toString(),
        price: price.toString(),
      }, 'On-chain price updated');
    } catch (error) {
      logger.error({ error }, 'Failed to update on-chain price');
    }
  }

  /**
   * Set mock price for testing
   */
  setMockPrice(marketId: bigint, price: bigint): void {
    this.mockPrices.set(marketId, price);
    matchingEngine.updatePrice(marketId, price, Date.now());
  }

  /**
   * Get current price
   */
  getPrice(marketId: bigint): bigint | undefined {
    const priceData = matchingEngine.getPrice(marketId);
    return priceData?.price;
  }
}

// Singleton instance
export const priceService = new PriceService();
