<div align="center">

# Beyond Perps Matching Engine

**High-Performance Off-Chain Order Matching for Perpetual Futures**

[![TypeScript](https://img.shields.io/badge/TypeScript-5.6-blue?logo=typescript)](https://www.typescriptlang.org/)
[![Node.js](https://img.shields.io/badge/Node.js-20+-green?logo=node.js)](https://nodejs.org/)
[![Fastify](https://img.shields.io/badge/Fastify-5.0-black?logo=fastify)](https://www.fastify.io/)
[![MongoDB](https://img.shields.io/badge/MongoDB-7.0-47A248?logo=mongodb)](https://www.mongodb.com/)
[![Docker](https://img.shields.io/badge/Docker-Ready-blue?logo=docker)](https://www.docker.com/)
[![License](https://img.shields.io/badge/License-MIT-yellow)](LICENSE)

*Trade Perpetuals on Markets That Don't Exist Yet*

[Getting Started](#-getting-started) •
[Architecture](#-architecture) •
[API Reference](#-api-reference) •
[Deployment](#-deployment)

</div>

---

## 📋 Table of Contents

- [Overview](#-overview)
- [Key Responsibilities](#-key-responsibilities)
- [Architecture](#-architecture)
- [Tech Stack](#-tech-stack)
- [Getting Started](#-getting-started)
- [Configuration](#-configuration)
- [API Reference](#-api-reference)
- [WebSocket API](#-websocket-api)
- [Oracle Feeds](#-oracle-feeds)
- [Admin API](#-admin-api)
- [Deployment](#-deployment)
- [Development](#-development)
- [Troubleshooting](#-troubleshooting)

---

## 🎯 Overview

The **Beyond Perps Matching Engine** is the off-chain backend powering the Beyond Perps perpetual futures protocol. It enables gasless trading through [Permit2](https://github.com/Uniswap/permit2) signatures while maintaining on-chain settlement for security and transparency.

### What It Does

| Feature | Description |
|---------|-------------|
| **Order Matching** | Matches buy/sell orders using price-time priority |
| **LP Pool Routing** | Routes to liquidity pool when no counterparty exists |
| **Oracle Feeds** | Fetches external prices (gas fees, gold, custom APIs) |
| **Batch Settlement** | Batches transactions for gas efficiency |
| **Real-time Streaming** | WebSocket feeds for prices, trades, and events |

### Why Off-Chain Matching?

| On-Chain Matching | Off-Chain Matching (This) |
|-------------------|---------------------------|
| High gas costs per order | Zero gas for traders |
| Slow (block times) | Instant matching (~10ms) |
| MEV vulnerable | MEV protected |
| Limited throughput | High throughput (1000+ TPS) |

---

## 🔧 Key Responsibilities

The matching engine serves as the central coordinator between traders and the blockchain:

### 1. Order Matching
- **Price-time priority** order book matching (best price first, then earliest order)
- Supports **Market** and **Limit** order types
- Handles **LONG/SHORT** perpetual positions
- Matches takers against makers in the order book
- MongoDB-backed persistence for order recovery

### 2. Order Book Management
- Maintains separate order books per market
- Tracks bids (buy) and asks (sell) at each price level
- Best bid/ask price tracking
- Automatic order expiry (deadline-based)

### 3. Settlement Batching
- Batches matched trades for on-chain settlement
- Creates **MatchedSettlement** (maker-taker P2P trades)
- Creates **LPSettlement** (trades against liquidity pool)
- Submits batched settlements to blockchain periodically (default: 1 second)

### 4. Oracle Price Feeds
- Fetches external prices from multiple sources:
  - **Gas prices** from RPC endpoints (eth_gasPrice)
  - **Gold/Silver prices** from goldapi.io
  - **Custom APIs** with configurable JSON paths
- Updates prices on configurable intervals (default: 1 hour)
- Signs and submits prices on-chain via `OracleAdapter` contract
- Records price history to MongoDB for charting

### 5. LP Pool Integration
- Routes orders to LP pool when order book has no liquidity
- Uses oracle price for LP trade execution
- Validates price staleness before execution

### 6. Real-time Data Streaming
- WebSocket connections for instant updates
- Price feed subscriptions
- Trade confirmations
- Order status updates

---

## 🏗 Architecture

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                              CLIENTS                                        │
│         (Trading Bots, Web UI, AI Agents, Mobile Apps)                      │
└─────────────────────────────────────────────────────────────────────────────┘
                    │                                │
                    │ REST API                       │ WebSocket
                    ▼                                ▼
┌─────────────────────────────────────────────────────────────────────────────┐
│                           API LAYER (Fastify)                               │
├──────────────────┬──────────────────┬──────────────────┬────────────────────┤
│   /api/v1/orders │  /api/v1/deposits│  /api/v1/markets │  /api/v1/ws/stream │
│   - submit       │  - submit        │  - list          │  - prices          │
│   - cancel       │                  │  - orderbook     │  - trades          │
│   - lp-trade     │  /api/v1/withdraw│  - price         │  - user events     │
└──────────────────┴──────────────────┴──────────────────┴────────────────────┘
                                      │
                                      ▼
┌─────────────────────────────────────────────────────────────────────────────┐
│                          MATCHING ENGINE CORE                               │
├─────────────────────────────┬───────────────────────────────────────────────┤
│       Order Books           │              Services                         │
│  ┌─────────────────────┐    │    ┌─────────────────────────────────────┐   │
│  │  Market 1 (ETH-GAS) │    │    │  Oracle Feeds Service               │   │
│  │  ├─ Bids (sorted)   │    │    │  - Gas price feeds (RPC)            │   │
│  │  └─ Asks (sorted)   │    │    │  - Gold/Silver feeds (API)          │   │
│  ├─────────────────────┤    │    │  - Custom API feeds                 │   │
│  │  Market 2 (GOLD)    │    │    ├─────────────────────────────────────┤   │
│  │  ├─ Bids            │    │    │  Batch Processor                    │   │
│  │  └─ Asks            │    │    │  - Deposit batching                 │   │
│  └─────────────────────┘    │    │  - Settlement batching              │   │
│                             │    └─────────────────────────────────────┘   │
│       MongoDB Matcher       │                                               │
│  ┌─────────────────────┐    │                                               │
│  │ Persistent Orders   │    │                                               │
│  │ Trade History       │    │                                               │
│  │ Price History       │    │                                               │
│  └─────────────────────┘    │                                               │
└─────────────────────────────┴───────────────────────────────────────────────┘
                                      │
                                      ▼
┌─────────────────────────────────────────────────────────────────────────────┐
│                         BLOCKCHAIN SERVICE (Viem)                           │
├─────────────────────────────┬───────────────────────────────────────────────┤
│    Write Operations         │         Read Operations                       │
│    - depositBatch()         │         - getCollateral()                     │
│    - settleBatch()          │         - getPosition()                       │
│    - withdrawWithSignature()│         - getAvailableBalance()               │
│    - updateOraclePrice()    │         - getPrice()                          │
└─────────────────────────────┴───────────────────────────────────────────────┘
                                      │
                                      ▼
┌─────────────────────────────────────────────────────────────────────────────┐
│                      SMART CONTRACTS (EVM Chain)                            │
├────────────────┬────────────────┬────────────────┬──────────────────────────┤
│   PerpRouter   │ AccountManager │ MarketManager  │    OracleAdapter         │
│   (Entry)      │ (Collateral)   │ (Positions)    │    (Price Feeds)         │
├────────────────┴────────────────┴────────────────┴──────────────────────────┤
│                              LPVault (Liquidity Pool)                       │
└─────────────────────────────────────────────────────────────────────────────┘
```

### Data Flow

```
1. User signs Permit2 message (off-chain, no gas)
         │
         ▼
2. Submit to Matching Engine REST API
         │
         ▼
3. Engine validates signature & matches order
         │
         ├──→ Match found: Queue for P2P settlement
         │
         └──→ No match: Route to LP pool
                  │
                  ▼
4. Batch processor aggregates transactions
         │
         ▼
5. Operator submits batch to blockchain (pays gas)
         │
         ▼
6. Smart contracts execute settlements
         │
         ▼
7. WebSocket broadcasts confirmation to users
```

---

## 🛠 Tech Stack

| Component | Technology | Purpose |
|-----------|------------|---------|
| **Runtime** | Node.js 20+ | JavaScript execution |
| **Language** | TypeScript 5.6 | Type-safe development |
| **Framework** | Fastify 5 | High-performance HTTP server |
| **Database** | MongoDB 7 | Order persistence & price history |
| **Blockchain** | Viem 2.x | Ethereum interactions |
| **WebSocket** | @fastify/websocket | Real-time streaming |
| **Validation** | Zod | Schema validation |
| **Logging** | Pino | Structured JSON logging |
| **Cache** | Redis (optional) | Production caching |
| **Container** | Docker | Deployment |

---

## 🚀 Getting Started

### Prerequisites

- **Node.js** 20.x or higher
- **npm** 10.x or higher
- **MongoDB** (Atlas or local instance)
- **Docker** (optional, for containerized deployment)

### Quick Start

```bash
# 1. Clone and enter directory
cd matching-engine

# 2. Install dependencies
npm install

# 3. Configure environment
cp .env.example .env
# Edit .env with your settings (see Configuration section)

# 4. Start development server
npm run dev
```

### Verify Installation

```bash
# Health check
curl http://localhost:3000/api/v1/system/health

# Expected response
{"status":"ok","timestamp":1234567890}
```

### Available Scripts

| Script | Description |
|--------|-------------|
| `npm run dev` | Start development server with hot reload |
| `npm run build` | Build TypeScript to JavaScript |
| `npm start` | Start production server |
| `npm test` | Run tests |
| `npm run docker:build` | Build Docker image |
| `npm run docker:up` | Start with Docker Compose |
| `npm run docker:down` | Stop Docker containers |
| `npm run docker:logs` | View container logs |

---

## ⚙️ Configuration

### Environment Variables

Create a `.env` file based on `.env.example`:

```bash
cp .env.example .env
```

#### Server Configuration

| Variable | Description | Default |
|----------|-------------|---------|
| `PORT` | HTTP server port | `3000` |
| `HOST` | Bind address (`0.0.0.0` for Docker) | `0.0.0.0` |

#### Blockchain Configuration

| Variable | Description | Example |
|----------|-------------|---------|
| `RPC_URL` | JSON-RPC endpoint | `https://eth-mainnet.g.alchemy.com/v2/KEY` |
| `CHAIN_ID` | Target chain ID | `1` (Ethereum), `56` (BSC) |

#### Contract Addresses

| Variable | Description |
|----------|-------------|
| `PERP_ROUTER_ADDRESS` | PerpRouter contract (entry point) |
| `ACCOUNT_MANAGER_ADDRESS` | AccountManager contract |
| `MARKET_MANAGER_ADDRESS` | MarketManager contract |
| `ORACLE_ADAPTER_ADDRESS` | OracleAdapter contract |
| `LP_VAULT_ADDRESS` | LPVault contract |
| `USDC_ADDRESS` | USDC token address (chain-specific) |
| `PERMIT2_ADDRESS` | Permit2 contract (universal) |

#### Operator Configuration

| Variable | Description |
|----------|-------------|
| `OPERATOR_PRIVATE_KEY` | Relayer account private key (⚠️ use secrets management!) |

#### Engine Configuration

| Variable | Description | Default |
|----------|-------------|---------|
| `BATCH_INTERVAL_MS` | Batch processing interval | `1000` |
| `MAX_BATCH_SIZE` | Max transactions per batch | `50` |
| `PRICE_STALENESS_MS` | Max price age for LP trades | `10000` |

#### MongoDB Configuration

| Variable | Description | Example |
|----------|-------------|---------|
| `MONGODB_URI` | MongoDB connection string | `mongodb+srv://user:pass@cluster.mongodb.net` |
| `MONGODB_DB_NAME` | Database name | `beyond_perps` |

#### Oracle Feeds Configuration

| Variable | Description | Default |
|----------|-------------|---------|
| `ORACLE_SUBMIT_ONCHAIN` | Submit prices on-chain | `false` |
| `ORACLE_UPDATE_INTERVAL_MS` | Price update interval | `3600000` (1 hour) |
| `BNB_TESTNET_RPC_URL` | BNB Testnet RPC for gas price | - |
| `ETH_MAINNET_RPC_URL` | ETH Mainnet RPC for gas price | - |
| `GOLD_API_KEY` | goldapi.io API key | - |

#### Admin Configuration

| Variable | Description |
|----------|-------------|
| `ADMIN_WALLET_ADDRESS` | Admin wallet for `/admin/*` endpoints |

---

## 📡 API Reference

Base URL: `http://localhost:3000`

### Orders API

| Method | Endpoint | Description |
|--------|----------|-------------|
| `POST` | `/api/v1/orders/submit` | Submit a new order |
| `POST` | `/api/v1/orders/cancel` | Cancel an existing order |
| `GET` | `/api/v1/orders/trader/:address` | Get orders by trader |
| `POST` | `/api/v1/orders/lp-trade` | Execute trade against LP pool |

#### Submit Order

```http
POST /api/v1/orders/submit
Content-Type: application/json

{
  "trader": "0x...",
  "marketId": "1",
  "side": "LONG",
  "size": "1000000000000000000",
  "limitPrice": "30000000000000000000",
  "orderType": "LIMIT",
  "reduceOnly": false,
  "permit": {
    "token": "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
    "amount": "100000000",
    "nonce": "0",
    "deadline": "1735689600"
  },
  "intent": {
    "nonce": "1",
    "deadline": "1735689600"
  },
  "signature": "0x..."
}
```

**Response:**
```json
{
  "success": true,
  "orderId": "order_abc123",
  "status": "OPEN",
  "matches": 0
}
```

#### Cancel Order

```http
POST /api/v1/orders/cancel
Content-Type: application/json

{
  "marketId": "1",
  "orderId": "order_abc123"
}
```

---

### Deposits API

| Method | Endpoint | Description |
|--------|----------|-------------|
| `POST` | `/api/v1/deposits/submit` | Submit deposit with Permit2 signature |

#### Submit Deposit

```http
POST /api/v1/deposits/submit
Content-Type: application/json

{
  "trader": "0x...",
  "amount": "100000000",
  "permit": {
    "token": "0x...",
    "amount": "100000000",
    "nonce": "0",
    "deadline": "1735689600"
  },
  "signature": "0x..."
}
```

---

### Withdrawals API

| Method | Endpoint | Description |
|--------|----------|-------------|
| `POST` | `/api/v1/withdrawals/submit` | Submit withdrawal request |
| `GET` | `/api/v1/withdrawals/available/:address` | Get available withdrawal balance |

---

### Markets API

| Method | Endpoint | Description |
|--------|----------|-------------|
| `GET` | `/api/v1/markets` | List all markets |
| `GET` | `/api/v1/markets/:marketId` | Get market details |
| `GET` | `/api/v1/markets/:marketId/orderbook` | Get order book depth |
| `GET` | `/api/v1/markets/:marketId/price` | Get current price |
| `POST` | `/api/v1/markets/:marketId/price` | Update price (operator only) |

#### Get Order Book

```http
GET /api/v1/markets/1/orderbook?levels=10
```

**Response:**
```json
{
  "success": true,
  "marketId": "1",
  "bids": [
    { "price": "29500000000000000000", "size": "5000000000000000000", "orders": 3 }
  ],
  "asks": [
    { "price": "30500000000000000000", "size": "3000000000000000000", "orders": 2 }
  ],
  "bestBid": "29500000000000000000",
  "bestAsk": "30500000000000000000",
  "spread": "1000000000000000000"
}
```

---

### Accounts API

| Method | Endpoint | Description |
|--------|----------|-------------|
| `GET` | `/api/v1/accounts/:address` | Get account summary |
| `GET` | `/api/v1/accounts/:address/position/:marketId` | Get position details |
| `GET` | `/api/v1/accounts/:address/collateral` | Get collateral balance |

---

### System API

| Method | Endpoint | Description |
|--------|----------|-------------|
| `GET` | `/api/v1/system/health` | Health check |
| `GET` | `/api/v1/system/stats` | Engine statistics |
| `GET` | `/api/v1/system/operator` | Operator info |
| `POST` | `/api/v1/system/flush` | Force batch flush |

---

### Price History API

| Method | Endpoint | Description |
|--------|----------|-------------|
| `GET` | `/api/v1/prices/history/markets` | Get all market price summaries |
| `GET` | `/api/v1/prices/history/:marketId` | Get price history ticks |
| `GET` | `/api/v1/prices/history/:marketId/latest` | Get latest price + 24h stats |
| `GET` | `/api/v1/prices/history/:marketId/candles` | Get OHLCV candles |
| `GET` | `/api/v1/prices/history/:marketId/sparkline` | Get sparkline data |

#### Get Candles

```http
GET /api/v1/prices/history/1/candles?resolution=1h&limit=100
```

**Response:**
```json
{
  "success": true,
  "marketId": "1",
  "resolution": "1h",
  "candles": [
    {
      "timestamp": 1735689600000,
      "open": "30000000000000000000",
      "high": "30500000000000000000",
      "low": "29500000000000000000",
      "close": "30200000000000000000",
      "volume": "15000000000000000000"
    }
  ]
}
```

---

### Trade Prices API

| Method | Endpoint | Description |
|--------|----------|-------------|
| `GET` | `/api/v1/trades/prices` | Get all recent trade prices |
| `GET` | `/api/v1/trades/prices/:marketId` | Get trade prices by market |
| `GET` | `/api/v1/trades/prices/:marketId/latest` | Get latest trade price |

---

## 🔌 WebSocket API

Connect to real-time price and trade feeds:

```javascript
const ws = new WebSocket('ws://localhost:3000/api/v1/ws/stream');

ws.onopen = () => {
  // Subscribe to market 1 prices
  ws.send(JSON.stringify({
    type: 'subscribe',
    channel: 'prices',
    marketId: '1'
  }));
};

ws.onmessage = (event) => {
  const data = JSON.parse(event.data);
  console.log('Received:', data);
};
```

### Message Types

| Type | Description |
|------|-------------|
| `price` | Real-time price update |
| `trade` | New trade executed |
| `orderbook` | Order book update |
| `order` | Order status change |

---

## 🔮 Oracle Feeds

The matching engine supports multiple oracle data sources for markets that track external prices.

### Supported Feed Types

| Type | Source | Example Use Case |
|------|--------|------------------|
| `gas_price` | EVM RPC (eth_gasPrice) | ETH/BNB Gas Fee Index |
| `gold_api` | goldapi.io API | XAU/USD, XAG/USD markets |
| `custom_api` | Any REST API | Custom indices |

### Configuration

Set the update interval via environment variable:

```env
ORACLE_UPDATE_INTERVAL_MS=3600000  # 1 hour
ORACLE_SUBMIT_ONCHAIN=true         # Enable on-chain submission
```

### Testing Oracle Feeds

```bash
# Test oracle data sources
npx tsx src/test-oracle-feeds.ts

# Test full integration with updates
npx tsx src/test-oracle-integration.ts
```

---

## 🔐 Admin API

Admin endpoints for market management (requires `X-Admin-Address` header):

| Method | Endpoint | Description |
|--------|----------|-------------|
| `GET` | `/admin/markets` | List all markets |
| `GET` | `/admin/markets/next-id` | Get next available market ID |
| `GET` | `/admin/markets/:marketId` | Get market by ID |
| `POST` | `/admin/markets` | Create new market |
| `PUT` | `/admin/markets/:marketId` | Update market |
| `POST` | `/admin/markets/:marketId/toggle` | Enable/disable market |
| `POST` | `/admin/markets/:marketId/deploy` | Deploy market on-chain |
| `GET` | `/admin/oracle/feeds` | Get active oracle feeds |
| `POST` | `/admin/oracle/trigger/:marketId` | Force price update |
| `POST` | `/admin/oracle/submit-onchain` | Toggle on-chain submission |

### Create Market Example

```http
POST /admin/markets
X-Admin-Address: 0xYourAdminWallet
Content-Type: application/json

{
  "symbol": "ETH-GAS",
  "name": "Ethereum Gas Price Index",
  "description": "Tracks ETH mainnet gas prices",
  "oracleType": "OPERATOR",
  "operatorConfig": {
    "feedType": "gas_price",
    "rpcUrl": "https://eth-mainnet.g.alchemy.com/v2/KEY",
    "chainId": 1,
    "updateIntervalMs": 3600000
  }
}
```

---

## 🐳 Deployment

### Docker Deployment

```bash
# Build image
npm run docker:build

# Start services
npm run docker:up

# View logs
npm run docker:logs

# Stop services
npm run docker:down
```

### Production Docker Compose

```bash
# Start with production config
npm run docker:prod
```

### Environment Checklist for Production

- [ ] Set `NODE_ENV=production`
- [ ] Configure real `RPC_URL` (Alchemy, Infura, etc.)
- [ ] Set secure `OPERATOR_PRIVATE_KEY` via secrets manager
- [ ] Configure `MONGODB_URI` (use MongoDB Atlas)
- [ ] Set `ORACLE_SUBMIT_ONCHAIN=true` if needed
- [ ] Configure proper `ADMIN_WALLET_ADDRESS`
- [ ] Set up monitoring and alerts

---

## 👨‍💻 Development

### Project Structure

```
src/
├── api/              # REST API route handlers
│   ├── orders.ts     # Order submission/cancellation
│   ├── deposits.ts   # Deposit handling
│   ├── withdrawals.ts# Withdrawal handling
│   ├── markets.ts    # Market info/orderbook
│   ├── accounts.ts   # Account positions
│   ├── system.ts     # Health/stats
│   └── websocket.ts  # WebSocket streaming
├── engine/           # Core matching engine
│   ├── matching.ts   # Main engine coordinator
│   ├── orderbook.ts  # In-memory order book
│   └── mongoMatcher.ts# MongoDB-backed matcher
├── services/         # Business logic
│   ├── blockchain.ts # Viem blockchain client
│   ├── price.ts      # Price service
│   ├── oracleFeeds.ts# Oracle data feeds
│   └── mongodb.ts    # MongoDB connection
├── repositories/     # Data access layer
│   ├── orderRepository.ts
│   ├── marketRepository.ts
│   ├── priceHistoryRepository.ts
│   └── tradePriceRepository.ts
├── routes/           # Additional routes
│   ├── adminRoutesFastify.ts
│   ├── priceHistoryRoutes.ts
│   └── tradePriceRoutes.ts
├── types/            # TypeScript types
├── config/           # Configuration
└── index.ts          # Entry point
```

### Running Tests

```bash
npm test
```

---

## 🔧 Troubleshooting

### Common Issues

#### MongoDB Connection Failed
```
Error: MongoServerError: bad auth
```
**Solution:** Check `MONGODB_URI` credentials and network access (whitelist IP in Atlas).

#### RPC Connection Timeout
```
Error: Request timed out
```
**Solution:** Use a reliable RPC provider (Alchemy, Infura) instead of public endpoints.

#### Oracle Price Submission Failed
```
Error: Insufficient funds for gas
```
**Solution:** Ensure operator wallet has native tokens (ETH/BNB) for gas.

#### Order Rejected - Stale Price
```
Error: Price data is stale
```
**Solution:** Check oracle feed is running and `PRICE_STALENESS_MS` is appropriate.

### Debug Mode

Enable verbose logging:

```bash
LOG_LEVEL=debug npm run dev
```

### Health Check

```bash
curl http://localhost:3000/api/v1/system/health
curl http://localhost:3000/api/v1/system/stats
```

---

## 📄 License

This project is licensed under the MIT License - see the [LICENSE](LICENSE) file for details.

---

<div align="center">

**Built with ❤️ for the DeFi community**

[Report Bug](https://github.com/aspect-build/bazel-examples/issues) •
[Request Feature](https://github.com/aspect-build/bazel-examples/issues)

</div>
