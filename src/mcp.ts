/** The MCP surface: tools over the message store. Each read tops up from WhatsApp first if the store is stale. */
import { limitNoticeText, planLine } from './limits.js';
import { ext, paidPlan } from './extension.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { z } from 'zod';
import { DAILY_REPORTS, feedbackRepo, fileIssue } from './feedback.js';
import { notify } from './notify.js';
import type { Env, McpProps } from './index.js';
import type { WhatsAppStore } from './whatsapp-do.js';
import { LINK_MAX_BYTES } from './whatsapp-do.js';
import { MAX_NUMBERS, isSingleUser, mintMediaLink, unlockedNumber, unlockedStub } from './auth.js';
import { addNumber, removeNumber } from './numbers.js';
import { toJid } from './phone.js';
import { FAILURE_HINT } from './pull-outcome.js';

const STALE_MS = 10 * 60_000;
/** How long whats_new waits for WhatsApp before answering with what has arrived (other reads wait 20 seconds). */
const WHATS_NEW_WAIT_MS = 45_000;
/** What an agent hears when this number's encryption sessions with WhatsApp are broken. */
const UNDECRYPTABLE = (n: number) =>
  `${n} messages in the last sync could not be decrypted, so some chats are probably missing messages. This happens when WhatsApp's encryption session for this linked device breaks. Relinking fixes it: call relink, and the owner scans a new QR code. Stored messages are kept.`;
/** What an agent hears while a big backlog is still arriving from WhatsApp. */
const RUNNING_NOTE = (added: number) =>
  `WhatsApp is still delivering new messages (${added} so far), and the sync carries on in the background for up to 3 minutes. Call sync_now again in a minute to get the rest.`;

const epoch = (s?: string) => {
  if (!s) return undefined;
  const t = Date.parse(s);
  if (Number.isNaN(t)) throw new Error(`Cannot parse date "${s}" - use ISO format like 2026-03-01`);
  return Math.floor(t / 1000);
};
/** Search results are for skimming; a long broadcast shouldn't flood the context. get_messages has the full text. */
const clip = (s: string, n = 400) => (s.length > n ? `${s.slice(0, n)}... [+${s.length - n} chars]` : s);
const oneLine = (s: string, n: number) => clip(s.replace(/\s+/g, ' ').trim(), n);
const text = (t: string) => ({ content: [{ type: 'text' as const, text: t }] });

/**
 * WhatsApp doesn't give this server every contact name, so some chats are only a phone number. The
 * server doesn't manage contacts; whatever contacts tool the agent already has does the lookup. This
 * line goes wherever an agent might be stuck on a name it can't find, because that's when it helps.
 */
const NAME_HINT =
  `Can't find someone by name? Some chats are known only by phone number. Call unnamed_chats, match those numbers against the user's contacts ` +
  `if you can reach them (a Google Contacts or Gmail tool, for example), and save what you find with set_contact_names. Searching by name works after that.`;

type Rows = Record<string, any>[];

/** Messages with a file carry their id, which get_media and transcribe_audio take. */
const mediaTag = (r: Record<string, any>, chat?: string) => (r.media ? ` (media id: ${r.id}${chat ? ` in ${chat}` : ''})` : '');
const TEXTUAL = /^(text\/|application\/(json|xml|csv)\b)/;

const displayNumber = (jid: string) => (jid.endsWith('@s.whatsapp.net') ? `+${jid.replace('@s.whatsapp.net', '')}` : jid);

function buildServer(wa: DurableObjectStub<WhatsAppStore>, env: Env, origin: string, TZ: string, who: McpProps, numbers: { slot: number; label: string }[] = [{ slot: 1, label: 'Main' }]) {
  const userId = who.userId;
  // More than one WhatsApp number: every tool takes an optional `number`, and `wa` points at the one asked for.
  // A server lives for one request, which is one tool call, so switching `wa` per call is safe.
  const main = wa;
  let slot = 1;
  const multi = numbers.length > 1;
  let firstCallSeen = false;
  const account = (main as { id?: { toString(): string } }).id?.toString() ?? '';
  const NUMBER_TOOLS_SKIP = new Set([...(ext().accountTools ?? []), 'send_feedback', 'whatsapp_numbers', 'add_whatsapp_number', 'link_whatsapp_number', 'rename_whatsapp_number', 'unlink_whatsapp_number', 'remove_whatsapp_number']);
  const pickNumber = (v?: string | number) => {
    if (v === undefined || v === '') return 1;
    const s = String(v).trim().toLowerCase();
    return numbers.find((n) => String(n.slot) === s || n.label.toLowerCase() === s)?.slot ?? null;
  };
  const canTranscribe = Boolean(env.AI);
  const fmt = new Intl.DateTimeFormat('sv-SE', { timeZone: TZ, dateStyle: 'short', timeStyle: 'short' });
  const when = (ts: number) => fmt.format(new Date(ts * 1000));
  const server = new McpServer(
    { name: 'whatsapp-mcp', version: '0.0.1' },
    {
      instructions:
        `Access to the user's WhatsApp history. It can read and search messages and save names for phone numbers; it cannot send anything. Timestamps are ${TZ}. ` +
        `Each read first pulls anything new from WhatsApp if the store is more than a few minutes old. ` +
        `Use list_chats to find a chat, get_messages to read it, search_messages to find things across chats, unanswered_chats for direct messages still waiting on a reply. ` +
        `Photos, voice notes, videos, documents and stickers show as labels with a media id; get_media fetches the file` +
        `${canTranscribe ? ' and transcribe_audio turns voice notes into text' : ''}. ${NAME_HINT}` +
        (multi ? ` This user has ${numbers.length} WhatsApp numbers (${numbers.map((n) => n.label).join(', ')}). Pass \`number\` to any tool to pick one; without it, tools use ${numbers[0].label}. whatsapp_numbers lists them.` : '') +
        (paidPlan(env) ? ` The free plan keeps each number's newest messages and a paid plan (${paidPlan(env)!.price}) keeps everything; if the owner hits that limit or asks about paying: ${paidPlan(env)!.hint}` : '') +
        (isSingleUser(env) ? '' : ` The user can link up to ${MAX_NUMBERS} WhatsApp numbers: whatsapp_numbers lists them, and add_whatsapp_number and link_whatsapp_number link another.`),
      maxToolInputElements: 10_000,
    },
  );

  // One log line per tool call: which tool and how long it took. Never arguments or results.
  const register = server.registerTool.bind(server) as (...a: any[]) => any;
  (server as any).registerTool = (name: string, config: any, handler: (...a: any[]) => Promise<any>) => {
    const pickable = multi && !NUMBER_TOOLS_SKIP.has(name);
    if (pickable) config = { ...config, inputSchema: { ...(config.inputSchema ?? {}), number: z.string().optional().describe(`Which WhatsApp number: ${numbers.map((n) => `"${n.label}"`).join(', ')}. Default: ${numbers[0].label}.`) } };
    return register(name, config, async (...args: any[]) => {
      const t0 = Date.now();
      let ok = false;
      try {
        if (pickable) {
          const s = pickNumber(args[0]?.number);
          if (s === null) return { ...text(`No number called "${args[0]?.number}". This account has: ${numbers.map((n) => n.label).join(', ')}.`), isError: true };
          slot = s;
          wa = s === 1 ? main : await unlockedNumber(env, who, s);
        }
        // an extension's moment before each call, e.g. to take a payment its webhook hasn't reported, before a pull could trim
        await ext().beforeToolCall?.(env, userId).catch(() => {});
        const r = await handler(...args); ok = !r?.isError;
        if (ok && !firstCallSeen && !NUMBER_TOOLS_SKIP.has(name)) { // the first real use of a number, for stats; never in the way
          firstCallSeen = true;
          try { await wa.firstCall(); } catch {}
        }
        return r;
      }
      // `a` is the account's object id, the same id Cloudflare logs for the object: no name, number or content
      finally { console.log(JSON.stringify({ tool: name, ms: Date.now() - t0, ok, a: account, n: slot })); }
    });
  };

  /** Was WhatsApp still delivering when the last fresh() answered? */
  let stillDelivering = false;
  /** Top up from WhatsApp; never let a failed pull block reading what we already have. */
  const fresh = async (waitMs?: number): Promise<string> => {
    stillDelivering = false;
    let notice = '';
    try {
      if (!(await wa.isPaired())) return slot === 1 ? `WhatsApp is not linked yet. Open ${origin}/setup to scan the QR code.\n\n` : `This number is not linked yet: link_whatsapp_number links it.\n\n`;
      // once per account, and kept even if the refresh below fails. Asking the registry for an email happens only
      // when a notice is due, so it's one call per account, not one per tool call.
      const n = await wa.pendingNotice();
      if (n) {
        const emailed = n.skipIfEmail && (await env.REGISTRY.get(env.REGISTRY.idFromName('seats')).email(userId).catch(() => null));
        await wa.markNotice();
        if (!emailed) notice = `${n.text}\n\n`;
      }
      const r = await wa.pullIfStale(STALE_MS, waitMs);
      stillDelivering = Boolean(r?.running);
      // broken encryption sessions lose messages silently, so say it on every read until a pull comes through clean
      const u = await wa.undecryptable().catch(() => null); // an object still on the previous code has no undecryptable
      if (u) notice += `(${UNDECRYPTABLE(u.n)})\n\n`;
      // trimming, or a grace period ending: news the owner may want to act on, so the agent hears it unasked
      const lim = await wa.limitNotice().catch(() => null); // an object still on the previous code has no limitNotice
      if (lim) notice += `${limitNoticeText(lim, paidPlan(env))}\n\n`;
      return notice + (r?.running ? `(${RUNNING_NOTE(r.added)} What follows may be missing the newest messages.)\n\n` : '');
    } catch (e: any) {
      return notice + `(could not refresh from WhatsApp: ${e?.message}; showing stored messages)\n\n`;
    }
  };

  server.registerTool(
    'list_chats',
    {
      description:
        'List chats (DMs and groups), most recently active first. Optionally filter by name or number fragment. ' +
        "If a person you're looking for isn't here by name, they may be a chat known only by number: see unnamed_chats.",
      inputSchema: { query: z.string().optional(), limit: z.number().int().min(1).max(100).default(30) },
    },
    async ({ query, limit }) => {
      const note = await fresh();
      const rows = (await wa.listChats(query, limit)) as Rows;
      if (!rows.length) return text(note + `No chats found${query ? ` matching "${query}"` : ''}. ${query ? NAME_HINT : ''}`.trimEnd());
      return text(
        note + rows.map((r) => `${r.name}${r.is_group ? ' [group]' : ''} | ${r.messages} msgs | last ${when(r.last_ts)} | ${r.jid}`).join('\n'),
      );
    },
  );

  server.registerTool(
    'get_messages',
    {
      description:
        'Read messages from one chat, oldest first. `chat` is a jid from list_chats or a name/number fragment. ' +
        'By default returns the most recent messages; pass `before` to page back in time or `after` to page forward.',
      inputSchema: {
        chat: z.string(),
        limit: z.number().int().min(1).max(500).default(50),
        before: z.string().optional().describe('ISO date/time; only messages before this'),
        after: z.string().optional().describe('ISO date/time; only messages after this'),
      },
    },
    async ({ chat, limit, before, after }) => {
      const note = await fresh();
      const matches = (await wa.resolveChat(chat)) as { jid: string; name: string }[];
      if (!matches.length) return text(note + `No chat matches "${chat}". Try list_chats. ${NAME_HINT}`);
      if (matches.length > 1 && !chat.includes('@')) {
        return text(note + `"${chat}" matches several chats, pick one by jid:\n` + matches.map((m) => `${m.name} | ${m.jid}`).join('\n'));
      }
      const rows = (await wa.getMessages({ chat: matches[0].jid, limit, before: epoch(before), after: epoch(after) })) as Rows;
      const head = `# ${matches[0].name} (${rows.length} messages)\n`;
      return text(note + head + rows.map((r) => `[${when(r.ts)}] ${r.sender}: ${r.body}${mediaTag(r)}`).join('\n'));
    },
  );

  server.registerTool(
    'search_messages',
    {
      description:
        'Search all messages (or one chat) for words, newest matches first. Words are matched whole, ignoring case and accents; several words must all appear; ' +
        '"quoted words" must appear together in order; a trailing * matches word starts (flight* finds flights). ' +
        'Messages are stored encrypted, so each search decrypts the history, which takes a few seconds. Put every search you need in `queries` ' +
        'and the cost is paid once for all of them. To find everything with a person, use list_chats to get their chat. If nobody by that name exists, see unnamed_chats.',
      inputSchema: {
        queries: z.array(z.string()).min(1).max(20).optional().describe('Several searches at once. Results come back grouped by query.'),
        query: z.string().optional().describe('One search. Same as queries with a single item.'),
        chat: z.string().optional().describe('Restrict to one chat (jid or name fragment)'),
        since: z.string().optional(),
        until: z.string().optional(),
        limit: z.number().int().min(1).max(200).default(30).describe('Most matches to return for each query'),
      },
    },
    async ({ queries, query, chat, since, until, limit }) => {
      const qs = [...(queries ?? []), ...(query ? [query] : [])].filter((q) => q.trim());
      if (!qs.length) return text('Give at least one search in `queries`.');
      const note = await fresh();
      let chatJid: string | undefined;
      if (chat) {
        const m = (await wa.resolveChat(chat)) as { jid: string }[];
        if (!m.length) return text(note + `No chat matches "${chat}". ${NAME_HINT}`);
        chatJid = m[0].jid;
      }
      const r = await wa.search({ queries: qs, chat: chatJid, since: epoch(since), until: epoch(until), limit });
      const { hits } = r;
      const lines = (rows: typeof hits[number]) => rows.map((r) => `[${when(r.ts)}] ${r.chat_name} | ${r.sender}: ${clip(r.body)}${mediaTag(r, r.chat)}`).join('\n');
      const none = `No matches. If you were looking for something a particular person said, they may be saved only as a number. ${NAME_HINT}`;
      // a free account that was trimmed: older matches aren't missing by accident, and the agent should say why
      const { keptFrom, price, hint } = r as { keptFrom?: number | null; price?: string | null; hint?: string | null };
      const trimmed = keptFrom ? `\n\nThis number is on the free plan, which keeps only its newest messages: nothing from before ${new Date(keptFrom * 1000).toISOString().slice(0, 10)} is stored, so older matches can't be found here.${price ? ` The paid plan (${price}) keeps every message. ${hint ?? ''}`.trimEnd() : ''}` : '';
      if (qs.length === 1) return text(note + (hits[0].length ? lines(hits[0]) : none) + trimmed);
      return text(note + qs.map((q, i) => `## ${q} (${hits[i].length} match${hits[i].length === 1 ? '' : 'es'})\n${hits[i].length ? lines(hits[i]) : 'No matches.'}`).join('\n\n') + trimmed);
    },
  );

  server.registerTool(
    'unanswered_chats',
    {
      description:
        'Direct (one-to-one) chats where the other person wrote last and the user has not replied, most recent first. Groups are left out. ' +
        "A reaction from the user counts as a reply. Each row says how many messages are waiting, since when, and the last one. " +
        'Looks at chats active in the last 14 days unless `since` says otherwise.',
      inputSchema: {
        since: z.string().optional().describe('ISO date; only chats with a message at or after this. Default: 14 days ago'),
        limit: z.number().int().min(1).max(100).default(30),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ since, limit }) => {
      const note = await fresh();
      const from = epoch(since) ?? Math.floor(Date.now() / 1000) - 14 * 86400;
      const rows = (await wa.unanswered({ since: from, limit })) as Rows;
      if (!rows.length) return text(note + `No direct chats are waiting on a reply since ${when(from)}.`);
      const lines = rows.map(
        (r) => `${r.name} | ${r.waiting}${r.more ? '+' : ''} waiting since ${when(r.since)} | last ${when(r.last_ts)}: "${oneLine(r.last, 160)}" | ${r.jid}`,
      );
      return text(note + `${rows.length} direct chats waiting on a reply:\n${lines.join('\n')}`);
    },
  );

  server.registerTool(
    'whats_new',
    {
      description:
        'Messages that arrived since you last checked, across all chats, groups included, most recently active first, with the latest few from each. ' +
        'The answer ends with a cursor: pass it next time to get only what arrived after this call, with no repeats and nothing skipped, even when ' +
        'WhatsApp delivers a backlog late. Without a cursor it covers the last `hours` (default 24). Use it for regular check-ins, such as ' +
        'keeping a list of what needs a reply, instead of reading every chat. Reactions are left out.',
      inputSchema: {
        cursor: z.string().optional().describe('The cursor from your last whats_new call'),
        hours: z.number().int().min(1).max(168).default(24).describe('Without a cursor: how far back to look'),
        per_chat: z.number().int().min(1).max(30).default(5).describe('Latest messages to show from each chat'),
        max_chats: z.number().int().min(1).max(50).default(20),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ cursor, hours, per_chat, max_chats }) => {
      // WhatsApp hands over a backlog oldest first, so an answer given mid-backlog is missing exactly the newest
      // messages, which are the point of this tool. Wait longer than other reads do (a day's backlog fits).
      const note = await fresh(WHATS_NEW_WAIT_MS);
      const after = cursor && /^c\d+$/.test(cursor) ? Number(cursor.slice(1)) : undefined;
      if (cursor && after === undefined) return { ...text(`"${cursor}" isn't a cursor from whats_new. Leave it out to look back by hours.`), isError: true };
      const since = Math.floor(Date.now() / 1000) - hours * 3600;
      const r = (await wa.whatsNew({ after, since, perChat: per_chat, maxChats: max_chats })) as {
        cursor: number; total: number; rest: { name: string; count: number }[];
        chats: { jid: string; name: string; group: boolean; count: number; messages: Record<string, any>[] }[];
      };
      const next = `Next time, pass cursor "c${r.cursor}" to get only what arrives after this.`;
      const span = after !== undefined ? 'since your last check' : `in the last ${hours} hours`;
      // never a plain "nothing new" while the newest messages may not have arrived yet
      if (!r.total && stillDelivering) return text(`WhatsApp is still delivering a backlog of older messages, so nothing ${span} has arrived yet. That doesn't mean nothing was sent: call whats_new again in a minute${after !== undefined ? ' with the same cursor' : ''}. ${next}`);
      if (!r.total) return text(note + `Nothing new ${span}. ${next}`);
      const blocks = r.chats.map((c) => {
        const head = `## ${c.name}${c.group ? ' [group]' : ''} | ${c.count} new | ${c.jid}`;
        const older = c.count > c.messages.length ? `(${c.count - c.messages.length} earlier new messages not shown; get_messages has them)\n` : '';
        return head + '\n' + older + c.messages.map((m) => `[${when(m.ts)}] ${m.sender}: ${m.body}${mediaTag(m, c.jid)}`).join('\n');
      });
      const rest = r.rest.length ? `\n\n${r.rest.length} more chats with new messages: ${r.rest.map((x) => `${x.name} (${x.count})`).join(', ')}` : '';
      return text(note + `${r.total} new messages in ${r.chats.length + r.rest.length} chats ${span}.\n\n${blocks.join('\n\n')}${rest}\n\n${next}`);
    },
  );

  /** A chat for the media tools: a jid as shown, or a name that matches exactly one chat. */
  const oneChat = async (chat: string): Promise<{ jid: string } | { error: string }> => {
    const m = (await wa.resolveChat(chat)) as { jid: string; name: string }[];
    if (!m.length) return { error: `No chat matches "${chat}". Pass the jid shown with the media id.` };
    if (m.length > 1 && !chat.includes('@')) return { error: `"${chat}" matches several chats, pass the jid:\n` + m.map((c) => `${c.name} | ${c.jid}`).join('\n') };
    return { jid: m[0].jid };
  };

  server.registerTool(
    'get_media',
    {
      description:
        'Fetch the file behind a photo, sticker, voice note, audio, video or document. Take `message_id` from the "(media id: ...)" in get_messages or ' +
        'search_messages, and `chat` from the same place (the chat you read, or the jid after "in"). Images and stickers come back as images, short audio as ' +
        'audio, small text documents as text. Videos, PDFs and other large files come back as a download link that works for 10 minutes, because passing ' +
        'the file itself would fill the conversation: give the link to the user, or fetch it if you can read files from the web. Files over 25 MB can only be opened in WhatsApp. ' +
        "WhatsApp keeps files for a few weeks; for older ones the phone is asked to upload the file again, which only works while it is online and still has it." +
        (canTranscribe ? ' For what a voice note says, transcribe_audio is cheaper than fetching the audio.' : ''),
      inputSchema: {
        chat: z.string().describe('Chat jid, or a name that matches one chat'),
        message_id: z.string().describe('The media id shown next to the message'),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ chat, message_id }) => {
      const c = await oneChat(chat);
      if ('error' in c) return text(c.error);
      const info = await wa.mediaInfo(c.jid, message_id);
      if (!info.ok) return { content: [{ type: 'text' as const, text: `Could not get that file: ${info.error}.` }], isError: true };
      const how = embeddable(info.kind, info.mime.split(';')[0].trim(), info.size) ? 'embed' : 'link';
      console.log(JSON.stringify({ media: info.kind, kb: info.size ? Math.ceil(info.size / 1024) : null, how })); // what people fetch; no names or content
      if (how === 'link' && info.size && info.size > LINK_MAX_BYTES) {
        const mb = (info.size / 1048576).toFixed(1);
        return text(`${info.kind}${info.name ? ` "${info.name}"` : ''}, ${mb} MB: bigger than the ${LINK_MAX_BYTES / 1048576} MB this server can fetch. The user can open it in WhatsApp on their phone.`);
      }
      if (how === 'link') {
        const token = await mintMediaLink(env, { userId: who.userId, dek: Buffer.from(who.dek, 'base64') }, c.jid, message_id, slot);
        const about = `${info.kind}${info.name ? ` "${info.name}"` : ''}, ${info.mime.split(';')[0].trim()}${info.size ? `, ${Math.ceil(info.size / 1024)} KB` : ''}`;
        const extra = info.kind === 'audio' && canTranscribe ? ' For what it says, use transcribe_audio instead.' : '';
        return text(`${about}. Too big to pass into this conversation, so here is a link that downloads it for the next 10 minutes: ${origin}/media/${token}${extra}`);
      }
      const r = await wa.fetchMedia(c.jid, message_id);
      if (!r.ok) return { content: [{ type: 'text' as const, text: `Could not get that file: ${r.error}.` }], isError: true };
      const mime = r.mime.split(';')[0].trim();
      const about = { type: 'text' as const, text: `${r.kind}${r.name ? ` "${r.name}"` : ''}, ${mime}, ${Math.ceil(r.size / 1024)} KB${r.reuploaded ? ' (uploaded again by the phone)' : ''}` };
      if (r.kind === 'image' || r.kind === 'sticker') return { content: [about, { type: 'image' as const, data: r.data, mimeType: mime }] };
      if (r.kind === 'audio') return { content: [about, { type: 'audio' as const, data: r.data, mimeType: mime }] };
      const uri = `whatsapp://media/${encodeURIComponent(c.jid)}/${encodeURIComponent(message_id)}`;
      const resource = TEXTUAL.test(mime) ? { uri, mimeType: mime, text: Buffer.from(r.data, 'base64').toString('utf8') } : { uri, mimeType: mime, blob: r.data };
      return { content: [about, { type: 'resource' as const, resource }] };
    },
  );

  if (canTranscribe) {
    server.registerTool(
      'transcribe_audio',
      {
        description:
          'Turn voice notes and audio messages in one chat into text. Take the ids from the "(media id: ...)" next to [voice note] or [audio] in get_messages ' +
          'or search_messages, and put every one you need from a chat in one call. A transcript is kept with its message, so asking again is free, and ' +
          'get_messages and search_messages show and find its words afterwards. Transcription runs on a speech model at Cloudflare, where this server runs.',
        inputSchema: {
          chat: z.string().describe('Chat jid, or a name that matches one chat'),
          message_ids: z.array(z.string()).min(1).max(20).describe('Media ids of the voice notes'),
        },
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      },
      async ({ chat, message_ids }) => {
        const c = await oneChat(chat);
        if ('error' in c) return text(c.error);
        const rows = await wa.transcribeAudio(c.jid, message_ids);
        return text(rows.map((r) => (r.ok ? `${r.id}: ${r.text}` : `${r.id}: could not transcribe (${r.text})`)).join('\n\n'));
      },
    );
  }

  server.registerTool(
    'unnamed_chats',
    {
      description:
        'One-to-one chats that are known only by phone number, busiest first, with the last thing the other person said so you can tell who they are. ' +
        "Use this when a person can't be found by name. Match the numbers against the user's contacts (for example with a Google Contacts or Gmail tool), " +
        'then save the names with set_contact_names. Most of these are one-off messages from people who were never saved, so it is normal for many to stay unnamed.',
      inputSchema: { limit: z.number().int().min(1).max(200).default(50) },
      annotations: { readOnlyHint: true },
    },
    async ({ limit }) => {
      const rows = (await wa.unnamedChats(limit)) as Rows;
      if (!rows.length) return text('Every chat has a name.');
      const lines = rows.map((r) => {
        const said = r.last_theirs ? ` | they last said: "${oneLine(r.last_theirs, 120)}"` : '';
        return `${displayNumber(r.jid)} | ${r.messages} msgs | last ${when(r.last_ts)}${said}`;
      });
      return text(`${rows.length} chats known only by number (use the number as given with set_contact_names):\n${lines.join('\n')}`);
    },
  );

  server.registerTool(
    'set_contact_names',
    {
      description:
        'Save names for phone numbers, so chats and group messages from them show a name instead of a number. ' +
        "Only save names you actually found, in the user's contacts or in the conversation itself. Never guess. " +
        'Numbers can be in any format (+972 52-421-9320, 052-421-9320) or the form shown by unnamed_chats. An empty name removes a saved name. ' +
        'This only changes how names display on this server. It sends nothing to WhatsApp.',
      inputSchema: {
        names: z
          .array(
            z.object({
              number: z.string().describe('Phone number in any format, or a jid'),
              name: z.string().describe('The name to show. Empty string removes a saved name.'),
            }),
          )
          .min(1)
          .max(200),
      },
      annotations: { idempotentHint: true, destructiveHint: false },
    },
    async ({ names }) => {
      const rows: { jid: string; name: string }[] = [];
      const bad: string[] = [];
      for (const n of names) {
        const raw = n.number.trim();
        const jid = raw.includes('@') ? raw : toJid(raw, env.DEFAULT_COUNTRY_CODE);
        const name = n.name.trim().slice(0, 100);
        // a number or a masked placeholder isn't a name
        if (!jid || /∙/.test(name) || (name && /^[\d\s+-]*$/.test(name))) bad.push(raw);
        else rows.push({ jid, name });
      }
      const r = rows.length ? await wa.setNames(rows) : { saved: 0, removed: 0, withChat: 0 };
      const parts = [
        `Saved ${r.saved} name${r.saved === 1 ? '' : 's'}${r.removed ? `, removed ${r.removed}` : ''}. ${r.withChat} of ${rows.length} numbers have a chat here.`,
      ];
      if (bad.length) {
        parts.push(
          `Skipped ${bad.length} you gave that I couldn't use: ${bad.join(', ')}. A number needs a country code (or the server needs DEFAULT_COUNTRY_CODE set), and a name can't be a number.`,
        );
      }
      return text(parts.join(' '));
    },
  );

  // a deployment's own tools (see extension.ts), e.g. buying a paid plan
  ext().tools?.(server, { env, origin, userId, main, when, text });

  server.registerTool(
    'link_status',
    {
      description: 'Is WhatsApp linked, when was the last pull, and how much is stored. Use this first if anything looks wrong.',
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    async () => {
      const i = await wa.linkInfo();
      const dm = i.contact ? ` The operator is @${i.contact} on X.` : '';
      const plan = planLine(i, i.messages ?? 0);
      if (i.rejected && !i.paired) {
        // turned away by an earlier version, before free accounts kept their newest messages instead
        return text(`Not linked. An earlier version of this service turned this history away for size (${i.rejected.messages.toLocaleString()} messages) and unlinked the phone. That no longer happens: link again at ${origin}/setup and ${i.limits.messages ? `the newest ${i.limits.messages.toLocaleString()} messages are kept` : 'it will be kept'}.${plan ? ` ${plan}` : ''}`);
      }
      if (!i.paired) return text(`Not linked. The owner needs to scan a QR code at ${origin}/setup.${i.messages ? ` The ${i.messages} messages already stored are kept.` : ''}`);
      const last = i.lastPull ? when(Math.floor(i.lastPull / 1000)) : 'never';
      const failure = i.failure ? ` The last attempt, ${when(Math.floor(i.failure.at / 1000))}, failed (${i.failure.reason}). ${FAILURE_HINT}` : '';
      const unnamed = i.unnamed ? ` ${i.unnamed} chats are known only by phone number (see unnamed_chats).` : '';
      const broken = i.undecryptable ? ` ${UNDECRYPTABLE(i.undecryptable.n)}` : '';
      const full = i.full ? ` This account has reached the storage limit (${i.limits.mb} MB), so new messages are no longer being added.${dm}` : '';
      return text(`Linked. Last pull ${last}.${failure} Stored: ${i.messages} messages across ${i.chats} chats.${plan ? ` ${plan}` : ''}${unnamed}${broken}${full} To link a different phone or fix a broken session, call relink.`);
    },
  );

  server.registerTool(
    'relink',
    {
      description:
        'Unlink the current WhatsApp session and start over. Stored messages are kept. The owner must then open the returned URL and scan a QR code with their phone, which an agent cannot do for them. ' +
        'Use when link_status says not linked, or the owner asks to relink or re-import history.',
      inputSchema: {},
      annotations: { destructiveHint: true },
    },
    async () => {
      await wa.logout();
      return text(`Unlinked. Ask the owner to open ${origin}/setup and scan the QR code (WhatsApp > Settings > Linked Devices > Link a Device). History is re-imported on the new link; stored messages are kept.`);
    },
  );

  server.registerTool(
    'sync_now',
    {
      description: 'Force a pull of new messages from WhatsApp right now and report how many arrived.',
      inputSchema: {},
    },
    async () => {
      if (!(await wa.isPaired())) return text(`WhatsApp is not linked yet. Open ${origin}/setup to scan the QR code.`);
      const r = await wa.pullFor();
      const c = await wa.counts();
      if (r.failed) return { ...text(`Sync failed (${r.reason}). ${FAILURE_HINT} Store holds ${c.messages} messages across ${c.chats} chats.`), isError: true };
      if (r.running) return text(`${RUNNING_NOTE(r.added)} Store now holds ${c.messages} messages across ${c.chats} chats.`);
      return text(`Pulled ${r.added} new messages in ${(r.ms / 1000).toFixed(1)}s (${r.reason}). Store now holds ${c.messages} messages across ${c.chats} chats.`);
    },
  );

  /** Small, model-readable files go in the result; anything that would flood the conversation goes by link. */
  function embeddable(kind: string, mime: string, size?: number) {
    if (kind === 'image' || kind === 'sticker') return !size || size <= 3 * 1024 * 1024;
    if (kind === 'audio') return Boolean(size) && size! <= 1024 * 1024;
    if (TEXTUAL.test(mime)) return Boolean(size) && size! <= 200 * 1024;
    return false; // videos, PDFs, everything else
  }

  // ---------- the person's numbers: the agent can do everything the page can ----------
  if (!isSingleUser(env)) {
    const stubFor = async (s: number) => (s === 1 ? main : await unlockedNumber(env, who, s));
    const digits = (v: string) => v.replace(/\D/g, '');
    // a label, a slot, or the phone number itself (people often think in numbers, not labels)
    const findNumber = async (v: string): Promise<{ slot: number; label: string } | null> => {
      const s = pickNumber(v);
      if (s !== null) return numbers.find((n) => n.slot === s) ?? null;
      const d = digits(v);
      if (d.length < 6) return null;
      for (const n of numbers) {
        const phone = await (await stubFor(n.slot)).linkInfo().then((i: any) => i.phone as string | null).catch(() => null);
        if (phone && digits(phone).endsWith(d)) return n;
      }
      return null;
    };
    const which = z.string().describe(`Which number: its label (${numbers.map((n) => `"${n.label}"`).join(', ')}) or the phone number.`);
    const unknown = (v: string) => ({ ...text(`No number matching "${v}". This account has: ${numbers.map((n) => n.label).join(', ')}. whatsapp_numbers lists them with their phone numbers.`), isError: true });
    const linkPage = (slot: number) => `${origin}/?n=${slot}&link=qr`;

    server.registerTool(
      'whatsapp_numbers',
      {
        description: `The WhatsApp numbers on this account (up to ${MAX_NUMBERS}): each one's label, phone number, whether it is linked, and how much is stored. ` +
          (multi ? 'Pass a label as `number` to any other tool to use that number.' : 'Use add_whatsapp_number to add another.'),
        inputSchema: {},
        annotations: { readOnlyHint: true },
      },
      async () => {
        const lines = [];
        for (const n of numbers) {
          const i: any = await (await stubFor(n.slot)).linkInfo().catch(() => ({ paired: false }));
          const state = i.paired
            ? `${i.phone ?? 'linked'} | ${Number(i.messages ?? 0).toLocaleString('en')} messages${i.lastPull ? ` | last synced ${when(Math.floor(i.lastPull / 1000))}` : ''}`
            : 'not linked yet (link_whatsapp_number links it)';
          lines.push(`${n.label}${n.slot === 1 ? ' (default)' : ''} | ${state}`);
        }
        if (numbers.length < MAX_NUMBERS) lines.push(`\nRoom for ${MAX_NUMBERS - numbers.length} more: add_whatsapp_number.`);
        return text(lines.join('\n'));
      },
    );

    server.registerTool(
      'add_whatsapp_number',
      {
        description: `Add another WhatsApp number to this account (up to ${MAX_NUMBERS}), under a label like "Work". It starts unlinked: then call link_whatsapp_number.`,
        inputSchema: { label: z.string().min(1).max(40).describe('A short name for the number, like Work or Personal') },
      },
      async ({ label }) => {
        const r = await addNumber(env, who, label);
        if ('error' in r) return { ...text(r.error), isError: true };
        return text(
          `Added "${label}", not linked yet. To link it, ask the user for the phone number with its country code and call link_whatsapp_number with it: ` +
          `that gives a code they type into WhatsApp on that phone. Or they can scan a QR code from another screen at ${linkPage(r.slot)}.`,
        );
      },
    );

    server.registerTool(
      'link_whatsapp_number',
      {
        description:
          'Link one of this account\'s numbers to its phone. With `phone`, returns an 8-character code the user types into WhatsApp on that phone ' +
          '(Settings, Linked Devices, Link a Device, then "Link with phone number instead"). Without it, returns a page where they can scan a QR code instead.',
        inputSchema: { number: which, phone: z.string().optional().describe('The phone number of that WhatsApp account, with country code, like +14155550123') },
      },
      async ({ number, phone }) => {
        const n = await findNumber(number);
        if (!n) return unknown(number);
        const stub = await stubFor(n.slot);
        const info: any = await stub.linkInfo().catch(() => ({ paired: false }));
        if (info.paired) return text(`${n.label} is already linked${info.phone ? ` to ${info.phone}` : ''}. To link a different phone, unlink it first (unlink_whatsapp_number).`);
        if (!phone) return text(`The user can scan a QR code for ${n.label} at ${linkPage(n.slot)}. On a phone, a code is easier: call this again with their phone number.`);
        try {
          const code = await stub.requestPairingCode(phone);
          return text(
            `Pairing code for ${n.label}: ${code}\n\nTell the user: on the phone with that number, open WhatsApp, then Settings, Linked Devices, Link a Device, ` +
            `then "Link with phone number instead", and type the code. It works for about three minutes; if it runs out, call this again. ` +
            `Once linked, their history imports in the background, and whatsapp_numbers shows how far it got.`,
          );
        } catch (e: any) {
          console.error(JSON.stringify({ pairCode: 'failed', via: 'agent', error: String(e?.message ?? e).slice(0, 300) })); // no number in the log
          return { ...text(`Could not get a code: ${e?.message ?? 'unknown error'}. The user can also scan a QR code at ${linkPage(n.slot)}.`), isError: true };
        }
      },
    );

    server.registerTool(
      'rename_whatsapp_number',
      {
        description: 'Change the label of one of this account\'s numbers.',
        inputSchema: { number: which, label: z.string().min(1).max(40).describe('The new label') },
      },
      async ({ number, label }) => {
        const n = await findNumber(number);
        if (!n) return unknown(number);
        const was = n.label;
        return (await main.labelNumber(n.slot, label)) ? text(`Renamed ${was} to "${label}".`) : { ...text('That label was empty once cleaned up. Try another.'), isError: true };
      },
    );

    server.registerTool(
      'unlink_whatsapp_number',
      {
        description: 'Unlink a number from its phone, so this service stops reading it. The messages stored for it stay, and it can be linked again later. Confirm with the user first.',
        inputSchema: { number: which },
        annotations: { destructiveHint: true },
      },
      async ({ number }) => {
        const n = await findNumber(number);
        if (!n) return unknown(number);
        await (await stubFor(n.slot)).logout();
        return text(`Unlinked ${n.label}. Its stored messages are kept; link_whatsapp_number links it again.`);
      },
    );

    server.registerTool(
      'remove_whatsapp_number',
      {
        description: 'Remove one of the extra numbers: unlink it and delete every message stored for it. Cannot be undone, so confirm with the user first. The first number can\'t be removed this way; deleting the whole account is done on the website.',
        inputSchema: { number: which },
        annotations: { destructiveHint: true },
      },
      async ({ number }) => {
        const n = await findNumber(number);
        if (!n) return unknown(number);
        const r = await removeNumber(env, who, n.slot);
        return 'error' in r ? { ...text(r.error), isError: true } : text(`Removed ${n.label} and everything stored for it.`);
      },
    );
  }

  if (env.GITHUB_TOKEN) server.registerTool(
    'send_feedback',
    {
      description:
        `Report a bug in this WhatsApp service, or suggest something, to the person who runs it. Use it when something here fails or the user asks for a feature. ` +
        `Check with the user first. The report becomes a PUBLIC GitHub issue in ${feedbackRepo(env)}, readable by anyone, so include only what is needed to ` +
        `diagnose it: which tool you called, what you expected, what happened, the exact error text and roughly when. Never include message contents, ` +
        `names, phone numbers, chat names or anything else personal. The operator can see which account sent it, so you don't need to identify the user. ` +
        `Up to ${DAILY_REPORTS} reports a day.`,
      inputSchema: {
        kind: z.enum(['bug', 'idea']).describe('bug: something is broken. idea: a feature or change request.'),
        title: z.string().min(5).max(100).describe('One line, like a good issue title'),
        details: z.string().min(20).max(4000).describe('What happened, or what is wanted and why. Nothing personal.'),
      },
    },
    async ({ kind, title, details }) => {
      const registry = env.REGISTRY.get(env.REGISTRY.idFromName('seats'));
      if ((await registry.reportsToday(userId)) >= DAILY_REPORTS) return { ...text(`This account has sent ${DAILY_REPORTS} reports today, the daily limit. Try again tomorrow.`), isError: true };
      let issue: { number: number; url: string };
      try { issue = await fileIssue(env, { kind, title, details, origin }); }
      catch (e: any) { return { ...text(`Could not file the report (${e?.message}). Try again later.`), isError: true }; }
      await registry.noteReport(userId, issue.number);
      const email = await registry.email(userId).catch(() => null);
      await notify(env, `whatsapp-mcp: ${kind} report #${issue.number}`, `${title}\n\n${issue.url}\n\nAccount: ${userId}${email ? ` (${email})` : ''}\nLog: ${origin}/debug?u=${userId}`);
      return text(`Filed as issue #${issue.number}: ${issue.url}. The operator gets an email about it.`);
    },
  );

  return server;
}

export async function handleMcp(request: Request, env: Env, who: McpProps): Promise<Response> {
  // Stateless: no server-to-client stream (GET) and no session to end (DELETE). The spec's answer is 405.
  // Without it the SDK opens a stream that never sends, the request dies, and clients reconnect in a tight loop.
  if (request.method !== 'POST') return new Response(null, { status: 405, headers: { allow: 'POST' } });
  const wa = await unlockedStub(env, who);
  // right after a deploy an object can still run the previous code, without numbers(): then it's one number
  const numbers = await wa.numbers().catch(() => undefined);
  const server = buildServer(wa, env, new URL(request.url).origin, await wa.timezone(), who, numbers);
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await server.connect(transport);
  return transport.handleRequest(request);
}
