/**
 * How the app and sign.powder.money talk.
 *
 * The app opens the signer as a window and waits for "ready". It then posts one request.
 * The signer checks where the request came from, shows it, and posts back one response,
 * then closes. Both sides name the other's origin on every postMessage, so nothing else on
 * the page can read the traffic, and each ignores messages from any other origin or window.
 *
 * Nothing secret crosses: requests carry public data, responses carry signatures, public
 * keys and addresses. The passkey and the recovery words never leave the signer.
 */
import type { Address, Hex } from 'viem';
import type { OpRequest } from './userop';
import type { WireAssertion, WireRegistration } from './passkey';

export const PROTOCOL = 1;

/** What the app's simulation said, shown beside the signer's own reading of the operation. */
export interface ShownSimulation {
  action: string;
  network: string;
  effects: { label: string; delta: number; display: string; assetId?: string; chain?: string }[];
  warnings: { kind: string; text: string }[];
  fee: { usd: number; payer: 'powder' | 'account' };
  expiresAt: number;
}

export type SignerRequest =
  | { method: 'register'; params: { name: string } }
  | { method: 'assert'; params: { challenge: Hex; credentialIds?: string[] } }
  | { method: 'sign'; params: { op: OpRequest; simulation: ShownSimulation; credentialIds?: string[] } }
  | { method: 'recoveryKey'; params: { account?: Address } };

export interface SignerResults {
  register: WireRegistration;
  assert: WireAssertion;
  sign: { signature: Hex; credentialId: string };
  recoveryKey: { address: Address };
}

export type SignerErrorCode = 'cancelled' | 'no_passkey' | 'unsupported' | 'invalid' | 'failed';
export interface SignerError { code: SignerErrorCode; message: string }

/**
 * keepOpen: the app has a second request coming straight after this one (a recovery key,
 * then the operation that adds it), so the window stays and waits for it rather than
 * closing. A window opened later than the tap that started the flow would be blocked.
 */
export type AppMessage = { powder: 'app'; v: typeof PROTOCOL; type: 'request'; id: string; keepOpen?: boolean } & SignerRequest;

export type SignerMessage =
  | { powder: 'signer'; v: typeof PROTOCOL; type: 'ready' }
  | { powder: 'signer'; v: typeof PROTOCOL; type: 'response'; id: string; ok: true; result: unknown }
  | { powder: 'signer'; v: typeof PROTOCOL; type: 'response'; id: string; ok: false; error: SignerError };

const METHODS = new Set(['register', 'assert', 'sign', 'recoveryKey']);

export const isAppMessage = (m: unknown): m is AppMessage =>
  !!m && typeof m === 'object' && (m as AppMessage).powder === 'app' && (m as AppMessage).v === PROTOCOL
  && (m as AppMessage).type === 'request' && typeof (m as AppMessage).id === 'string' && METHODS.has((m as AppMessage).method);

export const isSignerMessage = (m: unknown): m is SignerMessage =>
  !!m && typeof m === 'object' && (m as SignerMessage).powder === 'signer' && (m as SignerMessage).v === PROTOCOL;
