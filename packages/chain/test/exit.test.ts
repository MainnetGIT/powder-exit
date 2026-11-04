/**
 * The exit, end to end against the test chain: find the account from the recovery key,
 * read what it holds, move everything with one signed operation, and see what arrived.
 */
import { describe, expect, it } from 'vitest';
import { createPublicClient, custom, getAddress, parseEther, type Address } from 'viem';
import { mnemonicToAccount } from 'viem/accounts';
import { entryPoint07Abi } from 'viem/account-abstraction';
import {
  planExit, handleOpsData, validatorNonceKey, recoveryOwnerFilter, searchBack, build, encodeCalls, buildOp, decodeOp, describeOp, tokensOn, moveAllCalls, networkById, tokenFor, decodeCalls, NotKernel,
  CONTRACTS, NATIVE, type Balance,
} from '../src';
import { MockChain, answer } from '../test-support/mockChain';

const WORDS = 'test test test test test test test test test test test junk';
const recovery = mnemonicToAccount(WORDS);
const ACCOUNT = getAddress('0x7a3f9c21b4ed8a5c0f1e6b29da4c73e8b512ff40');
const OUT = getAddress('0x00000000000000000000000000000000000c0ffe');
const base = networkById('base')!;
const usdc = tokenFor('usdc-base', 'base')!;

function setup() {
  const chain = new MockChain(base);
  chain.addRecoveryOwner(ACCOUNT, recovery.address);
  chain.give(ACCOUNT, NATIVE, parseEther('1.5'));
  chain.give(ACCOUNT, usdc.address, 2_500_000_000n);
  chain.give(recovery.address, NATIVE, parseEther('0.01'));
  const client = createPublicClient({ transport: custom({ request: async ({ method, params }) => {
    const r = (await answer(chain, { id: 1, method, params })) as { result?: unknown; error?: { message: string } };
    if (r.error) throw new Error(r.error.message);
    return r.result;
  } }) });
  return { chain, client };
}

async function readBalances(client: ReturnType<typeof setup>['client'], account: Address): Promise<Balance[]> {
  return Promise.all(tokensOn('base').map(async (token) => ({
    token,
    amount: token.address === NATIVE ? await client.getBalance({ address: account })
      : await client.readContract({ address: token.address, abi: [{ type: 'function', name: 'balanceOf', stateMutability: 'view', inputs: [{ type: 'address' }], outputs: [{ type: 'uint256' }] }], functionName: 'balanceOf', args: [account] }),
  })));
}

describe('the exit', () => {
  it('finds the account from the recovery key alone', async () => {
    const { client } = setup();
    const f = recoveryOwnerFilter(recovery.address);
    /* One search over the whole history is refused, so it works back in the steps the endpoint allows. */
    await expect(client.getLogs({ address: f.address, event: f.event, args: f.args, fromBlock: 0n })).rejects.toThrow(/only 10000000 are allowed/);
    const steps: bigint[] = [];
    const logs = await searchBack({
      latest: await client.getBlockNumber(), span: 50_000_000n, onProgress: (b) => steps.push(b),
      query: (fromBlock, toBlock) => client.getLogs({ address: f.address, event: f.event, args: f.args, fromBlock, toBlock }),
    });
    expect(logs.map((l) => l.args.kernel)).toEqual([ACCOUNT]);
    expect(steps.length).toBe(2);
    const other = recoveryOwnerFilter(OUT);
    expect(await searchBack({ latest: 30_000_000n, query: (fromBlock, toBlock) => client.getLogs({ address: other.address, event: other.event, args: other.args, fromBlock, toBlock }) })).toEqual([]);
  });

  it('moves every balance in one operation, signed by the recovery key, with the fee on the key\'s own address', async () => {
    const { chain, client } = setup();
    const balances = await readBalances(client, ACCOUNT);
    const nonce = await client.readContract({ address: base.entryPoint, abi: entryPoint07Abi, functionName: 'getNonce', args: [ACCOUNT, validatorNonceKey()] });
    const plan = planExit({ network: 'base', account: ACCOUNT, to: OUT, balances, nonce });
    expect(plan.calls).toHaveLength(2);
    expect(plan.request.userOp.maxFeePerGas).toBe('0x0');
    const signature = await recovery.signMessage({ message: { raw: plan.hash } });
    const data = handleOpsData(plan.request, signature, recovery.address);
    const gas = await client.estimateGas({ account: recovery.address, to: base.entryPoint, data });
    const raw = await recovery.signTransaction({ type: 'legacy', chainId: base.chainId, nonce: 0, gas, gasPrice: chain.gasPrice, to: base.entryPoint, data, value: 0n });
    const hash = await client.sendRawTransaction({ serializedTransaction: raw });
    const receipt = await client.waitForTransactionReceipt({ hash, pollingInterval: 10 });
    expect(receipt.status).toBe('success');
    expect(chain.balanceOf(OUT)).toBe(parseEther('1.5'));
    expect(chain.balanceOf(OUT, usdc.address)).toBe(2_500_000_000n);
    expect(chain.balanceOf(ACCOUNT)).toBe(0n);
    expect(chain.balanceOf(recovery.address)).toBeLessThan(parseEther('0.01'));
  });

  it('refuses a key that is not an owner, and an operation signed for another one', async () => {
    const { client } = setup();
    const stranger = mnemonicToAccount('abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about');
    const balances = await readBalances(client, ACCOUNT);
    const plan = planExit({ network: 'base', account: ACCOUNT, to: OUT, balances, nonce: validatorNonceKey() << 64n });
    const bad = handleOpsData(plan.request, await stranger.signMessage({ message: { raw: plan.hash } }), stranger.address);
    await expect(client.estimateGas({ account: stranger.address, to: base.entryPoint, data: bad })).rejects.toThrow(/AA24/);
    const other = planExit({ network: 'base', account: ACCOUNT, to: stranger.address, balances, nonce: validatorNonceKey() << 64n });
    const swapped = handleOpsData(plan.request, await recovery.signMessage({ message: { raw: other.hash } }), recovery.address);
    await expect(client.estimateGas({ account: recovery.address, to: base.entryPoint, data: swapped })).rejects.toThrow(/AA24/);
  });

  it('lets the rest move when one token refuses', async () => {
    const { chain, client } = setup();
    chain.restricted.add(usdc.address.toLowerCase());
    const balances = await readBalances(client, ACCOUNT);
    const plan = planExit({ network: 'base', account: ACCOUNT, to: OUT, balances, nonce: validatorNonceKey() << 64n });
    const data = handleOpsData(plan.request, await recovery.signMessage({ message: { raw: plan.hash } }), recovery.address);
    const raw = await recovery.signTransaction({ type: 'legacy', chainId: base.chainId, nonce: 0, gas: 400_000n, gasPrice: chain.gasPrice, to: base.entryPoint, data, value: 0n });
    await client.sendRawTransaction({ serializedTransaction: raw });
    expect(chain.balanceOf(OUT)).toBe(parseEther('1.5'));
    expect(chain.balanceOf(ACCOUNT, usdc.address)).toBe(2_500_000_000n);
  });

  it('says so when the key\'s address cannot pay the fee', async () => {
    const { chain, client } = setup();
    chain.coin.set(recovery.address.toLowerCase(), 0n);
    const plan = planExit({ network: 'base', account: ACCOUNT, to: OUT, balances: await readBalances(client, ACCOUNT), nonce: validatorNonceKey() << 64n });
    const data = handleOpsData(plan.request, await recovery.signMessage({ message: { raw: plan.hash } }), recovery.address);
    const raw = await recovery.signTransaction({ type: 'legacy', chainId: base.chainId, nonce: 0, gas: 400_000n, gasPrice: chain.gasPrice, to: base.entryPoint, data, value: 0n });
    await expect(client.sendRawTransaction({ serializedTransaction: raw })).rejects.toThrow(/insufficient funds/);
  });

  it('orders tokens before the coin, skips empty balances, and has nothing to do when nothing is held', () => {
    const calls = moveAllCalls([{ token: tokenFor('eth-ethereum', 'base')!, amount: 5n }, { token: usdc, amount: 0n }, { token: usdc, amount: 7n }], OUT);
    expect(calls.map((c) => c.to)).toEqual([usdc.address, OUT]);
    expect(() => planExit({ network: 'base', account: ACCOUNT, to: OUT, balances: [], nonce: 0n })).toThrow('Nothing to move');
  });

  it('adds a recovery key the way Kernel v3.1 does, the signer reads it, and the key can then move everything', async () => {
    const { chain, client } = setup();
    chain.owners.clear(); chain.logs = [];
    const fresh = mnemonicToAccount('legal winner thank year wave sausage worth useful legal winner thank yellow');
    const add = build.addOwner('recoveryKey', fresh.address, ACCOUNT);
    expect(add.to).toBe(ACCOUNT);
    const op = buildOp({ chainId: base.chainId, sender: ACCOUNT, nonce: 0n, callData: encodeCalls([add]) });
    const decoded = decodeOp(op);
    expect(decoded.lines).toEqual([{ kind: 'owner', add: true, owner: 'recoveryKey', key: fresh.address, hook: '0x0000000000000000000000000000000000000000' }]);
    expect(describeOp(op, { action: 'Add a recovery key as an owner', network: 'Base', effects: [], warnings: [], fee: { usd: 0, payer: 'powder' }, expiresAt: Date.now() + 1e5 }).allows[0].label)
      .toBe('Adds a key as an owner');
    /* Played on the test chain as the account's own call. */
    (chain as unknown as { run: (a: Address, t: Address, v: bigint, d: `0x${string}`) => void }).run(ACCOUNT, add.to, 0n, add.data);
    const f = recoveryOwnerFilter(fresh.address);
    const found = await searchBack({ latest: await client.getBlockNumber(), query: (fromBlock, toBlock) => client.getLogs({ address: f.address, event: f.event, args: f.args, fromBlock, toBlock }) });
    expect(found[0].args.kernel).toBe(ACCOUNT);
  });

  it('flags any other module install as something the signer cannot vouch for', () => {
    const other = { ...build.addOwner('recoveryKey', OUT, ACCOUNT) };
    const evil = other.data.replace(CONTRACTS.ecdsaValidator.slice(2).toLowerCase(), 'dead'.repeat(10)) as `0x${string}`;
    const op = buildOp({ chainId: base.chainId, sender: ACCOUNT, nonce: 0n, callData: encodeCalls([{ ...other, data: evil }]) });
    expect(decodeOp(op).lines[0]).toMatchObject({ kind: 'module' });
    const v = describeOp(op, { action: 'x', network: 'Base', effects: [], warnings: [], fee: { usd: 0, payer: 'powder' }, expiresAt: Date.now() + 1e5 });
    expect(v.notes.some((n) => n.tone === 'danger' && /module/.test(n.text))).toBe(true);
  });

  it('is not something the signer would sign: try mode is the exit tool\'s alone', () => {
    const plan = planExit({ network: 'base', account: ACCOUNT, to: OUT, balances: [{ token: usdc, amount: 1n }], nonce: 0n });
    expect(() => decodeCalls(plan.request.userOp.callData)).toThrow(NotKernel);
    expect(validatorNonceKey() >> 176n).toBe(1n);
    expect(CONTRACTS.ecdsaValidator).toBe('0x845ADb2C711129d4f3966735eD98a9F09fC4cE57');
  });
});
