/**
 * Which WhatsApp Web version to announce. WhatsApp refuses versions it considers too old, with a 405, and it
 * doesn't say when a version will stop working. Baileys carries one that was tested with its protocol code, so
 * that one goes first. When WhatsApp refuses it, the version web.whatsapp.com is serving right now takes over.
 */
import { fetchLatestWaWebVersion } from '@whiskeysockets/baileys';

export type WaVersion = [number, number, number];

/** The close code for a version WhatsApp no longer accepts. */
export const VERSION_REFUSED = 405;
const KEEP_MS = 6 * 60 * 60_000;

/** The live version, once the bundled one has been refused. Per isolate; it expires so a new deploy's own version gets another try. */
let override: { version: WaVersion; at: number } | null = null;

/** What to pass to makeWASocket. Empty means Baileys' own version. */
export function waVersion(now = Date.now()): { version?: WaVersion } {
  if (override && now - override.at > KEEP_MS) override = null;
  return override ? { version: override.version } : {};
}

/** What web.whatsapp.com serves now, or null if it can't be read. */
export async function liveVersion(): Promise<WaVersion | null> {
  try {
    const r = await fetchLatestWaWebVersion({ signal: AbortSignal.timeout(10_000) } as any);
    return r.isLatest ? (r.version as WaVersion) : null; // not latest: it gave up and returned the bundled one
  } catch {
    return null;
  }
}

/** The announced version was refused. Switch to the live one. False if it can't be read. */
export async function useLiveVersion(): Promise<boolean> {
  const version = await liveVersion();
  if (version) override = { version, at: Date.now() };
  return Boolean(version);
}
