import {
  createPublicClient,
  createWalletClient,
  http,
  type PublicClient,
  type WalletClient,
  type Chain,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { bsc } from 'viem/chains';
import { config } from '../config/index.js';
import {
  PERP_ROUTER_ABI,
  ACCOUNT_MANAGER_ABI,
  MARKET_MANAGER_ABI,
  ORACLE_ADAPTER_ABI,
  LP_VAULT_ABI,
  FUNDING_MANAGER_ABI,
} from '../abis/index.js';
import type { Deposit, Settlement, SettlementType, LPSettlement, MatchedSettlement } from '../types/index.js';
import { encodeAbiParameters, parseAbiParameters, keccak256 } from 'viem';

// Custom chain config if needed
const customChain: Chain = {
  ...bsc,
  id: config.blockchain.chainId,
  rpcUrls: {
    default: { http: [config.blockchain.rpcUrl] },
    public: { http: [config.blockchain.rpcUrl] },
  },
};

export class BlockchainService {
  private publicClient: PublicClient;
  private walletClient: WalletClient;
  private operatorAccount: ReturnType<typeof privateKeyToAccount>;

  constructor() {
    this.operatorAccount = privateKeyToAccount(config.operator.privateKey);

    this.publicClient = createPublicClient({
      chain: customChain,
      transport: http(config.blockchain.rpcUrl),
    });

    this.walletClient = createWalletClient({
      account: this.operatorAccount,
      chain: customChain,
      transport: http(config.blockchain.rpcUrl),
    });
  }

  get operatorAddress(): `0x${string}` {
    return this.operatorAccount.address;
  }

  // ============ PerpRouter Methods ============

  async depositBatch(deposits: Deposit[]): Promise<`0x${string}`> {
    const formattedDeposits = deposits.map((d) => ({
      depositor: d.depositor,
      permit: {
        permitted: {
          token: d.permit.permitted.token,
          amount: d.permit.permitted.amount,
        },
        nonce: d.permit.nonce,
        deadline: d.permit.deadline,
      },
      signature: d.signature,
      intent: {
        nonce: d.intent.nonce,
        deadline: d.intent.deadline,
      },
    }));

    const hash = await this.walletClient.writeContract({
      address: config.contracts.perpRouter,
      abi: PERP_ROUTER_ABI,
      functionName: 'depositBatch',
      args: [formattedDeposits],
      chain: customChain,
      account: this.operatorAccount,
    });

    return hash;
  }

  async settleBatch(settlements: Settlement[]): Promise<`0x${string}`> {
    const formattedSettlements = settlements.map((s, idx) => {
      let encodedData: `0x${string}`;

      console.log(`[settleBatch] Processing settlement ${idx}: type=${s.settlementType}`);

      if (s.settlementType === 1) {
        // LP Settlement
        const lpData = s.data as LPSettlement;
        
        // Debug: log the settlement data
        console.log('[settleBatch] LP settlement data:', JSON.stringify({
          trader: lpData.trader,
          hasPermit: !!lpData.permit,
          hasSignature: !!lpData.signature,
          hasIntent: !!lpData.intent,
          permit: lpData.permit ? {
            hasPermitted: !!lpData.permit.permitted,
            token: lpData.permit?.permitted?.token,
            amount: lpData.permit?.permitted?.amount?.toString(),
            nonce: lpData.permit?.nonce?.toString(),
            deadline: lpData.permit?.deadline?.toString(),
          } : null,
        }, null, 2));

        // Build the data object step by step to catch errors
        const lpEncodeData = {
          trader: lpData.trader,
          permit: {
            permitted: {
              token: lpData.permit.permitted.token,
              amount: lpData.permit.permitted.amount,
            },
            nonce: lpData.permit.nonce,
            deadline: lpData.permit.deadline,
          },
          signature: lpData.signature,
          intent: {
            marketId: lpData.intent.marketId,
            orderType: lpData.intent.orderType,
            side: lpData.intent.side,
            size: lpData.intent.size,
            limitPrice: lpData.intent.limitPrice,
            triggerPrice: lpData.intent.triggerPrice,
            leverage: lpData.intent.leverage,
            slippageBps: lpData.intent.slippageBps,
            reduceOnly: lpData.intent.reduceOnly,
            nonce: lpData.intent.nonce,
            deadline: lpData.intent.deadline,
          },
          oraclePrice: lpData.oraclePrice,
          executionSize: lpData.executionSize,
        };
        
        console.log('[settleBatch] LP encode data built successfully');
        
        // LPSettlement struct encoding - matches Solidity struct exactly:
        // struct LPSettlement {
        //   address trader;
        //   PermitTransferFrom permit;  // (TokenPermissions permitted, uint256 nonce, uint256 deadline)
        //   bytes signature;
        //   TradeIntent intent;
        //   uint256 oraclePrice;
        //   uint256 executionSize;
        // }
        encodedData = encodeAbiParameters(
          parseAbiParameters('(address trader, ((address token, uint256 amount) permitted, uint256 nonce, uint256 deadline) permit, bytes signature, (uint256 marketId, uint8 orderType, uint8 side, uint256 size, uint256 limitPrice, uint256 triggerPrice, uint256 leverage, uint256 slippageBps, bool reduceOnly, uint256 nonce, uint256 deadline) intent, uint256 oraclePrice, uint256 executionSize)'),
          [lpEncodeData]
        );
        
        console.log('[settleBatch] LP encoded successfully');
      } else {
        // Matched Settlement
        const matchedData = s.data as MatchedSettlement;
        encodedData = encodeAbiParameters(
          parseAbiParameters('(address maker, ((address token, uint256 amount) permitted, uint256 nonce, uint256 deadline) makerPermit, bytes makerSignature, (uint256 marketId, uint8 orderType, uint8 side, uint256 size, uint256 limitPrice, uint256 triggerPrice, uint256 leverage, uint256 slippageBps, bool reduceOnly, uint256 nonce, uint256 deadline) makerIntent, address taker, ((address token, uint256 amount) permitted, uint256 nonce, uint256 deadline) takerPermit, bytes takerSignature, (uint256 marketId, uint8 orderType, uint8 side, uint256 size, uint256 limitPrice, uint256 triggerPrice, uint256 leverage, uint256 slippageBps, bool reduceOnly, uint256 nonce, uint256 deadline) takerIntent, uint256 executionPrice, uint256 executionSize)'),
          [{
            maker: matchedData.maker,
            makerPermit: {
              permitted: {
                token: matchedData.makerPermit.permitted.token,
                amount: matchedData.makerPermit.permitted.amount,
              },
              nonce: matchedData.makerPermit.nonce,
              deadline: matchedData.makerPermit.deadline,
            },
            makerSignature: matchedData.makerSignature,
            makerIntent: {
              marketId: matchedData.makerIntent.marketId,
              orderType: matchedData.makerIntent.orderType,
              side: matchedData.makerIntent.side,
              size: matchedData.makerIntent.size,
              limitPrice: matchedData.makerIntent.limitPrice,
              triggerPrice: matchedData.makerIntent.triggerPrice,
              leverage: matchedData.makerIntent.leverage,
              slippageBps: matchedData.makerIntent.slippageBps,
              reduceOnly: matchedData.makerIntent.reduceOnly,
              nonce: matchedData.makerIntent.nonce,
              deadline: matchedData.makerIntent.deadline,
            },
            taker: matchedData.taker,
            takerPermit: {
              permitted: {
                token: matchedData.takerPermit.permitted.token,
                amount: matchedData.takerPermit.permitted.amount,
              },
              nonce: matchedData.takerPermit.nonce,
              deadline: matchedData.takerPermit.deadline,
            },
            takerSignature: matchedData.takerSignature,
            takerIntent: {
              marketId: matchedData.takerIntent.marketId,
              orderType: matchedData.takerIntent.orderType,
              side: matchedData.takerIntent.side,
              size: matchedData.takerIntent.size,
              limitPrice: matchedData.takerIntent.limitPrice,
              triggerPrice: matchedData.takerIntent.triggerPrice,
              leverage: matchedData.takerIntent.leverage,
              slippageBps: matchedData.takerIntent.slippageBps,
              reduceOnly: matchedData.takerIntent.reduceOnly,
              nonce: matchedData.takerIntent.nonce,
              deadline: matchedData.takerIntent.deadline,
            },
            executionPrice: matchedData.executionPrice,
            executionSize: matchedData.executionSize,
          }]
        );
      }

      return {
        settlementType: s.settlementType,
        data: encodedData,
      };
    });

    const hash = await this.walletClient.writeContract({
      address: config.contracts.perpRouter,
      abi: PERP_ROUTER_ABI,
      functionName: 'settleBatch',
      args: [formattedSettlements],
      chain: customChain,
      account: this.operatorAccount,
    });

    return hash;
  }

  // ============ AccountManager Methods ============

  async getCollateral(trader: `0x${string}`): Promise<bigint> {
    return await this.publicClient.readContract({
      address: config.contracts.accountManager,
      abi: ACCOUNT_MANAGER_ABI,
      functionName: 'getCollateral',
      args: [trader],
    });
  }

  async getAvailableBalance(trader: `0x${string}`): Promise<bigint> {
    return await this.publicClient.readContract({
      address: config.contracts.accountManager,
      abi: ACCOUNT_MANAGER_ABI,
      functionName: 'getAvailableBalance',
      args: [trader],
    });
  }

  async getPosition(trader: `0x${string}`, marketId: bigint) {
    return await this.publicClient.readContract({
      address: config.contracts.accountManager,
      abi: ACCOUNT_MANAGER_ABI,
      functionName: 'getPosition',
      args: [trader, marketId],
    });
  }

  async getUnrealizedPnL(trader: `0x${string}`, marketId: bigint): Promise<bigint> {
    return await this.publicClient.readContract({
      address: config.contracts.accountManager,
      abi: ACCOUNT_MANAGER_ABI,
      functionName: 'getUnrealizedPnL',
      args: [trader, marketId],
    });
  }

  async getLiquidationPrice(trader: `0x${string}`, marketId: bigint): Promise<bigint> {
    return await this.publicClient.readContract({
      address: config.contracts.accountManager,
      abi: ACCOUNT_MANAGER_ABI,
      functionName: 'getLiquidationPrice',
      args: [trader, marketId],
    });
  }

  // ============ MarketManager Methods ============

  async getMarketConfig(marketId: bigint) {
    return await this.publicClient.readContract({
      address: config.contracts.marketManager,
      abi: MARKET_MANAGER_ABI,
      functionName: 'getMarketConfig',
      args: [marketId],
    });
  }

  async getOpenInterest(marketId: bigint): Promise<readonly [bigint, bigint]> {
    return await this.publicClient.readContract({
      address: config.contracts.marketManager,
      abi: MARKET_MANAGER_ABI,
      functionName: 'getOpenInterest',
      args: [marketId],
    });
  }

  // ============ OracleAdapter Methods ============

  async getPrice(marketId: bigint): Promise<readonly [bigint, bigint]> {
    return await this.publicClient.readContract({
      address: config.contracts.oracleAdapter,
      abi: ORACLE_ADAPTER_ABI,
      functionName: 'getPrice',
      args: [marketId],
    });
  }

  async updateOperatorPrice(
    marketId: bigint,
    price: bigint,
    timestamp: bigint,
    signature: `0x${string}`
  ): Promise<`0x${string}`> {
    const hash = await this.walletClient.writeContract({
      address: config.contracts.oracleAdapter,
      abi: ORACLE_ADAPTER_ABI,
      functionName: 'updateOperatorPrice',
      args: [marketId, price, timestamp, signature],
      chain: customChain,
      account: this.operatorAccount,
    });

    return hash;
  }

  // Sign price update with operator key using EIP-191 personal sign
  async signPriceUpdate(marketId: bigint, price: bigint, timestamp: bigint): Promise<`0x${string}`> {
    // Compute the inner hash: keccak256(abi.encode(marketId, price, timestamp, chainId))
    const innerHash = keccak256(
      encodeAbiParameters(
        parseAbiParameters('uint256, uint256, uint256, uint256'),
        [marketId, price, timestamp, BigInt(config.blockchain.chainId)]
      )
    );
    
    // Sign using personal sign (adds the "\x19Ethereum Signed Message:\n32" prefix)
    const signature = await this.operatorAccount.signMessage({
      message: { raw: innerHash },
    });

    return signature;
  }

  // Update on-chain operator price
  async updateOraclePrice(marketId: bigint, price: bigint): Promise<`0x${string}`> {
    // Get the current block timestamp to avoid future timestamp issues
    const block = await this.publicClient.getBlock();
    const timestamp = block.timestamp - 5n; // Use 5 seconds in the past to be safe
    
    const signature = await this.signPriceUpdate(marketId, price, timestamp);
    
    const hash = await this.walletClient.writeContract({
      address: config.contracts.oracleAdapter,
      abi: ORACLE_ADAPTER_ABI,
      functionName: 'updateOperatorPrice',
      args: [marketId, price, timestamp, signature],
      chain: customChain,
      account: this.operatorAccount,
    });

    return hash;
  }

  // ============ LP Vault Methods ============

  async getAvailableLiquidity(marketId: bigint): Promise<bigint> {
    return await this.publicClient.readContract({
      address: config.contracts.lpVault,
      abi: LP_VAULT_ABI,
      functionName: 'getAvailableLiquidity',
      args: [marketId],
    });
  }

  // ============ Withdrawal Methods ============

  async withdrawWithSignature(
    owner: `0x${string}`,
    intent: {
      amount: bigint;
      recipient: `0x${string}`;
      nonce: bigint;
      deadline: bigint;
    },
    signature: `0x${string}`
  ): Promise<`0x${string}`> {
    const hash = await this.walletClient.writeContract({
      address: config.contracts.perpRouter,
      abi: PERP_ROUTER_ABI,
      functionName: 'withdrawWithSignature',
      args: [
        owner,
        {
          amount: intent.amount,
          recipient: intent.recipient,
          nonce: intent.nonce,
          deadline: intent.deadline,
        },
        signature,
      ],
      chain: customChain,
      account: this.operatorAccount,
    });

    return hash;
  }

  // ============ Transaction Receipt ============

  async waitForTransaction(hash: `0x${string}`) {
    return await this.publicClient.waitForTransactionReceipt({ hash });
  }
}

// Singleton instance
export const blockchainService = new BlockchainService();
