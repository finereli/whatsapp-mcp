/** The pages a person sees while signing in and linking their phone. */
import { esc, page } from './ui.js';
import type { DashboardBox, Pair } from './extension.js';
import { homeTabs } from './connect-page.js';
import { claudeMark, geminiMark, grokMark, openaiMark } from './fleet.js';

/** The landing page's install box, for the dashboard: the same tabs, logos and copy rows (pwa-kit connect.ts). */
const ORIGIN = 'https://origin.invalid'; // the page puts its own origin in, so one render serves every host
const MARKS: Record<string, string> = { Claude: claudeMark(15), ChatGPT: openaiMark(15), Grok: grokMark(15), Gemini: geminiMark(15) };
// built per page, not at load: a deployment sets its own sign-in wording (extension.ts connectSignIn) after this module loads
const installTabsFor = () => homeTabs(ORIGIN).map((t) => ({ ...t, mark: MARKS[t.tab] ?? '' }));

export function messagePage(title: string, text: string, status?: { href: string; label: string }) {
  return page(title, `<h1>${esc(title)}</h1><p>${esc(text)}</p>${status ? `<a class="button" href="${esc(status.href)}">${esc(status.label)}</a>` : ''}`);
}

/** `notice`: HTML a deployment puts above the button (see extension.ts), e.g. that signups are closed. Never user input. */
export function consentPage(clientName: string, signInUrl: string, notice = '') {
  return page('Allow access', `
<h1>Give ${esc(clientName)} read access?</h1>
<p>It will be able to search and read your WhatsApp messages, and to save names for phone numbers. It can't send anything.</p>
${notice ? `<p class="notice">${notice}</p>` : ''}
<a class="button" href="${esc(signInUrl)}">Continue</a>
<p class="muted" style="margin-top:20px"><a href="/privacy">Privacy policy</a> and <a href="/tos">terms of service</a></p>`);
}

const field = (id: string, label: string, input: string, hint = '') =>
  `<div class="field"><label for="${id}">${label}</label>${input}${hint ? `<p class="muted hint">${hint}</p>` : ''}</div>`;

const formCss = `
.field { margin: 0 0 18px; }
.hint { margin: 6px 0 0; }
`;

/** The password page: the owner signs in with OWNER_PASSWORD. */
export function loginPage(action: string, o: { error?: string }) {
  return page('Sign in', `
<h1>Your password</h1>
<form method="post" action="${esc(action)}">
  ${field('pw', 'The password you set for this server',
    `<input id="pw" type="password" name="password" autocomplete="current-password" autofocus required aria-describedby="${o.error ? 'e' : ''}">`)}
  ${o.error ? `<p class="err" id="e" role="alert">${esc(o.error)}</p>` : ''}
  <button class="primary">Sign in</button>
</form>`, { css: formCss });
}

const pairCss = `
.link { display: flex; gap: 28px; align-items: center; margin: 0 0 22px; }
.qr { flex: none; width: 236px; aspect-ratio: 1; padding: 12px; border-radius: 16px; background: #fff; display: grid; place-items: center; box-shadow: 0 0 0 1px var(--rule); }
.qr svg { width: 100%; height: 100%; display: block; }
.qr-wait { color: #55656f; font-size: 0.9rem; text-align: center; padding: 0 12px; }
@media (max-width: 560px) { .link { flex-direction: column; align-items: flex-start; } .qr { width: min(100%, 300px); } }

.code { display: flex; gap: 6px; margin: 0 0 22px; align-items: center; }
.code span { width: 2.2ch; padding: 10px 0; text-align: center; border: 1.5px solid var(--rule); border-radius: 8px; background: var(--theirs); font: 600 1.6rem/1 ui-monospace, SFMono-Regular, Menlo, monospace; }
.code i { width: 10px; height: 2px; background: var(--muted); }

.progress { height: 10px; border-radius: 999px; background: var(--rule); overflow: hidden; margin: 6px 0 14px; max-width: 34rem; }
.bar { height: 100%; width: 0; border-radius: 999px; background: var(--action); transition: width .6s ease; }
.bar.wait { width: 35%; animation: slide 1.4s ease-in-out infinite; }
@keyframes slide { 0% { margin-left: -35%; } 100% { margin-left: 100%; } }
@media (prefers-reduced-motion: reduce) { .bar { transition: none; } .bar.wait { animation: none; margin-left: 0; } }
.stat { font-size: 1.05rem; }
.tick { display: inline-block; vertical-align: -3px; margin-right: 8px; color: var(--action); }
.section { margin-top: 34px; }
.quiet { margin-top: 44px; padding-top: 18px; border-top: 1px solid var(--rule); }
.quiet .row { display: flex; gap: 14px; align-items: center; flex-wrap: wrap; }

/* the dashboard: a card per number (status on top, its own actions below), then the agents */
:root { --card: #ffffff; --soft: #f6f8f9; --ok-bg: #dcefe5; --ok-ink: #0b5d4b; --warn-bg: #fbeed8; --warn-ink: #7a4a0b; --busy-bg: #e1e9f5; --busy-ink: #1d4a85; }
@media (prefers-color-scheme: dark) { :root { --card: #16232c; --soft: #132029; --ok-bg: #1d3d31; --ok-ink: #8fe0bf; --warn-bg: #3b2e17; --warn-ink: #f2c98a; --busy-bg: #1b2b40; --busy-ink: #a9c6f0; } }
.cards { display: grid; gap: 14px; }
.card { background: var(--card); border: 1px solid var(--rule); border-radius: 16px; overflow: hidden; }
.card-body { padding: 16px 18px; display: grid; gap: 12px; }
.card-body p { margin: 0; }
.card-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; }
.label { font-weight: 650; font-size: 1.1rem; line-height: 1.3; overflow-wrap: anywhere; }
.phone { font-variant-numeric: tabular-nums; letter-spacing: .01em; color: var(--ink); opacity: .85; }
.pill { flex: none; font-size: .8rem; font-weight: 650; border-radius: 999px; padding: 4px 10px; }
.pill.ok { background: var(--ok-bg); color: var(--ok-ink); } .pill.warn { background: var(--warn-bg); color: var(--warn-ink); } .pill.busy { background: var(--busy-bg); color: var(--busy-ink); }
.stats { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
.stats .k { display: block; font-size: .82rem; color: var(--muted); } .stats .v { font-weight: 550; font-variant-numeric: tabular-nums; }
.meter { height: 6px; border-radius: 99px; background: var(--rule); overflow: hidden; }
.meter i { display: block; height: 100%; background: var(--action); border-radius: 99px; transition: width .6s ease; }
.meter.wait i { width: 35%; animation: slide 1.4s ease-in-out infinite; }
@media (prefers-reduced-motion: reduce) { .meter i { transition: none; } .meter.wait i { animation: none; } }
.linkbtns { display: flex; gap: 10px; flex-wrap: wrap; }
.linkbtns .button { flex: 1; text-align: center; min-width: 8rem; padding: 13px 12px; white-space: nowrap; }
.button.ghost { background: transparent; color: var(--action); box-shadow: inset 0 0 0 1.5px var(--action); }
.actions { display: flex; border-top: 1px solid var(--rule); background: var(--soft); }
.actions > button { flex: 1; font: 550 .95rem/1 ui-sans-serif, system-ui, sans-serif; background: none; border: 0; padding: 15px 0; color: var(--ink); cursor: pointer; min-height: 44px; }
.actions > button + button { border-left: 1px solid var(--rule); }
.actions > button:hover { background: var(--fog); }
.danger { color: var(--err) !important; }
.actions.ask { flex-wrap: wrap; }
.actions.ask span { flex: 1 1 100%; font-size: .92rem; padding: 12px 16px 4px; }
.rename { flex: 1; display: flex; gap: 10px; align-items: center; }
.rename input, .addform input { flex: 1 1 6rem; min-width: 0; padding: 9px 12px; }
.rename button.primary, .addform button.primary { margin: 0; padding: 11px 16px; }
.add { width: 100%; margin-top: 14px; font: 600 1rem/1 ui-sans-serif, system-ui, sans-serif; background: none; color: var(--action); border: 1.5px dashed var(--rule); border-radius: 16px; padding: 18px; cursor: pointer; min-height: 44px; }
.add:hover { border-color: var(--action); }
.addform { margin-top: 14px; padding: 14px 16px; border: 1.5px dashed var(--action); border-radius: 16px; }
.addform .row { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
.addform .err:empty { display: none; } .addform .err { margin: 10px 0 0; }
.hint { margin: 14px 0 0; }
.rows { background: var(--card); border: 1px solid var(--rule); border-radius: 14px; margin: 10px 0 14px; }
.agent { display: flex; justify-content: space-between; align-items: center; gap: 12px; padding: 12px 16px; min-height: 48px; }
.agent + .agent { border-top: 1px solid var(--rule); }
.aname { font-weight: 550; }
.agent .ask { display: flex; gap: 14px; }
.how-agent summary { cursor: pointer; font-weight: 600; color: var(--action); margin: 4px 0 10px; }
.how-agent p { margin: 6px 0 0; }
.quiet a + a, .quiet button + a { margin-left: 4px; }
.sechead { margin: 34px 0 10px; }
/* how to connect an agent: an inset panel in the agents card, tabs as one segmented control, the address in its own row */
.install { display: grid; gap: 12px; padding: 14px; border: 1px solid var(--rule); border-radius: 14px; background: var(--soft); }
.install .install { padding: 0; border: 0; background: none; gap: 10px; }
.tabs { display: flex; gap: 2px; padding: 3px; border-radius: 12px; background: var(--fog); border: 1px solid var(--rule); overflow-x: auto; scrollbar-width: none; }
.tabs::-webkit-scrollbar { display: none; }
.tab { flex: 1 1 auto; justify-content: center; display: inline-flex; align-items: center; gap: 5px; white-space: nowrap; font: 650 .85rem/1 ui-sans-serif, system-ui, sans-serif; padding: 9px 7px; border-radius: 9px; border: 0; background: none; color: var(--muted); cursor: pointer; }
@media (max-width: 440px) { .install { padding: 12px; } .tab { font-size: .78rem; gap: 4px; padding: 9px 5px; } .tab .mark { width: 13px; height: 13px; } }
.agentlist { display: grid; gap: 12px; }
.tab[aria-selected="true"] { background: var(--card); color: var(--ink); box-shadow: 0 1px 3px rgba(0,0,0,.18); }
.tab .mark { flex: none; } .tab .mark.gemini { color: #3186ff; } .tab .mark:not(.claude) { color: var(--ink); } .tab .mark.claude { color: #d97757; }
.install .tabhow { font-size: .95rem; color: var(--ink); margin: 0; }
.install .links { display: flex; gap: 18px; flex-wrap: wrap; font-size: .92rem; }
.install .links a { color: var(--action); }
.card .hint { margin: 2px 0 4px; }
.copyrow { display: flex; gap: 8px; align-items: stretch; }
.copyrow code { flex: 1; min-width: 0; display: block; padding: 11px 12px; border-radius: 10px; font-size: .82rem; white-space: nowrap; overflow-x: auto; scrollbar-width: none; background: var(--card); border: 1px solid var(--rule); }
.copyrow .copy { flex: none; font: 650 .88rem/1 ui-sans-serif, system-ui, sans-serif; padding: 0 14px; border-radius: 10px; border: 0; background: var(--action); color: var(--action-ink); cursor: pointer; min-height: 40px; }
.install .more { font-size: .92rem; }
.card-body > button.ghost.wide { margin-top: 2px; }
.card.highlight { border: 1.5px solid var(--action); box-shadow: 0 10px 28px -18px color-mix(in srgb, var(--action) 60%, transparent); }
.card-body .button.wide { display: block; width: 100%; text-align: center; padding: 15px 20px; font-size: 1.02rem; }
.card-body .err:empty { display: none; }
.card .lines { display: grid; gap: 6px; }
.card .lines p:first-child { color: var(--ink); }
.card .agent { padding: 12px 0; min-height: 44px; }
.card .agent + .agent { border-top: 1px solid var(--rule); }
.card .agent button.text { color: var(--muted); font-size: .92rem; }
.ext { font-size: .85em; opacity: .7; margin-left: 4px; }
.pair { display: grid; gap: 8px; margin-top: 12px; padding: 22px 22px 20px; border-radius: 18px; background: var(--action); color: var(--action-ink); text-decoration: none; transition: transform .15s, box-shadow .15s; }
.pair:hover { transform: translateY(-2px); box-shadow: 0 10px 28px -12px color-mix(in srgb, var(--action) 70%, transparent); }
.pair .eyebrow { font-size: .78rem; font-weight: 650; letter-spacing: .08em; text-transform: uppercase; opacity: .8; }
.pair strong { font: 600 1.6rem/1.15 "Iowan Old Style", "Palatino Linotype", Georgia, serif; }
.pair .line { font-weight: 550; }
.pair .why { font-size: .94rem; opacity: .88; }
.pair .go { justify-self: start; margin-top: 6px; display: inline-flex; gap: 8px; align-items: center; font-weight: 650; font-size: .95rem; padding: 10px 16px; border-radius: 999px; background: var(--action-ink); color: var(--action); }
@media (prefers-reduced-motion: reduce) { .pair { transition: none; } .pair:hover { transform: none; } }
`;

/** `req` is the base64 OAuth request to complete once linked, or null for the standalone /setup flow. */
/**
 * `extra` is what a deployment adds to the dashboard (extension.ts `dashboard`): the email on file ('' for none; left
 * out, no email section), products to suggest, and a box of its own. One person on their own copy gets none of it.
 */
export function pairPage(token: string, req: string | null, extra: { email?: string; pairs?: Pair[]; box?: DashboardBox | null } = {}) {
  const pairs = (extra.pairs ?? []).map(({ name, url, line, linked }) => ({ name, url, line, linked }));
  // in a <script>: < escaped so nothing in a string can close the tag
  const js = (v: unknown) => JSON.stringify(v ?? null).replace(/</g, '\\u003c');
  return page('WhatsApp MCP', `<div id="app" aria-live="polite"></div>`, {
    css: pairCss,
    script: `var T = ${js(token)}, REQ = ${js(req)}, EMAIL = ${js(extra.email)}, PAIRS = ${js(pairs)}, BOX = ${js(extra.box)}, INSTALL = ${js(installTabsFor())};\n${PAIR_JS}`,
  });
}

// No template literals in here on purpose: this is plain browser JS embedded in a TS template string.
const PAIR_JS = `
var app = document.getElementById('app');
var mode = 'qr', view = '', redirecting = false, shownCode = null;
var tickIcon = '<svg class="tick" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>';

// which of the person's numbers this page is about: ?n=<slot>, the main one if left out
var Q = new URLSearchParams(location.search);
var N = Number(Q.get('n') || 1) || 1, LINK = Q.get('link');
function forNumber(path) { return N > 1 && ['/pair/status', '/pair/start', '/pair/relink', '/pair/code'].indexOf(path) >= 0 ? path + '?n=' + N : path; }

function post(path, body) {
  path = forNumber(path);
  return fetch(path, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + T }, body: JSON.stringify(body || {}) });
}
function get(path) {
  path = forNumber(path);
  return fetch(path, { headers: { authorization: 'Bearer ' + T } }).then(function (r) { if (r.status === 401) throw new Error('expired'); return r.json(); });
}
function el(id) { return document.getElementById(id); }
function fmt(n) { return Number(n).toLocaleString(); }
function howto(steps) { return '<ol class="how">' + steps.map(function (s) { return '<li>' + s + '</li>'; }).join('') + '</ol>'; }

// Rebuild a screen only when it changes, so the QR and progress bar can update in place without flicker.
function screen(name, html) {
  if (view === name) return false;
  view = name; app.innerHTML = html; return true;
}

function qrScreen() {
  if (!screen('qr',
    '<h1>Link your phone</h1>' +
    '<div class="link"><div class="qr" id="qr"><div class="qr-wait">Connecting to WhatsApp...</div></div>' +
    howto(['Open WhatsApp on your phone', 'Go to Settings, then Linked Devices', 'Tap Link a Device and scan this code']) + '</div>' +
    '<p class="muted">The code refreshes by itself. <button class="text" id="switch" type="button">Use a phone number instead</button></p>' + LEAVE)) return;
  wireErase();
  el('switch').onclick = function () { mode = 'code'; shownCode = null; };
}

function codeScreen() {
  var first = screen('code',
    '<h1>Link with a phone number</h1>' +
    '<div id="codeArea"><form id="f"><label for="phone">Your WhatsApp number, with country code</label>' +
    '<input id="phone" inputmode="tel" autocomplete="tel" placeholder="+ country code, then your number" required autofocus>' +
    '<p id="codeErr" class="err" role="alert" style="margin:10px 0 0"></p><button class="primary" type="submit">Get code</button></form></div>' +
    '<p class="muted" style="margin-top:22px"><button class="text" id="switch" type="button">Scan a QR code instead</button></p>' + LEAVE);
  if (!first) return;
  wireErase();
  el('switch').onclick = function () { mode = 'qr'; };
  el('f').onsubmit = function (e) {
    e.preventDefault();
    var btn = e.target.querySelector('button'); btn.disabled = true; btn.textContent = 'Requesting...';
    post('/pair/code', { phone: el('phone').value }).then(function (r) { return r.json(); }).then(function (j) {
      if (j.code) {
        shownCode = j.code;
        var chars = j.code.replace(/[^A-Za-z0-9]/g, '').split('');
        el('codeArea').innerHTML = '<div class="code" aria-label="Pairing code">' +
          chars.map(function (c, i) { return (i === 4 ? '<i></i>' : '') + '<span>' + c + '</span>'; }).join('') + '</div>' +
          '<p><button class="primary" id="copyCode" type="button">Copy code</button></p>' +
          howto(['Copy the code, then open WhatsApp: Settings, then Linked Devices', 'Tap Link a Device, then Link with phone number instead', 'Paste or type the code']);
        // linking on the same phone means switching to WhatsApp to enter it, so copying beats remembering 8 characters
        el('copyCode').onclick = function () {
          var b = el('copyCode'), raw = chars.join('');
          function said(t) { b.textContent = t; setTimeout(function () { b.textContent = 'Copy code'; }, 2000); }
          if (navigator.clipboard) navigator.clipboard.writeText(raw).then(function () { said('Copied'); }, function () { said('Select it above'); });
          else said('Select it above');
        };
      } else {
        el('codeErr').textContent = j.error || 'Could not get a code. Check the number and try again.';
        btn.disabled = false; btn.textContent = 'Get code';
      }
    });
  };
}

function importScreen(s) {
  screen('import',
    '<h1>Importing your messages</h1>' +
    '<div class="progress" role="progressbar" aria-valuemin="0" aria-valuemax="100"><div class="bar" id="bar"></div></div>' +
    '<p class="stat" id="count"></p>' +
    '<p class="muted">You can close this page. The import keeps going in the background.</p>');
  var bar = el('bar');
  if (typeof s.progress === 'number') { bar.className = 'bar'; bar.style.width = Math.max(4, s.progress) + '%'; bar.parentNode.setAttribute('aria-valuenow', s.progress); }
  else { bar.className = 'bar wait'; }
  el('count').textContent = s.messages ? fmt(s.messages) + ' messages from ' + fmt(s.chats) + ' chats' + (typeof s.progress === 'number' ? ' (' + s.progress + '%)' : '') : 'Waiting for WhatsApp to send your history...';
}

// someone who never finishes linking can still leave without asking anyone
var BACK = '<div class="quiet"><a href="/">Back to your numbers</a></div>';
var LEAVE = '<div class="quiet"><div class="row" id="relinkRow"><button class="text" id="erase" type="button">Delete my data</button><a href="/signout">Sign out</a></div></div>';

function wireErase() {
  if (!el('erase')) return; // a number linked from its card has a way back instead
  el('erase').onclick = function () {
    el('relinkRow').innerHTML = '<span>Delete every message and your account? This can\\'t be undone.</span> <button class="primary" id="yes" type="button">Delete everything</button> <button class="text" id="no" type="button">Cancel</button>';
    el('no').onclick = function () { view = ''; };
    el('yes').onclick = function () { this.disabled = true; this.textContent = 'Deleting...'; var b = this; post('/pair/delete').then(function (r) { return r.json(); }).then(function (j) { if (j.error) { b.disabled = false; b.textContent = 'Delete everything'; el('relinkRow').insertAdjacentHTML('beforeend', '<p class="err"></p>'); el('relinkRow').lastChild.textContent = j.error; } else location.href = '/signout'; }); };
  };
}

function doneScreen() {
  // only the sign-in from an agent ends here: finish it. Everyone else goes back to their numbers.
  if (REQ) { screen('finishing', '<h1>' + tickIcon + 'Linked</h1><p>Finishing sign-in...</p>'); return finish(); }
  location.replace('/');
}

function finish() {
  if (redirecting) return; redirecting = true;
  post('/pair/finish', { req: REQ }).then(function (r) { return r.json(); }).then(function (j) {
    if (j.redirectTo) location.href = j.redirectTo;
    else { redirecting = false; el('app').insertAdjacentHTML('beforeend', '<p class="err">' + (j.error || 'Could not finish sign-in.') + '</p>'); }
  });
}

function tick() {
  get('/pair/status').then(function (s) {
    if (s.paired && s.running && REQ) importScreen(s);
    else if (s.paired) return doneScreen();
    else {
      if (mode === 'qr') { qrScreen(); var q = el('qr'); if (q && s.qrSvg) q.innerHTML = s.qrSvg; }
      else codeScreen();
    }
    setTimeout(tick, 1500);
  }).catch(function (e) {
    if (e.message === 'expired') {
      app.innerHTML = '<h1>Session expired</h1><p>Sign in again to continue.</p><a class="button" href="/setup">Sign in</a>';
    } else { setTimeout(tick, 3000); }
  });
}

// ---------- the dashboard: a card per number, then the agents ----------
// Labels, phone numbers and agent names come from people, so they only ever go in as text (h() below), never as HTML.

function h(tag, props, kids) {
  var e = document.createElement(tag);
  for (var k in props || {}) {
    if (k === 'text') e.textContent = props[k];
    else if (k === 'on') e.onclick = props[k];
    else if (k === 'cls') e.className = props[k];
    else e.setAttribute(k, props[k]);
  }
  (kids || []).forEach(function (c) { if (c) e.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); });
  return e;
}
function ago(ms) {
  if (!ms) return 'Not yet';
  var m = Math.round((Date.now() - ms) / 60000);
  if (m < 1) return 'Just now';
  if (m < 60) return m + ' min ago';
  if (m < 48 * 60) return Math.round(m / 60) + ' h ago';
  return new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}
function copyButton(label, value) {
  var b = h('button', { type: 'button', text: label });
  b.onclick = function () {
    function said(t) { b.textContent = t; setTimeout(function () { b.textContent = label; }, 1800); }
    if (navigator.clipboard) navigator.clipboard.writeText(value).then(function () { said('Copied'); }, function () { said('Select it'); });
    else said('Select it');
  };
  return b;
}

var busy = false, refreshTimer = null, last = null;

function dashboard(r) {
  last = r;
  if (busy) return;
  app.textContent = '';
  app.appendChild(h('h1', { text: 'WhatsApp MCP' }));
  // three groups of cards: the numbers, a deployment's own card (its plan, say), and the agents
  var cards = h('div', { cls: 'cards' });
  r.numbers.forEach(function (n) { cards.appendChild(card(n)); });
  app.appendChild(cards);
  if (r.max > 1 && r.numbers.length < r.max) app.appendChild(addButton());
  if ('box' in r) BOX = r.box;
  var box = boxSection(BOX);
  if (box) app.appendChild(box);
  app.appendChild(agentsSection(r.max > 1));
  var email = h('section', { cls: 'section', id: 'emailbox' }); app.appendChild(email); showEmail();
  var pairs = h('section', { cls: 'section', id: 'pairsbox' }); app.appendChild(pairs); showPairs();
  app.appendChild(h('div', { cls: 'quiet' }, [h('div', { cls: 'row', id: 'relinkRow' }, [
    h('button', { cls: 'text danger', id: 'erase', type: 'button', text: 'Delete everything' }), h('a', { href: '/signout', text: 'Sign out' })])]));
  wireErase();
  clearTimeout(refreshTimer);
  var importing = r.numbers.some(function (n) { return n.running; });
  refreshTimer = setTimeout(loadDashboard, importing ? 3000 : 30000);
}
// a deployment's own card (extension.ts DashboardBox), e.g. its plan: a pill, a few lines, a big button, actions below.
// Its buttons POST and follow { url }; one with newTab opens it in a new tab, opened now, while the click still counts
// as the person's (a tab opened after the answer comes back would be blocked as a popup).
function boxButton(x, el, err) {
  el.onclick = function () {
    var tab = x.newTab ? window.open('', '_blank') : null;
    el.disabled = true;
    function failed(t) { if (tab) tab.close(); el.disabled = false; err.textContent = t || 'That didn\u2019t work. Try again.'; }
    post(x.post).then(function (r) { return r.json(); }).then(function (j) {
      if (!j.url) return failed(j.error);
      if (tab) { tab.opener = null; tab.location.href = j.url; el.disabled = false; } else location.href = j.url;
    }).catch(function () { failed(); });
  };
  return el;
}
function boxSection(x) {
  if (!x) return null;
  var sec = h('section', { cls: 'section', id: 'extbox' });
  if (x.heading) sec.appendChild(h('h2', { cls: 'sechead', text: x.heading }));
  var body = h('div', { cls: 'card-body' });
  body.appendChild(h('div', { cls: 'card-head' }, [h('div', { cls: 'label', text: x.title }), x.pill ? h('span', { cls: 'pill ' + (x.pill.tone || 'ok'), text: x.pill.text }) : null]));
  var lines = (x.lines || []).concat(x.text ? [x.text] : []);
  if (lines.length) body.appendChild(h('div', { cls: 'lines' }, lines.map(function (t) { return h('p', { cls: 'muted', text: t }); })));
  var err = h('p', { cls: 'err', role: 'alert' });
  function label(b) { return b.label + (b.newTab ? ' \u2197' : ''); }
  if (x.button) body.appendChild(boxButton(x.button, h('button', { type: 'button', cls: x.button.primary === false ? 'button ghost wide' : 'button wide', text: label(x.button) }), err));
  body.appendChild(err);
  var art = h('article', { cls: 'card' + (x.highlight ? ' highlight' : ''), 'aria-label': x.title }, [body]);
  if (x.actions && x.actions.length) {
    var bar = h('div', { cls: 'actions' });
    x.actions.forEach(function (a) { bar.appendChild(boxButton(a, h('button', { type: 'button', text: label(a) }), err)); });
    art.appendChild(bar);
  }
  sec.appendChild(art);
  return sec;
}

// lines a deployment adds about a number (its standing(): notes, and a meter from 0 to 100)
function notes(n, body) {
  (n.notes || []).forEach(function (t) { body.appendChild(h('p', { cls: 'muted', text: t })); });
}

function loadDashboard() { return get('/pair/numbers').then(dashboard); }
// back from another tab (a payment page, say): show what changed there now rather than at the next refresh
document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible' && last && !busy && !view) loadDashboard().catch(function () {}); });
function hold() { busy = true; clearTimeout(refreshTimer); }
function release() { busy = false; loadDashboard(); }

function card(n) {
  var body = h('div', { cls: 'card-body' });
  var pill, extra = [];
  if (n.paired && n.running) pill = ['Importing', 'busy'];
  else if (n.paired && n.full) pill = ['Full', 'warn'];
  else if (n.paired) pill = ['Linked', 'ok'];
  else pill = ['Not linked', 'warn'];

  var name = h('div', { cls: 'name' }, [h('div', { cls: 'label', text: n.label }), n.phone ? h('div', { cls: 'phone', text: n.phone }) : null]);
  var pillEl = h('span', { cls: 'pill ' + pill[1], text: pill[0] });
  body.appendChild(h('div', { cls: 'card-head' }, [name, pillEl]));

  var actions = h('div', { cls: 'actions' });
  function act(label, fn, cls) { actions.appendChild(h('button', { type: 'button', cls: cls || '', text: label, on: fn })); }
  function confirmIn(question, yes, go) {
    hold();
    actions.textContent = ''; actions.className = 'actions ask';
    actions.appendChild(h('span', { text: question }));
    var y = h('button', { type: 'button', cls: 'danger', text: yes });
    y.onclick = function () { y.disabled = true; y.textContent = 'Working...'; go().then(function () { busy = false; loadDashboard(); }); };
    actions.appendChild(y);
    actions.appendChild(h('button', { type: 'button', text: 'Cancel', on: release }));
    y.focus();
  }
  function rename() {
    hold();
    var input = h('input', { 'aria-label': 'New name for this number', maxlength: '40' }); input.value = n.label;
    var form = h('form', { cls: 'rename' }, [input, h('button', { cls: 'primary', type: 'submit', text: 'Save' }), h('button', { type: 'button', cls: 'text', text: 'Cancel', on: release })]);
    form.onsubmit = function (e) {
      e.preventDefault();
      if (!input.value.trim()) return input.focus();
      post('/pair/numbers/label', { slot: n.slot, label: input.value }).then(release);
    };
    name.replaceWith(form); pillEl.remove(); actions.remove(); input.focus(); input.select();
  }

  if (n.paired && n.running) {
    var pct = typeof n.progress === 'number' ? n.progress : null;
    body.appendChild(h('div', { cls: 'meter' + (pct === null ? ' wait' : '') }, [h('i', pct === null ? {} : { style: 'width:' + Math.max(4, pct) + '%' })]));
    body.appendChild(h('p', { cls: 'muted', text: n.messages ? fmt(n.messages) + ' messages from ' + fmt(n.chats) + ' chats so far' + (pct === null ? '' : ' (' + pct + '%)') : 'Waiting for WhatsApp to send the history...' }));
  } else if (n.paired) {
    body.appendChild(h('div', { cls: 'stats' }, [
      h('div', {}, [h('span', { cls: 'k', text: 'Last sync' }), h('span', { cls: 'v', text: ago(n.lastPull) })]),
      h('div', {}, [h('span', { cls: 'k', text: 'Messages' }), h('span', { cls: 'v', text: fmt(n.messages || 0) })]),
    ]));
    if (typeof n.meter === 'number') body.appendChild(h('div', { cls: 'meter' }, [h('i', { style: 'width:' + Math.max(1, Math.min(100, n.meter)) + '%' })]));
    notes(n, body);
    if (n.full) body.appendChild(h('p', { cls: 'muted', text: n.fullReason || 'This number has stopped adding new messages.' }));
    act('Rename', rename);
    act('Unlink', function () { confirmIn('Unlink this phone? Its messages stay here.', 'Unlink', function () { return post('/pair/relink' + (n.slot > 1 ? '?n=' + n.slot : '')); }); }, 'danger');
  } else {
    notes(n, body);
    body.appendChild(h('p', { cls: 'muted', text: 'Link it with a QR code, or with a code you type into WhatsApp on that phone.' }));
    var q = '/?n=' + n.slot + '&link=';
    body.appendChild(h('div', { cls: 'linkbtns' }, [h('a', { cls: 'button', href: q + 'qr', text: 'Scan QR code' }), h('a', { cls: 'button ghost', href: q + 'code', text: 'Use a code' })]));
    act('Rename', rename);
  }
  if (n.slot > 1 && !(n.paired && n.running)) act('Remove', function () {
    confirmIn('Remove this number and its messages?', 'Remove', function () { return post('/pair/numbers/remove', { slot: n.slot }); });
  }, 'danger');

  var art = h('article', { cls: 'card', 'aria-label': n.label }, [body]);
  if (actions.childNodes.length) art.appendChild(actions);
  return art;
}

function addButton() {
  var b = h('button', { type: 'button', cls: 'add', text: '+ Add a number' });
  b.onclick = function () {
    hold();
    var input = h('input', { 'aria-label': 'Name for the new number', placeholder: 'A name, like Work', maxlength: '40' });
    var err = h('p', { cls: 'err', role: 'alert' });
    var form = h('form', { cls: 'addform' }, [h('div', { cls: 'row' }, [input, h('button', { cls: 'primary', type: 'submit', text: 'Add' }), h('button', { type: 'button', cls: 'text', text: 'Cancel', on: release })]), err]);
    form.onsubmit = function (e) {
      e.preventDefault();
      post('/pair/numbers', { label: input.value }).then(function (x) { return x.json(); }).then(function (j) {
        if (j.slot) release(); else err.textContent = j.error || 'Could not add a number.';
      });
    };
    b.replaceWith(form); input.focus();
  };
  return b;
}

// The page rebuilds every few seconds while a number imports. The agents list keeps what it last showed and asks the
// server again only every 30 seconds (or right after a disconnect), so it doesn't flash "Loading..." each time.
var agentsSeen = null, agentsAt = 0, installOpen = false, installTab = 0;
function copyRow(value) {
  var b = h('button', { type: 'button', cls: 'copy', text: 'Copy' });
  b.onclick = function () {
    function said(t) { b.textContent = t; setTimeout(function () { b.textContent = 'Copy'; }, 1800); }
    if (navigator.clipboard) navigator.clipboard.writeText(value).then(function () { said('Copied'); }, function () { said('Select it'); });
    else said('Select it');
  };
  return h('div', { cls: 'copyrow' }, [h('code', { text: value }), b]);
}
// how to connect one, as on the landing page: a tab per assistant, its steps, the address to paste, and a link to more
function installBox() {
  var box = h('div', { cls: 'install' });
  var tabs = h('div', { cls: 'tabs', role: 'tablist' }), panel = h('div', { cls: 'install' });
  function show(i) {
    installTab = i;
    Array.prototype.forEach.call(tabs.children, function (b, j) { b.setAttribute('aria-selected', String(i === j)); });
    var t = INSTALL[i], code = t.code.split(${JSON.stringify('https://origin.invalid')}).join(location.origin);
    panel.textContent = '';
    panel.appendChild(h('p', { cls: 'tabhow', text: t.how }));
    panel.appendChild(copyRow(code));
    panel.appendChild(h('div', { cls: 'links' }, [t.more ? h('a', { href: t.more.href, text: t.more.label }) : null, h('a', { href: '/connect', text: 'Other apps' })]));
  }
  INSTALL.forEach(function (t, i) {
    var b = h('button', { type: 'button', cls: 'tab', role: 'tab' });
    b.innerHTML = t.mark; // the server's own logos, never anything a person typed
    b.appendChild(document.createTextNode(t.tab));
    b.onclick = function () { show(i); };
    tabs.appendChild(b);
  });
  if (INSTALL.length) { box.appendChild(tabs); box.appendChild(panel); show(Math.min(installTab, INSTALL.length - 1)); }
  else box.appendChild(copyRow(location.origin + '/mcp'));
  return box;
}
function agentsSection(many) {
  var sec = h('section', { cls: 'section', 'aria-label': 'Agents' });
  var list = h('div', { cls: 'agentlist' }, [h('p', { cls: 'muted', text: 'Loading...' })]);
  var pill = h('span', { cls: 'pill busy', text: '...' });
  var body = h('div', { cls: 'card-body' }, [h('div', { cls: 'card-head' }, [h('div', { cls: 'label', text: 'Agents' }), pill]), list]);
  sec.appendChild(h('article', { cls: 'card' }, [body]));
  if (agentsSeen) fill(agentsSeen);
  if (!agentsSeen || Date.now() - agentsAt > 30000) get('/pair/agents').then(function (r) { agentsSeen = r; agentsAt = Date.now(); fill(r); }).catch(function () { if (!agentsSeen) list.textContent = ''; });
  return sec;
  function fill(r) {
    list.textContent = '';
    var n = r.agents ? r.agents.length : 0;
    pill.className = 'pill ' + (n ? 'ok' : 'warn'); pill.textContent = n ? n + ' connected' : 'None yet';
    if (!n) {
      list.appendChild(h('p', { cls: 'muted', text: 'No agent is connected yet.' }));
      list.appendChild(installBox());
      return;
    }
    r.agents.forEach(function (a) {
      var row = h('div', { cls: 'agent' }, [h('span', {}, [h('span', { cls: 'aname', text: a.name }), h('span', { cls: 'muted', text: ' connected ' + new Date(a.since * 1000).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) })])]);
      var d = h('button', { type: 'button', cls: 'text', text: 'Disconnect' });
      d.onclick = function () {
        hold();
        d.replaceWith(h('span', { cls: 'ask' }, [
          h('button', { type: 'button', cls: 'text danger', text: 'Disconnect', on: function () { this.disabled = true; post('/pair/agents/disconnect', { id: a.id }).then(function () { agentsSeen = null; release(); }); } }),
          h('button', { type: 'button', cls: 'text', text: 'Cancel', on: release })]));
      };
      row.appendChild(d); list.appendChild(row);
    });
    if (many) list.appendChild(h('p', { cls: 'muted hint', text: 'Your agents can do everything on this page too: ask one to add, link, rename or remove a number.' }));
    var slot = h('div', {});
    var more = h('button', { type: 'button', cls: 'button ghost wide', text: installOpen ? 'Hide the steps' : 'Connect another agent' });
    more.onclick = function () { installOpen = !installOpen; fill(r); };
    list.appendChild(more);
    if (installOpen) { slot.appendChild(installBox()); list.appendChild(slot); }
  }
}

function showPairs() {
  var box = el('pairsbox');
  if (!PAIRS.length) { box.remove(); return; }
  box.textContent = '';
  PAIRS.forEach(function (p) {
    box.appendChild(h('a', { cls: 'pair', href: p.url, rel: 'noopener' }, [
      h('span', { cls: 'eyebrow', text: 'Pairs well with' }),
      h('strong', { text: p.name }),
      h('span', { cls: 'line', text: p.line }),
      h('span', { cls: 'why', text: p.linked }),
      h('span', { cls: 'go', text: p.url.replace(/^https?:[/][/]/, '') + ' \u2192' }),
    ]));
  });
}

function showEmail() {
  var box = el('emailbox');
  // an address on file needs no section; only a missing one asks for something
  if (EMAIL === null || EMAIL) { box.remove(); return; }
  if (EMAIL) {
    box.innerHTML = '<h2>Updates</h2><p class="muted">You&#39;ll get emails at <strong id="addr"></strong> about outages, changes to the service and its terms, and other things I make.</p>';
    el('addr').textContent = EMAIL;
  } else {
    box.innerHTML = '<h2>Updates</h2><p>There&#39;s no email address on your account, so you won&#39;t hear about outages or changes to the service. ' +
      'Sign in again to add the address your Google account uses. Your linked WhatsApp and stored messages stay as they are.</p>' +
      '<a class="button" href="/setup?again=1">Sign in again</a>';
  }
}

// Linking one number (from a card, or the very first one): the QR or code screens, then back to the dashboard.
function startLinking(label) {
  if (label) document.title = 'Link ' + label;
  post('/pair/start').then(tick);
}

if (REQ) startLinking();
else get('/pair/numbers').then(function (r) {
  var me = r.numbers.filter(function (n) { return n.slot === N; })[0];
  var anyLinked = r.numbers.some(function (n) { return n.paired; });
  if (me && !me.paired && (LINK || (!anyLinked && r.numbers.length === 1))) {
    if (LINK === 'code') mode = 'code';
    if (anyLinked || r.numbers.length > 1) LEAVE = BACK;
    startLinking(r.numbers.length > 1 ? me.label : '');
  } else {
    if (LINK) history.replaceState(null, '', '/');
    dashboard(r);
  }
}).catch(function (e) {
  if (e.message === 'expired') app.innerHTML = '<h1>Session expired</h1><p>Sign in again to continue.</p><a class="button" href="/setup">Sign in</a>';
  else startLinking();
});
`;
