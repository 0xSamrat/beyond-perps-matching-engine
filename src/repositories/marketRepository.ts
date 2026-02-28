import { Collection, ObjectId } from 'mongodb';
import { mongoDBService } from '../services/mongodb.js';
import pino from 'pino';

const logger = pino({ name: 'MarketRepository' });

// ============ Types ============

export type OracleType = 'OPERATOR' | 'PYTH' | 'CUSTOM' | 'COMPOSITE';

export interface OracleConfig {
  oracleType: OracleType;
  // For OPERATOR: gas price or API feed
  operatorConfig?: {
    feedType: 'gas_price' | 'gold_api' | 'custom_api';
    // Gas price config
    rpcUrl?: string;
    chainId?: number;
    priceMultiplier?: string; // bigint as string
    // Gold API config
    apiKey?: string;
    metal?: 'XAU' | 'XAG' | 'XPT' | 'XPD';
    currency?: string;
    priceField?: string;
    // Custom API config
    apiUrl?: string;
    headers?: Record<string, string>;
    method?: 'GET' | 'POST';
    body?: string;
    priceJsonPath?: string;
    priceDecimals?: number;
    // Common
    updateIntervalMs?: number;
  };
  // For PYTH
  pythFeedId?: string;
  // For CUSTOM (on-chain)
  customOracleAddress?: string;
  // For COMPOSITE
  componentMarkets?: number[];
  weights?: number[];
  // Common
  maxStaleness: number; // seconds
  maxDeviationBps: number;
}

export interface MarketDocument {
  _id?: ObjectId;
  marketId: number;
  name: string;
  symbol: string;
  description?: string;
  icon?: string; // URL or base64
  isActive: boolean;
  
  // Market parameters
  maxLeverage: number;
  initialMarginBps: number;
  maintenanceMarginBps: number;
  makerFeeBps: number;
  takerFeeBps: number;
  maxPositionSize: string; // bigint as string (18 decimals)
  maxOpenInterest: string; // bigint as string (18 decimals)
  fundingRateMultiplier: string; // bigint as string
  minOrderSize: string; // bigint as string (18 decimals)
  
  // Oracle configuration
  oracle: OracleConfig;
  
  // Funding configuration
  funding: {
    intervalSeconds: number;
    maxFundingRate: string; // bigint as string
    minFundingRate: string; // bigint as string (negative)
    fundingRateMultiplier: string;
  };
  
  // LP pool configuration
  lpPool: {
    minLiquidity: string; // USDC amount (6 decimals)
  };
  
  // Metadata
  createdAt: Date;
  updatedAt: Date;
  createdBy: string; // Admin wallet address
  deployedOnChain: boolean;
  onChainTxHash?: string;
  
  // Display settings
  pricePrecision: number; // Decimal places for display
  sizePrecision: number; // Decimal places for size
  category: 'crypto' | 'commodity' | 'forex' | 'index' | 'exotic';
  tags: string[];
}

// ============ Repository ============

class MarketRepository {
  private collection: Collection<MarketDocument> | null = null;

  private getCollection(): Collection<MarketDocument> {
    if (!this.collection) {
      this.collection = mongoDBService.getCollection<MarketDocument>('markets');
    }
    return this.collection;
  }

  async initialize(): Promise<void> {
    const collection = this.getCollection();
    
    // Create indexes
    await collection.createIndex({ marketId: 1 }, { unique: true });
    await collection.createIndex({ symbol: 1 }, { unique: true });
    await collection.createIndex({ isActive: 1 });
    await collection.createIndex({ category: 1 });
    await collection.createIndex({ createdAt: -1 });
    
    logger.info('Market repository initialized with indexes');
  }

  /**
   * Create a new market
   */
  async createMarket(market: Omit<MarketDocument, '_id' | 'createdAt' | 'updatedAt'>): Promise<MarketDocument> {
    const collection = this.getCollection();
    
    const now = new Date();
    const doc: MarketDocument = {
      ...market,
      createdAt: now,
      updatedAt: now,
    };
    
    const result = await collection.insertOne(doc);
    
    logger.info({
      marketId: market.marketId,
      symbol: market.symbol,
      name: market.name,
    }, 'Market created');
    
    return { ...doc, _id: result.insertedId };
  }

  /**
   * Get market by ID
   */
  async getMarketById(marketId: number): Promise<MarketDocument | null> {
    const collection = this.getCollection();
    return await collection.findOne({ marketId });
  }

  /**
   * Get market by symbol
   */
  async getMarketBySymbol(symbol: string): Promise<MarketDocument | null> {
    const collection = this.getCollection();
    return await collection.findOne({ symbol: symbol.toUpperCase() });
  }

  /**
   * Get all markets
   */
  async getAllMarkets(includeInactive: boolean = false): Promise<MarketDocument[]> {
    const collection = this.getCollection();
    const filter = includeInactive ? {} : { isActive: true };
    return await collection.find(filter).sort({ marketId: 1 }).toArray();
  }

  /**
   * Get markets by category
   */
  async getMarketsByCategory(category: MarketDocument['category']): Promise<MarketDocument[]> {
    const collection = this.getCollection();
    return await collection.find({ category, isActive: true }).sort({ marketId: 1 }).toArray();
  }

  /**
   * Update market
   */
  async updateMarket(
    marketId: number,
    updates: Partial<Omit<MarketDocument, '_id' | 'marketId' | 'createdAt'>>
  ): Promise<boolean> {
    const collection = this.getCollection();
    
    const result = await collection.updateOne(
      { marketId },
      {
        $set: {
          ...updates,
          updatedAt: new Date(),
        },
      }
    );
    
    if (result.modifiedCount > 0) {
      logger.info({ marketId }, 'Market updated');
    }
    
    return result.modifiedCount > 0;
  }

  /**
   * Mark market as deployed on-chain
   */
  async markDeployed(marketId: number, txHash: string): Promise<boolean> {
    return await this.updateMarket(marketId, {
      deployedOnChain: true,
      onChainTxHash: txHash,
    });
  }

  /**
   * Toggle market active status
   */
  async setMarketActive(marketId: number, isActive: boolean): Promise<boolean> {
    return await this.updateMarket(marketId, { isActive });
  }

  /**
   * Get next available market ID
   */
  async getNextMarketId(): Promise<number> {
    const collection = this.getCollection();
    const lastMarket = await collection.findOne({}, { sort: { marketId: -1 } });
    return lastMarket ? lastMarket.marketId + 1 : 1;
  }

  /**
   * Check if market exists
   */
  async marketExists(marketId: number): Promise<boolean> {
    const collection = this.getCollection();
    const count = await collection.countDocuments({ marketId });
    return count > 0;
  }

  /**
   * Check if symbol is taken
   */
  async symbolExists(symbol: string): Promise<boolean> {
    const collection = this.getCollection();
    const count = await collection.countDocuments({ symbol: symbol.toUpperCase() });
    return count > 0;
  }

  /**
   * Delete market (soft delete by setting inactive)
   */
  async deleteMarket(marketId: number): Promise<boolean> {
    // We don't actually delete, just mark as inactive
    return await this.setMarketActive(marketId, false);
  }

  /**
   * Search markets
   */
  async searchMarkets(query: string): Promise<MarketDocument[]> {
    const collection = this.getCollection();
    return await collection
      .find({
        isActive: true,
        $or: [
          { name: { $regex: query, $options: 'i' } },
          { symbol: { $regex: query, $options: 'i' } },
          { tags: { $in: [query.toLowerCase()] } },
        ],
      })
      .sort({ marketId: 1 })
      .toArray();
  }

  /**
   * Get markets with OPERATOR oracle type (for oracle feeds service)
   */
  async getOperatorMarkets(): Promise<MarketDocument[]> {
    const collection = this.getCollection();
    return await collection
      .find({
        isActive: true,
        'oracle.oracleType': 'OPERATOR',
      })
      .sort({ marketId: 1 })
      .toArray();
  }
}

// Singleton instance
export const marketRepository = new MarketRepository();
