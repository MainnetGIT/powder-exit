/**
 * Passkey signatures as the account's WebAuthn validator reads them, and how to check one.
 *
 * The encoding is the one ZeroDev's Kernel WebAuthn validator takes: the authenticator data,
 * the client data JSON, where "type" sits in it, r and s, and whether to use the network's
 * P256 precompile. It is checked against the deployed validator before launch.
 */
import { decodeAbiParameters, encodeAbiParameters, numberToHex, type Hex } from 'viem';
import { PublicKey, WebAuthnP256 } from 'ox';

const params = [
  { name: 'authenticatorData', type: 'bytes' },
  { name: 'clientDataJSON', type: 'string' },
  { name: 'responseTypeLocation', type: 'uint256' },
  { name: 'r', type: 'uint256' },
  { name: 's', type: 'uint256' },
  { name: 'usePrecompiled', type: 'bool' },
] as const;

export interface PasskeySignature {
  metadata: WebAuthnP256.SignMetadata;
  signature: { r: bigint; s: bigint };
}

export function encodePasskeySignature({ metadata, signature }: PasskeySignature, usePrecompiled: boolean): Hex {
  const typeAt = metadata.typeIndex ?? metadata.clientDataJSON.indexOf('"type"');
  return encodeAbiParameters(params, [metadata.authenticatorData, metadata.clientDataJSON, BigInt(typeAt), signature.r, signature.s, usePrecompiled]);
}

export function decodePasskeySignature(sig: Hex): PasskeySignature & { usePrecompiled: boolean } {
  const [authenticatorData, clientDataJSON, typeAt, r, s, usePrecompiled] = decodeAbiParameters(params, sig);
  return {
    metadata: {
      authenticatorData, clientDataJSON, typeIndex: Number(typeAt),
      challengeIndex: clientDataJSON.indexOf('"challenge"'), userVerificationRequired: true,
    },
    signature: { r, s }, usePrecompiled,
  };
}

/** The public key as one hex string (uncompressed, 65 bytes), the way it is stored. */
export const publicKeyHex = (k: PublicKey.PublicKey): Hex => PublicKey.toHex(k);
export const publicKeyFrom = (h: Hex): PublicKey.PublicKey => PublicKey.fromHex(h);

export interface Expect {
  /** The passkey's relying party: sign.powder.money. */
  rpId?: string;
  /** Where the signer page ran. */
  origin?: string | string[];
}

/** Whether a passkey signed exactly this challenge, with Face ID or a PIN, on the right site. */
export function verifyPasskey(challenge: Hex, publicKey: Hex, sig: PasskeySignature, expect: Expect = {}): boolean {
  try {
    return WebAuthnP256.verify({
      challenge, publicKey: publicKeyFrom(publicKey), signature: { r: sig.signature.r, s: sig.signature.s, yParity: 0 } as never,
      metadata: { ...sig.metadata, userVerificationRequired: true }, rpId: expect.rpId, origin: expect.origin,
    });
  } catch {
    return false;
  }
}

/* The JSON shapes that cross the wire. Bigints travel as hex. */

export interface WireAssertion { credentialId: string; metadata: WebAuthnP256.SignMetadata; r: Hex; s: Hex }

export const toWireAssertion = (credentialId: string, s: PasskeySignature): WireAssertion =>
  ({ credentialId, metadata: s.metadata, r: numberToHex(s.signature.r), s: numberToHex(s.signature.s) });
export const fromWireAssertion = (w: WireAssertion): PasskeySignature =>
  ({ metadata: w.metadata, signature: { r: BigInt(w.r), s: BigInt(w.s) } });

/** What the signer hands back when a passkey is made: only public parts. */
export interface WireRegistration { credentialId: string; publicKey: Hex; clientDataJSON: string; attestationObject: string }
