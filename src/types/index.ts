// Order Types
export enum OrderType {
  MARKET = 0,
  LIMIT = 1,
  STOP_MARKET = 2,
  STOP_LIMIT = 3,
}

export enum Side {
  LONG = 0,
  SHORT = 1,
}

export enum OrderStatus {
  PENDING = 'PENDING',
  MATCHED = 'MATCHED',
  PARTIALLY_FILLED = 'PARTIALLY_FILLED',
  FILLED = 'FILLED',
  CANCELLED = 'CANCELLED',
  EXPIRED = 'EXPIRED',
  REJECTED = 'REJECTED',
}

export enum SettlementType {
  MATCHED = 0,
  LP = 1,
}

// Intent Types
export interface DepositIntent {
  nonce: bigint;
  deadline: bigint;
}

export interface TradeIntent {
  marketId: bigint;
  orderType: OrderType;
  side: Side;
  size: bigint;
  limitPrice: bigint;
  triggerPrice: bigint;
  leverage: bigint;
  slippageBps: bigint;
  reduceOnly: boolean;
  nonce: bigint;
  deadline: bigint;
}

export interface WithdrawIntent {
  amount: bigint;
  recipient: `0x${string}`;
  nonce: bigint;
  deadline: bigint;
}

// Permit Types
export interface TokenPermissions {
  token: `0x${string}`;
  amount: bigint;
}

export interface PermitTransferFrom {
  permitted: TokenPermissions;
  nonce: bigint;
  deadline: bigint;
}

// Order Types
export interface Order {
  id: string;
  trader: `0x${string}`;
  marketId: bigint;
  side: Side;
  orderType: OrderType;
  size: bigint;
  remainingSize: bigint;
  limitPrice: bigint;
  triggerPrice: bigint;
  leverage: bigint;
  slippageBps: bigint;
  reduceOnly: boolean;
  status: OrderStatus;
  permit: PermitTransferFrom;
  intent: TradeIntent;
  signature: `0x${string}`;
  createdAt: number;
  updatedAt: number;
}

// Match Types
export interface Match {
  id: string;
  makerOrder: Order;
  takerOrder: Order;
  executionPrice: bigint;
  executionSize: bigint;
  makerFee: bigint;
  takerFee: bigint;
  timestamp: number;
}

// Settlement Types
export interface MatchedSettlement {
  maker: `0x${string}`;
  makerPermit: PermitTransferFrom;
  makerSignature: `0x${string}`;
  makerIntent: TradeIntent;
  taker: `0x${string}`;
  takerPermit: PermitTransferFrom;
  takerSignature: `0x${string}`;
  takerIntent: TradeIntent;
  executionPrice: bigint;
  executionSize: bigint;
}

export interface LPSettlement {
  trader: `0x${string}`;
  permit: PermitTransferFrom;
  signature: `0x${string}`;
  intent: TradeIntent;
  oraclePrice: bigint;
  executionSize: bigint;
}

export interface Settlement {
  settlementType: SettlementType;
  data: MatchedSettlement | LPSettlement;
}

// Deposit Types
export interface Deposit {
  depositor: `0x${string}`;
  permit: PermitTransferFrom;
  intent: DepositIntent;
  signature: `0x${string}`;
}

// Market Data Types
export interface Market {
  id: bigint;
  name: string;
  symbol: string;
  isActive: boolean;
  maxLeverage: number;
  initialMarginBps: number;
  maintenanceMarginBps: number;
  makerFeeBps: number;
  takerFeeBps: number;
  maxPositionSize: bigint;
  maxOpenInterest: bigint;
}

export interface PriceData {
  marketId: bigint;
  price: bigint;
  timestamp: number;
  confidence: bigint;
}

// Position Types
export interface Position {
  size: bigint;
  avgEntryPrice: bigint;
  lastFundingIndex: bigint;
  realizedPnL: bigint;
  lastUpdateTime: bigint;
}

// Account Types
export interface Account {
  address: `0x${string}`;
  collateral: bigint;
  positions: Map<bigint, Position>;
  availableBalance: bigint;
}

// API Request/Response Types
export interface SubmitOrderRequest {
  trader: `0x${string}`;
  marketId: string;
  side: 'LONG' | 'SHORT';
  orderType: 'MARKET' | 'LIMIT' | 'STOP_MARKET' | 'STOP_LIMIT';
  size: string;
  limitPrice?: string;
  triggerPrice?: string;
  leverage: number;
  slippageBps?: number;
  reduceOnly?: boolean;
  permit: {
    token: `0x${string}`;
    amount: string;
    nonce: string;
    deadline: string;
  };
  intent: {
    nonce: string;
    deadline: string;
  };
  signature: `0x${string}`;
}

export interface SubmitDepositRequest {
  depositor: `0x${string}`;
  permit: {
    token: `0x${string}`;
    amount: string;
    nonce: string;
    deadline: string;
  };
  intent: {
    nonce: string;
    deadline: string;
  };
  signature: `0x${string}`;
}

export interface OrderResponse {
  orderId: string;
  status: OrderStatus;
  message?: string;
}

export interface AccountResponse {
  address: `0x${string}`;
  collateral: string;
  availableBalance: string;
  positions: {
    marketId: string;
    size: string;
    avgEntryPrice: string;
    unrealizedPnL: string;
    liquidationPrice: string;
  }[];
}

export interface MarketResponse {
  id: string;
  name: string;
  symbol: string;
  isActive: boolean;
  maxLeverage: number;
  currentPrice: string;
  indexPrice: string;
  fundingRate: string;
  openInterestLong: string;
  openInterestShort: string;
  volume24h: string;
}
