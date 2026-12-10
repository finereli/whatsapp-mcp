import { createHmac } from 'node:crypto';

/** Node timers have .unref()/.ref(); workerd's return plain numbers. Libraries inside Baileys call unref(). */
type TimerFn = (...args: any[]) => number;

/** Intervals currently running. Baileys starts several per socket and never stops them, so the object never goes idle. */
export const liveIntervals = new Set<number>();

const wrap = (name: 'setTimeout' | 'setInterval') => {
  const orig = (globalThis[name] as unknown as TimerFn).bind(globalThis);
  (globalThis as any)[name] = (...args: any[]) => {
    const id = orig(...args);
    if (name === 'setInterval') liveIntervals.add(id);
    const t: any = new Number(id);
    t.unref = () => t;
    t.ref = () => t;
    t.hasRef = () => true;
    return t;
  };
};
const wrapClear = (name: 'clearTimeout' | 'clearInterval') => {
  const orig = (globalThis[name] as unknown as (id?: number) => void).bind(globalThis);
  (globalThis as any)[name] = (t?: unknown) => {
    if (t != null) liveIntervals.delete(Number(t));
    orig(t == null ? undefined : Number(t));
  };
};
wrap('setTimeout');
wrap('setInterval');
wrapClear('clearTimeout');
wrapClear('clearInterval');

/**
 * Workers refuse PBKDF2 above 100,000 iterations, and WhatsApp's phone-number pairing needs exactly 131,072 (Baileys'
 * derivePairingCodeKey, through crypto.subtle). Above the cap, compute standard PBKDF2 here with HMAC instead: same
 * result, slower, and only for that call. Everything else goes to the native implementation.
 */

const PBKDF2_CAP = 100_000;
const hashes: Record<string, string> = { 'SHA-1': 'sha1', 'SHA-256': 'sha256', 'SHA-384': 'sha384', 'SHA-512': 'sha512' };
const algName = (a: any) => String(typeof a === 'string' ? a : a?.name ?? '').toUpperCase();
const bytes = (d: any) => (d instanceof ArrayBuffer ? new Uint8Array(d) : new Uint8Array(d.buffer, d.byteOffset, d.byteLength)).slice();

/** RFC 8018 PBKDF2 with HMAC. */
export function pbkdf2(password: Uint8Array, salt: Uint8Array, iterations: number, hash: string, bits: number): ArrayBuffer {
  const h = hashes[hash.toUpperCase()];
  if (!h) throw new Error(`PBKDF2: unsupported hash ${hash}`);
  const out = new Uint8Array(bits / 8);
  for (let block = 1, pos = 0; pos < out.length; block++) {
    const index = new Uint8Array([block >>> 24, (block >>> 16) & 255, (block >>> 8) & 255, block & 255]);
    let u = createHmac(h, password).update(salt).update(index).digest();
    const t = Uint8Array.from(u);
    for (let i = 1; i < iterations; i++) {
      u = createHmac(h, password).update(u).digest();
      for (let k = 0; k < t.length; k++) t[k] ^= u[k];
    }
    out.set(t.subarray(0, Math.min(t.length, out.length - pos)), pos);
    pos += t.length;
  }
  return out.buffer;
}

const subtle = (globalThis as any).crypto?.subtle;
if (subtle) {
  const rawKeys = new WeakMap<object, Uint8Array>();
  const importKey = subtle.importKey.bind(subtle);
  const deriveBits = subtle.deriveBits.bind(subtle);
  subtle.importKey = async (format: string, data: any, alg: any, extractable: boolean, usages: string[]) => {
    const key = await importKey(format, data, alg, extractable, usages);
    if (format === 'raw' && algName(alg) === 'PBKDF2') rawKeys.set(key, bytes(data));
    return key;
  };
  subtle.deriveBits = async (alg: any, key: any, length: number) => {
    const raw = rawKeys.get(key);
    if (raw && algName(alg) === 'PBKDF2' && alg.iterations > PBKDF2_CAP) {
      return pbkdf2(raw, bytes(alg.salt), alg.iterations, typeof alg.hash === 'string' ? alg.hash : alg.hash.name, length);
    }
    return deriveBits(alg, key, length);
  };
}
