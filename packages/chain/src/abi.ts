/**
 * The functions Powder's operations call, as ABI. The ERC-20 and Kernel ones are standard.
 * The owners, Keep, router and trading ones are stand-ins shaped like what those contracts
 * will need; they change when the real contracts are chosen, and the decoder with them.
 */
import { parseAbi } from 'viem';

export const erc20Abi = parseAbi([
  'function transfer(address to, uint256 amount) returns (bool)',
  'function approve(address spender, uint256 amount) returns (bool)',
]);

/** Kernel v3 (ERC-7579): one entry point for single and batched calls, and module installs. */
export const kernelAbi = parseAbi([
  'function execute(bytes32 execMode, bytes executionCalldata) payable',
  'function installModule(uint256 moduleType, address module, bytes initData) payable',
]);

/** ZeroDev's ECDSA validator. One owner per account; the event is how an account is found from its key. */
export const ecdsaValidatorAbi = parseAbi([
  'event OwnerRegistered(address indexed kernel, address indexed owner)',
]);

/** A stand-in for adding a second passkey or a hardware wallet. kind: 1 passkey, 2 recovery key, 3 hardware wallet. */
export const ownersAbi = parseAbi([
  'function addOwner(uint8 kind, bytes key)',
  'function removeOwner(uint8 kind, bytes key)',
]);

export const keepAbi = parseAbi([
  'function lock(address token, uint256 amount, uint64 opensAt) returns (uint256 lockId)',
  'function collect(uint256 lockId)',
]);

export const routerAbi = parseAbi([
  'function route(bytes32 routeId, address tokenIn, uint256 amountIn, uint256 toChainId, address tokenOut, uint256 minOut, address to) payable',
  'function finish(bytes32 routeId)',
  'function refund(bytes32 routeId)',
]);

export const venueAbi = parseAbi([
  'function buy(address share, uint256 usdcIn, uint256 minUnits)',
  'function sell(address share, uint256 units, uint256 minUsdc)',
]);

export const OWNER_KIND = { passkey: 1, recoveryKey: 2, hardware: 3 } as const;
export type OwnerKind = keyof typeof OWNER_KIND;
export const ownerKindOf = (n: number): OwnerKind | null =>
  (Object.entries(OWNER_KIND).find(([, v]) => v === n)?.[0] as OwnerKind | undefined) ?? null;
