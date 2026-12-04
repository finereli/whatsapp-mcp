/**
 * home.ts - the hosted copy's front page: WhatsApp MCP's words on the Fleet's shared page (page.ts and
 * fleet.ts, from the pwa kit's landing item). A copy someone runs for themselves keeps the simpler page in
 * landing.ts, which speaks to its owner.
 */
import { renderLanding, type LandingContent } from './page.js';
import { whatsappMark } from './fleet.js';
import { iconLinks } from './ui.js';
import { fullLine, waitlistForm } from './pages.js';

const REPO = 'https://github.com/finereli/whatsapp-mcp';
const icon = '<svg width="30" height="30" viewBox="0 0 32 32" aria-hidden="true"><path d="M8 5h16a5 5 0 0 1 5 5v7a5 5 0 0 1-5 5H13l-6 5v-5.2A5 5 0 0 1 3 17v-7a5 5 0 0 1 5-5Z" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linejoin="round"/><circle cx="15" cy="13" r="3.6" fill="none" stroke="currentColor" stroke-width="2"/><path d="m17.7 15.7 3 3" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>';
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

const HEADLINE = 'Fully hosted WhatsApp MCP';
const SUBHEAD = 'Search personal and group chats with Claude, ChatGPT or Grok. Voice notes and files included. Encrypted at rest with AES-256-GCM.';

/** The waitlist form, for when every spot is taken. Its fields need styles the shared page doesn't have. */
const waitlistCss = `<style>
.notice p { margin: 0 0 14px; font-size: 17px; }
.waitlist { display: grid; gap: 8px; max-width: 26rem; }
.waitlist label { font-weight: 700; font-size: 15px; }
.waitlist input[type=email] { font: inherit; font-size: 17px; padding: 12px 14px; border-radius: 10px; border: 1px solid var(--rule); background: var(--card); color: var(--ink); }
.waitlist .wl-hint { margin: 0; font-size: 15px; }
.waitlist button { justify-self: start; font: 700 1.05rem/1 Figtree, ui-sans-serif, system-ui, sans-serif; padding: 15px 22px; border-radius: 12px; border: 0; background: var(--accent); color: var(--accent-ink); cursor: pointer; }
</style>`;

export function hostedLanding(origin: string, caps: { signupLimit?: number; maxMessages?: number; full?: boolean } = {}): string {
  const mcp = `${origin}/mcp`;
  const full = Boolean(caps.full);
  const free = caps.signupLimit
    ? `It's free for the first ${caps.signupLimit.toLocaleString('en-US')} people${caps.maxMessages ? `, with room for ${caps.maxMessages.toLocaleString('en-US')} messages each` : ''}.`
    : "It's free while it's in beta.";
  const fee = ' I may charge a small fee later to cover hosting and maintenance.';
  const content: LandingContent = {
    name: 'WhatsApp MCP',
    icon,
    theme: { accent: '#0b6b55', accentDark: '#5fd1a8', band: '#e8f4ee', bandDark: '#0f1a16' },
    title: 'WhatsApp MCP - fully hosted and encrypted',
    description: `${SUBHEAD} No Python, no VPS, no obscure terminal commands.`,
    head: `${iconLinks}
<meta property="og:type" content="website">
<meta property="og:image" content="${esc(origin)}/og.png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta name="twitter:card" content="summary_large_image">${full ? waitlistCss : ''}`,
    headline: HEADLINE,
    subhead: [SUBHEAD, 'No Python, no VPS, no obscure terminal commands. Scan a QR code with your phone, set up a connector in your assistant, and that\'s it.'],
    notice: full
      ? `<p><strong>Full for now.</strong> ${esc(fullLine(caps.signupLimit ?? 0))} Already signed up? <a href="/setup">Sign in</a>.</p>${waitlistForm('landing')}`
      : undefined,
    action: full ? undefined : { label: 'Connect WhatsApp', href: '/setup', icon: whatsappMark(20), second: { label: 'GitHub', href: REPO } },
    install: { label: 'Then add it to', tabs: [
      { tab: 'Claude', how: 'Go to Settings, Connectors, Add custom connector. Paste this and sign in with Google:', code: mcp },
      { tab: 'ChatGPT', how: 'Go to Settings, Connectors, and add a custom MCP server (you may need to turn on developer mode). Paste this and sign in with Google:', code: mcp },
      { tab: 'Grok', how: 'Add this as a custom connector (a remote MCP server) and sign in with Google:', code: mcp },
    ] },
    picture: {
      kind: 'claude',
      connector: 'WhatsApp',
      caption: 'An example of Claude using WhatsApp MCP',
      q: 'Someone in the class parents group posted the field trip form a few weeks ago. Can you find it?',
      a: 'Dana posted it on November 12, with the link to the school\'s form. She said it\'s due this Friday, and the trip is on the 20th. Later in the same thread, Ofer asked about lunch, and the answer was to pack one.',
    },
    before: { h: 'The answer is somewhere in a group', p: [
      'A few weeks ago, someone in the class parents group posted the field trip form. Now it\'s due, and since then there have been 400 more messages: lunch plans, a lost jacket, three polls.',
      'In WhatsApp you have to search for the exact word, so you end up scrolling. Your assistant could find the form in a second, but it can\'t see WhatsApp, and connecting the two has meant installing Python first.',
    ] },
    after: { h: 'Ask, and get the answer', p: [
      'You ask Claude for the field trip form. Claude searches the parents group and the rest of your chats in one go, and comes back with Dana\'s message, the link and the date it\'s due.',
      'The same goes for the link your partner sent in the spring, the voice note you never had time to play, or the client who wrote last week and is still waiting for an answer.',
    ] },
    bridge: { h: 'Set it up once, from your phone', steps: [
      { h: 'Sign in and scan a QR code', p: 'Sign in with Google, then scan the code with WhatsApp, the same way you\'d link WhatsApp Web. The first time you link your account, it takes a minute or two to bring in your recent messages.' },
      { h: 'Add it to your assistant', p: 'In Claude, ChatGPT or Grok, add this address as a connector and sign in with Google.', extra: `<div class="cmd"><code>${esc(mcp)}</code></div>` },
      { h: 'Ask about anything in your chats', p: 'Your assistant can search personal chats and groups in one go, turn voice notes into text, open photos and documents, and list the chats where someone is still waiting for your reply.' },
    ] },
    worth: { h: 'Worth knowing', items: [
      { h: 'Works with your personal WhatsApp', p: 'Use it with your own account and all its chats and groups, not only WhatsApp Business numbers.' },
      { h: 'Everything is encrypted', p: 'Your messages and contact names are stored encrypted with AES-256-GCM, under a key that comes from your sign-in. To unlink WhatsApp and erase everything, press one button on your dashboard.' },
      { h: 'Nothing to install or set up', p: 'You don\'t install anything or keep anything running. Ask from Claude, ChatGPT or Grok on your phone, on the web or on the desktop.' },
      { h: 'Safe read-only access', p: 'Your assistant can\'t send, edit or delete anything in WhatsApp. Nothing goes out in your name, so the risk to your account stays low.' },
      { h: 'Free for now', p: free + fee },
    ] },
    closing: { h: 'Everything in your WhatsApp, one question away.', button: full ? 'Join the waitlist' : 'Connect WhatsApp', href: full ? '#wl-email' : '/setup' },
    more: { h: 'One more thing', p: 'WhatsApp MCP works really well with this too.', products: [
      { name: 'Pyramid', why: 'When your assistant reads your chats, it learns who Dana is and what the two of you are planning. With Pyramid, your assistant can still know that in the next conversation.' },
    ] },
    footer: [
      { label: 'Source on GitHub', href: REPO },
      { label: 'Run your own', href: `${REPO}#run-your-own-copy` },
      { label: 'Privacy policy', href: '/privacy' },
      { label: 'Terms of service', href: '/tos' },
    ],
  };
  return renderLanding(content);
}
