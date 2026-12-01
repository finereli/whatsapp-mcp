/** When the hourly check emails the operator: on a change, and once a day while it stays bad. */
const REMIND_MS = 24 * 60 * 60_000;

/** ok: the bundled version works. degraded: only the live version does. down: neither does. */
export type Health = 'ok' | 'degraded' | 'down';
export interface CanaryState { health: Health; since: number; alertedAt: number }

/** What to remember, and what to tell the operator, if anything. */
export function decide(prev: CanaryState | null, health: Health, now: number): { state: CanaryState; alert: 'changed' | 'reminder' | null } {
  const was = prev?.health ?? 'ok';
  if (health !== was) return { state: { health, since: now, alertedAt: now }, alert: 'changed' };
  if (health !== 'ok' && now - prev!.alertedAt >= REMIND_MS) return { state: { ...prev!, alertedAt: now }, alert: 'reminder' };
  return { state: prev ?? { health, since: now, alertedAt: 0 }, alert: null };
}
