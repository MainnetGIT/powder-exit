import { describe, expect, it } from 'vitest';
import { encodeFunctionData, getAddress, parseUnits, type Hex } from 'viem';
import { P256, PublicKey, WebAuthnP256 } from 'ox';
import {
  build, buildOp, compare, decodeCalls, decodeOp, encodeCalls, hashOp, outflows, amountText, tokenFor, networkById,
  encodePasskeySignature, decodePasskeySignature, verifyPasskey, publicKeyHex, newRecoveryKey, recoveryAddress,
  isRecoveryPhrase, CONTRACTS, NATIVE, Unreadable, kernelAbi, maxFee, fromWire, toWire, NotKernel,
} from '../src';

const ALICE = getAddress('0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045');
const ME = getAddress('0x7a3F9c21B4eD8a5C0f1e6B29dA4c73E8b512Ff40');
const usdcBase = tokenFor('usdc-base', 'base')!;
const usdcHome = tokenFor('usdc-base', 'robinhood')!;
const ethBase = tokenFor('eth-ethereum', 'base')!;
const aapl = tokenFor('aapl', 'robinhood')!;
const home = networkById('robinhood')!.chainId;
const op = (chainId: number, calls: ReturnType<typeof build.transfer>[], paymaster?: { address: `0x${string}`; data: Hex }) =>
  buildOp({ chainId, sender: ME, nonce: 7n, callData: encodeCalls(calls), paymaster });

describe('kernel calls', () => {
  it('round-trips one call and a batch', () => {
    const one = [build.transfer(usdcBase, ALICE, 25_000_000n)];
    expect(decodeCalls(encodeCalls(one))).toEqual(one);
    const many = [build.approve(usdcBase, CONTRACTS.router, 5n), build.transfer(ethBase, ALICE, 10n ** 17n)];
    expect(decodeCalls(encodeCalls(many))).toEqual(many);
  });
  it('refuses delegate calls and anything that is not execute', () => {
    const delegate = encodeFunctionData({ abi: kernelAbi, functionName: 'execute', args: [`0xff${'00'.repeat(31)}`, '0x'] });
    expect(() => decodeCalls(delegate)).toThrow(NotKernel);
    expect(() => decodeCalls('0x12345678')).toThrow(NotKernel);
    expect(() => decodeOp({ ...op(8453, [build.transfer(usdcBase, ALICE, 1n)]), userOp: { ...op(8453, []).userOp, callData: '0xdeadbeef' } })).toThrow(Unreadable);
  });
});

describe('user operations', () => {
  it('keeps every field through the wire form', () => {
    const r = op(8453, [build.transfer(usdcBase, ALICE, 1n)], build.sponsored());
    expect(toWire(fromWire(r.userOp))).toEqual(r.userOp);
  });
  it('hashes the operation itself, so any change to it changes the hash', () => {
    const a = op(8453, [build.transfer(usdcBase, ALICE, 25_000_000n)]);
    const b = op(8453, [build.transfer(usdcBase, ALICE, 25_000_001n)]);
    expect(hashOp(a)).toMatch(/^0x[0-9a-f]{64}$/);
    expect(hashOp(a)).not.toBe(hashOp(b));
    expect(hashOp(a)).not.toBe(hashOp({ ...a, chainId: 1 }));
  });
  it('says the most a fee can cost, and nothing when Powder pays', () => {
    expect(maxFee(op(8453, [], build.sponsored()).userOp).sponsored).toBe(true);
    expect(maxFee(op(8453, []).userOp).wei).toBe((200_000n + 450_000n + 60_000n) * 1_000_000_000n);
  });
});

describe('the decoder', () => {
  it('reads a send, and what leaves', () => {
    const d = decodeOp(op(8453, [build.transfer(usdcBase, ALICE, 25_500_000n)], build.sponsored()));
    expect(d.lines).toEqual([{ kind: 'send', token: expect.objectContaining({ symbol: 'USDC', known: true }), to: ALICE, amount: 25_500_000n }]);
    expect(d.fee).toEqual({ by: 'powder' });
    expect(amountText(25_500_000n, d.lines[0].kind === 'send' ? d.lines[0].token : (null as never))).toBe('25.5 USDC');
    expect([...outflows(d).values()].map((o) => o.amount)).toEqual([25_500_000n]);
  });
  it('reads a coin send', () => {
    const d = decodeOp(op(8453, [build.transfer(ethBase, ALICE, parseUnits('0.25', 18))]));
    expect(d.lines[0]).toMatchObject({ kind: 'send', token: { address: NATIVE, symbol: 'ETH' }, to: ALICE });
    expect(d.fee.by).toBe('native');
  });
  it('reads a fee paid in USDC, with its cap', () => {
    const d = decodeOp(op(home, [build.transfer(usdcHome, ALICE, 1n)], build.payInToken(usdcHome, 50_000n)));
    expect(d.fee).toMatchObject({ by: 'token', token: { symbol: 'USDC' }, max: 50_000n });
  });
  it('reads owners, Keep, routes and trades', () => {
    const lines = decodeOp(op(home, [
      build.addOwner('recoveryKey', ALICE, ME),
      ...build.keepLock(usdcHome, 100_000_000n, 1_900_000_000_000),
      build.keepCollect(3n),
      ...build.route({ routeId: `0x${'ab'.repeat(32)}`, tokenIn: usdcHome, amountIn: 5_000_000n, toChainId: 8453, tokenOut: usdcBase, minOut: 4_990_000n, to: ME }),
      ...build.buy(aapl, usdcHome, 200_000_000n, parseUnits('0.7', 18)),
      build.routeEnd('refund', `0x${'cd'.repeat(32)}`),
    ])).lines;
    expect(lines.map((l) => l.kind)).toEqual(['owner', 'allow', 'lock', 'collect', 'allow', 'route', 'allow', 'trade', 'routeEnd']);
    expect(lines[0]).toMatchObject({ owner: 'recoveryKey', add: true });
    expect(lines[2]).toMatchObject({ opensAt: 1_900_000_000_000, amount: 100_000_000n });
    expect(lines[5]).toMatchObject({ toChainId: 8453, tokenOut: { symbol: 'USDC', known: true }, minOut: 4_990_000n });
    expect(lines[7]).toMatchObject({ side: 'buy', share: { symbol: 'AAPL' }, give: { symbol: 'USDC' }, giveAmount: 200_000_000n });
  });
  it('says plainly when it cannot read a call', () => {
    const d = decodeOp(op(8453, [{ to: ALICE, value: 0n, data: '0xa9059cbb' }]));
    expect(d.unread).toBe(1);
    expect(d.lines[0]).toMatchObject({ kind: 'call', to: ALICE, selector: '0xa9059cbb' });
  });
  it('treats an unknown token as unknown', () => {
    const odd = getAddress('0x000000000000000000000000000000000000dEaD');
    const d = decodeOp(op(8453, [{ to: odd, value: 0n, data: encodeFunctionData({ abi: [{ type: 'function', name: 'transfer', inputs: [{ type: 'address' }, { type: 'uint256' }], outputs: [{ type: 'bool' }], stateMutability: 'nonpayable' }], args: [ALICE, 1n] }) }]));
    expect(d.lines[0]).toMatchObject({ kind: 'send', token: { known: false, symbol: 'an unknown token' } });
  });
});

describe('checking the operation against what Powder showed', () => {
  const send = decodeOp(op(8453, [build.transfer(usdcBase, ALICE, 25_000_000n)]));
  it('agrees when the amounts match', () => {
    expect(compare(send, [{ assetId: 'usdc-base', chain: 'base', delta: -25, display: '25 USDC' }])).toEqual([]);
  });
  it('allows a hundredth of a percent of rounding', () => {
    expect(compare(send, [{ assetId: 'usdc-base', chain: 'base', delta: -25.0001, display: '25.0001 USDC' }])).toEqual([]);
  });
  it('catches a different amount, an unshown outflow, and a shown one that does not happen', () => {
    expect(compare(send, [{ assetId: 'usdc-base', chain: 'base', delta: -1, display: '1 USDC' }])).toEqual(['Powder showed 1 USDC leaving. This sends 25 USDC.']);
    expect(compare(send, [])).toEqual(['25 USDC leaves your account, and Powder did not show it.']);
    expect(compare(send, [
      { assetId: 'usdc-base', chain: 'base', delta: -25, display: '25 USDC' },
      { assetId: 'eth-ethereum', chain: 'base', delta: -1, display: '1 ETH' },
    ])).toEqual(['Powder showed 1 ETH leaving, and this does not move it.']);
  });
});

describe('passkey signatures', () => {
  /* A software authenticator: what a phone does, without the phone. */
  const privateKey = P256.randomPrivateKey();
  const publicKey = publicKeyHex(P256.getPublicKey({ privateKey }));
  const signAs = (challenge: Hex, rpId = 'sign.powder.money', origin = 'https://sign.powder.money') => {
    const { payload, metadata } = WebAuthnP256.getSignPayload({ challenge, rpId, origin });
    const signature = P256.sign({ payload, privateKey, hash: true });
    return { metadata, signature: { r: signature.r, s: signature.s } };
  };
  const hash = hashOp(op(8453, [build.transfer(usdcBase, ALICE, 25_000_000n)]));

  it('verifies a signature over exactly this operation, on sign.powder.money', () => {
    const sig = decodePasskeySignature(encodePasskeySignature(signAs(hash), true));
    expect(sig.usePrecompiled).toBe(true);
    expect(verifyPasskey(hash, publicKey, sig, { rpId: 'sign.powder.money', origin: 'https://sign.powder.money' })).toBe(true);
  });
  it('rejects another operation, another site and another key', () => {
    const sig = decodePasskeySignature(encodePasskeySignature(signAs(hash), false));
    const other = hashOp(op(8453, [build.transfer(usdcBase, ALICE, 1n)]));
    expect(verifyPasskey(other, publicKey, sig)).toBe(false);
    expect(verifyPasskey(hash, publicKey, decodePasskeySignature(encodePasskeySignature(signAs(hash, 'evil.example', 'https://evil.example'), false)), { rpId: 'sign.powder.money' })).toBe(false);
    const stranger = PublicKey.toHex(P256.getPublicKey({ privateKey: P256.randomPrivateKey() }));
    expect(verifyPasskey(hash, stranger, sig)).toBe(false);
  });
});

describe('the recovery key', () => {
  it('is standard: the usual test phrase gives the usual first address', () => {
    expect(recoveryAddress('test test test test test test test test test test test junk')).toBe('0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266');
  });
  it('is twelve valid words, different every time', () => {
    const a = newRecoveryKey(), b = newRecoveryKey();
    expect(a.words).toHaveLength(12);
    expect(isRecoveryPhrase(a.words.join(' '))).toBe(true);
    expect(a.words.join(' ')).not.toBe(b.words.join(' '));
    expect(recoveryAddress(a.words.join('  ').toUpperCase())).toBe(a.address);
  });
});
