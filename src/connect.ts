/**
 * How to add the MCP endpoint in each assistant: one source for the /connect page, /connect.txt (for an
 * assistant walking someone through it), llms.txt and the dashboard. These apps move their menus around
 * often, so each guide says when it was last checked against the app's own docs, and lists those docs.
 * When you check one again, update `checked` even if nothing else changed.
 */
import { esc, page } from './ui.js';

export type Guide = {
  id: string;
  name: string;
  /** Where it works, in a few words. */
  where: string;
  /** The date this was last checked against `sources`. */
  checked: string;
  /** Who can do it, when that's limited. */
  who?: string;
  /** In order. `{mcp}` is replaced with the endpoint. */
  steps: string[];
  /** The mistakes people actually make, and how to tell. */
  watch: string[];
  sources: string[];
};

export const GUIDES: Guide[] = [
  {
    id: 'chatgpt',
    name: 'ChatGPT',
    where: 'chatgpt.com in a browser',
    checked: 'December 21, 2026',
    who: "OpenAI's help center only lists Business, Enterprise and Edu workspaces for custom MCP servers. People with personal accounts have connected too, but OpenAI doesn't promise it, and on some personal accounts the option is missing, or ChatGPT says it's connected and loads no tools. On a Business workspace, only an admin or owner can add it.",
    steps: [
      'Open chatgpt.com in a browser. OpenAI says custom MCP servers can only be added on the web, not in the phone app.',
      'Open Plugins in the sidebar, select the plus button, then Add custom MCP server.',
      'Name it WhatsApp, and under Connection enter {mcp}',
      'For authentication, choose OAuth.',
      'Tick "I understand and want to continue", then select Create as a plugin.',
      'Sign in with Google when asked, with the same Google account you used on this site, and allow access.',
      'Install the plugin if ChatGPT offers it, start a new chat, type @ and pick WhatsApp.',
    ],
    watch: [
      'If the form asks you to choose between STDIO and Streamable HTTP, or has fields for a bearer token environment variable and headers, you\'re in the desktop app\'s Settings, MCP servers. That screen belongs to Codex. A server added there only works in that app on that computer, not on chatgpt.com, on your phone or in scheduled tasks. Go to chatgpt.com in a browser instead.',
      "Don't use Plugin Creator for this. It writes a plugin file, but it doesn't connect the server or sign you in.",
      'ChatGPT uses a plugin for the message you @-mention it in. When a follow-up needs new messages, mention WhatsApp again.',
      "Older instructions say Settings, Connectors, developer mode. That's the legacy flow, and many accounts no longer have it.",
      "OpenAI doesn't say whether scheduled tasks can use a custom MCP server. Try it, but don't build on it until you've seen a task actually read your messages.",
    ],
    sources: [
      'https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt',
      'https://developers.openai.com/plugins/deploy/connect-chatgpt',
      'https://help.openai.com/en/articles/20001256-plugins-in-chatgpt',
      'https://help.openai.com/en/articles/10291617-scheduled-tasks-in-chatgpt',
    ],
  },
  {
    id: 'claude',
    name: 'Claude',
    where: 'claude.ai, the desktop app and the phone app',
    checked: 'December 21, 2026',
    who: 'Every plan, including Free, which allows one custom connector. On a Team or Enterprise plan, an owner adds it once under Organization settings, Connectors, and then each person connects.',
    steps: [
      'Open the connectors page (Settings, Connectors).',
      'Select + Add, then Add custom connector.',
      'Enter {mcp} and select Continue.',
      'Leave the sign-in method on OAuth, the one Claude detects, and select Add.',
      'Select Connect, and sign in with Google with the same account you used on this site.',
    ],
    watch: [
      'Once it\'s added on the web, it works in the desktop and phone apps too, because the connection runs from Claude\'s servers, not your device.',
      'You can turn it on or off for a chat with the + button in the message box, under Connectors.',
    ],
    sources: ['https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp'],
  },
  {
    id: 'claude-code',
    name: 'Claude Code',
    where: 'your terminal',
    checked: 'December 21, 2026',
    steps: [
      'Run  claude mcp add --transport http whatsapp {mcp}',
      'In Claude Code, type /mcp, choose whatsapp and sign in.',
    ],
    watch: [],
    sources: ['https://code.claude.com/docs/en/mcp'],
  },
  {
    id: 'codex',
    name: 'Codex and the ChatGPT desktop app',
    where: 'one computer: the ChatGPT desktop app, the Codex CLI and the IDE extension share one setup',
    checked: 'December 21, 2026',
    steps: [
      'In the ChatGPT desktop app, open Settings, then MCP servers, and select Add server.',
      'Name it whatsapp, choose Streamable HTTP and enter {mcp}. Leave the bearer token and header fields empty.',
      'Save, then select Restart.',
      'Select Authenticate next to whatsapp, and sign in with Google.',
      'From the Codex CLI instead: run  codex mcp add whatsapp --url {mcp}  and then  codex mcp login whatsapp',
    ],
    watch: [
      "This only works on the computer where you set it up. For chatgpt.com, the ChatGPT phone app or scheduled tasks, follow the ChatGPT guide instead.",
      'If it shows as added but no WhatsApp tools appear, it probably still needs Authenticate.',
    ],
    sources: ['https://developers.openai.com/codex/mcp'],
  },
  {
    id: 'grok',
    name: 'Grok',
    where: 'grok.com and the Grok apps',
    checked: 'December 21, 2026',
    who: 'On Grok Business and Enterprise, a team admin adds it first in the console (console.x.ai, Grok Business, Connectors), and then each person connects at grok.com/connectors.',
    steps: [
      'Open grok.com/connectors and select + Add Connector.',
      'Choose Other and enter {mcp}',
      'Sign in with Google when asked.',
    ],
    watch: ['In the desktop app, the same thing is at the bottom of Connect apps: Add a custom connector, type Remote HTTPS.'],
    sources: ['https://docs.grok.com/grok/connector-management'],
  },
  {
    id: 'cursor',
    name: 'Cursor and Grok Build',
    where: 'the editor, its agents and its terminal app',
    checked: 'December 21, 2026',
    steps: [
      'Add this to ~/.cursor/mcp.json (or to .cursor/mcp.json in one project):  { "mcpServers": { "whatsapp": { "url": "{mcp}" } } }',
      'Open the MCP settings (Customize, MCP) and sign in to whatsapp with Google when it asks.',
    ],
    watch: ['There is no client ID or secret to fill in. Leave out the auth block, and the server registers the app itself.'],
    sources: ['https://docs.grok.com/build/agents-window/mcp'],
  },
  {
    id: 'other',
    name: 'Any other app',
    where: 'anything that speaks MCP',
    checked: 'December 21, 2026',
    steps: [
      'Look for a setting called connectors, MCP servers, custom tools or integrations.',
      'Add {mcp} as a remote server. If it asks for a transport, choose Streamable HTTP. If it asks how to sign in, choose OAuth, and leave any API key, bearer token or header fields empty.',
      'Sign in with Google when asked.',
    ],
    watch: ['The server supports OAuth with dynamic client registration, so there is no client ID or key to copy.'],
    sources: [],
  },
];

/** The last step for every app: the only reliable sign that it worked. */
const VERIFY = 'To check that it worked, have the assistant call the link_status tool. If it can\'t find the tool, it isn\'t connected, whatever the app says. The dashboard on this site also lists every app that has signed in.';

const fill = (s: string, mcp: string) => s.replaceAll('{mcp}', mcp);

/** For an assistant walking someone through setup: every guide, plain text. */
export function connectText(origin: string): string {
  const mcp = `${origin}/mcp`;
  return `# Connecting an assistant to WhatsApp MCP

The MCP endpoint is ${mcp} (Streamable HTTP, OAuth with dynamic client registration). Before this step, the user needs an account on ${origin} with WhatsApp linked.

Find the user's app below and give them those steps. If you aren't sure which app or plan they're on, ask first: the steps for ChatGPT on the web and for the ChatGPT desktop app are different, and only one of them works on their phone and in scheduled tasks. These apps change their menus often. Each guide says when it was last checked; if what the user sees doesn't match, read the linked docs rather than guessing.

${VERIFY}
${GUIDES.map((g) => `
## ${g.name}

Works in: ${g.where}. Last checked ${g.checked}.
${g.who ? `\nWho can: ${g.who}\n` : ''}
${g.steps.map((s, i) => `${i + 1}. ${fill(s, mcp)}`).join('\n')}
${g.watch.length ? `\nWatch out for:\n${g.watch.map((w) => `- ${fill(w, mcp)}`).join('\n')}\n` : ''}${g.sources.length ? `\nDocs: ${g.sources.join(' , ')}\n` : ''}`).join('')}`;
}

const css = `
.apps { display: flex; flex-wrap: wrap; gap: 8px; margin: 18px 0 8px; padding: 0; list-style: none; }
.apps a { display: inline-block; padding: 7px 12px; border: 1px solid var(--rule); border-radius: 999px; text-decoration: none; }
section.guide { margin-top: 36px; }
section.guide h2 { margin-bottom: 4px; }
section.guide ol li, section.guide ul li { margin: 6px 0; }
section.guide code { word-break: break-all; }
.checked { font-size: 14px; }
`;

/** The /connect page. */
export function connectPage(origin: string): string {
  const mcp = `${origin}/mcp`;
  const step = (s: string) => esc(fill(s, mcp)).replace(esc(mcp), `<code>${esc(mcp)}</code>`);
  return page('Connect your assistant', `
<h1>Connect your assistant</h1>
<p>First, <a href="/setup">sign in and link WhatsApp</a>. Then add this address in your assistant and sign in with the same Google account:</p>
<p><code>${esc(mcp)}</code></p>
<ul class="apps">${GUIDES.map((g) => `<li><a href="#${g.id}">${esc(g.name)}</a></li>`).join('')}</ul>
<p>${esc(VERIFY)}</p>
${GUIDES.map((g) => `
<section class="guide" id="${g.id}">
<h2>${esc(g.name)}</h2>
<p class="muted checked">Works in ${esc(g.where)}. Last checked ${esc(g.checked)}.</p>
${g.who ? `<p>${esc(g.who)}</p>` : ''}
<ol>${g.steps.map((s) => `<li>${step(s)}</li>`).join('')}</ol>
${g.watch.length ? `<h3>Watch out for</h3><ul>${g.watch.map((w) => `<li>${step(w)}</li>`).join('')}</ul>` : ''}
${g.sources.length ? `<p class="muted checked">From ${g.sources.map((u) => `<a href="${esc(u)}" rel="noopener">${esc(new URL(u).host)}</a>`).join(', ')}</p>` : ''}
</section>`).join('')}
<p style="margin-top:36px">Still stuck? Open an <a href="https://github.com/finereli/whatsapp-mcp/issues">issue on GitHub</a> with the app, your plan and what you see.</p>
<p><a href="/">Back</a></p>`, { css });
}
