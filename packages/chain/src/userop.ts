/**
 * User operations (ERC-4337, EntryPoint v0.7): building one, its hash, and the wire form.
 *
 * The wire form has every number as hex so it survives JSON and postMessage unchanged. The
 * signer never takes a hash from the app: it recomputes it from the operation it shows.
 */
import { numberToHex, hexToBigInt, type Address, type Hex } from 'viem';
import { getUserOperationHash, type UserOperation } from 'viem/account-abstraction';
import { networkByChainId } from './registry';

export interface WireUserOp {
  sender: Address;
  nonce: Hex;
  factory?: Address;
  factoryData?: Hex;
  callData: Hex;
  callGasLimit: Hex;
  verificationGasLimit: Hex;
  preVerificationGas: Hex;
  maxFeePerGas: Hex;
  maxPriorityFeePerGas: Hex;
  paymaster?: Address;
  paymasterVerificationGasLimit?: Hex;
  paymasterPostOpGasLimit?: Hex;
  paymasterData?: Hex;
  signature: Hex;
}

/** What goes to the signer: the operation and where it runs. */
export interface OpRequest { chainId: number; entryPoint: Address; userOp: WireUserOp }

export type UserOp = UserOperation<'0.7'>;

const big = (h: Hex | undefined) => (h === undefined ? undefined : hexToBigInt(h));
const hex = (n: bigint | undefined) => (n === undefined ? undefined : numberToHex(n));

export function fromWire(w: WireUserOp): UserOp {
  return {
    sender: w.sender, nonce: hexToBigInt(w.nonce), factory: w.factory, factoryData: w.factoryData, callData: w.callData,
    callGasLimit: hexToBigInt(w.callGasLimit), verificationGasLimit: hexToBigInt(w.verificationGasLimit),
    preVerificationGas: hexToBigInt(w.preVerificationGas), maxFeePerGas: hexToBigInt(w.maxFeePerGas),
    maxPriorityFeePerGas: hexToBigInt(w.maxPriorityFeePerGas), paymaster: w.paymaster,
    paymasterVerificationGasLimit: big(w.paymasterVerificationGasLimit), paymasterPostOpGasLimit: big(w.paymasterPostOpGasLimit),
    paymasterData: w.paymasterData, signature: w.signature,
  };
}

export function toWire(u: UserOp): WireUserOp {
  const w: WireUserOp = {
    sender: u.sender, nonce: numberToHex(u.nonce), callData: u.callData,
    callGasLimit: numberToHex(u.callGasLimit), verificationGasLimit: numberToHex(u.verificationGasLimit),
    preVerificationGas: numberToHex(u.preVerificationGas), maxFeePerGas: numberToHex(u.maxFeePerGas),
    maxPriorityFeePerGas: numberToHex(u.maxPriorityFeePerGas), signature: u.signature,
  };
  if (u.factory) { w.factory = u.factory; w.factoryData = u.factoryData; }
  if (u.paymaster) {
    w.paymaster = u.paymaster; w.paymasterData = u.paymasterData ?? '0x';
    w.paymasterVerificationGasLimit = hex(u.paymasterVerificationGasLimit); w.paymasterPostOpGasLimit = hex(u.paymasterPostOpGasLimit);
  }
  return w;
}

export function hashOp(req: OpRequest): Hex {
  return getUserOperationHash({ userOperation: fromWire(req.userOp), entryPointAddress: req.entryPoint, entryPointVersion: '0.7', chainId: req.chainId });
}

/** The most the operation can cost, in the network's own coin. Zero to the account when a paymaster pays. */
export function maxFee(op: WireUserOp): { wei: bigint; sponsored: boolean } {
  const gas = hexToBigInt(op.callGasLimit) + hexToBigInt(op.verificationGasLimit) + hexToBigInt(op.preVerificationGas)
    + (big(op.paymasterVerificationGasLimit) ?? 0n) + (big(op.paymasterPostOpGasLimit) ?? 0n);
  return { wei: gas * hexToBigInt(op.maxFeePerGas), sponsored: !!op.paymaster };
}

/** A dummy signature with the length a passkey signature has, for gas estimates. */
export const DUMMY_SIGNATURE: Hex = `0x${'ff'.repeat(352)}`;

export interface Draft {
  chainId: number;
  sender: Address;
  nonce: bigint;
  callData: Hex;
  /** Present when Powder's paymaster covers the fee. */
  paymaster?: { address: Address; data: Hex };
  gasPrice?: bigint;
}

/** A complete operation with typical gas limits, ready to simulate and sign. */
export function buildOp(d: Draft): OpRequest {
  const net = networkByChainId(d.chainId);
  if (!net) throw new Error(`Unknown chain ${d.chainId}`);
  const price = d.gasPrice ?? 1_000_000_000n;
  const userOp: UserOp = {
    sender: d.sender, nonce: d.nonce, callData: d.callData,
    callGasLimit: 200_000n, verificationGasLimit: 450_000n, preVerificationGas: 60_000n,
    maxFeePerGas: price, maxPriorityFeePerGas: price / 10n,
    signature: DUMMY_SIGNATURE,
    ...(d.paymaster ? { paymaster: d.paymaster.address, paymasterData: d.paymaster.data, paymasterVerificationGasLimit: 60_000n, paymasterPostOpGasLimit: 30_000n } : {}),
  };
  return { chainId: d.chainId, entryPoint: net.entryPoint, userOp: toWire(userOp) };
}
