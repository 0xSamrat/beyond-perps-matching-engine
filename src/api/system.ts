import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { matchingEngine } from '../engine/index.js';
import { blockchainService } from '../services/index.js';
import pino from 'pino';

const logger = pino({ name: 'SystemRoutes' });

export async function systemRoutes(fastify: FastifyInstance): Promise<void> {
  /**
   * Health check
   */
  fastify.get('/health', async (_request: FastifyRequest, reply: FastifyReply) => {
    return reply.send({
      status: 'ok',
      timestamp: Date.now(),
    });
  });

  /**
   * Get engine statistics
   */
  fastify.get('/stats', async (_request: FastifyRequest, reply: FastifyReply) => {
    try {
      const stats = matchingEngine.getStats();

      return reply.send({
        success: true,
        stats,
      });
    } catch (error) {
      logger.error({ error }, 'Error getting stats');
      return reply.status(500).send({
        success: false,
        error: 'Internal server error',
      });
    }
  });

  /**
   * Force process pending batches
   */
  fastify.post('/flush', async (_request: FastifyRequest, reply: FastifyReply) => {
    try {
      await matchingEngine.flushBatch();

      return reply.send({
        success: true,
        message: 'Batch flushed',
      });
    } catch (error) {
      logger.error({ error }, 'Error flushing batch');
      return reply.status(500).send({
        success: false,
        error: 'Internal server error',
      });
    }
  });

  /**
   * Get operator info
   */
  fastify.get('/operator', async (_request: FastifyRequest, reply: FastifyReply) => {
    try {
      return reply.send({
        success: true,
        operator: blockchainService.operatorAddress,
      });
    } catch (error) {
      logger.error({ error }, 'Error getting operator');
      return reply.status(500).send({
        success: false,
        error: 'Internal server error',
      });
    }
  });
}
