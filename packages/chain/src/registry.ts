/**
 * Networks, tokens and the contracts Powder's operations call.
 *
 * One list shared by the app, the signer and the server, so the signer reads an operation
 * with the same names the app built it with. Every entry says whether it is confirmed:
 * checked against the network itself (3 Nov 2026: chain ids, EntryPoint v0.7, Kernel v3.1
 * and its validators, the P256 precompile, Multicall3, each token's symbol and decimals) or a
 * primary source (Robinhood's docs and its public stock-token list). Powder's own contracts
 * (Keep, trading, the fee payer, the owners module for passkeys and hardware wallets) are
 * stand-ins until deployed: a stand-in address is derived from its name, so it is stable and
 * obviously not a real contract.
 */
import { getAddress, keccak256, slice, toHex, type Address } from 'viem';
import { entryPoint07Address } from 'viem/account-abstraction';
import stocks from './data/robinhood-stocks.json' with { type: 'json' };

/** A stable placeholder address for a contract that is not deployed yet. */
export const standIn = (name: string): Address => getAddress(slice(keccak256(toHex(`powder.standin:${name}`)), 12));

export const NATIVE: Address = '0x0000000000000000000000000000000000000000';

export interface Network {
  /** The id the app and the API use. */
  id: string;
  name: string;
  chainId: number;
  entryPoint: Address;
  native: { symbol: string; decimals: number };
  /** Whether a P256 precompile (RIP-7212, EIP-7951 on Ethereum) exists at 0x100, so passkey checks are cheap. */
  p256Precompile: boolean | null;
  confirmed: boolean;
  /** A public endpoint anyone can use, for the exit tool. Null where none is known yet. */
  rpc: string | null;
  explorer: string;
}

/*
 * Robinhood Chain: chain id, public endpoint and explorer from docs.robinhood.com/chain/connecting,
 * EntryPoint v0.7 from its account-abstraction page; both answered by the endpoint itself. The
 * P256 precompile was checked on all four V1 networks by verifying a real signature at 0x100.
 */
export const NETWORKS: Network[] = [
  { id: 'robinhood', name: 'Robinhood', chainId: 4663, entryPoint: entryPoint07Address, native: { symbol: 'ETH', decimals: 18 }, p256Precompile: true, confirmed: true, rpc: 'https://rpc.mainnet.chain.robinhood.com', explorer: 'https://robinhoodchain.blockscout.com' },
  { id: 'ethereum', name: 'Ethereum', chainId: 1, entryPoint: entryPoint07Address, native: { symbol: 'ETH', decimals: 18 }, p256Precompile: true, confirmed: true, rpc: 'https://ethereum-rpc.publicnode.com', explorer: 'https://etherscan.io' },
  { id: 'base', name: 'Base', chainId: 8453, entryPoint: entryPoint07Address, native: { symbol: 'ETH', decimals: 18 }, p256Precompile: true, confirmed: true, rpc: 'https://mainnet.base.org', explorer: 'https://basescan.org' },
  { id: 'arbitrum', name: 'Arbitrum', chainId: 42161, entryPoint: entryPoint07Address, native: { symbol: 'ETH', decimals: 18 }, p256Precompile: true, confirmed: true, rpc: 'https://arb1.arbitrum.io/rpc', explorer: 'https://arbiscan.io' },
  { id: 'bnb', name: 'BNB Chain', chainId: 56, entryPoint: entryPoint07Address, native: { symbol: 'BNB', decimals: 18 }, p256Precompile: null, confirmed: true, rpc: 'https://bsc-rpc.publicnode.com', explorer: 'https://bscscan.com' },
  { id: 'polygon', name: 'Polygon', chainId: 137, entryPoint: entryPoint07Address, native: { symbol: 'POL', decimals: 18 }, p256Precompile: true, confirmed: true, rpc: 'https://polygon-rpc.com', explorer: 'https://polygonscan.com' },
];

export const networkById = (id: string) => NETWORKS.find((n) => n.id === id);
export const networkByChainId = (chainId: number) => NETWORKS.find((n) => n.chainId === chainId);

export interface Token {
  /** The asset id the app and the API use. */
  assetId: string;
  network: string;
  symbol: string;
  /** NATIVE for the network's own coin. */
  address: Address;
  decimals: number;
  confirmed: boolean;
}

const t = (assetId: string, network: string, symbol: string, address: Address, decimals: number, confirmed: boolean): Token =>
  ({ assetId, network, symbol, address: address === NATIVE ? NATIVE : getAddress(address), decimals, confirmed });

/** Powder's asset ids for the stock tokens it lists; every other Robinhood stock token gets `rh-<symbol>`. */
const STOCK_IDS: Record<string, string> = { AAPL: 'aapl', NVDA: 'nvda', TSLA: 'tsla', MSFT: 'msft', SPCX: 'spacex' };
/* Powder's other Robinhood Chain assets are not on Robinhood's list: placeholders until they have real contracts. */
const NOT_LISTED = ['openai:OPAI', 'stripe:STRP', 'xaut:XAUT', 'ustb:USTB', 'powder:POWDER'];

export const TOKENS: Token[] = [
  t('eth-ethereum', 'ethereum', 'ETH', NATIVE, 18, true),
  t('eth-ethereum', 'base', 'ETH', NATIVE, 18, true),
  t('eth-ethereum', 'arbitrum', 'ETH', NATIVE, 18, true),
  t('eth-ethereum', 'robinhood', 'ETH', NATIVE, 18, true),
  t('usdc-base', 'ethereum', 'USDC', '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', 6, true),
  t('usdc-base', 'base', 'USDC', '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', 6, true),
  t('usdc-base', 'arbitrum', 'USDC', '0xaf88d065e77c8cC2239327C5EDb3A432268e5831', 6, true),
  t('usdc-base', 'polygon', 'USDC', '0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359', 6, true),
  /* Robinhood's docs list USDG and WETH on Robinhood Chain, and no USDC: USDG is Powder's cash there. */
  t('usdg', 'robinhood', 'USDG', '0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168', 6, true),
  t('weth', 'robinhood', 'WETH', '0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73', 18, true),
  t('wbtc-ethereum', 'ethereum', 'WBTC', '0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599', 8, true),
  t('wbtc-ethereum', 'robinhood', 'WBTC', standIn('robinhood:wbtc'), 8, false),
  ...stocks.tokens.map((x) => t(STOCK_IDS[x.symbol] ?? `rh-${x.symbol.toLowerCase()}`, 'robinhood', x.symbol, x.address as Address, x.decimals, true)),
  ...NOT_LISTED.map((s) => { const [id, sym] = s.split(':'); return t(id, 'robinhood', sym, standIn(`robinhood:${id}`), 18, false); }),
];

/** Robinhood's stock tokens: shares and ETFs that may only move between verified accounts. */
export const STOCK_ADDRESSES = new Set(stocks.tokens.map((x) => x.address.toLowerCase()));

/** The dollar an account holds as cash on a network: USDG on Robinhood Chain, USDC elsewhere. */
export const cashOn = (network: string) => TOKENS.find((x) => x.network === network && x.assetId === 'usdg')
  ?? TOKENS.find((x) => x.network === network && x.assetId === 'usdc-base');

export const tokenFor = (assetId: string, network: string) => TOKENS.find((x) => x.assetId === assetId && x.network === network);
export const tokenAt = (network: string, address: Address) =>
  TOKENS.find((x) => x.network === network && x.address.toLowerCase() === address.toLowerCase());

/**
 * ZeroDev Kernel v3.1, the account, at the same address on every network. Checked deployed on
 * Robinhood Chain, Ethereum, Base and Arbitrum. Addresses from ZeroDev's published constants.
 */
export const KERNEL = {
  version: '0.3.1',
  implementation: getAddress('0xBAC849bB641841b44E965fB01A4Bf5F074f84b4D'),
  factory: getAddress('0xaac5D4240AF87249B3f71BC8E4A2cae074A3E419'),
  metaFactory: getAddress('0xd703aaE79538628d27099B8c4f621bE4CCd142d5'),
  webAuthnValidator: getAddress('0x7ab16Ff354AcB328452F1D445b3Ddee9a91e9e69'),
} as const;

/** Multicall3: reads many balances in one request. Same address everywhere; checked on all four. */
export const MULTICALL3 = getAddress('0xcA11bde05977b3631167028862bE2a173976CA11');

/** Contracts Powder's operations call. */
export const CONTRACTS = {
  /**
   * Owner changes for a second passkey or a hardware wallet: a stand-in. ZeroDev's validators hold
   * one key per account each, so a second owner of the same kind needs a module that holds several.
   */
  owners: standIn('kernel:owners'),
  /** Keep: time locks with no early exit. */
  keep: standIn('powder:keep'),
  /** Swaps and bridges, through the routing partner. */
  router: standIn('lifi:router'),
  /** Buying and selling tokenised shares. */
  venue: standIn('powder:venue'),
  /** Pays network fees: Powder covers them, or the account pays in USDC. */
  paymaster: standIn('powder:paymaster'),
  /**
   * ZeroDev's ECDSA validator: holds the recovery key as an owner of the account. Real, deployed on
   * all four networks; it emits OwnerRegistered(kernel, owner), which is how the exit tool finds
   * an account from its recovery key alone.
   */
  ecdsaValidator: getAddress('0x845ADb2C711129d4f3966735eD98a9F09fC4cE57'),
} as const;

/** Apps that hold spending approvals, so revoking one reads as the app's name. Stand-ins. */
export const spenderFor = (app: string): Address => standIn(`spender:${app.toLowerCase()}`);
const SPENDERS = ['Aave', 'OpenSea', 'Uniswap'];

const LABELS: Record<string, string> = {
  ...Object.fromEntries(SPENDERS.map((a) => [spenderFor(a).toLowerCase(), a])),
  [CONTRACTS.owners.toLowerCase()]: 'Account owners',
  [CONTRACTS.keep.toLowerCase()]: 'Powder Keep',
  [CONTRACTS.router.toLowerCase()]: 'LI.FI router',
  [CONTRACTS.venue.toLowerCase()]: 'Powder trading',
  [CONTRACTS.paymaster.toLowerCase()]: 'Powder fee payer',
  [CONTRACTS.ecdsaValidator.toLowerCase()]: 'Kernel ECDSA validator',
};

export const labelFor = (address: Address, known: Record<string, string> = {}) =>
  LABELS[address.toLowerCase()] ?? known[address.toLowerCase()];
const STAND_INS = [CONTRACTS.owners, CONTRACTS.keep, CONTRACTS.router, CONTRACTS.venue, CONTRACTS.paymaster].map((a) => a.toLowerCase());
export const isStandIn = (address: Address) => STAND_INS.includes(address.toLowerCase());
