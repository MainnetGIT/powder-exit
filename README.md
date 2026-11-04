# Powder exit tool

Moves everything out of a Powder account to a wallet you choose, with the account's key alone:
your twelve-word recovery key, or a hardware wallet that owns the account. No Powder server,
page or service is involved at any step, so it works the same if Powder is gone.

It is one HTML file. Save it, open it from your own device, and it runs with nothing else.

## How it works

1. **Your key.** Type your recovery words (they stay in the page's memory and are never sent or
   saved), or connect a Ledger or Trezor through the browser wallet you use it with.
2. **Your account.** Found from the `OwnerRegistered` event that ZeroDev's ECDSA validator
   (`0x845ADb2C711129d4f3966735eD98a9F09fC4cE57`) emitted when your key was added, searched back
   through each network's history. You can also enter the address yourself.
3. **Where it goes.** One address you control on every network.
4. **Move it.** For each network (Robinhood Chain, Ethereum, Base, Arbitrum) the page reads every
   balance from a public endpoint, builds one operation that sends everything to your address,
   signs it with your key, and hands it to the network's ERC-4337 EntryPoint (v0.7) in a
   transaction from your key's own address. That address pays the network fee, so it needs a
   little ETH on each network first; the page says exactly how much. The operation charges your
   account nothing.

Each transfer is attempted on its own: a stock token that only moves between verified accounts
stays where it is without stopping the rest.

## Check the file you have

Every release lists the file's SHA-256 and its IPFS address. To check a download:

```bash
shasum -a 256 powder-exit.html
```

To check that the release is what this code builds, build it yourself and compare:

```bash
pnpm install --frozen-lockfile
pnpm build        # prints the fingerprint of apps/exit/dist/powder-exit.html
```

The build is reproducible: the same code gives the same file, byte for byte. The page's
security policy pins its own script and style by hash, so nothing else can run in it.

## Tests

```bash
pnpm test         # the exit logic against a test network that checks real signatures
pnpm e2e          # the built file opened from disk, every network answered by that test network
```

## Contracts it relies on

- Account: ZeroDev Kernel v3.1 (`0xBAC849bB641841b44E965fB01A4Bf5F074f84b4D`)
- Key owner: ZeroDev ECDSA validator (`0x845ADb2C711129d4f3966735eD98a9F09fC4cE57`)
- EntryPoint v0.7 (`0x0000000071727De22E5E9d8BAf0edAc6f37da032`)
- Multicall3 (`0xcA11bde05977b3631167028862bE2a173976CA11`), to read balances in one request

Robinhood Chain's stock-token list comes from Robinhood's public list
(`packages/chain/scripts/stock-tokens.mjs` refreshes it).

## Licence

MIT. See `LICENSE`.
