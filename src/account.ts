/**
 * Signing someone in to an MCP grant or the dashboard, and deleting an account. Kept out of index.ts so a
 * deployment's extension can call them (index.ts is the Worker's entry, which exports only the handler and classes).
 */
import { ext } from './extension.js';
import { pairPage, messagePage } from './pages.js';
import { accountStub, COOKIE_SECONDS, mintSession, numberStub, PAGE_SECONDS, sessionCookie, takePending, unlockedNumber, unlockedStub, type Identity } from './auth.js';
import type { Env, McpProps } from './index.js';

export const html = (body: string, status = 200) => new Response(body, { status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
const b64 = (o: unknown) => btoa(JSON.stringify(o));

/** Finish an MCP client's grant for someone signed in, and say where to send the browser. */
export async function completeOauth(env: Env, oauth: unknown, who: Identity) {
  const props: McpProps = { userId: who.userId, dek: who.dek.toString('base64') };
  // stats for a deployment that keeps them: which agent app connected, and whether it's this account's first
  try {
    const track = ext().track;
    if (track) {
      const first = !(await env.OAUTH_PROVIDER.listUserGrants(who.userId, { limit: 1 })).items.length;
      const client = await env.OAUTH_PROVIDER.lookupClient((oauth as { clientId: string }).clientId);
      await track(env, 'agent', (client?.clientName || 'unnamed').trim().toLowerCase());
      if (first) await track(env, 'step', 'first_agent');
    }
  } catch {}
  // Refresh tokens are issued either way. offline_access is echoed back when asked for, because ChatGPT looks for it
  // and may drop the connection when the first token expires if it isn't granted.
  const asked = (oauth as { scope?: string[] }).scope ?? [];
  const { redirectTo } = await env.OAUTH_PROVIDER.completeAuthorization({
    request: oauth as any, userId: who.userId, scope: asked.includes('offline_access') ? ['whatsapp', 'offline_access'] : ['whatsapp'], metadata: {}, props,
  });
  return redirectTo;
}

/** What a deployment adds to the dashboard (extension.ts `dashboard`). Never in the way of showing it. */
export async function dashboardExtra(env: Env, who: Identity) {
  try { return (await ext().dashboard?.(env, who)) ?? {}; } catch (e) { console.error('dashboard extension failed', e); return {}; }
}

/**
 * Signed in. Remember this browser, then finish the MCP grant if WhatsApp is linked, else go on to pairing.
 * `pendingId` is the `p` that startSignIn put in the sign-in link. An extension that signs people in itself calls
 * this once it knows who they are; `extra` lets it pass what it just learned (e.g. the email) to the dashboard.
 */
export async function proceed(env: Env, pendingId: string, who: Identity, extra?: Awaited<ReturnType<typeof dashboardExtra>>): Promise<Response> {
  const pending = await takePending(env, pendingId);
  if (!pending) return html(messagePage('Sign-in expired', 'Start again from the app that asked.'), 400);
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
  return remember(html(pairPage(pageToken, pending.oauth ? b64(pending.oauth) : null, extra ?? (await dashboardExtra(env, who)))));
}

/**
 * Delete an account and everything tied to it: stored messages, names, keys, the WhatsApp link (unlinked on
 * WhatsApp's side when possible), and every agent connection. Needs no key, because nothing here has to be read
 * first. Used by "Delete my data" and by the operator for a deletion request.
 */
export async function eraseAccount(env: Env, userId: string, dek?: Buffer) {
  const stub = accountStub(env, userId);
  const had = Boolean((await stub.account()).record);
  // an extension's say first (e.g. stop a paid plan), so if it fails nothing is gone and the person can try again
  if (had) await ext().beforeErase?.(env, userId);
  // extra numbers first: the list of them lives on the main object, which is erased below. With the person's key,
  // each is unlocked first so it also unlinks on WhatsApp's side; the operator's erase has no key and skips that.
  let numbers = 0;
  if (had) for (const n of await stub.numbers().catch(() => [{ slot: 1, label: 'Main' }])) {
    numbers++;
    if (n.slot === 1) continue;
    const s = dek ? await unlockedNumber(env, { userId, dek }, n.slot).catch(() => numberStub(env, userId, n.slot)) : numberStub(env, userId, n.slot);
    await s.destroy();
  }
  await stub.destroy();
  let grants = 0; // agents that were connected can't reach a store that no longer exists
  for (let cursor: string | undefined; ; ) {
    const page = await env.OAUTH_PROVIDER.listUserGrants(userId, { cursor });
    for (const g of page.items) { await env.OAUTH_PROVIDER.revokeGrant(g.id, userId); grants++; }
    if (!page.cursor) break;
    cursor = page.cursor;
  }
  // e.g. give seats back and forget the email; never undoes the erase
  if (had) await ext().afterErase?.(env, userId, numbers).catch((e: unknown) => console.error('afterErase failed', e));
  return { erased: had, grantsRevoked: grants };
}
