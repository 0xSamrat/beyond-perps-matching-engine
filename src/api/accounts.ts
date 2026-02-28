import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { blockchainService } from '../services/index.js';
import { matchingEngine } from '../engine/index.js';
import pino from 'pino';

const logger = pino({ name: 'AccountRoutes' });

export async function accountRoutes(fastify: FastifyInstance): Promise<void> {
  /**
   * Get account overview
   */
  fastify.get('/:address', async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      const { address } = request.params as { address: string };
      const trader = address as `0x${string}`;

      const collateral = await blockchainService.getCollateral(trader);
      const availableBalance = await blockchainService.getAvailableBalance(trader);

      // Get all positions
      const stats = matchingEngine.getStats();
      const positions = [];

      for (const marketIdStr of Object.keys(stats.markets)) {
        const marketId = BigInt(marketIdStr);
        
        try {
          const position = await blockchainService.getPosition(trader, marketId);
          
          if (position.size !== 0n) {
            const unrealizedPnL = await blockchainService.getUnrealizedPnL(trader, marketId);
            const liquidationPrice = await blockchainService.getLiquidationPrice(trader, marketId);

            positions.push({
              marketId: marketIdStr,
              size: position.size.toString(),
              avgEntryPrice: position.avgEntryPrice.toString(),
              unrealizedPnL: unrealizedPnL.toString(),
              accumulatedFunding: position.accumulatedFunding.toString(),
              liquidationPrice: liquidationPrice.toString(),
              lastFundingIndex: position.lastFundingIndex.toString(),
            });
          }
        } catch (error) {
          // Skip markets with no position
        }
      }

      // Get open orders
      const orders = matchingEngine.getTraderOrders(trader);

      return reply.send({
        success: true,
        account: {
          address: trader,
          collateral: collateral.toString(),
          availableBalance: availableBalance.toString(),
          positions,
          openOrders: orders.map((o) => ({
            orderId: o.id,
            marketId: o.marketId.toString(),
            side: o.side === 0 ? 'LONG' : 'SHORT',
            size: o.size.toString(),
            remainingSize: o.remainingSize.toString(),
            limitPrice: o.limitPrice.toString(),
            status: o.status,
          })),
        },
      });
    } catch (error) {
      logger.error({ error }, 'Error getting account');
      return reply.status(500).send({
        success: false,
        error: 'Internal server error',
      });
    }
  });

  /**
   * Get position for a specific market
   */
  fastify.get('/:address/position/:marketId', async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      const { address, marketId } = request.params as { address: string; marketId: string };
      const trader = address as `0x${string}`;
      const id = BigInt(marketId);

      const position = await blockchainService.getPosition(trader, id);
      const unrealizedPnL = await blockchainService.getUnrealizedPnL(trader, id);
      
      // Only fetch liquidation price if position exists (size != 0)
      let liquidationPrice = 0n;
      if (position.size !== 0n) {
        try {
          liquidationPrice = await blockchainService.getLiquidationPrice(trader, id);
        } catch {
          // Liquidation price may not be available for small positions
        }
      }

      return reply.send({
        success: true,
        position: {
          marketId,
          size: position.size.toString(),
          avgEntryPrice: position.avgEntryPrice.toString(),
          unrealizedPnL: unrealizedPnL.toString(),
          accumulatedFunding: position.accumulatedFunding.toString(),
          liquidationPrice: liquidationPrice.toString(),
          lastFundingIndex: position.lastFundingIndex.toString(),
        },
      });
    } catch (error) {
      logger.error({ error }, 'Error getting position');
      return reply.status(500).send({
        success: false,
        error: 'Internal server error',
      });
    }
  });

  /**
   * Get collateral balance
   */
  fastify.get('/:address/collateral', async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      const { address } = request.params as { address: string };
      const trader = address as `0x${string}`;

      const collateral = await blockchainService.getCollateral(trader);
      const availableBalance = await blockchainService.getAvailableBalance(trader);

      return reply.send({
        success: true,
        collateral: collateral.toString(),
        availableBalance: availableBalance.toString(),
      });
    } catch (error) {
      logger.error({ error }, 'Error getting collateral');
      return reply.status(500).send({
        success: false,
        error: 'Internal server error',
      });
    }
  });
}
