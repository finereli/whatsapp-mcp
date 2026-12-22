// Runs the real Store against node:sqlite (a stand-in for the Durable Object's SqlStorage).
import { DatabaseSync } from 'node:sqlite';
import { initSchema, isLegacy, matches, migrateLegacy, parseQuery, Store } from '../src/store.ts';
import { sqliteAuthState } from '../src/auth-state.ts';
import { decryptMedia, downloadMedia } from '../src/media.ts';
import { WriteTally, countingSql, keyType } from '../src/write-tally.ts';
import { fileIssue } from '../src/feedback.ts';
import { mintMediaLink, readMediaLink, readSession } from '../src/auth.ts';
import { isPaid, limitsOf, planLine, verdict } from '../src/limits.ts';
import { pullFailed } from '../src/pull-outcome.ts';
import { decide } from '../src/canary-state.ts';
import { createAccount, KDF_ITERATIONS, KEY_STRETCH, newToken, PBKDF2_PASS, openAccount, rewrap, tokenId, unwrapForToken, Vault, wrapForToken } from '../src/vault.ts';

// ---------- a SqlStorage lookalike ----------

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
  };
  return { db, sql: sql as SqlStorage };
}

let failed = 0;
const check = (name: string, ok: boolean, detail?: unknown) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ' -> ' + JSON.stringify(detail)}`); if (!ok) failed++; };
const throws = (f: () => unknown) => { try { f(); return false; } catch { return true; } };

// ---------- pull outcome and the hourly check ----------

check('a refused connection is a failed pull', pullFailed('closed_405', false) && pullFailed('error', false));
check('never connecting is a failed pull', pullFailed('max_time', false));
check('a long pull that did connect is not', !pullFailed('max_time', true) && !pullFailed('idle', true));
const H = 3_600_000;
check('first run, healthy: no email', decide(null, 'ok', H).alert === null);
const down = decide(null, 'down', H);
check('going down: email', down.alert === 'changed');
check('still down an hour later: no email', decide(down.state, 'down', 2 * H).alert === null);
check('still down a day later: reminder', decide(down.state, 'down', 25 * H).alert === 'reminder');
check('degraded to down: email', decide(decide(null, 'degraded', H).state, 'down', 2 * H).alert === 'changed');
check('recovered: email', decide(down.state, 'ok', 2 * H).alert === 'changed');

// ---------- the vault ----------

const FAST = 1000; // iterations: the real count is for production, tests just need the logic
const acct = await createAccount('correct horse battery', FAST);
check('right password opens the account', (await openAccount('correct horse battery', acct.record))?.equals(acct.dek) === true);
check('wrong password does not', (await openAccount('wrong horse battery', acct.record)) === null);
check('the record holds neither the key nor the password', !JSON.stringify(acct.record).includes(acct.dek.toString('base64')) && !JSON.stringify(acct.record).includes('horse'));
const moved = await rewrap('correct horse battery', 'a brand new password', acct.record);
check('changing the password keeps the same key', (await openAccount('a brand new password', moved!))?.equals(acct.dek) === true);
check('and the old password stops working', (await openAccount('correct horse battery', moved!)) === null);
check('changing needs the old password', (await rewrap('nope nope nope', 'x', acct.record)) === null);

// the real count, under deployed Workers' cap of 100,000 iterations per PBKDF2 call (issue #3)
{
  const real = crypto.subtle.deriveBits.bind(crypto.subtle);
  let calls = 0, over = 0;
  (crypto.subtle as any).deriveBits = (alg: any, ...rest: any[]) => {
    calls++;
    if (alg.iterations > PBKDF2_PASS) { over++; return Promise.reject(new Error(`iteration counts above 100000 are not supported (requested ${alg.iterations})`)); }
    return real(alg, ...rest);
  };
  const full = await createAccount('correct horse battery');
  (crypto.subtle as any).deriveBits = real;
  check('the default count runs in passes under the Workers cap', over === 0 && calls === Math.ceil(KDF_ITERATIONS / PBKDF2_PASS), { calls, over });
  check('and the result opens the account', (await openAccount('correct horse battery', full.record))?.equals(full.dek) === true);
  check('a partial last pass still opens', (await openAccount('x', (await createAccount('x', PBKDF2_PASS + 7)).record)) !== null);
}

// a key from the login service: already random, so it isn't stretched, and the same key opens the same account
const loginKey = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url');
const keyed = await createAccount(loginKey, KEY_STRETCH);
check('a login-service key opens its account', (await openAccount(loginKey, keyed.record))?.equals(keyed.dek) === true);
check('another key does not', (await openAccount(loginKey.slice(1) + 'A', keyed.record)) === null);
check('the key is not in the record', !JSON.stringify(keyed.record).includes(loginKey));

const vault = new Vault(acct.dek);
const other = new Vault((await createAccount('someone else entirely', FAST)).dek);
const sealed = vault.seal({ hello: 'world' }, 'x');
check('seal then open round-trips', vault.open<any>(sealed, 'x').hello === 'world');
check('ciphertext differs every time', Buffer.compare(Buffer.from(sealed), Buffer.from(vault.seal({ hello: 'world' }, 'x'))) !== 0);
check('another key cannot open it', throws(() => other.open(sealed, 'x')));
check('a blob cannot be passed off as another kind', throws(() => vault.open(sealed, 'y')));
const tampered = new Uint8Array(sealed.slice(0)); tampered[tampered.length - 20] ^= 1;
check('tampering is detected', throws(() => vault.open(tampered, 'x')));
check('pseudonyms are stable', vault.pid('jid', 'a@s.whatsapp.net') === vault.pid('jid', 'a@s.whatsapp.net'));
check('pseudonyms differ by value, kind and key', vault.pid('jid', 'a') !== vault.pid('jid', 'b') && vault.pid('jid', 'a') !== vault.pid('auth', 'a') && vault.pid('jid', 'a') !== other.pid('jid', 'a'));
const tk = newToken();
const wrapped = wrapForToken(tk.token, acct.dek);
check('a token unwraps the key it carries', unwrapForToken(tk.token, wrapped)?.equals(acct.dek) === true);
check('a different token does not', unwrapForToken(newToken().token, wrapped) === null);
check('the stored id is not the token', tokenId(tk.token) !== tk.token && tk.id === tokenId(tk.token));

// ---------- the store ----------

const { db, sql } = makeSql();
initSchema(sql);
const store = new Store(sql, (fn) => fn(), vault);

const GILAD = '972524219320@s.whatsapp.net', STRANGER1 = '972500000001@s.whatsapp.net', STRANGER2 = '972500000002@s.whatsapp.net';
const M = (id: string, chat: string, ts: number, body: string, fromMe = false, extra: any = {}) =>
  ({ key: { id, remoteJid: chat, fromMe, ...extra.key }, messageTimestamp: ts, message: { conversation: body }, pushName: extra.pushName }) as any;

const added = store.ingestMessages([
  M('a1', GILAD, 100, 'hi'), M('a2', GILAD, 200, 'shalom, got a minute?'),
  M('b1', STRANGER1, 150, 'wrong number, sorry'),
  M('c1', STRANGER2, 160, 'hello', true), M('c2', STRANGER2, 170, 'hey there'),
]);
check('ingest counts new messages', added === 5, added);
check('a repeat delivery adds nothing', store.ingestMessages([M('a1', GILAD, 100, 'hi')]) === 0);

// WhatsApp's masked placeholder must not count as a name
store.upsertContacts([{ id: GILAD, name: '+972∙∙∙∙∙∙∙20' }]);
store.upsertChatNames([{ id: STRANGER1, name: '+972∙∙∙∙∙∙∙01' }]);
store.setCustomNames([{ jid: GILAD, name: 'Gilad Shoham' }]);

check('Gilad shows his saved name, not the placeholder', (store.listChats('Gilad', 5) as any[]).length === 1, store.listChats(undefined, 10));
check('searching by his name resolves the chat', (store.resolveChat('gilad') as any[])[0]?.jid === GILAD);
check('chats come back most recent first', (store.listChats(undefined, 10) as any[])[0].jid === GILAD);

const un = store.unnamedChats(10) as any[];
check('unnamed chats lists the strangers, not Gilad', un.length === 2 && !un.some((r) => r.jid === GILAD), un.map((r) => r.jid));
check('busiest unnamed chat comes first', un[0]?.jid === STRANGER2, un.map((r) => r.messages));
check('last thing THEY said, not me', un[0]?.last_theirs === 'hey there', un[0]);
check('unnamed count', store.unnamedCount() === 2);

const r1 = store.setCustomNames([{ jid: STRANGER2, name: 'Dana Levi' }, { jid: '972599999999@s.whatsapp.net', name: 'Nobody Yet' }]);
check('save reports saved and which have chats', r1.saved === 2 && r1.withChat === 1, r1);
check('named chat leaves the unnamed list', store.unnamedCount() === 1);
check('new name shows in chat list', (store.listChats('Dana', 5) as any[]).length === 1);
const msgs = store.getMessages({ chat: STRANGER2, limit: 5 }) as any[];
check('sender name used in messages', msgs.some((m) => m.sender === 'Dana Levi') && msgs.some((m) => m.sender === 'Me'), msgs.map((m) => m.sender));
check('messages read oldest first', msgs[0].body === 'hello' && msgs[1].body === 'hey there', msgs.map((m) => m.body));
const r2 = store.setCustomNames([{ jid: STRANGER2, name: '' }]);
check('empty name removes it', r2.removed === 1 && store.unnamedCount() === 2, r2);

store.ingestMessages([M('g1', '1203@g.us', 300, 'lunch at noon', false, { key: { participant: GILAD } })]);
const gm = store.getMessages({ chat: '1203@g.us', limit: 5 }) as any[];
check('group message sender resolves to custom name', gm[0]?.sender === 'Gilad Shoham', gm);
store.ingestMessages([M('g2', '1203@g.us', 310, 'who is this', false, { key: { participant: '972511111111@s.whatsapp.net' }, pushName: 'Pushy' })]);
check('a sender with only a push name shows it', (store.getMessages({ chat: '1203@g.us', limit: 5 }) as any[]).some((m) => m.sender === 'Pushy'));
store.ingestMessages([M('g3', '1203@g.us', 320, 'and this', false, { key: { participant: '972522222222@s.whatsapp.net' } })]);
check('a sender with nothing shows their number', (store.getMessages({ chat: '1203@g.us', limit: 5 }) as any[]).some((m) => m.sender === '+972522222222'));

// push names fill a nameless chat
store.ingestMessages([M('p1', '972533333333@s.whatsapp.net', 400, 'hi it is me', false, { pushName: 'Tali' })]);
check('a push name names a chat', (store.listChats('Tali', 5) as any[]).length === 1 && store.unnamedCount() === 2);

// edits and deletes
const edit = (id: string, chat: string, text: string) => ({ key: { id: 'e' + id, remoteJid: chat, fromMe: false }, messageTimestamp: 500, message: { protocolMessage: { key: { id }, editedMessage: { conversation: text } } } }) as any;
store.ingestMessages([edit('a2', GILAD, 'shalom, got two minutes?')]);
check('an edit replaces the text', (store.getMessages({ chat: GILAD, limit: 5 }) as any[]).some((m) => m.body === 'shalom, got two minutes?'));
store.ingestMessages([{ key: { id: 'd1', remoteJid: GILAD, fromMe: false }, messageTimestamp: 510, message: { protocolMessage: { key: { id: 'a1' }, type: 0 } } } as any]);
check('a delete leaves a marker', (store.getMessages({ chat: GILAD, limit: 5 }) as any[]).some((m) => m.body === '[deleted]' && m.type === 'deleted'));

// lid -> phone number folding
const LID = '99887766@lid', LIDPN = '972544444444@s.whatsapp.net';
store.ingestMessages([M('l1', LID, 600, 'sent from a lid')]);
check('a lid chat is its own chat at first', (store.listChats(undefined, 50) as any[]).some((c) => c.jid === LID));
store.addAlias(LID, LIDPN);
const folded = store.listChats(undefined, 50) as any[];
check('learning the number folds the lid chat into it', !folded.some((c) => c.jid === LID) && folded.some((c) => c.jid === LIDPN), folded.map((c) => c.jid));
check('and its messages follow', (store.getMessages({ chat: LIDPN, limit: 5 }) as any[])[0]?.body === 'sent from a lid');
store.ingestMessages([M('l2', LID, 610, 'later, still on the lid')]);
check('later lid messages land on the number', (store.getMessages({ chat: LIDPN, limit: 5 }) as any[]).length === 2);

// ---------- reactions ----------
{
  const { sql: rsql } = makeSql();
  initSchema(rsql);
  const rs = new Store(rsql, (fn) => fn(), vault);
  const DANA = '972555555555@s.whatsapp.net', GROUP = '9999@g.us';
  const R = (id: string, chat: string, ts: number, target: string, text: string, fromMe = false, extra: any = {}) =>
    ({ key: { id, remoteJid: chat, fromMe, ...extra.key }, messageTimestamp: ts, message: { reactionMessage: { key: { id: target }, text, senderTimestampMs: ts * 1000 } }, pushName: extra.pushName }) as any;
  const body = (chat: string) => (rs.getMessages({ chat, limit: 20 }) as any[]).map((m) => `${m.sender}: ${m.body}`);

  rs.ingestMessages([M('q1', DANA, 100, 'are we still on for 8?', false, { pushName: 'Dana' })]);
  check('my reaction counts as a new message', rs.ingestMessages([R('x1', DANA, 200, 'q1', '🙏', true)]) === 1);
  check('a reaction shows as my reply, quoting the message', body(DANA).at(-1) === 'Me: [reacted 🙏 to "are we still on for 8?"]', body(DANA));
  rs.ingestMessages([R('x2', DANA, 210, 'q1', '❤️', true)]);
  check('changing it replaces the old one', body(DANA).length === 2 && body(DANA).at(-1)!.includes('❤️'), body(DANA));
  rs.ingestMessages([R('x0', DANA, 150, 'q1', '👍', true)]);
  check('an older update arriving late is ignored', body(DANA).at(-1)!.includes('❤️'), body(DANA));
  rs.ingestMessages([R('x3', DANA, 220, 'q1', '', true)]);
  check('taking it back removes it', body(DANA).length === 1, body(DANA));
  rs.ingestMessages([R('x4', DANA, 230, 'q1', '😂', false, { pushName: 'Dana' })]);
  check('their reaction is theirs', body(DANA).at(-1) === 'Dana: [reacted 😂 to "are we still on for 8?"]', body(DANA));

  // a reaction and its message in the same batch, in the wrong order
  rs.ingestMessages([R('y1', GROUP, 310, 'g9', '👍', false, { key: { participant: DANA }, pushName: 'Dana' }), M('g9', GROUP, 300, 'pizza tonight', false, { key: { participant: GILAD } })]);
  check('a group reaction quotes a message from the same batch', body(GROUP).at(-1) === 'Dana: [reacted 👍 to "pizza tonight"]', body(GROUP));
  // history sync puts reactions on the message itself
  rs.ingestMessages([{ ...M('g8', GROUP, 320, 'who is in'), key: { id: 'g8', remoteJid: GROUP, fromMe: false, participant: GILAD }, reactions: [{ key: { fromMe: true }, text: '✋', senderTimestampMs: 330000 }] } as any]);
  check('reactions carried on a history message are kept', body(GROUP).at(-1) === 'Me: [reacted ✋ to "who is in"]', body(GROUP));
  check('reactions are searchable', (rs.search({ queries: ['pizza'], limit: 10 }).hits[0]).length === 2);
}

// ---------- search ----------

const ts0 = 1000;
store.ingestMessages([
  M('s1', GILAD, ts0 + 1, 'The flights are booked for Thursday'),
  M('s2', GILAD, ts0 + 2, 'Lease signed, deposit paid'),
  M('s3', STRANGER1, ts0 + 3, 'Café on Thursday? the flight lands late'),
  M('s4', STRANGER2, ts0 + 4, 'שלום, מה שלומך? נתראה ביום חמישי'),
  M('s5', GILAD, ts0 + 5, 'release notes attached'),
]);
const one = store.search({ queries: ['flights'], limit: 10 }).hits[0];
check('word search finds it', one.length === 1 && one[0].id === 's1', one.map((h) => h.id));
check('hits carry chat, sender and time', one[0].chat === GILAD && one[0].chat_name === 'Gilad Shoham' && one[0].sender === 'Gilad Shoham' && one[0].ts === ts0 + 1, one[0]);
check('words match whole, so lease is not release', store.search({ queries: ['lease'], limit: 10 }).hits[0].map((h) => h.id).join() === 's2');
check('case and accents are ignored', store.search({ queries: ['CAFE'], limit: 10 }).hits[0].length === 1);
check('several words must all appear', store.search({ queries: ['thursday flight'], limit: 10 }).hits[0].map((h) => h.id).join() === 's3');
check('a quoted phrase must appear in order', store.search({ queries: ['"booked for thursday"'], limit: 10 }).hits[0].length === 1 && store.search({ queries: ['"thursday booked"'], limit: 10 }).hits[0].length === 0);
check('a trailing star matches word starts', store.search({ queries: ['flight*'], limit: 10 }).hits[0].length === 2);
check('Hebrew works', store.search({ queries: ['שלומך'], limit: 10 }).hits[0].map((h) => h.id).join() === 's4');
check('results are newest first', store.search({ queries: ['thursday'], limit: 10 }).hits[0].map((h) => h.id).join() === 's3,s1');
check('a chat can be searched alone', store.search({ queries: ['thursday'], chat: GILAD, limit: 10 }).hits[0].map((h) => h.id).join() === 's1');
check('dates narrow the scan', store.search({ queries: ['thursday'], since: ts0 + 2, limit: 10 }).hits[0].map((h) => h.id).join() === 's3');

const batch = store.search({ queries: ['flights', 'lease', 'nothing here', 'שלום'], limit: 10 });
check('a batch answers every query in order', batch.hits.map((h) => h.map((x) => x.id).join()).join('|') === 's1|s2||s4', batch.hits.map((h) => h.length));
const total = store.counts().messages;
check('a batch decrypts each message once, not once per query', batch.scanned <= total, { scanned: batch.scanned, total });
const early = store.search({ queries: ['thursday'], limit: 1 });
check('it stops as soon as every query is full', early.scanned < total && early.hits[0].length === 1, early.scanned);
check('a query of only punctuation matches nothing', store.search({ queries: ['!!!'], limit: 5 }).hits[0].length === 0);
check('query parsing', JSON.stringify(parseQuery('a "b c" d*')) === JSON.stringify([{ tokens: ['a'], prefix: false }, { tokens: ['b', 'c'], prefix: false }, { tokens: ['d'], prefix: true }]));

// ---------- nothing readable at rest ----------

const allBytes = () => {
  let out = '';
  for (const { name } of db.prepare(`SELECT name FROM sqlite_master WHERE type='table'`).all() as any[]) {
    for (const row of db.prepare(`SELECT * FROM ${name}`).all() as any[]) {
      // blobs as text (latin1 and utf8 catch stored plaintext). Not as hex: a stored "9725" would be 39373235 in
      // hex, so hex finds nothing real, and random ciphertext or filter bits spell short needles by chance.
      for (const v of Object.values(row)) out += (v instanceof Uint8Array ? Buffer.from(v).toString('latin1') + Buffer.from(v).toString('utf8') : String(v)) + '\n';
    }
  }
  return out;
};
const raw = allBytes();
check('(control) the dump covers real content: plaintext columns are in it', raw.includes('text') && raw.length > 5000, raw.length);
const leaks = ['shalom', 'two minutes', 'Gilad', 'Shoham', 'Dana', 'Tali', 'Pushy', 'lunch', '972524219320', '972500000001', '9725', 'lid', 'flights', 'שלום', 'Thursday'];
const leaked = leaks.filter((s) => raw.includes(s));
check('no message, name or number is readable in the database', leaked.length === 0, leaked);
check('the data key is not in the database either', !raw.includes(acct.dek.toString('base64')) && !raw.includes(acct.dek.toString('hex')));

// a different key sees only noise
const stranger = new Store(sql, (fn) => fn(), other);
check('another key cannot read the chats', throws(() => stranger.listChats(undefined, 10)));
check('another key cannot search', throws(() => stranger.search({ queries: ['flights'], limit: 5 })));

// ---------- auth state ----------

const authDb = makeSql();
initSchema(authDb.sql);
const flags: boolean[] = [];
const auth = sqliteAuthState(authDb.sql, vault, (p) => flags.push(p));
await auth.state.keys.set({ session: { '972501234567.0': { secret: 'sekrit-xyz' } as any }, 'pre-key': { '7': { private: Buffer.from('p'), public: Buffer.from('q') } as any } });
await auth.saveCreds();
check('keys round-trip', ((await auth.state.keys.get('session', ['972501234567.0']))['972501234567.0'] as any)?.secret === 'sekrit-xyz');
const authRaw = (authDb.db.prepare(`SELECT k, data FROM auth`).all() as any[]).map((r) => r.k + Buffer.from(r.data).toString('latin1')).join();
check('session keys do not give away who they are for', !authRaw.includes('972501234567') && !authRaw.includes('session') && !authRaw.includes('sekrit-xyz')); // not hex, so it can't turn up in a key by chance
const auth2 = sqliteAuthState(authDb.sql, vault);
check('creds survive a reload', Object.keys(auth2.state.creds).length > 3 && (auth2.state.creds as any).noiseKey != null);
check('reporting unpaired when there is no link', flags[0] === false);
auth.clear();
check('clear wipes the keys', (authDb.db.prepare(`SELECT COUNT(*) n FROM auth`).get() as any).n === 0);

// ---------- upgrading a plaintext database ----------

const old = makeSql();
old.db.exec(`
  CREATE TABLE meta (k TEXT PRIMARY KEY, v TEXT);
  INSERT INTO meta VALUES ('google_refresh','secret-token'),('last_pull','123');
  CREATE TABLE messages (id TEXT NOT NULL, chat TEXT NOT NULL, ts INTEGER NOT NULL, from_me INTEGER NOT NULL, sender TEXT, push_name TEXT, type TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY (chat, id));
  CREATE INDEX messages_chat_ts ON messages (chat, ts);
  CREATE INDEX messages_ts ON messages (ts);
  CREATE TABLE chats (jid TEXT PRIMARY KEY, name TEXT, is_group INTEGER NOT NULL DEFAULT 0);
  CREATE TABLE contacts (jid TEXT PRIMARY KEY, name TEXT, notify TEXT);
  CREATE TABLE google_contacts (jid TEXT PRIMARY KEY, name TEXT NOT NULL);
  CREATE TABLE alias (lid TEXT PRIMARY KEY, pn TEXT NOT NULL);
  CREATE TABLE auth (k TEXT PRIMARY KEY, v TEXT NOT NULL);
  INSERT INTO chats VALUES ('${GILAD}', NULL, 0), ('${STRANGER2}', NULL, 0), ('1203@g.us', 'Lunch crew', 1);
  INSERT INTO messages VALUES ('a1','${GILAD}',100,0,'${GILAD}',NULL,'text','hi there'),
    ('a2','${GILAD}',200,1,'me',NULL,'text','plaintext secret about the lease'),
    ('c1','${STRANGER2}',160,0,'${STRANGER2}','Dana P','text','hey'),
    ('g1','1203@g.us',300,0,'${GILAD}',NULL,'text','lunch at noon');
  INSERT INTO contacts VALUES ('${GILAD}', '+972∙∙∙∙∙∙∙20', 'Gil');
  INSERT INTO google_contacts VALUES ('${GILAD}', 'Gilad Shoham');
  INSERT INTO alias VALUES ('55@lid', '${STRANGER2}');
  INSERT INTO auth VALUES ('creds', '{"me":{"id":"972500000000:1@s.whatsapp.net"}}'), ('session-972501234567.0', '{"x":1}');
`);
initSchema(old.sql);
const dumpOf = (d: DatabaseSync) => { let o = ''; for (const { name } of d.prepare(`SELECT name FROM sqlite_master WHERE type='table'`).all() as any[]) for (const row of d.prepare(`SELECT * FROM ${name}`).all() as any[]) for (const v of Object.values(row)) o += (v instanceof Uint8Array ? Buffer.from(v).toString('latin1') : String(v)) + '\n'; return o; };
check('(control) the leak detector does find plaintext in an unmigrated database', ['plaintext secret', 'Gilad', 'session-'].every((x) => dumpOf(old.db).includes(x)));
check('an old plaintext database is detected and left alone', isLegacy(old.sql) && !!(old.db.prepare(`SELECT 1 FROM sqlite_master WHERE name='messages' AND sql LIKE '%body%'`).get()));
check('the stored Google credential is deleted', !old.db.prepare(`SELECT 1 FROM meta WHERE k='google_refresh'`).get());
migrateLegacy(old.sql, vault, (fn) => fn());
check('after migrating it is no longer legacy', !isLegacy(old.sql));
check('no legacy tables are left', !old.db.prepare(`SELECT 1 FROM sqlite_master WHERE name LIKE 'legacy_%' OR name='google_contacts' OR name LIKE '%fts%'`).get());
const up = new Store(old.sql, (fn) => fn(), vault);
check('messages survive', (up.getMessages({ chat: GILAD, limit: 5 }) as any[]).map((m) => m.body).join('|') === 'hi there|plaintext secret about the lease');
check('old Google names are custom names now', (up.listChats('Gilad', 5) as any[]).length === 1);
check('push names survive', (up.listChats('Dana', 5) as any[]).length === 1);
check('group names and senders survive', (up.listChats('Lunch', 5) as any[]).length === 1 && (up.getMessages({ chat: '1203@g.us', limit: 5 }) as any[])[0].sender === 'Gilad Shoham');
check('search works on migrated data', up.search({ queries: ['lease'], limit: 5 }).hits[0].length === 1);
check('aliases survive', (up as any).aliases().get('55@lid') === STRANGER2);
check('auth moved across, sealed', (old.db.prepare(`SELECT COUNT(*) n FROM auth`).get() as any).n === 2 && sqliteAuthState(old.sql, vault).isPaired());
check('other meta kept', (old.db.prepare(`SELECT v FROM meta WHERE k='last_pull'`).get() as any)?.v === '123');
const oldRaw = dumpOf(old.db);
check('nothing readable is left after migrating', !['plaintext secret', 'Gilad', 'Dana', '9725242', 'session-', 'noon'].some((s) => oldRaw.includes(s)), ['plaintext secret', 'Gilad', 'Dana', '9725242', 'session-', 'noon'].filter((s) => oldRaw.includes(s)));

// ---------- size limits: free keeps the newest, paid keeps everything ----------

const MB = 1024 * 1024;
const many = { OWNER_PASSWORD: undefined, SIGNUP_LIMIT: '100', OPEN_SIGNUP: 'true' } as any;
const owner = { OWNER_PASSWORD: 'x'.repeat(12) } as any;
const NOW = 1_800_000_000_000, DAY = 86_400_000;
check('a free account keeps 25,000 by default, with 300 MB of storage', limitsOf(many, null, NOW).keep === 25_000 && limitsOf(many, null, NOW).bytes === 300 * MB, limitsOf(many));
check('FREE_MESSAGES and MAX_DB_MB override the defaults', limitsOf({ ...many, FREE_MESSAGES: '1000', MAX_DB_MB: '5' }, null, NOW).keep === 1000 && limitsOf({ ...many, MAX_DB_MB: '5' }, null, NOW).bytes === 5 * MB);
check('FREE_MESSAGES=0 keeps everything', limitsOf({ ...many, FREE_MESSAGES: '0' }, null, NOW).keep === 0);
check('nonsense falls back to the default', limitsOf({ ...many, FREE_MESSAGES: 'lots' }, null, NOW).keep === 25_000);
check('one person\'s own copy has no caps', limitsOf(owner, null, NOW).keep === 0 && limitsOf(owner, null, NOW).bytes === 0);
check('a paid account keeps everything', limitsOf(many, { paid: true }, NOW).keep === 0, limitsOf(many, { paid: true }, NOW));
check('but keeps the storage safety net', limitsOf(many, { paid: true }, NOW).bytes === 300 * MB);
check('paid through a date: paid until then', isPaid({ paid: true, until: NOW + DAY }, NOW) && limitsOf(many, { paid: true, until: NOW + DAY }, NOW).keep === 0);
check('a renewal a day late is still paid (grace)', isPaid({ paid: true, until: NOW - DAY }, NOW));
check('lapsed past the grace: free again', !isPaid({ paid: true, until: NOW - 4 * DAY }, NOW) && limitsOf(many, { paid: true, until: NOW - 4 * DAY }, NOW).keep === 25_000);
check('a cancelled plan is free', !isPaid({ paid: false, until: NOW + DAY }, NOW) && !isPaid(null, NOW));
const lim = { keep: 1000, bytes: 10 * MB };
check('under the caps: nothing to do', verdict({ messages: 1000, bytes: 10 * MB }, lim) === null);
check('too many messages: trim (never reject)', verdict({ messages: 1001, bytes: 1 }, lim) === 'trim');
check('trimming comes before pausing', verdict({ messages: 1001, bytes: 11 * MB }, lim) === 'trim');
check('too much storage: pause', verdict({ messages: 10, bytes: 10 * MB + 1 }, lim) === 'pause');
check('a paid account past the storage cap pauses', verdict({ messages: 9e6, bytes: 11 * MB }, { keep: 0, bytes: 10 * MB }) === 'pause');
check('no caps never does anything', verdict({ messages: 9e9, bytes: 9e12 }, { keep: 0, bytes: 0 }) === null);
const free = { plan: 'free' as const, price: '$12 a month', limits: { messages: 25_000, mb: 300 }, trimmed: { messages: 228_849, at: 1, oldest: 1_700_000_000 } };
const said = planLine(free, 25_000);
check('the agent hears how many are kept, what was trimmed and from when', /newest 25,000/.test(said) && /228,849 older messages were trimmed/.test(said) && /2023-11-14/.test(said), said);
check('and what the paid plan does', /paid plan \(\$12 a month\) keeps every message/.test(said), said);
check('paid says so', planLine({ ...free, plan: 'paid' }, 300_000) === 'Paid plan: every message is kept.');
check('one person\'s copy says nothing', planLine({ plan: null, price: null, limits: { messages: 0, mb: 0 }, trimmed: null }, 5) === '');

// ---------- trimming a free account to its newest messages ----------
{
  const CHATS = ['111@s.whatsapp.net', '222@s.whatsapp.net', '333@g.us'];
  const LIDSENDER = '55555@lid';
  // message i is sent at ts 10_000 + i, in one of three chats; old ones say "ancient", new ones "recent"
  const msg = (i: number) => {
    const chat = CHATS[i % 3];
    const group = chat.endsWith('@g.us');
    const body = `${i < 250 ? 'ancient' : 'recent'} note ${i}`;
    return M(`t${i}`, chat, 10_000 + i, body, false, group ? { key: { participant: i < 30 ? LIDSENDER : '444@s.whatsapp.net' } } : {});
  };
  const shuffle = <T,>(a: T[], seed = 7) => { const r = [...a]; for (let i = r.length - 1; i > 0; i--) { seed = (seed * 1103515245 + 12345) % 2 ** 31; const j = seed % (i + 1); [r[i], r[j]] = [r[j], r[i]]; } return r; };
  const consistent = (t: ReturnType<typeof makeSql>) => {
    const real = t.db.prepare(`SELECT chat, COUNT(*) AS n, MAX(ts) AS last FROM messages GROUP BY chat ORDER BY chat`).all();
    const stats = t.db.prepare(`SELECT chat, n, last FROM chat_stats ORDER BY chat`).all();
    return JSON.stringify(real) === JSON.stringify(stats);
  };
  const oldest = (t: ReturnType<typeof makeSql>) => (t.db.prepare(`SELECT MIN(ts) AS m FROM messages`).get() as any).m;

  // linking a history over the limit, delivered out of order
  const t1 = makeSql(); initSchema(t1.sql);
  const s1 = new Store(t1.sql, (fn) => fn(), vault);
  s1.search({ queries: ['warmup'], limit: 1 }); // build the search index, as a real account has
  const all = Array.from({ length: 500 }, (_, i) => msg(i));
  s1.ingestMessages(shuffle(all));
  check('trim: 500 stored before trimming', s1.counts().messages === 500);
  const blocksBefore = (t1.db.prepare(`SELECT COUNT(*) AS n FROM search_blocks`).get() as any).n;
  const r1 = s1.trimTo(200);
  check('link over the limit: the newest 200 are kept', s1.counts().messages === 200 && r1.deleted === 300 && oldest(t1) === 10_300 && r1.floor === 10_300, { r1, n: s1.counts(), oldest: oldest(t1) });
  check('trim: chat_stats matches the messages', consistent(t1), [t1.db.prepare(`SELECT * FROM chat_stats`).all(), t1.db.prepare(`SELECT chat, COUNT(*) n FROM messages GROUP BY chat`).all()]);
  check('trim: the delete trigger is back', (t1.db.prepare(`SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'trigger' AND name = 'chat_stats_ad'`).get() as any).n === 1);
  check('trim: no search block is left holding only trimmed messages', (t1.db.prepare(`SELECT COUNT(*) AS n FROM search_blocks WHERE last < 10300`).get() as any).n === 0 && blocksBefore > 0);
  check('trim: search finds kept messages and not trimmed ones', s1.search({ queries: ['recent'], limit: 500 }).hits[0].length === 200 && s1.search({ queries: ['ancient'], limit: 500 }).hits[0].length === 0);
  check('trim: a sender with nothing left is no longer a lid to rewrite', (t1.db.prepare(`SELECT COUNT(*) AS n FROM lid_senders`).get() as any).n === 0);
  check('trim: under the limit, nothing happens', s1.trimTo(200).deleted === 0 && s1.trimTo(0).deleted === 0);
  // the derived tables still work after: a reaction removed later runs the trigger
  s1.ingestMessages([{ key: { id: 'rx', remoteJid: CHATS[0], fromMe: true }, messageTimestamp: 20_000, message: { reactionMessage: { key: { id: 't498' }, text: '👍', senderTimestampMs: 20_000_000 } } } as any]);
  s1.ingestMessages([{ key: { id: 'rx2', remoteJid: CHATS[0], fromMe: true }, messageTimestamp: 20_001, message: { reactionMessage: { key: { id: 't498' }, text: '', senderTimestampMs: 20_001_000 } } } as any]);
  check('trim: chat_stats stays right through later inserts and deletes', consistent(t1) && s1.counts().messages === 200);

  // growing past the limit later: new messages arrive, the oldest go
  s1.setFloor(r1.floor);
  s1.ingestMessages(Array.from({ length: 50 }, (_, i) => msg(500 + i)));
  check('growing: 250 before the next trim', s1.counts().messages === 250);
  const r2 = s1.trimTo(200);
  check('growing past it later: back to the newest 200', s1.counts().messages === 200 && r2.deleted === 50 && oldest(t1) === 10_350 && consistent(t1), { r2, oldest: oldest(t1) });
  // a late part of the history, older than everything kept, is turned away instead of written and deleted
  s1.setFloor(r2.floor);
  s1.takeSkipped();
  const writes = t1.db.prepare(`SELECT COUNT(*) AS n FROM messages`).get() as any;
  const added = s1.ingestMessages([msg(5), msg(100), msg(349)]);
  check('growing: older arrivals are skipped, not stored', added === 0 && s1.takeSkipped() === 3 && (t1.db.prepare(`SELECT COUNT(*) AS n FROM messages`).get() as any).n === writes.n);
  s1.setFloor(null);
  check('without a floor (paid), older arrivals are stored', s1.ingestMessages([msg(5)]) === 1 && s1.counts().messages === 201);

  // a long history that arrived in order has many search blocks per chat: the old ones go whole
  const t4 = makeSql(); initSchema(t4.sql);
  const s4 = new Store(t4.sql, (fn) => fn(), vault);
  s4.search({ queries: ['warmup'], limit: 1 });
  const long = Array.from({ length: 1200 }, (_, i) => M(`L${i}`, CHATS[i % 3], 10_000 + i, `${i < 900 ? 'ancient' : 'recent'} line ${i}`));
  for (let b = 0; b < long.length; b += 60) s4.ingestMessages(long.slice(b, b + 60));
  const blocks4 = () => (t4.db.prepare(`SELECT COUNT(*) AS n FROM search_blocks`).get() as any).n;
  const before4 = blocks4();
  s4.trimTo(300);
  check('trim: whole search blocks of trimmed messages are dropped', blocks4() < before4 && (t4.db.prepare(`SELECT COUNT(*) AS n FROM search_blocks WHERE last < 10900`).get() as any).n === 0, { before4, after: blocks4() });
  check('trim: and search still finds what is kept, and only that', s4.search({ queries: ['recent'], limit: 1000 }).hits[0].length === 300 && s4.search({ queries: ['ancient'], limit: 1000 }).hits[0].length === 0);
  s4.ingestMessages([M('L-new', CHATS[0], 20_000, 'recent arrival after trimming')]);
  check('trim: new messages are indexed after a trim', s4.search({ queries: ['arrival'], limit: 5 }).hits[0].length === 1);

  // out-of-order arrival, trimmed after every batch the way a pull does: the result is the newest, whatever the order
  const t3 = makeSql(); initSchema(t3.sql);
  const s3 = new Store(t3.sql, (fn) => fn(), vault);
  const sh = shuffle(all, 99);
  let skipped = 0, deleted = 0;
  for (let b = 0; b < sh.length; b += 37) {
    s3.ingestMessages(sh.slice(b, b + 37));
    const r = s3.trimTo(120);
    deleted += r.deleted;
    if (r.floor !== null) s3.setFloor(r.floor);
    skipped += s3.takeSkipped();
  }
  const kept = (t3.db.prepare(`SELECT id FROM messages ORDER BY ts`).all() as any[]).map((r) => r.id);
  check('out of order: exactly the newest 120 remain', kept.length === 120 && kept[0] === 't380' && kept[119] === 't499', { n: kept.length, first: kept[0], last: kept.at(-1) });
  check('out of order: every message is either kept, trimmed or skipped', 120 + deleted + skipped === 500, { deleted, skipped });
  check('out of order: skipping saved writes', skipped > 0, skipped);
  check('out of order: chat_stats matches', consistent(t3));
}

// ---------- phone parsing ----------

const { toJid } = await import('../src/phone.ts');
const cases: [string, string | undefined, string | null][] = [
  ['+972 52-421-9320', undefined, '972524219320@s.whatsapp.net'], ['052-421-9320', '972', '972524219320@s.whatsapp.net'],
  ['052-421-9320', undefined, null], ['00972524219320', undefined, '972524219320@s.whatsapp.net'],
  ['524219320', '972', '972524219320@s.whatsapp.net'], ['972524219320@s.whatsapp.net', undefined, '972524219320@s.whatsapp.net'],
  ['abc', '972', null], ['+1 (818) 917-7834', '972', '18189177834@s.whatsapp.net'],
];
for (const [i, cc, want] of cases) check(`toJid(${JSON.stringify(i)}, ${cc})`, toJid(i, cc) === want, toJid(i, cc));

// ---------- running totals and lid senders ----------
{
  // the totals must always equal a fresh count, whatever path wrote the messages
  const { db: tdb, sql: tsql } = makeSql();
  initSchema(tsql);
  const ts_ = new Store(tsql, (fn) => fn(), vault);
  const truth = () => JSON.stringify(tdb.prepare(`SELECT chat, COUNT(*) n, MAX(ts) last FROM messages GROUP BY chat ORDER BY chat`).all());
  const kept = () => JSON.stringify(tdb.prepare(`SELECT chat, n, last FROM chat_stats ORDER BY chat`).all());
  const same = (name: string) => check(`totals match a recount: ${name}`, truth() === kept(), { truth: truth(), kept: kept() });
  const A = '972500000011@s.whatsapp.net', G = '5555@g.us', L = '11223344@lid', LPN = '972500000012@s.whatsapp.net';
  const R = (id: string, chat: string, ts: number, target: string, text: string, fromMe = false, key: any = {}) =>
    ({ key: { id, remoteJid: chat, fromMe, ...key }, messageTimestamp: ts, message: { reactionMessage: { key: { id: target }, text, senderTimestampMs: ts * 1000 } } }) as any;

  ts_.ingestMessages([M('t1', A, 100, 'one'), M('t2', A, 300, 'two'), M('t3', A, 200, 'three, arriving late')]);
  same('inserts, out of order');
  ts_.ingestMessages([M('t1', A, 100, 'one')]);
  same('a repeat delivery');
  ts_.ingestMessages([R('r1', A, 400, 't1', '👍', true)]);
  same('a reaction adds a line');
  ts_.ingestMessages([R('r2', A, 410, 't1', '❤️', true)]);
  same('a new emoji replaces it');
  ts_.ingestMessages([R('r3', A, 420, 't1', '', true)]);
  same('taking it back removes the newest line');
  check('and the latest time falls back', (tdb.prepare(`SELECT last FROM chat_stats`).get() as any)?.last === 300);
  ts_.ingestMessages([M('g1', G, 500, 'hi all', false, { key: { participant: L } }), M('d1', L, 510, 'direct from a lid')]);
  same('a group message from a lid, and a lid chat');
  check('the lid sender is noted', (tdb.prepare(`SELECT COUNT(*) n FROM lid_senders`).get() as any).n >= 1);
  ts_.addAlias(L, LPN);
  same('the lid chat folds into the number');
  check('the lid is no longer pending', (tdb.prepare(`SELECT COUNT(*) n FROM lid_senders`).get() as any).n === 0);
  check('the group message now names the number', (ts_.getMessages({ chat: G, limit: 5 }) as any[])[0]?.sender !== 'unknown');
  const c = ts_.counts();
  check('counts come from the totals', c.messages === 5 && c.chats === 3, c);

  // a mapping for a lid that never sent anything does no message work
  const before = tdb.prepare(`SELECT COUNT(*) n FROM messages`).get();
  ts_.addAlias('55555@lid', '972500000013@s.whatsapp.net');
  same('a mapping for an unseen lid');
  check('and changes no messages', JSON.stringify(tdb.prepare(`SELECT COUNT(*) n FROM messages`).get()) === JSON.stringify(before));

  // a store from before the totals existed gets them filled once
  tdb.exec(`DROP TRIGGER chat_stats_ai; DROP TRIGGER chat_stats_ad; DROP TRIGGER chat_stats_au; DROP TABLE chat_stats; DROP TABLE lid_senders;`);
  tdb.exec(`INSERT INTO messages (id, chat, ts, from_me, sender, type, data) SELECT 'copy-' || id, chat, ts + 1000, from_me, sender, type, data FROM messages`);
  initSchema(tsql);
  same('an older store is filled on upgrade');
  ts_.reset();
  check('and counts work after it', ts_.counts().messages === 10, ts_.counts());
}

// ---------- search index ----------
{
  const { db: sdb, sql: ssql } = makeSql();
  initSchema(ssql);
  const st = new Store(ssql, (fn) => fn(), vault);
  let seed = 7;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  const pick = <T,>(a: T[]) => a[Math.floor(rnd() * a.length)];
  const vocab = Array.from({ length: 400 }, (_, i) => `w${i.toString(36)}x`).concat(['lunch', 'lunchbox', 'dinner', 'שלום', 'café', 'meeting']);
  const chats = ['972500000101@s.whatsapp.net', '972500000102@s.whatsapp.net', '972500000103@s.whatsapp.net', '7777@g.us'];
  const all: any[] = [];
  for (let i = 0; i < 3000; i++) {
    const body = Array.from({ length: 1 + Math.floor(rnd() * 8) }, () => pick(vocab)).join(' ') + (i % 997 === 0 ? ' zebra-unicorn' : '');
    all.push(M(`s${i}`, pick(chats), 1_000 + Math.floor(rnd() * 100_000), body, false, { key: { participant: '972500000199@s.whatsapp.net' } }));
  }
  for (let i = all.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [all[i], all[j]] = [all[j], all[i]]; }

  // brute force: decrypt everything, newest first, the way search used to work
  const brute = (q: string, o: { chat?: string; since?: number; until?: number; limit: number }) => {
    const terms = parseQuery(q);
    const rows = sdb.prepare(`SELECT id, chat, ts, data FROM messages ORDER BY ts DESC, id`).all() as any[];
    return rows.filter((r) => (!o.chat || r.chat === vault.pid('jid', o.chat)) && (!o.since || r.ts >= o.since) && (!o.until || r.ts <= o.until)
      && matches(vault.open(r.data.buffer.slice(r.data.byteOffset, r.data.byteOffset + r.data.byteLength), 'm').b, terms)).map((r) => r.ts);
  };
  const queries = ['lunch', 'lunch*', 'lunc*', 'l*', '"w1x w2x"', 'w1x w2x', 'zebra unicorn', 'zebra-unicorn', 'שלום', 'cafe', 'nothinglikethis', 'meeting dinner'];
  const agree = (label: string) => {
    let bad = 0;
    for (const q of queries) for (const o of [{ limit: 25 }, { limit: 500 }, { chat: chats[1], limit: 10 }, { since: 30_000, until: 60_000, limit: 15 }]) {
      const got = st.search({ queries: [q], ...o }).hits[0].map((h) => h.ts);
      const want = brute(q, o).slice(0, o.limit);
      if (JSON.stringify(got) !== JSON.stringify(want)) { bad++; if (bad < 3) console.log('  mismatch', label, q, o, got.slice(0, 5), want.slice(0, 5)); }
    }
    check(`indexed search equals a full scan: ${label}`, bad === 0, bad);
  };

  st.ingestMessages(all.slice(0, 1200));
  agree('built on first search');
  for (let i = 1200; i < all.length; i += 150) st.ingestMessages(all.slice(i, i + 150)); // out of order, after the index exists
  agree('kept up by later batches, out of order');
  const blocks = sdb.prepare(`SELECT COUNT(*) n, MAX(n) big FROM search_blocks`).get() as any;
  check('blocks stay bounded as history fills in', blocks.big <= 2 * 128 + 150, blocks);

  const total = (sdb.prepare(`SELECT COUNT(*) n FROM messages`).get() as any).n;
  const rare = st.search({ queries: ['zebra'], limit: 30 });
  // the cost of a search is about one block per match, plus the odd false positive, not the whole history
  check('a rare word reads about one block per match', rare.scanned <= (rare.hits[0].length + 1) * 2 * 128, { scanned: rare.scanned, hits: rare.hits[0].length, total });
  const none = st.search({ queries: ['nothinglikethis'], limit: 30 });
  check('a word that is nowhere reads almost nothing', none.scanned <= 2 * 128, { scanned: none.scanned, total });
  check('and finds every match', rare.hits[0].length === brute('zebra', { limit: 30 }).length);
  check('several queries at once agree too', JSON.stringify(st.search({ queries: ['lunch', 'dinner'], limit: 20 }).hits.map((h) => h.map((x) => x.ts)))
    === JSON.stringify([brute('lunch', { limit: 20 }).slice(0, 20), brute('dinner', { limit: 20 }).slice(0, 20)]));

  // an edit adds its new words
  st.ingestMessages([{ key: { id: 'es1', remoteJid: chats[0], fromMe: false }, messageTimestamp: 200_000, message: { protocolMessage: { key: { id: (all.find((m) => m.key.remoteJid === chats[0]) as any).key.id }, editedMessage: { conversation: 'now about giraffes' } } } } as any]);
  check('an edited message is found by its new words', st.search({ queries: ['giraffes'], limit: 5 }).hits[0].length === 1);

  // a lid chat merged into a number keeps its messages searchable
  const SL = '4455667788@lid', SPN = '972500000177@s.whatsapp.net';
  st.ingestMessages([M('sl1', SL, 300_000, 'kangaroo from a lid')]);
  st.ingestMessages([M('sp1', SPN, 300_001, 'kangaroo from the number')]);
  st.addAlias(SL, SPN);
  check('merged chats stay searchable', st.search({ queries: ['kangaroo'], limit: 5 }).hits[0].length === 2);
  agree('after edits and a merge');
}

// ---------- media, transcripts, unanswered chats ----------
{
  const { sql: msql } = makeSql();
  initSchema(msql);
  const ms = new Store(msql, (fn) => fn(), vault);
  const NOA = '972566666666@s.whatsapp.net', ROI = '972577777777@s.whatsapp.net', GRP = '5555@g.us', SPAM = '972588888888@s.whatsapp.net';
  const mediaKey = crypto.getRandomValues(new Uint8Array(32));
  const voice = (id: string, chat: string, ts: number, withKey = true) => ({
    key: { id, remoteJid: chat, fromMe: false }, messageTimestamp: ts,
    message: { audioMessage: { ptt: true, seconds: 7, mimetype: 'audio/ogg; codecs=opus', fileLength: 14000, ...(withKey ? { mediaKey, directPath: '/v/t62.7117-24/abc', url: 'https://mmg.whatsapp.net/v/abc' } : {}) } },
  }) as any;

  ms.ingestMessages([voice('v1', NOA, 100, false)]);
  check('a voice note stored without download details has no media ref', ms.media(NOA, 'v1')?.ref === undefined);
  ms.ingestMessages([voice('v1', NOA, 100)]);
  const ref = ms.media(NOA, 'v1')?.ref;
  check('a repeat delivery fills them in', ref?.k === 'audio' && ref.path === '/v/t62.7117-24/abc' && ref.mime?.startsWith('audio/ogg') && ref.len === 14000, ref);
  check('with the key and the message key', Buffer.from(ref!.key, 'base64').equals(Buffer.from(mediaKey)) && ref!.rk.remoteJid === NOA && ref!.rk.fromMe === false);
  check('the key is sealed, not stored in the clear', !(msql.exec(`SELECT data FROM messages`).toArray() as any[]).some((r) => Buffer.from(r.data).includes(Buffer.from(mediaKey))));
  check('get_messages marks it as media', (ms.getMessages({ chat: NOA, limit: 5 }) as any[])[0].media === true);
  check('no media ref for a message that does not exist', ms.media(NOA, 'nope') === null);

  ms.setTranscript(NOA, 'v1', 'meet me at the bakery on Herzl street');
  check('a transcript is kept', ms.media(NOA, 'v1')?.transcript === 'meet me at the bakery on Herzl street');
  check('and shows after the label', (ms.getMessages({ chat: NOA, limit: 5 }) as any[])[0].body === '[voice note 7s] transcript: meet me at the bakery on Herzl street');
  const found = ms.search({ queries: ['bakery'], limit: 5 }).hits[0];
  check('search finds words in a transcript', found.length === 1 && found[0].media === true, found);
  ms.setTranscript(NOA, 'v1', 'meet me at the cafe');
  check('transcribing again replaces it, not appends', (ms.getMessages({ chat: NOA, limit: 5 }) as any[])[0].body === '[voice note 7s] transcript: meet me at the cafe');

  // unanswered: Noa wrote last (twice), Roi got my reply, my reaction answers Spam, the group never counts
  ms.ingestMessages([
    M('n2', NOA, 110, 'are you coming?', false, { pushName: 'Noa' }),
    M('r1', ROI, 120, 'call me'), M('r2', ROI, 130, 'calling now', true),
    M('s1', SPAM, 140, 'win a prize'),
    M('g1', GRP, 150, 'anyone?', false, { key: { participant: NOA } }),
  ]);
  ms.ingestMessages([{ key: { id: 'x1', remoteJid: SPAM, fromMe: true }, messageTimestamp: 160, message: { reactionMessage: { key: { id: 's1' }, text: '👍', senderTimestampMs: 160000 } } } as any]);
  ms.ingestMessages([{ key: { id: 'x2', remoteJid: NOA, fromMe: false }, messageTimestamp: 170, message: { reactionMessage: { key: { id: 'n2' }, text: '❤️', senderTimestampMs: 170000 } } } as any]);
  const ua = ms.unanswered({ since: 0, limit: 10 }) as any[];
  check('unanswered lists only the direct chat waiting on me', ua.length === 1 && ua[0].jid === NOA, ua.map((r) => r.jid));
  check('counting what is waiting, ignoring their own reaction', ua[0]?.waiting === 2 && ua[0].since === 100 && ua[0].last === 'are you coming?', ua[0]);
  check('since leaves out quieter chats', ms.unanswered({ since: 200, limit: 10 }).length === 0);
}

// WhatsApp's media encryption, built the way a sender does, opened by decryptMedia
{
  const mediaKey = crypto.getRandomValues(new Uint8Array(32));
  const plain = new TextEncoder().encode('OggS pretend voice note bytes '.repeat(40));
  const base = await crypto.subtle.importKey('raw', mediaKey, 'HKDF', false, ['deriveBits']);
  const bits = new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(32), info: new TextEncoder().encode('WhatsApp Audio Keys') }, base, 112 * 8));
  const iv = bits.slice(0, 16), ck = bits.slice(16, 48), mk = bits.slice(48, 80);
  const enc = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-CBC', iv }, await crypto.subtle.importKey('raw', ck, 'AES-CBC', false, ['encrypt']), plain));
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', await crypto.subtle.importKey('raw', mk, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']), Buffer.concat([iv, enc]))).slice(0, 10);
  const file = Buffer.concat([enc, mac]);
  check('a WhatsApp media file decrypts', Buffer.from((await decryptMedia(file, mediaKey, 'audio'))!).equals(Buffer.from(plain)));
  check('the wrong media type does not', (await decryptMedia(file, mediaKey, 'image')) === null);
  const bad = Buffer.from(file); bad[5] ^= 1;
  check('a tampered file is refused', (await decryptMedia(bad, mediaKey, 'audio')) === null);
}

// ---------- counting writes ----------
{
  const { sql: raw } = makeSql();
  initSchema(raw);
  const tally = new WriteTally();
  const sql = countingSql(raw, tally);
  const v = new Vault(Buffer.from(crypto.getRandomValues(new Uint8Array(32))));
  const st = new Store(sql, (fn) => fn(), v, tally);
  st.upsertChatNames([{ id: '123@g.us', subject: 'Hikers' }]);
  const first = tally.take();
  st.upsertChatNames([{ id: '123@g.us', subject: 'Hikers' }]);
  const second = tally.take();
  check('writes are tallied by table', first.chats > 0 && first['new:chats'] === 1, first);
  check('an unchanged group name is not written again', second['same:chats'] === 1 && !second.chats, second);
  st.upsertChatNames([{ id: '123@g.us', subject: 'Hikers 2026' }]);
  check('a renamed group is written', tally.take().chats > 0, null);
  st.upsertContacts([{ id: '972500000001@s.whatsapp.net', notify: 'Dana' }]);
  tally.take();
  st.upsertContacts([{ id: '972500000001@s.whatsapp.net', notify: 'Dana' }]);
  const c2 = tally.take();
  check('an unchanged contact is not written again', c2['same:contacts'] === 1 && !c2.contacts, c2);
  st.addAlias('111@lid', '972500000001@s.whatsapp.net');
  tally.take();
  st.addAlias('111@lid', '972500000001@s.whatsapp.net');
  const a2 = tally.take();
  check('a known alias is not written again', a2['same:alias'] === 1 && !a2.alias, a2);
  const auth = sqliteAuthState(sql, v, () => {}, tally);
  tally.take();
  await auth.state.keys.set({ session: { '972500000000.0': Buffer.from('abc') } } as any);
  await auth.state.keys.set({ session: { '972500000000.0': Buffer.from('abc') } } as any);
  const keys = tally.take();
  check('key writes are tallied by type, with unchanged ones', keys['key:session'] >= 2 && keys['new:session'] === 1 && keys['same:session'] === 1, keys);
  check('key types', keyType('app-state-sync-version-regular') === 'app-state-sync-version' && keyType('sender-key-memory-1@g.us') === 'sender-key-memory' && keyType('creds') === 'creds', null);
}

// ---------- trimming writes on an existing store ----------
{
  const { db, sql } = makeSql();
  db.exec(`CREATE TABLE meta (k TEXT PRIMARY KEY, v TEXT); CREATE TABLE account (k TEXT PRIMARY KEY, v TEXT NOT NULL);
    CREATE TABLE messages (id TEXT NOT NULL, chat TEXT NOT NULL, ts INTEGER NOT NULL, from_me INTEGER NOT NULL, sender TEXT, type TEXT NOT NULL, data BLOB NOT NULL, PRIMARY KEY (chat, id));
    CREATE INDEX messages_chat_ts ON messages (chat, ts); CREATE INDEX messages_ts ON messages (ts);
    CREATE TABLE auth (k TEXT PRIMARY KEY, data BLOB NOT NULL);`);
  const v = new Vault(Buffer.from(crypto.getRandomValues(new Uint8Array(32))));
  const before = sqliteAuthState(sql, v);
  await before.state.keys.set({ session: { '972500000002.0': Buffer.from('kept') } } as any);
  await before.saveCreds();
  initSchema(sql);
  const master = (name: string) => (db.prepare(`SELECT sql FROM sqlite_master WHERE name = ?`).get(name) as any)?.sql ?? null;
  check('an existing store loses the unused ts index', master('messages_ts') === null && master('messages_chat_ts') !== null, null);
  check('and its keys table becomes WITHOUT ROWID', /WITHOUT ROWID/i.test(master('auth')), master('auth'));
  const after = sqliteAuthState(sql, v);
  const got = await after.state.keys.get('session', ['972500000002.0']);
  check('with every key still there', Buffer.from((got as any)['972500000002.0']).toString() === 'kept' && Boolean(after.state.creds.noiseKey), got);
  initSchema(sql);
  check('and doing it again changes nothing', /WITHOUT ROWID/i.test(master('auth')), null);
}

// ---------- linking by phone number ----------
{
  const { sql } = makeSql();
  initSchema(sql);
  const v = new Vault(Buffer.from(crypto.getRandomValues(new Uint8Array(32))));
  const a = sqliteAuthState(sql, v);
  check('a fresh account is not linked', !a.isPaired(), null);
  // what Baileys' requestPairingCode does before anyone types the code
  a.state.creds.pairingCode = 'ABCD1234';
  a.state.creds.me = { id: '972500000003@s.whatsapp.net', name: '~' };
  check('asking for a phone-number code does not count as linked', !a.isPaired(), null);
  // what pair-success adds
  (a.state.creds as any).account = { details: Buffer.from('x') };
  check('the code being accepted does', a.isPaired(), null);
  const sql2 = makeSql().sql; initSchema(sql2);
  const b = sqliteAuthState(sql2, v);
  b.state.creds.me = { id: '972500000004:3@s.whatsapp.net', name: 'old' };
  check('an older link without the device record still counts', b.isPaired(), null);
}

// ---------- agent reports become GitHub issues ----------
{
  const real = globalThis.fetch;
  let sent: any = null;
  (globalThis as any).fetch = async (url: string, init: any) => { sent = { url, init, body: JSON.parse(init.body) }; return new Response(JSON.stringify({ number: 42, html_url: 'https://github.com/x/y/issues/42' }), { status: 201 }); };
  const r = await fileIssue({ GITHUB_TOKEN: 't0k' }, { kind: 'bug', title: 'sync_now times out', details: 'Called sync_now at 10:00 UTC, got still_running twice.', origin: 'https://whatsapp.finereli.com' });
  check('a report opens an issue in the default repo', sent.url === 'https://api.github.com/repos/finereli/whatsapp-mcp/issues' && r.number === 42, sent?.url);
  check('with the token, a title, labels and a footer', sent.init.headers.authorization === 'Bearer t0k' && sent.body.title === 'Bug: sync_now times out' && sent.body.labels.includes('from-agent') && sent.body.labels.includes('bug') && sent.body.body.includes('send_feedback tool on whatsapp.finereli.com'), sent.body);
  (globalThis as any).fetch = async () => new Response('no', { status: 403 });
  check('a refusal from GitHub is an error', await fileIssue({ GITHUB_TOKEN: 't' }, { kind: 'idea', title: 'xxxxx', details: 'y'.repeat(20), origin: 'https://a.b' }).then(() => false, () => true), null);
  globalThis.fetch = real;
}

// ---------- a link to one file ----------
{
  const kv = new Map<string, string>();
  const env: any = { OAUTH_KV: { put: async (k: string, v: string) => { kv.set(k, v); }, get: async (k: string) => kv.get(k) ?? null } };
  const dek = Buffer.from(crypto.getRandomValues(new Uint8Array(32)));
  const token = await mintMediaLink(env, { userId: 'u1', dek }, '123@g.us', 'MSGID');
  const got = await readMediaLink(env, token);
  check('a media link opens its one file', got?.chat === '123@g.us' && got?.id === 'MSGID' && got?.who.userId === 'u1' && got?.who.dek.equals(dek), got);
  check('and is not a session: it opens no dashboard', (await readSession(env, token)) === null, null);
  check('the stored record holds no key in the clear', ![...kv.values()].join().includes(dek.toString('base64')), null);
  check('a made-up link opens nothing', (await readMediaLink(env, token.slice(0, -2) + 'zz')) === null, null);
}

// ---------- what's new since a cursor ----------
{
  const { sql: wsql } = makeSql();
  initSchema(wsql);
  const ws = new Store(wsql, (fn) => fn(), vault);
  const A = '972540000001@s.whatsapp.net', G = '120399@g.us';
  const now = 1_800_000_000;
  ws.ingestMessages([M('n1', A, now - 100, 'first'), M('n2', G, now - 90, 'group one', false, { key: { participant: A } }), M('n3', G, now - 80, 'group two', false, { key: { participant: A } })]);
  const r1 = ws.whatsNew({ since: now - 3600, perChat: 5, maxChats: 20 });
  check('without a cursor it covers the time window', r1.total === 3 && r1.chats.length === 2, r1);
  check('most recently active chat first, messages oldest first', r1.chats[0].count === 2 && r1.chats[0].messages[0].body === 'group one' && r1.chats[0].group, r1.chats[0]);
  const c = r1.cursor;
  check('nothing new right after', ws.whatsNew({ after: c, perChat: 5, maxChats: 20 }).total === 0, null);
  // a backlog delivered late: sent long before the cursor was taken, arrives after it
  const reaction = { key: { id: 'r9', remoteJid: A, fromMe: false }, messageTimestamp: now, message: { reactionMessage: { key: { id: 'n1' }, text: '👍', senderTimestampMs: now * 1000 } } } as any;
  ws.ingestMessages([M('late', A, now - 50_000, 'sent yesterday, delivered now'), M('n4', G, now - 10, 'group three', false, { key: { participant: A } }), reaction]);
  const r2 = ws.whatsNew({ after: c, perChat: 5, maxChats: 20 });
  check('after the cursor: only what arrived since, even a late backlog', r2.total === 2 && r2.chats.flatMap((x) => x.messages.map((m) => m.body)).sort().join('|') === 'group three|sent yesterday, delivered now', r2);
  check('reactions are left out', !r2.chats.some((x) => x.messages.some((m) => m.type === 'reaction')), null);
  const r3 = ws.whatsNew({ since: now - 3600, perChat: 1, maxChats: 1 });
  check('per-chat and chat limits, with the rest counted', r3.chats.length === 1 && r3.chats[0].messages.length === 1 && r3.rest.length === 1, r3);
}

// a 403 from WhatsApp's file servers is an expired signed link: ask the phone to re-upload, like 404 and 410
{
  const real = globalThis.fetch;
  for (const status of [403, 404, 410, 500]) {
    globalThis.fetch = (async () => new Response('', { status })) as typeof fetch;
    const r: any = await downloadMedia({ url: 'https://mmg.whatsapp.net/x', key: Buffer.alloc(32).toString('base64'), k: 'image' } as any, 1e6).catch((e) => ({ threw: String(e) }));
    check(`download ${status} ${status === 500 ? 'is a plain failure' : 'counts as expired'}`, status === 500 ? !r.expired : r.expired === true, r);
  }
  globalThis.fetch = real;
}

console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exit(failed ? 1 : 0);
