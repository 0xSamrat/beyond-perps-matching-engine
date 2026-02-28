import { createPublicClient, http, parseAbi, keccak256, encodeAbiParameters, parseAbiParameters, toHex, concat } from 'viem';
import { mainnet } from 'viem/chains';
import { sign } from 'viem/accounts';

const RPC_URL = 'http://localhost:8545';
const API_URL = 'http://localhost:3000/api/v1';
const USDC = '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48' as `0x${string}`;
const PERP_ROUTER = '0x069dC28F2CF064560aB1C53Af00C2477E4D4c3e0' as `0x${string}`;
const TRADER1 = { 
  address: '0xdc4b9BD11ddeD6BA0283f3dC9DafC5De153055d7' as `0x${string}`, 
  privateKey: '0x9a98fa99ec75cc4af91c81419ee77e06f6df5c5644e1a5d702c560a18c8bde64' as `0x${string}` 
};
const USDC_DECIMALS = 6;

const WITHDRAW_INTENT_TYPEHASH = keccak256(toHex('WithdrawIntent(uint256 amount,address recipient,uint256 nonce,uint256 deadline)'));

async function main() {
  console.log('=== Withdrawal Test ===\n');
  
  const publicClient = createPublicClient({ chain: { ...mainnet, id: 1 }, transport: http(RPC_URL) });
  
  // Get domain separator
  const perpRouterAbi = parseAbi(['function DOMAIN_SEPARATOR() view returns (bytes32)']);
  const domainSeparator = await publicClient.readContract({
    address: PERP_ROUTER, abi: perpRouterAbi, functionName: 'DOMAIN_SEPARATOR'
  }) as `0x${string}`;
  
  console.log('Domain Separator:', domainSeparator.slice(0, 20) + '...');
  
  // Check USDC balance before
  const usdcAbi = parseAbi(['function balanceOf(address) view returns (uint256)']);
  const balanceBefore = await publicClient.readContract({ 
    address: USDC, abi: usdcAbi, functionName: 'balanceOf', args: [TRADER1.address] 
  });
  console.log('USDC Balance Before:', (balanceBefore / 10n ** 6n).toString(), 'USDC');
  
  // Check available
  const availResp = await fetch(`${API_URL}/withdrawals/available/${TRADER1.address}`);
  const availData = await availResp.json() as { availableBalance: string };
  console.log('Available for withdrawal:', (BigInt(availData.availableBalance) / 10n ** 6n).toString(), 'USDC');
  
  // Use fresh values for each run
  const withdrawAmount = 1000n * 10n ** BigInt(USDC_DECIMALS); // 1000 USDC
  const deadline = BigInt(Math.floor(Date.now() / 1000) + 3600);
  const nonce = BigInt(Date.now());
  
  console.log('\nWithdrawing:', (withdrawAmount / 10n ** 6n).toString(), 'USDC');
  
  // Sign
  const structHash = keccak256(encodeAbiParameters(
    parseAbiParameters('bytes32, uint256, address, uint256, uint256'),
    [WITHDRAW_INTENT_TYPEHASH, withdrawAmount, TRADER1.address, nonce, deadline]
  ));
  
  // EIP-712: digest = keccak256(0x1901 || domainSeparator || structHash)
  const digest = keccak256(concat(['0x1901' as `0x${string}`, domainSeparator, structHash]));
  
  const sig = await sign({ hash: digest, privateKey: TRADER1.privateKey });
  const signature = concat([sig.r, sig.s, toHex(sig.v ?? 27n, { size: 1 })]);
  
  console.log('Submitting withdrawal...');
  const resp = await fetch(`${API_URL}/withdrawals/submit`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      owner: TRADER1.address,
      intent: {
        amount: withdrawAmount.toString(),
        recipient: TRADER1.address,
        nonce: nonce.toString(),
        deadline: deadline.toString(),
      },
      signature,
    }),
  });
  const result = await resp.json() as { success: boolean; txHash?: string; error?: string };
  console.log('Result:', result);
  
  if (result.success) {
    console.log('\n✅ Waiting for confirmation...');
    await new Promise(r => setTimeout(r, 2000));
    
    const balanceAfter = await publicClient.readContract({ 
      address: USDC, abi: usdcAbi, functionName: 'balanceOf', args: [TRADER1.address] 
    });
    console.log('USDC Balance After:', (balanceAfter / 10n ** 6n).toString(), 'USDC');
    console.log('Withdrawn:', ((balanceAfter - balanceBefore) / 10n ** 6n).toString(), 'USDC');
    
    if (balanceAfter > balanceBefore) {
      console.log('\n✅ WITHDRAWAL SUCCESSFUL!');
    }
  } else {
    console.log('\n❌ Withdrawal failed:', result.error);
  }
}

main().catch(console.error);
