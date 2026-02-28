import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { z } from 'zod';
import { blockchainService } from '../services/index.js';
import pino from 'pino';

const logger = pino({ name: 'WithdrawalRoutes' });

// Validation schema
const submitWithdrawalSchema = z.object({
  owner: z.string().regex(/^0x[a-fA-F0-9]{40}$/),
  intent: z.object({
    amount: z.string(),
    recipient: z.string().regex(/^0x[a-fA-F0-9]{40}$/),
    nonce: z.string(),
    deadline: z.string(),
  }),
  signature: z.string().regex(/^0x[a-fA-F0-9]+$/),
});

export async function withdrawalRoutes(fastify: FastifyInstance): Promise<void> {
  /**
   * Submit a withdrawal
   */
  fastify.post('/submit', async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      const body = submitWithdrawalSchema.parse(request.body);

      const owner = body.owner as `0x${string}`;
      const intent = {
        amount: BigInt(body.intent.amount),
        recipient: body.intent.recipient as `0x${string}`,
        nonce: BigInt(body.intent.nonce),
        deadline: BigInt(body.intent.deadline),
      };
      const signature = body.signature as `0x${string}`;

      // Execute withdrawal on-chain
      const hash = await blockchainService.withdrawWithSignature(owner, intent, signature);

      logger.info({
        owner: body.owner,
        amount: body.intent.amount,
        recipient: body.intent.recipient,
        txHash: hash,
      }, 'Withdrawal submitted');

      return reply.send({
        success: true,
        txHash: hash,
        message: 'Withdrawal submitted successfully',
      });
    } catch (error) {
      if (error instanceof z.ZodError) {
        return reply.status(400).send({
          success: false,
          error: 'Validation error',
          details: error.errors,
        });
      }
      
      logger.error({ error }, 'Error submitting withdrawal');
      return reply.status(500).send({
        success: false,
        error: error instanceof Error ? error.message : 'Internal server error',
      });
    }
  });

  /**
   * Get collateral available for withdrawal
   */
  fastify.get('/available/:address', async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      const { address } = request.params as { address: string };
      const trader = address as `0x${string}`;

      const availableBalance = await blockchainService.getAvailableBalance(trader);

      return reply.send({
        success: true,
        address: trader,
        availableBalance: availableBalance.toString(),
      });
    } catch (error) {
      logger.error({ error }, 'Error getting available balance');
      return reply.status(500).send({
        success: false,
        error: 'Internal server error',
      });
    }
  });
}
