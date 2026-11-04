/**
 * Leaving Powder with the recovery key alone, on the built file opened from disk.
 */
import { test, expect, type Page } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { getAddress, parseEther } from 'viem';
import { mnemonicToAccount } from 'viem/accounts';
import { networkById, tokenFor, NATIVE } from '@powder/chain';
import { MockChain, answer } from '../../../packages/chain/test-support/mockChain';

const FILE = new URL('../dist/powder-exit.html', import.meta.url).href;
const WORDS = 'test test test test test test test test test test test junk';
const recovery = mnemonicToAccount(WORDS);
const ACCOUNT = getAddress('0x7a3f9c21b4ed8a5c0f1e6b29da4c73e8b512ff40');
const OUT = getAddress('0x00000000000000000000000000000000000c0ffe');
const ROBINHOOD_RPC = networkById('robinhood')!.rpc!;
void fileURLToPath;

/** A test chain behind each network's endpoint, and a record of everything the page sent anywhere. */
async function networks(page: Page) {
  const chains = {
    ethereum: new MockChain(networkById('ethereum')!),
    base: new MockChain(networkById('base')!),
    arbitrum: new MockChain(networkById('arbitrum')!),
    robinhood: new MockChain(networkById('robinhood')!),
  };
  const urls: Record<string, MockChain> = {
    [networkById('ethereum')!.rpc!]: chains.ethereum,
    [networkById('base')!.rpc!]: chains.base,
    [networkById('arbitrum')!.rpc!]: chains.arbitrum,
    [ROBINHOOD_RPC]: chains.robinhood,
  };
  const outbound: { url: string; body: string }[] = [];
  page.on('request', (r) => { if (!r.url().startsWith('file:') && !r.url().startsWith('data:')) outbound.push({ url: r.url(), body: r.postData() ?? '' }); });
  await page.route(/^https?:\/\//, async (route) => {
    const req = route.request();
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'POST, OPTIONS' };
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    const chain = urls[req.url()] ?? urls[req.url().replace(/\/?$/, '/')] ?? urls[req.url().replace(/\/$/, '')];
    if (!chain) return route.fulfill({ status: 404, headers: cors, body: 'no such endpoint' });
    return route.fulfill({ status: 200, headers: { ...cors, 'content-type': 'application/json' }, body: JSON.stringify(await answer(chain, req.postDataJSON())) });
  });
  for (const c of Object.values(chains)) c.addRecoveryOwner(ACCOUNT, recovery.address);
  return { chains, outbound, urls };
}

async function typeWords(page: Page, phrase = WORDS) {
  await page.getByLabel('Word 1', { exact: true }).focus();
  await page.evaluate((text) => {
    const dt = new DataTransfer();
    dt.setData('text', text);
    document.activeElement!.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  }, phrase);
  await page.getByRole('button', { name: 'Use this key' }).click();
}

const card = (page: Page, id: string) => page.locator(`.ex__net[data-network="${id}"]`);

test('everything leaves with the recovery key alone, network by network', async ({ page }) => {
  const { chains, outbound } = await networks(page);
  const usdcBase = tokenFor('usdc-base', 'base')!;
  const usdcHome = tokenFor('usdc-base', 'robinhood')!;
  const aapl = tokenFor('aapl', 'robinhood')!;
  chains.base.give(ACCOUNT, NATIVE, parseEther('1.25'));
  chains.base.give(ACCOUNT, usdcBase.address, 1_200_000_000n);
  chains.base.give(recovery.address, NATIVE, parseEther('0.01'));
  chains.arbitrum.give(ACCOUNT, NATIVE, parseEther('0.4'));
  chains.robinhood.give(ACCOUNT, usdcHome.address, 300_000_000n);
  chains.robinhood.give(ACCOUNT, aapl.address, parseEther('3'));
  chains.robinhood.give(recovery.address, NATIVE, parseEther('0.01'));
  chains.robinhood.restricted.add(aapl.address.toLowerCase());

  await page.goto(FILE);
  await expect(page.locator('h1')).toHaveText('Move everything out with your recovery key');
  await typeWords(page);
  await expect(page.locator('#h-key')).toHaveClass(/is-done/);
  await expect(page.locator('section', { has: page.locator('#h-account') }).locator('.ex__addr')).toHaveAttribute('aria-label', ACCOUNT);

  await page.getByLabel('Destination address').fill(OUT);
  await page.getByRole('button', { name: 'Use this address' }).click();
  await expect(page.locator('.ex__err', { hasText: 'Tick the box' })).toBeVisible();
  await page.getByText('This is my wallet').click();
  await page.getByRole('button', { name: 'Use this address' }).click();

  await expect(card(page, 'ethereum')).toContainText('Nothing here to move.');
  await expect(card(page, 'base').locator('.ex__chip')).toHaveText('Ready');
  await expect(card(page, 'base')).toContainText('USDC');
  await expect(card(page, 'arbitrum').locator('.ex__chip')).toHaveText('Needs a fee');
  await expect(card(page, 'arbitrum')).toContainText("put at least");
  await expect(card(page, 'robinhood')).toContainText('AAPL may only move to a verified account');
  await page.screenshot({ path: 'test-results/exit-review.png', fullPage: true });

  await card(page, 'base').getByRole('button', { name: 'Move everything on Base' }).click();
  await expect(card(page, 'base').locator('.ex__chip')).toHaveText('Moved', { timeout: 20_000 });
  expect(chains.base.balanceOf(OUT)).toBe(parseEther('1.25'));
  expect(chains.base.balanceOf(OUT, usdcBase.address)).toBe(1_200_000_000n);
  await expect(card(page, 'base').getByRole('link', { name: 'See it on the explorer' })).toHaveAttribute('href', /^https:\/\/basescan\.org\/tx\/0x[0-9a-f]{64}$/);

  chains.arbitrum.give(recovery.address, NATIVE, parseEther('0.01'));
  await card(page, 'arbitrum').getByRole('button', { name: 'Check again' }).click();
  await card(page, 'arbitrum').getByRole('button', { name: 'Move everything on Arbitrum' }).click();
  await expect(card(page, 'arbitrum').locator('.ex__chip')).toHaveText('Moved', { timeout: 20_000 });
  expect(chains.arbitrum.balanceOf(OUT)).toBe(parseEther('0.4'));

  await card(page, 'robinhood').getByRole('button', { name: 'Move everything on Robinhood' }).click();
  await expect(card(page, 'robinhood').locator('.ex__chip')).toHaveText('Moved', { timeout: 20_000 });
  await expect(card(page, 'robinhood')).toContainText('Still in the account: 3 AAPL');
  expect(chains.robinhood.balanceOf(OUT, usdcHome.address)).toBe(300_000_000n);
  await page.screenshot({ path: 'test-results/exit-done.png', fullPage: true });

  /* Only the networks were ever contacted, and the words were never in anything sent. */
  const hosts = new Set(outbound.map((o) => new URL(o.url).host));
  expect([...hosts].sort()).toEqual(['arb1.arbitrum.io', 'ethereum-rpc.publicnode.com', 'mainnet.base.org', 'rpc.mainnet.chain.robinhood.com']);
  expect(outbound.some((o) => /junk|test test/.test(o.body))).toBe(false);
  expect(outbound.some((o) => /powder\.money/.test(o.url))).toBe(false);
});

test('words that are not a recovery key are refused', async ({ page }) => {
  await networks(page);
  await page.goto(FILE);
  await typeWords(page, 'test test test test test test test test test test test zzzz');
  await expect(page.locator('section', { has: page.locator('#h-key') }).locator('.ex__err')).toHaveText('These are not the twelve words of a recovery key. Check the spelling and the order.');
});

test('a key that is not an owner of the account cannot move it', async ({ page }) => {
  const { chains } = await networks(page);
  chains.base.give(ACCOUNT, NATIVE, parseEther('1'));
  for (const c of Object.values(chains)) { c.owners.clear(); c.logs = []; }
  await page.goto(FILE);
  await typeWords(page);
  /* Not found from the key: enter the account by hand. */
  await page.getByLabel('Account address').fill(ACCOUNT);
  await page.getByRole('button', { name: 'Use this account' }).click();
  await page.getByLabel('Destination address').fill(OUT);
  await page.getByText('This is my wallet').click();
  await page.getByRole('button', { name: 'Use this address' }).click();
  await expect(card(page, 'base')).toContainText('This key cannot move this account on Base');
  expect(chains.base.balanceOf(ACCOUNT)).toBe(parseEther('1'));
});

test('an endpoint for the wrong network is caught before anything is signed for it', async ({ page }) => {
  await networks(page);
  await page.goto(FILE);
  await typeWords(page);
  await page.getByLabel('Destination address').fill(OUT);
  await page.getByText('This is my wallet').click();
  await page.getByRole('button', { name: 'Use this address' }).click();
  await card(page, 'robinhood').getByText('Endpoint').click();
  const field = card(page, 'robinhood').getByLabel('Robinhood endpoint');
  await field.fill('https://mainnet.base.org');
  await field.blur();
  await expect(card(page, 'robinhood')).toContainText('That endpoint is for chain 8453, not Robinhood (4663).');
});

test('the shipped file pins its own script and style, and its fingerprint is published beside it', async ({ page }) => {
  const { readFileSync } = await import('node:fs');
  const { createHash } = await import('node:crypto');
  const html = readFileSync(new URL('../dist/powder-exit.html', import.meta.url), 'utf8');
  expect(html).toMatch(/script-src 'sha256-[A-Za-z0-9+/=]+'/);
  expect(html).not.toContain("'unsafe-inline'");
  const sums = readFileSync(new URL('../dist/SHA256SUMS', import.meta.url), 'utf8');
  expect(sums).toBe(`${createHash('sha256').update(html).digest('hex')}  powder-exit.html\n`);
  const errors: string[] = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto(FILE);
  await expect(page.getByLabel('Word 12')).toBeVisible();
  expect(errors).toEqual([]);
});

test('a hardware wallet that owns the account moves it through the browser wallet', async ({ page }) => {
  const { chains } = await networks(page);
  const device = mnemonicToAccount('legal winner thank year wave sausage worth useful legal winner thank yellow');
  for (const c of Object.values(chains)) { c.owners.clear(); c.logs = []; c.addRecoveryOwner(ACCOUNT, device.address); }
  chains.base.give(ACCOUNT, NATIVE, parseEther('2'));
  chains.base.give(device.address, NATIVE, parseEther('0.01'));
  const byChain = new Map(Object.values(chains).map((c) => [c.network.chainId, c]));
  const asked: string[] = [];
  let current = 1;
  /* A browser wallet in front of the device: it signs with the device's key, as the device would after you approve. */
  await page.exposeFunction('__wallet', async (method: string, params: unknown[]) => {
    asked.push(method);
    if (method === 'eth_requestAccounts') return [device.address];
    if (method === 'personal_sign') return device.signMessage({ message: { raw: params[0] as `0x${string}` } });
    if (method === 'wallet_switchEthereumChain') { current = Number((params[0] as { chainId: string }).chainId); return null; }
    if (method === 'eth_sendTransaction') {
      const tx = params[0] as { to: `0x${string}`; data: `0x${string}`; gas: `0x${string}` };
      const chain = byChain.get(current)!;
      const nonce = Number(await chain.handle('eth_getTransactionCount', [device.address]));
      const raw = await device.signTransaction({ type: 'legacy', chainId: current, nonce, gas: BigInt(tx.gas), gasPrice: chain.gasPrice, to: tx.to, data: tx.data, value: 0n });
      return chain.handle('eth_sendRawTransaction', [raw]);
    }
    throw Object.assign(new Error(`unsupported ${method}`), { code: 4200 });
  });
  await page.addInitScript(() => {
    const provider = { request: ({ method, params }: { method: string; params?: unknown[] }) => (window as unknown as { __wallet: (m: string, p: unknown[]) => Promise<unknown> }).__wallet(method, params ?? []) };
    const announce = () => window.dispatchEvent(new CustomEvent('eip6963:announceProvider', { detail: Object.freeze({ info: { name: 'Test Wallet', rdns: 'test.wallet', uuid: '1', icon: '' }, provider }) }));
    window.addEventListener('eip6963:requestProvider', announce);
  });
  await page.goto(FILE);
  await page.getByRole('tab', { name: 'Hardware wallet' }).click();
  await page.getByRole('button', { name: 'Connect a browser wallet' }).click();
  await page.getByRole('button', { name: 'Use Test Wallet' }).click();
  await expect(page.locator('#h-key')).toHaveText(/Your hardware wallet/);
  await expect(page.locator('section', { has: page.locator('#h-account') }).locator('.ex__addr')).toHaveAttribute('aria-label', ACCOUNT);
  await page.getByLabel('Destination address').fill(OUT);
  await page.getByText('This is my wallet').click();
  await page.getByRole('button', { name: 'Use this address' }).click();
  await expect(card(page, 'base')).toContainText("paid from your hardware wallet's address");
  await card(page, 'base').getByRole('button', { name: 'Move everything on Base' }).click();
  await expect(card(page, 'base').locator('.ex__chip')).toHaveText('Moved', { timeout: 20_000 });
  expect(chains.base.balanceOf(OUT)).toBe(parseEther('2'));
  expect(asked).toEqual(expect.arrayContaining(['eth_requestAccounts', 'personal_sign', 'wallet_switchEthereumChain', 'eth_sendTransaction']));
});

test('opened from a file with no browser wallet, it says how to use a hardware wallet instead of failing', async ({ page }) => {
  await networks(page);
  await page.goto(FILE);
  await page.getByRole('tab', { name: 'Hardware wallet' }).click();
  await page.getByRole('button', { name: 'Connect a browser wallet' }).click();
  await expect(page.locator('.ex__err', { hasText: 'Browser wallets do not connect to a page opened from a file' })).toBeVisible();
});
