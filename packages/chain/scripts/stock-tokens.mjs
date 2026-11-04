/**
 * Refreshes src/data/robinhood-stocks.json from Robinhood's public list of stock tokens
 * (https://api.robinhood.com/rhj/assets, named in docs.robinhood.com/chain/stock-tokens).
 * Run it, then review the diff: the exit tool sweeps every token on this list.
 */
import { writeFileSync } from 'node:fs';

const res = await fetch('https://api.robinhood.com/rhj/assets');
if (!res.ok) throw new Error(`HTTP ${res.status}`);
const { assets } = await res.json();
const rows = assets
  .flatMap((a) => a.deployments.filter((d) => d.chainId === 4663).map((d) => ({
    symbol: a.tokenSymbol, name: a.tokenName.replace(/\s*•\s*Robinhood Token$/, ''), address: d.contractAddress, decimals: a.tokenDecimals, isin: a.isin ?? null,
  })))
  .sort((x, y) => x.symbol.localeCompare(y.symbol));
writeFileSync(new URL('../src/data/robinhood-stocks.json', import.meta.url), JSON.stringify({ source: 'https://api.robinhood.com/rhj/assets', fetched: new Date().toISOString().slice(0, 10), tokens: rows }, null, 1) + '\n');
console.log(`${rows.length} stock tokens on Robinhood Chain`);
