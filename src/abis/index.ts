export const PERP_ROUTER_ABI = [
  {
    inputs: [
      {
        components: [
          { name: 'depositor', type: 'address' },
          {
            components: [
              {
                components: [
                  { name: 'token', type: 'address' },
                  { name: 'amount', type: 'uint256' },
                ],
                name: 'permitted',
                type: 'tuple',
              },
              { name: 'nonce', type: 'uint256' },
              { name: 'deadline', type: 'uint256' },
            ],
            name: 'permit',
            type: 'tuple',
          },
          { name: 'signature', type: 'bytes' },
          {
            components: [
              { name: 'nonce', type: 'uint256' },
              { name: 'deadline', type: 'uint256' },
            ],
            name: 'intent',
            type: 'tuple',
          },
        ],
        name: 'deposits',
        type: 'tuple[]',
      },
    ],
    name: 'depositBatch',
    outputs: [],
    stateMutability: 'nonpayable',
    type: 'function',
  },
  {
    inputs: [
      {
        components: [
          { name: 'settlementType', type: 'uint8' },
          { name: 'data', type: 'bytes' },
        ],
        name: 'settlements',
        type: 'tuple[]',
      },
    ],
    name: 'settleBatch',
    outputs: [],
    stateMutability: 'nonpayable',
    type: 'function',
  },
  {
    inputs: [{ name: 'amount', type: 'uint256' }],
    name: 'withdraw',
    outputs: [],
    stateMutability: 'nonpayable',
    type: 'function',
  },
  {
    inputs: [
      { name: 'owner', type: 'address' },
      {
        components: [
          { name: 'amount', type: 'uint256' },
          { name: 'recipient', type: 'address' },
          { name: 'nonce', type: 'uint256' },
          { name: 'deadline', type: 'uint256' },
        ],
        name: 'intent',
        type: 'tuple',
      },
      { name: 'signature', type: 'bytes' },
    ],
    name: 'withdrawWithSignature',
    outputs: [],
    stateMutability: 'nonpayable',
    type: 'function',
  },
] as const;

export const ACCOUNT_MANAGER_ABI = [
  {
    inputs: [{ name: 'trader', type: 'address' }],
    name: 'getCollateral',
    outputs: [{ name: '', type: 'uint256' }],
    stateMutability: 'view',
    type: 'function',
  },
  {
    inputs: [{ name: 'trader', type: 'address' }],
    name: 'getAvailableBalance',
    outputs: [{ name: '', type: 'uint256' }],
    stateMutability: 'view',
    type: 'function',
  },
  {
    inputs: [
      { name: 'trader', type: 'address' },
      { name: 'marketId', type: 'uint256' },
    ],
    name: 'getPosition',
    outputs: [
      {
        components: [
          { name: 'size', type: 'int256' },
          { name: 'avgEntryPrice', type: 'uint256' },
          { name: 'lastFundingIndex', type: 'int256' },
          { name: 'accumulatedFunding', type: 'int256' },
        ],
        name: '',
        type: 'tuple',
      },
    ],
    stateMutability: 'view',
    type: 'function',
  },
  {
    inputs: [
      { name: 'trader', type: 'address' },
      { name: 'marketId', type: 'uint256' },
    ],
    name: 'getUnrealizedPnL',
    outputs: [{ name: '', type: 'int256' }],
    stateMutability: 'view',
    type: 'function',
  },
  {
    inputs: [
      { name: 'trader', type: 'address' },
      { name: 'marketId', type: 'uint256' },
    ],
    name: 'getLiquidationPrice',
    outputs: [{ name: '', type: 'uint256' }],
    stateMutability: 'view',
    type: 'function',
  },
] as const;

export const MARKET_MANAGER_ABI = [
  {
    inputs: [{ name: 'marketId', type: 'uint256' }],
    name: 'getMarketConfig',
    outputs: [
      {
        components: [
          { name: 'name', type: 'string' },
          { name: 'symbol', type: 'string' },
          { name: 'isActive', type: 'bool' },
          { name: 'maxLeverage', type: 'uint256' },
          { name: 'initialMarginBps', type: 'uint256' },
          { name: 'maintenanceMarginBps', type: 'uint256' },
          { name: 'makerFeeBps', type: 'uint256' },
          { name: 'takerFeeBps', type: 'uint256' },
          { name: 'maxPositionSize', type: 'uint256' },
          { name: 'maxOpenInterest', type: 'uint256' },
          { name: 'fundingRateMultiplier', type: 'uint256' },
          { name: 'minOrderSize', type: 'uint256' },
        ],
        name: '',
        type: 'tuple',
      },
    ],
    stateMutability: 'view',
    type: 'function',
  },
  {
    inputs: [{ name: 'marketId', type: 'uint256' }],
    name: 'getOpenInterest',
    outputs: [
      { name: 'longOI', type: 'uint256' },
      { name: 'shortOI', type: 'uint256' },
    ],
    stateMutability: 'view',
    type: 'function',
  },
] as const;

export const ORACLE_ADAPTER_ABI = [
  {
    inputs: [{ name: 'marketId', type: 'uint256' }],
    name: 'getPrice',
    outputs: [
      { name: 'price', type: 'uint256' },
      { name: 'timestamp', type: 'uint256' },
    ],
    stateMutability: 'view',
    type: 'function',
  },
  {
    inputs: [
      { name: 'marketId', type: 'uint256' },
      { name: 'price', type: 'uint256' },
      { name: 'timestamp', type: 'uint256' },
      { name: 'signature', type: 'bytes' },
    ],
    name: 'updateOperatorPrice',
    outputs: [],
    stateMutability: 'nonpayable',
    type: 'function',
  },
] as const;

export const LP_VAULT_ABI = [
  {
    inputs: [{ name: 'marketId', type: 'uint256' }],
    name: 'getAvailableLiquidity',
    outputs: [{ name: '', type: 'uint256' }],
    stateMutability: 'view',
    type: 'function',
  },
] as const;

export const FUNDING_MANAGER_ABI = [
  {
    inputs: [{ name: 'marketId', type: 'uint256' }],
    name: 'getCurrentFundingRate',
    outputs: [{ name: '', type: 'int256' }],
    stateMutability: 'view',
    type: 'function',
  },
] as const;
