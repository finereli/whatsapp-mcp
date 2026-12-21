// pwa-kit: landing/functions/page.ts v19
/**
 * page.ts - the landing page shared by the Fleet (Pyramid, WhatsApp MCP, Mesh, Slow Reader...).
 *
 * One structure and one look, so the products read as a family; each app passes only its
 * words, its accent and its picture. The order follows the copywriting skill: a first screen
 * that makes a stranger understand (title, subhead, picture, first step), then one straight
 * persuasion (before, after, bridge), the rest of the benefits, a close, and one more thing
 * (the other Fleet products, each in the words of its own page).
 *
 * The picture is either a chat in Claude (an add-on shown inside the product it adds to,
 * played once, following the landing-animation skill) or the app's own HTML (a screenshot,
 * a phone frame).
 *
 * renderArticle() puts a longer piece (an opinion article linked from the page) in the same
 * look: the same top bar, type and accent, one readable column, and a close back to the start.
 *
 * renderAccount() is the signed-in page beside them (WhatsApp MCP's linked numbers and agents,
 * Pyramid's import): the same top bar and accent, and a column the app's script fills with
 * cards (client/account-ui.ts). See the README's "Account pages".
 */
import { FLEET, claudeMark, geminiMark, githubMark, grokMark, openaiMark, type FleetProduct } from './fleet.js';

/** One assistant in the install box. `more` links to the full steps (pwa-kit mcp connect.ts: installTabs builds these). */
export interface InstallTab { tab: string; how: string; code: string; more?: { label: string; href: string } }
export interface Link { label: string; href: string }
export interface Block { h: string; p: string }
export interface Step extends Block { /** extra HTML under the step, trusted */ extra?: string }

export interface LandingContent {
  /** Product name, as in the top bar and the before/after tags. */
  name: string;
  /** Inline SVG of the product's mark; sized by the page. */
  icon: string;
  /** The accent, light and dark, plus the tinted band behind the hero. */
  theme: { accent: string; accentDark: string; band: string; bandDark: string };
  /** <title> and meta description. */
  title: string;
  description: string;
  headline: string;
  /** One paragraph, or several (a short second line such as what it works with). */
  subhead: string | string[];
  /** A button under the subhead, for a product whose first step is a page of its own (WhatsApp MCP:
   *  sign in and link the phone), with an optional small line beside it. */
  action?: { label: string; href: string; note?: string; /** trusted SVG before the label (the kit's whatsappMark, say) */ icon?: string; /** a quieter second button beside it; GitHub gets its logo */ second?: Link };
  /** Trusted HTML above the action, for a state worth saying first (full, with a waitlist form). */
  notice?: string;
  /** Trusted HTML for <head>: the app's icons, social card, extra CSS. */
  head?: string;
  /** The first step, as tabs (the first tab is the default). Logos for Claude, Claude Code, ChatGPT and Grok are added by name. */
  install?: { label: string; tabs: InstallTab[] };
  /** The hero picture: a chat in Claude, or the app's own trusted HTML. */
  picture:
    | { kind: 'claude'; connector: string; q: string; a: string; caption: string }
    | { kind: 'html'; html: string; caption: string };
  before: { h: string; p: string[] };
  after: { h: string; p: string[] };
  bridge: { h: string; steps: Step[] };
  /** An idea the reader needs to see why this product is different (Pyramid: memory versus a
   *  database), after the steps, with an optional link to read more. */
  explain?: { h: string; p: string[]; link?: Link };
  /** The rest of the benefits and the objections still open. */
  worth: { h: string; items: Block[] };
  closing: { h: string; button: string; href: string };
  /** One more thing: the other Fleet products to show, by name, each with why it goes with this one. */
  more?: { h: string; p: string; products: { name: string; why: string }[] };
  /** Top bar links (an article, say), shown before topLink. */
  nav?: Link[];
  /** Top bar link (usually GitHub) and footer links. */
  topLink?: Link;
  footer: Link[];
}

/** A longer piece in the same look, linked from the landing page. */
export interface ArticleContent {
  name: string;
  icon: string;
  theme: LandingContent['theme'];
  title: string;
  description: string;
  headline: string;
  /** A line under the headline saying what the piece is. */
  deck?: string;
  byline?: string;
  /** The body, as trusted HTML (h2, p, ul, blockquote). */
  body: string;
  closing?: { h: string; button: string; href: string };
  nav?: Link[];
  topLink?: Link;
  footer: Link[];
}

/** A signed-in page: what the person has, its state, and what they can do (README: "Account pages"). */
export interface AccountContent {
  name: string;
  icon: string;
  theme: LandingContent['theme'];
  title: string;
  description: string;
  /** The page's heading: the task or the product ("Bring your history", "WhatsApp MCP"). */
  headline: string;
  /** One line under it, for someone who isn't signed in yet. */
  deck?: string;
  /** The app's script (trusted), which draws the page into #app with client/account-ui.ts. */
  script: string;
  nav?: Link[];
  topLink?: Link;
  footer: Link[];
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
/** Escaped, with break opportunities after slashes, so an address wraps at a slash, not mid-word. */
const breakable = (s: string) => esc(s).replace(/\/(?=[^/])/g, '/<wbr>');
const sized = (svg: string, n: number) => svg.replace(/width="[^"]*"/, `width="${n}"`).replace(/height="[^"]*"/, `height="${n}"`);

const TAB_MARKS: Record<string, string> = { 'Claude Code': claudeMark(15), Claude: claudeMark(15), ChatGPT: openaiMark(15), Grok: grokMark(15), Gemini: geminiMark(15) };
const sendIcon = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19V5M5 12l7-7 7 7"/></svg>';
const arrowIcon = '<svg width="44" height="44" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14M13 6l6 6-6 6"/></svg>';

const F = 'Figtree, ui-sans-serif, system-ui, sans-serif';

function css(t: LandingContent['theme']): string {
  return `
/* VOICE occasion, quiet: product pages for people who connect AI assistants to their own life
   IDEA the product working, shown before anything is claimed
   PICTURE the product in use (a chat in Claude, or the app), 40-50% of the first screen
   COLOUR white ground, near-black ink, one accent per product in flat bands
   TYPE Figtree 800 for display, 400 for text; four sizes, far apart
   LAYOUT laptop: words and first step left, picture right; phone: words, first step, picture */
:root { color-scheme: light dark;
  --bg: light-dark(#ffffff, #111110); --ink: light-dark(#14120f, #f3efe8); --muted: light-dark(#5e574d, #b3aa9c);
  --rule: light-dark(#e7e1d7, #2c2822); --fog: light-dark(#f7f4ef, #191714); --code: light-dark(#f3eee6, #221f1a); --card: light-dark(#ffffff, #1a1815);
  --accent: light-dark(${t.accent}, ${t.accentDark}); --accent-ink: light-dark(#ffffff, #111110); --band: light-dark(${t.band}, ${t.bandDark}); }
:root[data-theme=light] { color-scheme: light; } :root[data-theme=dark] { color-scheme: dark; }
* { box-sizing: border-box; min-width: 0; }
html { -webkit-text-size-adjust: 100%; }
body { margin: 0; background: var(--bg); color: var(--ink); font: 400 19px/1.55 ${F}; overflow-x: clip; }
a { color: inherit; }
p { margin: 0 0 18px; max-width: 36rem; }
code { background: var(--code); border-radius: 6px; padding: 2px 7px; font: 0.82em ui-monospace, SFMono-Regular, Menlo, monospace; }
.wrap { max-width: 1180px; margin: 0 auto; padding-left: max(5vw, 16px, env(safe-area-inset-left, 0px)); padding-right: max(5vw, 16px, env(safe-area-inset-right, 0px)); }
.sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
.muted { color: var(--muted); }
a:focus-visible, button:focus-visible { outline: 3px solid var(--ink); outline-offset: 3px; }

/* four sizes: display, section, body (19px), small (15px) */
h1 { font: 800 clamp(2.3rem, 8.2vw, 3.3rem)/1.03 ${F}; letter-spacing: -0.03em; margin: 0 0 18px; }
h2 { font: 800 clamp(1.8rem, 5vw, 2.7rem)/1.08 ${F}; letter-spacing: -0.025em; margin: 0 0 18px; }
h3 { font: 700 1.15rem/1.3 ${F}; margin: 0 0 6px; }
.small, footer { font-size: 15px; }
.button { display: inline-block; font: 700 1.05rem/1 ${F}; padding: 17px 24px; border-radius: 12px; background: var(--accent); color: var(--accent-ink); text-decoration: none; }
.button:hover { filter: brightness(1.07); }

.heroband { background: var(--band); }
.top { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px 16px; padding-top: 18px; }
.brand { display: inline-flex; align-items: center; gap: 10px; text-decoration: none; font: 800 1.15rem/1 ${F}; }
.brand svg { display: block; color: var(--accent); }
.toplinks { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 18px; }
.top a.small { text-decoration: none; color: var(--muted); }
.top a.gh { display: inline-flex; align-items: center; gap: 6px; }
@media (max-width: 560px) { .top a.gh span { display: none; } .toplinks { gap: 8px 16px; } }
.top a.small:hover { color: var(--ink); }
.hero { display: grid; gap: 18px; padding-top: 20px; padding-bottom: 40px; grid-template-areas: "text" "install" "picture"; }
.hero-text { grid-area: text; } .picture { grid-area: picture; margin: 0; } .install { grid-area: install; }
.lede { font-size: 1.05rem; line-height: 1.5; margin: 0; }
.lede + .lede { margin-top: 12px; }
.action { display: flex; flex-wrap: wrap; align-items: center; gap: 10px 18px; margin-top: 26px; }
.action .small { margin: 0; color: var(--muted); flex-basis: 100%; }
.button.ghost { display: inline-flex; align-items: center; gap: 9px; background: none; color: var(--ink); box-shadow: inset 0 0 0 2px var(--ink); }
.button.ghost:hover { filter: none; background: var(--card); }
.button.ghost .mark { margin: -3px 0; }
.button.withicon { display: inline-flex; align-items: center; gap: 9px; } .button.withicon .mark { margin: -3px 0; }
.notice { margin-top: 22px; }
@media (min-width: 940px) {
  .hero { grid-template-columns: minmax(0, 1.08fr) minmax(0, 0.92fr); grid-template-areas: "text picture" "install picture"; column-gap: 64px; row-gap: 28px; align-items: end; padding-top: 64px; padding-bottom: 80px; }
  .install { align-self: start; }
  .lede { font-size: 1.3rem; }
}

/* The first step, as tabs */
.install .more { display: inline-block; margin-top: 10px; font-size: 14px; color: var(--muted); }
.install { background: var(--card); border: 1px solid var(--rule); border-radius: 16px; padding: 12px 14px 14px; }
.tabs { display: flex; flex-wrap: wrap; gap: 2px; margin: 0 0 8px; }
.tab { display: inline-flex; align-items: center; gap: 5px; font: 700 14px/1 ${F}; padding: 8px 10px; border-radius: 999px; border: 1px solid transparent; background: none; color: var(--muted); cursor: pointer; }
.tab[aria-selected="true"] { background: var(--band); border-color: var(--rule); color: var(--ink); }
.tab .mark { flex: none; } .tab .mark.gemini { color: #3186ff; } .tab .mark:not(.claude) { color: var(--ink); }
@media (max-width: 480px) { .install .tabs { flex-wrap: nowrap; gap: 0; overflow-x: auto; scrollbar-width: none; } .install .tabs::-webkit-scrollbar { display: none; } .install .copyrow code { font-size: 11.5px; padding: 10px 9px; } .install .tab { padding: 8px 6px; font-size: 13px; gap: 4px; white-space: nowrap; } .install .tab .mark { width: 13px; height: 13px; } }
.panel p { font-size: 15px; line-height: 1.45; color: var(--muted); margin: 0 0 10px; max-width: none; }
.copyrow { display: flex; gap: 8px; align-items: stretch; }
.copyrow code { flex: 1; display: block; padding: 10px 11px; border-radius: 10px; font-size: 12.5px; white-space: normal; overflow-wrap: anywhere; }
@media (min-width: 940px) { .copyrow code { font-size: 14px; padding: 11px 12px; } }
.copy { flex: none; font: 700 14px/1 ${F}; padding: 0 12px; border-radius: 10px; border: 0; background: var(--accent); color: var(--accent-ink); cursor: pointer; }

/* The chat in Claude: its cream ground, serif replies, rounded input and orange mark */
.window { --cl-bg: light-dark(#faf9f5, #262624); --cl-ink: light-dark(#141413, #f5f4ef); --cl-me: light-dark(#f0eee6, #141413); --cl-line: light-dark(#e8e5dc, #3a3935); --cl-orange: #d97757;
  border-radius: 16px; background: var(--cl-bg); color: var(--cl-ink); border: 1px solid var(--cl-line); overflow: hidden; display: flex; flex-direction: column; height: 362px;
  box-shadow: 0 1px 1px rgba(0,0,0,.04), 0 18px 40px -16px rgba(60,40,10,.28); }
@media (min-width: 940px) { .window { height: 460px; } }
@media (prefers-color-scheme: dark) { .window { box-shadow: 0 0 0 1px rgba(255,255,255,.05), 0 24px 60px -20px rgba(0,0,0,.7); } }
.titlebar { display: flex; align-items: center; gap: 7px; padding: 13px 14px; border-bottom: 1px solid var(--cl-line); }
.titlebar i { width: 11px; height: 11px; border-radius: 50%; background: #ff5f57; }
.titlebar i:nth-child(2) { background: #febc2e; } .titlebar i:nth-child(3) { background: #28c840; }
.titlebar b { flex: 1; display: inline-flex; align-items: center; justify-content: center; gap: 6px; margin-right: 47px; font: 600 0.82rem/1 ui-sans-serif, system-ui, sans-serif; }
.mark.claude { color: #d97757; flex: none; }
.thread { flex: 1; min-height: 0; padding: 14px 14px 6px; display: flex; flex-direction: column; gap: 10px; overflow: hidden; scroll-behavior: smooth; font-size: 15.5px; line-height: 1.45; }
@media (min-width: 940px) { .thread { font-size: 16.5px; padding: 20px 20px 10px; gap: 14px; } }
.empty { margin: auto; text-align: center; display: grid; justify-items: center; gap: 12px; transition: opacity .4s; }
.empty b { font: 400 1.05rem/1.3 Georgia, 'Times New Roman', serif; }
.empty.gone { opacity: 0; }
.msg { animation: rise .35s ease-out both; }
.msg.me { align-self: flex-end; max-width: 86%; background: var(--cl-me); border-radius: 14px; padding: 10px 15px; }
.msg.ai { align-self: flex-start; max-width: 94%; }
.msg.ai .answer { font-family: Georgia, 'Times New Roman', serif; font-size: 1.04em; line-height: 1.6; }
.msg.ai > .mark { display: block; margin-top: 10px; }
.answer .w { animation: fade .25s ease-out both; }
.thinking { padding: 6px 0; } .thinking .mark { animation: pulse 1.1s ease-in-out infinite; }
.composer { display: flex; padding: 4px 12px 12px; }
.box { flex: 1; border: 1px solid var(--cl-line); border-radius: 18px; background: light-dark(#ffffff, #30302e); padding: 10px 10px 8px 14px; box-shadow: 0 2px 8px -4px rgba(0,0,0,.12); }
.field { min-height: 26px; padding-top: 3px; font-size: 0.93rem; line-height: 1.4; overflow-wrap: anywhere; }
.field .ph { color: var(--muted); } .field.has .ph { display: none; }
.caret { display: inline-block; vertical-align: text-bottom; width: 2px; height: 1.15em; margin-left: 1px; background: var(--cl-ink); animation: blink 1s steps(2, start) infinite; visibility: hidden; }
.field.live .caret { visibility: visible; }
.boxrow { display: flex; align-items: center; gap: 8px; margin-top: 6px; }
.plus { width: 28px; height: 28px; display: grid; place-items: center; border: 1px solid var(--cl-line); border-radius: 8px; color: var(--muted); font-size: 18px; line-height: 1; }
.chip { display: inline-flex; align-items: center; gap: 5px; padding: 0 9px; height: 28px; border: 1px solid var(--cl-line); border-radius: 8px; font-size: 13px; font-weight: 600; color: var(--accent); }
.send { margin-left: auto; width: 32px; height: 32px; border-radius: 9px; border: 0; display: grid; place-items: center; background: light-dark(#e3c8bb, #6b4436); color: #fff; transition: background .2s, transform .15s; }
.send.on { background: var(--cl-orange); } .send.press { transform: scale(.9); }
@keyframes blink { to { visibility: hidden; } }
@keyframes rise { from { opacity: 0; transform: translateY(8px); } }
@keyframes fade { from { opacity: 0; } }
@keyframes pulse { 50% { transform: scale(.82) rotate(20deg); opacity: .6; } }
@media (prefers-reduced-motion: reduce) { .msg, .answer .w, .caret, .thinking .mark { animation: none; } }

/* Before, after, bridge */
.section { padding-top: clamp(56px, 8vw, 104px); }
.ba { display: grid; gap: 14px; grid-template-columns: minmax(0, 1fr); }
@media (min-width: 940px) { .ba { grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr); gap: 22px; align-items: stretch; } }
.card { border-radius: 22px; padding: 26px 26px 10px; }
.before.card { background: var(--fog); } .after.card { background: var(--band); }
.card h2 { font-size: clamp(1.6rem, 4.2vw, 2.2rem); }
.tag { display: inline-block; font: 700 14px/1 ${F}; padding: 7px 12px; border-radius: 999px; margin-bottom: 14px; }
.before .tag { background: var(--rule); color: var(--muted); } .after .tag { background: var(--accent); color: var(--accent-ink); }
.arrow { display: grid; place-items: center; color: var(--accent); }
.arrow svg { transform: rotate(90deg); }
@media (min-width: 940px) { .arrow svg { transform: none; } }
.steps { list-style: none; padding: 0; margin: 8px 0 0; display: grid; gap: 36px; counter-reset: step; }
@media (min-width: 940px) { .steps { grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 48px; } }
.steps > li { counter-increment: step; }
.steps > li::before { content: counter(step); display: grid; place-items: center; width: 44px; height: 44px; border-radius: 50%; background: var(--accent); color: var(--accent-ink); font: 800 1.2rem/1 ${F}; margin-bottom: 16px; }
.steps p { margin: 0 0 12px; }
.steps code { overflow-wrap: anywhere; }
.cmd { margin: 4px 0 10px; } .cmd code { display: block; padding: 12px 14px; border-radius: 10px; font-size: 15px; }
.steps .alt { font-size: 15px; }

/* The rest, the close, one more thing */
.facts { list-style: none; margin: 8px 0 0; padding: 0; display: grid; gap: 28px; }
@media (min-width: 720px) { .facts { grid-template-columns: repeat(2, minmax(0, 1fr)); column-gap: 56px; } }
.facts strong { display: block; font: 700 1.15rem/1.3 ${F}; margin-bottom: 4px; }
.closingband { background: var(--band); margin-top: clamp(56px, 8vw, 104px); }
.closing { padding-top: clamp(48px, 7vw, 88px); padding-bottom: clamp(48px, 7vw, 88px); display: grid; gap: 24px; justify-items: start; }
.closing h2 { margin: 0; max-width: 20ch; }
.more .lead { margin: 0 0 28px; }
.pair-list { display: grid; gap: 18px; max-width: 46rem; }
.pair { display: grid; gap: 10px; padding: 28px 28px 26px; border: 2px solid var(--rule); border-radius: 22px; text-decoration: none; color: inherit; }
.pair:hover { border-color: var(--pc); }
.pname { font: 700 15px/1 ${F}; color: var(--pc); }
.pair strong { font: 800 clamp(1.5rem, 4vw, 2rem)/1.1 ${F}; letter-spacing: -0.02em; }
.pair .why { font-size: 17px; }
.go { font-weight: 700; color: var(--pc); }
.readmore { font-weight: 700; color: var(--accent); text-decoration: none; }
.readmore:hover { text-decoration: underline; }

/* An article */
.article-head { padding-top: clamp(28px, 6vw, 72px); padding-bottom: clamp(36px, 6vw, 72px); }
.article-head h1, .article-head .deck, .article-head .byline { max-width: 40rem; }
.deck { font-size: 1.15rem; line-height: 1.5; margin: 0 0 14px; }
@media (min-width: 940px) { .deck { font-size: 1.3rem; } }
.byline { color: var(--muted); font-size: 15px; margin: 0; }
.article { padding-top: clamp(36px, 6vw, 64px); }
.article > * { max-width: 40rem; }
.article h2 { font-size: clamp(1.5rem, 4vw, 2rem); margin: 52px 0 14px; }
.article h2:first-child { margin-top: 0; }
.article blockquote { margin: 0 0 18px; padding-left: 18px; border-left: 3px solid var(--accent); }
/* account pages (renderAccount, client/account-ui.ts): a card per thing the person has, its state as a pill,
   a few numbers, a meter, the card's own actions along its bottom, lists of rows, and a quiet footer */
.acct-head { padding-top: clamp(24px, 5vw, 56px); padding-bottom: clamp(28px, 5vw, 48px); }
.acct-head h1 { font-size: clamp(2rem, 7vw, 2.8rem); max-width: 40rem; }
.acct-head .deck { color: var(--muted); max-width: 36rem; margin: 0; }
.acct { padding-top: clamp(28px, 5vw, 48px); }
.acct > * { max-width: 36rem; }
.acct p { font-size: 17px; }
.acct h2 { font-size: 1.35rem; letter-spacing: -0.01em; margin: 40px 0 10px; }
.acct .button { border: 0; cursor: pointer; }
.acct .button[disabled] { opacity: .45; cursor: default; filter: none; }
:root { --ok-bg: light-dark(#dcefe5, #1d3d31); --ok-ink: light-dark(#0b5d4b, #8fe0bf); --warn-bg: light-dark(#fbeed8, #3b2e17); --warn-ink: light-dark(#7a4a0b, #f2c98a);
  --busy-bg: light-dark(#e1e9f5, #1b2b40); --busy-ink: light-dark(#1d4a85, #a9c6f0); --err: light-dark(#a8261d, #ff9a8f); --soft: light-dark(#faf8f5, #161412); }
.acct-cards { display: grid; gap: 14px; margin: 0 0 14px; }
.acct-card { background: var(--card); border: 1px solid var(--rule); border-radius: 16px; overflow: hidden; }
.acct-body { padding: 16px 18px; display: grid; gap: 12px; }
.acct-body > * { margin: 0; }
.acct-card-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; }
.acct-title { font-weight: 700; font-size: 1.1rem; line-height: 1.3; overflow-wrap: anywhere; }
.acct-sub { color: var(--muted); font-size: 15px; font-variant-numeric: tabular-nums; }
.acct-pill { flex: none; font-size: 13px; font-weight: 700; border-radius: 999px; padding: 4px 10px; }
.acct-pill.ok { background: var(--ok-bg); color: var(--ok-ink); } .acct-pill.warn { background: var(--warn-bg); color: var(--warn-ink); } .acct-pill.busy { background: var(--busy-bg); color: var(--busy-ink); }
.acct-stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(7rem, 1fr)); gap: 8px; }
.acct-stats .k { display: block; font-size: 13px; color: var(--muted); } .acct-stats .v { font-weight: 700; font-variant-numeric: tabular-nums; }
.acct-tags { display: flex; flex-wrap: wrap; gap: 6px; margin: 0; padding: 0; list-style: none; }
.acct-tags li { font-size: 14px; border-radius: 999px; padding: 3px 10px; background: var(--soft); border: 1px solid var(--rule); }
.acct-tags li .n { color: var(--muted); font-variant-numeric: tabular-nums; margin-left: 5px; }
.acct-meter { height: 6px; border-radius: 99px; background: var(--rule); overflow: hidden; }
.acct-meter i { display: block; height: 100%; background: var(--accent); border-radius: 99px; transition: width .6s ease; }
.acct-meter.wait i { width: 35%; animation: acct-slide 1.4s ease-in-out infinite; }
@keyframes acct-slide { 0% { margin-left: -35%; } 100% { margin-left: 100%; } }
@media (prefers-reduced-motion: reduce) { .acct-meter i { transition: none; } .acct-meter.wait i { animation: none; } }
.acct-actions { display: flex; flex-wrap: wrap; border-top: 1px solid var(--rule); background: var(--soft); }
.acct-actions > button { flex: 1; font: 700 15px/1 ${F}; background: none; border: 0; padding: 15px 0; color: var(--ink); cursor: pointer; min-height: 44px; }
.acct-actions > button + button { border-left: 1px solid var(--rule); }
.acct-actions > button:hover { background: var(--fog); }
.acct-actions span { flex: 1 1 100%; font-size: 15px; padding: 12px 16px 4px; }
.acct .danger { color: var(--err); }
.acct-rows { background: var(--card); border: 1px solid var(--rule); border-radius: 14px; margin: 10px 0 14px; }
.acct-row { display: flex; justify-content: space-between; align-items: center; gap: 12px; padding: 12px 16px; min-height: 48px; font-size: 17px; }
.acct-row + .acct-row { border-top: 1px solid var(--rule); }
.acct-note { padding: 14px 16px; border-radius: 12px; background: var(--fog); font-size: 17px; }
.acct-err { padding: 14px 16px; border-radius: 12px; background: light-dark(#fde8e6, #3a1b17); color: var(--err); font-size: 17px; }
.acct button.text { font: inherit; color: inherit; background: none; border: 0; padding: 0; text-decoration: underline; text-underline-offset: 3px; cursor: pointer; }
.acct-quiet { margin-top: 44px; padding-top: 18px; border-top: 1px solid var(--rule); display: flex; gap: 18px; flex-wrap: wrap; font-size: 15px; color: var(--muted); }
.acct-file { display: block; font: inherit; font-size: 15px; }
footer.wrap { margin-top: clamp(72px, 10vw, 128px); padding-top: 24px; padding-bottom: 48px; border-top: 1px solid var(--rule); color: var(--muted); }
footer p { margin: 0; max-width: none; }
`;
}

function claudeWindow(c: LandingContent, p: Extract<LandingContent['picture'], { kind: 'claude' }>): string {
  return `<figure class="picture window" aria-label="${esc(p.caption)}">
    <div class="titlebar" aria-hidden="true"><i></i><i></i><i></i><b>${claudeMark(14)}Claude</b></div>
    <div class="thread" id="thread" aria-hidden="true">
      <div class="empty" id="empty">${claudeMark(30)}<b>How can I help you today?</b></div>
    </div>
    <div class="composer" aria-hidden="true">
      <div class="box">
        <div class="field" id="field"><span id="typed"></span><span class="caret"></span><span class="ph">Reply to Claude...</span></div>
        <div class="boxrow"><span class="plus">+</span><span class="chip">${sized(c.icon, 14)}${esc(p.connector)}</span><button class="send" id="send" type="button" tabindex="-1">${sendIcon}</button></div>
      </div>
    </div>
    <figcaption class="sr">${esc(p.caption)}: someone writes "${esc(p.q)}", and Claude answers: ${esc(p.a)}</figcaption>
  </figure>`;
}

function chatScript(scene: { q: string; a: string }): string {
  return `
(function () {
  var SCENE = ${JSON.stringify(scene)}, MARK = ${JSON.stringify(claudeMark(20))};
  var $ = function (id) { return document.getElementById(id); };
  var thread = $('thread'), typed = $('typed'), field = $('field'), send = $('send'), empty = $('empty');
  if (!thread) return;
  function el(cls, html) { var d = document.createElement('div'); d.className = cls; if (html) d.innerHTML = html; return d; }
  function esc(s) { return s.replace(/[&<>]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]; }); }
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
    thread.innerHTML = '';
    thread.appendChild(el('msg me', esc(SCENE.q)));
    thread.appendChild(el('msg ai', '<div class="answer">' + esc(SCENE.a) + '</div>' + MARK));
    return;
  }
  var sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
  var seen = true;
  if ('IntersectionObserver' in window) new IntersectionObserver(function (e) { seen = e[0].isIntersecting; }).observe(thread);
  // wait while the tab is hidden or the chat is off screen, so it doesn't play to nobody
  var visible = function () { return new Promise(function (r) { (function check() { (!document.hidden && seen) ? r() : setTimeout(check, 300); })(); }); };
  var pause = function (ms) { return visible().then(function () { return sleep(ms); }); };
  (async function (s) {
    typed.textContent = ''; field.className = 'field live'; send.className = 'send';
    await pause(900);
    for (var i = 0; i < s.q.length; i++) {
      typed.textContent += s.q[i]; field.className = 'field live has'; send.className = 'send on';
      await pause(34 + Math.random() * 58 + (s.q[i] === ' ' ? 40 : 0));
    }
    await pause(520);
    send.className = 'send on press'; await pause(150);
    typed.textContent = ''; field.className = 'field'; send.className = 'send';
    empty.className = 'empty gone'; await pause(400); thread.removeChild(empty);
    thread.appendChild(el('msg me', esc(s.q))); thread.scrollTop = thread.scrollHeight;
    await pause(650);
    var ai = el('msg ai'), thinking = el('thinking', MARK), ans = el('answer');
    ai.appendChild(thinking); ai.appendChild(ans); thread.appendChild(ai); thread.scrollTop = thread.scrollHeight;
    await pause(1300);
    ai.removeChild(thinking); ai.insertAdjacentHTML('beforeend', MARK); thread.scrollTop = thread.scrollHeight;
    var words = s.a.split(' ');
    for (var j = 0; j < words.length; j++) {
      var w = document.createElement('span'); w.className = 'w'; w.textContent = (j ? ' ' : '') + words[j]; ans.appendChild(w); thread.scrollTop = thread.scrollHeight;
      await pause(55 + Math.random() * 45);
    }
  })(SCENE);
})();`;
}

const tabsScript = `
(function () {
  var tabs = document.querySelectorAll('.tab');
  Array.prototype.forEach.call(tabs, function (t, i) {
    t.onclick = function () {
      Array.prototype.forEach.call(tabs, function (u, j) { u.setAttribute('aria-selected', String(i === j)); document.getElementById('panel' + j).hidden = i !== j; });
    };
  });
  Array.prototype.forEach.call(document.querySelectorAll('.copy'), function (b) {
    b.onclick = function () {
      var done = function (t) { b.textContent = t; setTimeout(function () { b.textContent = 'Copy'; }, 1800); };
      if (navigator.clipboard) navigator.clipboard.writeText(b.getAttribute('data-copy')).then(function () { done('Copied'); }, function () { done('Select it'); }); else done('Select it');
    };
  });
})();`;

function moreCards(more: NonNullable<LandingContent['more']>): string {
  const cards = more.products.map(({ name, why }) => {
    // The card shows the headline and why the two go together; the product's subhead stays in
    // FLEET (an experiment: the subhead repeated what the headline and the line below it say).
    const p: FleetProduct | undefined = FLEET.find((f) => f.name === name);
    if (!p) throw new Error(`landing: no Fleet product called ${name}`);
    return `<a class="pair" href="${p.url}" style="--pc: light-dark(${p.accent}, ${p.accentDark})"><span class="pname">${esc(p.name)}</span><strong>${esc(p.headline)}</strong><span class="why">${esc(why)}</span><span class="go">${esc(p.url.replace('https://', ''))} →</span></a>`;
  });
  return `<section class="wrap section more" aria-labelledby="more-h">
  <h2 id="more-h">${esc(more.h)}</h2>
  <p class="lead">${esc(more.p)}</p>
  <div class="pair-list">
    ${cards.join('\n    ')}
  </div>
</section>`;
}

/** The whole page, as one HTML string. Render it once at startup and serve it. */
function head(c: { title: string; description: string; theme: LandingContent['theme']; head?: string }): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(c.title)}</title>
<meta name="description" content="${esc(c.description)}">
<meta property="og:title" content="${esc(c.title)}">
<meta property="og:description" content="${esc(c.description)}">
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin><link href="https://fonts.googleapis.com/css2?family=Figtree:wght@400;700;800&display=swap" rel="stylesheet">
<style>${css(c.theme)}</style>${c.head ?? ''}
</head>`;
}

function topBar(c: { name: string; icon: string; nav?: Link[]; topLink?: Link }): string {
  const links = [...(c.nav ?? []), ...(c.topLink ? [c.topLink] : [])];
  return `<header class="wrap top">
  <a class="brand" href="/">${sized(c.icon, 30)}${esc(c.name)}</a>
  ${links.length ? `<nav class="toplinks">${links.map((l) => {
    // GitHub gets its mark, and on a phone only the mark, so the other links fit beside the name.
    const gh = l.label === 'GitHub';
    return `<a class="small${gh ? ' gh' : ''}" href="${esc(l.href)}"${/^https?:/.test(l.href) ? ' rel="noopener"' : ''}${gh ? ' aria-label="GitHub"' : ''}>${gh ? `${githubMark(18)}<span>GitHub</span>` : esc(l.label)}</a>`;
  }).join('')}</nav>` : ''}
</header>`;
}

function closingBand(cl: { h: string; button: string; href: string }): string {
  return `<div class="closingband">
  <section class="wrap closing">
    <h2>${esc(cl.h)}</h2>
    <a class="button" href="${esc(cl.href)}">${esc(cl.button)}</a>
  </section>
</div>`;
}

const footerLinks = (links: Link[]) => `<footer class="wrap">
  <p>${links.map((l) => `<a href="${esc(l.href)}">${esc(l.label)}</a>.`).join(' ')}</p>
</footer>`;

export function renderLanding(c: LandingContent): string {
  const pic = c.picture;
  return `${head(c)}
<body>
<main>
<div class="heroband">
${topBar(c)}
<section class="wrap hero">
  <div class="hero-text">
    <h1>${esc(c.headline)}</h1>
    ${(Array.isArray(c.subhead) ? c.subhead : [c.subhead]).map((p) => `<p class="lede">${esc(p)}</p>`).join('')}
    ${c.notice ? `<div class="notice">${c.notice}</div>` : ''}
    ${c.action ? `<div class="action"><a class="button${c.action.icon ? ' withicon' : ''}" href="${esc(c.action.href)}">${c.action.icon ?? ''}${esc(c.action.label)}</a>${c.action.second ? `<a class="button ghost" href="${esc(c.action.second.href)}" rel="noopener">${c.action.second.label === 'GitHub' ? githubMark(20) : ''}${esc(c.action.second.label)}</a>` : ''}${c.action.note ? `<p class="small">${esc(c.action.note)}</p>` : ''}</div>` : ''}
  </div>
  ${pic.kind === 'claude' ? claudeWindow(c, pic) : `<figure class="picture" aria-label="${esc(pic.caption)}">${pic.html}</figure>`}
  ${c.install ? `<div class="install" id="install">
    <div class="tabs" role="tablist" aria-label="${esc(c.install.label)}">
      ${c.install.tabs.map((t, i) => `<button class="tab" role="tab" id="tab${i}" aria-controls="panel${i}" aria-selected="${i === 0}" type="button">${TAB_MARKS[t.tab] ?? ''}${esc(t.tab)}</button>`).join('')}
    </div>
    ${c.install.tabs.map((t, i) => `<div class="panel" role="tabpanel" id="panel${i}" aria-labelledby="tab${i}"${i ? ' hidden' : ''}><p>${esc(t.how)}</p><div class="copyrow"><code>${breakable(t.code)}</code><button class="copy" type="button" data-copy="${esc(t.code)}">Copy</button></div>${t.more ? `<a class="more" href="${esc(t.more.href)}">${esc(t.more.label)}</a>` : ''}</div>`).join('\n    ')}
  </div>` : ''}
</section>
</div>

<section class="wrap section">
  <div class="ba">
    <div class="before card"><span class="tag">Without ${esc(c.name)}</span><h2>${esc(c.before.h)}</h2>${c.before.p.map((p) => `<p>${esc(p)}</p>`).join('')}</div>
    <div class="arrow" aria-hidden="true">${arrowIcon}</div>
    <div class="after card"><span class="tag">With ${esc(c.name)}</span><h2>${esc(c.after.h)}</h2>${c.after.p.map((p) => `<p>${esc(p)}</p>`).join('')}</div>
  </div>
</section>

<section class="wrap section" id="start">
  <h2>${esc(c.bridge.h)}</h2>
  <ol class="steps">
    ${c.bridge.steps.map((s) => `<li><h3>${esc(s.h)}</h3><p>${esc(s.p)}</p>${s.extra ?? ''}</li>`).join('\n    ')}
  </ol>
</section>

${c.explain ? `<section class="wrap section explain">
  <h2>${esc(c.explain.h)}</h2>
  ${c.explain.p.map((p) => `<p>${esc(p)}</p>`).join('\n  ')}
  ${c.explain.link ? `<p><a class="readmore" href="${esc(c.explain.link.href)}">${esc(c.explain.link.label)} →</a></p>` : ''}
</section>

` : ''}<section class="wrap section">
  <h2>${esc(c.worth.h)}</h2>
  <ul class="facts">
    ${c.worth.items.map((w) => `<li><strong>${esc(w.h)}</strong>${esc(w.p)}</li>`).join('\n    ')}
  </ul>
</section>

${closingBand(c.closing)}

${c.more ? moreCards(c.more) : ''}

${footerLinks(c.footer)}
</main>
<script>${pic.kind === 'claude' ? chatScript({ q: pic.q, a: pic.a }) : ''}${c.install ? tabsScript : ''}</script>
</body>
</html>`;
}

/** A Response for GET /, cached for five minutes. */
export function landingResponse(html: string): Response {
  return new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'public, max-age=300' } });
}

/** A longer piece in the same look. Render it once at startup and serve it with landingResponse(). */
export function renderArticle(a: ArticleContent): string {
  return `${head(a)}
<body>
<main>
<div class="heroband">
${topBar(a)}
<header class="wrap article-head">
  <h1>${esc(a.headline)}</h1>
  ${a.deck ? `<p class="deck">${esc(a.deck)}</p>` : ''}
  ${a.byline ? `<p class="byline">${esc(a.byline)}</p>` : ''}
</header>
</div>
<article class="wrap article">
${a.body}
</article>
${a.closing ? closingBand(a.closing) : ''}
${footerLinks(a.footer)}
</main>
</body>
</html>`;
}

/** The signed-in page beside the landing page: the heading, then #app for the app's script to fill. */
export function renderAccount(a: AccountContent): string {
  return `${head(a)}
<body>
<main>
<div class="heroband">
${topBar(a)}
<header class="wrap acct-head">
  <h1>${esc(a.headline)}</h1>
  ${a.deck ? `<p class="deck">${esc(a.deck)}</p>` : ''}
</header>
</div>
<section class="wrap acct"><div id="app" aria-live="polite"><p class="muted">Loading...</p></div></section>
<noscript><p class="wrap">This page needs JavaScript.</p></noscript>
${footerLinks(a.footer)}
</main>
<script>${a.script.replace(/<\/script/gi, '<\\/script')}</script>
</body>
</html>`;
}
