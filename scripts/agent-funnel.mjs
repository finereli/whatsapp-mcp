#!/usr/bin/env node
/**
 * How many apps of each kind registered with the OAuth server, and how many of those got as far as a grant
 * (someone signed in and allowed it). A kind whose share of grants drops is the first sign that an assistant
 * changed how it connects, or that our setup steps for it went stale.
 *
 *   CLOUDFLARE_API_TOKEN=... node scripts/agent-funnel.mjs [worker-name] [--days 30]
 *
 * Reads only the OAUTH_KV client and grant records' metadata: app name, redirect URL, dates and client id.
 * Grant props (which hold the account's key) are never read. Set CLOUDFLARE_ACCOUNT_ID if the token can see
 * more than one account. Needs Node 18+.
 */
const args = process.argv.slice(2);
const daysIdx = args.indexOf('--days');
const days = daysIdx >= 0 ? Number(args[daysIdx + 1]) : 30;
const worker = args.filter((a, i) => !a.startsWith('--') && args[i - 1] !== '--days')[0] ?? 'whatsapp-mcp';
const token = process.env.CLOUDFLARE_API_TOKEN;
if (!token) fail('Set CLOUDFLARE_API_TOKEN (a token that can read Workers settings and KV).');

const api = async (path, raw = false) => {
  const r = await fetch(`https://api.cloudflare.com/client/v4${path}`, { headers: { authorization: `Bearer ${token}` } });
  if (!r.ok) fail(`${path}: HTTP ${r.status}`);
  return raw ? r.text() : r.json();
};
function fail(msg) { console.error(msg); process.exit(1); }

const account = process.env.CLOUDFLARE_ACCOUNT_ID ?? (await api('/accounts')).result?.[0]?.id;
if (!account) fail('No Cloudflare account found for this token.');
const settings = await api(`/accounts/${account}/workers/scripts/${worker}/settings`);
const ns = settings.result.bindings.find((b) => b.type === 'kv_namespace' && b.name === 'OAUTH_KV')?.namespace_id;
if (!ns) fail(`${worker} has no OAUTH_KV binding.`);
const kv = `/accounts/${account}/storage/kv/namespaces/${ns}`;

async function keys(prefix) {
  const out = [];
  let cursor = '';
  do {
    const r = await api(`${kv}/keys?limit=1000&prefix=${prefix}${cursor ? `&cursor=${cursor}` : ''}`);
    out.push(...r.result.map((k) => k.name));
    cursor = r.result_info?.cursor ?? '';
  } while (cursor);
  return out;
}
async function values(names) {
  const out = [];
  for (let i = 0; i < names.length; i += 16) {
    out.push(...await Promise.all(names.slice(i, i + 16).map(async (n) => JSON.parse(await api(`${kv}/values/${encodeURIComponent(n)}`, true)))));
  }
  return out;
}

/** Group apps by where they send people back to, which says more than the name they give themselves. */
function kind(c) {
  const r = (c.redirectUris ?? []).join(' ');
  const n = (c.clientName ?? '').trim();
  if (/chatgpt\.com\/connector/.test(r)) return 'ChatGPT (web)';
  if (/\.chatgpt\.site\//.test(r)) return 'ChatGPT Sites';
  if (/claude\.(ai|com)\//.test(r)) return 'Claude';
  if (n === 'Codex' || /^http:\/\/127\.0\.0\.1:\d+\/callback\//.test(r)) return 'Codex';
  if (/cursor\.com|cursor:\/\//.test(r)) return 'Cursor';
  if (/grok\.com/.test(r)) return 'Grok';
  if (/^Claude Code/.test(n)) return 'Claude Code';
  return n ? `other: ${n.slice(0, 40)}` : 'other';
}

const since = Date.now() / 1000 - days * 86400;
const clients = (await values(await keys('client:'))).filter((c) => (c.registrationDate ?? 0) >= since);
const grants = await values(await keys('grant:'));
const granted = new Set(grants.map((g) => g.clientId));

// Some names are typed by a person ("Dana's school group"), and this output goes in a public repo. Show a name
// only once at least three apps share it, which makes it a product rather than someone's label.
const named = new Map();
for (const c of clients) named.set(kind(c), (named.get(kind(c)) ?? 0) + 1);
const label = (k) => (k.startsWith('other: ') && named.get(k) < 3 ? 'other' : k);

const rows = new Map();
for (const c of clients) {
  const k = label(kind(c));
  const row = rows.get(k) ?? { registered: 0, signedIn: 0 };
  row.registered++;
  if (granted.has(c.clientId)) row.signedIn++;
  rows.set(k, row);
}
console.log(`Apps registered in the last ${days} days, and how many signed in:\n`);
console.log('kind'.padEnd(40), 'registered'.padStart(10), 'signed in'.padStart(10), '  share');
for (const [k, r] of [...rows].sort((a, b) => b[1].registered - a[1].registered)) {
  console.log(k.padEnd(40), String(r.registered).padStart(10), String(r.signedIn).padStart(10), `  ${Math.round((100 * r.signedIn) / r.registered)}%`);
}
