import { EventEmitter } from 'events';
import pino from 'pino';
import { createPublicClient, http, formatGwei, type Chain } from 'viem';
import { blockchainService } from './blockchain.js';
import { matchingEngine } from '../engine/index.js';
import { priceHistoryRepository } from '../repositories/priceHistoryRepository.js';
import { config } from '../config/index.js';

const logger = pino({ name: 'OracleFeedsService' });

// Price precision (18 decimals, same as contracts)
const PRICE_PRECISION = 10n ** 18n;

// ============ Feed Types ============

export type FeedType = 'gas_price' | 'gold_api' | 'custom_api';

export interface BaseFeed {
  marketId: bigint;
  symbol: string;
  feedType: FeedType;
  updateIntervalMs: number;
  enabled: boolean;
}

export interface GasPriceFeed extends BaseFeed {
  feedType: 'gas_price';
  rpcUrl: string;
  chainId: number;
  // Multiplier to adjust gas price (e.g., for creating an index)
  priceMultiplier?: bigint; // 18 decimals, default 1e18
}

export interface GoldApiFeed extends BaseFeed {
  feedType: 'gold_api';
  apiKey: string;
  metal: 'XAU' | 'XAG' | 'XPT' | 'XPD'; // Gold, Silver, Platinum, Palladium
  currency: string; // USD, EUR, etc.
  priceField: 'price' | 'price_gram_24k' | 'price_gram_22k'; // Which price to use
}

export interface CustomApiFeed extends BaseFeed {
  feedType: 'custom_api';
  apiUrl: string;
  headers?: Record<string, string>;
  method: 'GET' | 'POST';
  body?: string;
  priceJsonPath: string; // JSON path to extract price (e.g., "data.price")
  priceDecimals: number; // Decimals in the API response
}

export type OracleFeed = GasPriceFeed | GoldApiFeed | CustomApiFeed;

// ============ Feed Configurations ============

// Get chain config for gas price feeds
function getChainConfig(chainId: number) {
  const chains: Record<number, { name: string; rpcUrls: { default: { http: string[] } } }> = {
    56: { name: 'bsc', rpcUrls: { default: { http: ['https://bsc-dataseed.binance.org/'] } } },
    97: { name: 'bscTestnet', rpcUrls: { default: { http: ['https://data-seed-prebsc-1-s1.binance.org:8545'] } } },
    1: { name: 'mainnet', rpcUrls: { default: { http: ['https://eth.llamarpc.com'] } } },
    11155111: { name: 'sepolia', rpcUrls: { default: { http: ['https://rpc.sepolia.org'] } } },
  };
  return chains[chainId];
}

/**
 * OracleFeedsService manages oracle price feeds for all markets
 * Supports multiple data sources: RPC gas prices, Gold API, custom APIs
 */
export class OracleFeedsService extends EventEmitter {
  private feeds: Map<bigint, OracleFeed>;
  private timers: Map<bigint, NodeJS.Timeout>;
  private lastPrices: Map<bigint, { price: bigint; timestamp: number }>;
  private isRunning: boolean = false;
  private submitOnChain: boolean;

  constructor(submitOnChain: boolean = false) {
    super();
    this.feeds = new Map();
    this.timers = new Map();
    this.lastPrices = new Map();
    this.submitOnChain = submitOnChain;
  }

  /**
   * Register a feed for a market
   */
  registerFeed(feed: OracleFeed): void {
    this.feeds.set(feed.marketId, feed);
    logger.info({
      marketId: feed.marketId.toString(),
      symbol: feed.symbol,
      feedType: feed.feedType,
      enabled: feed.enabled,
    }, 'Oracle feed registered');
  }

  /**
   * Register multiple feeds
   */
  registerFeeds(feeds: OracleFeed[]): void {
    for (const feed of feeds) {
      this.registerFeed(feed);
    }
  }

  /**
   * Start all enabled feeds
   */
  start(): void {
    if (this.isRunning) return;
    this.isRunning = true;

    for (const [marketId, feed] of this.feeds) {
      if (feed.enabled) {
        this.startFeed(marketId, feed);
      }
    }
    logger.info({ feedCount: this.feeds.size }, 'Oracle feeds service started');
  }

  /**
   * Stop all feeds
   */
  stop(): void {
    this.isRunning = false;
    for (const timer of this.timers.values()) {
      clearInterval(timer);
    }
    this.timers.clear();
    logger.info('Oracle feeds service stopped');
  }

  /**
   * Start a single feed
   */
  private startFeed(marketId: bigint, feed: OracleFeed): void {
    // Clear existing timer if any
    const existingTimer = this.timers.get(marketId);
    if (existingTimer) {
      clearInterval(existingTimer);
    }

    const timer = setInterval(async () => {
      await this.fetchAndUpdatePrice(marketId, feed);
    }, feed.updateIntervalMs);

    this.timers.set(marketId, timer);

    // Fetch immediately
    this.fetchAndUpdatePrice(marketId, feed);

    logger.info({
      marketId: marketId.toString(),
      symbol: feed.symbol,
      intervalMs: feed.updateIntervalMs,
    }, 'Feed started');
  }

  /**
   * Fetch price based on feed type and update oracle
   */
  private async fetchAndUpdatePrice(marketId: bigint, feed: OracleFeed): Promise<void> {
    try {
      let price: bigint;

      switch (feed.feedType) {
        case 'gas_price':
          price = await this.fetchGasPrice(feed as GasPriceFeed);
          break;
        case 'gold_api':
          price = await this.fetchGoldPrice(feed as GoldApiFeed);
          break;
        case 'custom_api':
          price = await this.fetchCustomApiPrice(feed as CustomApiFeed);
          break;
        default:
          throw new Error(`Unknown feed type: ${(feed as OracleFeed).feedType}`);
      }

      if (price === 0n) {
        logger.warn({ marketId: marketId.toString() }, 'Skipping zero price');
        return;
      }

      const timestamp = Math.floor(Date.now() / 1000);

      // Store last price
      this.lastPrices.set(marketId, { price, timestamp });

      // Update matching engine (in-memory) - skip if not available
      try {
        matchingEngine.updatePrice(marketId, price, timestamp * 1000);
      } catch (e) {
        // Matching engine may not be initialized in test mode
        logger.debug({ marketId: marketId.toString() }, 'Matching engine not available, skipping update');
      }

      // Record to MongoDB price history - skip if not available
      try {
        await priceHistoryRepository.recordPrice(
          marketId.toString(),
          price.toString(),
          undefined,
          timestamp * 1000,
          'operator'  // All oracle feeds are operator type
        );
      } catch (e) {
        // Price history repo may not be initialized in test mode
        logger.debug({ marketId: marketId.toString() }, 'Price history repo not available, skipping record');
      }

      // Submit on-chain if enabled
      if (this.submitOnChain) {
        await this.submitOnChainPrice(marketId, price, BigInt(timestamp));
      }

      this.emit('priceUpdated', {
        marketId,
        symbol: feed.symbol,
        price,
        timestamp,
        feedType: feed.feedType,
      });

      logger.debug({
        marketId: marketId.toString(),
        symbol: feed.symbol,
        price: price.toString(),
        priceFormatted: this.formatPrice(price, feed),
      }, 'Price updated');
    } catch (error) {
      logger.error({
        error,
        marketId: marketId.toString(),
        feedType: feed.feedType,
      }, 'Failed to fetch/update price');
    }
  }

  /**
   * Fetch gas price from RPC
   */
  private async fetchGasPrice(feed: GasPriceFeed): Promise<bigint> {
    // Create a minimal chain config for the client
    const chainConfig: Chain = {
      id: feed.chainId,
      name: `Chain ${feed.chainId}`,
      nativeCurrency: { name: 'Native', symbol: 'ETH', decimals: 18 },
      rpcUrls: {
        default: { http: [feed.rpcUrl] },
      },
    };
    
    const client = createPublicClient({
      chain: chainConfig,
      transport: http(feed.rpcUrl),
    });

    // Get gas price in wei
    const gasPrice = await client.getGasPrice();
    
    // Apply multiplier if specified (default 1e18 = 1x)
    const multiplier = feed.priceMultiplier ?? PRICE_PRECISION;
    const adjustedPrice = (gasPrice * multiplier) / PRICE_PRECISION;

    logger.debug({
      symbol: feed.symbol,
      chainId: feed.chainId,
      gasPriceGwei: formatGwei(gasPrice),
      adjustedPrice: adjustedPrice.toString(),
    }, 'Gas price fetched');

    return adjustedPrice;
  }

  /**
   * Fetch gold price from goldapi.io
   */
  private async fetchGoldPrice(feed: GoldApiFeed): Promise<bigint> {
    const url = `https://www.goldapi.io/api/${feed.metal}/${feed.currency}`;
    
    const response = await fetch(url, {
      method: 'GET',
      headers: {
        'x-access-token': feed.apiKey,
      },
    });

    if (!response.ok) {
      throw new Error(`Gold API error: ${response.status} ${response.statusText}`);
    }

    const data = await response.json() as Record<string, unknown>;
    
    // Extract price based on configured field
    const priceValue = data[feed.priceField];
    
    if (typeof priceValue !== 'number') {
      throw new Error(`Invalid price field: ${feed.priceField}`);
    }

    // Convert to 18 decimals
    // Gold prices are typically in USD with 2-6 decimal places
    const price = BigInt(Math.round(priceValue * 1e18));

    logger.debug({
      symbol: feed.symbol,
      metal: feed.metal,
      currency: feed.currency,
      rawPrice: priceValue,
      price18d: price.toString(),
    }, 'Gold price fetched');

    return price;
  }

  /**
   * Fetch price from custom API
   */
  private async fetchCustomApiPrice(feed: CustomApiFeed): Promise<bigint> {
    const options: RequestInit = {
      method: feed.method,
      headers: feed.headers,
    };

    if (feed.method === 'POST' && feed.body) {
      options.body = feed.body;
    }

    const response = await fetch(feed.apiUrl, options);

    if (!response.ok) {
      throw new Error(`Custom API error: ${response.status} ${response.statusText}`);
    }

    const data = await response.json() as Record<string, unknown>;
    
    // Extract price using JSON path
    const priceValue = this.extractJsonPath(data, feed.priceJsonPath);
    
    if (typeof priceValue !== 'number' && typeof priceValue !== 'string') {
      throw new Error(`Invalid price at path: ${feed.priceJsonPath}`);
    }

    // Convert to 18 decimals
    const numValue = typeof priceValue === 'string' ? parseFloat(priceValue) : priceValue;
    const decimalAdjustment = 18 - feed.priceDecimals;
    const price = BigInt(Math.round(numValue * (10 ** decimalAdjustment)));

    logger.debug({
      symbol: feed.symbol,
      rawPrice: numValue,
      price18d: price.toString(),
    }, 'Custom API price fetched');

    return price;
  }

  /**
   * Extract value from JSON using dot notation path
   */
  private extractJsonPath(obj: unknown, path: string): unknown {
    const parts = path.split('.');
    let current: unknown = obj;
    
    for (const part of parts) {
      if (current === null || current === undefined) {
        return undefined;
      }
      current = (current as Record<string, unknown>)[part];
    }
    
    return current;
  }

  /**
   * Submit price on-chain with operator signature
   */
  private async submitOnChainPrice(
    marketId: bigint,
    price: bigint,
    timestamp: bigint
  ): Promise<void> {
    try {
      const signature = await blockchainService.signPriceUpdate(marketId, price, timestamp);
      const txHash = await blockchainService.updateOperatorPrice(marketId, price, timestamp, signature);
      
      logger.info({
        marketId: marketId.toString(),
        price: price.toString(),
        txHash,
      }, 'On-chain price updated');
    } catch (error) {
      logger.error({
        error,
        marketId: marketId.toString(),
      }, 'Failed to submit on-chain price');
    }
  }

  /**
   * Format price for logging
   */
  private formatPrice(price: bigint, feed: OracleFeed): string {
    const priceNum = Number(price) / 1e18;
    
    if (feed.feedType === 'gas_price') {
      return `${priceNum.toFixed(2)} gwei`;
    } else if (feed.feedType === 'gold_api') {
      return `$${priceNum.toFixed(2)}`;
    }
    return priceNum.toFixed(6);
  }

  /**
   * Get current price for a market
   */
  getPrice(marketId: bigint): { price: bigint; timestamp: number } | undefined {
    return this.lastPrices.get(marketId);
  }

  /**
   * Get all feeds
   */
  getFeeds(): OracleFeed[] {
    return Array.from(this.feeds.values());
  }

  /**
   * Enable/disable on-chain submission
   */
  setSubmitOnChain(enabled: boolean): void {
    this.submitOnChain = enabled;
    logger.info({ submitOnChain: enabled }, 'On-chain submission updated');
  }

  /**
   * Manually trigger price update for a market
   */
  async triggerUpdate(marketId: bigint): Promise<void> {
    const feed = this.feeds.get(marketId);
    if (!feed) {
      throw new Error(`Feed not found for market ${marketId}`);
    }
    await this.fetchAndUpdatePrice(marketId, feed);
  }

  /**
   * Enable a feed
   */
  enableFeed(marketId: bigint): void {
    const feed = this.feeds.get(marketId);
    if (feed) {
      feed.enabled = true;
      if (this.isRunning) {
        this.startFeed(marketId, feed);
      }
    }
  }

  /**
   * Disable a feed
   */
  disableFeed(marketId: bigint): void {
    const feed = this.feeds.get(marketId);
    if (feed) {
      feed.enabled = false;
      const timer = this.timers.get(marketId);
      if (timer) {
        clearInterval(timer);
        this.timers.delete(marketId);
      }
    }
  }
}

// ============ Factory Functions ============

/**
 * Create a gas price feed configuration
 */
export function createGasPriceFeed(
  marketId: bigint,
  symbol: string,
  rpcUrl: string,
  chainId: number,
  options?: {
    updateIntervalMs?: number;
    priceMultiplier?: bigint;
    enabled?: boolean;
  }
): GasPriceFeed {
  return {
    marketId,
    symbol,
    feedType: 'gas_price',
    rpcUrl,
    chainId,
    updateIntervalMs: options?.updateIntervalMs ?? 3600000, // 1 hour default
    priceMultiplier: options?.priceMultiplier,
    enabled: options?.enabled ?? true,
  };
}

/**
 * Create a gold API feed configuration
 */
export function createGoldApiFeed(
  marketId: bigint,
  symbol: string,
  apiKey: string,
  options?: {
    metal?: 'XAU' | 'XAG' | 'XPT' | 'XPD';
    currency?: string;
    priceField?: 'price' | 'price_gram_24k' | 'price_gram_22k';
    updateIntervalMs?: number;
    enabled?: boolean;
  }
): GoldApiFeed {
  return {
    marketId,
    symbol,
    feedType: 'gold_api',
    apiKey,
    metal: options?.metal ?? 'XAU',
    currency: options?.currency ?? 'USD',
    priceField: options?.priceField ?? 'price',
    updateIntervalMs: options?.updateIntervalMs ?? 3600000, // 1 hour default
    enabled: options?.enabled ?? true,
  };
}

/**
 * Create a custom API feed configuration
 */
export function createCustomApiFeed(
  marketId: bigint,
  symbol: string,
  apiUrl: string,
  priceJsonPath: string,
  options?: {
    method?: 'GET' | 'POST';
    headers?: Record<string, string>;
    body?: string;
    priceDecimals?: number;
    updateIntervalMs?: number;
    enabled?: boolean;
  }
): CustomApiFeed {
  return {
    marketId,
    symbol,
    feedType: 'custom_api',
    apiUrl,
    priceJsonPath,
    method: options?.method ?? 'GET',
    headers: options?.headers,
    body: options?.body,
    priceDecimals: options?.priceDecimals ?? 2,
    updateIntervalMs: options?.updateIntervalMs ?? 3600000, // 1 hour default
    enabled: options?.enabled ?? true,
  };
}

// Singleton instance
export const oracleFeedsService = new OracleFeedsService();
