/**
 * Leaving without Powder: everything the exit tool works out, kept here so it is tested.
 *
 * The recovery key is an owner of the account through Kernel's ECDSA validator. To move
 * everything, the tool builds one operation per network that sends every balance to the
 * address the person chose, signs it with the recovery key, and hands it to the network's
 * EntryPoint itself in a transaction from the recovery key's own address. The operation's fee
 * fields are zero, so the account pays nothing and keeps nothing back; the recovery key's
 * address pays the network fee for the transaction instead, which is why it needs a little
 * of the network's coin first.
 *
 * Nothing here talks to Powder. The account is found from the OwnerRegistered event ZeroDev's
 * ECDSA validator emitted when the recovery key was added; balances come from any public
 * endpoint the person chooses.
 */
import { concat, encodeFunctionData, numberToHex, pad, type Address, type Hex } from 'viem';
import { entryPoint07Abi, toPackedUserOperation } from 'viem/account-abstraction';
import * as build from './build';
import { encodeCalls, type Call } from './kernel';
import { CONTRACTS, NATIVE, STOCK_ADDRESSES, TOKENS, networkById, type Network, type Token } from './registry';
import { fromWire, toWire, hashOp, type OpRequest, type UserOp } from './userop';
import { ecdsaValidatorAbi } from './abi';

/**
 * Kernel v3 nonce key: validation mode (1 byte), validation type (1 byte, 1 = validator),
 * the validator's address, and a 2-byte key of our own. It tells the account which validator
 * checks the signature: here, the recovery key's.
 */
export function validatorNonceKey(validator: Address = CONTRACTS.ecdsaValidator, key = 0): bigint {
  return BigInt(concat(['0x00', '0x01', validator, pad(numberToHex(key), { size: 2 })]));
}

/** The OwnerRegistered log the ECDSA validator emits when a key becomes an account's owner. */
export const recoveryOwnerFilter = (recovery: Address) => ({
  address: CONTRACTS.ecdsaValidator,
  event: ecdsaValidatorAbi[0],
  args: { owner: recovery },
});

/**
 * Searches back from the newest block for the first range with a result. Public endpoints cap
 * how many blocks one search may span (Robinhood Chain's and Arbitrum's say 10 million, and say
 * so in the error), so the span shrinks to whatever the endpoint allows. Robinhood Chain's whole
 * history is about 11 searches at that size.
 */
export async function searchBack<T>(p: {
  latest: bigint;
  query: (from: bigint, to: bigint) => Promise<T[]>;
  span?: bigint;
  maxQueries?: number;
  /** Stop after this many milliseconds: a slow endpoint should not hold the page. */
  timeLimitMs?: number;
  onProgress?: (searchedTo: bigint) => void;
}): Promise<T[]> {
  let span = p.span ?? 10_000_000n;
  let to = p.latest;
  const stopAt = p.timeLimitMs ? Date.now() + p.timeLimitMs : Infinity;
  for (let n = 0; n < (p.maxQueries ?? 120) && to >= 0n && Date.now() < stopAt; n++) {
    const from = to - span + 1n > 0n ? to - span + 1n : 0n;
    let found: T[];
    try {
      found = await p.query(from, to);
    } catch (err) {
      const msg = (err as Error).message ?? '';
      const allowed = /only (\d+) are allowed/.exec(msg) ?? /(?:range|limit).*?(\d{3,})/i.exec(msg);
      if (allowed && BigInt(allowed[1]) < span) { span = BigInt(allowed[1]); continue; }
      if (/range|block|limit|too many|exceed/i.test(msg) && span > 1_000n) { span /= 2n; continue; }
      throw err;
    }
    if (found.length) return found;
    p.onProgress?.(from);
    if (from === 0n) break;
    to = from - 1n;
  }
  return [];
}

/** The tokens worth looking for on a network: its coin and every token Powder lists there. */
export const tokensOn = (network: string): Token[] => TOKENS.filter((t) => t.network === network);

export interface Balance { token: Token; amount: bigint }

/** Every non-zero balance as one call each: tokens first, the coin last. */
export function moveAllCalls(balances: Balance[], to: Address): Call[] {
  const held = balances.filter((b) => b.amount > 0n);
  const tokens = held.filter((b) => b.token.address !== NATIVE).map((b) => build.transfer(b.token, to, b.amount));
  const coin = held.filter((b) => b.token.address === NATIVE).map((b) => build.transfer(b.token, to, b.amount));
  return [...tokens, ...coin];
}

export interface ExitPlan {
  network: Network;
  calls: Call[];
  request: OpRequest;
  hash: Hex;
}

/**
 * One operation that moves everything held on one network. Gas limits are generous because
 * nothing is charged for them: the fee fields are zero and the recovery key pays the network.
 */
export function planExit(p: { network: string; account: Address; to: Address; balances: Balance[]; nonce: bigint }): ExitPlan {
  const network = networkById(p.network);
  if (!network) throw new Error(`Unknown network ${p.network}`);
  const calls = moveAllCalls(p.balances, p.to);
  if (!calls.length) throw new Error('Nothing to move on this network');
  const userOp: UserOp = {
    sender: p.account, nonce: p.nonce, callData: encodeCalls(calls, { tryEach: true }),
    callGasLimit: 120_000n + 90_000n * BigInt(calls.length), verificationGasLimit: 150_000n, preVerificationGas: 60_000n,
    maxFeePerGas: 0n, maxPriorityFeePerGas: 0n, signature: '0x',
  };
  const request: OpRequest = { chainId: network.chainId, entryPoint: network.entryPoint, userOp: toWire(userOp) };
  return { network, calls, request, hash: hashOp(request) };
}

/** The transaction the recovery key sends: handleOps with the signed operation, paying itself back. */
export function handleOpsData(request: OpRequest, signature: Hex, beneficiary: Address): Hex {
  const op = { ...fromWire(request.userOp), signature };
  return encodeFunctionData({ abi: entryPoint07Abi, functionName: 'handleOps', args: [[toPackedUserOperation(op)], beneficiary] });
}

/** Stock tokens (and the placeholders for Powder's other share-like assets) may only move to a verified account. */
export const isShare = (t: Token) => STOCK_ADDRESSES.has(t.address.toLowerCase()) || ['openai', 'stripe', 'xaut', 'ustb'].includes(t.assetId);
