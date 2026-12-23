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
import { addNumber, removeNumber } from './numbers.js';
import { ext, maxNumbers } from './extension.js';
import { consentPage, loginPage, messagePage, pairPage } from './pages.js';
import { completeOauth, dashboardExtra, eraseAccount, html, proceed } from './account.js';
import { notify, type NotifyEnv } from './notify.js';
import { CANARY_CRON, check, runCanary } from './canary.js';
import { xHandle } from './ui.js';
import { APPLE_TOUCH_ICON, FAVICON_32, FAVICON_SVG, SOCIAL_CARD } from './brand.js';
import { landingPage, llmsTxt } from './landing.js';
import { connectPage, connectText } from './connect-page.js';
import { privacyPage } from './privacy.js';
import { tosPage } from './tos.js';
import {
  accountStub, isSetUp, isSingleUser, mintSession, NOT_SET_UP, OWNER, PAGE_SECONDS, peekPending, readSession, sessionCookie, SESSION_COOKIE,
  unlockedNumber, readMediaLink, signIn, startSignIn,
  type AuthEnv,
} from './auth.js';

export { WhatsAppStore };
export { Registry } from './registry.js';

export interface Env extends AuthEnv, NotifyEnv {
  OAUTH_PROVIDER: OAuthHelpers;
  /** Optional secret for machine access to /debug. 32+ random characters. */
  PIN?: string;
  /** Shown on the privacy page as who runs this server. Optional. */
  OPERATOR_NAME?: string;
  /** An X handle for questions, shown on the front page, privacy policy and terms. Optional. */
  CONTACT_X?: string;
  /** Country code (digits, no +) for phone numbers given without one, e.g. "972". */
  DEFAULT_COUNTRY_CODE?: string;
  /** Workers AI. Turns on transcribe_audio, which runs voice notes through a speech model on Cloudflare. Optional. */
  AI?: Ai;
  /** Workers AI model for transcription. Optional; see DEFAULT_TRANSCRIBE_MODEL in transcribe.ts. */
  TRANSCRIBE_MODEL?: string;
}

/** What an agent's token carries: who, and the key that opens their data. Encrypted by the OAuth library under the token. */
export interface McpProps { userId: string; dek: string }

const json = (data: unknown, status = 200) => Response.json(data, { status, headers: { 'cache-control': 'no-store' } });
const unb64 = (s: string) => JSON.parse(atob(s));
const cookieValue = (r: Request, name: string) => r.headers.get('cookie')?.split(/;\s*/).find((c) => c.startsWith(`${name}=`))?.slice(name.length + 1);
const bearer = (r: Request) => r.headers.get('authorization')?.match(/^Bearer\s+(.+)$/i)?.[1];
const plain = (title: string, msg: string, status: number) => html(messagePage(title, msg), status);
const zone = (r: Request) => ((r as any).cf?.timezone as string | undefined) ?? 'UTC';

function pinOk(request: Request, env: Env) {
  // x-debug-token is the same PIN under a name a credential proxy can inject (a cloud agent's environment)
  const sent = request.headers.get('x-pin') ?? request.headers.get('x-debug-token');
  if (!sent || !env.PIN || env.PIN.length < 32 || sent.length !== env.PIN.length) return false;
  let diff = 0;
  for (let i = 0; i < sent.length; i++) diff |= sent.charCodeAt(i) ^ env.PIN.charCodeAt(i);
  return diff === 0;
}

const ownerHandler = {
  async fetch(request: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;
    const p = url.searchParams.get('p') ?? '';
    const contact = xHandle(env.CONTACT_X);

    // a deployment's own routes (see extension.ts), e.g. buying and managing a paid plan
    const own = await ext().fetch?.(request, env, ctx);
    if (own) return own;

    // Someone signed in lands on their dashboard. Everyone else gets the front page.
    if (path === '/') {
      const who = await readSession(env, cookieValue(request, SESSION_COOKIE));
      return html(who ? pairPage(await mintSession(env, who, PAGE_SECONDS), null, await dashboardExtra(env, who)) : landingPage(url.origin, { contact }));
    }
    // The logo, and the plain-text page an assistant reads when someone pastes "set this up for me".
    const asset = (body: BodyInit, type: string) => new Response(body, { headers: { 'content-type': type, 'cache-control': 'public, max-age=86400' } });
    if (path === '/favicon.svg') return asset(FAVICON_SVG, 'image/svg+xml');
    if (path === '/favicon-32.png' || path === '/favicon.ico') return asset(FAVICON_32, 'image/png');
    if (path === '/apple-touch-icon.png') return asset(APPLE_TOUCH_ICON, 'image/png');
    if (path === '/og.png') return asset(SOCIAL_CARD, 'image/png');
    if (path === '/llms.txt') return new Response(llmsTxt(url.origin), { headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'public, max-age=300' } });
    // How to add the endpoint in each assistant: a page for people, the same text for an assistant helping them.
    if (path === '/connect') return html(connectPage(url.origin));
    if (path === '/connect.txt') return new Response(connectText(url.origin), { headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'public, max-age=300' } });
    if (path === '/privacy') return html(privacyPage(env.OPERATOR_NAME, contact));
    if (path === '/tos') return html(tosPage(env.OPERATOR_NAME, contact));
    if (path === '/signout') return new Response(null, { status: 302, headers: { location: '/', 'set-cookie': sessionCookie('', 0) } });

    // An MCP client wants in: show who is asking, then send the person to sign in.
    if (path === '/authorize') {
      const oauth = await env.OAUTH_PROVIDER.parseAuthRequest(request);
      const client = await env.OAUTH_PROVIDER.lookupClient(oauth.clientId);
      return html(consentPage(client?.clientName ?? 'An app', await startSignIn(env, url.origin, { oauth })));
    }
    if (path === '/setup') {
      // ?again=1: sign in again even with a session (a deployment's sign-in may learn something new, like an email)
      return url.searchParams.get('again') !== '1' && (await readSession(env, cookieValue(request, SESSION_COOKIE)))
        ? Response.redirect(`${url.origin}/`, 302)
        : Response.redirect(await startSignIn(env, url.origin, {}), 302);
    }

    if (path === '/login') {
      if (!isSetUp(env)) return plain('Not set up', NOT_SET_UP, 503);
      // a deployment that signs people in itself answers /login in its own fetch, above
      if (!isSingleUser(env)) return new Response('Not found', { status: 404 });
      if (!(await peekPending(env, p))) return plain('Sign-in expired', 'Start again from the setup page.', 400);
      const page = (error?: string) => loginPage(url.pathname + url.search, { error });
      if (request.method !== 'POST') return html(page());
      const r = await signIn(env, { password: String(((await request.formData()).get('password')) ?? '') }, zone(request));
      return r.ok ? proceed(env, p, r.who) : html(page(r.error), r.status);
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
        // a deployment's card, read fresh like the numbers (a plan can change in another tab); never in the way
        const box = ext().dashboardBox ? await ext().dashboardBox!(env, who).catch((e) => { console.error('dashboard box failed', e); return undefined; }) : undefined;
        return json({ numbers: out, max: maxNumbers(), ...(box === undefined ? {} : { box }) });
      }
      if (path === '/pair/numbers' && request.method === 'POST') {
        const { label } = (await request.json().catch(() => ({}))) as { label?: string };
        const r = await addNumber(env, who, String(label ?? ''));
        if ('error' in r) return json({ error: r.error }, r.status);
        return json({ slot: r.slot });
      }
      if (path === '/pair/numbers/label' && request.method === 'POST') {
        const { slot, label } = (await request.json()) as { slot: number; label: string };
        return json({ ok: await main.labelNumber(Number(slot), String(label ?? '')) });
      }
      if (path === '/pair/numbers/remove' && request.method === 'POST') {
        const r = await removeNumber(env, who, Number(((await request.json()) as { slot: number }).slot));
        if ('error' in r) return json(r, 400);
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
      // someone who asked by email to be deleted: the same erase as their own "Delete my data", run by the operator
      if (url.searchParams.get('erase') === '1' && request.method === 'POST') {
        const u = url.searchParams.get('u') ?? '';
        if (!/^[0-9a-f]{32}$/.test(u)) return json({ error: 'u must be an account id' }, 400);
        return json(await eraseAccount(env, u));
      }
      // run the hourly check now; &email=1 sends a test email as well, to see that alerts arrive
      if (url.searchParams.get('u') === 'canary' && request.method === 'POST') {
        const email = url.searchParams.get('email') === '1'
          ? await notify(env, 'whatsapp-mcp: test alert', 'You asked for a test. Nothing is wrong.')
          : null;
        return json({ ...(await check()), email });
      }
      return json(await accountStub(env, url.searchParams.get('u') ?? OWNER).debug());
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
  /** On CANARY_CRON, check that WhatsApp still lets this server in (see canary.ts). Other crons go to the extension. */
  async scheduled(event: ScheduledController, env: Env) {
    if (event.cron === CANARY_CRON) return runCanary(env);
    await ext().scheduled?.(event, env);
  },
};
