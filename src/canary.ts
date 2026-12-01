/**
 * The hourly check that WhatsApp still lets this server in. It opens a throwaway connection, with fresh keys and
 * no account, through the same library and shims a pull uses, and waits for WhatsApp to offer a QR code. Nothing
 * is linked. It emails the operator when the answer changes, and once a day while it stays bad.
 *
 * It can't see trouble with one person's link, or with the Worker itself being down.
 */
import { makeWASocket, initAuthCreds } from '@whiskeysockets/baileys';
import { liveIntervals } from './polyfills.js';
import { decide, type CanaryState, type Health } from './canary-state.js';
import { notify, type NotifyEnv } from './notify.js';
import { liveVersion, VERSION_REFUSED, type WaVersion } from './wa-version.js';

/** The cron schedule that runs this. Any other schedule runs the daily stats. */
export const CANARY_CRON = '17 * * * *';
const PROBE_MS = 25_000;
const RETRY_WAIT_MS = 20_000;
const KEY = 'canary';

const quiet: any = { level: 'silent', child: () => quiet, trace() {}, debug() {}, info() {}, warn() {}, error() {} };

/** 'ok' if WhatsApp offered a QR code, else why not. */
export async function probe(version?: WaVersion): Promise<string> {
  const before = new Set(liveIntervals);
  let sock: ReturnType<typeof makeWASocket> | undefined;
  let timer: any;
  try {
    return await new Promise<string>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), PROBE_MS);
      const keys = { get: async () => ({}), set: async () => {} } as any;
      sock = makeWASocket({ ...(version ? { version } : {}), auth: { creds: initAuthCreds(), keys }, logger: quiet, markOnlineOnConnect: false, getMessage: async () => undefined });
      sock.ev.on('connection.update', (u) => {
        if (u.qr) resolve('ok');
        else if (u.connection === 'close') resolve(`closed_${(u.lastDisconnect?.error as any)?.output?.statusCode}`);
      });
    });
  } catch (e: any) {
    return `error: ${e?.message ?? e}`;
  } finally {
    clearTimeout(timer);
    try { sock?.end(undefined); } catch {}
    for (const id of [...liveIntervals]) if (!before.has(id)) clearInterval(id);
  }
}

export async function check(): Promise<{ health: Health; bundled: string; live: string | null }> {
  let bundled = await probe();
  if (bundled !== 'ok' && bundled !== `closed_${VERSION_REFUSED}`) { // anything but a clear refusal may be a blip
    await new Promise((r) => setTimeout(r, RETRY_WAIT_MS));
    bundled = await probe();
  }
  if (bundled === 'ok') return { health: 'ok', bundled, live: null };
  const version = await liveVersion();
  if (!version) return { health: 'down', bundled, live: 'could not read the live version' };
  const r = await probe(version);
  // pulls only switch versions after a refusal, so the live version working doesn't help with any other failure
  const rescued = r === 'ok' && bundled === `closed_${VERSION_REFUSED}`;
  return { health: rescued ? 'degraded' : 'down', bundled, live: `${version.join('.')}: ${r}` };
}

const SUBJECT: Record<Health, string> = {
  ok: 'whatsapp-mcp: connecting to WhatsApp works again',
  degraded: 'whatsapp-mcp: Baileys needs an update',
  down: 'whatsapp-mcp: cannot connect to WhatsApp',
};
const BODY: Record<Health, string> = {
  ok: 'The hourly check got through to WhatsApp.',
  degraded: "WhatsApp refuses the version Baileys announces. Pulls are falling back to the live WhatsApp Web version, so people shouldn't notice yet. Update @whiskeysockets/baileys and deploy.",
  down: 'The hourly check could not get a QR code from WhatsApp. Syncing and linking are probably failing for everyone.',
};

export async function runCanary(env: NotifyEnv & { OAUTH_KV: KVNamespace }): Promise<void> {
  const prev = await env.OAUTH_KV.get<CanaryState>(KEY, 'json');
  const r = await check();
  const { state, alert } = decide(prev, r.health, Date.now());
  let sent: boolean | null = null;
  if (alert) {
    const detail = `Bundled version: ${r.bundled}${r.live ? `\r\nLive version: ${r.live}` : ''}`;
    sent = await notify(env, SUBJECT[r.health] + (alert === 'reminder' ? ' (still)' : ''), `${BODY[r.health]}\r\n\r\n${detail}`);
    if (sent) await env.OAUTH_KV.put(KEY, JSON.stringify(state)); // an email that didn't go is tried again next hour
  }
  console.log(JSON.stringify({ canary: { ...r, alert, sent } }));
}
