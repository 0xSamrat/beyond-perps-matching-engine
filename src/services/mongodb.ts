import { MongoClient, Db, Collection, Document } from 'mongodb';
import pino from 'pino';
import { config } from '../config/index.js';

const logger = pino({ name: 'MongoDB' });

/**
 * MongoDB Service - Manages database connection
 */
class MongoDBService {
  private client: MongoClient | null = null;
  private db: Db | null = null;
  private isConnected: boolean = false;

  /**
   * Connect to MongoDB
   */
  async connect(): Promise<void> {
    if (this.isConnected) {
      logger.warn('MongoDB already connected');
      return;
    }

    try {
      logger.info('Connecting to MongoDB...');
      
      this.client = new MongoClient(config.mongodb.uri, {
        maxPoolSize: 10,
        minPoolSize: 2,
        maxIdleTimeMS: 30000,
        connectTimeoutMS: 10000,
        serverSelectionTimeoutMS: 10000,
      });

      await this.client.connect();
      this.db = this.client.db(config.mongodb.dbName);
      this.isConnected = true;

      // Verify connection
      await this.db.command({ ping: 1 });
      logger.info({ dbName: config.mongodb.dbName }, 'MongoDB connected successfully');
    } catch (error) {
      logger.error({ error }, 'Failed to connect to MongoDB');
      throw error;
    }
  }

  /**
   * Disconnect from MongoDB
   */
  async disconnect(): Promise<void> {
    if (!this.isConnected || !this.client) {
      return;
    }

    try {
      await this.client.close();
      this.client = null;
      this.db = null;
      this.isConnected = false;
      logger.info('MongoDB disconnected');
    } catch (error) {
      logger.error({ error }, 'Error disconnecting from MongoDB');
    }
  }

  /**
   * Get database instance
   */
  getDb(): Db {
    if (!this.db) {
      throw new Error('MongoDB not connected. Call connect() first.');
    }
    return this.db;
  }

  /**
   * Get a collection
   */
  getCollection<T extends Document>(name: string): Collection<T> {
    return this.getDb().collection<T>(name);
  }

  /**
   * Check if connected
   */
  isReady(): boolean {
    return this.isConnected;
  }

  /**
   * Health check
   */
  async healthCheck(): Promise<boolean> {
    if (!this.isConnected || !this.db) {
      return false;
    }

    try {
      await this.db.command({ ping: 1 });
      return true;
    } catch {
      return false;
    }
  }
}

// Export singleton instance
export const mongoDBService = new MongoDBService();
