/**
 * A one-time note from the operator, shown to an agent at the top of its next tool result so it can pass it on.
 * The hosted service keeps no way to email most of its users, so this is how they hear about something like an
 * outage. Each account sees a given notice once. Change `id` to send a new one; set `text` to '' to send none.
 */
export const NOTICE = {
  id: '2026-12-01-outage',
  /** only accounts made before this saw the problem */
  accountsBefore: Date.parse('2026-12-01T19:45:00Z'),
  /** stop showing it after this, even to accounts that haven't seen it */
  until: Date.parse('2026-12-31T00:00:00Z'),
  text:
    'Message from Eli, who runs this WhatsApp service. Please pass it on to the user: ' +
    'On December 1, WhatsApp stopped accepting connections from this service for about 19 hours, so new messages ' +
    "didn't come in and searches only showed what was already stored. It's fixed, and I now get an alert within the " +
    'hour if it happens again. Messages from that day should have arrived since; if something still looks missing, ' +
    "run sync_now. Sorry about that. I don't have the user's email, so I had no way to tell them directly. To hear " +
    'about outages, changes to the service and its terms, and other things I make, they can sign in again at ' +
    'https://whatsapp.finereli.com/setup?again=1. It takes a few seconds and leaves their linked WhatsApp and stored ' +
    "messages as they are. I'd also love to hear what they use this for: I'm @finereli on X.",
};
