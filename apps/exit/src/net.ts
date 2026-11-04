/**
 * One network, read and moved with nothing but a public endpoint and the account's key.
 *
 * The key is either the recovery words (kept in this page's memory) or a hardware wallet
 * reached through a browser wallet. Both sign the same operation hash and send the same
 * transaction; only who holds the key differs.
 */
import { createPublicClient, http, type Address, type Hex, type LocalAccount } from 'viem';
import { entryPoint07Abi } from 'viem/account-abstraction';
import {
  planExit, handleOpsData, validatorNonceKey, recoveryOwnerFilter, searchBack, tokensOn, networkById, MULTICALL3, NATIVE,
  walletSignHash, walletUseNetwork, walletSend, type Balance, type Network, type Eip1193,
} from '@powder/chain';

const balanceOfAbi = [{ type: 'function', name: 'balanceOf', stateMutability: 'view', inputs: [{ type: 'address' }], outputs: [{ type: 'uint256' }] }] as const;

export const clientFor = (rpc: string) => createPublicClient({ transport: http(rpc, { timeout: 30_000, retryCount: 2 }) });

export class WrongChain extends Error {}
export class NotOwner extends Error {}

/** Whoever holds the account's key: the recovery words, or a hardware wallet through a browser wallet. */
export interface KeyHolder {
  address: Address;
  kind: 'words' | 'wallet';
  signHash(hash: Hex): Promise<Hex>;
  /** Sends the move from the key's own address, which pays the fee. Returns the transaction hash. */
  send(p: { rpc: string; network: Network; data: Hex; gas: bigint; gasPrice: bigint }): Promise<Hex>;
}

export function wordsKey(account: LocalAccount): KeyHolder {
  return {
    address: account.address, kind: 'words',
    signHash: (hash) => account.signMessage({ message: { raw: hash } }),
    async send({ rpc, network, data, gas, gasPrice }) {
      const client = clientFor(rpc);
      const nonce = await client.getTransactionCount({ address: account.address, blockTag: 'pending' });
      const raw = await account.signTransaction({ type: 'legacy', chainId: network.chainId, nonce, gas, gasPrice, to: network.entryPoint, data, value: 0n });
      return client.sendRawTransaction({ serializedTransaction: raw });
    },
  };
}

export function walletKey(provider: Eip1193, address: Address): KeyHolder {
  return {
    address, kind: 'wallet',
    signHash: (hash) => walletSignHash(provider, address, hash),
    async send({ rpc, network, data, gas }) {
      await walletUseNetwork(provider, network, rpc);
      return walletSend(provider, { from: address, to: network.entryPoint, data, gas });
    },
  };
}

/**
 * The account the key was added to, from the event the ECDSA validator emitted then. Searches
 * back from the newest block in the steps the endpoint allows. Null if none is found.
 */
export async function findAccount(rpc: string, owner: Address, onProgress?: (share: number) => void, timeLimitMs?: number): Promise<Address | null> {
  const client = clientFor(rpc);
  const f = recoveryOwnerFilter(owner);
  const latest = await client.getBlockNumber();
  const logs = await searchBack({
    latest, timeLimitMs, onProgress: (b) => onProgress?.(Number(latest - b) / Number(latest || 1n)),
    query: (fromBlock, toBlock) => client.getLogs({ address: f.address, event: f.event, args: f.args, fromBlock, toBlock }),
  });
  return logs.at(-1)?.args.kernel ?? null;
}

/** Every listed token's balance in one request (Multicall3), and the coin's. */
export async function readBalances(rpc: string, network: string, account: Address): Promise<Balance[]> {
  const client = clientFor(rpc);
  const tokens = tokensOn(network);
  const erc20 = tokens.filter((t) => t.address !== NATIVE);
  const [coin, results] = await Promise.all([
    client.getBalance({ address: account }),
    client.multicall({ multicallAddress: MULTICALL3, allowFailure: true, contracts: erc20.map((t) => ({ address: t.address, abi: balanceOfAbi, functionName: 'balanceOf', args: [account] })) }),
  ]);
  return tokens.map((token) => ({
    token,
    amount: token.address === NATIVE ? coin : (() => { const r = results[erc20.indexOf(token)]; return r?.status === 'success' ? (r.result as bigint) : 0n; })(),
  }));
}

export interface Ready {
  network: Network;
  balances: Balance[];
  data: Hex;
  gas: bigint;
  gasPrice: bigint;
  /** What the key's address needs for the fee, with a margin. */
  fee: bigint;
  keyBalance: bigint;
}

/** Everything short of sending: what is held, the signed operation, and what the fee needs. */
export async function prepare(p: { rpc: string; network: string; account: Address; to: Address; key: KeyHolder }): Promise<Ready | { network: Network; balances: Balance[]; empty: true }> {
  const network = networkById(p.network)!;
  const client = clientFor(p.rpc);
  const chainId = await client.getChainId();
  if (chainId !== network.chainId) throw new WrongChain(`That endpoint is for chain ${chainId}, not ${network.name} (${network.chainId}).`);
  const balances = await readBalances(p.rpc, p.network, p.account);
  if (!balances.some((b) => b.amount > 0n)) return { network, balances, empty: true };
  const nonce = await client.readContract({ address: network.entryPoint, abi: entryPoint07Abi, functionName: 'getNonce', args: [p.account, validatorNonceKey()] });
  const plan = planExit({ network: p.network, account: p.account, to: p.to, balances, nonce });
  const signature = await p.key.signHash(plan.hash);
  const data = handleOpsData(plan.request, signature, p.key.address);
  let gas: bigint;
  try {
    gas = await client.estimateGas({ account: p.key.address, to: network.entryPoint, data });
  } catch (err) {
    throw new NotOwner((err as Error).message);
  }
  const [gasPrice, keyBalance] = await Promise.all([client.getGasPrice(), client.getBalance({ address: p.key.address })]);
  gas = gas * 12n / 10n;
  const price = gasPrice * 12n / 10n;
  return { network, balances, data, gas, gasPrice: price, fee: gas * price, keyBalance };
}

/** Sends it from the key's address, waits for it, and reads what is left. */
export async function send(p: { rpc: string; ready: Ready; account: Address; key: KeyHolder }): Promise<{ hash: Hex; left: Balance[] }> {
  const { network } = p.ready;
  const hash = await p.key.send({ rpc: p.rpc, network, data: p.ready.data, gas: p.ready.gas, gasPrice: p.ready.gasPrice });
  const receipt = await clientFor(p.rpc).waitForTransactionReceipt({ hash, timeout: 300_000, pollingInterval: 1_500 });
  if (receipt.status !== 'success') throw new Error('The network turned it down. Nothing moved.');
  const left = (await readBalances(p.rpc, network.id, p.account)).filter((b) => b.amount > 0n);
  return { hash, left };
}
