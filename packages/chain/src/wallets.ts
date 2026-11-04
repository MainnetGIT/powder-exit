/**
 * Browser wallets (EIP-1193), found with EIP-6963: how a Ledger or Trezor connects.
 *
 * Powder bundles no device code. The device already works with a browser wallet (MetaMask,
 * Rabby, Frame and others connect Ledger and Trezor), and that wallet shows every request on
 * the device for approval. The app uses it to learn the hardware wallet's address; the exit
 * tool uses it to sign and send the move.
 */
import { numberToHex, type Address, type Hex } from 'viem';
import type { Network } from './registry';

export interface Eip1193 { request(args: { method: string; params?: unknown[] }): Promise<unknown> }
export interface FoundWallet { name: string; icon?: string; rdns?: string; provider: Eip1193 }

/** Every wallet that announces itself, plus the legacy window.ethereum, within a short wait. */
export function findWallets(waitMs = 400): Promise<FoundWallet[]> {
  const found: FoundWallet[] = [];
  const onAnnounce = (e: Event) => {
    const { info, provider } = (e as CustomEvent<{ info: { name: string; icon?: string; rdns?: string }; provider: Eip1193 }>).detail ?? {};
    if (provider && !found.some((w) => w.provider === provider)) found.push({ name: info?.name ?? 'Browser wallet', icon: info?.icon, rdns: info?.rdns, provider });
  };
  window.addEventListener('eip6963:announceProvider', onAnnounce);
  window.dispatchEvent(new Event('eip6963:requestProvider'));
  return new Promise((resolve) => setTimeout(() => {
    window.removeEventListener('eip6963:announceProvider', onAnnounce);
    const legacy = (window as unknown as { ethereum?: Eip1193 }).ethereum;
    if (legacy && !found.some((w) => w.provider === legacy)) found.push({ name: 'Browser wallet', provider: legacy });
    resolve(found);
  }, waitMs));
}

export async function walletAddress(p: Eip1193): Promise<Address> {
  const accounts = (await p.request({ method: 'eth_requestAccounts' })) as Address[];
  if (!accounts?.length) throw new Error('The wallet did not share an address');
  return accounts[0];
}

/** Asks the wallet to sign a 32-byte hash as a message: what Kernel's ECDSA validator checks. */
export const walletSignHash = (p: Eip1193, address: Address, hash: Hex) =>
  p.request({ method: 'personal_sign', params: [hash, address] }) as Promise<Hex>;

/** Moves the wallet to a network, adding it first if the wallet has never seen it. */
export async function walletUseNetwork(p: Eip1193, n: Network, rpc: string) {
  const chainId = numberToHex(n.chainId);
  try {
    await p.request({ method: 'wallet_switchEthereumChain', params: [{ chainId }] });
  } catch (err) {
    if ((err as { code?: number }).code !== 4902) throw err;
    await p.request({ method: 'wallet_addEthereumChain', params: [{ chainId, chainName: n.name, nativeCurrency: { name: n.native.symbol, symbol: n.native.symbol, decimals: n.native.decimals }, rpcUrls: [rpc], blockExplorerUrls: [n.explorer] }] });
  }
}

export const walletSend = (p: Eip1193, tx: { from: Address; to: Address; data: Hex; gas: bigint }) =>
  p.request({ method: 'eth_sendTransaction', params: [{ from: tx.from, to: tx.to, data: tx.data, gas: numberToHex(tx.gas), value: '0x0' }] }) as Promise<Hex>;
