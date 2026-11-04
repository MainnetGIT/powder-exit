/**
 * Powder exit tool.
 *
 * Moves everything out of a Powder account with its recovery key, without Powder: no Powder
 * server, page or service is involved at any step. The recovery words stay in this page's
 * memory and are never sent anywhere or stored; only signatures and the networks' own requests
 * leave it. Open source, built to the same file every time (see SHA256SUMS), and runnable
 * from a saved copy.
 */
import interRegular from '@fontsource/inter/files/inter-latin-400-normal.woff2';
import interBold from '@fontsource/inter/files/inter-latin-600-normal.woff2';
import './style.css';
import { getAddress, isAddress, type Address } from 'viem';
import { mnemonicToAccount } from 'viem/accounts';
import { NETWORKS, amountText, isRecoveryPhrase, isShare, findWallets, walletAddress, type Balance, type FoundWallet } from '@powder/chain';
import { h, icon } from './dom';
import { findAccount, prepare, send, wordsKey, walletKey, WrongChain, NotOwner, type Ready, type KeyHolder } from './net';

/* Fonts ride inside the file; if they cannot load, the system face takes over. */
for (const [src, weight] of [[interRegular, '400'], [interBold, '600']] as const) {
  try { const f = new FontFace('Inter', `url(${src})`, { weight }); document.fonts.add(f); void f.load(); } catch { /* system font */ }
}

/** The networks a Powder account lives on. */
const ON = NETWORKS.filter((n) => ['robinhood', 'ethereum', 'base', 'arbitrum'].includes(n.id));

interface Net {
  rpc: string;
  /** The endpoint section was opened: it stays open through redraws. */
  showRpc?: boolean;
  state: 'waiting' | 'checking' | 'failed' | 'empty' | 'short' | 'ready' | 'sending' | 'done';
  note?: string;
  ready?: Ready;
  balances?: Balance[];
  hash?: string;
  left?: Balance[];
}

const st = {
  key: null as KeyHolder | null,
  using: 'words' as 'words' | 'wallet',
  wallets: null as FoundWallet[] | null,
  walletNote: '',
  account: null as Address | null,
  searching: '' as string,
  /* What has been typed but not used yet, so a redraw never loses it. */
  draft: { account: '', to: '', own: false },
  to: null as Address | null,
  nets: Object.fromEntries(ON.map((n) => [n.id, { rpc: n.rpc ?? '', state: 'waiting' } as Net])),
};

let searchedOthers = false;
const app = document.getElementById('app')!;
const sections = {
  key: h('section', { class: 'ex__step', 'aria-labelledby': 'h-key' }),
  account: h('section', { class: 'ex__step', 'aria-labelledby': 'h-account' }),
  to: h('section', { class: 'ex__step', 'aria-labelledby': 'h-to' }),
  nets: h('section', { class: 'ex__step', 'aria-labelledby': 'h-nets' }),
};

const tok = (b: Balance) => ({ address: b.token.address, symbol: b.token.symbol, decimals: b.token.decimals, known: true });
const coin = (symbol: string) => ({ address: '0x0000000000000000000000000000000000000000' as Address, symbol, decimals: 18, known: true });

function address(a: string) {
  return h('span', { class: 'ex__addr', 'aria-label': a }, h('span', {}, '0x'), a.slice(2).match(/.{4}/g)!.map((g) => h('span', {}, g)));
}
const head = (id: string, n: number, title: string, done: boolean) =>
  h('h2', { class: `ex__h${done ? ' is-done' : ''}`, id }, h('span', { class: 'ex__n' }, done ? icon('check') : String(n)), title);

/* ------------------------------------------------------------------ 1. the key */

const keyName = () => (st.key?.kind === 'wallet' ? 'your hardware wallet\'s address' : 'your recovery key\'s address');

function useKey(key: KeyHolder) {
  st.key = key;
  searchedOthers = false;
  renderAll();
  void search();
}

function renderKey() {
  if (st.key) {
    sections.key.replaceChildren(
      head('h-key', 1, st.key.kind === 'wallet' ? 'Your hardware wallet' : 'Your recovery key', true),
      h('p', { class: 'ex__p' }, 'Ready. Its own address pays the network fees:'),
      address(st.key.address),
      h('button', { class: 'ex__link', type: 'button', onclick: () => { st.key = null; st.account = null; resetNets(); renderAll(); } }, 'Use a different key'),
    );
    return;
  }
  const tabs = h('div', { class: 'ex__tabs', role: 'tablist' },
    (['words', 'wallet'] as const).map((k) => h('button', {
      class: `ex__tab${st.using === k ? ' is-on' : ''}`, type: 'button', role: 'tab', 'aria-selected': String(st.using === k),
      onclick: () => { st.using = k; renderKey(); },
    }, k === 'words' ? 'Twelve words' : 'Hardware wallet')));
  if (st.using === 'wallet') {
    const offline = location.protocol === 'file:';
    const connect = async () => {
      st.walletNote = '';
      st.wallets = await findWallets();
      if (!st.wallets.length) st.walletNote = offline
        ? 'Browser wallets do not connect to a page opened from a file. Open this page from its web address, or use your twelve words.'
        : 'No browser wallet found. Connect your Ledger or Trezor to a browser wallet on this computer (MetaMask, Rabby or Frame), then try again.';
      renderKey();
    };
    const pick = async (w: FoundWallet) => {
      try { useKey(walletKey(w.provider, await walletAddress(w.provider))); }
      catch { st.walletNote = 'The wallet did not share an address. Unlock it, open its Ethereum app on the device, and try again.'; renderKey(); }
    };
    sections.key.replaceChildren(
      head('h-key', 1, 'Your key', false), tabs,
      h('p', { class: 'ex__p' }, 'If your account\'s key is a Ledger or Trezor, connect it through the browser wallet it works with. The wallet shows each request on the device for you to approve.'),
      ...(st.wallets?.length ? st.wallets.map((w) => h('button', { class: 'btn btn--ghost', type: 'button', onclick: () => void pick(w) }, `Use ${w.name}`)) : [h('button', { class: 'btn btn--primary', type: 'button', onclick: () => void connect() }, 'Connect a browser wallet')]),
      h('p', { class: 'ex__err', role: 'alert' }, st.walletNote),
    );
    return;
  }
  const inputs = Array.from({ length: 12 }, (_, i) => h('input', {
    class: 'ex__word', autocomplete: 'off', autocapitalize: 'off', autocorrect: 'off', spellcheck: 'false', 'aria-label': `Word ${i + 1}`,
  }));
  /* Pasting the whole phrase into any box fills them all. */
  inputs.forEach((input, i) => input.addEventListener('paste', (e) => {
    const text = (e as ClipboardEvent).clipboardData?.getData('text') ?? '';
    const words = text.trim().toLowerCase().split(/\s+/);
    if (words.length < 2) return;
    e.preventDefault();
    words.slice(0, 12 - i).forEach((w, k) => { inputs[i + k].value = w; });
  }));
  const msg = h('p', { class: 'ex__err', role: 'alert' });
  const use = () => {
    const phrase = inputs.map((x) => x.value.trim().toLowerCase()).join(' ');
    if (!isRecoveryPhrase(phrase)) { msg.textContent = 'These are not the twelve words of a recovery key. Check the spelling and the order.'; return; }
    const account = mnemonicToAccount(phrase);
    for (const x of inputs) x.value = '';
    useKey(wordsKey(account));
  };
  sections.key.replaceChildren(
    head('h-key', 1, 'Your key', false), tabs,
    h('p', { class: 'ex__p' }, 'Type the twelve words you wrote down when you made it, in order. They stay on this page: they are never sent anywhere or saved.'),
    h('div', { class: 'ex__words' }, inputs.map((x, i) => h('label', { class: 'ex__wl' }, h('span', { class: 'num' }, String(i + 1)), x))),
    msg,
    h('button', { class: 'btn btn--primary', type: 'button', onclick: use }, 'Use this key'),
  );
}

/* ------------------------------------------------------------------ 2. the account */

/*
 * Robinhood Chain only, at first: Powder adds the key there, and its public endpoint can search
 * its whole history in about 11 steps. The others' free endpoints refuse wide searches, so they
 * are searched only when asked, for at most 30 seconds each.
 */
async function search(others = false) {
  if (!st.key) return;
  searchedOthers ||= others;
  for (const n of ON.filter((x) => (others ? x.id !== 'robinhood' : x.id === 'robinhood'))) {
    const rpc = st.nets[n.id].rpc;
    if (!rpc || st.account) continue;
    st.searching = `Looking on ${n.name}...`;
    renderAccount();
    try {
      const found = await findAccount(rpc, st.key.address, (share) => { st.searching = `Looking on ${n.name}... ${Math.min(99, Math.round(share * 100))}%`; renderAccount(); }, others ? 30_000 : undefined);
      if (found) st.account = found;
    } catch { /* this endpoint will not search its history: try the next */ }
  }
  st.searching = '';
  renderAll();
  void checkAll();
}

function renderAccount() {
  const done = !!st.account;
  const field = h('input', { class: 'ex__field', placeholder: '0x...', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Account address', value: st.draft.account });
  field.addEventListener('input', () => { st.draft.account = field.value; });
  const msg = h('p', { class: 'ex__err', role: 'alert' });
  const set = () => {
    const v = field.value.trim();
    if (!isAddress(v, { strict: false })) { msg.textContent = 'That is not an address. It starts with 0x and has 40 more characters.'; return; }
    st.account = getAddress(v);
    resetNets();
    renderAll();
    void checkAll();
  };
  sections.account.replaceChildren(
    head('h-account', 2, 'Your Powder account', done),
    !st.key ? h('p', { class: 'ex__p ex__p--muted' }, 'After the recovery key.')
      : st.searching ? h('p', { class: 'ex__p' }, st.searching)
      : done ? h('div', { class: 'ex__col' }, h('p', { class: 'ex__p' }, 'The account this key was added to. The address is the same on every network.'), address(st.account!),
        h('button', { class: 'ex__link', type: 'button', onclick: () => { st.account = null; resetNets(); renderAll(); } }, 'Not this one'))
      : h('div', { class: 'ex__col' },
        h('p', { class: 'ex__p' }, `It was not found on ${searchedOthers ? 'any of the networks below' : 'Robinhood Chain'}. Enter your account\'s address: it is on Powder\'s Receive screen, and on any explorer page for a payment you made from it.`),
        field, msg, h('button', { class: 'btn btn--ghost', type: 'button', onclick: set }, 'Use this account'),
        searchedOthers ? null : h('button', { class: 'ex__link', type: 'button', onclick: () => void search(true) }, 'Search Ethereum, Base and Arbitrum too (slower)')),
  );
}

/* ------------------------------------------------------------------ 3. where it goes */

function renderTo() {
  if (st.to) {
    sections.to.replaceChildren(
      head('h-to', 3, 'Where it goes', true),
      address(st.to),
      h('button', { class: 'ex__link', type: 'button', onclick: () => { st.to = null; resetNets(); renderAll(); } }, 'Change it'),
    );
    return;
  }
  const field = h('input', { class: 'ex__field', placeholder: '0x...', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Destination address', value: st.draft.to });
  field.addEventListener('input', () => { st.draft.to = field.value; });
  const tick = h('input', { type: 'checkbox', id: 'own', checked: st.draft.own });
  tick.addEventListener('change', () => { st.draft.own = (tick as HTMLInputElement).checked; });
  const msg = h('p', { class: 'ex__err', role: 'alert' });
  const set = () => {
    const v = field.value.trim();
    if (!isAddress(v, { strict: false })) { msg.textContent = 'That is not an address. It starts with 0x and has 40 more characters.'; return; }
    if (st.account && v.toLowerCase() === st.account.toLowerCase()) { msg.textContent = 'That is the account itself. Choose a wallet to move it to.'; return; }
    if (!(tick as HTMLInputElement).checked) { msg.textContent = 'Tick the box to confirm this wallet is yours on every network below.'; return; }
    st.to = getAddress(v);
    renderAll();
    void checkAll();
  };
  sections.to.replaceChildren(
    head('h-to', 3, 'Where it goes', false),
    h('p', { class: 'ex__p' }, 'A wallet you control, with its own key, that works on every network below. Everything goes to this one address.'),
    field,
    h('label', { class: 'ex__tick', for: 'own' }, tick, h('span', {}, 'This is my wallet, and it works on Robinhood Chain, Ethereum, Base and Arbitrum. An exchange address may not.')),
    msg,
    h('button', { class: 'btn btn--ghost', type: 'button', onclick: set }, 'Use this address'),
  );
}

/* ------------------------------------------------------------------ 4. each network */

const resetNets = () => { for (const n of ON) st.nets[n.id] = { rpc: st.nets[n.id].rpc, state: 'waiting' }; };

async function check(id: string) {
  const s = st.nets[id];
  if (!st.key || !st.account || !st.to || !s.rpc) return;
  s.state = 'checking'; s.note = undefined;
  renderCard(id);
  try {
    const r = await prepare({ rpc: s.rpc, network: id, account: st.account, to: st.to, key: st.key });
    s.balances = r.balances;
    if ('empty' in r) { s.state = 'empty'; }
    else { s.ready = r; s.state = r.keyBalance >= r.fee ? 'ready' : 'short'; }
  } catch (err) {
    s.state = 'failed';
    const name = ON.find((n) => n.id === id)!.name;
    s.note = err instanceof WrongChain ? err.message
      : err instanceof NotOwner ? `This key cannot move this account on ${name}: it is not an owner there, or the account has not been used on this network.`
      : `Could not reach ${name} at that endpoint. Check it, or try another public endpoint.`;
  }
  renderCard(id);
}

const checkAll = () => Promise.all(ON.map((n) => check(n.id)));

async function move(id: string) {
  const s = st.nets[id];
  if (!s.ready || !st.key || !st.account) return;
  s.state = 'sending';
  renderCard(id);
  try {
    const r = await send({ rpc: s.rpc, ready: s.ready, account: st.account, key: st.key });
    s.state = 'done'; s.hash = r.hash; s.left = r.left;
  } catch (err) {
    s.state = 'failed';
    s.note = /insufficient funds/i.test((err as Error).message)
      ? `${keyName().replace(/^your/, 'Your')} does not have enough for the fee. Add a little more and check again.`
      : /rejected|denied|4001/i.test((err as Error).message) ? 'Not approved on the device. Nothing moved.'
      : (err as Error).message || 'It did not go through. Nothing moved.';
  }
  renderCard(id);
}

function netCard(n: (typeof ON)[number]) {
  const s = st.nets[n.id];
  const rpc = h('input', { class: 'ex__rpc', value: s.rpc, placeholder: 'https://...', spellcheck: 'false', autocomplete: 'off', 'aria-label': `${n.name} endpoint` });
  rpc.addEventListener('change', () => { s.rpc = rpc.value.trim(); s.state = 'waiting'; s.showRpc = true; void check(n.id); });
  const held = (s.balances ?? []).filter((b) => b.amount > 0n);
  const shares = held.filter((b) => isShare(b.token));
  const fee = s.ready ? amountText(s.ready.fee, coin(n.native.symbol)) : '';

  const body: (Node | null)[] = [];
  if (!n.rpc && !s.rpc) body.push(h('p', { class: 'ex__p ex__p--muted' }, `No public endpoint for ${n.name} is known to this page yet. Enter one to include it.`));
  if (s.state === 'waiting' && s.rpc) body.push(h('p', { class: 'ex__p ex__p--muted' }, 'Checked once the steps above are done.'));
  if (s.state === 'checking') body.push(h('p', { class: 'ex__p' }, 'Reading balances and checking the move...'));
  if (s.state === 'empty') body.push(h('p', { class: 'ex__p ex__p--muted' }, 'Nothing here to move.'));
  if (held.length && s.state !== 'done') body.push(h('ul', { class: 'ex__list' }, held.map((b) => h('li', {}, h('span', {}, b.token.symbol), h('span', { class: 'num' }, amountText(b.amount, tok(b)))))));
  if (shares.length && s.state !== 'done') body.push(h('p', { class: 'ex__note' }, `${shares.map((b) => b.token.symbol).join(', ')} may only move to a verified account. If they cannot move to this address they stay where they are, and everything else still moves.`));
  if (s.state === 'short' && s.ready) body.push(h('p', { class: 'ex__warn' }, `To pay the network fee, put at least ${fee} on ${keyName()} on ${n.name}, then check again:`), address(st.key!.address),
    h('button', { class: 'btn btn--ghost', type: 'button', onclick: () => void check(n.id) }, 'Check again'));
  if (s.state === 'ready') body.push(h('p', { class: 'ex__p' }, `Network fee: up to ${fee}, paid from ${keyName()}.`),
    h('button', { class: 'btn btn--primary', type: 'button', onclick: () => void move(n.id) }, `Move everything on ${n.name}`));
  if (s.state === 'sending') body.push(h('p', { class: 'ex__p' }, 'Sending, and waiting for the network to include it...'));
  if (s.state === 'failed') body.push(h('p', { class: 'ex__err' }, s.note ?? ''), h('button', { class: 'btn btn--ghost', type: 'button', onclick: () => void check(n.id) }, 'Try again'));
  if (s.state === 'done') {
    body.push(h('p', { class: 'ex__ok' }, icon('check'), h('span', {}, `Moved. Everything that could move on ${n.name} is at your address.`)));
    body.push(h('a', { class: 'ex__link', href: `${n.explorer}/tx/${s.hash}`, target: '_blank', rel: 'noreferrer noopener' }, 'See it on the explorer'));
    if (s.left?.length) body.push(h('p', { class: 'ex__note' }, `Still in the account: ${s.left.map((b) => amountText(b.amount, tok(b))).join(', ')}.`));
  }
  return h('div', { class: `ex__net is-${s.state}`, 'data-network': n.id },
    h('div', { class: 'ex__net-h' }, h('span', { class: 'ex__net-name' }, n.name), h('span', { class: 'ex__chip' }, label(s.state))),
    ...body,
    adv(n, rpc));
}

function adv(n: (typeof ON)[number], rpc: HTMLInputElement) {
  const s = st.nets[n.id];
  const d = h('details', { class: 'ex__adv', ...(s.showRpc || !n.rpc ? { open: true } : {}) }, h('summary', {}, 'Endpoint'), rpc);
  d.addEventListener('toggle', () => { s.showRpc = d.open; });
  return d;
}

/* One network's card redraws on its own, so typing in another card's endpoint is never interrupted. */
function renderCard(id: string) {
  const el = sections.nets.querySelector(`[data-network="${id}"]`);
  const n = ON.find((x) => x.id === id)!;
  if (el) el.replaceWith(netCard(n)); else renderNets();
}

const label = (state: Net['state']) => ({ waiting: 'Waiting', checking: 'Checking', failed: 'Problem', empty: 'Empty', short: 'Needs a fee', ready: 'Ready', sending: 'Sending', done: 'Moved' })[state];

function renderNets() {
  const ready = !!(st.key && st.account && st.to);
  sections.nets.replaceChildren(
    head('h-nets', 4, 'Move it', false),
    h('p', { class: 'ex__p' }, ready ? 'Each network moves on its own. Anything not covered here stays safe in the account, and you can come back to it.' : 'After the steps above.'),
    ...(ready ? ON.map(netCard) : []),
  );
}

function renderAll() { renderKey(); renderAccount(); renderTo(); renderNets(); }

app.replaceChildren(
  h('header', { class: 'ex__top' },
    h('p', { class: 'ex__brand' }, 'POWDER', h('span', {}, 'exit tool')),
    h('h1', { class: 'ex__title' }, 'Move everything out with your recovery key'),
    h('p', { class: 'ex__lead' }, 'Your Powder account is yours, and so is the way out. This page moves everything in it to a wallet you choose, using only your account\'s key (your recovery words or your hardware wallet) and the networks themselves. It does not talk to Powder, and works the same if Powder is gone.')),
  sections.key, sections.account, sections.to, sections.nets,
  h('footer', { class: 'ex__foot' },
    h('p', {}, 'Open source. Anyone can build this page and get the same file: compare its fingerprint with SHA256SUMS in the release. Saved to your device, it opens with no server.'),
    h('p', {}, 'Your words never leave this page. Close the tab when you are done and they are gone.')),
);
renderAll();
addEventListener('pagehide', () => { st.key = null; });
