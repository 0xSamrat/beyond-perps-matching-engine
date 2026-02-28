import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { z } from 'zod';
import { matchingEngine } from '../engine/index.js';
import { Deposit } from '../types/index.js';
import pino from 'pino';

const logger = pino({ name: 'DepositRoutes' });

// Validation schema
const submitDepositSchema = z.object({
  depositor: z.string().regex(/^0x[a-fA-F0-9]{40}$/),
  permit: z.object({
    token: z.string().regex(/^0x[a-fA-F0-9]{40}$/),
    amount: z.string(),
    nonce: z.string(),
    deadline: z.string(),
  }),
  intent: z.object({
    nonce: z.string(),
    deadline: z.string(),
  }),
  signature: z.string().regex(/^0x[a-fA-F0-9]+$/),
});

export async function depositRoutes(fastify: FastifyInstance): Promise<void> {
  /**
   * Submit a deposit
   */
  fastify.post('/submit', async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      const body = submitDepositSchema.parse(request.body);

      const deposit: Deposit = {
        depositor: body.depositor as `0x${string}`,
        permit: {
          permitted: {
            token: body.permit.token as `0x${string}`,
            amount: BigInt(body.permit.amount),
          },
          nonce: BigInt(body.permit.nonce),
          deadline: BigInt(body.permit.deadline),
        },
        intent: {
          nonce: BigInt(body.intent.nonce),
          deadline: BigInt(body.intent.deadline),
        },
        signature: body.signature as `0x${string}`,
      };

      matchingEngine.submitDeposit(deposit);

      logger.info({
        depositor: body.depositor,
        amount: body.permit.amount,
      }, 'Deposit submitted');

      return reply.send({
        success: true,
        status: 'QUEUED',
        message: 'Deposit queued for processing',
      });
    } catch (error) {
      if (error instanceof z.ZodError) {
        return reply.status(400).send({
          success: false,
          error: 'Validation error',
          details: error.errors,
        });
      }
      
      logger.error({ error }, 'Error submitting deposit');
      return reply.status(500).send({
        success: false,
        error: 'Internal server error',
      });
    }
  });
}
