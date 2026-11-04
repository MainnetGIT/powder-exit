/**
 * What the approval page says, worked out from the operation itself.
 *
 * Shared so the app's stand-in sheet (previews and the sweep) shows exactly what
 * sign.powder.money shows; the signer is the only place it is acted on.
 *
 * Money leaving, permissions given and owners changed all come from the decoder. What comes
 * back from a swap or a sale can only be known as a minimum (from the calldata) or an
 * estimate (from Powder's simulation), and is labelled as such. Where the operation and the
 * simulation disagree, the page says so in the words compare() returns.
 */
import { amountText, compare, decodeOp, outflows, Unreadable, UNLIMITED, type Decoded, type Line, type TokenRef } from './decode';
import { labelFor, networkByChainId } from './registry';
import type { OpRequest } from './userop';
import type { ShownSimulation } from './protocol';

export interface Row {
  label: string;
  value: string;
  sub?: string;
  /** Where it goes: a full address, or the name of a contract this page knows. */
  to?: string;
}
export interface Note { text: string; tone: 'warn' | 'danger' }

export interface View {
  title: string;
  /** Set when the operation and Powder's description disagree: shown above everything. */
  mismatch: string[];
  leaves: Row[];
  gets: Row[];
  allows: Row[];
  other: Row[];
  network: string;
  fee: string;
  notes: Note[];
  expired: boolean;
}

const OWNER_WORDS = { passkey: 'a passkey on another device', recoveryKey: 'a recovery key', hardware: 'a hardware wallet' } as const;
const when = (ms: number) => new Date(ms).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
const chainName = (chainId: number) => networkByChainId(chainId)?.name ?? `network ${chainId}`;

function leaving(l: Line, net: string): Row[] {
  switch (l.kind) {
    case 'send': return [{ label: `${l.token.symbol} on ${net}`, value: amountText(l.amount, l.token), to: labelFor(l.to) ?? l.to }];
    case 'lock': return [{ label: `${l.token.symbol} on ${net}`, value: amountText(l.amount, l.token), sub: `Locked in Powder Keep until ${when(l.opensAt)}. No early exit.` }];
    case 'route': return [{ label: `${l.tokenIn.symbol} on ${net}`, value: amountText(l.amountIn, l.tokenIn), sub: `To LI.FI router, to arrive on ${chainName(l.toChainId)}` }];
    case 'trade': return [{ label: `${l.give.symbol} on ${net}`, value: amountText(l.giveAmount, l.give), sub: `To Powder trading, to ${l.side} ${l.share.symbol}` }];
    case 'call': return l.value > 0n ? [{ label: `Coin on ${net}`, value: `${l.value} wei`, to: l.to }] : [];
    default: return [];
  }
}

function getting(l: Line, self: string): Row[] {
  if (l.kind === 'route') {
    const mine = l.to.toLowerCase() === self.toLowerCase();
    return [{ label: `${l.tokenOut.symbol} on ${chainName(l.toChainId)}`, value: `at least ${amountText(l.minOut, l.tokenOut)}`, ...(mine ? { sub: 'To this account' } : { to: labelFor(l.to) ?? l.to }) }];
  }
  if (l.kind === 'trade') return [{ label: `${l.get.symbol}`, value: `at least ${amountText(l.getAtLeast, l.get)}` }];
  return [];
}

function allowing(l: Line): Row[] {
  if (l.kind === 'allow') {
    const name = labelFor(l.spender) ?? l.spender;
    if (l.amount === 0n) return [{ label: `Stops ${name} spending ${l.token.symbol}`, value: 'Revoked' }];
    return [{ label: `Lets ${name} take ${l.token.symbol}`, value: l.amount >= UNLIMITED ? 'Any amount' : `up to ${amountText(l.amount, l.token)}` }];
  }
  if (l.kind === 'owner') {
    /* An ECDSA key reads the same whether it is written on paper or held in a device. */
    const what = l.owner === 'recoveryKey' ? 'a key' : l.owner ? OWNER_WORDS[l.owner] : 'an owner of a kind this page does not know';
    return [{ label: l.add ? `Adds ${what} as an owner` : `Removes ${what}`, value: l.add ? 'Owner' : 'Removed', ...(l.owner === 'recoveryKey' ? { to: l.key } : { sub: l.key }) }];
  }
  if (l.kind === 'module') return [{ label: 'Installs a module this page does not know', value: 'Module', to: l.module }];
  return [];
}

function otherwise(l: Line): Row[] {
  if (l.kind === 'collect') return [{ label: 'Collects a lock from Powder Keep', value: 'Unlocks' }];
  if (l.kind === 'routeEnd') return [{ label: l.how === 'finish' ? 'Asks LI.FI to finish the route' : 'Asks LI.FI to send it back', value: l.how === 'finish' ? 'Finish' : 'Refund' }];
  if (l.kind === 'call') return [{ label: 'Calls a contract this page cannot read', value: l.selector ?? 'No data', to: l.to }];
  return [];
}

function feeText(d: Decoded): string {
  const f = d.fee;
  if (f.by === 'powder') return 'Paid by Powder';
  return `Up to ${amountText(f.max, f.token)}${f.by === 'token' ? ' from your balance' : ''}`;
}

const isUnknown = (t: TokenRef) => !t.known;

export function describeOp(op: OpRequest, sim: ShownSimulation, now = Date.now()): View {
  let d: Decoded;
  try {
    d = decodeOp(op);
  } catch (err) {
    if (!(err instanceof Unreadable)) throw err;
    return {
      title: 'This page cannot read this request', mismatch: [], leaves: [], gets: [], allows: [], other: [],
      network: chainName(op.chainId), fee: '', expired: sim.expiresAt < now,
      notes: [{ tone: 'danger', text: `It is not a normal Powder operation (${err.message.toLowerCase()}). Do not approve it.` }],
    };
  }
  const net = d.network?.name ?? chainName(op.chainId);
  const mismatch = compare(d, sim.effects);
  const self = op.userOp.sender;
  const gets = d.lines.flatMap((l) => getting(l, self));
  /* Simulated incomings the calldata cannot show (a stuck bridge refunding, a lock opening). */
  for (const e of sim.effects) {
    if (e.delta > 0 && e.assetId && !d.lines.some((l) => (l.kind === 'route' && l.tokenOut.assetId === e.assetId) || (l.kind === 'trade' && l.get.assetId === e.assetId))) {
      gets.push({ label: e.label, value: `about ${e.display}`, sub: 'Expected, from Powder\'s check' });
    }
  }

  const notes: Note[] = sim.warnings.map((w) => ({ text: w.text, tone: w.kind === 'sanctioned' ? 'danger' as const : 'warn' as const }));
  if (d.unread) notes.push({ tone: 'danger', text: 'Part of this calls a contract this page cannot read, so it cannot tell you what that part does. Approve only if you know where it came from.' });
  const odd = [...outflows(d).values()].filter((o) => isUnknown(o.token));
  if (odd.length) notes.push({ tone: 'warn', text: 'A token here is not one Powder knows, so its name and amount may not be what they seem.' });
  if (d.lines.some((l) => l.kind === 'owner' && l.add)) notes.push({ tone: 'warn', text: 'Whoever holds this key can move everything in the account, on their own and without Powder.' });
  if (d.lines.some((l) => l.kind === 'module')) notes.push({ tone: 'danger', text: 'This installs a module on your account that this page does not know. A module can take control of everything in the account. Do not approve it unless you are certain.' });
  if (d.lines.some((l) => l.kind === 'route' && l.to.toLowerCase() !== self.toLowerCase())) notes.push({ tone: 'danger', text: 'What comes back goes to a different address, not to this account.' });
  if (d.lines.some((l) => l.kind === 'allow' && l.amount >= UNLIMITED)) notes.push({ tone: 'danger', text: 'This lets someone take any amount, now and later, until you stop it.' });

  return {
    title: mismatch.length ? 'Check this carefully' : sim.action,
    mismatch,
    leaves: d.lines.flatMap((l) => leaving(l, net)),
    gets,
    allows: d.lines.flatMap(allowing),
    other: d.lines.flatMap(otherwise),
    network: net,
    fee: feeText(d),
    notes,
    expired: sim.expiresAt < now,
  };
}
