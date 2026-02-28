import { FastifyInstance } from 'fastify';
import type { WebSocket as WsWebSocket } from '@fastify/websocket';
import { matchingEngine } from '../engine/index.js';
import { priceService } from '../services/index.js';
import pino from 'pino';

const logger = pino({ name: 'WebSocket' });

interface WebSocketClient {
  socket: WsWebSocket;
  subscriptions: Set<string>;
}

const clients: Map<string, WebSocketClient> = new Map();

/**
 * Register WebSocket routes for real-time data
 */
export async function websocketRoutes(fastify: FastifyInstance): Promise<void> {
  // Main WebSocket endpoint
  fastify.get('/stream', { websocket: true }, (socket, _req) => {
    const clientId = `${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
    
    const client: WebSocketClient = {
      socket,
      subscriptions: new Set(),
    };
    
    clients.set(clientId, client);
    logger.info({ clientId }, 'WebSocket client connected');

    // Send welcome message
    socket.send(JSON.stringify({
      type: 'connected',
      clientId,
      timestamp: Date.now(),
    }));

    socket.on('message', (data: Buffer) => {
      try {
        const message = JSON.parse(data.toString());
        handleMessage(clientId, client, message);
      } catch (error) {
        socket.send(JSON.stringify({
          type: 'error',
          error: 'Invalid JSON',
        }));
      }
    });

    socket.on('close', () => {
      clients.delete(clientId);
      logger.info({ clientId }, 'WebSocket client disconnected');
    });

    socket.on('error', (error: Error) => {
      logger.error({ error, clientId }, 'WebSocket error');
      clients.delete(clientId);
    });
  });

  // Setup event listeners for broadcasting
  setupEventBroadcasting();
}

/**
 * Handle incoming WebSocket messages
 */
function handleMessage(
  clientId: string,
  client: WebSocketClient,
  message: { action: string; channel?: string; marketId?: string }
): void {
  const { action, channel, marketId } = message;

  switch (action) {
    case 'subscribe':
      if (channel) {
        const subKey = marketId ? `${channel}:${marketId}` : channel;
        client.subscriptions.add(subKey);
        
        client.socket.send(JSON.stringify({
          type: 'subscribed',
          channel: subKey,
        }));
        
        logger.debug({ clientId, channel: subKey }, 'Client subscribed');
      }
      break;

    case 'unsubscribe':
      if (channel) {
        const subKey = marketId ? `${channel}:${marketId}` : channel;
        client.subscriptions.delete(subKey);
        
        client.socket.send(JSON.stringify({
          type: 'unsubscribed',
          channel: subKey,
        }));
      }
      break;

    case 'ping':
      client.socket.send(JSON.stringify({
        type: 'pong',
        timestamp: Date.now(),
      }));
      break;

    default:
      client.socket.send(JSON.stringify({
        type: 'error',
        error: `Unknown action: ${action}`,
      }));
  }
}

/**
 * Setup event broadcasting from matching engine
 */
function setupEventBroadcasting(): void {
  // Price updates
  matchingEngine.on('priceUpdate', (data: { marketId: bigint; price: bigint; timestamp: number }) => {
    broadcast(`prices:${data.marketId}`, {
      type: 'price',
      marketId: data.marketId.toString(),
      price: data.price.toString(),
      timestamp: data.timestamp,
    });
    
    // Also broadcast to general prices channel
    broadcast('prices', {
      type: 'price',
      marketId: data.marketId.toString(),
      price: data.price.toString(),
      timestamp: data.timestamp,
    });
  });

  // Match events
  matchingEngine.on('match', (match: { 
    id: string;
    makerOrder: { trader: `0x${string}` };
    takerOrder: { trader: `0x${string}`; marketId: bigint };
    executionPrice: bigint;
    executionSize: bigint;
    timestamp: number;
  }) => {
    const marketId = match.takerOrder.marketId.toString();
    
    broadcast(`trades:${marketId}`, {
      type: 'trade',
      matchId: match.id,
      marketId,
      price: match.executionPrice.toString(),
      size: match.executionSize.toString(),
      timestamp: match.timestamp,
    });
    
    // Broadcast to general trades channel
    broadcast('trades', {
      type: 'trade',
      matchId: match.id,
      marketId,
      price: match.executionPrice.toString(),
      size: match.executionSize.toString(),
      timestamp: match.timestamp,
    });

    // Notify maker
    broadcast(`user:${match.makerOrder.trader}`, {
      type: 'fill',
      matchId: match.id,
      marketId,
      price: match.executionPrice.toString(),
      size: match.executionSize.toString(),
      role: 'maker',
      timestamp: match.timestamp,
    });

    // Notify taker
    broadcast(`user:${match.takerOrder.trader}`, {
      type: 'fill',
      matchId: match.id,
      marketId,
      price: match.executionPrice.toString(),
      size: match.executionSize.toString(),
      role: 'taker',
      timestamp: match.timestamp,
    });
  });

  // Order added
  matchingEngine.on('orderAdded', (order: { id: string; trader: `0x${string}`; marketId: bigint }) => {
    broadcast(`user:${order.trader}`, {
      type: 'orderAdded',
      orderId: order.id,
      marketId: order.marketId.toString(),
    });
  });

  // Order cancelled
  matchingEngine.on('orderCancelled', (order: { id: string; trader: `0x${string}`; marketId: bigint }) => {
    broadcast(`user:${order.trader}`, {
      type: 'orderCancelled',
      orderId: order.id,
      marketId: order.marketId.toString(),
    });
  });

  // Order expired
  matchingEngine.on('orderExpired', (order: { id: string; trader: `0x${string}`; marketId: bigint; intent: { deadline: bigint } }) => {
    broadcast(`user:${order.trader}`, {
      type: 'orderExpired',
      orderId: order.id,
      marketId: order.marketId.toString(),
      deadline: order.intent.deadline.toString(),
    });
  });

  // Order rejected (e.g., expired on submission)
  matchingEngine.on('orderRejected', (data: { order: { id: string; trader: `0x${string}`; marketId: bigint }; reason: string }) => {
    broadcast(`user:${data.order.trader}`, {
      type: 'orderRejected',
      orderId: data.order.id,
      marketId: data.order.marketId.toString(),
      reason: data.reason,
    });
  });

  // LP trade
  matchingEngine.on('lpTrade', (order: { id: string; trader: `0x${string}`; marketId: bigint; size: bigint }) => {
    const marketId = order.marketId.toString();
    
    broadcast(`user:${order.trader}`, {
      type: 'lpFill',
      orderId: order.id,
      marketId,
      size: order.size.toString(),
    });
    
    broadcast(`trades:${marketId}`, {
      type: 'lpTrade',
      orderId: order.id,
      marketId,
      size: order.size.toString(),
      timestamp: Date.now(),
    });
  });

  // Batch confirmations
  matchingEngine.on('depositBatchConfirmed', (data: { txHash: string }) => {
    broadcast('system', {
      type: 'depositBatchConfirmed',
      txHash: data.txHash,
    });
  });

  matchingEngine.on('settlementBatchConfirmed', (data: { txHash: string }) => {
    broadcast('system', {
      type: 'settlementBatchConfirmed',
      txHash: data.txHash,
    });
  });
}

/**
 * Broadcast message to all subscribed clients
 */
function broadcast(channel: string, data: Record<string, unknown>): void {
  const message = JSON.stringify(data);
  
  for (const client of clients.values()) {
    if (client.subscriptions.has(channel)) {
      try {
        client.socket.send(message);
      } catch (error) {
        logger.error({ error, channel }, 'Error broadcasting to client');
      }
    }
  }
}

/**
 * Get connected client count
 */
export function getClientCount(): number {
  return clients.size;
}
