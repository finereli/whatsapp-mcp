/**
 * Message store: schema, ingest from Baileys events, and the queries the MCP tools use.
 *
 * Everything sensitive is sealed with the user's Vault before it reaches SQLite. What stays readable is
 * only what the database needs to do its job: timestamps, who-sent-it as an opaque id, and message types.
 * Phone numbers and chat ids are replaced by pseudonyms (Vault.pid), so SQL can still group and join on them,
 * and the real values live inside sealed blobs. Names are therefore resolved here, in memory, from a decrypted
 * snapshot of the small tables, and search decrypts and scans (see search()).
 */
import { getContentType, normalizeMessageContent, jidNormalizedUser } from '@whiskeysockets/baileys';
import type { proto } from '@whiskeysockets/baileys';
import type { WriteTally } from './write-tally.js';
import type { Vault } from './vault.js';
import { SearchIndex, fold, forms, needsOf, queryWord, words } from './search-index.js';

// What each kind of blob is bound to, so one can't be swapped for another.
const MSG = 'm', CHAT = 'c', CONTACT = 'k', NAME = 'n', ALIAS = 'l';

interface MsgBlob { b: string; p?: string; s?: string; m?: MediaRef; t?: string } // body, push name, sender jid, media, transcript
interface ChatRec { jid: string; name?: string | null; group: 0 | 1; push?: string; pushTs?: number }
interface ContactRec { jid: string; name?: string | null; notify?: string | null }

export type MediaKind = 'image' | 'video' | 'audio' | 'document' | 'sticker';
/**
 * What it takes to fetch a message's file later: where it is on WhatsApp's CDN and the key it is encrypted with,
 * plus the message key, which asking the phone to upload it again needs once the CDN copy has expired. Kept inside
 * the sealed message blob like everything else. The file itself is never stored.
 */
export interface MediaRef {
  k: MediaKind; key: string; path?: string; url?: string; mime?: string; len?: number; name?: string;
  rk: { remoteJid: string; fromMe: boolean; participant?: string };
}

const TABLES = ['messages', 'chats', 'contacts', 'custom_names', 'alias', 'auth'] as const;

type Tx = <T>(fn: () => T) => T;

function createTables(sql: SqlStorage, tx: Tx) {
  sql.exec(`
    CREATE TABLE IF NOT EXISTS messages (
      id TEXT NOT NULL, chat TEXT NOT NULL, ts INTEGER NOT NULL, from_me INTEGER NOT NULL,
      sender TEXT, type TEXT NOT NULL, data BLOB NOT NULL,
      PRIMARY KEY (chat, id)
    );
    CREATE INDEX IF NOT EXISTS messages_chat_ts ON messages (chat, ts);
    CREATE TABLE IF NOT EXISTS chats (cid TEXT PRIMARY KEY, data BLOB NOT NULL);
    CREATE TABLE IF NOT EXISTS contacts (cid TEXT PRIMARY KEY, data BLOB NOT NULL);
    CREATE TABLE IF NOT EXISTS custom_names (cid TEXT PRIMARY KEY, data BLOB NOT NULL);
    CREATE TABLE IF NOT EXISTS alias (cid TEXT PRIMARY KEY, data BLOB NOT NULL);
    CREATE TABLE IF NOT EXISTS auth (k TEXT PRIMARY KEY, data BLOB NOT NULL) WITHOUT ROWID;
  `);
  createDerived(sql);
  trimWrites(sql, tx);
}

/**
 * Durable Objects bill each row written, and an index entry counts as a row. Two changes, both one-time:
 * - messages_ts was never used (every query filters on chat, which messages_chat_ts covers), but cost a row
 *   on every message written.
 * - auth gets rewritten as WhatsApp's encryption moves on, about once per message in a group. With a text key,
 *   SQLite keeps a hidden index beside the table, so each write was two rows. WITHOUT ROWID keeps them in one.
 */
function trimWrites(sql: SqlStorage, tx: Tx) {
  sql.exec(`DROP INDEX IF EXISTS messages_ts`);
  const auth = sql.exec<{ sql: string }>(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'auth'`).toArray()[0];
  if (!auth || /WITHOUT ROWID/i.test(auth.sql)) return;
  // all or nothing: losing this table would unlink the person's WhatsApp. If it fails, the old table stays and works.
  try {
    tx(() => {
      sql.exec(`DROP TABLE IF EXISTS auth_new`);
      sql.exec(`CREATE TABLE auth_new (k TEXT PRIMARY KEY, data BLOB NOT NULL) WITHOUT ROWID`);
      sql.exec(`INSERT INTO auth_new (k, data) SELECT k, data FROM auth`);
      sql.exec(`DROP TABLE auth`);
      sql.exec(`ALTER TABLE auth_new RENAME TO auth`);
    });
  } catch (e) {
    console.error('auth table rebuild failed, keeping the old one', e);
  }
}

/**
 * Small tables kept in step with messages, so common questions don't scan every message. Reads are cheap on
 * Durable Objects but not free, and a scan of a big history on every status check adds up.
 *
 * chat_stats: how many messages each chat has and when the latest is. Triggers keep it right whatever path
 * writes a message (insert, delete, a chat merged into another), at one extra row written per message.
 *
 * lid_senders: senders stored under a WhatsApp "lid" (an id with no phone number). When WhatsApp later says
 * which number a lid is, only these need rewriting; for everyone else there is nothing to look for.
 * It may hold ids that aren't lids (the first fill can't tell them apart); that only costs a lookup.
 */
const CHAT_STATS_AD = `CREATE TRIGGER IF NOT EXISTS chat_stats_ad AFTER DELETE ON messages BEGIN
      UPDATE chat_stats SET n = n - 1, last = COALESCE((SELECT MAX(ts) FROM messages WHERE chat = old.chat), 0) WHERE chat = old.chat;
      DELETE FROM chat_stats WHERE chat = old.chat AND n <= 0;
    END;`;

function createDerived(sql: SqlStorage) {
  const fresh = !tableExists(sql, 'chat_stats');
  sql.exec(`
    CREATE TABLE IF NOT EXISTS chat_stats (chat TEXT PRIMARY KEY, n INTEGER NOT NULL, last INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS lid_senders (sender TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS search_blocks (blk INTEGER PRIMARY KEY, chat TEXT NOT NULL, start INTEGER NOT NULL, last INTEGER NOT NULL, n INTEGER NOT NULL, bloom BLOB NOT NULL);
    CREATE INDEX IF NOT EXISTS search_blocks_chat ON search_blocks (chat, start);
    CREATE TRIGGER IF NOT EXISTS chat_stats_ai AFTER INSERT ON messages BEGIN
      INSERT INTO chat_stats (chat, n, last) VALUES (new.chat, 1, new.ts)
        ON CONFLICT (chat) DO UPDATE SET n = n + 1, last = MAX(last, excluded.last);
    END;
    ${CHAT_STATS_AD}
    CREATE TRIGGER IF NOT EXISTS chat_stats_au AFTER UPDATE OF chat, ts ON messages
      WHEN old.chat IS NOT new.chat OR old.ts IS NOT new.ts BEGIN
      UPDATE chat_stats SET n = n - 1, last = COALESCE((SELECT MAX(ts) FROM messages WHERE chat = old.chat), 0) WHERE chat = old.chat;
      DELETE FROM chat_stats WHERE chat = old.chat AND n <= 0;
      INSERT INTO chat_stats (chat, n, last) VALUES (new.chat, 1, new.ts)
        ON CONFLICT (chat) DO UPDATE SET n = n + 1, last = MAX(last, excluded.last);
    END;
  `);
  if (fresh) fillDerived(sql); // a store from before these tables: one scan, once
}

/** Build the derived tables from the messages already stored. */
function fillDerived(sql: SqlStorage) {
  sql.exec(`DELETE FROM chat_stats`);
  sql.exec(`INSERT INTO chat_stats (chat, n, last) SELECT chat, COUNT(*), MAX(ts) FROM messages GROUP BY chat`);
  sql.exec(`INSERT OR IGNORE INTO lid_senders (sender) SELECT DISTINCT sender FROM messages WHERE sender IS NOT NULL AND sender != 'me'`);
}

/** Rows a write statement changed. The cursor is drained first, since a Durable Object counts as it goes. */
const written = (c: SqlStorageCursor<any>) => { c.toArray(); return c.rowsWritten; };

const tableExists = (sql: SqlStorage, name: string) => sql.exec(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`, name).toArray().length > 0;

/** Has anything ever been stored here? Asking writes nothing, so an object that only gets asked stays free. */
export const hasSchema = (sql: SqlStorage) => tableExists(sql, 'account');

/**
 * Tables but no account, no messages and no linked phone: what an earlier version left behind for every person
 * who tried to sign up while the service was full. Safe to erase. A plaintext store from the first release has
 * no account record yet but does have messages, so it never counts.
 */
export function isLeftover(sql: SqlStorage): boolean {
  if (!hasSchema(sql) || sql.exec(`SELECT 1 FROM account WHERE k = 'record'`).toArray().length) return false;
  if (sql.exec(`SELECT 1 FROM meta WHERE k = 'paired' AND v = '1'`).toArray().length) return false;
  for (const t of ['messages', 'legacy_messages']) if (tableExists(sql, t) && sql.exec(`SELECT 1 FROM ${t} LIMIT 1`).toArray().length) return false;
  return true;
}

/** The first release stored everything in plaintext, with a `body` column. */
export function isLegacy(sql: SqlStorage): boolean {
  const row = sql.exec<{ sql: string }>(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'messages'`).toArray()[0];
  return Boolean(row && /\bbody\b/.test(row.sql));
}

/** Tables that need no key. A plaintext database from the first release is left alone until there is a key to encrypt it with. */
export function initSchema(sql: SqlStorage, tx: Tx = (fn) => fn()) {
  sql.exec(`
    CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT);
    CREATE TABLE IF NOT EXISTS account (k TEXT PRIMARY KEY, v TEXT NOT NULL);
  `);
  if (!isLegacy(sql)) createTables(sql, tx);
  sql.exec(`DELETE FROM meta WHERE k LIKE 'google_%'`);
}

/** Encrypt a plaintext database in place, all or nothing. Needs the key, so it runs at the first sign-in after an upgrade. */
export function migrateLegacy(sql: SqlStorage, vault: Vault, tx: <T>(fn: () => T) => T) {
  tx(() => {
    sql.exec(`DROP TRIGGER IF EXISTS messages_ai; DROP TRIGGER IF EXISTS messages_ad; DROP TRIGGER IF EXISTS messages_au;`);
    sql.exec(`DROP TABLE IF EXISTS messages_fts`);
    sql.exec(`DROP INDEX IF EXISTS messages_chat_ts; DROP INDEX IF EXISTS messages_ts;`); // index names outlive a table rename
    for (const t of TABLES) if (tableExists(sql, t)) sql.exec(`ALTER TABLE ${t} RENAME TO legacy_${t}`);
    // an earlier version synced names from Google; those names are ordinary custom names now
    if (tableExists(sql, 'google_contacts') && !tableExists(sql, 'legacy_custom_names')) sql.exec(`ALTER TABLE google_contacts RENAME TO legacy_custom_names`);
    createTables(sql, (fn) => fn()); // already inside tx

    const pid = (j: string) => vault.pid('jid', j);
    const lastPush = new Map<string, { p: string; ts: number }>();
    const chatJids = new Set<string>();
    for (let after = -1; ; ) {
      const rows = sql.exec<any>(
        `SELECT rowid AS rid, id, chat, ts, from_me, sender, push_name, type, body FROM legacy_messages WHERE rowid > ? ORDER BY rowid LIMIT 2000`, after,
      ).toArray();
      if (!rows.length) break;
      for (const r of rows) {
        const blob: MsgBlob = { b: r.body };
        if (r.push_name) blob.p = r.push_name;
        if (r.sender && r.sender !== 'me') blob.s = r.sender;
        sql.exec(
          `INSERT OR IGNORE INTO messages (id, chat, ts, from_me, sender, type, data) VALUES (?,?,?,?,?,?,?)`,
          r.id, pid(r.chat), r.ts, r.from_me, r.sender === 'me' ? 'me' : r.sender ? pid(r.sender) : null, r.type, vault.seal(blob, MSG),
        );
        chatJids.add(r.chat);
        if (!r.from_me && r.push_name && (lastPush.get(r.chat)?.ts ?? -1) <= r.ts) lastPush.set(r.chat, { p: r.push_name, ts: r.ts });
      }
      after = rows[rows.length - 1].rid;
    }
    fillDerived(sql);

    const seen = new Set<string>();
    if (tableExists(sql, 'legacy_chats')) {
      for (const c of sql.exec<any>(`SELECT jid, name, is_group FROM legacy_chats`).toArray()) {
        seen.add(c.jid);
        const rec: ChatRec = { jid: c.jid, name: c.name, group: c.is_group ? 1 : 0 };
        const lp = lastPush.get(c.jid);
        if (lp) { rec.push = lp.p; rec.pushTs = lp.ts; }
        sql.exec(`INSERT OR REPLACE INTO chats (cid, data) VALUES (?, ?)`, pid(c.jid), vault.seal(rec, CHAT));
      }
    }
    for (const jid of chatJids) {
      if (seen.has(jid)) continue;
      const rec: ChatRec = { jid, group: jid.endsWith('@g.us') ? 1 : 0 };
      const lp = lastPush.get(jid);
      if (lp) { rec.push = lp.p; rec.pushTs = lp.ts; }
      sql.exec(`INSERT OR IGNORE INTO chats (cid, data) VALUES (?, ?)`, pid(jid), vault.seal(rec, CHAT));
    }
    if (tableExists(sql, 'legacy_contacts')) {
      for (const c of sql.exec<any>(`SELECT jid, name, notify FROM legacy_contacts`).toArray()) {
        sql.exec(`INSERT OR REPLACE INTO contacts (cid, data) VALUES (?, ?)`, pid(c.jid), vault.seal({ jid: c.jid, name: c.name, notify: c.notify } satisfies ContactRec, CONTACT));
      }
    }
    if (tableExists(sql, 'legacy_custom_names')) {
      for (const c of sql.exec<any>(`SELECT jid, name FROM legacy_custom_names`).toArray()) {
        sql.exec(`INSERT OR REPLACE INTO custom_names (cid, data) VALUES (?, ?)`, pid(c.jid), vault.seal({ jid: c.jid, name: c.name }, NAME));
      }
    }
    if (tableExists(sql, 'legacy_alias')) {
      for (const a of sql.exec<any>(`SELECT lid, pn FROM legacy_alias`).toArray()) {
        sql.exec(`INSERT OR REPLACE INTO alias (cid, data) VALUES (?, ?)`, pid(a.lid), vault.seal({ lid: a.lid, pn: a.pn }, ALIAS));
      }
    }
    if (tableExists(sql, 'legacy_auth')) {
      for (const a of sql.exec<any>(`SELECT k, v FROM legacy_auth`).toArray()) {
        sql.exec(`INSERT OR REPLACE INTO auth (k, data) VALUES (?, ?)`, vault.pid('auth', a.k), vault.seal(a.v, 'a'));
      }
    }
    for (const t of TABLES) sql.exec(`DROP TABLE IF EXISTS legacy_${t}`);
    sql.exec(`INSERT OR REPLACE INTO meta (k, v) VALUES ('schema', '2')`);
  });
}

// ---------- names ----------

/** WhatsApp names chats it has no contact for after the number, sometimes masked ("+972∙∙∙∙∙∙∙20"). That is a placeholder, not a name. */
const isPlaceholder = (name?: string | null) => !name || /∙/.test(name) || /^[\d\s+-]*$/.test(name);
const real = (x?: string | null) => (isPlaceholder(x) ? null : (x as string));
const num = (v: unknown) => Number((v as { toNumber?: () => number })?.toNumber?.() ?? v ?? 0);
const numberLabel = (jid: string) => (jid.endsWith('@s.whatsapp.net') ? `+${jid.replace('@s.whatsapp.net', '')}` : jid);

type MediaContent = { mediaKey?: Uint8Array | string | null; directPath?: string | null; url?: string | null; mimetype?: string | null; fileLength?: unknown; fileName?: string | null };
/** The download details of a media message, or nothing if WhatsApp didn't send enough to fetch it. */
function mediaOf(k: MediaKind, c?: MediaContent | null): Omit<MediaRef, 'rk'> | undefined {
  const key = typeof c?.mediaKey === 'string' ? c.mediaKey : c?.mediaKey?.length ? Buffer.from(c.mediaKey).toString('base64') : undefined;
  if (!c || !key || !(c.directPath || c.url)) return undefined;
  const ref: Omit<MediaRef, 'rk'> = { k, key };
  if (c.directPath) ref.path = c.directPath;
  if (c.url) ref.url = c.url;
  if (c.mimetype) ref.mime = c.mimetype;
  if (num(c.fileLength)) ref.len = num(c.fileLength);
  if (c.fileName) ref.name = c.fileName;
  return ref;
}

/** What a message says, in text. Media becomes a short label so search and reading still make sense. */
export function describe(msg: proto.IWebMessageInfo): { type: string; body: string; media?: Omit<MediaRef, 'rk'> } | null {
  const m = normalizeMessageContent(msg.message);
  if (!m) return null;
  const type = getContentType(m);
  if (!type) return null;
  const cap = (s?: string | null) => (s ? ` ${s}` : '');
  switch (type) {
    case 'conversation':
      return { type: 'text', body: m.conversation ?? '' };
    case 'extendedTextMessage':
      return { type: 'text', body: m.extendedTextMessage?.text ?? '' };
    case 'imageMessage':
      return { type: 'image', body: `[image]${cap(m.imageMessage?.caption)}`, media: mediaOf('image', m.imageMessage) };
    case 'videoMessage':
      return { type: 'video', body: `[video]${cap(m.videoMessage?.caption)}`, media: mediaOf('video', m.videoMessage) };
    case 'audioMessage': {
      const s = num(m.audioMessage?.seconds);
      return { type: 'audio', body: `[${m.audioMessage?.ptt ? 'voice note' : 'audio'}${s ? ` ${s}s` : ''}]`, media: mediaOf('audio', m.audioMessage) };
    }
    case 'documentMessage':
      return { type: 'document', body: `[document: ${m.documentMessage?.fileName ?? 'file'}]${cap(m.documentMessage?.caption)}`, media: mediaOf('document', m.documentMessage) };
    case 'documentWithCaptionMessage':
      return { type: 'document', body: `[document]` };
    case 'stickerMessage':
      return { type: 'sticker', body: '[sticker]', media: mediaOf('sticker', m.stickerMessage) };
    case 'locationMessage':
    case 'liveLocationMessage':
      return { type: 'location', body: `[location${m.locationMessage?.name ? `: ${m.locationMessage.name}` : ''}]` };
    case 'contactMessage':
      return { type: 'contact', body: `[contact: ${m.contactMessage?.displayName ?? ''}]` };
    case 'pollCreationMessage':
    case 'pollCreationMessageV2':
    case 'pollCreationMessageV3':
      return { type: 'poll', body: `[poll: ${(m as any)[type]?.name ?? ''}]` };
    default:
      return null; // reactions, protocol, key distribution and other plumbing
  }
}

// ---------- search ----------


/** One search term: a word, or a quoted phrase. A trailing * on a word matches any word that starts with it. */
interface Term { tokens: string[]; prefix: boolean }

/**
 * Plain words are AND-ed; "quoted phrases" must appear in order; word* is a prefix. Every word is matched whole, case
 * and accents aside, and in Arabic and Hebrew also with "the", "and", "in" and the like written onto its front.
 */
export function parseQuery(q: string): Term[] {
  const out: Term[] = [];
  for (const raw of q.match(/"[^"]*"|\S+/g) ?? []) {
    const quoted = raw.startsWith('"');
    const prefix = !quoted && raw.endsWith('*');
    const tokens = words(quoted ? raw.replace(/"/g, '') : raw);
    if (tokens.length) out.push({ tokens, prefix });
  }
  return out;
}

function hasTerm(have: string[], t: Term): boolean {
  const n = t.tokens.length;
  outer: for (let i = 0; i + n <= have.length; i++) {
    for (let j = 0; j < n; j++) {
      const q = queryWord(t.tokens[j]), fs = forms(have[i + j]);
      const ok = j === n - 1 && t.prefix ? fs.some((f) => f.startsWith(q)) : fs.includes(q);
      if (!ok) continue outer;
    }
    return true;
  }
  return false;
}

/** Does this text satisfy every term? The cheap substring check runs first so most messages never get tokenized. */
export function matches(text: string, terms: Term[]): boolean {
  const flat = fold(text);
  if (!terms.every((t) => t.tokens.every((tok) => flat.includes(queryWord(tok))))) return false;
  const have = flat.match(/[\p{L}\p{N}]+/gu) ?? [];
  return terms.every((t) => hasTerm(have, t));
}

const transcriptSuffix = (t: string) => ` transcript: ${t}`;

export interface SearchHit { id: string; chat: string; chat_name: string; ts: number; sender: string; body: string; media: boolean }

// ---------- the store ----------

interface Snapshot { chats: Map<string, ChatRec>; contacts: Map<string, ContactRec>; customs: Map<string, string> }

export class Store {
  private snap: Snapshot | null = null;
  private stats: Map<string, { n: number; last: number }> | null = null;
  private aliasMap: Map<string, string> | null = null;

  private index: SearchIndex;
  /** Messages older than this are not stored: the account is at its size and they would be trimmed straight away. */
  private floor: number | null = null;
  /** How many arriving messages the floor turned away since the last takeSkipped(). */
  private skipped = 0;

  constructor(private sql: SqlStorage, private tx: <T>(fn: () => T) => T, private vault: Vault, private tally?: WriteTally) {
    this.index = new SearchIndex(sql, vault, (data) => vault.open<MsgBlob>(data, MSG).b);
  }

  private pj = (jid: string) => this.vault.pid('jid', jid);
  private dirty() { this.snap = null; this.stats = null; }
  /** Forget what was cached, after something outside the store changed the tables. */
  reset() { this.dirty(); this.aliasMap = null; this.index.reset(); }

  // ----- reading the small tables -----

  private snapshot(): Snapshot {
    if (this.snap) return this.snap;
    const all = <T>(table: string, aad: string) => new Map(this.sql.exec<{ cid: string; data: ArrayBuffer }>(`SELECT cid, data FROM ${table}`).toArray().map((r) => [r.cid, this.vault.open<T>(r.data, aad)] as const));
    const customs = new Map<string, string>();
    for (const [cid, r] of all<{ jid: string; name: string }>('custom_names', NAME)) customs.set(cid, r.name);
    return (this.snap = { chats: all<ChatRec>('chats', CHAT), contacts: all<ContactRec>('contacts', CONTACT), customs });
  }

  private chatStats() {
    if (this.stats) return this.stats;
    const m = new Map<string, { n: number; last: number }>();
    for (const r of this.sql.exec<{ chat: string; n: number; last: number }>(`SELECT chat, n, last FROM chat_stats`).toArray()) m.set(r.chat, { n: r.n, last: r.last });
    return (this.stats = m);
  }

  private aliases(): Map<string, string> {
    if (this.aliasMap) return this.aliasMap;
    const m = new Map<string, string>();
    for (const r of this.sql.exec<{ data: ArrayBuffer }>(`SELECT data FROM alias`).toArray()) {
      const a = this.vault.open<{ lid: string; pn: string }>(r.data, ALIAS);
      m.set(a.lid, a.pn);
    }
    return (this.aliasMap = m);
  }

  /** The best name we have for a chat or person, and whether it is only the number. */
  private nameOf(jid: string, s: Snapshot): { name: string; numberOnly: boolean } {
    const id = this.pj(jid), ch = s.chats.get(id), ct = s.contacts.get(id);
    const name = real(ch?.name) ?? real(ct?.name) ?? s.customs.get(id) ?? real(ct?.notify) ?? ch?.push ?? null;
    return name ? { name, numberOnly: false } : { name: numberLabel(jid), numberOnly: true };
  }

  private senderLabel(row: { from_me: number; sender: string | null }, blob: MsgBlob, s: Snapshot): string {
    if (row.from_me) return 'Me';
    const ct = row.sender ? s.contacts.get(row.sender) : undefined;
    const fallback = blob.s ? `+${blob.s.replace('@s.whatsapp.net', '').replace('@lid', '')}` : 'unknown';
    return real(ct?.name) ?? (row.sender ? s.customs.get(row.sender) : undefined) ?? real(ct?.notify) ?? blob.p ?? fallback;
  }

  // ----- writing -----

  private norm(jid?: string | null, alt?: string | null): string | null {
    if (!jid) return null;
    if (jid.endsWith('@lid')) {
      if (alt && !alt.endsWith('@lid')) {
        this.addAlias(jid, alt);
        return jidNormalizedUser(alt);
      }
      const pn = this.aliases().get(jidNormalizedUser(jid));
      if (pn) return pn;
    }
    return jidNormalizedUser(jid);
  }

  private getChat(jid: string): ChatRec | null {
    const r = this.sql.exec<{ data: ArrayBuffer }>(`SELECT data FROM chats WHERE cid = ?`, this.pj(jid)).toArray()[0];
    return r ? this.vault.open<ChatRec>(r.data, CHAT) : null;
  }
  private putChat(rec: ChatRec) {
    this.sql.exec(`INSERT OR REPLACE INTO chats (cid, data) VALUES (?, ?)`, this.pj(rec.jid), this.vault.seal(rec, CHAT));
  }

  addAlias(lid: string, pn: string) {
    lid = jidNormalizedUser(lid);
    pn = jidNormalizedUser(pn);
    const L = this.pj(lid), P = this.pj(pn);
    // WhatsApp repeats mappings it already sent; rewriting one costs rows written and changes nothing
    const known = this.aliases().get(lid) === pn;
    this.tally?.add(known ? 'same:alias' : 'new:alias', 1);
    if (!known) this.sql.exec(`INSERT OR REPLACE INTO alias (cid, data) VALUES (?, ?)`, L, this.vault.seal({ lid, pn }, ALIAS));
    this.aliases().set(lid, pn);
    // fold anything already stored under the lid into the phone-number jid
    const sentAsLid = written(this.sql.exec(`DELETE FROM lid_senders WHERE sender = ?`, L)) > 0;
    if (sentAsLid) for (const r of this.sql.exec<{ chat: string; id: string; data: ArrayBuffer }>(`SELECT chat, id, data FROM messages WHERE sender = ?`, L).toArray()) {
      const blob = this.vault.open<MsgBlob>(r.data, MSG);
      blob.s = pn;
      this.sql.exec(`UPDATE messages SET sender = ?, data = ? WHERE chat = ? AND id = ?`, P, this.vault.seal(blob, MSG), r.chat, r.id);
    }
    const moved = written(this.sql.exec(`UPDATE OR IGNORE messages SET chat = ? WHERE chat = ?`, P, L)) > 0;
    this.sql.exec(`DELETE FROM messages WHERE chat = ?`, L);
    if (moved) { this.index.dropChat(L); this.index.rebuildChat(P); }
    const old = this.getChat(lid);
    if (old) {
      if (!this.getChat(pn)) this.putChat({ ...old, jid: pn, group: 0 });
      this.sql.exec(`DELETE FROM chats WHERE cid = ?`, L);
    }
    this.dirty();
  }

  private editBody(chat: string, id: string, body: string, type?: string) {
    const cid = this.pj(chat);
    const r = this.sql.exec<{ ts: number; data: ArrayBuffer }>(`SELECT ts, data FROM messages WHERE chat = ? AND id = ?`, cid, id).toArray()[0];
    if (!r) return;
    const blob = this.vault.open<MsgBlob>(r.data, MSG);
    blob.b = body;
    this.index.add(cid, r.ts, body);
    this.sql.exec(`UPDATE messages SET data = ?${type ? ', type = ?' : ''} WHERE chat = ? AND id = ?`, ...[this.vault.seal(blob, MSG), ...(type ? [type] : []), cid, id]);
  }

  /**
   * A reaction is stored as its own line in the chat, at the time it was made, so an agent reading the latest
   * messages sees it as the reply it often is. One per person per message: a new emoji replaces the old one,
   * and an empty one (taking it back) removes it.
   */
  private react(chat: string, r: { target: string; fromMe: boolean; senderJid: string | null; emoji: string; ts: number; push?: string | null }): number {
    const cid = this.pj(chat);
    const sender = r.fromMe ? 'me' : r.senderJid ? this.pj(r.senderJid) : null;
    const id = `react:${r.target}:${sender ?? '?'}`;
    const old = this.sql.exec<{ ts: number }>(`SELECT ts FROM messages WHERE chat = ? AND id = ?`, cid, id).toArray()[0];
    if (old && old.ts > r.ts) return 0; // an older update arriving late
    if (!old && r.emoji && this.below(r.ts)) return 0;
    if (!r.emoji) {
      if (old) this.sql.exec(`DELETE FROM messages WHERE chat = ? AND id = ?`, cid, id);
      return 0;
    }
    const t = this.sql.exec<{ data: ArrayBuffer }>(`SELECT data FROM messages WHERE chat = ? AND id = ?`, cid, r.target).toArray()[0];
    const said = t ? this.vault.open<MsgBlob>(t.data, MSG).b : null;
    const quote = said ? ` to "${said.length > 80 ? said.slice(0, 80).trimEnd() + '…' : said}"` : ' to a message';
    const blob: MsgBlob = { b: `[reacted ${r.emoji}${quote}]` };
    if (r.push) blob.p = r.push;
    if (!r.fromMe && r.senderJid) blob.s = r.senderJid;
    // delete then insert, not INSERT OR REPLACE: a replace removes the old row without running delete triggers
    if (old) this.sql.exec(`DELETE FROM messages WHERE chat = ? AND id = ?`, cid, id);
    this.sql.exec(
      `INSERT INTO messages (id, chat, ts, from_me, sender, type, data) VALUES (?,?,?,?,?,?,?)`,
      id, cid, r.ts, r.fromMe ? 1 : 0, sender, 'reaction', this.vault.seal(blob, MSG),
    );
    if (!r.fromMe) this.noteLid(r.senderJid, sender);
    this.index.add(cid, r.ts, blob.b);
    return old ? 0 : 1;
  }

  /** Inserts new messages and applies edits/deletes and reactions. Returns how many were new. */
  ingestMessages(msgs: proto.IWebMessageInfo[]): number {
    let added = 0;
    const chatsSeen = new Map<string, { group: 0 | 1; push?: { p: string; ts: number } }>();
    // reactions wait until the batch's messages are in, so they can quote the message they react to
    const reactions: { chat: string; r: Parameters<Store['react']>[1] }[] = [];
    this.tx(() => {
      for (const msg of msgs) {
        const key = msg.key;
        if (!key?.id || !key.remoteJid || key.remoteJid === 'status@broadcast') continue;
        const chat = this.norm(key.remoteJid, (key as any).remoteJidAlt);
        if (!chat) continue;
        const isGroupChat = chat.endsWith('@g.us');
        const who = (k: proto.IMessageKey | null | undefined, participant?: string | null) =>
          k?.fromMe ? null : isGroupChat ? this.norm(k?.participant ?? participant, (k as any)?.participantAlt) : chat;
        // history sync can carry reactions on the message itself
        for (const x of msg.reactions ?? []) {
          reactions.push({ chat, r: { target: key.id, fromMe: !!x.key?.fromMe, senderJid: who(x.key), emoji: x.text ?? '', ts: Math.floor(num(x.senderTimestampMs) / 1000) || num(msg.messageTimestamp) } });
        }
        const rm = normalizeMessageContent(msg.message)?.reactionMessage;
        if (rm?.key?.id) {
          reactions.push({ chat, r: { target: rm.key.id, fromMe: !!key.fromMe, senderJid: who(key, msg.participant), emoji: rm.text ?? '', ts: Math.floor(num(rm.senderTimestampMs) / 1000) || num(msg.messageTimestamp), push: msg.pushName } });
          if (!chatsSeen.has(chat)) chatsSeen.set(chat, { group: isGroupChat ? 1 : 0 });
          continue;
        }
        const proto_ = msg.message?.protocolMessage;
        if (proto_?.key?.id) {
          if (proto_.editedMessage) {
            const body = proto_.editedMessage.conversation ?? proto_.editedMessage.extendedTextMessage?.text;
            if (body) this.editBody(chat, proto_.key.id, body);
          } else if (proto_.type === 0) {
            this.editBody(chat, proto_.key.id, '[deleted]', 'deleted');
          }
          continue;
        }
        const d = describe(msg);
        if (!d) continue;
        const isGroup = chat.endsWith('@g.us');
        const senderJid = key.fromMe
          ? 'me'
          : isGroup
            ? this.norm(key.participant ?? msg.participant, (key as any).participantAlt)
            : chat;
        const cid = this.pj(chat);
        const sender = senderJid === 'me' ? 'me' : senderJid ? this.pj(senderJid) : null;
        const ts = num(msg.messageTimestamp);
        const media: MediaRef | undefined = d.media && {
          ...d.media,
          rk: { remoteJid: key.remoteJid, fromMe: !!key.fromMe, ...(key.participant ? { participant: key.participant } : {}) },
        };

        const existing = this.sql.exec<{ sender: string | null; data: ArrayBuffer }>(`SELECT sender, data FROM messages WHERE chat = ? AND id = ?`, cid, key.id).toArray()[0];
        if (!existing && this.below(ts)) {
          // older than anything a full free account keeps: writing it would only mean deleting it again
        } else if (!existing) {
          const blob: MsgBlob = { b: d.body };
          if (msg.pushName) blob.p = msg.pushName;
          if (senderJid && senderJid !== 'me') blob.s = senderJid;
          if (media) blob.m = media;
          this.sql.exec(
            `INSERT INTO messages (id, chat, ts, from_me, sender, type, data) VALUES (?,?,?,?,?,?,?)`,
            key.id, cid, ts, key.fromMe ? 1 : 0, sender, d.type, this.vault.seal(blob, MSG),
          );
          this.noteLid(senderJid, sender);
          this.index.add(cid, ts, d.body);
          added++;
        } else if (existing.sender == null || msg.pushName || media) {
          // a repeat delivery can still fill in who sent it, their push name, or (for a message stored before media
          // was kept) how to download its file
          const blob = this.vault.open<MsgBlob>(existing.data, MSG);
          const fillPush = !blob.p && msg.pushName;
          const fillSender = existing.sender == null && sender;
          const fillMedia = !blob.m && media;
          if (fillPush || fillSender || fillMedia) {
            if (fillPush) blob.p = msg.pushName!;
            if (fillMedia) blob.m = media;
            if (fillSender && senderJid && senderJid !== 'me') blob.s = senderJid;
            this.sql.exec(`UPDATE messages SET sender = COALESCE(sender, ?), data = ? WHERE chat = ? AND id = ?`, sender, this.vault.seal(blob, MSG), cid, key.id);
            if (fillSender) this.noteLid(senderJid, sender);
          }
        }

        const seen = chatsSeen.get(chat) ?? { group: isGroup ? 1 : 0 };
        if (!key.fromMe && msg.pushName && (seen.push?.ts ?? -1) <= ts) seen.push = { p: msg.pushName, ts };
        chatsSeen.set(chat, seen);
      }
      for (const { chat, r } of reactions) added += this.react(chat, r);
      // one write per chat for the batch, not one per message
      for (const [jid, seen] of chatsSeen) {
        const old = this.getChat(jid);
        const rec: ChatRec = old ?? { jid, group: seen.group };
        let changed = !old;
        if (seen.push && seen.push.ts >= (rec.pushTs ?? -1)) { rec.push = seen.push.p; rec.pushTs = seen.push.ts; changed = true; }
        if (changed) this.putChat(rec);
      }
      this.index.flush(); // one filter write per block touched by the batch
    });
    this.dirty();
    return added;
  }

  upsertContacts(contacts: { id?: string | null; lid?: string | null; phoneNumber?: string | null; name?: string | null; notify?: string | null; verifiedName?: string | null }[]) {
    this.tx(() => {
      for (const c of contacts) {
        if (!c.id) continue;
        const pn = c.id.endsWith('@lid') ? c.phoneNumber : c.id;
        const lid = c.id.endsWith('@lid') ? c.id : c.lid;
        if (lid && pn) this.addAlias(lid, pn);
        const jid = jidNormalizedUser(pn || c.id);
        const cid = this.pj(jid);
        const old = this.sql.exec<{ data: ArrayBuffer }>(`SELECT data FROM contacts WHERE cid = ?`, cid).toArray()[0];
        const prev = old ? this.vault.open<ContactRec>(old.data, CONTACT) : null;
        const name = isPlaceholder(c.name) ? null : c.name;
        const notify = isPlaceholder(c.notify ?? c.verifiedName) ? null : (c.notify ?? c.verifiedName);
        const rec: ContactRec = { jid, name: name ?? prev?.name ?? null, notify: notify ?? prev?.notify ?? null };
        const same = Boolean(prev && prev.name === rec.name && prev.notify === rec.notify);
        this.tally?.add(same ? 'same:contacts' : 'new:contacts', 1);
        if (!same) this.sql.exec(`INSERT OR REPLACE INTO contacts (cid, data) VALUES (?, ?)`, cid, this.vault.seal(rec, CONTACT));
      }
    });
    this.dirty();
  }

  upsertChatNames(chats: { id?: string | null; name?: string | null; subject?: string | null }[]) {
    this.tx(() => {
      for (const c of chats) {
        const name = c.name ?? c.subject;
        if (!c.id || !name || isPlaceholder(name)) continue;
        const jid = this.norm(c.id) ?? c.id;
        const old = this.getChat(jid);
        // every pull fetches every group again, almost always with the name already stored
        this.tally?.add(old?.name === name ? 'same:chats' : 'new:chats', 1);
        if (old?.name === name) continue;
        const rec = old ?? { jid, group: jid.endsWith('@g.us') ? 1 : 0 } as ChatRec;
        rec.name = name;
        this.putChat(rec);
      }
    });
    this.dirty();
  }

  /**
   * Save names for numbers. An empty name removes a saved one. Keyed by jid, so a name sticks to the
   * phone number and shows up in every chat and group that person is in.
   */
  setCustomNames(rows: { jid: string; name: string }[]) {
    let saved = 0, removed = 0, withChat = 0;
    this.tx(() => {
      for (const r of rows) {
        const cid = this.pj(r.jid);
        if (r.name) {
          this.sql.exec(`INSERT OR REPLACE INTO custom_names (cid, data) VALUES (?, ?)`, cid, this.vault.seal({ jid: r.jid, name: r.name }, NAME));
          saved++;
        } else {
          removed += this.sql.exec(`DELETE FROM custom_names WHERE cid = ?`, cid).rowsWritten > 0 ? 1 : 0;
        }
        if (this.sql.exec(`SELECT 1 FROM messages WHERE chat = ? LIMIT 1`, cid).toArray().length) withChat++;
      }
    });
    this.dirty();
    return { saved, removed, withChat };
  }

  setMeta(k: string, v: string) {
    this.sql.exec(`INSERT OR REPLACE INTO meta (k, v) VALUES (?, ?)`, k, v);
  }
  getMeta(k: string): string | null {
    return this.sql.exec<{ v: string }>(`SELECT v FROM meta WHERE k = ?`, k).toArray()[0]?.v ?? null;
  }

  counts() {
    const r = this.sql.exec<{ messages: number; chats: number }>(`SELECT COALESCE(SUM(n), 0) AS messages, COUNT(*) AS chats FROM chat_stats`).toArray()[0];
    return { messages: r.messages, chats: r.chats };
  }

  // ----- keeping a free account to its size -----

  /** Turn away arriving messages older than `ts` (null: take everything). See trimTo. */
  setFloor(ts: number | null) { this.floor = ts; }
  /** How many messages the floor turned away since the last call. */
  takeSkipped(): number { const n = this.skipped; this.skipped = 0; return n; }
  private below(ts: number): boolean {
    if (this.floor === null || ts >= this.floor) return false;
    this.skipped++;
    return true;
  }

  /**
   * Keep the newest `keep` messages and delete the rest, by timestamp, since WhatsApp's history sync doesn't arrive
   * newest first. Messages sharing the cutoff's timestamp all stay, so a few more than `keep` can remain.
   *
   * Durable Objects bill each row written, so this works a chat at a time rather than a message at a time: one
   * DELETE per chat (a range on the (chat, ts) index), one chat_stats write per chat instead of the delete trigger's
   * one per message, and the search blocks that held only deleted messages dropped whole. A block straddling the
   * cutoff keeps its filter; stale bits there only cost an extra read on some searches, never a missed match.
   *
   * Returns how many messages went, and the oldest timestamp kept (null if nothing needed to go).
   */
  trimTo(keep: number): { deleted: number; floor: number | null } {
    if (keep <= 0 || this.counts().messages <= keep) return { deleted: 0, floor: null };
    // the keep-th newest timestamp: one read of the timestamps, no index needed (and none kept, since one costs a write per message)
    const cutoff = this.sql.exec<{ ts: number }>(`SELECT ts FROM messages ORDER BY ts DESC LIMIT 1 OFFSET ?`, keep - 1).toArray()[0]?.ts;
    if (cutoff === undefined) return { deleted: 0, floor: null };
    let deleted = 0;
    this.tx(() => {
      // chat_stats is kept right below, once per chat; the trigger would do it once per message
      this.sql.exec(`DROP TRIGGER IF EXISTS chat_stats_ad`);
      for (const st of this.sql.exec<{ chat: string; n: number }>(`SELECT chat, n FROM chat_stats`).toArray()) {
        const gone = this.sql.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM messages WHERE chat = ? AND ts < ?`, st.chat, cutoff).toArray()[0].n;
        if (!gone) continue;
        this.sql.exec(`DELETE FROM messages WHERE chat = ? AND ts < ?`, st.chat, cutoff);
        // what's left is the newest, so the chat's latest timestamp doesn't change
        if (gone >= st.n) this.sql.exec(`DELETE FROM chat_stats WHERE chat = ?`, st.chat);
        else this.sql.exec(`UPDATE chat_stats SET n = n - ? WHERE chat = ?`, gone, st.chat);
        this.sql.exec(`DELETE FROM search_blocks WHERE chat = ? AND last < ?`, st.chat, cutoff);
        deleted += gone;
      }
      this.sql.exec(CHAT_STATS_AD);
      // senders with nothing left can't need rewriting when their lid is resolved
      if (deleted) this.sql.exec(`DELETE FROM lid_senders WHERE sender NOT IN (SELECT DISTINCT sender FROM messages WHERE sender IS NOT NULL)`);
    });
    this.dirty();
    this.index.reset();
    return { deleted, floor: cutoff };
  }

  /** A sender stored under a lid, so a later lid-to-number mapping knows there is something to rewrite. */
  private noteLid(jid: string | null | undefined, pid: string | null) {
    if (pid && jid?.endsWith('@lid')) this.sql.exec(`INSERT OR IGNORE INTO lid_senders (sender) VALUES (?)`, pid);
  }

  // ----- queries -----

  /** Chats that have messages, with their names and activity. */
  private chatRows() {
    const s = this.snapshot();
    const rows: { jid: string; name: string; numberOnly: boolean; is_group: number; messages: number; last_ts: number }[] = [];
    for (const [cid, st] of this.chatStats()) {
      const rec = s.chats.get(cid);
      if (!rec) continue;
      const { name, numberOnly } = this.nameOf(rec.jid, s);
      rows.push({ jid: rec.jid, name, numberOnly, is_group: rec.group, messages: st.n, last_ts: st.last });
    }
    return rows;
  }

  /** One-to-one chats that are still only a phone number: no WhatsApp name, no saved name, no display name. */
  unnamedChats(limit: number) {
    const rows = this.chatRows().filter((r) => !r.is_group && r.numberOnly).sort((a, b) => b.messages - a.messages || b.last_ts - a.last_ts).slice(0, limit);
    return rows.map((r) => {
      const theirs = this.sql.exec<{ data: ArrayBuffer }>(`SELECT data FROM messages WHERE chat = ? AND from_me = 0 ORDER BY ts DESC LIMIT 1`, this.pj(r.jid)).toArray()[0];
      return { jid: r.jid, name: r.name, messages: r.messages, last_ts: r.last_ts, last_theirs: theirs ? this.vault.open<MsgBlob>(theirs.data, MSG).b : null };
    });
  }
  unnamedCount(): number {
    return this.chatRows().filter((r) => !r.is_group && r.numberOnly).length;
  }

  /** Resolve a chat reference (jid, or name/number fragment) to jids. */
  resolveChat(ref: string): { jid: string; name: string }[] {
    if (ref.includes('@')) return [{ jid: ref, name: this.chatName(ref) }];
    const q = ref.toLowerCase();
    return this.chatRows()
      .filter((r) => r.name.toLowerCase().includes(q) || r.jid.toLowerCase().includes(q))
      .sort((a, b) => b.last_ts - a.last_ts).slice(0, 10)
      .map((r) => ({ jid: r.jid, name: r.name }));
  }

  chatName(jid: string): string {
    return this.nameOf(jid, this.snapshot()).name;
  }

  listChats(query: string | undefined, limit: number) {
    const q = query?.toLowerCase();
    return this.chatRows()
      .filter((r) => !q || r.name.toLowerCase().includes(q) || r.jid.toLowerCase().includes(q))
      .sort((a, b) => b.last_ts - a.last_ts).slice(0, limit)
      .map(({ jid, name, is_group, messages, last_ts }) => ({ jid, name, is_group, messages, last_ts }));
  }

  getMessages(opts: { chat: string; before?: number; after?: number; limit: number; newestFirst?: boolean }) {
    const where = [`chat = ?`];
    const args: (string | number)[] = [this.pj(opts.chat)];
    if (opts.before) { where.push(`ts < ?`); args.push(opts.before); }
    if (opts.after) { where.push(`ts > ?`); args.push(opts.after); }
    // newest N, shown oldest-first, unless an `after` cursor asks to page forward
    const order = opts.after && !opts.before ? 'ASC' : 'DESC';
    const s = this.snapshot();
    const rows = this.sql
      .exec<{ id: string; ts: number; from_me: number; sender: string | null; type: string; data: ArrayBuffer }>(
        `SELECT id, ts, from_me, sender, type, data FROM messages WHERE ${where.join(' AND ')} ORDER BY ts ${order} LIMIT ?`,
        ...args, opts.limit,
      )
      .toArray()
      .map((r) => {
        const blob = this.vault.open<MsgBlob>(r.data, MSG);
        return { id: r.id, ts: r.ts, sender: this.senderLabel(r, blob, s), type: r.type, body: blob.b, media: Boolean(blob.m) };
      });
    return order === 'DESC' ? rows.reverse() : rows;
  }

  /**
   * Find messages for several queries in one pass, newest first. There is no index to search: the messages are
   * sealed, so this streams them out of SQLite, decrypts each one and tests it against every query still looking.
   * Decrypting is the expensive part and it happens once per message however many queries ride along, so
   * agents should batch. It stops as soon as every query has `limit` hits.
   */
  search(opts: { queries: string[]; chat?: string; since?: number; until?: number; limit: number }): { hits: SearchHit[][]; scanned: number } {
    const wants = opts.queries.map((q) => ({ terms: parseQuery(q), hits: [] as SearchHit[] }));
    const live = new Set(wants.filter((w) => w.terms.length));
    if (!live.size) return { hits: wants.map(() => []), scanned: 0 };
    if (!this.index.ready()) this.index.build(); // a store from before the index: build it once, now
    const s = this.snapshot();
    const jidOf = new Map<string, string>();
    for (const [cid, rec] of s.chats) jidOf.set(cid, rec.jid);
    const byTs = (a: SearchHit, b: SearchHit) => b.ts - a.ts;

    // the blocks that might hold a match, newest first; a block whose filter rules a query out is never read
    const blocks = this.index.candidates({
      chat: opts.chat ? this.pj(opts.chat) : undefined, since: opts.since, until: opts.until,
      needs: wants.map((w) => (w.terms.length ? needsOf(w.terms) : [])),
    });
    let scanned = 0;
    for (const b of blocks) {
      // a query is done once it has `limit` hits at least as new as anything left to read
      for (const w of live) if (w.hits.length >= opts.limit && w.hits[opts.limit - 1].ts >= b.last) live.delete(w);
      if (!live.size) break;
      const here = b.queries.map((q) => wants[q]).filter((w) => live.has(w));
      if (!here.length) continue;
      const where = [`chat = ?`, `ts >= ?`, `ts < ?`];
      const args: (string | number)[] = [b.chat, b.from, b.to];
      if (opts.since) { where.push(`ts >= ?`); args.push(opts.since); }
      if (opts.until) { where.push(`ts <= ?`); args.push(opts.until); }
      const rows = this.sql.exec<{ id: string; chat: string; ts: number; from_me: number; sender: string | null; data: ArrayBuffer }>(
        `SELECT id, chat, ts, from_me, sender, data FROM messages WHERE ${where.join(' AND ')} ORDER BY ts DESC`, ...args,
      );
      for (const row of rows) {
        scanned++;
        const blob = this.vault.open<MsgBlob>(row.data, MSG);
        for (const w of here) {
          if (!matches(blob.b, w.terms)) continue;
          const jid = jidOf.get(row.chat) ?? row.chat;
          w.hits.push({ id: row.id, chat: jid, chat_name: this.nameOf(jid, s).name, ts: row.ts, sender: this.senderLabel(row, blob, s), body: blob.b, media: Boolean(blob.m) });
        }
      }
      for (const w of here) { w.hits.sort(byTs); w.hits.length = Math.min(w.hits.length, opts.limit); }
    }
    return { hits: wants.map((w) => w.hits), scanned };
  }

  /**
   * One-to-one chats where the other person wrote last: nothing from me after their latest message. A reaction
   * of mine counts as an answer; one of theirs doesn't count as a new message. Groups, channels and broadcasts are
   * left out. Starts from chat_stats, so only chats active since `since` are read, and only their newest rows.
   */
  unanswered(opts: { since: number; limit: number }) {
    const s = this.snapshot();
    const LOOK = 20; // rows read per chat; more waiting than this shows as "20+"
    const out: { jid: string; name: string; waiting: number; more: boolean; since: number; last_ts: number; last: string }[] = [];
    for (const [cid, st] of this.chatStats()) {
      if (st.last < opts.since) continue;
      const rec = s.chats.get(cid);
      if (!rec || rec.group || !/@(s\.whatsapp\.net|lid)$/.test(rec.jid)) continue;
      const rows = this.sql.exec<{ ts: number; from_me: number; data: ArrayBuffer }>(
        `SELECT ts, from_me, data FROM messages WHERE chat = ? AND (from_me = 1 OR type != 'reaction') ORDER BY ts DESC LIMIT ?`, cid, LOOK,
      ).toArray();
      const mine = rows.findIndex((r) => r.from_me);
      const theirs = mine < 0 ? rows : rows.slice(0, mine);
      if (!theirs.length) continue;
      out.push({
        jid: rec.jid, name: this.nameOf(rec.jid, s).name,
        waiting: theirs.length, more: mine < 0 && rows.length === LOOK,
        since: theirs[theirs.length - 1].ts, last_ts: theirs[0].ts, last: this.vault.open<MsgBlob>(theirs[0].data, MSG).b,
      });
    }
    return out.sort((a, b) => b.last_ts - a.last_ts).slice(0, opts.limit);
  }

  /**
   * Messages that arrived since a cursor, grouped by chat, most recently active first. The cursor is SQLite's rowid, which counts
   * arrivals, so a backlog WhatsApp delivers late still shows up once, where a timestamp would skip it. Without a
   * cursor it falls back to messages sent in the last `since` seconds. Reactions are left out.
   * (If the newest message is deleted, SQLite can hand its rowid to the next one; that one message could be missed.)
   */
  whatsNew(opts: { after?: number; since?: number; perChat: number; maxChats: number }) {
    const s = this.snapshot();
    const cursor = this.sql.exec<{ n: number | null }>(`SELECT MAX(rowid) AS n FROM messages`).toArray()[0]?.n ?? 0;
    type Group = { cid: string; count: number; last: number };
    let groups: Group[];
    let rowsFor: (cid: string) => { id: string; ts: number; from_me: number; sender: string | null; type: string; data: ArrayBuffer }[];
    if (opts.after !== undefined) {
      const after = opts.after;
      groups = this.sql.exec<{ chat: string; n: number; last: number }>(
        `SELECT chat, COUNT(*) AS n, MAX(ts) AS last FROM messages WHERE rowid > ? AND type != 'reaction' GROUP BY chat`, after,
      ).toArray().map((r) => ({ cid: r.chat, count: r.n, last: r.last }));
      rowsFor = (cid) => this.sql.exec<any>(
        `SELECT id, ts, from_me, sender, type, data FROM messages WHERE rowid > ? AND chat = ? AND type != 'reaction' ORDER BY rowid DESC LIMIT ?`, after, cid, opts.perChat,
      ).toArray();
    } else {
      const since = opts.since ?? 0;
      groups = [];
      for (const [cid, st] of this.chatStats()) {
        if (st.last < since) continue;
        const n = this.sql.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM messages WHERE chat = ? AND ts >= ? AND type != 'reaction'`, cid, since).toArray()[0].n;
        if (n) groups.push({ cid, count: n, last: st.last });
      }
      rowsFor = (cid) => this.sql.exec<any>(
        `SELECT id, ts, from_me, sender, type, data FROM messages WHERE chat = ? AND ts >= ? AND type != 'reaction' ORDER BY ts DESC LIMIT ?`, cid, since, opts.perChat,
      ).toArray();
    }
    groups.sort((a, b) => b.last - a.last);
    const shown = groups.slice(0, opts.maxChats).map((g) => {
      const rec = s.chats.get(g.cid);
      const jid = rec?.jid ?? g.cid;
      const messages = rowsFor(g.cid).reverse().map((r) => {
        const blob = this.vault.open<MsgBlob>(r.data, MSG);
        return { id: r.id, ts: r.ts, sender: this.senderLabel(r, blob, s), type: r.type, body: blob.b, media: Boolean(blob.m) };
      });
      return { jid, name: this.nameOf(jid, s).name, group: Boolean(rec?.group), count: g.count, messages };
    });
    const rest = groups.slice(opts.maxChats).map((g) => ({ name: this.nameOf(s.chats.get(g.cid)?.jid ?? g.cid, s).name, count: g.count }));
    return { cursor, total: groups.reduce((n, g) => n + g.count, 0), chats: shown, rest };
  }

  private blobOf(chat: string, id: string): { cid: string; ts: number; blob: MsgBlob } | null {
    const cid = this.pj(chat);
    const r = this.sql.exec<{ ts: number; data: ArrayBuffer }>(`SELECT ts, data FROM messages WHERE chat = ? AND id = ?`, cid, id).toArray()[0];
    return r ? { cid, ts: r.ts, blob: this.vault.open<MsgBlob>(r.data, MSG) } : null;
  }
  private putBlob(cid: string, id: string, blob: MsgBlob) {
    this.sql.exec(`UPDATE messages SET data = ? WHERE chat = ? AND id = ?`, this.vault.seal(blob, MSG), cid, id);
  }

  /** How to download a message's file: null if there is no such message, `{}` if it has no file we can fetch. */
  media(chat: string, id: string): { ref?: MediaRef; transcript?: string } | null {
    const m = this.blobOf(chat, id);
    return m ? { ref: m.blob.m, transcript: m.blob.t } : null;
  }

  /** Where the phone re-uploaded a file to, after WhatsApp's copy expired. */
  setMediaLocation(chat: string, id: string, loc: { path?: string; url?: string }) {
    const m = this.blobOf(chat, id);
    if (!m?.blob.m) return;
    m.blob.m = { ...m.blob.m, ...loc };
    this.putBlob(m.cid, id, m.blob);
  }

  /** Keep a voice note's transcript with it, in its text too, so reading and search see what was said. */
  setTranscript(chat: string, id: string, transcript: string) {
    const m = this.blobOf(chat, id);
    if (!m) return;
    const label = m.blob.t ? m.blob.b.slice(0, m.blob.b.length - transcriptSuffix(m.blob.t).length) : m.blob.b;
    m.blob.t = transcript;
    m.blob.b = label + transcriptSuffix(transcript);
    this.tx(() => {
      this.putBlob(m.cid, id, m.blob);
      this.index.add(m.cid, m.ts, transcript);
      this.index.flush();
    });
  }
}
