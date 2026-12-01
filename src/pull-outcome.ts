/** Did a session bring the store up to date? Only then may it count as a pull. */

/** `opened` is whether WhatsApp ever accepted the connection. */
export const pullFailed = (reason: string, opened: boolean) =>
  reason === 'error' || reason.startsWith('closed_') || (reason === 'max_time' && !opened);

/** After a failed pull, reads wait this long before trying WhatsApp again, so an outage doesn't slow every read. */
export const RETRY_MS = 2 * 60_000;

export interface PullFailure { reason: string; at: number }

export const FAILURE_HINT =
  'The server could not connect to WhatsApp, so messages newer than the last pull are missing. The phone is still linked and relinking will not help. Try again later.';
