/**
 * How big an account may get. A copy for one person has no caps unless you set them. On a service for many people:
 *
 *   - A free account keeps the newest FREE_MESSAGES messages (25,000 by default). Past that, the oldest are deleted
 *     to make room, whether the history is being linked or has grown since. Nobody is turned away for size.
 *   - A paid account keeps every message.
 *   - Either way MAX_DB_MB is a safety net on storage: an account past it stops adding new messages and keeps what
 *     it has. Free accounts never get near it; it is there for a paid account with an outsized history.
 *
 * 0 turns a cap off.
 */
import type { AuthEnv } from './auth.js';

export type Mode = 'single' | 'multi' | 'unset';
/** One person (OWNER_PASSWORD), many people (OPEN_SIGNUP), or not set up, in which case nobody can sign in. */
export const serverMode = (env: Pick<AuthEnv, 'OWNER_PASSWORD' | 'OPEN_SIGNUP'>): Mode =>
  env.OWNER_PASSWORD ? 'single' : env.OPEN_SIGNUP === 'true' ? 'multi' : 'unset';

/**
 * `keep`: the most messages kept now, newest first, 0 for all. `bytes`: the storage at which new messages stop, 0 for
 * no cap. `free`: what the free plan keeps, whatever this account's plan, for saying so.
 */
export interface Limits { keep: number; bytes: number; free: number }

export const DEFAULT_FREE_MESSAGES = 25_000;
const DEFAULT_MB = 300;
/** An account this big gets logged and the operator gets one email: a history worth knowing about, paid or not. */
export const WHALE_MESSAGES = 250_000;

/**
 * Accounts that already existed when trimming arrived keep everything for this long after their object first runs
 * the new code, then are trimmed like any free account unless they've upgraded. Accounts made since never get it.
 */
export const GRANDFATHER_MS = 30 * 86_400_000;

const num = (v: string | undefined, fallback: number) => {
  if (v === undefined || v === '') return fallback;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallback;
};

/**
 * Where an account stands with paying, as whatever sells the plan last told us (an extension, see extension.ts, or the
 * operator by hand). Without a paid plan on offer, an operator can still mark an account paid to lift its limit. Kept on each of the account's objects
 * in the clear: it says nothing about the person's messages, and it has to be read before there is a key.
 * `until` is when the paid-for period ends (ms); `ref` is the provider's subscription id and `customer` its customer id.
 */
export interface Plan { paid: boolean; until?: number; ref?: string; customer?: string; /** cancelled: stays paid until `until`, then stops */ ends?: boolean }

/** Days of grace after a period ends, so a renewal that lands a little late doesn't trim anyone's history. */
export const PAID_GRACE_MS = 3 * 86_400_000;

/** Is this account paid up right now? A plan with no end date is paid until told otherwise. */
export const isPaid = (plan: Plan | null | undefined, now = Date.now()): boolean =>
  Boolean(plan?.paid && (plan.until === undefined || now < plan.until + PAID_GRACE_MS));

/**
 * The limits for an account on this plan. `graceUntil` (ms): an account from before trimming keeps everything until
 * then (see GRANDFATHER_MS).
 */
export function limitsOf(env: Pick<AuthEnv, 'OWNER_PASSWORD' | 'OPEN_SIGNUP' | 'FREE_MESSAGES' | 'MAX_DB_MB'>, plan?: Plan | null, now = Date.now(), graceUntil?: number | null): Limits {
  const many = serverMode(env) === 'multi';
  const free = many ? num(env.FREE_MESSAGES, DEFAULT_FREE_MESSAGES) : 0;
  const keep = isPaid(plan, now) || (graceUntil && now < graceUntil) ? 0 : free;
  return { keep, free, bytes: num(env.MAX_DB_MB, many ? DEFAULT_MB : 0) * 1024 * 1024 };
}

/**
 * What to do about an account of this size: trim its oldest messages, or (past the storage cap) stop adding to it.
 * Trimming comes first, since it also frees storage.
 */
export function verdict(now: { messages: number; bytes: number }, lim: Limits): 'trim' | 'pause' | null {
  if (lim.keep > 0 && now.messages > lim.keep) return 'trim';
  if (lim.bytes > 0 && now.bytes > lim.bytes) return 'pause';
  return null;
}

/** What a number's status says about its size, plan and trimming (see WhatsAppStore.standing). */
export interface Standing {
  plan: 'free' | 'paid' | null;
  /** The paid plan on offer, if any: what it costs, and how an agent upgrades. */
  price: string | null;
  hint?: string | null;
  limits: { messages: number; mb: number };
  trimmed: { messages: number; at: number; oldest: number } | null;
  /** An account from before trimming, over the free size: kept whole until `until` (ms), then cut to `keep`. */
  grace?: { until: number; keep: number } | null;
}

const day = (s: number) => new Date(s * 1000).toISOString().slice(0, 10);


/** Something about this number's size the agent should hear once in a while, unasked (see WhatsAppStore.limitNotice). */
export type LimitNotice =
  | { kind: 'grace'; until: number; keep: number; messages: number }
  | { kind: 'trimmed'; trimmed: number; oldest: number; keep: number };

/** The notice as a line for the top of a tool's answer. `plan`: the paid plan on offer, if any (see extension.ts). */
export function limitNoticeText(n: LimitNotice, plan: { price: string; hint: string } | null): string {
  const offer = plan ? ` The paid plan (${plan.price}) keeps every message. ${plan.hint} Mention this to the owner.` : '';
  if (n.kind === 'grace') return `(Heads up: this number has ${n.messages.toLocaleString('en-US')} messages, more than the free plan keeps. On ${day(n.until / 1000)} its history will be trimmed to the newest ${n.keep.toLocaleString('en-US')} unless it upgrades.${offer})`;
  return `(Heads up: this number is on the free plan, which keeps its newest ${n.keep.toLocaleString('en-US')} messages. ${n.trimmed.toLocaleString('en-US')} older ones have been trimmed so far; nothing from before ${day(n.oldest)} is stored.${offer})`;
}

/**
 * One plain paragraph about how much this number keeps, for the agent: the free plan's size, what was trimmed and
 * from when, and what the paid plan does. Empty when there is no cap (one person's own copy).
 */
export function planLine(s: Standing, messages: number): string {
  if (s.plan === 'paid') return 'Paid plan: every message is kept.';
  const how = s.price && s.hint ? ` ${s.hint}` : '';
  if (s.grace) {
    return `Free plan. This account was made before the free plan's limit began, so all ${messages.toLocaleString('en-US')} messages are kept for now, but its history will be trimmed to the newest ${s.grace.keep.toLocaleString('en-US')} messages on ${day(s.grace.until / 1000)} unless it upgrades to the paid plan${s.price ? ` (${s.price})` : ''}, which keeps every message.${how}`;
  }
  if (!s.limits?.messages) return '';
  const keep = s.limits.messages.toLocaleString('en-US');
  const parts = [`Free plan: this number keeps its newest ${keep} messages (${messages.toLocaleString('en-US')} stored now).`];
  if (s.trimmed?.messages) parts.push(`${s.trimmed.messages.toLocaleString('en-US')} older messages were trimmed to stay within that, so nothing from before ${day(s.trimmed.oldest)} is here.`);
  if (s.price) parts.push(`The paid plan (${s.price}) keeps every message${s.trimmed?.messages ? '; linking the phone again after upgrading brings back the older history WhatsApp still has' : ''}.${how}`);
  return parts.join(' ');
}
