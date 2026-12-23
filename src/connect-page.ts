/**
 * WhatsApp MCP's side of the connect guides. The guides themselves are the kit's (connect.ts, pwa-kit
 * mcp): change a step there and bump the item, not here, so every app that uses them gets the fix.
 * What's only true for WhatsApp MCP stays here: its name and sign-in, the link_status check, and the
 * /connect page around the guides.
 */
import { connectText as kitConnectText, guideHtml, guides, installTabs, type ConnectApp } from './connect.js';
import { copyScript, esc, page } from './ui.js';
import { ext } from './extension.js';

export const connectApp = (origin: string): ConnectApp => ({
  name: 'WhatsApp',
  key: 'whatsapp',
  mcp: `${origin}/mcp`,
  // one person's copy signs in with its password; a deployment with its own sign-in says how (extension.ts)
  ...(ext().connectSignIn ?? { signIn: 'Sign in with the password you set for this server.', signInShort: 'sign in with your server password' }),
});

/** The last step for every app: the only reliable sign that it worked. */
const VERIFY = "To check that it worked, have the assistant call the link_status tool. If it can't find the tool, it isn't connected, whatever the app says. The dashboard on this site also lists every app that has signed in.";

/** The home page's install tabs. */
export const homeTabs = (origin: string) => installTabs(connectApp(origin), ['claude', 'chatgpt', 'gemini', 'grok']);

/** For an assistant walking someone through setup: every guide, plain text (/connect.txt). */
export function connectText(origin: string): string {
  return kitConnectText(connectApp(origin), `Before this step, the user needs an account on ${origin} with WhatsApp linked.\n\n${VERIFY}`);
}

/** One line per app for llms.txt; the full steps are in /connect.txt. */
export function connectShortLines(origin: string): string {
  const app = connectApp(origin);
  return guides(app).filter((g) => g.id !== 'other').map((g) => `   - ${g.name}: ${g.short} ${g.copy}`).join('\n');
}

const css = `
:root { --card: #ffffff; --warn-bg: #fbeed8; --warn-ink: #7a4a0b; }
@media (prefers-color-scheme: dark) { :root { --card: #16232c; --warn-bg: #3b2e17; --warn-ink: #f2c98a; } }
.lead { font-size: 1.05rem; }
.start { display: grid; gap: 12px; margin: 18px 0 8px; padding: 16px 18px; border: 1px solid var(--rule); border-radius: 16px; background: var(--card); }
.start p { margin: 0; }
.start .cmd code { background: var(--fog); }
.check { margin: 0; padding: 12px 14px; border-radius: 12px; background: var(--fog); font-size: .95rem; }
.apps { display: flex; flex-wrap: wrap; gap: 8px; margin: 22px 0 6px; padding: 0; list-style: none; }
.apps a { display: inline-block; padding: 8px 14px; border: 1px solid var(--rule); border-radius: 999px; text-decoration: none; background: var(--card); font-weight: 600; font-size: .92rem; }
.apps a:hover { border-color: var(--action); }
section.guide { margin-top: 16px; padding: 20px 20px 16px; border: 1px solid var(--rule); border-radius: 16px; background: var(--card); scroll-margin-top: 16px; }
section.guide h2 { margin: 0 0 2px; }
section.guide > .muted:first-of-type { font-size: .85rem; margin: 0 0 12px; }
section.guide > p:not(.muted) { font-size: .9rem; color: var(--muted); margin: 0 0 4px; padding: 10px 12px; border-left: 3px solid var(--rule); background: var(--fog); border-radius: 0 10px 10px 0; }
section.guide ol { counter-reset: step; list-style: none; padding: 0; margin: 14px 0; display: grid; gap: 10px; }
section.guide ol li { counter-increment: step; position: relative; padding-left: 38px; min-height: 26px; line-height: 1.5; }
section.guide ol li::before { content: counter(step); position: absolute; left: 0; top: 0; width: 26px; height: 26px; border-radius: 50%; background: var(--action); color: var(--action-ink); font: 700 .8rem/26px ui-sans-serif, system-ui, sans-serif; text-align: center; }
section.guide code { word-break: break-all; font-size: .88em; padding: 1px 5px; border-radius: 6px; background: var(--fog); }
section.guide h3 { margin: 18px 0 0; padding: 12px 14px 4px; border-radius: 12px 12px 0 0; background: var(--warn-bg); color: var(--warn-ink); font: 650 .9rem/1.3 ui-sans-serif, system-ui, sans-serif; }
section.guide h3 + ul { margin: 0; padding: 4px 14px 12px 32px; border-radius: 0 0 12px 12px; background: var(--warn-bg); color: var(--warn-ink); font-size: .92rem; }
section.guide h3 + ul li { margin: 6px 0; }
section.guide h3 + ul code { background: transparent; }
section.guide > p.muted:last-child { font-size: .82rem; margin: 12px 0 0; }
.after { margin-top: 36px; }
`;

/** The /connect page. */
export function connectPage(origin: string): string {
  const app = connectApp(origin);
  const all = guides(app);
  return page('Connect your assistant', `
<h1>Connect your assistant</h1>
<div class="start">
<p class="lead">First, <a href="/setup">sign in and link WhatsApp</a>. Then add this address in your assistant and ${esc(app.signInShort ?? 'sign in')}:</p>
<div class="cmd"><code id="cmd">${esc(app.mcp)}</code><button id="copy" type="button">Copy</button></div>
<p class="check">${esc(VERIFY)}</p>
</div>
<ul class="apps">${all.map((g) => `<li><a href="#${esc(g.id)}">${esc(g.name)}</a></li>`).join('')}</ul>
${all.map((g) => guideHtml(g, app)).join('\n')}
<p class="after">Still stuck? Open an <a href="https://github.com/finereli/whatsapp-mcp/issues">issue on GitHub</a> with the app, your plan and what you see.</p>
<p><a href="/">Back</a></p>`, { css, script: copyScript });
}
