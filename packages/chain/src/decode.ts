/**
 * The decoder: what an operation actually does, read from its calldata alone.
 *
 * The signer shows this, not the app's description of it. Anything it cannot read comes
 * back as a plain contract call so the signer can say so, never silently dropped. Outflows
 * are summed per token, so they can be checked against what Powder's simulation showed.
 */
import { decodeFunctionData, formatUnits, hexToBigInt, size, slice, type Address, type Hex } from 'viem';
import { erc20Abi, keepAbi, kernelAbi, ownersAbi, routerAbi, venueAbi, ownerKindOf, type OwnerKind } from './abi';
import { readInstall } from './build';
import { decodeCalls, type Call } from './kernel';
import { CONTRACTS, NATIVE, networkByChainId, tokenAt, tokenFor, type Network } from './registry';
import { maxFee, type OpRequest } from './userop';

export interface TokenRef { address: Address; symbol: string; decimals: number; assetId?: string; known: boolean }

export type Line =
  | { kind: 'send'; token: TokenRef; to: Address; amount: bigint }
  | { kind: 'allow'; token: TokenRef; spender: Address; amount: bigint }
  | { kind: 'owner'; add: boolean; owner: OwnerKind | null; key: Hex; hook?: Address }
  /** The account installing a module it does not know: it could take control. */
  | { kind: 'module'; module: Address; moduleType: bigint }
  | { kind: 'lock'; token: TokenRef; amount: bigint; opensAt: number }
  | { kind: 'collect'; lockId: bigint }
  | { kind: 'route'; tokenIn: TokenRef; amountIn: bigint; toChainId: number; tokenOut: TokenRef; minOut: bigint; to: Address }
  | { kind: 'routeEnd'; how: 'finish' | 'refund'; routeId: Hex }
  | { kind: 'trade'; side: 'buy' | 'sell'; share: TokenRef; give: TokenRef; giveAmount: bigint; get: TokenRef; getAtLeast: bigint }
  | { kind: 'call'; to: Address; value: bigint; selector: Hex | null };

export type Fee =
  | { by: 'powder' }
  | { by: 'token'; token: TokenRef; max: bigint }
  | { by: 'native'; token: TokenRef; max: bigint };

export interface Decoded {
  network: Network | null;
  lines: Line[];
  fee: Fee;
  /** Calls the decoder could not read. The signer warns about each. */
  unread: number;
}

export class Unreadable extends Error {}

function tokenRef(network: Network | null, address: Address): TokenRef {
  if (address === NATIVE) return { address, symbol: network?.native.symbol ?? 'ETH', decimals: network?.native.decimals ?? 18, assetId: 'eth-ethereum', known: true };
  const t = network ? tokenAt(network.id, address) : undefined;
  return t ? { address, symbol: t.symbol, decimals: t.decimals, assetId: t.assetId, known: true } : { address, symbol: 'an unknown token', decimals: 18, known: false };
}

const is = (a: Address, b: Address) => a.toLowerCase() === b.toLowerCase();

function readCall(net: Network | null, c: Call, self: Address | null): Line[] {
  const lines: Line[] = [];
  const native = tokenRef(net, NATIVE);
  const raw = (): Line => ({ kind: 'call', to: c.to, value: c.value, selector: size(c.data) >= 4 ? slice(c.data, 0, 4) : null });

  /* A plain coin transfer. */
  if (c.data === '0x') return [{ kind: 'send', token: native, to: c.to, amount: c.value }];

  const tryAbi = <T>(abi: T) => { try { return decodeFunctionData({ abi: abi as never, data: c.data }) as { functionName: string; args: readonly unknown[] }; } catch { return null; } };

  if (self && is(c.to, self)) {
    /* The account calling itself: only a module install is expected, and only one kind is read as an owner. */
    const d = tryAbi(kernelAbi);
    if (d?.functionName === 'installModule') {
      const [moduleType, module, initData] = d.args as [bigint, Address, Hex];
      let install: ReturnType<typeof readInstall> | null = null;
      try { install = readInstall(initData); } catch { /* not the shape addOwner builds */ }
      if (moduleType === 1n && is(module, CONTRACTS.ecdsaValidator) && install) {
        lines.push({ kind: 'owner', add: true, owner: 'recoveryKey', key: install.owner, hook: install.hook });
      } else lines.push({ kind: 'module', module, moduleType });
    } else lines.push(raw());
  } else if (is(c.to, CONTRACTS.owners)) {
    const d = tryAbi(ownersAbi);
    if (d) { const [kind, key] = d.args as [number, Hex]; lines.push({ kind: 'owner', add: d.functionName === 'addOwner', owner: ownerKindOf(kind), key }); }
    else lines.push(raw());
  } else if (is(c.to, CONTRACTS.keep)) {
    const d = tryAbi(keepAbi);
    if (d?.functionName === 'lock') { const [token, amount, opensAt] = d.args as [Address, bigint, bigint]; lines.push({ kind: 'lock', token: tokenRef(net, token), amount, opensAt: Number(opensAt) * 1000 }); }
    else if (d?.functionName === 'collect') lines.push({ kind: 'collect', lockId: (d.args as [bigint])[0] });
    else lines.push(raw());
  } else if (is(c.to, CONTRACTS.router)) {
    const d = tryAbi(routerAbi);
    if (d?.functionName === 'route') {
      const [, tokenIn, amountIn, toChainId, tokenOut, minOut, to] = d.args as [Hex, Address, bigint, bigint, Address, bigint, Address];
      lines.push({ kind: 'route', tokenIn: tokenRef(net, tokenIn), amountIn, toChainId: Number(toChainId), tokenOut: tokenRef(networkByChainId(Number(toChainId)) ?? null, tokenOut), minOut, to });
    } else if (d) lines.push({ kind: 'routeEnd', how: d.functionName as 'finish' | 'refund', routeId: (d.args as [Hex])[0] });
    else lines.push(raw());
  } else if (is(c.to, CONTRACTS.venue)) {
    const d = tryAbi(venueAbi);
    const usdc = tokenRef(net, (net && tokenFor('usdc-base', net.id)?.address) || NATIVE);
    if (d) {
      const [share, a, b] = d.args as [Address, bigint, bigint];
      const s = tokenRef(net, share);
      lines.push(d.functionName === 'buy'
        ? { kind: 'trade', side: 'buy', share: s, give: usdc, giveAmount: a, get: s, getAtLeast: b }
        : { kind: 'trade', side: 'sell', share: s, give: s, giveAmount: a, get: usdc, getAtLeast: b });
    } else lines.push(raw());
  } else {
    const d = tryAbi(erc20Abi);
    if (d?.functionName === 'transfer') { const [to, amount] = d.args as [Address, bigint]; lines.push({ kind: 'send', token: tokenRef(net, c.to), to, amount }); }
    else if (d?.functionName === 'approve') { const [spender, amount] = d.args as [Address, bigint]; lines.push({ kind: 'allow', token: tokenRef(net, c.to), spender, amount }); }
    else lines.push(raw());
  }
  /* Coin sent along with a call is money leaving too, unless the line already counts it. */
  const counted = lines.some((l) => l.kind === 'route' && l.tokenIn.address === NATIVE);
  if (c.value > 0n && !counted && lines[0]?.kind !== 'call') lines.push({ kind: 'send', token: native, to: c.to, amount: c.value });
  return lines;
}

function readFee(net: Network | null, req: OpRequest): Fee {
  const op = req.userOp;
  const native = tokenRef(net, NATIVE);
  const { wei } = maxFee(op);
  if (!op.paymaster) return { by: 'native', token: native, max: wei };
  if (is(op.paymaster, CONTRACTS.paymaster) && op.paymasterData) {
    const mode = size(op.paymasterData) >= 1 ? slice(op.paymasterData, 0, 1) : '0x00';
    if (mode === '0x00') return { by: 'powder' };
    if (mode === '0x01' && size(op.paymasterData) >= 53) {
      return { by: 'token', token: tokenRef(net, slice(op.paymasterData, 1, 21) as Address), max: hexToBigInt(slice(op.paymasterData, 21, 53)) };
    }
  }
  /* Another paymaster: the decoder cannot say what it charges, so it says the worst case. */
  return { by: 'native', token: native, max: wei };
}

export function decodeOp(req: OpRequest): Decoded {
  const network = networkByChainId(req.chainId) ?? null;
  let calls: Call[];
  try {
    calls = decodeCalls(req.userOp.callData);
  } catch (err) {
    throw new Unreadable((err as Error).message);
  }
  const lines = calls.flatMap((c) => readCall(network, c, req.userOp.sender));
  return { network, lines, fee: readFee(network, req), unread: lines.filter((l) => l.kind === 'call').length };
}

/** Everything that leaves the account, per token, in its smallest unit. */
export function outflows(d: Decoded): Map<string, { token: TokenRef; amount: bigint }> {
  const out = new Map<string, { token: TokenRef; amount: bigint }>();
  const add = (token: TokenRef, amount: bigint) => {
    if (amount === 0n) return;
    const k = token.address.toLowerCase();
    out.set(k, { token, amount: (out.get(k)?.amount ?? 0n) + amount });
  };
  for (const l of d.lines) {
    if (l.kind === 'send') add(l.token, l.amount);
    if (l.kind === 'lock') add(l.token, l.amount);
    if (l.kind === 'route') add(l.tokenIn, l.amountIn);
    if (l.kind === 'trade') add(l.give, l.giveAmount);
    if (l.kind === 'call' && l.value > 0n) add(tokenRef(d.network, NATIVE), l.value);
  }
  return out;
}

/** A readable amount: no trailing zeros, at most six decimals. */
export function amountText(amount: bigint, t: TokenRef): string {
  const s = formatUnits(amount, t.decimals);
  const [whole, frac = ''] = s.split('.');
  const f = frac.slice(0, 6).replace(/0+$/, '');
  const w = BigInt(whole).toLocaleString('en-US');
  return `${f ? `${w}.${f}` : w} ${t.symbol}`;
}

export const UNLIMITED = 2n ** 255n;

export interface EffectLike { assetId?: string; chain?: string; delta: number; display: string }

/**
 * Checks the operation against what the app showed. Each problem is a sentence the signer
 * shows as it is. Rounding of a hundredth of a percent is allowed; anything more is not.
 */
export function compare(d: Decoded, effects: EffectLike[]): string[] {
  const problems: string[] = [];
  const net = d.network?.id;
  const shown = effects.filter((e) => e.delta < 0 && e.assetId && e.chain === net);
  for (const { token, amount } of outflows(d).values()) {
    const e = shown.find((x) => x.assetId === token.assetId);
    const real = Number(formatUnits(amount, token.decimals));
    if (!e) { problems.push(`${amountText(amount, token)} leaves your account, and Powder did not show it.`); continue; }
    const said = Math.abs(e.delta);
    if (Math.abs(real - said) > Math.max(said * 1e-4, 10 ** -Math.min(token.decimals, 8))) {
      problems.push(`Powder showed ${e.display} leaving. This sends ${amountText(amount, token)}.`);
    }
  }
  const leaving = outflows(d);
  for (const e of shown) {
    const hit = [...leaving.values()].some((o) => o.token.assetId === e.assetId);
    if (!hit) problems.push(`Powder showed ${e.display} leaving, and this does not move it.`);
  }
  return problems;
}
