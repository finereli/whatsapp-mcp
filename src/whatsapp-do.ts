/**
 * WhatsAppStore - the paired WhatsApp session and message store, one per user.
 *
 * Everything the user owns is sealed with their data key, which this object only ever holds in memory:
 * the Worker passes it to unlock() at the start of each request and it is gone when the object is evicted.
 * Only a few things need no key: the account record (a wrapped key, useless without the password), login
 * throttling, and flags like "is a phone linked".
 *
 * Pull model: nothing stays connected. pull() opens a Baileys socket, lets
 * WhatsApp deliver whatever it queued for this linked device since we last
 * connected, writes it to SQLite, and hangs up. Pairing is the same session
 * with the QR exposed and a longer leash, so the first full history sync lands.
 */
import { WriteTally, countingSql } from './write-tally.js';
import { NOTICE } from './notice.js';
import { liveIntervals } from './polyfills.js';
import { DurableObject } from 'cloudflare:workers';
import { makeWASocket, DisconnectReason, proto } from '@whiskeysockets/baileys';
import type { WASocket } from '@whiskeysockets/baileys';
import qrcode from 'qrcode-generator';
import { sqliteAuthState } from './auth-state.js';
import { Store, hasSchema, initSchema, isLeftover, isLegacy, migrateLegacy } from './store.js';
import type { MediaKind, MediaRef } from './store.js';
import { downloadMedia } from './media.js';
import { MAX_AUDIO_BYTES, transcribe } from './transcribe.js';
import { Vault } from './vault.js';
import { GRANDFATHER_MS, WHALE_MESSAGES, isPaid, limitsOf, serverMode, verdict, type LimitNotice, type Plan } from './limits.js';
import { paidPlan } from './extension.js';
import { notify } from './notify.js';
import { VERSION_REFUSED, useLiveVersion, waVersion } from './wa-version.js';
import { FAILURE_HINT, RETRY_MS, pullFailed, type PullFailure } from './pull-outcome.js';
import { contactText, xHandle } from './ui.js';
import type { AccountRecord } from './vault.js';
import type { Env } from './index.js';

type Phase = 'idle' | 'connecting' | 'qr' | 'syncing';
/** `running`: the pull is still going in the background; `added` is what arrived so far. */
export interface SessionResult { reason: string; added: number; ms: number; failed: boolean; running?: boolean }

const PAIR_MAX_MS = 10 * 60_000;
const PAIR_ABANDON_MS = 3 * 60_000;
/** A pull keeps going in the background this long, held open by the alarm, so a big backlog lands in one go. */
const PULL_MAX_MS = 3 * 60_000;
/** A message this close to now means the backlog is in and what's arriving is live, so a pull can end. */
const CAUGHT_UP_S = 60;
/** After that, wait this long for the rest of the same burst, then end. */
const CAUGHT_UP_GRACE_MS = 3_000;
/** This many messages that wouldn't decrypt in one pull means the encryption sessions are broken: tell the agent. */
const UNDECRYPTABLE_WARN = 10;
/** Digits and WhatsApp ids out of a log line: pairing logs say what happened, never whose number. */
const redact = (s: string) => s.replace(/[\w.+-]*@(s\.whatsapp\.net|lid|g\.us)/g, '<jid>').replace(/\+?\d[\d\s-]{5,}\d/g, '<n>');
/** How long a caller waits for a pull before getting an answer and a note that it's still running. */
const ANSWER_MS = 20_000;
/** How long a caller waits on a pull someone else already started. */
const JOIN_MS = 2_000;
const REUPLOAD_WAIT_MS = 30_000;
/** Largest file get_media hands back. Bigger ones would swamp an agent's context anyway. */
export const MEDIA_MAX_BYTES = 10 * 1024 * 1024;
/** A download link carries no file through the conversation, so it can take bigger ones; the object holds the file twice while decrypting it. */
export const LINK_MAX_BYTES = 25 * 1024 * 1024;

const show = (x: unknown): string =>
  x instanceof Error ? `${x.name}: ${x.message}` : typeof x === 'string' ? x : JSON.stringify(x, (_k, v) => (v instanceof Error ? `${v.name}: ${v.message}` : v));

const silent = (sink?: (level: string, args: unknown[]) => void) => {
  const l: any = {
    level: 'warn',
    child: () => l,
    trace() {}, debug() {}, info() {},
    warn: (...a: unknown[]) => sink?.('warn', a),
    error: (...a: unknown[]) => sink?.('error', a),
  };
  return l;
};

const LOCK_AFTER = 5;
const MAX_LOCK_MS = 60 * 60_000;
const b64 = (b: ArrayBuffer) => Buffer.from(b).toString('base64');

/** Messages trimmed from a free account so far, when it last happened, and the oldest timestamp kept (seconds). */
interface Trimmed { messages: number; at: number; oldest: number }

interface Unlocked { dek: string; vault: Vault; auth: ReturnType<typeof sqliteAuthState>; store: Store }

/** A number's label: short, one line, no markup. */
const cleanLabel = (s: string) => String(s ?? '').replace(/[<>"'`\u0000-\u001f]/g, '').trim().slice(0, 40);

export class WhatsAppStore extends DurableObject<Env> {
  private unlocked: Unlocked | null = null;
  private get auth() { return this.keyed().auth; }
  private get store() { return this.keyed().store; }
  private keyed(): Unlocked {
    if (!this.unlocked) throw new Error('locked');
    return this.unlocked;
  }
  private session: Promise<SessionResult> | null = null;
  private phase: Phase = 'idle';
  private qr: string | null = null;
  private pairingCode: string | null = null;
  private lastPoll = 0;
  private sessionAdded = 0;
  private historyProgress: number | null = null;
  private events: string[] = [];

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // Signing in asks every new person's object whether they have an account. Creating tables to answer that
    // would leave storage behind for everyone, including people turned away because the service is full.
    // So tables are made when an account is, and an empty leftover from before that is erased.
    const sql = ctx.storage.sql;
    if (isLeftover(sql)) ctx.blockConcurrencyWhile(() => ctx.storage.deleteAll());
    else if (hasSchema(sql)) initSchema(sql, (fn) => ctx.storage.transactionSync(fn));
  }

  // ---------- accounts and keys (no key needed) ----------

  /** The stored account, and how long a login must wait if there have been too many wrong passwords. */
  account(): { record: AccountRecord | null; retryAfter: number } {
    const sql = this.ctx.storage.sql;
    if (!hasSchema(sql)) return { record: null, retryAfter: 0 };
    const row = sql.exec<{ v: string }>(`SELECT v FROM account WHERE k = 'record'`).toArray()[0];
    const until = Number(this.meta('locked_until') ?? 0);
    return { record: row ? JSON.parse(row.v) : null, retryAfter: Math.max(0, until - Date.now()) };
  }

  /** Create the account. False if there already is one, so two signups for the same login can't both win. */
  createAccount(record: AccountRecord, timezone: string): boolean {
    const sql = this.ctx.storage.sql;
    initSchema(sql);
    if (sql.exec(`SELECT 1 FROM account WHERE k = 'record'`).toArray().length) return false;
    sql.exec(`INSERT INTO account (k, v) VALUES ('record', ?)`, JSON.stringify(record));
    this.setMeta('tz', timezone);
    this.setMeta('trim_grace', '0'); // made since trimming arrived: no grace period (see graceUntil)
    return true;
  }

  /** Slow down password guessing: five wrong passwords in a row, then longer and longer waits. */
  noteLogin(ok: boolean) {
    // a wrong password before there is an account: no tables yet (see the constructor), and nothing to lock
    if (!hasSchema(this.ctx.storage.sql)) return;
    if (ok) { this.setMeta('fails', '0'); this.setMeta('locked_until', '0'); return; }
    const fails = Number(this.meta('fails') ?? 0) + 1;
    this.setMeta('fails', String(fails));
    if (fails >= LOCK_AFTER) this.setMeta('locked_until', String(Date.now() + Math.min(MAX_LOCK_MS, 30_000 * 2 ** (fails - LOCK_AFTER))));
  }

  /** Swap in a new password wrapping for the same key. */
  replaceAccount(record: AccountRecord) {
    this.ctx.storage.sql.exec(`UPDATE account SET v = ? WHERE k = 'record'`, JSON.stringify(record));
  }

  timezone(): string { return this.meta('tz') ?? 'UTC'; }

  // ---------- more than one WhatsApp number (kept on the account's main object) ----------
  // The list holds slots and labels only, in the clear: deleting an account has to find every number without a key,
  // and a label like "Work" isn't private. Each extra number is its own object (see numberStub in auth.ts).

  /** This account's numbers, main first. An account that never added one has just the main number. */
  numbers(): { slot: number; label: string }[] {
    const raw = this.meta('numbers');
    const list = raw ? (JSON.parse(raw) as { slot: number; label: string }[]) : [];
    return list.length ? list : [{ slot: 1, label: 'Main' }];
  }
  /** Reserve the next free slot for another number. Null if the account already has `max`. */
  addNumber(label: string, max: number): number | null {
    const list = this.numbers();
    if (list.length >= max) return null;
    let slot = 2;
    while (list.some((n) => n.slot === slot)) slot++;
    list.push({ slot, label: cleanLabel(label) || `Number ${slot}` });
    this.setMeta('numbers', JSON.stringify(list));
    return slot;
  }
  labelNumber(slot: number, label: string): boolean {
    const list = this.numbers();
    const n = list.find((x) => x.slot === slot);
    if (!n || !cleanLabel(label)) return false;
    n.label = cleanLabel(label);
    this.setMeta('numbers', JSON.stringify(list));
    return true;
  }
  dropNumber(slot: number) {
    if (slot === 1) return;
    this.setMeta('numbers', JSON.stringify(this.numbers().filter((n) => n.slot !== slot)));
  }

  /** The operator's current notice, once per account (see notice.ts); null if there is none or it was shown. */
  /** The operator's current notice if this account hasn't had it yet (see notice.ts). Marking it is separate, below. */
  pendingNotice(now = Date.now()): { text: string; skipIfEmail: boolean } | null {
    if (!NOTICE.text || now > NOTICE.until || this.meta('notice') === NOTICE.id) return null;
    const created = this.account().record?.created ?? 0;
    if (!created || created >= NOTICE.accountsBefore) return null;
    return { text: NOTICE.text, skipIfEmail: Boolean((NOTICE as { skipIfEmail?: boolean }).skipIfEmail) };
  }
  /** This account has had the current notice, shown or skipped. */
  markNotice() { this.setMeta('notice', NOTICE.id); }
  /** A step in this number's life, for the operator's funnel (/debug?u=stats). Counts, never who. */
  private milestone(step: string, kind = 'step', by = 1) {
    if (!this.env.REGISTRY || this.env.OWNER_PASSWORD) return; // only the hosted service keeps stats
    this.ctx.waitUntil(this.env.REGISTRY.get(this.env.REGISTRY.idFromName('seats')).bump(kind, step, by).catch(() => {}));
  }

  // ---------- the plan: free or paid (no key needed) ----------

  /** What the payment provider last said about this account. Every number of an account holds its own copy. */
  plan(): Plan | null {
    if (!hasSchema(this.ctx.storage.sql)) return null;
    const v = this.meta('plan');
    return v ? (JSON.parse(v) as Plan) : null;
  }

  /** Record a change of plan. Paying lifts the message limit from the next pull on; stopping brings trimming back. */
  setPlan(plan: Plan | null) {
    if (!hasSchema(this.ctx.storage.sql)) return;
    if (plan) this.setMeta('plan', JSON.stringify(plan));
    else this.ctx.storage.sql.exec(`DELETE FROM meta WHERE k = 'plan'`);
    if (isPaid(plan)) this.ctx.storage.sql.exec(`DELETE FROM meta WHERE k = 'trim_floor'`);
    this.unlocked?.store.setFloor(null); // set again from the limits when the next pull starts
  }

  /**
   * When an account from before trimming stops keeping everything (ms), or null. Such an account has no marker from
   * createAccount, so the first time this code sees it, it gets GRANDFATHER_MS from then, stored so it never moves.
   */
  graceUntil(now = Date.now()): number | null {
    if (serverMode(this.env) !== 'multi' || !hasSchema(this.ctx.storage.sql)) return null;
    let v = this.meta('trim_grace');
    if (v === null) { v = String(now + GRANDFATHER_MS); this.setMeta('trim_grace', v); }
    return Number(v) || null;
  }

  /** The limits in force for this account now. */
  private limits() { return limitsOf(this.env, this.plan(), Date.now(), this.graceUntil()); }
  /** The first tool call an agent makes on this number. True once, then false. */
  firstCall(): boolean {
    if (this.meta('first_call')) return false;
    this.setMeta('first_call', '1');
    if (this.meta('ever_linked')) this.milestone('first_tool_call'); // numbers linked before counting began don't count
    return true;
  }

  /** The pairing log of the running session, if it is a pairing. */
  private trail: ((step: string, extra?: Record<string, unknown>) => void) | null = null;

  /** Messages the last pull couldn't decrypt, when there were enough to mean the encryption sessions are broken. */
  undecryptable(): { n: number; at: number } | null {
    const v = this.meta('undecryptable');
    return v ? JSON.parse(v) : null;
  }

  /** Is a phone linked? Remembered in the clear because it is asked before there is a key. */
  isPaired(): boolean { return this.meta('paired') === '1'; }

  /** In the clear, no key needed. Protected so a deployment's subclass (see extension.ts) can keep its own flags. */
  protected meta(k: string): string | null {
    return this.ctx.storage.sql.exec<{ v: string }>(`SELECT v FROM meta WHERE k = ?`, k).toArray()[0]?.v ?? null;
  }
  protected setMeta(k: string, v: string) {
    this.ctx.storage.sql.exec(`INSERT OR REPLACE INTO meta (k, v) VALUES (?, ?)`, k, v);
  }

  /**
   * Hand this object the user's data key (base64) for the rest of this request and the session it may start.
   * The first call after an upgrade from the plaintext release encrypts what was stored. A wrong key is refused.
   */
  unlock(dek: string) {
    if (this.unlocked?.dek === dek) return;
    const sql = this.ctx.storage.sql;
    if (!hasSchema(sql)) throw new Error('no account');
    const tx = <T>(fn: () => T) => this.ctx.storage.transactionSync(fn);
    const vault = Vault.fromBase64(dek);
    if (isLegacy(sql)) migrateLegacy(sql, vault, tx);
    const canary = this.meta('canary');
    if (canary) {
      try { vault.open(Buffer.from(canary, 'base64'), 'canary'); } catch { throw new Error('wrong key'); }
    } else {
      this.setMeta('canary', b64(vault.seal('ok', 'canary')));
    }
    // told on every unlock and every creds save; only a change is worth a write
    // the store and keys write through a counter, so each pull can log what it wrote (see write-tally.ts)
    const counted = countingSql(sql, this.writes);
    const auth = sqliteAuthState(counted, vault, (paired) => {
      const v = paired ? '1' : '0';
      if (paired && this.meta('paired') !== '1') { // a phone just linked (or relinked), not an old link reloading
        this.milestone(this.meta('ever_linked') ? 'relink' : 'link');
        this.setMeta('ever_linked', '1');
      }
      if (this.meta('paired') !== v) this.setMeta('paired', v);
    }, this.writes);
    this.unlocked = { dek, vault, auth, store: new Store(counted, tx, vault, this.writes) };
  }

  private writes = new WriteTally();

  private note(msg: string) {
    this.events.push(`${new Date().toISOString().slice(11, 19)} ${msg}`);
    if (this.events.length > 80) this.events.shift();
  }

  // ---------- RPC for the Worker ----------

  /** Everything the pairing page needs, and a heartbeat that keeps the pairing session alive. */
  pairStatus() {
    this.lastPoll = Date.now();
    let qrSvg: string | null = null;
    if (this.qr) {
      const q = qrcode(0, 'M');
      q.addData(this.qr);
      q.make();
      qrSvg = q.createSvgTag({ cellSize: 6, margin: 2, scalable: true });
    }
    return {
      paired: this.auth.isPaired(),
      phase: this.phase,
      running: Boolean(this.session),
      progress: this.historyProgress,
      unnamed: this.session ? 0 : this.store.unnamedCount(), // counting names is wasted work while history is still arriving
      qrSvg,
      pairingCode: this.pairingCode,
      ...this.standing(),
      ...this.store.counts(),
    };
  }

  /** Begin (or continue) a pairing session. Runs in the alarm so it outlives this request. */
  async startPairing() {
    this.lastPoll = Date.now();
    this.ctx.storage.sql.exec(`DELETE FROM meta WHERE k IN ('rejected', 'full')`);
    // a new link sends the history again, older messages included: count what this link trims, not the same ones twice
    const trimmed = this.meta('trimmed');
    if (trimmed && !this.session) this.setMeta('trimmed', JSON.stringify({ ...(JSON.parse(trimmed) as Trimmed), messages: 0 }));
    if (!this.session) {
      this.session = this.runSession({ pairing: true, maxMs: PAIR_MAX_MS, idleMs: 8_000 })
        .finally(() => { this.session = null; });
      await this.ctx.storage.setAlarm(Date.now() + 50);
    }
  }

  /**
   * A code to type into WhatsApp instead of scanning. WhatsApp only takes the request once it would show a QR code,
   * so wait for one (the socket may also restart once on the way). One retry if the connection drops mid-request.
   */
  async requestPairingCode(phone: string) {
    const digits = phone.replace(/\D/g, '');
    if (digits.length < 8 || digits.length > 15) throw new Error('That number looks too short or too long. Include the country code.');
    await this.startPairing();
    const ready = async () => {
      for (let i = 0; i < 80 && !(this.sock && this.qr); i++) await new Promise((r) => setTimeout(r, 250));
      if (!this.sock || !this.qr) throw new Error('WhatsApp did not answer in time. Try again in a minute.');
      return this.sock;
    };
    // a code request that failed earlier leaves its number behind as the account's identity, and then the socket
    // tries to log in as that number instead of offering a fresh pairing, so start from clean credentials
    if (!this.auth.isPaired() && this.auth.state.creds.me) { this.trail?.('reset_previous_code'); this.resetPairing(); }
    for (let attempt = 0; ; attempt++) {
      try {
        this.pairingCode = await (await ready()).requestPairingCode(digits);
        this.note('pairing code issued');
        this.trail?.('code_issued', { attempt });
        return this.pairingCode;
      } catch (e: any) {
        this.note(`pairing code failed: ${e?.message}`);
        this.trail?.('code_failed', { attempt, why: redact(String(e?.message ?? '')).slice(0, 120) });
        if (!this.auth.isPaired()) this.resetPairing();
        if (attempt >= 1) throw e;
      }
    }
  }

  /** Forget a half-finished pairing and reconnect with fresh credentials, so WhatsApp offers a new QR. */
  private resetPairing() {
    this.auth.clear();
    this.pairingCode = null;
    this.qr = null;
    try { this.sock?.end(undefined); } catch {} // the session reconnects with the cleared credentials
  }

  async alarm() {
    await this.session?.catch(() => {}); // holding the alarm open keeps the DO alive while the session runs
  }

  /** Unlink this device on WhatsApp's side (so it vanishes from the phone's list), then forget the session. Messages stay. */
  async logout() {
    if (this.auth.isPaired()) {
      try {
        await this.unlinkOnServer();
      } catch (e: any) {
        this.note(`server-side unlink failed: ${e?.message}; remove the device in WhatsApp > Linked Devices`);
      }
    }
    this.auth.clear();
    this.ctx.storage.sql.exec(`DELETE FROM meta WHERE k IN ('last_pull', 'pull_failed')`);
  }

  private async unlinkOnServer() {
    try {
      await this.unlinkOnce();
    } catch (e) {
      if ((e as any)?.code !== VERSION_REFUSED || !(await useLiveVersion())) throw e;
      await this.unlinkOnce();
    }
  }

  private async unlinkOnce() {
    const sock = makeWASocket({ ...waVersion(), auth: this.auth.state, logger: silent(), markOnlineOnConnect: false, getMessage: async () => undefined });
    try {
      await new Promise<void>((resolve, reject) => {
        const t = setTimeout(() => reject(new Error('timed out connecting')), 20_000);
        sock.ev.on('connection.update', (u) => {
          if (u.connection === 'open') { clearTimeout(t); resolve(); }
          if (u.connection === 'close') { clearTimeout(t); reject(Object.assign(new Error('closed before open'), { code: (u.lastDisconnect?.error as any)?.output?.statusCode })); }
        });
      });
      await sock.logout();
    } finally {
      try { sock.end(undefined); } catch {}
    }
  }

  /** Unlink from WhatsApp and erase everything this person has here: messages, names, keys, the account itself. */
  async destroy() {
    try { await this.logout(); } catch {}
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
    this.unlocked = null; // a later sign-up on this login makes fresh tables in createAccount
  }

  /** The linked phone's own number, like +14155550123. Null until a phone is linked. */
  private phone(): string | null {
    const id = this.auth.isPaired() ? this.auth.state.creds.me?.id : undefined;
    return id ? '+' + id.split(/[:@]/)[0] : null;
  }

  /** One number's card on the person's page: linked or not, which phone, how much is stored, and any import underway. */
  cardInfo() {
    return {
      paired: this.auth.isPaired(), phone: this.phone(), running: Boolean(this.session), progress: this.historyProgress,
      lastPull: this.lastPull(), failure: this.lastFailure(), ...this.standing(), ...this.store.counts(),
    };
  }

  linkInfo() {
    return { paired: this.auth.isPaired(), phone: this.phone(), lastPull: this.lastPull(), failure: this.lastFailure(), undecryptable: this.undecryptable(), unnamed: this.store.unnamedCount(), ...this.standing(), ...this.store.counts() };
  }

  lastPull(): number {
    return Number(this.store.getMeta('last_pull') ?? 0);
  }

  /** The last pull, if it failed. A pull that works clears it. */
  private lastFailure(): PullFailure | null {
    const v = this.meta('pull_failed');
    return v ? JSON.parse(v) : null;
  }

  /** Where this account stands against the size limits, for the pages and the agent to explain. */
  private standing() {
    const lim = this.limits();
    const rejected = this.meta('rejected');
    const trimmed = this.meta('trimmed');
    const many = serverMode(this.env) === 'multi';
    return {
      // turned away for size by an earlier version, before trimming; cleared when the phone is linked again
      rejected: rejected ? (JSON.parse(rejected) as { messages: number; at: number }) : null,
      full: this.meta('full') === '1',
      /** `messages`: how many a free account keeps (0: all of them). */
      limits: { messages: lim.keep, free: lim.free, mb: Math.round(lim.bytes / 1024 / 1024) },
      /** Older messages deleted (or never stored) to keep a free account to its size: how many, and the oldest kept. */
      trimmed: trimmed ? (JSON.parse(trimmed) as Trimmed) : null,
      grace: this.graceShown(lim),
      plan: (many ? (isPaid(this.plan()) ? 'paid' : 'free') : null) as 'free' | 'paid' | null,
      /** The paid plan on offer, if any (see extension.ts): what it costs, and how an agent upgrades. */
      price: paidPlan(this.env)?.price ?? null,
      hint: paidPlan(this.env)?.hint ?? null,
      contact: xHandle(this.env.CONTACT_X) ?? null,
    };
  }

  /**
   * Something about this number's size the agent should pass on, unasked: a grace period running out, or messages
   * trimmed since it last heard. At most once a day, so it's news, not noise.
   */
  limitNotice(now = Date.now()): LimitNotice | null {
    if (serverMode(this.env) !== 'multi' || isPaid(this.plan())) return null;
    const seen = JSON.parse(this.meta('limit_notice') ?? '{"at":0,"trimmed":0}') as { at: number; trimmed: number };
    if (now - seen.at < 86_400_000) return null;
    const lim = this.limits();
    const grace = this.graceShown(lim);
    const trimmed = JSON.parse(this.meta('trimmed') ?? 'null') as Trimmed | null;
    let n: LimitNotice | null = null;
    if (grace) n = { kind: 'grace', until: grace.until, keep: grace.keep, messages: this.store.counts().messages };
    else if (trimmed && trimmed.messages > seen.trimmed) n = { kind: 'trimmed', trimmed: trimmed.messages, oldest: trimmed.oldest, keep: lim.free };
    if (n) this.setMeta('limit_notice', JSON.stringify({ at: now, trimmed: trimmed?.messages ?? 0 }));
    return n;
  }

  /** An account in its grace period that is bigger than the free plan: when it will be trimmed, and to what. */
  private graceShown(lim: { keep: number; free: number }): { until: number; keep: number } | null {
    const until = this.graceUntil();
    if (!until || Date.now() >= until || lim.keep || !lim.free || isPaid(this.plan())) return null;
    return this.store.counts().messages > lim.free ? { until, keep: lim.free } : null;
  }

  private size() {
    return { messages: this.store.counts().messages, bytes: this.ctx.storage.sql.databaseSize ?? 0 };
  }

  /**
   * Keep a free account to its size: delete the oldest messages past the limit, then turn away anything older than
   * what's left as it arrives, which would only be deleted again. Counted for the operator (accounts and messages).
   */
  private trim(keep: number) {
    const store = this.store;
    const { deleted, floor } = store.trimTo(keep);
    const skipped = store.takeSkipped();
    if (floor !== null) { store.setFloor(floor); this.setMeta('trim_floor', String(floor)); }
    if (!deleted && !skipped) return;
    const before = this.meta('trimmed');
    const prev: Trimmed | null = before ? JSON.parse(before) : null;
    const now: Trimmed = { messages: (prev?.messages ?? 0) + deleted + skipped, at: Date.now(), oldest: floor ?? prev?.oldest ?? 0 };
    this.setMeta('trimmed', JSON.stringify(now));
    this.note(`trimmed ${deleted} stored and ${skipped} arriving messages older than ${new Date(now.oldest * 1000).toISOString().slice(0, 10)}`);
    if (!prev) this.milestone('accounts', 'trim');
    this.milestone('messages', 'trim', deleted + skipped);
  }

  /**
   * A history past WHALE_MESSAGES (kept plus trimmed): log it and email the operator, once per number. Counts only.
   */
  private watchForWhale() {
    if (serverMode(this.env) !== 'multi' || this.meta('whale')) return;
    const kept = this.store.counts().messages;
    const trimmed = (JSON.parse(this.meta('trimmed') ?? 'null') as Trimmed | null)?.messages ?? 0;
    if (kept + trimmed <= WHALE_MESSAGES) return;
    this.setMeta('whale', String(Date.now()));
    const plan = isPaid(this.plan()) ? 'paid' : 'free';
    const id = this.ctx.id.toString();
    console.log(JSON.stringify({ whale: { object: id, kept, trimmed, plan } }));
    this.milestone('accounts', 'whale');
    this.ctx.waitUntil(notify(this.env, `whatsapp-mcp: a ${(kept + trimmed).toLocaleString('en-US')}-message history`,
      `One number's history passed ${WHALE_MESSAGES.toLocaleString('en-US')} messages: ${kept.toLocaleString('en-US')} stored, ${trimmed.toLocaleString('en-US')} trimmed, on the ${plan} plan.\n\nObject: ${id}`));
  }

  /** Pull anything new from WhatsApp. Safe to call concurrently; callers share one session. */
  async pull(): Promise<SessionResult> {
    if (!this.auth.isPaired()) throw new Error('not paired');
    if (this.meta('full') === '1') {
      // an account that was full may have room now, if the operator raised the limit or messages were removed
      if (verdict(this.size(), this.limits()) === 'pause') {
        throw new Error(`This account has reached the storage limit for this service, so new messages aren't being added.${contactText(this.env.CONTACT_X)}`);
      }
      this.ctx.storage.sql.exec(`DELETE FROM meta WHERE k = 'full'`);
    }
    if (!this.session) {
      this.session = this.runSession({ pairing: false, maxMs: PULL_MAX_MS, idleMs: 4_000 })
        .finally(() => { this.session = null; });
      await this.ctx.storage.setAlarm(Date.now() + 50); // the alarm waits on the session, so it outlives this request
    }
    return this.session;
  }

  /**
   * Pull, but answer within `waitMs` (less if a pull was already running). A pull that isn't done by then carries on
   * in the background and the answer says so, with what has arrived so far.
   */
  async pullFor(waitMs = ANSWER_MS, joinMs = JOIN_MS): Promise<SessionResult> {
    const joining = Boolean(this.session);
    const started = Date.now();
    const session = this.pull();
    const timeout = new Promise<null>((r) => setTimeout(() => r(null), joining ? Math.min(waitMs, joinMs) : waitMs));
    const done = await Promise.race([session, timeout]);
    return done ?? { reason: 'still_running', added: this.sessionAdded, ms: Date.now() - started, failed: false, running: true };
  }

  /** Pull if the store is older than maxAgeMs. Returns null if it was fresh enough. */
  /** `waitMs`: how long to wait for the pull, including one already running, before answering anyway. */
  async pullIfStale(maxAgeMs: number, waitMs?: number): Promise<SessionResult | null> {
    if (Date.now() - this.lastPull() < maxAgeMs) return null;
    const f = this.lastFailure();
    if (f && !this.session && Date.now() - f.at < RETRY_MS) throw new Error(`${f.reason}. ${FAILURE_HINT}`);
    const r = waitMs ? await this.pullFor(waitMs, waitMs) : await this.pullFor();
    if (r.failed) throw new Error(`${r.reason}. ${FAILURE_HINT}`);
    return r;
  }

  /** What is safe to show without a key: the state of the session and its log. Never message content. */
  debug() {
    const one = (q: string) => this.ctx.storage.sql.exec<{ n: number }>(q).toArray()[0].n;
    return {
      phase: this.phase, paired: this.isPaired(), unlocked: Boolean(this.unlocked), lastPull: Number(this.meta('last_pull') ?? 0),
      messages: one(`SELECT COUNT(*) n FROM messages`), plan: this.plan(), trimmed: JSON.parse(this.meta('trimmed') ?? 'null'), events: this.events,
    };
  }

  // ---------- queries (all read-only) ----------

  listChats(query: string | undefined, limit: number) { return this.store.listChats(query, limit); }
  resolveChat(ref: string) { return this.store.resolveChat(ref); }
  getMessages(o: Parameters<Store['getMessages']>[0]) { return this.store.getMessages(o); }
  /** Search, and say where a free account's history now starts if older messages were trimmed (seconds; null if none). */
  search(o: Parameters<Store['search']>[0]) {
    const t = this.meta('trimmed');
    const trimmed = t && !isPaid(this.plan()) ? (JSON.parse(t) as Trimmed) : null;
    const offer = paidPlan(this.env);
    return { ...this.store.search(o), keptFrom: trimmed?.oldest ?? null, price: offer?.price ?? null, hint: offer?.hint ?? null };
  }
  counts() { return this.store.counts(); }
  unnamedChats(limit: number) { return this.store.unnamedChats(limit); }
  unanswered(o: Parameters<Store['unanswered']>[0]) { return this.store.unanswered(o); }
  whatsNew(o: Parameters<Store['whatsNew']>[0]) { return this.store.whatsNew(o); }
  setNames(rows: { jid: string; name: string }[]) { return this.store.setCustomNames(rows); }

  // ---------- media ----------

  /**
   * Download one message's file. WhatsApp keeps a file on its servers for a few weeks; after that the phone is
   * asked to upload it again, which needs the phone online and still holding it. The bytes are returned, never kept.
   */
  /** What a message's file is, from what was stored with the message: no download. */
  mediaInfo(chat: string, id: string): { ok: true; kind: MediaKind; mime: string; name?: string; size?: number } | { ok: false; error: string } {
    const m = this.store.media(chat, id);
    if (!m) return { ok: false, error: 'there is no message with that id in that chat' };
    if (!m.ref) return { ok: false, error: 'that message has no file this server can fetch' };
    return { ok: true, kind: m.ref.k, mime: m.ref.mime ?? 'application/octet-stream', ...(m.ref.name ? { name: m.ref.name } : {}), ...(m.ref.len ? { size: m.ref.len } : {}) };
  }

  /** The file itself, for a download link: raw bytes rather than base64, up to LINK_MAX_BYTES. */
  async fetchMediaFile(chat: string, id: string): Promise<
    { ok: true; kind: MediaKind; mime: string; name?: string; bytes: Uint8Array; size: number } | { ok: false; error: string }
  > {
    const got = await this.mediaBytes(chat, id, LINK_MAX_BYTES);
    if (!got.ok) return got;
    const { ref, bytes } = got;
    return { ok: true, kind: ref.k, mime: ref.mime ?? 'application/octet-stream', ...(ref.name ? { name: ref.name } : {}), bytes, size: bytes.length };
  }

  async fetchMedia(chat: string, id: string): Promise<
    { ok: true; kind: MediaKind; mime: string; name?: string; data: string; size: number; reuploaded: boolean } | { ok: false; error: string }
  > {
    const got = await this.mediaBytes(chat, id);
    if (!got.ok) return got;
    const { ref, bytes, reuploaded } = got;
    return {
      ok: true, kind: ref.k, mime: ref.mime ?? 'application/octet-stream', ...(ref.name ? { name: ref.name } : {}),
      data: Buffer.from(bytes).toString('base64'), size: bytes.length, reuploaded,
    };
  }

  private async mediaBytes(chat: string, id: string, maxBytes = MEDIA_MAX_BYTES): Promise<{ ok: true; ref: MediaRef; bytes: Uint8Array; reuploaded: boolean } | { ok: false; error: string }> {
    const m = this.store.media(chat, id);
    if (!m) return { ok: false, error: 'there is no message with that id in that chat' };
    const ref = m.ref;
    if (!ref) return { ok: false, error: 'that message has no file this server can fetch. Files from before this server kept download keys come back after a relink (stored messages are kept)' };
    let got = await downloadMedia(ref, maxBytes);
    if (got.ok) return { ok: true, ref, bytes: got.bytes, reuploaded: false };
    if (!got.expired) return { ok: false, error: got.error };
    const why = got.error;
    try {
      const loc = await this.reupload(id, ref);
      this.store.setMediaLocation(chat, id, loc);
      got = await downloadMedia({ ...ref, ...loc }, maxBytes);
    } catch (e: any) {
      this.note(`media re-upload: ${e?.message}`);
      return { ok: false, error: `${why}, and asking the phone to upload it again failed (${e?.message}). The phone has to be online and still have the file` };
    }
    return got.ok ? { ok: true, ref, bytes: got.bytes, reuploaded: true } : { ok: false, error: got.error };
  }

  /**
   * Voice notes to text, kept with each message so a note is transcribed once and search finds its words after.
   * One result per id, in order.
   */
  async transcribeAudio(chat: string, ids: string[]): Promise<{ id: string; ok: boolean; text: string }[]> {
    const ai = this.env.AI;
    if (!ai) return ids.map((id) => ({ id, ok: false, text: 'transcription is not set up on this server' }));
    const one = async (id: string): Promise<{ id: string; ok: boolean; text: string }> => {
      const m = this.store.media(chat, id);
      if (m?.transcript) return { id, ok: true, text: m.transcript };
      if (m?.ref && m.ref.k !== 'audio') return { id, ok: false, text: `that is ${m.ref.k === 'image' ? 'an' : 'a'} ${m.ref.k}, not a voice note` };
      const got = await this.mediaBytes(chat, id, MAX_AUDIO_BYTES);
      if (!got.ok) return { id, ok: false, text: got.error };
      try {
        const text = (await transcribe(ai, got.bytes, { mime: got.ref.mime, model: this.env.TRANSCRIBE_MODEL })) || '[no speech]';
        this.store.setTranscript(chat, id, text);
        return { id, ok: true, text };
      } catch (e: any) {
        this.note(`transcribe: ${e?.message}`.slice(0, 300));
        return { id, ok: false, text: `transcription failed (${e?.message ?? 'unknown error'})` };
      }
    };
    // a note takes a few seconds, so four at a time keeps a full batch inside an agent's patience
    const out: { id: string; ok: boolean; text: string }[] = new Array(ids.length);
    let next = 0;
    const worker = async () => { for (let i = next++; i < ids.length; i = next++) out[i] = await one(ids[i]); };
    await Promise.all(Array.from({ length: Math.min(4, ids.length) }, worker));
    return out;
  }

  /** Ask the phone to put an expired file back on WhatsApp's servers. */
  private async reupload(id: string, ref: MediaRef): Promise<{ path?: string; url?: string }> {
    const field = `${ref.k}Message`;
    const content = { mediaKey: Buffer.from(ref.key, 'base64'), directPath: ref.path, url: ref.url, mimetype: ref.mime };
    const message = { key: { ...ref.rk, id }, message: { [field]: content } };
    return this.withSocket(async (sock) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('the phone did not answer')), REUPLOAD_WAIT_MS); });
      try {
        const updated: any = await Promise.race([sock.updateMediaMessage(message as any), timeout]);
        const c = updated?.message?.[field] ?? content;
        return { path: c.directPath ?? undefined, url: c.url ?? undefined };
      } finally {
        clearTimeout(timer);
      }
    });
  }

  /** Run fn on an open socket, starting a pull if none is running, and keeping the session from ending meanwhile. */
  private async withSocket<T>(fn: (sock: WASocket) => Promise<T>): Promise<T> {
    if (!this.auth.isPaired()) throw new Error('WhatsApp is not linked');
    this.holds++;
    try {
      if (!this.session) void this.pull().catch(() => {});
      for (let i = 0; i < 80 && !(this.sock && this.phase === 'syncing'); i++) await new Promise((r) => setTimeout(r, 250));
      if (!this.sock || this.phase !== 'syncing') throw new Error('could not connect to WhatsApp');
      return await fn(this.sock);
    } finally {
      this.holds--;
    }
  }

  // ---------- the session ----------

  private sock: WASocket | null = null;
  /** Callers waiting on the open socket (a media re-upload). A session doesn't end for being idle while any wait. */
  private holds = 0;

  private runSession(opts: { pairing: boolean; maxMs: number; idleMs: number }): Promise<SessionResult> {
    const started = Date.now();
    const intervalsBefore = new Set(liveIntervals);
    this.sessionAdded = 0;
    this.historyProgress = null;
    this.writes.take(); // count this session only
    this.phase = 'connecting';
    this.qr = null;
    this.pairingCode = null;

    return new Promise<SessionResult>((resolve) => {
      let done = false;
      let lastActivity = Date.now();
      let backlogDelivered = false;
      let restarts = 0;
      let opened = false;
      let triedLive = false;
      let caughtUpAt = 0;
      let backlogAt = 0;
      let undecryptable = 0;
      let qrs = 0;
      const touch = () => { lastActivity = Date.now(); };
      /** Linking by phone code sometimes fails on WhatsApp's side with no reason given: log each step, numbers removed. */
      const trail = (step: string, extra: Record<string, unknown> = {}) => {
        if (opts.pairing) console.log(JSON.stringify({ pairing: { step, s: Math.round((Date.now() - started) / 1000), code: Boolean(this.pairingCode), ...extra } }));
      };
      this.trail = trail;
      const limits = this.limits();
      // a grace period that has run out, or a plan that lapsed, trims now rather than at the next message
      if (limits.keep) this.trim(limits.keep);
      // a free account already at its size turns away what's older than what it keeps (see trim)
      const floor = Number(this.meta('trim_floor') ?? NaN);
      this.store.setFloor(limits.keep && Number.isFinite(floor) && this.store.counts().messages >= limits.keep ? floor : null);
      this.store.takeSkipped();

      /** After each batch of messages: trim a free account to its size, or stop one past the storage cap. */
      const guard = async () => {
        if (done) return;
        const now = () => ({ messages: this.store.counts().messages, bytes: this.ctx.storage.sql.databaseSize ?? 0 });
        if (limits.keep) this.trim(limits.keep); // cheap when there's nothing to do: one read of chat_stats
        this.watchForWhale();
        if (verdict(now(), limits) !== 'pause') return;
        this.note(`over the storage limit (${now().messages} messages): pause`);
        await finish('full');
        this.setMeta('full', '1');
      };

      const finish = async (reason: string) => {
        if (done) return;
        done = true;
        clearInterval(timer);
        try { this.sock?.end(undefined); } catch {}
        this.sock = null;
        // stop the timers Baileys leaked, so the object can go idle and pick up new code
        for (const id of [...liveIntervals]) if (!intervalsBefore.has(id)) clearInterval(id);
        this.phase = 'idle';
        this.qr = null;
        this.pairingCode = null;
        const failed = pullFailed(reason, opened);
        if (this.auth.isPaired() && reason !== 'logged_out') {
          if (failed) this.setMeta('pull_failed', JSON.stringify({ reason, at: Date.now() } satisfies PullFailure));
          else {
            this.store.setMeta('last_pull', String(Date.now()));
            if (this.lastFailure()) this.ctx.storage.sql.exec(`DELETE FROM meta WHERE k = 'pull_failed'`);
          }
        }
        if (opened && !opts.pairing) {
          if (undecryptable >= UNDECRYPTABLE_WARN) this.setMeta('undecryptable', JSON.stringify({ n: undecryptable, at: Date.now() }));
          else if (!undecryptable && this.meta('undecryptable')) this.ctx.storage.sql.exec(`DELETE FROM meta WHERE k = 'undecryptable'`);
        }
        trail('end', { reason });
        this.trail = null;
        this.note(`session end: ${reason}, +${this.sessionAdded} messages`);
        console.log(JSON.stringify({ pull: { reason, pairing: opts.pairing, ms: Date.now() - started, added: this.sessionAdded, undecryptable, writes: this.writes.take() } }));
        resolve({ reason, added: this.sessionAdded, ms: Date.now() - started, failed });
      };

      const connect = () => {
        try { open(); } catch (e: any) { this.note(`connect error: ${e?.stack ?? e}`.slice(0, 600)); void finish('error'); }
      };
      const open = () => {
        const sock = makeWASocket({
          ...waVersion(),
          auth: this.auth.state,
          logger: silent((lvl, a) => {
            const line = `${lvl}: ${a.map(show).join(' ').slice(0, 300)}`;
            this.note(line);
            trail('log', { line: redact(line) });
          }),
          syncFullHistory: true,
          // no custom `browser`: WhatsApp lists this as "Google Chrome (Mac OS)", but a name of our own (tried
          // Dec 2026) made linking by phone code fail, and that is the only way to link from a phone alone
          markOnlineOnConnect: false, // stay invisible so the phone keeps notifying
          generateHighQualityLinkPreview: false,
          getMessage: async () => undefined,
        });
        this.sock = sock;

        sock.ev.process(async (ev) => {
          if (ev['messaging-history.set'] || ev['messages.upsert']) touch();
          try {
            if (ev['creds.update']) await this.auth.saveCreds();

            if (ev['connection.update']) {
              const u = ev['connection.update'];
              if (u.qr) { this.qr = u.qr; this.phase = 'qr'; this.note('qr'); if (++qrs <= 2 || this.pairingCode) trail('qr', { n: qrs }); }
              if (u.isNewLogin) trail('new_login');
              if (u.receivedPendingNotifications) { backlogDelivered = true; backlogAt = Date.now(); this.note('backlog delivered'); }
              if (u.connection === 'open') {
                trail('open', { paired: this.auth.isPaired() });
                this.qr = null;
                this.phase = 'syncing';
                opened = true;
                this.note('open');
                // group names only come from an explicit fetch
                sock.groupFetchAllParticipating()
                  .then((g) => this.store.upsertChatNames(Object.values(g)))
                  .catch((e) => this.note(`groups: ${e?.message}`));
              }
              if (u.connection === 'close') {
                const code = (u.lastDisconnect?.error as any)?.output?.statusCode;
                this.note(`close ${code}`);
                trail('close', { status: code ?? null, why: redact(String((u.lastDisconnect?.error as any)?.message ?? '')).slice(0, 120), paired: this.auth.isPaired() });
                if (code === DisconnectReason.loggedOut) {
                  this.auth.clear();
                  await finish('logged_out');
                } else if (code === DisconnectReason.connectionReplaced) {
                  await finish('replaced');
                } else if (code === VERSION_REFUSED) {
                  // reconnecting with the same version gets the same answer
                  this.sock = null;
                  const switched = !triedLive && (await useLiveVersion());
                  triedLive = true;
                  if (switched && !done) { this.note(`version refused, trying ${waVersion().version?.join('.')}`); connect(); }
                  else await finish(`closed_${code}`);
                } else if (!done && restarts++ < 8) {
                  // 515 restartRequired follows every successful pairing; reconnect with the new creds
                  this.sock = null;
                  connect();
                } else {
                  await finish(`closed_${code}`);
                }
              }
            }

            if (ev['messaging-history.set']) {
              const h = ev['messaging-history.set'];
              for (const m of h.lidPnMappings ?? []) this.store.addAlias(m.lid, m.pn);
              this.store.upsertContacts(h.contacts ?? []);
              this.store.upsertChatNames(h.chats ?? []);
              this.sessionAdded += this.store.ingestMessages(h.messages ?? []);
              if (typeof h.progress === 'number') this.historyProgress = h.progress;
              this.note(`history chunk: ${h.messages?.length ?? 0} msgs, progress ${h.progress ?? '-'}`);
            }
            if (ev['messages.upsert']) {
              const msgs = ev['messages.upsert'].messages;
              this.sessionAdded += this.store.ingestMessages(msgs);
              const nowS = Date.now() / 1000;
              for (const m of msgs) {
                // a broken session ("Bad MAC"); not the ad messages that arrive unencrypted by design
                if (m.messageStubType === proto.WebMessageInfo.StubType.CIPHERTEXT) { if (m.messageStubParameters?.[0] !== 'Message absent from node') undecryptable++; }
                // WhatsApp hands over the backlog oldest first, so a message from the last minute means we're at now
                else if (!caughtUpAt && Number(m.messageTimestamp ?? 0) >= nowS - CAUGHT_UP_S) { caughtUpAt = Date.now(); this.note('caught up'); }
              }
            }
            if (ev['messaging-history.set'] || ev['messages.upsert']) await guard();
            if (ev['lid-mapping.update']) this.store.addAlias(ev['lid-mapping.update'].lid, ev['lid-mapping.update'].pn);
            if (ev['contacts.upsert']) this.store.upsertContacts(ev['contacts.upsert']);
            if (ev['contacts.update']) this.store.upsertContacts(ev['contacts.update'] as any);
            if (ev['chats.upsert']) this.store.upsertChatNames(ev['chats.upsert']);
            if (ev['chats.update']) this.store.upsertChatNames(ev['chats.update'] as any);
            if (ev['groups.upsert']) this.store.upsertChatNames(ev['groups.upsert']);
            if (ev['groups.update']) this.store.upsertChatNames(ev['groups.update'] as any);
          } catch (e: any) {
            this.note(`handler error: ${e?.message}`);
          }
        });
      };

      const timer = setInterval(() => {
        const now = Date.now();
        if (now - started > opts.maxMs) return void finish('max_time');
        const paired = this.auth.isPaired();
        if (opts.pairing && !paired && now - this.lastPoll > PAIR_ABANDON_MS) return void finish('abandoned');
        if (!paired) return; // waiting on a scan
        if (this.holds) return;
        // a first link waits for WhatsApp's own "100%"; a plain pull just waits for quiet
        const historyDone = !opts.pairing || this.historyProgress === 100;
        if (backlogDelivered && historyDone && now - lastActivity > opts.idleMs) return void finish('idle');
        // a busy number never goes quiet for idleMs, so a pull would run to maxMs for a trickle of live messages
        if (!opts.pairing && backlogDelivered && caughtUpAt && now - Math.max(caughtUpAt, backlogAt) > CAUGHT_UP_GRACE_MS) void finish('caught_up');
      }, 1000);

      connect();
    });
  }
}
