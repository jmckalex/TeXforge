/**
 * The handshake on the assistant's connection (docs/23 §8.2): both ends prove they hold the key
 * main wrote to the endpoint file (socket.ts) before anything else is said, so that only a
 * program of the user's account (which can read that file) is answered, and the MCP server
 * never talks to an impostor in TeXforge's place (a pipe or socket of the same name made by
 * someone else). On Windows this is the guard; on macOS and Linux, a second one over the modes.
 *
 *   client → main   {type:'hello', protocol, nonce: cN}                  32 random bytes, hex
 *   main → client   {type:'challenge', nonce: sN, proof: HMAC(key, "server" ‖ cN ‖ sN)}
 *                   the client checks it (timing-safe) and closes on a mismatch
 *   client → main   {type:'proof', proof: HMAC(key, "client" ‖ sN ‖ cN)}
 *                   main checks it the same way and closes on a mismatch
 *   main → client   {type:'authenticated'}
 *
 * Then the client says which project it works on (`project`, shared/assistant-api.ts). Nonces,
 * proofs and the key have fixed lengths; anything else is refused. Each side's nonce is new for
 * each connection, so a proof recorded from one connection is worth nothing in another; the two
 * labels keep main's proof from serving as the client's. Used by main (server.ts) and by the MCP
 * server (mcp/live.ts); nothing here touches Electron.
 */

import crypto from 'node:crypto';

/** The key's length, and each nonce's, and each proof's (bytes). */
export const KEY_BYTES = 32;
export const NONCE_BYTES = 32;
export const PROOF_BYTES = 32;
/** How long main gives a connection to prove itself (ms). */
export const AUTH_MS = 5000;
/** Bytes either end reads before the proofs have passed; more closes the connection. */
export const AUTH_MAX_BYTES = 4096;
/** Failed handshakes in a minute after which main stops answering for a minute. */
export const AUTH_MAX_FAILURES = 20;
export const AUTH_WINDOW_MS = 60_000;

const SERVER = Buffer.from('server', 'ascii');
const CLIENT = Buffer.from('client', 'ascii');

/** Exactly `n` bytes written as 2n lowercase hex digits; anything else is null. */
export function hexBytes(v: unknown, n: number): Buffer | null {
  if (typeof v !== 'string' || v.length !== n * 2 || !/^[0-9a-f]+$/.test(v)) return null;
  return Buffer.from(v, 'hex');
}

export const newNonce = (): Buffer => crypto.randomBytes(NONCE_BYTES);
export const newKey = (): Buffer => crypto.randomBytes(KEY_BYTES);

function mac(key: Buffer, label: Buffer, a: Buffer, b: Buffer): Buffer {
  if (key.length !== KEY_BYTES || a.length !== NONCE_BYTES || b.length !== NONCE_BYTES) throw new Error('handshake: wrong length');
  return crypto.createHmac('sha256', key).update(label).update(a).update(b).digest();
}

/** Main's proof: HMAC-SHA256(key, "server" ‖ clientNonce ‖ serverNonce). */
export const serverProof = (key: Buffer, clientNonce: Buffer, serverNonce: Buffer): Buffer => mac(key, SERVER, clientNonce, serverNonce);
/** The client's proof: HMAC-SHA256(key, "client" ‖ serverNonce ‖ clientNonce). */
export const clientProof = (key: Buffer, serverNonce: Buffer, clientNonce: Buffer): Buffer => mac(key, CLIENT, serverNonce, clientNonce);

/** A proof as received (hex) against the one expected, in constant time. */
export function proofMatches(received: unknown, expected: Buffer): boolean {
  const r = hexBytes(received, PROOF_BYTES);
  return r !== null && expected.length === PROOF_BYTES && crypto.timingSafeEqual(r, expected);
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const only = (o: Obj, keys: readonly string[]): boolean => Object.keys(o).every((k) => keys.includes(k)) && keys.every((k) => k in o);

/** The client's hello, checked: exactly `{type:'hello', protocol, nonce}`. Its nonce, or null. */
export function checkAuthHello(raw: unknown, protocol: number): Buffer | null {
  if (!isObj(raw) || raw.type !== 'hello' || raw.protocol !== protocol || !only(raw, ['type', 'protocol', 'nonce'])) return null;
  return hexBytes(raw.nonce, NONCE_BYTES);
}

/** Main's challenge, checked by the client: exactly `{type:'challenge', nonce, proof}`, the proof right. Main's nonce, or null. */
export function checkChallenge(raw: unknown, key: Buffer, clientNonce: Buffer): Buffer | null {
  if (!isObj(raw) || raw.type !== 'challenge' || !only(raw, ['type', 'nonce', 'proof'])) return null;
  const sn = hexBytes(raw.nonce, NONCE_BYTES);
  if (!sn) return null;
  return proofMatches(raw.proof, serverProof(key, clientNonce, sn)) ? sn : null;
}

/** The client's proof, checked by main: exactly `{type:'proof', proof}`, the proof right. */
export function checkClientProof(raw: unknown, key: Buffer, serverNonce: Buffer, clientNonce: Buffer): boolean {
  if (!isObj(raw) || raw.type !== 'proof' || !only(raw, ['type', 'proof'])) return false;
  return proofMatches(raw.proof, clientProof(key, serverNonce, clientNonce));
}

/**
 * Failed handshakes, counted over the last minute: at `AUTH_MAX_FAILURES` main stops answering
 * (each new connection closed at once, nothing said) until a minute has passed.
 */
export class AuthLimiter {
  readonly #times: number[] = [];
  #until = 0;
  readonly #max: number;
  readonly #window: number;

  constructor(max = AUTH_MAX_FAILURES, windowMs = AUTH_WINDOW_MS) {
    this.#max = max;
    this.#window = windowMs;
  }

  /** Whether main is not answering now. */
  locked(now = Date.now()): boolean {
    return now < this.#until;
  }

  /** One failure; true if it starts a pause (to be logged). */
  fail(now = Date.now()): boolean {
    while (this.#times.length > 0 && this.#times[0]! <= now - this.#window) this.#times.shift();
    this.#times.push(now);
    if (this.#times.length >= this.#max && !this.locked(now)) {
      this.#until = now + this.#window;
      this.#times.length = 0;
      return true;
    }
    return false;
  }
}
