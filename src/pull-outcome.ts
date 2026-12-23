/** Did a session bring the store up to date? Only then may it count as a pull. */

/**
 * A pull whose connection opened but never got WhatsApp's "pending messages delivered" signal, and then heard
 * nothing. Seen when a linked device had stopped receiving: every pull ran to max_time with nothing new, and an
 * unlink and rescan fixed it. From EngDawood/whatsapp-mcp.
 */
export const NO_BACKLOG_SIGNAL = 'no_backlog_signal';

/**
 * `opened` is whether WhatsApp ever accepted the connection, `delivered` whether it said the backlog was all sent.
 * A pull that ran out of time before that signal may have stopped partway, so it doesn't count as up to date.
 */
export const pullFailed = (reason: string, opened: boolean, delivered = true) =>
  reason === 'error' || reason === NO_BACKLOG_SIGNAL || reason.startsWith('closed_') || (reason === 'max_time' && (!opened || !delivered));

/** After a failed pull, reads wait this long before trying WhatsApp again, so an outage doesn't slow every read. */
export const RETRY_MS = 2 * 60_000;

export interface PullFailure { reason: string; at: number }

export const FAILURE_HINT =
  'The server could not connect to WhatsApp, so messages newer than the last pull are missing. The phone is still linked and relinking will not help. Try again later.';

/** What fixed a link that connects but receives nothing. */
export const RELINK_HINT =
  "WhatsApp connected but isn't delivering new messages to this server, so messages newer than the last pull are missing. The owner should remove this device under Linked devices on the phone, then relink and scan again. Stored messages are kept.";

/** What to tell an agent after a pull failed for `reason`. */
export const failureHint = (reason: string) => (reason === NO_BACKLOG_SIGNAL ? RELINK_HINT : FAILURE_HINT);
