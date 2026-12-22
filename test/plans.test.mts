// Free and paid: seats against SIGNUP_LIMIT (the real Registry), and a number's object trimming, reporting and
// alerting (the real WhatsAppStore), both over node:sqlite in place of a Durable Object's storage.
import { DatabaseSync } from 'node:sqlite';
const { Registry } = await import('../src/registry.ts');
const { WhatsAppStore } = await import('../src/whatsapp-do.ts');
const { createAccount } = await import('../src/vault.ts');
const { WHALE_MESSAGES } = await import('../src/limits.ts');
const { setExtension } = await import('../src/extension.ts');
// a deployment that sells a plan (see extension.ts); the open-source server alone offers none
setExtension({ paidPlan: () => ({ price: '$12 a month', hint: 'To upgrade, call the `upgrade` tool.' }) });

function makeSql() {
  const db = new DatabaseSync(':memory:');
  const fromDb = (rows: any[]) => rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, v instanceof Uint8Array ? v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength) : v])));
  const toDb = (args: any[]) => args.map((a) => (a instanceof ArrayBuffer ? new Uint8Array(a) : a));
  const cursor = (rows: any[], written = 0) => ({ toArray: () => rows, one: () => rows[0], rowsWritten: written, [Symbol.iterator]: () => rows[Symbol.iterator]() });
  const sql: any = {
    exec(q: string, ...args: any[]) {
      if (args.length === 0 && q.trim().split(';').filter((x) => x.trim()).length > 1) { db.exec(q); return cursor([]); }
      const stmt = db.prepare(q);
      if (/^\s*(select|with|pragma)/i.test(q)) return cursor(fromDb(stmt.all(...toDb(args)) as any[]));
      return cursor([], Number(stmt.run(...toDb(args)).changes));
    },
    get databaseSize() { return 4096; },
  };
  return { db, sql };
}
const ctxOf = (sql: any, pending: Promise<unknown>[] = []) => ({
  storage: { sql, transactionSync: (fn: () => unknown) => fn(), deleteAll: async () => {}, setAlarm: async () => {}, deleteAlarm: async () => {} },
  id: { toString: () => 'object-1' },
  waitUntil: (p: Promise<unknown>) => pending.push(p),
  blockConcurrencyWhile: (fn: () => unknown) => fn(),
});

let failed = 0;
const check = (name: string, ok: boolean, detail?: unknown) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ' -> ' + JSON.stringify(detail)}`); if (!ok) failed++; };

// ---------- seats: paid accounts don't count against SIGNUP_LIMIT ----------
{
  const reg: any = new Registry(ctxOf(makeSql().sql) as any, {});
  check('free signups fill the limit', reg.claim(2).ok && reg.claim(2, 'free-b').ok && !reg.claim(2, 'free-c').ok);
  reg.setPaid('payer', 1); // an existing account starts paying: its one seat leaves the free count
  check('a paying account frees its seat', reg.freeCount() === 1 && reg.count() === 2 && reg.paidSeats() === 1, { free: reg.freeCount(), taken: reg.count() });
  check('so a free signup fits again', reg.claim(2, 'free-c').ok && !reg.claim(2, 'free-d').ok);
  const extra = reg.claim(2, 'payer');
  check('a paid account adds a number even when the free seats are full', extra.ok && reg.paidSeats() === 2 && extra.count === 2, extra);
  check('setPaid writes nothing when nothing changed', reg.setPaid('payer', 2) === 2);
  reg.release(false, 'payer');
  check('removing a paid number gives back a paid seat, not a free one', reg.paidSeats() === 1 && reg.freeCount() === 2);
  reg.setPaid('payer', 0); // stopped paying: its seat counts again
  check('an account that stops paying counts against the limit again', reg.paidSeats() === 0 && reg.freeCount() === 3 && !reg.isPaid('payer'));
  reg.bump('trim', 'messages', 41_203); reg.bump('trim', 'messages', 7); reg.bump('trim', 'accounts');
  const today = reg.stats(1)[0];
  check('trims are counted for the operator', today.trim.messages === 41_210 && today.trim.accounts === 1, today);
}

// ---------- a number's object: trimming, plan, and the whale alert ----------
{
  const pending: Promise<unknown>[] = [];
  const bumps: [string, string, number][] = [];
  const emails: string[] = [];
  const registry = { bump: async (kind: string, key: string, by = 1) => { bumps.push([kind, key, by]); } };
  const env: any = {
    OPEN_SIGNUP: 'true', FREE_MESSAGES: '100',
    REGISTRY: { idFromName: () => 'seats', get: () => registry },
    ALERT_EMAIL: { send: async (m: any) => { emails.push(String(m.raw)); } }, ALERT_FROM: 'alerts@example.com', ALERT_TO: 'op@example.com',
  };
  const { sql, db } = makeSql();
  const wa: any = new WhatsAppStore(ctxOf(sql, pending) as any, env);
  const made = await createAccount('a key from the login service', 1000);
  wa.createAccount(made.record, 'UTC');
  wa.unlock(made.dek.toString('base64'));
  const M = (i: number) => ({ key: { id: `m${i}`, remoteJid: '111@s.whatsapp.net', fromMe: false }, messageTimestamp: 50_000 + i, message: { conversation: `message ${i}` } });

  wa.store.ingestMessages(Array.from({ length: 160 }, (_, i) => M(159 - i))); // newest first, for once
  wa.trim(100);
  const info = wa.linkInfo();
  check('free: trimmed to the newest 100', info.messages === 100 && info.plan === 'free' && info.limits.messages === 100, info);
  check('free: the status says how many were trimmed and from when', info.trimmed?.messages === 60 && info.trimmed?.oldest === 50_060 && info.price === '$12 a month', info.trimmed);
  check('free: the operator counts the account once and the messages', JSON.stringify(bumps) === JSON.stringify([['trim', 'accounts', 1], ['trim', 'messages', 60]]), bumps);
  const found = wa.search({ queries: ['message'], limit: 1 });
  check('free: search says where the history now starts', found.keptFrom === 50_060, found.keptFrom);

  // a later pull of older history the free plan wouldn't keep: skipped and counted, not written then deleted
  wa.store.setFloor(Number(db.prepare(`SELECT v FROM meta WHERE k = 'trim_floor'`).get()!.v));
  wa.store.ingestMessages([M(1), M(2), M(200)]);
  wa.trim(100);
  check('free: older arrivals count as trimmed', wa.linkInfo().trimmed.messages === 63 + 0 && wa.linkInfo().messages === 100, wa.linkInfo());
  check('free: and the account is only counted once', bumps.filter(([k, key]) => k === 'trim' && key === 'accounts').length === 1);

  // linking again re-sends the same old history: it's counted once, not on top of what was counted before
  wa.runSession = () => new Promise(() => {}); // no WhatsApp here
  wa.ctx.storage.setAlarm = async () => {};
  await wa.startPairing();
  wa.store.setFloor(Number(db.prepare(`SELECT v FROM meta WHERE k = 'trim_floor'`).get()!.v)); // 50_061, as a pull would
  wa.store.ingestMessages(Array.from({ length: 63 }, (_, i) => M(i))); // 61 older than what's kept, 2 already stored
  wa.trim(100);
  check('relink: already-trimmed history is counted once', wa.linkInfo().trimmed.messages === 61 && wa.linkInfo().messages === 100 && bumps.filter(([k, key]) => k === 'trim' && key === 'accounts').length === 1, wa.linkInfo().trimmed);
  wa.session = null;

  // paying: no message limit, the floor is lifted, and older history is stored again
  wa.setPlan({ paid: true, until: Date.now() + 30 * 86_400_000, ref: 'sub_123' });
  const paid = wa.linkInfo();
  check('paid: no message limit, and the status says so', paid.plan === 'paid' && paid.limits.messages === 0 && paid.limits.mb === 300, paid);
  check('paid: nothing is trimmed any more', wa.limits().keep === 0 && db.prepare(`SELECT v FROM meta WHERE k = 'trim_floor'`).get() === undefined);
  check('paid: older history is kept when it arrives', wa.store.ingestMessages([M(3)]) === 1);
  check('paid: search no longer says anything was trimmed', wa.search({ queries: ['message'], limit: 1 }).keptFrom === null);
  wa.setPlan({ paid: false, ref: 'sub_123' });
  check('cancelled: free again', wa.linkInfo().plan === 'free' && wa.limits().keep === 100);

  // a whale: past WHALE_MESSAGES counting what was trimmed. One email, counts only, and a log line
  const logs: string[] = [];
  const log = console.log; console.log = (s: string) => logs.push(String(s));
  db.prepare(`UPDATE meta SET v = ? WHERE k = 'trimmed'`).run(JSON.stringify({ messages: WHALE_MESSAGES, at: 1, oldest: 50_060 }));
  wa.watchForWhale();
  wa.watchForWhale();
  console.log = log;
  await Promise.all(pending);
  check('whale: one alert, however often it is checked', emails.length === 1, emails.length);
  check('whale: the alert has counts, never content', emails.length === 1 && /101 stored, 250,000 trimmed, on the free plan/.test(emails[0]) && /250,101-message history/.test(emails[0]) && !/message \d/.test(emails[0]), emails[0]);
  check('whale: logged and counted', logs.some((l) => l.includes('"whale"') && l.includes('"kept":101')) && bumps.some(([k]) => k === 'whale'), logs);

  // an account from before trimming: everything kept for 30 days, said plainly, then trimmed unless it upgrades
  const { sql: gsql, db: gdb } = makeSql();
  const old: any = new WhatsAppStore(ctxOf(gsql) as any, env);
  old.createAccount(made.record, 'UTC');
  gdb.prepare(`DELETE FROM meta WHERE k = 'trim_grace'`).run(); // as an account made by the previous version has no marker
  old.unlock(made.dek.toString('base64'));
  old.store.ingestMessages(Array.from({ length: 160 }, (_, i) => M(i)));
  const t0 = Date.now();
  const until = old.graceUntil();
  check('grandfathered: 30 days from when this code first sees it', until >= t0 + 30 * 86_400_000 && until < t0 + 30 * 86_400_000 + 5_000, until - t0);
  check('grandfathered: the deadline is stored and doesn\'t move', old.graceUntil(t0 + 10 * 86_400_000) === until);
  check('grandfathered: before the deadline nothing is trimmed', old.limits().keep === 0 && (old.trim(old.limits().keep || 0), old.linkInfo().messages === 160));
  const g = old.linkInfo();
  check('grandfathered: status says when it will be trimmed, and to what', g.grace?.until === until && g.grace?.keep === 100 && g.plan === 'free', g.grace);
  const { planLine } = await import('../src/limits.ts');
  const line = planLine(g, g.messages);
  const date = new Date(until).toISOString().slice(0, 10);
  check('grandfathered: the agent hears the date and how to upgrade', line.includes(`trimmed to the newest 100 messages on ${date} unless it upgrades`) && line.includes('call the `upgrade` tool'), line);
  const n1 = old.limitNotice(t0);
  check('grandfathered: the agent hears about the deadline unasked', n1?.kind === 'grace' && n1.until === until && n1.keep === 100 && n1.messages === 160, n1);
  check('grandfathered: but at most once a day', old.limitNotice(t0 + 3_600_000) === null && old.limitNotice(t0 + 86_400_001)?.kind === 'grace');
  gdb.prepare(`UPDATE meta SET v = ? WHERE k = 'trim_grace'`).run(String(Date.now() - 1)); // the 30 days are up
  check('grandfathered: after the deadline the free limit applies', old.limits().keep === 100 && old.linkInfo().grace === null);
  old.trim(old.limits().keep);
  check('grandfathered: and the next pull trims to the newest', old.linkInfo().messages === 100 && old.linkInfo().trimmed.messages === 60);
  const n2 = old.limitNotice(t0 + 3 * 86_400_000);
  check('trimmed: the agent hears how many went, once, with the free size', n2?.kind === 'trimmed' && n2.trimmed === 60 && n2.keep === 100 && old.limitNotice(t0 + 5 * 86_400_000) === null, n2);
  // the same account, had it upgraded in time, keeps everything after the deadline too
  const { sql: psql, db: pdb } = makeSql();
  const up: any = new WhatsAppStore(ctxOf(psql) as any, env);
  up.createAccount(made.record, 'UTC');
  pdb.prepare(`UPDATE meta SET v = ? WHERE k = 'trim_grace'`).run(String(Date.now() - 1));
  up.unlock(made.dek.toString('base64'));
  up.setPlan({ paid: true, until: Date.now() + 86_400_000 });
  check('grandfathered then upgraded: kept whole past the deadline', up.limits().keep === 0 && up.linkInfo().grace === null);
  check('an account made now has no grace period', wa.graceUntil() === null);

  // one person's own copy: no plans, no trimming, no whale alerts
  const own: any = new WhatsAppStore(ctxOf(makeSql().sql) as any, { OWNER_PASSWORD: 'x'.repeat(12) });
  own.createAccount(made.record, 'UTC');
  own.unlock(made.dek.toString('base64'));
  setExtension({});
  check('no extension: no paid plan is offered or mentioned', wa.linkInfo().price === null && wa.linkInfo().hint === null && wa.search({ queries: ['x'], limit: 1 }).price === null);
  setExtension({ paidPlan: () => ({ price: '$12 a month', hint: 'To upgrade, call the `upgrade` tool.' }) });
  check('single user: uncapped and no plan', own.limits().keep === 0 && own.linkInfo().plan === null && own.linkInfo().price === null);
}

console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exit(failed ? 1 : 0);
