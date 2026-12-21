// pwa-kit: mcp/functions/connect.ts v5
/**
 * How to add an app's MCP endpoint in each assistant, one guide per assistant. One source for
 * whatever the app shows: a /connect page, /connect.txt (for an assistant walking someone
 * through setup), llms.txt, a dashboard, the landing page's tabs, an email.
 *
 * The assistants move their menus around often, so each guide says when it was last checked
 * against the assistant's own docs and lists them. See README "Keeping the connect guides
 * current" for the monthly check. When you check one again, update `checked` even if nothing
 * else changed, and bump the item so every app picks it up.
 *
 * Most steps hold for any remote MCP server with OAuth and dynamic client registration (what
 * mcp-auth.ts serves). What differs per app is filled in from ConnectApp: the name to give it,
 * the short key for command lines and config files, the endpoint, and how to sign in.
 *
 * Origin: WhatsApp MCP's src/connect.ts (December 2026), after a user's assistant followed old
 * ChatGPT steps into the desktop app's Codex settings, where the server never signs in.
 */

export interface ConnectApp {
  /** What to call it in the assistant: "WhatsApp", "Pyramid". */
  name: string;
  /** For command lines and config files: "whatsapp", "pyramid". */
  key: string;
  /** The endpoint: "https://pyramid.finereli.com/mcp". */
  mcp: string;
  /** The sign-in sentence, said in the app's words: "Sign in with Google, with the same account you use on this site." */
  signIn: string;
  /** The same in a few words, for short lines: "sign in with Google". Defaults to "sign in". */
  signInShort?: string;
}

export interface Guide {
  /** Stable ids, used in links (/import?to=chatgpt) and anchors: chatgpt, claude, claude-code, codex, grok, gemini, cursor, other. */
  id: string;
  name: string;
  /** Where it works, in a few words. */
  where: string;
  /** The date this was last checked against `sources`. */
  checked: string;
  /** Who can do it, when that's limited. */
  who?: string;
  /** In order. {name}, {key}, {mcp} and {signIn} are filled in from the app. */
  steps: string[];
  /** One sentence for a tab or a card, ending before the thing to copy ("…paste this and {signInShort}:"). */
  short: string;
  /** The thing to copy, when it isn't the endpoint (a command, a config line). */
  copy?: string;
  /** The mistakes people actually make, and how to tell. */
  watch: string[];
  sources: string[];
}

export const GUIDES: Guide[] = [
  {
    id: 'chatgpt',
    name: 'ChatGPT',
    where: 'chatgpt.com in a browser',
    checked: 'December 21, 2026',
    who: "OpenAI's help center only lists Business, Enterprise and Edu workspaces for custom MCP servers. People with personal accounts have connected too, but OpenAI doesn't promise it, and on some personal accounts the option is missing, or ChatGPT says it's connected and loads no tools. On a Business workspace, only an admin or owner can add it.",
    short: 'On chatgpt.com in a browser, open Plugins, select +, then Add custom MCP server. Name it {name}, choose OAuth, paste this and {signInShort}:',
    steps: [
      'Open chatgpt.com in a browser. OpenAI says custom MCP servers can only be added on the web, not in the phone app.',
      'Open Plugins in the sidebar, select the plus button, then Add custom MCP server.',
      'Name it {name}, and under Connection enter {mcp}',
      'For authentication, choose OAuth.',
      'Tick "I understand and want to continue", then select Create as a plugin.',
      '{signIn} Allow access when asked.',
      'Install the plugin if ChatGPT offers it, start a new chat, type @ and pick {name}.',
    ],
    watch: [
      "If the form asks you to choose between STDIO and Streamable HTTP, or has fields for a bearer token environment variable and headers, you're in the desktop app's Settings, MCP servers. That screen belongs to Codex. A server added there only works in that app on that computer, not on chatgpt.com, on your phone or in scheduled tasks. Go to chatgpt.com in a browser instead.",
      "Don't use Plugin Creator for this. It writes a plugin file, but it doesn't connect the server or sign you in.",
      'ChatGPT uses a plugin for the message you @-mention it in. When a follow-up needs it again, mention {name} again.',
      "Older instructions say Settings, Connectors, developer mode. That's the legacy flow, and many accounts no longer have it.",
      "OpenAI doesn't say whether scheduled tasks can use a custom MCP server. Try it, but don't build on it until you've seen a task actually use it.",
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
    short: 'Go to Settings, Connectors, select + Add, then Add custom connector. Paste this, select Connect and {signInShort}:',
    steps: [
      'Open the connectors page (Settings, Connectors).',
      'Select + Add, then Add custom connector.',
      'Enter {mcp} and select Continue.',
      'Leave the sign-in method on OAuth, the one Claude detects, and select Add.',
      'Select Connect. {signIn}',
    ],
    watch: [
      "Once it's added on the web, it works in the desktop and phone apps too, because the connection runs from Claude's servers, not your device.",
      'You can turn it on or off for a chat with the + button in the message box, under Connectors.',
    ],
    sources: ['https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp'],
  },
  {
    id: 'claude-code',
    name: 'Claude Code',
    where: 'your terminal',
    checked: 'December 21, 2026',
    short: 'Run this in your terminal, then type /mcp in Claude Code, choose {key} and {signInShort}:',
    copy: 'claude mcp add --transport http {key} {mcp}',
    steps: [
      'Run  claude mcp add --transport http {key} {mcp}',
      'In Claude Code, type /mcp, choose {key} and sign in.',
    ],
    watch: [],
    sources: ['https://code.claude.com/docs/en/mcp'],
  },
  {
    id: 'codex',
    name: 'Codex and the ChatGPT desktop app',
    where: 'one computer: the ChatGPT desktop app, the Codex CLI and the IDE extension share one setup',
    checked: 'December 21, 2026',
    short: 'In the ChatGPT desktop app, open Settings, MCP servers, Add server. Choose Streamable HTTP, paste this, then select Authenticate:',
    steps: [
      'In the ChatGPT desktop app, open Settings, then MCP servers, and select Add server.',
      'Name it {key}, choose Streamable HTTP and enter {mcp}. Leave the bearer token and header fields empty.',
      'Save, then select Restart.',
      'Select Authenticate next to {key}. {signIn}',
      'From the Codex CLI instead: run  codex mcp add {key} --url {mcp}  and then  codex mcp login {key}',
    ],
    watch: [
      'This only works on the computer where you set it up. For chatgpt.com, the ChatGPT phone app or scheduled tasks, follow the ChatGPT guide instead.',
      'If it shows as added but no {name} tools appear, it probably still needs Authenticate.',
    ],
    sources: ['https://developers.openai.com/codex/mcp'],
  },
  {
    id: 'grok',
    name: 'Grok',
    where: 'grok.com and the Grok apps',
    checked: 'December 21, 2026',
    who: 'On Grok Business and Enterprise, a team admin adds it first in the console (console.x.ai, Grok Business, Connectors), and then each person connects at grok.com/connectors.',
    short: 'Open grok.com/connectors, select + Add Connector, choose Other, paste this and {signInShort}:',
    steps: [
      'Open grok.com/connectors and select + Add Connector.',
      'Choose Other and enter {mcp}',
      '{signIn}',
    ],
    watch: ['In the desktop app, the same thing is at the bottom of Connect apps: Add a custom connector, type Remote HTTPS.'],
    sources: ['https://docs.grok.com/grok/connector-management'],
  },
  {
    id: 'gemini',
    name: 'Gemini',
    where: 'gemini.google.com, and then the Gemini phone app too',
    checked: 'December 21, 2026',
    who: "Google lists it for personal Google accounts, in English, for people 18 or over in the US, with Gemini's History on. It isn't available when you sign in to Gemini with a work or school account.",
    short: 'On gemini.google.com, open Settings, Connected Apps, then Add a custom app. Paste this, select Next and {signInShort}:',
    steps: [
      'On a computer, open gemini.google.com. Google says custom apps can only be added on the web.',
      'At the bottom, select Settings, then Connected Apps. If Connected Apps isn\'t there, open Personal Intelligence first, then Connected Apps.',
      'Under Custom apps, select Add a custom app (or the field that says to add one) and enter {mcp}',
      'Leave Advanced features alone: there are no credentials to enter. Select Next.',
      '{signIn} Allow access when asked.',
      'In a chat, type @ and pick {name} to make sure Gemini uses it.',
    ],
    watch: [
      "If you don't see Custom apps, check that Gemini's History is on: custom apps are unavailable when it's off.",
      'Once added on the web, it works in the Gemini phone app too.',
    ],
    sources: ['https://support.google.com/gemini/answer/17209137'],
  },
  {
    id: 'cursor',
    name: 'Cursor and Grok Build',
    where: 'the editor, its agents and its terminal app',
    checked: 'December 21, 2026',
    short: 'Add this to ~/.cursor/mcp.json, then {signInShort} from the MCP settings:',
    copy: '{ "mcpServers": { "{key}": { "url": "{mcp}" } } }',
    steps: [
      'Add this to ~/.cursor/mcp.json (or to .cursor/mcp.json in one project):  { "mcpServers": { "{key}": { "url": "{mcp}" } } }',
      'Open the MCP settings (Customize, MCP) and sign in to {key} when it asks.',
    ],
    watch: ['There is no client ID or secret to fill in. Leave out the auth block, and the server registers the app itself.'],
    sources: ['https://docs.grok.com/build/agents-window/mcp'],
  },
  {
    id: 'other',
    name: 'Any other app',
    where: 'anything that speaks MCP',
    checked: 'December 21, 2026',
    short: 'Add this as a remote MCP server (Streamable HTTP, OAuth, no keys or headers) and {signInShort}:',
    steps: [
      'Look for a setting called connectors, MCP servers, custom tools or integrations.',
      'Add {mcp} as a remote server. If it asks for a transport, choose Streamable HTTP. If it asks how to sign in, choose OAuth, and leave any API key, bearer token or header fields empty.',
      '{signIn}',
    ],
    watch: ['The server supports OAuth with dynamic client registration, so there is no client ID or key to copy.'],
    sources: [],
  },
];

/** A guide with the app's details filled in. */
export type FilledGuide = Guide;

const fill = (s: string, app: ConnectApp) =>
  s.replaceAll('{signInShort}', app.signInShort ?? 'sign in').replaceAll('{name}', app.name).replaceAll('{key}', app.key).replaceAll('{mcp}', app.mcp).replaceAll('{signIn}', app.signIn);

/** One guide by id, filled in, or undefined. */
export function guide(app: ConnectApp, id: string): FilledGuide | undefined {
  const g = GUIDES.find((g) => g.id === id);
  return g && {
    ...g, who: g.who && fill(g.who, app), steps: g.steps.map((s) => fill(s, app)), watch: g.watch.map((w) => fill(w, app)),
    short: fill(g.short, app), copy: fill(g.copy ?? '{mcp}', app),
  };
}

/** Every guide, filled in, in the kit's order or with some ids first ("the one you're moving to"). */
export function guides(app: ConnectApp, first: string[] = []): FilledGuide[] {
  const rank = (id: string) => (first.includes(id) ? first.indexOf(id) : first.length);
  return GUIDES.map((g) => guide(app, g.id)!).sort((a, b) => rank(a.id) - rank(b.id));
}

/** One guide as plain text: for an email, or a short answer from an assistant. */
export function guideText(g: FilledGuide): string {
  return [
    `${g.name} (${g.where}):`,
    ...g.steps.map((s, i) => `${i + 1}. ${s}`),
  ].join('\n');
}

/**
 * Every guide as plain text, for an assistant walking someone through setup (/connect.txt).
 * `intro` is the app's own opening (what to do first, how to check it worked).
 */
export function connectText(app: ConnectApp, intro: string): string {
  return `# Connecting an assistant to ${app.name}

The MCP endpoint is ${app.mcp} (Streamable HTTP, OAuth with dynamic client registration).

${intro}

Find the user's app below and give them those steps. If you aren't sure which app or plan they're on, ask first: the steps for ChatGPT on the web and for the ChatGPT desktop app are different, and only one of them works on their phone and in scheduled tasks. These apps change their menus often. Each guide says when it was last checked; if what the user sees doesn't match, read the linked docs rather than guessing.
${guides(app).map((g) => `
## ${g.name}

Works in: ${g.where}. Last checked ${g.checked}.
${g.who ? `\nWho can: ${g.who}\n` : ''}
${g.steps.map((s, i) => `${i + 1}. ${s}`).join('\n')}
${g.watch.length ? `\nWatch out for:\n${g.watch.map((w) => `- ${w}`).join('\n')}\n` : ''}${g.sources.length ? `\nDocs: ${g.sources.join(' , ')}\n` : ''}`).join('')}`;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/**
 * One guide as an HTML fragment (no page around it): the steps as a list, with the endpoint in
 * <code>, then who can, what to watch for and the docs. `brief` leaves out all but the steps, for
 * a tab or a card. The app styles it; classes: .guide, .muted.
 */
export function guideHtml(g: FilledGuide, app: ConnectApp, o: { brief?: boolean; heading?: 'h2' | 'h3' | false } = {}): string {
  const step = (s: string) => esc(s).replaceAll(esc(app.mcp), `<code>${esc(app.mcp)}</code>`);
  const hx = o.heading === undefined ? 'h2' : o.heading;
  return `<section class="guide" id="${esc(g.id)}">
${hx ? `<${hx}>${esc(g.name)}</${hx}>` : ''}
${o.brief ? '' : `<p class="muted">Works in ${esc(g.where)}. Last checked ${esc(g.checked)}.</p>${g.who ? `\n<p>${esc(g.who)}</p>` : ''}`}
<ol>${g.steps.map((s) => `<li>${step(s)}</li>`).join('')}</ol>
${!o.brief && g.watch.length ? `<h3>Watch out for</h3><ul>${g.watch.map((w) => `<li>${step(w)}</li>`).join('')}</ul>` : ''}
${!o.brief && g.sources.length ? `<p class="muted">From ${g.sources.map((u) => `<a href="${esc(u)}" rel="noopener">${esc(new URL(u).host)}</a>`).join(', ')}</p>` : ''}
</section>`;
}

/**
 * Tabs for a landing page's install box (pwa-kit landing, InstallTab): the short line, the thing
 * to copy, and a link to the full steps. `connectPath` is where the app serves the full guides
 * ("/connect"); each tab links to its guide there.
 */
export function installTabs(app: ConnectApp, ids: string[], connectPath = '/connect'): Array<{ tab: string; how: string; code: string; more: { label: string; href: string } }> {
  return ids.flatMap((id) => {
    const g = guide(app, id);
    return g ? [{ tab: g.name, how: g.short, code: g.copy!, more: { label: 'Step by step', href: `${connectPath}#${g.id}` } }] : [];
  });
}
