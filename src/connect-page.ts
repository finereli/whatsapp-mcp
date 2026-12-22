/**
 * WhatsApp MCP's side of the connect guides. The guides themselves are the kit's (connect.ts, pwa-kit
 * mcp): change a step there and bump the item, not here, so every app that uses them gets the fix.
 * What's only true for WhatsApp MCP stays here: its name and sign-in, the link_status check, and the
 * /connect page around the guides.
 */
import { connectText as kitConnectText, guideHtml, guides, installTabs, type ConnectApp } from './connect.js';
import { esc, page } from './ui.js';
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
.apps { display: flex; flex-wrap: wrap; gap: 8px; margin: 18px 0 8px; padding: 0; list-style: none; }
.apps a { display: inline-block; padding: 7px 12px; border: 1px solid var(--rule); border-radius: 999px; text-decoration: none; }
section.guide { margin-top: 36px; }
section.guide h2 { margin-bottom: 4px; }
section.guide .muted { font-size: 14px; }
section.guide ol li, section.guide ul li { margin: 6px 0; }
section.guide code { word-break: break-all; }
`;

/** The /connect page. */
export function connectPage(origin: string): string {
  const app = connectApp(origin);
  const all = guides(app);
  return page('Connect your assistant', `
<h1>Connect your assistant</h1>
<p>First, <a href="/setup">sign in and link WhatsApp</a>. Then add this address in your assistant and ${esc(app.signInShort ?? 'sign in')}:</p>
<p><code>${esc(app.mcp)}</code></p>
<ul class="apps">${all.map((g) => `<li><a href="#${esc(g.id)}">${esc(g.name)}</a></li>`).join('')}</ul>
<p>${esc(VERIFY)}</p>
${all.map((g) => guideHtml(g, app)).join('\n')}
<p style="margin-top:36px">Still stuck? Open an <a href="https://github.com/finereli/whatsapp-mcp/issues">issue on GitHub</a> with the app, your plan and what you see.</p>
<p><a href="/">Back</a></p>`, { css });
}
