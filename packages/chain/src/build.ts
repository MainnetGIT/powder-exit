/**
 * Calldata builders: the calls behind each thing a person can approve. The server (and for
 * now the mock) builds with these; the signer decodes with decode.ts, which reads exactly
 * these shapes back.
 */
import {
  concat, decodeAbiParameters, encodeAbiParameters, encodeFunctionData, encodePacked, getAddress, parseAbiParameters, parseUnits, slice,
  toFunctionSelector, zeroAddress, type Address, type Hex,
} from 'viem';
import { erc20Abi, keepAbi, kernelAbi, ownersAbi, routerAbi, venueAbi, OWNER_KIND, type OwnerKind } from './abi';
import { CONTRACTS, NATIVE, type Token } from './registry';
import type { Call } from './kernel';

/** A display amount in a token's smallest unit. */
export const toUnits = (n: number, decimals: number) => parseUnits(n.toFixed(decimals), decimals);

export function transfer(token: Token, to: Address, amount: bigint): Call {
  if (token.address === NATIVE) return { to, value: amount, data: '0x' };
  return { to: token.address, value: 0n, data: encodeFunctionData({ abi: erc20Abi, functionName: 'transfer', args: [to, amount] }) };
}

export function approve(token: Token, spender: Address, amount: bigint): Call {
  return { to: token.address, value: 0n, data: encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [spender, amount] }) };
}

/** What a validator installed for the recovery key may approve: the account's execute. */
export const EXECUTE_SELECTOR = toFunctionSelector('function execute(bytes32,bytes)');
const installData = parseAbiParameters('bytes validatorData, bytes hookData, bytes selectorData');

/**
 * Adding an owner. A recovery key or a hardware wallet is real Kernel v3.1: the account
 * installs ZeroDev's ECDSA validator on itself with the key's address as owner, allowed to call
 * execute, the way ZeroDev's SDK builds it. That validator holds one key per account, so an
 * account has a recovery key or a hardware wallet, not both. The hook slot is empty until the
 * 48-hour delay hook is audited; that hook goes there. A second passkey goes to the stand-in
 * owners module.
 */
export function addOwner(kind: OwnerKind, key: Hex, account?: Address): Call {
  if (kind === 'recoveryKey' || kind === 'hardware') {
    if (!account) throw new Error('Adding a recovery key needs the account it is added to');
    const initData = concat([zeroAddress, encodeAbiParameters(installData, [key, '0x', EXECUTE_SELECTOR])]);
    return { to: account, value: 0n, data: encodeFunctionData({ abi: kernelAbi, functionName: 'installModule', args: [1n, CONTRACTS.ecdsaValidator, initData] }) };
  }
  return { to: CONTRACTS.owners, value: 0n, data: encodeFunctionData({ abi: ownersAbi, functionName: 'addOwner', args: [OWNER_KIND[kind], key] }) };
}

/** Reads a validator install's data back: the hook, the owner, and what it may call. Throws if it is not that shape. */
export function readInstall(initData: Hex) {
  const hook = getAddress(slice(initData, 0, 20));
  const [validatorData, hookData, selectorData] = decodeAbiParameters(installData, slice(initData, 20));
  return { hook, owner: getAddress(slice(validatorData, 0, 20)), hookData, selectorData };
}

export function keepLock(token: Token, amount: bigint, opensAt: number): Call[] {
  return [
    approve(token, CONTRACTS.keep, amount),
    { to: CONTRACTS.keep, value: 0n, data: encodeFunctionData({ abi: keepAbi, functionName: 'lock', args: [token.address, amount, BigInt(Math.floor(opensAt / 1000))] }) },
  ];
}

export function keepCollect(lockId: bigint): Call {
  return { to: CONTRACTS.keep, value: 0n, data: encodeFunctionData({ abi: keepAbi, functionName: 'collect', args: [lockId] }) };
}

export interface Route { routeId: Hex; tokenIn: Token; amountIn: bigint; toChainId: number; tokenOut: Token; minOut: bigint; to: Address }

export function route(r: Route): Call[] {
  const native = r.tokenIn.address === NATIVE;
  const call: Call = {
    to: CONTRACTS.router, value: native ? r.amountIn : 0n,
    data: encodeFunctionData({ abi: routerAbi, functionName: 'route', args: [r.routeId, r.tokenIn.address, r.amountIn, BigInt(r.toChainId), r.tokenOut.address, r.minOut, r.to] }),
  };
  return native ? [call] : [approve(r.tokenIn, CONTRACTS.router, r.amountIn), call];
}

export function routeEnd(how: 'finish' | 'refund', routeId: Hex): Call {
  return { to: CONTRACTS.router, value: 0n, data: encodeFunctionData({ abi: routerAbi, functionName: how, args: [routeId] }) };
}

export function buy(share: Token, usdc: Token, usdcIn: bigint, minUnits: bigint): Call[] {
  return [
    approve(usdc, CONTRACTS.venue, usdcIn),
    { to: CONTRACTS.venue, value: 0n, data: encodeFunctionData({ abi: venueAbi, functionName: 'buy', args: [share.address, usdcIn, minUnits] }) },
  ];
}

export function sell(share: Token, units: bigint, minUsdc: bigint): Call[] {
  return [
    approve(share, CONTRACTS.venue, units),
    { to: CONTRACTS.venue, value: 0n, data: encodeFunctionData({ abi: venueAbi, functionName: 'sell', args: [share.address, units, minUsdc] }) },
  ];
}

/* Paymaster data. Mode 0: Powder pays. Mode 1: the account pays in a token, up to a cap. */
export const sponsored = () => ({ address: CONTRACTS.paymaster, data: '0x00' as Hex });
export const payInToken = (token: Token, max: bigint) =>
  ({ address: CONTRACTS.paymaster, data: encodePacked(['uint8', 'address', 'uint256'], [1, token.address, max]) });
