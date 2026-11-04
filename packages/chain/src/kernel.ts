/**
 * Kernel v3 calls (ERC-7579 execute). One call is packed (target, value, data); several go
 * as an encoded array. The first byte of the mode says which.
 */
import {
  decodeAbiParameters, decodeFunctionData, encodeAbiParameters, encodeFunctionData, encodePacked,
  getAddress, hexToBigInt, pad, size, slice, type Address, type Hex,
} from 'viem';
import { kernelAbi } from './abi';

export interface Call { to: Address; value: bigint; data: Hex }

const SINGLE = pad('0x00', { dir: 'right', size: 32 });
const BATCH = pad('0x01', { dir: 'right', size: 32 });
const TRY_BATCH = pad('0x0101', { dir: 'right', size: 32 });
const executions = [{ type: 'tuple[]', components: [{ name: 'target', type: 'address' }, { name: 'value', type: 'uint256' }, { name: 'callData', type: 'bytes' }] }] as const;

/**
 * tryEach: each call is attempted on its own and a failure does not undo the others
 * (ERC-7579 exec type "try"). The exit tool uses it, so one token that refuses to move
 * (a share that only moves between verified accounts) cannot hold everything else back.
 */
export function encodeCalls(calls: Call[], opts: { tryEach?: boolean } = {}): Hex {
  if (opts.tryEach) {
    return encodeFunctionData({
      abi: kernelAbi, functionName: 'execute',
      args: [TRY_BATCH, encodeAbiParameters(executions, [calls.map((c) => ({ target: c.to, value: c.value, callData: c.data }))])],
    });
  }
  if (calls.length === 1) {
    const [c] = calls;
    return encodeFunctionData({ abi: kernelAbi, functionName: 'execute', args: [SINGLE, encodePacked(['address', 'uint256', 'bytes'], [c.to, c.value, c.data])] });
  }
  return encodeFunctionData({
    abi: kernelAbi, functionName: 'execute',
    args: [BATCH, encodeAbiParameters(executions, [calls.map((c) => ({ target: c.to, value: c.value, callData: c.data }))])],
  });
}

export class NotKernel extends Error { constructor(why: string) { super(why); } }

/** The calls inside an account's callData. Throws NotKernel for anything else. */
export function decodeCalls(callData: Hex): Call[] {
  let mode: Hex, body: Hex;
  try {
    const { functionName, args } = decodeFunctionData({ abi: kernelAbi, data: callData });
    if (functionName !== 'execute') throw new Error();
    [mode, body] = args as [Hex, Hex];
  } catch {
    throw new NotKernel('Not a Kernel execute call');
  }
  const callType = slice(mode, 0, 1);
  const execType = slice(mode, 1, 2);
  if (execType !== '0x00') throw new NotKernel('Unsupported execution type');
  if (callType === '0x00') {
    if (size(body) < 52) throw new NotKernel('Call is too short');
    return [{ to: getAddress(slice(body, 0, 20)), value: hexToBigInt(slice(body, 20, 52)), data: size(body) > 52 ? slice(body, 52) : '0x' }];
  }
  if (callType === '0x01') {
    const [list] = decodeAbiParameters(executions, body);
    return list.map((e) => ({ to: e.target, value: e.value, data: e.callData }));
  }
  throw new NotKernel(callType === '0xff' ? 'Delegate calls are never signed' : 'Unsupported call type');
}

/** An operation that calls nothing: used to replace a stuck one with a higher fee. */
export const noCalls = (): Hex => encodeCalls([]);
