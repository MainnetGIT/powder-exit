/**
 * A pretend network for tests: answers the JSON-RPC calls the exit tool makes, and plays the
 * EntryPoint and the Kernel account well enough to be strict about what matters.
 *
 *   - a transaction must be signed by the sender it claims, with the right chain id and nonce,
 *     and the sender must hold enough coin for its fee
 *   - each operation must carry the recovery validator's nonce key and the next sequence number,
 *     and its signature must recover to a recovery key that is an owner of that account
 *   - calls run one by one ("try" mode): a share sent to an unverified address fails on its own
 *   - log searches are capped at 10 million blocks, as Robinhood Chain's and Arbitrum's endpoints are,
 *     with the same error message, so the exit tool's search has to work back in steps
 *   - the account installing ZeroDev's ECDSA validator on itself registers that owner and logs it
 *
 * Nothing about it is real chain code; it exists so the exit can be tested end to end, including
 * real signatures, without a node.
 */
import {
  decodeAbiParameters, decodeFunctionData, encodeAbiParameters, encodeEventTopics, encodeFunctionResult, getAddress, hexToBigInt,
  keccak256, multicall3Abi, numberToHex, parseTransaction, recoverMessageAddress, recoverTransactionAddress, slice, size, toHex,
  type Address, type Hex, type TransactionSerialized,
} from 'viem';
import { entryPoint07Abi, getUserOperationHash, type UserOperation } from 'viem/account-abstraction';
import { CONTRACTS, MULTICALL3, NATIVE, kernelAbi, erc20Abi, ecdsaValidatorAbi, readInstall, validatorNonceKey, type Network } from '../src';

const executions = [{ type: 'tuple[]', components: [{ name: 'target', type: 'address' }, { name: 'value', type: 'uint256' }, { name: 'callData', type: 'bytes' }] }] as const;
const lower = (a: string) => a.toLowerCase();

export class MockChain {
  coin = new Map<string, bigint>();
  tokens = new Map<string, bigint>();          // `${token}:${holder}`
  owners = new Map<string, Set<string>>();     // account -> recovery addresses
  opNonce = new Map<string, bigint>();         // `${account}:${key}`
  txNonce = new Map<string, bigint>();
  receipts = new Map<string, Record<string, unknown>>();
  logs: { account: Address; key: Address; block: bigint }[] = [];
  /** Tokens that only move to verified addresses, like tokenised shares. */
  restricted = new Set<string>();
  verified = new Set<string>();
  block = 30_000_000n;
  logRange = 10_000_000n;
  gasPrice = 2_000_000_000n;
  sent: { from: Address; data: Hex }[] = [];

  constructor(public network: Network) {}

  give(holder: Address, token: Address, amount: bigint) {
    if (token === NATIVE) this.coin.set(lower(holder), (this.coin.get(lower(holder)) ?? 0n) + amount);
    else this.tokens.set(`${lower(token)}:${lower(holder)}`, (this.tokens.get(`${lower(token)}:${lower(holder)}`) ?? 0n) + amount);
  }
  balanceOf(holder: Address, token: Address = NATIVE): bigint {
    return token === NATIVE ? this.coin.get(lower(holder)) ?? 0n : this.tokens.get(`${lower(token)}:${lower(holder)}`) ?? 0n;
  }
  /** As if the account had installed the ECDSA validator with this key, at this block (long ago by default). */
  addRecoveryOwner(account: Address, key: Address, block = 4_200_000n) {
    if (!this.owners.has(lower(account))) this.owners.set(lower(account), new Set());
    this.owners.get(lower(account))!.add(lower(key));
    this.logs.push({ account, key, block });
  }

  /** One JSON-RPC request in, its result out (or a thrown error with a message). */
  async handle(method: string, params: unknown[]): Promise<unknown> {
    switch (method) {
      case 'eth_chainId': return numberToHex(this.network.chainId);
      case 'eth_blockNumber': return numberToHex(this.block);
      case 'eth_gasPrice': return numberToHex(this.gasPrice);
      case 'eth_getBalance': return numberToHex(this.balanceOf(params[0] as Address));
      case 'eth_getTransactionCount': return numberToHex(this.txNonce.get(lower(params[0] as string)) ?? 0n);
      case 'eth_call': return this.call(params[0] as { to: Address; data: Hex });
      case 'eth_getLogs': return this.getLogs(params[0] as { address?: Address; topics?: (Hex | null)[]; fromBlock?: Hex; toBlock?: Hex });
      case 'eth_estimateGas': {
        const { from, to, data } = params[0] as { from: Address; to: Address; data: Hex };
        await this.handleOps(from, to, data, true);
        return numberToHex(300_000n);
      }
      case 'eth_sendRawTransaction': return this.sendRaw(params[0] as TransactionSerialized);
      case 'eth_getTransactionReceipt': return this.receipts.get(params[0] as string) ?? null;
      case 'eth_getTransactionByHash': return null;
      default: throw new Error(`method ${method} not supported`);
    }
  }

  private call({ to, data }: { to: Address; data: Hex }): Hex {
    if (lower(to) === lower(MULTICALL3)) {
      const { functionName, args } = decodeFunctionData({ abi: multicall3Abi, data });
      if (functionName !== 'aggregate3') throw new Error('execution reverted');
      const results = (args[0] as readonly { target: Address; allowFailure: boolean; callData: Hex }[]).map((c) => {
        try { return { success: true, returnData: this.call({ to: c.target, data: c.callData }) }; }
        catch (e) { if (!c.allowFailure) throw e; return { success: false, returnData: '0x' as Hex }; }
      });
      return encodeFunctionResult({ abi: multicall3Abi, functionName: 'aggregate3', result: results });
    }
    if (lower(to) === lower(this.network.entryPoint)) {
      const { functionName, args } = decodeFunctionData({ abi: entryPoint07Abi, data });
      if (functionName !== 'getNonce') throw new Error('execution reverted');
      const [sender, key] = args as [Address, bigint];
      const seq = this.opNonce.get(`${lower(sender)}:${key}`) ?? 0n;
      return encodeAbiParameters([{ type: 'uint256' }], [(key << 64n) | seq]);
    }
    const { functionName, args } = decodeFunctionData({ abi: [...erc20Abi, { type: 'function', name: 'balanceOf', stateMutability: 'view', inputs: [{ type: 'address' }], outputs: [{ type: 'uint256' }] }] as const, data });
    if (functionName !== 'balanceOf') throw new Error('execution reverted');
    return encodeAbiParameters([{ type: 'uint256' }], [this.balanceOf(args[0] as Address, to)]);
  }

  private getLogs(filter: { address?: Address; topics?: (Hex | null)[]; fromBlock?: Hex; toBlock?: Hex }) {
    const at = (b: string | undefined, dflt: bigint) => (b === undefined || b === 'latest' ? dflt : b === 'earliest' ? 0n : hexToBigInt(b as Hex));
    if (filter.fromBlock !== undefined && !/^0x/.test(filter.fromBlock)) throw new Error('expected fromBlock to be a hex string starting with 0x');
    const from = at(filter.fromBlock, this.block), to = at(filter.toBlock, this.block);
    if (to - from + 1n > this.logRange) throw new Error(`query spans ${to - from + 1n} blocks (${from} to ${to}), but only ${this.logRange} are allowed for this request; narrow the block range`);
    if (filter.address && lower(filter.address) !== lower(CONTRACTS.ecdsaValidator)) return [];
    return this.logs
      .map(({ account, key, block }, i) => ({
        topics: encodeEventTopics({ abi: ecdsaValidatorAbi, eventName: 'OwnerRegistered', args: { kernel: account, owner: key } }), block, i,
      }))
      .filter((l) => l.block >= from && l.block <= to)
      .filter((l) => (filter.topics ?? []).every((t, n) => t === null || t === undefined || lower(l.topics[n] as string) === lower(t)))
      .map((l) => ({
        address: CONTRACTS.ecdsaValidator, topics: l.topics, data: '0x', blockNumber: numberToHex(l.block), transactionHash: keccak256(toHex(`log${l.i}`)),
        transactionIndex: '0x0', blockHash: keccak256(toHex(`block${l.block}`)), logIndex: numberToHex(l.i), removed: false,
      }));
  }

  private async sendRaw(raw: TransactionSerialized): Promise<Hex> {
    const tx = parseTransaction(raw);
    const from = await recoverTransactionAddress({ serializedTransaction: raw });
    if (tx.chainId !== this.network.chainId) throw new Error('invalid chain id');
    const nonce = this.txNonce.get(lower(from)) ?? 0n;
    if (BigInt(tx.nonce ?? 0) !== nonce) throw new Error('nonce too low');
    const price = tx.gasPrice ?? tx.maxFeePerGas ?? 0n;
    const cost = (tx.gas ?? 0n) * price;
    if (this.balanceOf(from) < cost) throw new Error('insufficient funds for gas * price + value');
    await this.handleOps(from, tx.to!, tx.data!, true);
    this.txNonce.set(lower(from), nonce + 1n);
    const used = 250_000n;
    this.coin.set(lower(from), this.balanceOf(from) - used * price);
    await this.handleOps(from, tx.to!, tx.data!, false);
    this.sent.push({ from, data: tx.data! });
    const hash = keccak256(raw);
    this.block += 1n;
    this.receipts.set(hash, {
      transactionHash: hash, blockHash: keccak256(toHex(`b${this.block}`)), blockNumber: numberToHex(this.block), transactionIndex: '0x0',
      from, to: tx.to, cumulativeGasUsed: numberToHex(used), gasUsed: numberToHex(used), effectiveGasPrice: numberToHex(price),
      contractAddress: null, logs: [], logsBloom: `0x${'00'.repeat(256)}`, status: '0x1', type: '0x0',
    });
    return hash;
  }

  /** The EntryPoint and the account, as far as the tests need them. dry: check, change nothing. */
  private async handleOps(from: Address, to: Address, data: Hex, dry: boolean) {
    if (lower(to) !== lower(this.network.entryPoint)) throw new Error('execution reverted: not the EntryPoint');
    const { functionName, args } = decodeFunctionData({ abi: entryPoint07Abi, data });
    if (functionName !== 'handleOps') throw new Error('execution reverted');
    const [ops] = args as [readonly { sender: Address; nonce: bigint; initCode: Hex; callData: Hex; accountGasLimits: Hex; preVerificationGas: bigint; gasFees: Hex; paymasterAndData: Hex; signature: Hex }[], Address];
    void from;
    for (const p of ops) {
      const op: UserOperation<'0.7'> = {
        sender: p.sender, nonce: p.nonce, callData: p.callData, preVerificationGas: p.preVerificationGas,
        verificationGasLimit: hexToBigInt(slice(p.accountGasLimits, 0, 16)), callGasLimit: hexToBigInt(slice(p.accountGasLimits, 16, 32)),
        maxPriorityFeePerGas: hexToBigInt(slice(p.gasFees, 0, 16)), maxFeePerGas: hexToBigInt(slice(p.gasFees, 16, 32)), signature: p.signature,
      };
      const key = op.nonce >> 64n;
      if (key !== validatorNonceKey()) throw new Error('execution reverted: AA23 wrong validator');
      const seqKey = `${lower(op.sender)}:${key}`;
      if ((op.nonce & ((1n << 64n) - 1n)) !== (this.opNonce.get(seqKey) ?? 0n)) throw new Error('execution reverted: AA25 invalid account nonce');
      const hash = getUserOperationHash({ userOperation: op, entryPointAddress: this.network.entryPoint, entryPointVersion: '0.7', chainId: this.network.chainId });
      const signer = await recoverMessageAddress({ message: { raw: hash }, signature: op.signature }).catch(() => null);
      if (!signer || !this.owners.get(lower(op.sender))?.has(lower(signer))) throw new Error('execution reverted: AA24 signature error');
      if (dry) continue;
      this.opNonce.set(seqKey, (this.opNonce.get(seqKey) ?? 0n) + 1n);
      const { args: exec } = decodeFunctionData({ abi: kernelAbi, data: op.callData }) as { args: readonly [Hex, Hex] };
      const [mode, body] = exec as [Hex, Hex];
      const [list] = slice(mode, 0, 1) === '0x01' ? decodeAbiParameters(executions, body) : [[{ target: getAddress(slice(body, 0, 20)), value: hexToBigInt(slice(body, 20, 52)), callData: size(body) > 52 ? slice(body, 52) : '0x' as Hex }]];
      for (const c of list) this.run(op.sender, c.target, c.value, c.callData);
    }
  }

  /** One call from the account. A failure is skipped, as Kernel's try mode does. */
  private run(account: Address, target: Address, value: bigint, data: Hex) {
    if (lower(target) === lower(account) && data !== '0x') {
      const { functionName, args } = decodeFunctionData({ abi: kernelAbi, data });
      if (functionName === 'installModule' && lower(args[1] as string) === lower(CONTRACTS.ecdsaValidator)) {
        this.addRecoveryOwner(account, readInstall(args[2] as Hex).owner, this.block);
      }
      return;
    }
    if (value > 0n) {
      if (this.balanceOf(account) < value) return;
      this.coin.set(lower(account), this.balanceOf(account) - value);
      this.give(target, NATIVE, value);
    }
    if (data === '0x') return;
    const { functionName, args } = decodeFunctionData({ abi: erc20Abi, data });
    if (functionName !== 'transfer') return;
    const [to, amount] = args as [Address, bigint];
    if (this.restricted.has(lower(target)) && !this.verified.has(lower(to))) return;
    const k = `${lower(target)}:${lower(account)}`;
    if ((this.tokens.get(k) ?? 0n) < amount) return;
    this.tokens.set(k, this.tokens.get(k)! - amount);
    this.give(to, target, amount);
  }
}

/** A JSON-RPC body (single or batch) answered by a chain. */
export async function answer(chain: MockChain, body: unknown): Promise<unknown> {
  const one = async (r: { id: number; method: string; params?: unknown[] }) => {
    try { return { jsonrpc: '2.0', id: r.id, result: await chain.handle(r.method, r.params ?? []) }; }
    catch (e) { return { jsonrpc: '2.0', id: r.id, error: { code: 3, message: (e as Error).message } }; }
  };
  return Array.isArray(body) ? Promise.all(body.map(one)) : one(body as never);
}
