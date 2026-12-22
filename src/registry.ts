/**
 * Counts how many accounts exist, so signups can be capped. One object for the whole service, because a
 * counter that two signups can read at once is not a cap. Deleting an account gives its seat back.
 * It also keeps the waitlist: emails of people who wanted in while every seat was taken, and how many accounts
 * were made and deleted each day (counts only, nothing about who), and each account's sign-in email, so the operator
 * can write to people about the service. Emails are kept apart from messages and deleted with the account.
 */
import { DurableObject } from 'cloudflare:workers';

export class Registry extends DurableObject {
  constructor(ctx: DurableObjectState, env: unknown) {
    super(ctx, env as never);
    ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS seats (k TEXT PRIMARY KEY, n INTEGER NOT NULL)`);
    ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS days (day TEXT PRIMARY KEY, joined INTEGER NOT NULL DEFAULT 0, left INTEGER NOT NULL DEFAULT 0)`);
    ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS waitlist (email TEXT PRIMARY KEY, at INTEGER NOT NULL, source TEXT NOT NULL)`);
    ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS emails (user TEXT PRIMARY KEY, email TEXT NOT NULL, at INTEGER NOT NULL) WITHOUT ROWID`);
    ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS feedback (issue INTEGER PRIMARY KEY, user TEXT NOT NULL, at INTEGER NOT NULL)`);
    ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS stats (day TEXT NOT NULL, kind TEXT NOT NULL, key TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (day, kind, key)) WITHOUT ROWID`);
    // paid accounts, and how many seats (numbers) each holds: those seats don't count against SIGNUP_LIMIT
    ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS paid (user TEXT PRIMARY KEY, seats INTEGER NOT NULL) WITHOUT ROWID`);
  }

  // ---------- where visitors come from, and how far signups get (counts per day, nothing about anyone) ----------

  /** Add one (or `by`) to today's count of `kind`/`key`: a visit from a site, a step in signing up, messages trimmed. */
  bump(kind: string, key: string, by = 1) {
    const day = new Date().toISOString().slice(0, 10);
    const n = Number.isFinite(by) ? Math.max(0, Math.floor(by)) : 1;
    this.ctx.storage.sql.exec(`INSERT INTO stats (day, kind, key, n) VALUES (?, ?, ?, ?) ON CONFLICT(day, kind, key) DO UPDATE SET n = n + excluded.n`, day, kind.slice(0, 20), key.slice(0, 64), n);
  }

  /** The counts for the last `days` days, newest first: { day, visit: {site: n}, step: {...}, agent: {...} }. */
  stats(days = 30): Record<string, unknown>[] {
    const since = new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
    const out = new Map<string, Record<string, any>>();
    for (const r of this.ctx.storage.sql.exec<{ day: string; kind: string; key: string; n: number }>(`SELECT day, kind, key, n FROM stats WHERE day >= ? ORDER BY day DESC, n DESC`, since)) {
      const d = out.get(r.day) ?? out.set(r.day, { day: r.day }).get(r.day)!;
      (d[r.kind] ??= {})[r.key] = r.n;
    }
    return [...out.values()];
  }

  count(): number {
    return this.ctx.storage.sql.exec<{ n: number }>(`SELECT n FROM seats WHERE k = 'taken'`).toArray()[0]?.n ?? 0;
  }

  /**
   * Every account ever made, deleted ones included. Counting started 2026-11-21; it began at the seats taken then
   * plus the deletions recorded in `days` (from 2026-11-10), so it misses the few deletions before that.
   */
  signups(): number {
    const sql = this.ctx.storage.sql;
    const row = sql.exec<{ n: number }>(`SELECT n FROM seats WHERE k = 'signups'`).toArray()[0];
    if (row) return row.n;
    const left = sql.exec<{ n: number }>(`SELECT COALESCE(SUM(left), 0) AS n FROM days`).toArray()[0].n;
    const n = this.count() + left;
    sql.exec(`INSERT INTO seats (k, n) VALUES ('signups', ?)`, n);
    return n;
  }

  /** Seats held by paid accounts. */
  paidSeats(): number {
    return this.ctx.storage.sql.exec<{ n: number }>(`SELECT COALESCE(SUM(seats), 0) AS n FROM paid`).toArray()[0].n;
  }

  /** Seats that count against SIGNUP_LIMIT: every seat but the paid ones. */
  freeCount(): number {
    return Math.max(0, this.count() - this.paidSeats());
  }

  /** Is this account paid? */
  isPaid(user: string): boolean {
    return this.ctx.storage.sql.exec(`SELECT 1 FROM paid WHERE user = ?`, user).toArray().length > 0;
  }

  /**
   * An account started or stopped paying. `seats` is how many numbers it holds (0 when it stops). Written only on a
   * change. Returns the seats that now count against the limit.
   */
  setPaid(user: string, seats: number): number {
    const sql = this.ctx.storage.sql;
    const old = sql.exec<{ seats: number }>(`SELECT seats FROM paid WHERE user = ?`, user).toArray()[0]?.seats ?? 0;
    if (seats > 0 && seats !== old) sql.exec(`INSERT OR REPLACE INTO paid (user, seats) VALUES (?, ?)`, user, seats);
    else if (seats <= 0 && old) sql.exec(`DELETE FROM paid WHERE user = ?`, user);
    return this.freeCount();
  }

  /**
   * Take a seat. `limit` 0 means no cap, but the seat is still counted. Only free seats count against the limit;
   * a paid account (`user`) always gets one, and it is counted as paid. `count` is the free seats taken after.
   */
  claim(limit: number, user?: string): { ok: boolean; count: number; signups: number } {
    const n = this.count();
    const paid = user ? this.isPaid(user) : false;
    if (!paid && limit > 0 && this.freeCount() >= limit) return { ok: false, count: this.freeCount(), signups: this.signups() };
    const signups = this.signups() + 1;
    this.ctx.storage.sql.exec(`INSERT OR REPLACE INTO seats (k, n) VALUES ('taken', ?)`, n + 1);
    this.ctx.storage.sql.exec(`INSERT OR REPLACE INTO seats (k, n) VALUES ('signups', ?)`, signups);
    if (paid) this.ctx.storage.sql.exec(`UPDATE paid SET seats = seats + 1 WHERE user = ?`, user);
    this.tally('joined', 1);
    return { ok: true, count: this.freeCount(), signups };
  }

  /**
   * Give a seat back. `undo` is a claim that didn't end in an account, so it shouldn't count as a signup or a leave.
   * `user`: the account whose seat it was, so a paid one's seat comes off its paid count. Returns the free seats taken.
   */
  release(undo = false, user?: string): number {
    const n = Math.max(0, this.count() - 1);
    this.ctx.storage.sql.exec(`INSERT OR REPLACE INTO seats (k, n) VALUES ('taken', ?)`, n);
    if (user && this.isPaid(user)) {
      this.ctx.storage.sql.exec(`UPDATE paid SET seats = seats - 1 WHERE user = ?`, user);
      this.ctx.storage.sql.exec(`DELETE FROM paid WHERE user = ? AND seats <= 0`, user);
    }
    if (undo) {
      this.tally('joined', -1);
      this.ctx.storage.sql.exec(`INSERT OR REPLACE INTO seats (k, n) VALUES ('signups', ?)`, Math.max(0, this.signups() - 1));
    } else this.tally('left', 1);
    return this.freeCount();
  }

  private tally(col: 'joined' | 'left', by: number) {
    const day = new Date().toISOString().slice(0, 10);
    this.ctx.storage.sql.exec(`INSERT INTO days (day, ${col}) VALUES (?, ?) ON CONFLICT(day) DO UPDATE SET ${col} = ${col} + excluded.${col}`, day, by);
  }

  /** Accounts made and deleted per UTC day, newest first. Counting started 2026-11-10; earlier days aren't there. */
  days(limit = 90): { day: string; joined: number; left: number }[] {
    return this.ctx.storage.sql.exec<{ day: string; joined: number; left: number }>(`SELECT day, joined, left FROM days ORDER BY day DESC LIMIT ?`, limit).toArray();
  }

  /** Add someone to the waitlist. `added` is false if they were already on it. `waiting` is the list's length. */
  join(email: string, source: string): { added: boolean; waiting: number } {
    const sql = this.ctx.storage.sql;
    const c = sql.exec(`INSERT OR IGNORE INTO waitlist (email, at, source) VALUES (?, ?, ?)`, email, Date.now(), source);
    c.toArray(); // a cursor counts rows as it is read
    const added = c.rowsWritten > 0;
    return { added, waiting: this.waiting() };
  }

  waiting(): number {
    return this.ctx.storage.sql.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM waitlist`).toArray()[0]?.n ?? 0;
  }

  /** Oldest first, so whoever asked first gets the next seat. */
  waitlist(): { email: string; at: string; source: string }[] {
    return this.ctx.storage.sql.exec<{ email: string; at: number; source: string }>(`SELECT email, at, source FROM waitlist ORDER BY at`)
      .toArray().map((r) => ({ email: r.email, at: new Date(r.at).toISOString(), source: r.source }));
  }

  /** The email an account last signed in with. Written only when it changes, since every write is billed. */
  remember(user: string, email: string) {
    const sql = this.ctx.storage.sql;
    const old = sql.exec<{ email: string }>(`SELECT email FROM emails WHERE user = ?`, user).toArray()[0];
    if (old?.email === email) return;
    sql.exec(`INSERT OR REPLACE INTO emails (user, email, at) VALUES (?, ?, ?)`, user, email, Date.now());
  }

  /** The email on file for an account, or null if it hasn't signed in since emails were kept. */
  email(user: string): string | null {
    return this.ctx.storage.sql.exec<{ email: string }>(`SELECT email FROM emails WHERE user = ?`, user).toArray()[0]?.email ?? null;
  }

  /** An account was deleted: its email goes with it. */
  forget(user: string) {
    this.ctx.storage.sql.exec(`DELETE FROM emails WHERE user = ?`, user);
  }

  /** The same, with the account id each belongs to (for /debug: matching logs to an address). */
  emailsWithUsers(): { user: string; email: string; at: string }[] {
    return this.ctx.storage.sql.exec<{ user: string; email: string; at: number }>(`SELECT user, email, at FROM emails ORDER BY at DESC`)
      .toArray().map((r) => ({ user: r.user, email: r.email, at: new Date(r.at).toISOString() }));
  }

  /** Every stored email, newest first, for the operator. */
  emails(): { email: string; at: string }[] {
    return this.ctx.storage.sql.exec<{ email: string; at: number }>(`SELECT email, at FROM emails ORDER BY at DESC`)
      .toArray().map((r) => ({ email: r.email, at: new Date(r.at).toISOString() }));
  }

  /** Reports this account filed in the last day, to cap them. */
  reportsToday(user: string): number {
    return this.ctx.storage.sql.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM feedback WHERE user = ? AND at > ?`, user, Date.now() - 86_400_000).toArray()[0].n;
  }

  /** Which account filed which issue. The public issue doesn't say; this is how the operator finds the account. */
  noteReport(user: string, issue: number) {
    this.ctx.storage.sql.exec(`INSERT OR REPLACE INTO feedback (issue, user, at) VALUES (?, ?, ?)`, issue, user, Date.now());
  }

  /** Every report, newest first, with the account id (for /debug?u=<id>) and the email on file. */
  reports(): { issue: number; user: string; email: string | null; at: string }[] {
    return this.ctx.storage.sql.exec<{ issue: number; user: string; email: string | null; at: number }>(
      `SELECT f.issue, f.user, e.email, f.at FROM feedback f LEFT JOIN emails e ON e.user = f.user ORDER BY f.at DESC`,
    ).toArray().map((r) => ({ ...r, at: new Date(r.at).toISOString() }));
  }

  /** Take someone off the list, e.g. once they've been let in. */
  unlist(email: string): boolean {
    const c = this.ctx.storage.sql.exec(`DELETE FROM waitlist WHERE email = ?`, email);
    c.toArray();
    return c.rowsWritten > 0;
  }
}
