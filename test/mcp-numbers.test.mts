// Drives the real MCP handler (src/mcp.ts) with fake per-number objects in place of the Durable Objects.
import assert from 'node:assert/strict';
const { handleMcp } = await import('../src/mcp.ts');
console.log = ((log) => (...a: any[]) => { if (!(typeof a[0] === 'string' && a[0].startsWith('{"tool"'))) log(...a); })(console.log);

type Num = { label: string; paired: boolean; phone: string | null; messages: number; code?: string };
const objects = new Map<string, any>();
let list: { slot: number; label: string }[] = [{ slot: 1, label: 'Personal' }, { slot: 2, label: 'Work' }];
const state: Record<string, Num> = {
  'u1': { label: 'Personal', paired: true, phone: '+972541234567', messages: 9360 },
  'u1#2': { label: 'Work', paired: true, phone: '+14155550123', messages: 120 },
};
const calls: string[] = [];
const plans: Record<string, any> = {};
let limitNote: any = null;
let delivering = false;
let broken = false;
const pullWaits: (number | undefined)[] = [];
function stub(name: string) {
  const s = () => (state[name] ??= { label: '?', paired: false, phone: null, messages: 0 });
  return {
    unlock: async () => {},
    numbers: async () => list,
    addNumber: async (label: string, max: number) => { if (list.length >= max) return null; const slot = Math.max(...list.map((n) => n.slot)) + 1; list.push({ slot, label: label || `Number ${slot}` }); return slot; },
    labelNumber: async (slot: number, label: string) => { const n = list.find((x) => x.slot === slot); if (!n || !label.trim()) return false; n.label = label.trim(); return true; },
    dropNumber: async (slot: number) => { list = list.filter((n) => n.slot !== slot); },
    account: async () => ({ record: { created: 1 } }),
    createAccount: async () => { calls.push(`createAccount ${name}`); return true; },
    timezone: async () => 'Europe/Lisbon',
    plan: async () => plans[name] ?? null, setPlan: async (p: any) => { plans[name] = p; },
    limitNotice: async () => { const n = limitNote; limitNote = null; return n; },
    isPaired: async () => s().paired,
    linkInfo: async () => ({
      paired: s().paired, phone: s().phone, messages: s().messages, lastPull: Date.now() - 600_000, chats: 3,
      ...(env.OPEN_SIGNUP ? { plan: plans[name]?.paid ? 'paid' : 'free', price: '$12 a month', hint: 'To upgrade, call the `upgrade` tool.', limits: { messages: plans[name]?.paid ? 0 : 100, free: 100, mb: 300 }, trimmed: plans[name]?.paid ? null : { messages: 9260, at: 1, oldest: 1_790_000_000 }, grace: null } : {}),
    }),
    logout: async () => { calls.push(`logout ${name}`); s().paired = false; s().phone = null; },
    destroy: async () => { calls.push(`destroy ${name}`); delete state[name]; },
    requestPairingCode: async (phone: string) => { calls.push(`code ${name} ${phone}`); return 'ABCD-1234'; },
    pendingNotice: async () => null, markNotice: async () => {},
    pullIfStale: async (_age: number, waitMs?: number) => { pullWaits.push(waitMs); return delivering ? { running: true, added: 40, reason: 'still_running', ms: 1, failed: false } : null; },
    undecryptable: async () => (name === 'u1' && broken ? { n: 42, at: 1 } : null),
    whatsNew: async () => ({ cursor: 17, total: 0, rest: [], chats: [] }),
    listChats: async () => [{ name: `a chat on ${name}`, is_group: 0, messages: 3, last_ts: 1797600000, jid: '1@s.whatsapp.net' }],
  };
}
const env: any = {
  WA: { idFromName: (n: string) => n, get: (id: string) => objects.get(id) ?? (objects.set(id, stub(id)), objects.get(id)) },
  REGISTRY: { idFromName: (n: string) => n, get: () => ({ claim: async () => ({ ok: true, count: 7 }), release: async () => 6, email: async () => null, setPaid: async (u: string, n: number) => { paidSeats[u] = n; return 0; } }) },
  SIGNUP_LIMIT: '1000',
};
const paidSeats: Record<string, number> = {};
const who = { userId: 'u1', dek: Buffer.alloc(32).toString('base64') };
let id = 0;
async function rpc(method: string, params: any = {}) {
  const res = await handleMcp(new Request('https://beta.test/mcp', { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) }), env, who);
  const j: any = await res.json();
  if (j.error) return `ERROR ${JSON.stringify(j.error)}`;
  return j.result;
}
const call = async (name: string, args: any = {}) => { const r: any = await rpc('tools/call', { name, arguments: args }); return (r.isError ? '[error] ' : '') + r.content.map((c: any) => c.text).join('\n'); };

const ok = (name: string) => console.log(`ok   ${name}`);
const tools: any = await rpc('tools/list');
const names = tools.tools.map((t: any) => t.name);
for (const t of ['whatsapp_numbers', 'add_whatsapp_number', 'link_whatsapp_number', 'rename_whatsapp_number', 'unlink_whatsapp_number', 'remove_whatsapp_number']) assert.ok(names.includes(t), t);
assert.ok('number' in tools.tools.find((t: any) => t.name === 'list_chats').inputSchema.properties);
assert.ok(!('number' in (tools.tools.find((t: any) => t.name === 'whatsapp_numbers').inputSchema.properties ?? {})));
ok('number tools are listed, and reading tools take a number');

assert.match(await call('whatsapp_numbers'), /Personal \(default\) \| \+972541234567 \| 9,360 messages[\s\S]*Work \| \+14155550123/);
ok('whatsapp_numbers shows labels and phone numbers');
assert.match(await call('list_chats', {}), /a chat on u1 \|/);
assert.match(await call('list_chats', { number: 'Work' }), /a chat on u1#2 \|/);
assert.match(await call('list_chats', { number: 'Holiday' }), /^\[error\] No number called "Holiday"/);
ok('number picks which number a reading tool reads');

assert.match(await call('add_whatsapp_number', { label: 'Holiday' }), /Added "Holiday", not linked yet[\s\S]*\?n=3&link=qr/);
assert.match(await call('link_whatsapp_number', { number: 'Holiday', phone: '+351912345678' }), /Pairing code for Holiday: ABCD-1234/);
assert.match(await call('link_whatsapp_number', { number: 'Holiday' }), /scan a QR code for Holiday at https:\/\/beta\.test\/\?n=3&link=qr/);
assert.match(await call('add_whatsapp_number', { label: 'Too many' }), /^\[error\] You can link up to 3 numbers/);
ok('add and link a number, up to the limit');

assert.match(await call('link_whatsapp_number', { number: '+1 415 555 0123' }), /^Work is already linked to \+14155550123/);
assert.equal(await call('rename_whatsapp_number', { number: '4155550123', label: 'Office' }), 'Renamed Work to "Office".');
ok('a number can be named by its phone number');

assert.match(await call('unlink_whatsapp_number', { number: 'Office' }), /^Unlinked Office\. Its stored messages are kept/);
assert.match(await call('remove_whatsapp_number', { number: 'Personal' }), /^\[error\] No such extra number/);
assert.match(await call('remove_whatsapp_number', { number: 'Holiday' }), /^Removed Holiday/);
assert.deepEqual(calls, ['createAccount u1#3', 'code u1#3 +351912345678', 'logout u1#2', 'destroy u1#3']);
assert.match(await call('whatsapp_numbers'), /Office \| not linked yet/);
ok('unlink keeps messages, remove deletes, the main number stays');

// whats_new mid-backlog: WhatsApp delivers oldest first, so an empty answer must not read as "nothing was sent"
delivering = true;
let wn = await call('whats_new', {});
assert.match(wn, /still delivering a backlog/);
assert.doesNotMatch(wn, /Nothing new/);
assert.equal(pullWaits.at(-1), 45_000, 'whats_new waits longer than other reads');
wn = await call('whats_new', { cursor: 'c17' });
assert.match(wn, /again in a minute with the same cursor/);
delivering = false;
assert.match(await call('whats_new', {}), /Nothing new in the last 24 hours/);
await call('list_chats', {});
assert.equal(pullWaits.at(-1), undefined, 'other reads keep the default wait');
ok('whats_new waits for a backlog and never says "nothing new" while one is arriving');
// a number whose encryption sessions broke loses messages silently: every read says so, with the fix
broken = true;
assert.match(await call('list_chats', {}), /42 messages in the last sync could not be decrypted[\s\S]*call relink/);
broken = false;
assert.doesNotMatch(await call('list_chats', {}), /could not be decrypted/);
ok('reads warn about undecryptable messages until a clean sync');

// ---------- a deployment's extension (see extension.ts): its plan, tools and hooks reach the agent ----------
assert.ok(!names.includes('upgrade'), 'the open-source server has no upgrade tool');
const { setExtension } = await import('../src/extension.ts');
const hookCalls: string[] = [];
Object.assign(env, { OPEN_SIGNUP: 'true' });
setExtension({
  paidPlan: () => ({ price: '$12 a month', hint: 'To upgrade, call the `upgrade` tool.' }),
  accountTools: ['upgrade'],
  beforeToolCall: async (_e, u) => { hookCalls.push(`before ${u}`); },
  tools: (server, t) => server.registerTool('upgrade', { description: 'Buy the paid plan.', inputSchema: {} }, async () => t.text(`checkout for ${t.userId} from ${t.origin}`)),
});
plans.u1 = undefined;
const listed = ((await rpc('tools/list')) as any).tools;
const up = listed.find((t: any) => t.name === 'upgrade');
assert.ok(up && !('number' in (up.inputSchema.properties ?? {})), 'an extension tool for the whole account takes no number');
assert.equal(await call('upgrade'), 'checkout for u1 from https://beta.test');
assert.ok(hookCalls.includes('before u1'), 'the extension runs before each tool call');
ok('an extension adds tools, account-wide where it says, and runs before each call');
assert.match(await call('link_status'), /Free plan: this number keeps its newest 100 messages[\s\S]*9,260 older messages were trimmed[\s\S]*call the `upgrade` tool/);
limitNote = { kind: 'trimmed', trimmed: 9260, oldest: 1_790_000_000, keep: 100 };
assert.match(await call('list_chats', {}), /^\(Heads up: this number is on the free plan[\s\S]*9,260 older ones have been trimmed[\s\S]*\$12 a month[\s\S]*call the `upgrade` tool[\s\S]*a chat on u1/);
assert.doesNotMatch(await call('list_chats', {}), /Heads up/);
limitNote = { kind: 'grace', until: Date.UTC(2027, 0, 20), keep: 100, messages: 9360 };
assert.match(await call('list_chats', {}), /On 2027-01-20 its history will be trimmed to the newest 100 unless it upgrades[\s\S]*upgrade/);
ok('the plan on offer and how to get it reach the agent at the limit: link_status, trims, grace');
setExtension({});

console.log('\nall passed');
