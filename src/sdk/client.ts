import {
  createWalletClient,
  http,
  type WalletClient,
  encodePacked,
  keccak256,
  encodeAbiParameters,
  parseAbiParameters,
} from 'viem';
import { privateKeyToAccount, type PrivateKeyAccount } from 'viem/accounts';
import { bsc } from 'viem/chains';

// Types
export interface BeyondPerpsConfig {
  apiUrl: string;
  wsUrl?: string;
  rpcUrl?: string;
  chainId?: number;
  privateKey?: `0x${string}`;
  usdcAddress: `0x${string}`;
  permit2Address?: `0x${string}`;
}

export interface TradeParams {
  marketId: number;
  side: 'LONG' | 'SHORT';
  size: bigint;
  leverage: number;
  orderType?: 'MARKET' | 'LIMIT' | 'STOP_MARKET' | 'STOP_LIMIT';
  limitPrice?: bigint;
  triggerPrice?: bigint;
  slippageBps?: number;
  reduceOnly?: boolean;
  depositAmount?: bigint;
}

export interface Position {
  marketId: string;
  size: string;
  avgEntryPrice: string;
  unrealizedPnL: string;
  realizedPnL: string;
  liquidationPrice: string;
}

export interface AccountInfo {
  address: string;
  collateral: string;
  availableBalance: string;
  positions: Position[];
}

export interface MarketInfo {
  id: string;
  name: string;
  symbol: string;
  isActive: boolean;
  maxLeverage: number;
  currentPrice: string;
  bestBid: string | null;
  bestAsk: string | null;
}

// Type hashes for Permit2
const TOKEN_PERMISSIONS_TYPEHASH = keccak256(
  encodePacked(['string'], ['TokenPermissions(address token,uint256 amount)'])
);

const TRADE_INTENT_TYPEHASH = keccak256(
  encodePacked(
    ['string'],
    ['TradeIntent(uint256 marketId,uint8 orderType,uint8 side,uint256 size,uint256 limitPrice,uint256 triggerPrice,uint256 leverage,uint256 slippageBps,bool reduceOnly,uint256 nonce,uint256 deadline)']
  )
);

const DEPOSIT_INTENT_TYPEHASH = keccak256(
  encodePacked(['string'], ['DepositIntent(uint256 nonce,uint256 deadline)'])
);

/**
 * Beyond Perps Client SDK
 * For AI agents and automated trading systems
 */
export class BeyondPerpsClient {
  private config: BeyondPerpsConfig;
  private walletClient: WalletClient | null = null;
  private account: PrivateKeyAccount | null = null;
  private ws: WebSocket | null = null;
  private nonce: bigint = 1n;

  constructor(config: BeyondPerpsConfig) {
    this.config = {
      permit2Address: '0x000000000022D473030F116dDEE9F6B43aC78BA3',
      chainId: 56,
      ...config,
    };

    if (config.privateKey && config.rpcUrl) {
      this.account = privateKeyToAccount(config.privateKey);
      this.walletClient = createWalletClient({
        account: this.account,
        chain: bsc,
        transport: http(config.rpcUrl),
      });
    }
  }

  get address(): `0x${string}` | null {
    return this.account?.address ?? null;
  }

  // ============ Trading Methods ============

  /**
   * Open a position
   */
  async openPosition(params: TradeParams): Promise<{ orderId: string; status: string }> {
    if (!this.account) throw new Error('No wallet configured');

    const deadline = BigInt(Math.floor(Date.now() / 1000) + 3600); // 1 hour
    const intentNonce = this.nonce++;
    const permitNonce = this.nonce++;

    // Build trade intent
    const intent = {
      marketId: BigInt(params.marketId),
      orderType: this.getOrderTypeValue(params.orderType ?? 'MARKET'),
      side: params.side === 'LONG' ? 0 : 1,
      size: params.size,
      limitPrice: params.limitPrice ?? 0n,
      triggerPrice: params.triggerPrice ?? 0n,
      leverage: BigInt(params.leverage),
      slippageBps: BigInt(params.slippageBps ?? 100),
      reduceOnly: params.reduceOnly ?? false,
      nonce: intentNonce,
      deadline,
    };

    // Build permit
    const permit = {
      token: this.config.usdcAddress,
      amount: params.depositAmount ?? 0n,
      nonce: permitNonce,
      deadline,
    };

    // Sign
    const signature = await this.signTradePermit(permit, intent);

    // Submit to API
    const response = await this.post('/orders/submit', {
      trader: this.account.address,
      marketId: params.marketId.toString(),
      side: params.side,
      orderType: params.orderType ?? 'MARKET',
      size: params.size.toString(),
      limitPrice: params.limitPrice?.toString(),
      triggerPrice: params.triggerPrice?.toString(),
      leverage: params.leverage,
      slippageBps: params.slippageBps ?? 100,
      reduceOnly: params.reduceOnly ?? false,
      permit: {
        token: permit.token,
        amount: permit.amount.toString(),
        nonce: permit.nonce.toString(),
        deadline: permit.deadline.toString(),
      },
      intent: {
        nonce: intent.nonce.toString(),
        deadline: intent.deadline.toString(),
      },
      signature,
    });

    return response as { orderId: string; status: string };
  }

  /**
   * Close a position
   */
  async closePosition(marketId: number, size: bigint): Promise<{ orderId: string; status: string }> {
    // Get current position to determine side
    const position = await this.getPosition(marketId);
    const currentSize = BigInt(position.size);
    
    if (currentSize === 0n) {
      throw new Error('No position to close');
    }

    const closeSide = currentSize > 0n ? 'SHORT' : 'LONG';
    const closeSize = currentSize > 0n ? currentSize : -currentSize;
    const actualSize = size > 0n && size < closeSize ? size : closeSize;

    return this.openPosition({
      marketId,
      side: closeSide,
      size: actualSize,
      leverage: 1, // Doesn't matter for reduce-only
      reduceOnly: true,
    });
  }

  /**
   * Deposit collateral
   */
  async deposit(amount: bigint): Promise<{ success: boolean; status: string }> {
    if (!this.account) throw new Error('No wallet configured');

    const deadline = BigInt(Math.floor(Date.now() / 1000) + 3600);
    const intentNonce = this.nonce++;
    const permitNonce = this.nonce++;

    const intent = {
      nonce: intentNonce,
      deadline,
    };

    const permit = {
      token: this.config.usdcAddress,
      amount,
      nonce: permitNonce,
      deadline,
    };

    const signature = await this.signDepositPermit(permit, intent);

    const response = await this.post('/deposits/submit', {
      depositor: this.account.address,
      permit: {
        token: permit.token,
        amount: permit.amount.toString(),
        nonce: permit.nonce.toString(),
        deadline: permit.deadline.toString(),
      },
      intent: {
        nonce: intent.nonce.toString(),
        deadline: intent.deadline.toString(),
      },
      signature,
    });

    return response as { success: boolean; status: string };
  }

  /**
   * Cancel an order
   */
  async cancelOrder(marketId: number, orderId: string): Promise<{ success: boolean }> {
    return this.post('/orders/cancel', { marketId: marketId.toString(), orderId }) as Promise<{ success: boolean }>;
  }

  // ============ Query Methods ============

  /**
   * Get account info
   */
  async getAccount(): Promise<AccountInfo> {
    if (!this.account) throw new Error('No wallet configured');
    const response = await this.get(`/accounts/${this.account.address}`);
    return (response as { account: AccountInfo }).account;
  }

  /**
   * Get position for a market
   */
  async getPosition(marketId: number): Promise<Position> {
    if (!this.account) throw new Error('No wallet configured');
    const response = await this.get(`/accounts/${this.account.address}/position/${marketId}`);
    return (response as { position: Position }).position;
  }

  /**
   * Get collateral balance
   */
  async getCollateral(): Promise<{ collateral: string; availableBalance: string }> {
    if (!this.account) throw new Error('No wallet configured');
    const response = await this.get(`/accounts/${this.account.address}/collateral`);
    return response as { collateral: string; availableBalance: string };
  }

  /**
   * Get market info
   */
  async getMarket(marketId: number): Promise<MarketInfo> {
    const response = await this.get(`/markets/${marketId}`);
    return (response as { market: MarketInfo }).market;
  }

  /**
   * Get all markets
   */
  async getMarkets(): Promise<MarketInfo[]> {
    const response = await this.get('/markets');
    return (response as { markets: MarketInfo[] }).markets;
  }

  /**
   * Get current price
   */
  async getPrice(marketId: number): Promise<{ indexPrice: string; bestBid: string | null; bestAsk: string | null }> {
    return this.get(`/markets/${marketId}/price`) as Promise<{ indexPrice: string; bestBid: string | null; bestAsk: string | null }>;
  }

  /**
   * Get order book
   */
  async getOrderBook(marketId: number, levels: number = 20): Promise<{ bids: Array<{ price: string; size: string }>; asks: Array<{ price: string; size: string }> }> {
    return this.get(`/markets/${marketId}/orderbook?levels=${levels}`) as Promise<{ bids: Array<{ price: string; size: string }>; asks: Array<{ price: string; size: string }> }>;
  }

  // ============ WebSocket Methods ============

  /**
   * Connect to WebSocket
   */
  connect(): Promise<void> {
    return new Promise((resolve, reject) => {
      const wsUrl = this.config.wsUrl ?? this.config.apiUrl.replace('http', 'ws') + '/ws/stream';
      this.ws = new WebSocket(wsUrl);

      this.ws.onopen = () => {
        console.log('WebSocket connected');
        resolve();
      };

      this.ws.onerror = (error) => {
        console.error('WebSocket error:', error);
        reject(error);
      };

      this.ws.onclose = () => {
        console.log('WebSocket disconnected');
      };
    });
  }

  /**
   * Subscribe to a channel
   */
  subscribe(channel: string, marketId?: number): void {
    if (!this.ws) throw new Error('WebSocket not connected');
    this.ws.send(JSON.stringify({
      action: 'subscribe',
      channel,
      marketId: marketId?.toString(),
    }));
  }

  /**
   * Subscribe to user events
   */
  subscribeToUserEvents(): void {
    if (!this.account) throw new Error('No wallet configured');
    this.subscribe('user', undefined);
    this.ws?.send(JSON.stringify({
      action: 'subscribe',
      channel: `user:${this.account.address}`,
    }));
  }

  /**
   * Listen for events
   */
  onMessage(callback: (data: Record<string, unknown>) => void): void {
    if (!this.ws) throw new Error('WebSocket not connected');
    this.ws.onmessage = (event) => {
      const data = JSON.parse(event.data as string);
      callback(data);
    };
  }

  /**
   * Disconnect WebSocket
   */
  disconnect(): void {
    this.ws?.close();
    this.ws = null;
  }

  // ============ Signature Methods ============

  private async signTradePermit(
    permit: { token: `0x${string}`; amount: bigint; nonce: bigint; deadline: bigint },
    intent: { marketId: bigint; orderType: number; side: number; size: bigint; limitPrice: bigint; triggerPrice: bigint; leverage: bigint; slippageBps: bigint; reduceOnly: boolean; nonce: bigint; deadline: bigint }
  ): Promise<`0x${string}`> {
    if (!this.account || !this.walletClient) throw new Error('No wallet configured');

    const domainSeparator = this.getPermit2DomainSeparator();

    const tokenPermissionsHash = keccak256(
      encodeAbiParameters(
        parseAbiParameters('bytes32, address, uint256'),
        [TOKEN_PERMISSIONS_TYPEHASH, permit.token, permit.amount]
      )
    );

    const witnessHash = keccak256(
      encodeAbiParameters(
        parseAbiParameters('bytes32, uint256, uint8, uint8, uint256, uint256, uint256, uint256, uint256, bool, uint256, uint256'),
        [
          TRADE_INTENT_TYPEHASH,
          intent.marketId,
          intent.orderType,
          intent.side,
          intent.size,
          intent.limitPrice,
          intent.triggerPrice,
          intent.leverage,
          intent.slippageBps,
          intent.reduceOnly,
          intent.nonce,
          intent.deadline,
        ]
      )
    );

    const typeHash = keccak256(
      encodePacked(
        ['string'],
        ['PermitWitnessTransferFrom(TokenPermissions permitted,address spender,uint256 nonce,uint256 deadline,TradeIntent witness)TokenPermissions(address token,uint256 amount)TradeIntent(uint256 marketId,uint8 orderType,uint8 side,uint256 size,uint256 limitPrice,uint256 triggerPrice,uint256 leverage,uint256 slippageBps,bool reduceOnly,uint256 nonce,uint256 deadline)']
      )
    );

    // Note: spender would be PerpRouter address - needs to be configured
    const structHash = keccak256(
      encodeAbiParameters(
        parseAbiParameters('bytes32, bytes32, address, uint256, uint256, bytes32'),
        [typeHash, tokenPermissionsHash, this.config.usdcAddress, permit.nonce, permit.deadline, witnessHash]
      )
    );

    const digest = keccak256(
      encodePacked(['string', 'bytes32', 'bytes32'], ['\x19\x01', domainSeparator, structHash])
    );

    const signature = await this.account!.signMessage({ message: { raw: digest } });
    return signature;
  }

  private async signDepositPermit(
    permit: { token: `0x${string}`; amount: bigint; nonce: bigint; deadline: bigint },
    intent: { nonce: bigint; deadline: bigint }
  ): Promise<`0x${string}`> {
    if (!this.account) throw new Error('No wallet configured');

    const domainSeparator = this.getPermit2DomainSeparator();

    const tokenPermissionsHash = keccak256(
      encodeAbiParameters(
        parseAbiParameters('bytes32, address, uint256'),
        [TOKEN_PERMISSIONS_TYPEHASH, permit.token, permit.amount]
      )
    );

    const witnessHash = keccak256(
      encodeAbiParameters(
        parseAbiParameters('bytes32, uint256, uint256'),
        [DEPOSIT_INTENT_TYPEHASH, intent.nonce, intent.deadline]
      )
    );

    const typeHash = keccak256(
      encodePacked(
        ['string'],
        ['PermitWitnessTransferFrom(TokenPermissions permitted,address spender,uint256 nonce,uint256 deadline,DepositIntent witness)DepositIntent(uint256 nonce,uint256 deadline)TokenPermissions(address token,uint256 amount)']
      )
    );

    const structHash = keccak256(
      encodeAbiParameters(
        parseAbiParameters('bytes32, bytes32, address, uint256, uint256, bytes32'),
        [typeHash, tokenPermissionsHash, this.config.usdcAddress, permit.nonce, permit.deadline, witnessHash]
      )
    );

    const digest = keccak256(
      encodePacked(['string', 'bytes32', 'bytes32'], ['\x19\x01', domainSeparator, structHash])
    );

    const signature = await this.account!.signMessage({ message: { raw: digest } });
    return signature;
  }

  private getPermit2DomainSeparator(): `0x${string}` {
    return keccak256(
      encodeAbiParameters(
        parseAbiParameters('bytes32, bytes32, uint256, address'),
        [
          keccak256(encodePacked(['string'], ['EIP712Domain(string name,uint256 chainId,address verifyingContract)'])),
          keccak256(encodePacked(['string'], ['Permit2'])),
          BigInt(this.config.chainId ?? 56),
          this.config.permit2Address!,
        ]
      )
    );
  }

  private getOrderTypeValue(orderType: string): number {
    const map: Record<string, number> = {
      MARKET: 0,
      LIMIT: 1,
      STOP_MARKET: 2,
      STOP_LIMIT: 3,
    };
    return map[orderType] ?? 0;
  }

  // ============ HTTP Helpers ============

  private async get(path: string): Promise<unknown> {
    const response = await fetch(`${this.config.apiUrl}${path}`);
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}: ${await response.text()}`);
    }
    return response.json();
  }

  private async post(path: string, body: unknown): Promise<unknown> {
    const response = await fetch(`${this.config.apiUrl}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}: ${await response.text()}`);
    }
    return response.json();
  }
}

export default BeyondPerpsClient;
