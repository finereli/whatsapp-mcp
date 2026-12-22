/**
 * Who someone is, and how their data key travels with them.
 *
 * This server is for one person: set the OWNER_PASSWORD secret and there is one account, named "owner". The first
 * sign-in with OWNER_PASSWORD creates it; after that the account's own password is what counts (it starts out the
 * same). The password is what unlocks the data (see vault.ts). Without OWNER_PASSWORD nobody can sign in, unless a
 * deployment's extension signs people in its own way (see extension.ts).
 *
 * A sign-in produces the data key, and the key is carried from there inside tokens: the OAuth grant for agents, and
 * a session for the browser. Both keep it encrypted under the token itself, so this server stores nothing that can
 * open a user's data on its own.
 */
import { createAccount, newToken, openAccount, tokenId, unwrapForToken, wrapForToken } from './vault.js';
import type { AccountRecord } from './vault.js';
import type { WhatsAppStore } from './whatsapp-do.js';
import { ext } from './extension.js';

export interface AuthEnv {
  OAUTH_KV: KVNamespace;
  WA: DurableObjectNamespace<WhatsAppStore>;
  OWNER_PASSWORD?: string;
  /** Email alerts to the operator (see notify.ts). */
  ALERT_EMAIL?: SendEmail;
  ALERT_TO?: string;
  ALERT_FROM?: string;
  /** IANA zone for the single user's timestamps. Defaults to the zone of the browser that first signed in. */
  TIMEZONE?: string;
}

export interface Identity { userId: string; dek: Buffer }

const enc = new TextEncoder();
const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
const randomId = () => hex(crypto.getRandomValues(new Uint8Array(16)).buffer);

/** Constant-time string comparison (hash both sides first so lengths don't leak). */
export async function sameSecret(a: string, b: string) {
  const [x, y] = await Promise.all([crypto.subtle.digest('SHA-256', enc.encode(a)), crypto.subtle.digest('SHA-256', enc.encode(b))]);
  return (crypto.subtle as any).timingSafeEqual(x, y) as boolean;
}

/** One person with a password, rather than an extension that signs people in its own way. */
export const isSingleUser = (env: AuthEnv) => Boolean(env.OWNER_PASSWORD) && !ext().signsIn;
/** Can anyone sign in at all? */
export const isSetUp = (env: AuthEnv) => Boolean(env.OWNER_PASSWORD) || Boolean(ext().signsIn);
export const NOT_SET_UP = 'This server has no sign-in configured. Its owner needs to set the OWNER_PASSWORD secret.';
export const MIN_PASSWORD = 12;

/** The one account's Durable Object is named "owner". */
export const OWNER = 'owner';

export const accountStub = (env: AuthEnv, userId: string) => env.WA.get(env.WA.idFromName(userId));

/**
 * One of a person's WhatsApp numbers. The main one (slot 1) is the account's own object, as it always was; each
 * extra number gets its own object, made with a copy of the main account record, so the same key opens it.
 */
export const numberStub = (env: AuthEnv, userId: string, slot = 1) => accountStub(env, slot === 1 ? userId : `${userId}#${slot}`);

export async function unlockedNumber(env: AuthEnv, who: Identity | { userId: string; dek: string }, slot = 1) {
  const stub = numberStub(env, who.userId, slot);
  await stub.unlock(typeof who.dek === 'string' ? who.dek : who.dek.toString('base64'));
  return stub;
}

export async function unlockedStub(env: AuthEnv, who: Identity | { userId: string; dek: string }) {
  const stub = accountStub(env, who.userId);
  await stub.unlock(typeof who.dek === 'string' ? who.dek : who.dek.toString('base64'));
  return stub;
}

// ---------- sign-in steps that wait on a page ----------

/** Park what we need after sign-in, and return the URL that starts it. */
export async function startSignIn(env: AuthEnv, origin: string, pending: { oauth?: unknown }): Promise<string> {
  const id = randomId();
  await env.OAUTH_KV.put(`pending:${id}`, JSON.stringify(pending), { expirationTtl: 3600 });
  return `${origin}/login?p=${id}`;
}

export async function peekPending(env: AuthEnv, id: string): Promise<{ oauth?: any } | null> {
  const raw = await env.OAUTH_KV.get(`pending:${id}`);
  return raw ? JSON.parse(raw) : null;
}
export async function takePending(env: AuthEnv, id: string) {
  const p = await peekPending(env, id);
  if (p) await env.OAUTH_KV.delete(`pending:${id}`);
  return p;
}

// ---------- the single user's password ----------

export type Attempt = { ok: true; who: Identity } | { ok: false; error: string; status: number };
const fail = (error: string, status = 401): Attempt => ({ ok: false, error, status });

let decoy: AccountRecord | null = null;

/** Check the single user's password, creating the account on its first sign-in. */
export async function signIn(env: AuthEnv, form: { password: string }, timezone: string): Promise<Attempt> {
  const { password } = form;
  if (!env.OWNER_PASSWORD) return fail(NOT_SET_UP, 503);
  const userId = OWNER;
  const stub = accountStub(env, userId);

  const { record, retryAfter } = await stub.account();
  if (retryAfter > 0) return fail(`Too many wrong passwords. Try again in ${Math.ceil(retryAfter / 1000)} seconds.`, 429);

  if (!record) {
    if (env.OWNER_PASSWORD!.length >= MIN_PASSWORD && (await sameSecret(password, env.OWNER_PASSWORD!))) {
      const made = await createAccount(password);
      if (await stub.createAccount(made.record, env.TIMEZONE ?? timezone)) return { ok: true, who: { userId, dek: made.dek } };
      return signIn(env, form, timezone); // lost a race with another first sign-in; it exists now
    }
    // Spend the same time as a real check, so a missing account isn't distinguishable from a wrong password.
    decoy ??= (await createAccount('decoy')).record;
    await openAccount(password, decoy);
    await stub.noteLogin(false);
    return fail('Wrong password.');
  }

  const dek = await openAccount(password, record);
  await stub.noteLogin(Boolean(dek));
  return dek ? { ok: true, who: { userId, dek } } : fail('Wrong password.');
}

// ---------- sessions: a token that carries the key ----------

const SESSION_KEY = 'sess:';

/** File the identity under a fresh token. The token is the only thing that can open the stored copy of the key. */
export async function mintSession(env: AuthEnv, who: Identity, ttlSeconds: number): Promise<string> {
  const { token, id } = newToken();
  await env.OAUTH_KV.put(SESSION_KEY + id, JSON.stringify({ u: who.userId, k: wrapForToken(token, who.dek) }), { expirationTtl: Math.max(60, ttlSeconds) });
  return token;
}

export async function readSession(env: AuthEnv, token: string | undefined): Promise<Identity | null> {
  if (!token) return null;
  const raw = await env.OAUTH_KV.get(SESSION_KEY + tokenId(token));
  if (!raw) return null;
  const { u, k } = JSON.parse(raw) as { u: string; k: string };
  const dek = unwrapForToken(token, k);
  return dek ? { userId: u, dek } : null;
}

// ---------- links to one file ----------

const MEDIA_KEY = 'media:';
export const MEDIA_LINK_SECONDS = 10 * 60;

/**
 * A link that downloads one message's file for a few minutes and opens nothing else: no dashboard, no other file.
 * It carries the key the same way a session does, wrapped under the token, since the file is fetched and decrypted on
 * request.
 */
export async function mintMediaLink(env: AuthEnv, who: Identity, chat: string, id: string, slot = 1): Promise<string> {
  const { token, id: tid } = newToken();
  await env.OAUTH_KV.put(MEDIA_KEY + tid, JSON.stringify({ u: who.userId, k: wrapForToken(token, who.dek), c: chat, i: id, n: slot }), { expirationTtl: MEDIA_LINK_SECONDS });
  return token;
}

export async function readMediaLink(env: AuthEnv, token: string): Promise<{ who: Identity; chat: string; id: string; slot: number } | null> {
  const raw = await env.OAUTH_KV.get(MEDIA_KEY + tokenId(token));
  if (!raw) return null;
  const { u, k, c, i, n } = JSON.parse(raw) as { u: string; k: string; c: string; i: string; n?: number };
  const dek = unwrapForToken(token, k);
  return dek ? { who: { userId: u, dek }, chat: c, id: i, slot: n ?? 1 } : null;
}

// ---------- the browser ----------

export const SESSION_COOKIE = 'wa_session';
export const COOKIE_SECONDS = 14 * 86_400;
export const PAGE_SECONDS = 30 * 60;

export const sessionCookie = (value: string, maxAge: number) =>
  `${SESSION_COOKIE}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`;
