/**
 * whatsapp-mcp - a read-only MCP server over your own WhatsApp history.
 *
 * OAuth (workers-oauth-provider) fronts /mcp. Approving a client means signing in (see auth.ts); if WhatsApp
 * isn't linked yet, the same flow continues into the pairing screen, so a first connection links the phone and
 * a later one just signs in. Each person's messages live in their own Durable Object, sealed with a key that
 * only their password can produce.
 */
import './polyfills.js';
import { OAuthProvider } from '@cloudflare/workers-oauth-provider';
import type { OAuthHelpers } from '@cloudflare/workers-oauth-provider';
import { WhatsAppStore } from './whatsapp-do.js';
import { handleMcp } from './mcp.js';
import { addNumber, applyPlan, removeNumber } from './numbers.js';
import { ext, paidPlan } from './extension.js';
import { consentPage, fullPage, loginPage, messagePage, pairPage, waitlistDonePage, waitlistErrorPage } from './pages.js';
import { limitsOf } from './limits.js';
import type { FeedbackEnv } from './feedback.js';
import { notify } from './notify.js';
import { CANARY_CRON, check, runCanary } from './canary.js';
import { xHandle } from './ui.js';
import { APPLE_TOUCH_ICON, FAVICON_32, FAVICON_SVG, SOCIAL_CARD } from './brand.js';
import { llmsTxt } from './landing.js';
import { connectPage, connectText } from './connect-page.js';
import { landingPage } from './landing.js';
import { hostedLanding } from './home.js';
import { privacyPage } from './privacy.js';
import { tosPage } from './tos.js';
import {
  accountStub, signupLimitOf, COOKIE_SECONDS, isSingleUser, mintSession, NOT_SET_UP, seatRegistry, serverMode, PAGE_SECONDS, peekPending, readSession, sessionCookie, SESSION_COOKIE,
  loginServiceUrl, MAX_NUMBERS, numberStub, unlockedNumber, readMediaLink, redeemLoginCode, signIn, signInWithLogin, startSignIn, takePending, unlockedStub,
  type AuthEnv, type Identity,
} from './auth.js';

export { WhatsAppStore };
export { Registry } from './registry.js';

export interface Env extends AuthEnv, FeedbackEnv {
  OAUTH_PROVIDER: OAuthHelpers;
  /** Optional secret for machine access to /debug. 32+ random characters. */
  PIN?: string;
  /** Shown on the privacy page as who runs this server. Optional. */
  OPERATOR_NAME?: string;
  /** Country code (digits, no +) for phone numbers given without one, e.g. "972". */
  DEFAULT_COUNTRY_CODE?: string;
  /** Workers AI. Turns on transcribe_audio, which runs voice notes through a speech model on Cloudflare. Optional. */
  AI?: Ai;
  /** Workers AI model for transcription. Optional; see DEFAULT_TRANSCRIBE_MODEL in transcribe.ts. */
  TRANSCRIBE_MODEL?: string;
}

/** What an agent's token carries: who, and the key that opens their data. Encrypted by the OAuth library under the token. */
export interface McpProps { userId: string; dek: string }

const LOGIN_COOKIE = 'wa_login';
const html = (body: string, status = 200) => new Response(body, { status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
const json = (data: unknown, status = 200) => Response.json(data, { status, headers: { 'cache-control': 'no-store' } });
const b64 = (o: unknown) => btoa(JSON.stringify(o));
const unb64 = (s: string) => JSON.parse(atob(s));
const cookieValue = (r: Request, name: string) => r.headers.get('cookie')?.split(/;\s*/).find((c) => c.startsWith(`${name}=`))?.slice(name.length + 1);
const bearer = (r: Request) => r.headers.get('authorization')?.match(/^Bearer\s+(.+)$/i)?.[1];
const plain = (title: string, msg: string, status: number) => html(messagePage(title, msg), status);
const zone = (r: Request) => ((r as any).cf?.timezone as string | undefined) ?? 'UTC';
const EMAIL = /^[^\s@<>"]{1,64}@[^\s@<>"]+\.[^\s@<>"]{2,}$/;
const WAITLIST_SOURCES = new Set(['landing', 'sign-in', 'retry']);

/**
 * Is every free seat taken? (Paid accounts don't count against SIGNUP_LIMIT.) The front page asks on each visit, so
 * the answer is kept for 30 seconds per isolate. Signups and deletions in this isolate refresh it straight away.
 */
let seatCache: { at: number; taken: number } | null = null;
async function seatsFull(env: Env, limit: number): Promise<boolean> {
  if (!limit || serverMode(env) !== 'multi') return false;
  if (!seatCache || Date.now() - seatCache.at > 30_000) seatCache = { at: Date.now(), taken: await seatRegistry(env).freeCount() };
  return seatCache.taken >= limit;
}
const noteSeats = (taken: number) => { seatCache = { at: Date.now(), taken }; };

/** Count one visit or step for the operator's stats (/debug?u=stats), without slowing the response or failing it. */
function bump(env: Env, ctx: ExecutionContext | undefined, kind: string, key: string) {
  if (serverMode(env) !== 'multi') return;
  const p = seatRegistry(env).bump(kind, key).catch(() => {}); // an object still on the previous code has no bump
  if (ctx) ctx.waitUntil(p);
}
const BOT = /bot|crawl|spider|slurp|preview|fetch|curl|wget|python|httpx|go-http|node|axios|headless|lighthouse|monitor/i;
/**
 * Where a front-page visitor came from: a ?ref= tag if the link had one, else the referring site's name (never the
 * page or anything after it), else "direct". Bots are counted apart so they don't look like people.
 */
function visitSource(request: Request, url: URL): string {
  if (BOT.test(request.headers.get('user-agent') ?? '')) return '(bot)';
  const ref = (url.searchParams.get('ref') ?? '').toLowerCase().replace(/[^a-z0-9._-]/g, '').slice(0, 32);
  if (ref) return `ref:${ref}`;
  try {
    const host = new URL(request.headers.get('referer') ?? '').hostname.replace(/^www\./, '').toLowerCase();
    if (host && host !== url.hostname) return host;
  } catch {}
  return 'direct';
}

function pinOk(request: Request, env: Env) {
  // x-debug-token is the same PIN under a name a credential proxy can inject (a cloud agent's environment)
  const sent = request.headers.get('x-pin') ?? request.headers.get('x-debug-token');
  if (!sent || !env.PIN || env.PIN.length < 32 || sent.length !== env.PIN.length) return false;
  let diff = 0;
  for (let i = 0; i < sent.length; i++) diff |= sent.charCodeAt(i) ^ env.PIN.charCodeAt(i);
  return diff === 0;
}

async function completeOauth(env: Env, oauth: unknown, who: Identity) {
  const props: McpProps = { userId: who.userId, dek: who.dek.toString('base64') };
  // stats: which agent app connected, and whether it's this account's first. Never in the way of connecting.
  try {
    const first = !(await env.OAUTH_PROVIDER.listUserGrants(who.userId, { limit: 1 })).items.length;
    const client = await env.OAUTH_PROVIDER.lookupClient((oauth as { clientId: string }).clientId);
    const registry = seatRegistry(env);
    await registry.bump('agent', (client?.clientName || 'unnamed').trim().toLowerCase());
    if (first) await registry.bump('step', 'first_agent');
  } catch {}
  // Refresh tokens are issued either way. offline_access is echoed back when asked for, because ChatGPT looks for it
  // and may drop the connection when the first token expires if it isn't granted.
  const asked = (oauth as { scope?: string[] }).scope ?? [];
  const { redirectTo } = await env.OAUTH_PROVIDER.completeAuthorization({
    request: oauth as any, userId: who.userId, scope: asked.includes('offline_access') ? ['whatsapp', 'offline_access'] : ['whatsapp'], metadata: {}, props,
  });
  return redirectTo;
}

/** For the dashboard: the email on file, '' when there is none, undefined when the server keeps no emails (one person). */
async function emailOnFile(env: Env, who: Identity): Promise<string | undefined> {
  if (serverMode(env) !== 'multi') return undefined;
  try { return (await seatRegistry(env).email(who.userId)) ?? ''; } catch (e) { console.error('email lookup failed', e); return undefined; }
}

/** Signed in. Remember this browser, then finish the MCP grant if WhatsApp is linked, else go on to pairing. */
async function proceed(env: Env, pendingId: string, who: Identity, email?: string | null): Promise<Response> {
  const pending = await takePending(env, pendingId);
  if (!pending) return plain('Sign-in expired', 'Start again from the app that asked.', 400);
  const cookie = await mintSession(env, who, COOKIE_SECONDS);
  const remember = (res: Response) => {
    const out = new Response(res.body, res);
    out.headers.append('set-cookie', sessionCookie(cookie, COOKIE_SECONDS));
    return out;
  };
  if (pending.oauth && (await (await unlockedStub(env, who)).isPaired())) {
    return remember(new Response(null, { status: 302, headers: { location: await completeOauth(env, pending.oauth, who) } }));
  }
  const pageToken = await mintSession(env, who, PAGE_SECONDS);
  return remember(html(pairPage(pageToken, pending.oauth ? b64(pending.oauth) : null, email === undefined ? await emailOnFile(env, who) : (email ?? ''))));
}

/**
 * Delete an account and everything tied to it: stored messages, names, keys, the WhatsApp link (unlinked on
 * WhatsApp's side when possible), its seat, its email, and every agent connection. Needs no key, because nothing
 * here has to be read first. Used by "Delete my data" and by the operator for a deletion request.
 */
async function eraseAccount(env: Env, userId: string, dek?: Buffer) {
  const stub = accountStub(env, userId);
  const had = Boolean((await stub.account()).record);
  // an extension's say first (e.g. stop a paid plan), so if it fails nothing is gone and the person can try again
  if (had) await ext().beforeErase?.(env, userId);
  // extra numbers first: the list of them lives on the main object, which is erased below. With the person's key,
  // each is unlocked first so it also unlinks on WhatsApp's side; the operator's erase has no key and skips that.
  if (had) for (const n of await stub.numbers().catch(() => [{ slot: 1, label: 'Main' }])) {
    if (n.slot === 1) continue;
    const s = dek ? await unlockedNumber(env, { userId, dek }, n.slot).catch(() => numberStub(env, userId, n.slot)) : numberStub(env, userId, n.slot);
    await s.destroy();
    if (serverMode(env) === 'multi') noteSeats(await seatRegistry(env).release(false, userId));
  }
  await stub.destroy();
  if (had && serverMode(env) === 'multi') noteSeats(await seatRegistry(env).release(false, userId)); // the seat goes back to the pool
  if (serverMode(env) === 'multi') await seatRegistry(env).forget(userId).catch((e: unknown) => console.error('forget email failed', e));
  let grants = 0; // agents that were connected can't reach a store that no longer exists
  for (let cursor: string | undefined; ; ) {
    const page = await env.OAUTH_PROVIDER.listUserGrants(userId, { cursor });
    for (const g of page.items) { await env.OAUTH_PROVIDER.revokeGrant(g.id, userId); grants++; }
    if (!page.cursor) break;
    cursor = page.cursor;
  }
  return { erased: had, grantsRevoked: grants };
}

/** Tell the operator about every hundredth signup, when signups get close to the cap, and when they hit it. */
async function milestone(env: Env, taken: number, limit: number, signups: number) {
  if (signups > 0 && signups % 100 === 0) await notify(env, `whatsapp-mcp: ${signups} signups`, `${signups} accounts have been made so far, ${taken} of them still here${limit ? `, out of ${limit} seats` : ''}.`);
  if (!limit) return;
  if (taken === limit) await notify(env, 'whatsapp-mcp is full', `All ${limit} seats are taken. New people now see the waitlist instead of a signup, until someone leaves or you raise SIGNUP_LIMIT.`);
  else if (limit >= 5 && taken === Math.ceil(limit * 0.8)) await notify(env, 'whatsapp-mcp is filling up', `${taken} of ${limit} seats are taken.`);
}

const ownerHandler = {
  async fetch(request: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;
    const p = url.searchParams.get('p') ?? '';
    const single = isSingleUser(env);
    const hosted = serverMode(env) === 'multi';
    const contact = xHandle(env.CONTACT_X);
    const signupLimit = signupLimitOf(env);

    // a deployment's own routes (see extension.ts), e.g. buying and managing a paid plan
    const own = await ext().fetch?.(request, env, ctx);
    if (own) return own;

    // Someone signed in lands on their dashboard. Everyone else gets the front page.
    if (path === '/') {
      const who = await readSession(env, cookieValue(request, SESSION_COOKIE));
      if (!who && request.method === 'GET') bump(env, ctx, 'visit', visitSource(request, url));
      return html(who ? pairPage(await mintSession(env, who, PAGE_SECONDS), null, await emailOnFile(env, who)) : (hosted ? hostedLanding(url.origin, { signupLimit, freeMessages: limitsOf(env).free, paidPrice: paidPlan(env)?.price, full: await seatsFull(env, signupLimit) }) : landingPage(url.origin, hosted, { signupLimit, freeMessages: limitsOf(env).free, paidPrice: paidPlan(env)?.price, contact, full: await seatsFull(env, signupLimit) })));
    }
    // The logo, and the plain-text page an assistant reads when someone pastes "set this up for me".
    const asset = (body: BodyInit, type: string) => new Response(body, { headers: { 'content-type': type, 'cache-control': 'public, max-age=86400' } });
    if (path === '/favicon.svg') return asset(FAVICON_SVG, 'image/svg+xml');
    if (path === '/favicon-32.png' || path === '/favicon.ico') return asset(FAVICON_32, 'image/png');
    if (path === '/apple-touch-icon.png') return asset(APPLE_TOUCH_ICON, 'image/png');
    if (path === '/og.png') return asset(SOCIAL_CARD, 'image/png');
    if (path === '/llms.txt') return new Response(llmsTxt(url.origin, hosted, await seatsFull(env, signupLimit), limitsOf(env).free, paidPlan(env)?.price), { headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'public, max-age=300' } });
    // How to add the endpoint in each assistant: a page for people, the same text for an assistant helping them.
    if (path === '/connect') return html(connectPage(url.origin));
    if (path === '/connect.txt') return new Response(connectText(url.origin), { headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'public, max-age=300' } });
    if (path === '/privacy') return html(privacyPage(env.OPERATOR_NAME, hosted, contact, ext().privacy));
    if (path === '/tos') return html(tosPage(env.OPERATOR_NAME, hosted, contact, ext().terms));
    if (path === '/signout') return new Response(null, { status: 302, headers: { location: '/', 'set-cookie': sessionCookie('', 0) } });

    // An MCP client wants in: show who is asking, then send the person to sign in.
    if (path === '/authorize') {
      const oauth = await env.OAUTH_PROVIDER.parseAuthRequest(request);
      const client = await env.OAUTH_PROVIDER.lookupClient(oauth.clientId);
      bump(env, ctx, 'step', 'start_from_agent');
      return html(consentPage(client?.clientName ?? 'An app', await startSignIn(env, url.origin, { oauth }), await seatsFull(env, signupLimit), signupLimit));
    }
    if (path === '/setup') {
      if (request.method === 'GET' && !BOT.test(request.headers.get('user-agent') ?? '')) bump(env, ctx, 'step', 'start_from_site');
      // ?again=1: go through Google even with a session, so the email on file gets added or updated
      return url.searchParams.get('again') !== '1' && (await readSession(env, cookieValue(request, SESSION_COOKIE)))
        ? Response.redirect(`${url.origin}/`, 302)
        : Response.redirect(await startSignIn(env, url.origin, {}), 302);
    }

    if (path === '/login') {
      if (serverMode(env) === 'unset') return plain('Not set up', NOT_SET_UP, 503);
      if (!(await peekPending(env, p))) return plain('Sign-in expired', 'Start again from the setup page.', 400);
      if (!single) {
        // Many people: Google, through the login service. The cookie ties the way back to this browser, so a
        // link someone else started can't sign this one into their account.
        const res = new Response(null, { status: 302, headers: { location: loginServiceUrl(env, url.origin, p) } });
        res.headers.append('set-cookie', `${LOGIN_COOKIE}=${p}; Path=/auth; Max-Age=600; HttpOnly; Secure; SameSite=Lax`);
        return res;
      }
      const page = (error?: string) => loginPage(url.pathname + url.search, { error });
      if (request.method !== 'POST') return html(page());
      const r = await signIn(env, { password: String(((await request.formData()).get('password')) ?? '') }, zone(request));
      return r.ok ? proceed(env, p, r.who) : html(page(r.error), r.status);
    }

    // The login service sends the browser back here with a one-time code.
    if (path === '/auth/callback') {
      if (serverMode(env) !== 'multi') return plain('Not available', 'This server does not sign in with Google.', 404);
      if (cookieValue(request, LOGIN_COOKIE) !== p || !(await peekPending(env, p))) return plain('Sign-in expired', 'Start again from the app that asked.', 400);
      const code = url.searchParams.get('finereli_code');
      if (!code) return plain('Sign-in cancelled', 'Start again from the app that asked.', 400);
      const person = await redeemLoginCode(env, code);
      if (!person) return plain('Sign-in failed', 'The login service did not accept that sign-in. Start again from the app that asked.', 400);
      const r = await signInWithLogin(env, person, zone(request));
      if (!r.ok) {
        if (!r.full) return plain('Sign-in failed', r.error, r.status);
        noteSeats(signupLimit);
        return html(fullPage(signupLimit, contact, person.email), 503);
      }
      // keeping the email is a nicety: it must never stop someone signing in
      if (person.email) await seatRegistry(env).remember(r.who.userId, person.email.trim().toLowerCase()).catch((e: unknown) => console.error('remember email failed', e));
      if (r.seats) {
        noteSeats(r.seats.taken);
        await milestone(env, r.seats.taken, r.seats.limit, r.seats.signups);
        // someone who waited for a seat has one now; their email has done its job
        if (person.email) await seatRegistry(env).unlist(person.email.trim().toLowerCase());
      }
      return proceed(env, p, r.who, person.email ? person.email.trim().toLowerCase() : null);
    }

    if (path.startsWith('/pair/')) {
      const who = await readSession(env, bearer(request));
      if (!who) return json({ error: 'unauthorized' }, 401);
      const main = accountStub(env, who.userId);


      // a person's numbers: list, add, rename, remove (see "more than one WhatsApp number" in whatsapp-do.ts)
      if (path === '/pair/numbers' && request.method === 'GET') {
        const list = await main.numbers();
        const out = [];
        for (const n of list) {
          // right after a deploy an object can still run the previous code, without cardInfo: then just linked or not
          const s = await unlockedNumber(env, who, n.slot).catch(() => null);
          const card = s ? await s.cardInfo().catch(async () => ({ paired: await s.isPaired().catch(() => false) })) : { paired: false };
          out.push({ ...n, ...card });
        }
        return json({ numbers: out, max: single ? 1 : MAX_NUMBERS });
      }
      if (path === '/pair/numbers' && request.method === 'POST') {
        const { label } = (await request.json().catch(() => ({}))) as { label?: string };
        const r = await addNumber(env, who, String(label ?? ''));
        if ('error' in r) return json({ error: r.error }, r.status);
        noteSeats(r.seats);
        return json({ slot: r.slot });
      }
      if (path === '/pair/numbers/label' && request.method === 'POST') {
        const { slot, label } = (await request.json()) as { slot: number; label: string };
        return json({ ok: await main.labelNumber(Number(slot), String(label ?? '')) });
      }
      if (path === '/pair/numbers/remove' && request.method === 'POST') {
        const r = await removeNumber(env, who, Number(((await request.json()) as { slot: number }).slot));
        if ('error' in r) return json(r, 400);
        noteSeats(r.seats);
        return json({ ok: true });
      }

      // the agents connected to this account, one row per app however many times it signed in
      if (path === '/pair/agents' && request.method === 'GET') {
        const byClient = new Map<string, { id: string; name: string; since: number }>();
        for (let cursor: string | undefined; ; ) {
          const page = await env.OAUTH_PROVIDER.listUserGrants(who.userId, { cursor });
          for (const g of page.items) {
            const had = byClient.get(g.clientId);
            if (had) { had.since = Math.min(had.since, g.createdAt); continue; }
            const client = await env.OAUTH_PROVIDER.lookupClient(g.clientId).catch(() => null);
            byClient.set(g.clientId, { id: g.clientId, name: client?.clientName || 'An agent', since: g.createdAt });
          }
          if (!page.cursor) break;
          cursor = page.cursor;
        }
        return json({ agents: [...byClient.values()].sort((a, b) => a.since - b.since) });
      }
      if (path === '/pair/agents/disconnect' && request.method === 'POST') {
        const { id } = (await request.json()) as { id: string };
        let n = 0;
        for (let cursor: string | undefined; ; ) {
          const page = await env.OAUTH_PROVIDER.listUserGrants(who.userId, { cursor });
          for (const g of page.items) if (g.clientId === id) { await env.OAUTH_PROVIDER.revokeGrant(g.id, who.userId); n++; }
          if (!page.cursor) break;
          cursor = page.cursor;
        }
        return json({ ok: n > 0 });
      }

      // everything else acts on one number: ?n=<slot>, the main one if left out
      const slot = Number(url.searchParams.get('n') ?? 1) || 1;
      if (slot !== 1 && !(await main.numbers().catch(() => [])).some((n) => n.slot === slot)) return json({ error: 'no such number' }, 404);
      const wa = await unlockedNumber(env, who, slot);
      if (path === '/pair/status') return json(await wa.pairStatus());
      if (path === '/pair/start' && request.method === 'POST') {
        if (!(await wa.isPaired())) await wa.startPairing();
        return json({ ok: true });
      }
      if (path === '/pair/relink' && request.method === 'POST') {
        await wa.logout();
        return json({ ok: true });
      }
      if (path === '/pair/delete' && request.method === 'POST') {
        try { await eraseAccount(env, who.userId, who.dek); } catch (e: any) { return json({ error: String(e?.message ?? e) }, 502); }
        return json({ ok: true }, 200);
      }
      if (path === '/pair/code' && request.method === 'POST') {
        const { phone } = (await request.json()) as { phone: string };
        try { return json({ code: await wa.requestPairingCode(String(phone ?? '')) }); }
        catch (e: any) {
          console.error(JSON.stringify({ pairCode: 'failed', error: String(e?.message ?? e).slice(0, 300) })); // no number in the log
          return json({ error: e?.message ?? 'failed' }, 500);
        }
      }
      if (path === '/pair/finish' && request.method === 'POST') {
        const { req } = (await request.json()) as { req: string };
        return json({ redirectTo: await completeOauth(env, unb64(req), who) });
      }
    }

    // Someone who couldn't get a seat leaves an email. Only the operator sees the list (/debug?u=waitlist).
    if (path === '/waitlist' && request.method === 'POST' && hosted) {
      const form = await request.formData();
      if (String(form.get('website') ?? '')) return html(waitlistDonePage(true, contact)); // the field people can't see: a bot
      const email = String(form.get('email') ?? '').trim().toLowerCase();
      if (email.length > 254 || !EMAIL.test(email)) return html(waitlistErrorPage(contact), 400);
      const source = String(form.get('source') ?? '');
      const r = await seatRegistry(env).join(email, WAITLIST_SOURCES.has(source) ? source : 'landing');
      return html(waitlistDonePage(r.added, contact));
    }

    // What a deployment's operator can see without anyone's key: whether a session is running, and its log.
    // One file, from a link get_media handed an agent. The link opens that file for a few minutes and nothing else.
    if (path.startsWith('/media/') && (request.method === 'GET' || request.method === 'HEAD')) {
      const link = await readMediaLink(env, path.slice('/media/'.length));
      if (!link) return plain('Link expired', 'This download link has expired. Ask your agent for the file again.', 404);
      const r = await (await unlockedNumber(env, link.who, link.slot)).fetchMediaFile(link.chat, link.id);
      if (!r.ok) {
        console.error(JSON.stringify({ mediaLink: 'failed', error: r.error.slice(0, 200) })); // why, never which file
        return plain('Could not get that file', `${r.error}.`, 502);
      }
      const ext = (r.mime.split(';')[0].split('/')[1] ?? 'bin').replace(/[^a-z0-9]/gi, '').slice(0, 8) || 'bin';
      const name = r.name || `whatsapp-${r.kind}.${ext}`;
      // a file someone sent is not ours to run: anything a browser could execute is downloaded, never shown, and the
      // sandbox stops scripts in whatever is shown
      const risky = /html|svg|xml|javascript|ecmascript/i.test(r.mime);
      return new Response(request.method === 'HEAD' ? null : r.bytes, { headers: {
        'content-type': risky ? 'application/octet-stream' : r.mime, 'content-length': String(r.size), 'cache-control': 'private, no-store',
        'content-disposition': `${risky ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(name)}`,
        'content-security-policy': "sandbox; default-src 'none'; img-src 'self'; media-src 'self'", 'x-content-type-options': 'nosniff',
        'referrer-policy': 'no-referrer',
      } });
    }

    if (path === '/debug') {
      if (!pinOk(request, env)) return new Response('unauthorized', { status: 401 });
      const registry = seatRegistry(env);
      if (url.searchParams.get('u') === 'seats') return json({ taken: await registry.count(), paid: await registry.paidSeats(), free: await registry.freeCount(), limit: signupLimit, waiting: await registry.waiting(), signups: await registry.signups() });
      if (url.searchParams.get('u') === 'signups') return json(await registry.days());
      if (url.searchParams.get('u') === 'stats') return json(await registry.stats(Number(url.searchParams.get('days') ?? 30) || 30));
      if (url.searchParams.get('u') === 'emails') {
        // with each account's object id, which is what Cloudflare's logs and analytics show
        return json((await registry.emailsWithUsers()).map((r) => ({ email: r.email, at: r.at, user: r.user, object: env.WA.idFromName(r.user).toString() })));
      }
      if (url.searchParams.get('u') === 'reports') return json(await registry.reports());
      // lift an account's message limit by hand, or put it back: POST /debug?u=<id>&plan=paid (or free)
      if (url.searchParams.has('plan') && request.method === 'POST') {
        const u = url.searchParams.get('u') ?? '';
        if (!/^[0-9a-f]{32}$/.test(u)) return json({ error: 'u must be an account id' }, 400);
        const paid = url.searchParams.get('plan') === 'paid';
        await applyPlan(env, u, paid ? { paid: true, ref: 'operator' } : { paid: false });
        return json({ plan: paid ? 'paid' : 'free' });
      }
      // someone who asked by email to be deleted: the same erase as their own "Delete my data", run by the operator
      if (url.searchParams.get('erase') === '1' && request.method === 'POST') {
        const u = url.searchParams.get('u') ?? '';
        if (!/^[0-9a-f]{32}$/.test(u)) return json({ error: 'u must be an account id' }, 400);
        return json(await eraseAccount(env, u));
      }
      if (url.searchParams.get('u') === 'waitlist') {
        const email = url.searchParams.get('remove');
        if (email && request.method === 'POST') return json({ removed: await registry.unlist(email.toLowerCase()) });
        return json(await registry.waitlist());
      }
      // run the hourly check now; &email=1 sends a test email as well, to see that alerts arrive
      if (url.searchParams.get('u') === 'canary' && request.method === 'POST') {
        const email = url.searchParams.get('email') === '1'
          ? await notify(env, 'whatsapp-mcp: test alert', 'You asked for a test. Nothing is wrong.')
          : null;
        return json({ ...(await check()), email });
      }
      return json(await accountStub(env, url.searchParams.get('u') ?? 'owner').debug());
    }

    return new Response('Not found', { status: 404 });
  },
};

const oauth = new OAuthProvider({
  apiRoute: '/mcp',
  apiHandler: { fetch: (request: Request, env: Env, ctx: ExecutionContext & { props: McpProps }) => handleMcp(request, env, ctx.props) } as any,
  defaultHandler: ownerHandler as any,
  authorizeEndpoint: '/authorize',
  tokenEndpoint: '/token',
  clientRegistrationEndpoint: '/register',
  scopesSupported: ['whatsapp', 'offline_access'],
  refreshTokenTTL: 10 * 365 * 24 * 60 * 60,
});

export default {
  fetch: (request: Request, env: Env, ctx: ExecutionContext) => {
    // Sign-in cookies are Secure, so a browser drops them over plain http and signing in loops. Send http to https,
    // except on a local dev server.
    const url = new URL(request.url);
    if (url.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
      url.protocol = 'https:';
      return Response.redirect(url.toString(), 301);
    }
    return oauth.fetch(request, env, ctx);
  },
  /**
   * On CANARY_CRON, check that WhatsApp still lets this server in (see canary.ts).
   * Once a day, write the seat and waitlist counts, and yesterday's signups and deletions, to the log, where the operator (or their agent, through
   * Cloudflare's API) can read them without the PIN. Counts only.
   */
  async scheduled(event: ScheduledController, env: Env) {
    if (event.cron === CANARY_CRON) return runCanary(env);
    if (serverMode(env) !== 'multi') return;
    const registry = seatRegistry(env);
    const day = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
    const yesterday = (await registry.days(3)).find((d) => d.day === day) ?? { day, joined: 0, left: 0 };
    console.log(JSON.stringify({ stats: { taken: await registry.count(), paid: await registry.paidSeats(), limit: signupLimitOf(env), waiting: await registry.waiting(), signups: await registry.signups(), yesterday } }));
  },
};
