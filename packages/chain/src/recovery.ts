/**
 * The recovery key: twelve standard words (BIP-39), made on the person's device.
 *
 * Standard on purpose. The words give an ordinary Ethereum key at the usual path, so the
 * exit tool, or any wallet that imports a phrase, can use it without Powder. Only the
 * address ever leaves the signer; it is added to the account as an owner.
 */
import { Address, Mnemonic, Secp256k1 } from 'ox';
import type { Address as Addr } from 'viem';

export interface RecoveryKey { words: string[]; address: Addr }

export function newRecoveryKey(): RecoveryKey {
  const phrase = Mnemonic.random(Mnemonic.english);
  return { words: phrase.split(' '), address: recoveryAddress(phrase) };
}

export function recoveryAddress(phrase: string): Addr {
  const privateKey = Mnemonic.toPrivateKey(phrase.trim().toLowerCase().split(/\s+/).join(' '), { as: 'Hex' });
  return Address.checksum(Address.fromPublicKey(Secp256k1.getPublicKey({ privateKey })));
}

export const isRecoveryPhrase = (phrase: string) =>
  Mnemonic.validate(phrase.trim().toLowerCase().split(/\s+/).join(' '), Mnemonic.english);
