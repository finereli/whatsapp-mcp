# Front page experiments

Lines in the sand: when the front page changed, and what it was doing before, so a change can be judged by
what visitors did rather than how it reads. `scripts/landing-stats.py` prints views and clicks per day.

Views: GET / answered 200 (includes signed-in people opening their dashboard, so it runs a little high).
Clicks: GET /setup, where the main button goes (includes returning users signing in). Signups per day:
`curl -H "x-pin: $PIN" https://whatsapp.finereli.com/debug?u=signups`. Days are UTC.

## 2026-12-04 22:03 UTC: the shared landing page, from the new positioning

Version 02a3b0b2-dc09-4ead-a5ee-cf313352771b (before: be9d2d97-32e7-4814-be03-34e84988e47c). Code from
whatsapp-mcp c56cbcb, pwa-kit landing v8. Uploaded as code only, so every binding and setting stayed as it was.

What changed: title "WhatsApp MCP" became "Fully hosted WhatsApp MCP"; subhead "Search personal and group
chats with Claude, ChatGPT or Grok. Voice notes and files included. Encrypted at rest with AES-256-GCM." and
"No Python, no VPS, no obscure terminal commands..."; button "Get started" became "Connect WhatsApp" (with the
WhatsApp mark) beside a GitHub button; connector tabs; a Claude chat that finds a form in a parents group;
before/after, steps, worth knowing, and Pyramid as one more thing. The old "or have your assistant set it up"
buttons are gone.

Baseline, Nov 20 to Dec 3 (14 days): 1,332 views, 356 clicks, 26.7% click rate, about 95 views and 25 clicks
a day. Daily click rate ranged from 8% to 48%, so judge after two weeks at least, not on a day or two.

2026-12-04 22:09 UTC, version 4516663d: the Pyramid card took Pyramid's current subhead (kit landing v9). Same
experiment; no change to the page above it.

2026-12-05 05:56 UTC, version 01eee00d: kit landing v12. The Pyramid card shows only its headline and why the
two go together (no subhead); phone fixes to the top bar and the connector tabs. Inside the same experiment.
