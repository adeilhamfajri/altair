import { Session, decodable } from './engine.js';
import { attachInput } from './input.js';
import { gate, meter } from './ads.js';

const $ = (id) => document.getElementById(id);
const cfg = window.ALTAIR;
const base = location.origin.replace(/^http/, 'ws');
const server = { idServer: cfg.idServer ?? `${base}/ws/id`, relayServer: cfg.relayServer ?? `${base}/ws/relay`, key: cfg.key };
const show = (id) => id.replace(/\s/g, '').replace(/\B(?=(\d{3})+(?!\d))/g, ' ');

const ERRORS = {
  'no-id': 'No computer has this ID. Check the number and try again.',
  offline: 'That computer is offline. Open Altair on it and check its internet connection.',
  'server-key': 'The server refused this page. Reload it and try again.',
  timeout: 'The computer did not answer. Try again in a moment.',
  network: 'Cannot reach the Altair server. Check your internet connection.',
  identity: 'The identity of that computer could not be verified, so the connection was stopped.',
  'no-video': 'This browser cannot show remote video. Use a current version of Chrome, Edge, Firefox or Safari.',
  closed: 'The connection was lost.',
  peer: 'The other computer ended the session.',
  refused: 'The server refused the connection.',
};

// Recent devices stay in this browser; passwords are never stored.
const recent = {
  get() { try { return JSON.parse(localStorage.getItem('recent')) ?? []; } catch { return []; } },
  set(v) { try { localStorage.setItem('recent', JSON.stringify(v.slice(0, 6))); } catch {} },
  add(id, name) { this.set([{ id, name }, ...this.get().filter((r) => r.id !== id)]); },
};
function drawRecent() {
  const list = recent.get();
  $('recent').hidden = !list.length || !signedIn;
  $('recent').querySelector('ul').replaceChildren(...list.map((r) => {
    const li = document.createElement('li'), go = document.createElement('button'), rm = document.createElement('button'), name = document.createElement('small');
    go.textContent = show(r.id); name.textContent = r.name ?? ''; go.append(name); go.onclick = () => start(r.id);
    rm.textContent = 'Remove'; rm.setAttribute('aria-label', `Remove ${show(r.id)}`);
    rm.onclick = () => { recent.set(recent.get().filter((x) => x.id !== r.id)); drawRecent(); };
    li.append(go, rm); return li;
  }));
}

// The relay only accepts signed-in people; this decides what the page shows.
let signedIn = false, plan = {};
const SIGNIN = { failed: 'Sign-in did not work. Try again.', cancelled: 'Sign-in was cancelled.', blocked: 'This account cannot use Altair Web.', expired: 'Sign in again to continue.', offline: 'Cannot reach the Altair server. Check your internet connection and reload.' };
async function account(problem = '') {
  let me = null;
  try { const r = await fetch('/auth/me', { cache: 'no-store' }); if (r.ok) me = await r.json(); else if (r.status !== 401) problem = 'offline'; } catch { problem = 'offline'; }
  signedIn = !!me;
  $('signin').hidden = signedIn; $('connect').hidden = !signedIn; $('account').hidden = !signedIn; $('email').textContent = me?.email ?? '';
  $('notsigned').hidden = signedIn || !problem; $('notsigned').textContent = SIGNIN[problem] ?? '';
  plan = me ?? {};
  drawPlans();
  drawRecent();
  return me;
}
const day = (ms) => new Date(ms).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
const rupiah = (n) => 'Rp' + n.toLocaleString('en-US');
const dollar = (cents) => '$' + (cents / 100).toFixed(cents % 100 ? 2 : 0);
const HOW = { USD: 'Pay with PayPal or an international card. The price includes the payment fee.', IDR: 'Pay with QRIS or another method on the payment page, which shows the total, including its payment fee.' };
// Rupiah for people in Indonesia, dollars for everyone else; they can switch.
let money = /^Asia\/(Jakarta|Pontianak|Makassar|Jayapura)$/.test(Intl.DateTimeFormat().resolvedOptions().timeZone) ? 'IDR' : 'USD';
$('currency').querySelectorAll('button').forEach((b) => { b.onclick = () => { money = b.dataset.c; drawPlans(); }; });
const TERM = { month: ['30 days', ''], year: ['365 days', '2 months free'] };
function drawPlans() {
  $('pro').hidden = !plan.selling;
  if (!plan.selling) return;
  $('proTitle').textContent = plan.pro_until ? 'You have Altair Pro' : 'Altair Pro';
  $('proText').textContent = plan.pro_until ? `Active until ${day(plan.pro_until)}. Extend now and the days you have left are kept.` : plan.free_minutes ? `Free sessions in the browser last ${plan.free_minutes} minutes. With Pro they have no time limit.` : 'Free use is paid for by ads. With Pro there are none.';
  if (!plan.currencies.includes(money)) money = plan.currencies[0];
  $('currency').hidden = plan.currencies.length < 2;
  $('currency').querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.c === money)));
  $('proHow').textContent = 'One payment for the whole period. Nothing renews by itself. ' + HOW[money];
  $('plans').replaceChildren(...plan.plans.map((p) => {
    const b = document.createElement('button'), price = document.createElement('b'), term = document.createElement('span');
    price.textContent = money === 'USD' ? dollar(p.usd) : rupiah(p.price); term.textContent = (TERM[p.id] ?? [`${p.days} days`]).filter(Boolean).join(', ');
    b.append(price, term); b.onclick = () => buy(p.id); return b;
  }));
}
async function buy(id) {
  const buttons = $('plans').querySelectorAll('button');
  buttons.forEach((b) => { b.disabled = true; }); $('proError').textContent = '';
  let o = null;
  try { o = await (await fetch('/auth/checkout', { method: 'POST', body: JSON.stringify({ plan: id, currency: money }) })).json(); } catch {}
  if (o?.url) { location.href = o.url; return; }
  buttons.forEach((b) => { b.disabled = false; });
  $('proError').textContent = o?.error ?? 'The payment page could not be opened. Try again in a moment.';
}
/** Back from the payment page: the bank's answer can take a moment. */
async function returned(id) {
  for (let i = 0; i < 20; i++) {
    let o = null;
    try { const r = await fetch('/auth/order?id=' + encodeURIComponent(id), { cache: 'no-store' }); if (r.status === 401 || r.status === 404) return; o = await r.json(); } catch {}
    if (o?.status === 'paid') { await account(); $('proTitle').textContent = 'Thank you. Altair Pro is on.'; return; }
    if (o?.status === 'failed' || o?.status === 'expired') { $('proError').textContent = 'That payment was not completed. Try again when you are ready.'; return; }
    $('proError').textContent = 'Waiting for the payment to be confirmed.';
    await new Promise((r) => setTimeout(r, 3000));
  }
  $('proError').textContent = 'The payment is not confirmed yet. Pro turns on by itself once it is; you can close this page.';
}
$('signout').onclick = async () => { await fetch('/auth/logout', { method: 'POST' }).catch(() => {}); account(); };

let session, input, view, noticeTimer, limit, stopMeter;
const ctx = $('screen').getContext('2d', { alpha: false, desynchronized: true });

function ask({ title, text, label, type, mode, ok, error }) {
  const d = $('ask'), f = $('secret');
  $('askTitle').textContent = title; $('askText').textContent = text; $('askLabel').textContent = label; $('askOk').textContent = ok; $('askError').textContent = error ?? '';
  f.type = type; f.inputMode = mode ?? 'text'; f.value = '';
  if (!d.open) d.showModal();
  f.focus();
  return new Promise((done) => {
    d.querySelector('form').onsubmit = (e) => { e.preventDefault(); d.close(); done(f.value); };
    const no = (e) => { e?.preventDefault(); d.close(); done(null); };
    $('askCancel').onclick = no; d.oncancel = no;
  });
}
async function password(error) {
  const p = await ask({ title: 'Enter the password', text: 'It is shown in Altair on the other computer. Leave it empty to ask the person there to accept.', label: 'Password', type: 'password', ok: 'Sign in', error });
  if (session.closed) return;
  if (p === null) return finish();
  phase(p ? 'Signing in' : 'Waiting for the other person to accept');
  session.login(p);
}
const phase = (t) => { $('wait').hidden = false; $('phase').textContent = t; };
function notice(text) { $('notice').textContent = text; $('notice').hidden = false; clearTimeout(noticeTimer); noticeTimer = setTimeout(() => { $('notice').hidden = true; }, 6000); }

function finish(message = '') {
  clearInterval(limit); stopMeter?.(); stopMeter = null; session?.close(true); input?.(); input = null; session = null;
  if ($('ask').open) $('ask').close();
  if (document.fullscreenElement) document.exitFullscreen();
  $('session').hidden = true; $('home').hidden = false; $('message').textContent = message; $('notice').hidden = true;
  document.title = 'Altair Web: control a computer from your browser';
  drawRecent();
}

async function start(raw) {
  const id = raw.replace(/\s/g, '');
  if (!/^[A-Za-z0-9_-]{6,16}$/.test(id)) { $('message').textContent = 'Enter the ID exactly as Altair shows it on that computer.'; $('id').focus(); return; }
  if (session) return;
  if (!plan.pro_until) await gate();
  if (session) return;
  $('message').textContent = ''; $('home').hidden = true; $('session').hidden = false; $('session').classList.remove('bare'); $('bar').hidden = true; $('toggle').hidden = true;
  const s = (session = new Session(server, id));
  const on = (t, f) => s.addEventListener(t, (e) => { if (session === s) f(e.detail); else if (t === 'frame') e.detail.close(); });
  on('state', (st) => phase({ finding: 'Finding the computer', joining: 'Connecting securely', login: $('phase').textContent }[st]));
  on('password', () => password());
  on('login-error', async (msg) => {
    if (/2fa/i.test(msg)) {
      const code = await ask({ title: 'Two-step code', text: 'Enter the code from your authenticator app.', label: 'Code', type: 'text', mode: 'numeric', ok: 'Continue', error: /wrong/i.test(msg) ? 'That code is not right.' : '' });
      if (code === null) finish(); else s.send2fa(code.trim());
    } else if (/wrong password/i.test(msg)) password('That password is not right.');
    else if (/empty password/i.test(msg)) password('A password is needed for this computer.');
    else if (/no password access/i.test(msg)) phase('Waiting for the other person to accept');
    else finish(msg);
  });
  on('ready', (p) => {
    $('wait').hidden = true; $('bar').hidden = false; $('toggle').hidden = false;
    $('who').textContent = p.hostname || show(id); document.title = `${p.hostname || show(id)} - Altair Web`;
    recent.add(id, p.hostname);
    buildKeys(p.platform); drawDisplays();
    input = attachInput(s, $('screen'), $('typing'), view = makeView());
    $('screen').focus();
    if (!plan.pro_until) stopMeter = meter(async () => {
      // Pro may have been bought in another tab meanwhile.
      try { const r = await fetch('/auth/me', { cache: 'no-store' }); if (r.ok) plan = await r.json(); } catch {}
      if (session !== s) return;
      if (plan.pro_until) { stopMeter?.(); stopMeter = null; return; }
      input?.(); input = null; // lets go of held keys; nothing typed at the poster reaches the computer
      const go = await gate({ disconnect: () => finish() });
      if (go && session === s) { input = attachInput(s, $('screen'), $('typing'), view); $('screen').focus(); }
    });
    if (plan.selling && !plan.pro_until && plan.free_minutes) {
      const end = Date.now() + plan.free_minutes * 60e3; let told = false;
      limit = setInterval(() => {
        const left = end - Date.now();
        if (left <= 0) finish(`Free sessions in the browser last ${plan.free_minutes} minutes. Connect again, or continue without a limit with Altair Pro.`);
        else if (left < 5 * 60e3 && !told) { told = true; notice('This free session ends in 5 minutes.'); }
      }, 1000);
    }
  });
  on('displays', drawDisplays);
  on('frame', (frame) => {
    const c = $('screen');
    if (c.width !== frame.displayWidth || c.height !== frame.displayHeight) { c.width = frame.displayWidth; c.height = frame.displayHeight; view?.fit(); }
    ctx.drawImage(frame, 0, 0); frame.close();
  });
  on('cursor', (c) => {
    if (!c.css) {
      const k = document.createElement('canvas'); k.width = c.width; k.height = c.height;
      k.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(c.rgba), c.width, c.height), 0, 0);
      c.css = c.width > 128 || c.height > 128 ? 'default' : `url(${k.toDataURL()}) ${c.hotx} ${c.hoty}, default`;
    }
    $('screen').style.cursor = c.css;
  });
  on('notice', (n) => notice(n.text || n.title));
  on('permission', (p) => { if (p.name === 'Keyboard' && !p.enabled) notice('The other computer does not allow control. You can only watch.'); });
  on('error', async ({ code, text }) => {
    if (code === 'network') {
      // A browser does not say why a connection was refused, so ask.
      const me = await account('expired');
      if (session !== s) return;
      if (!me) return finish();
      if (me.limited) return finish('Too many attempts. Wait ten minutes and try again.');
    }
    finish(code === 'peer' && text ? text : text && code === 'refused' ? text : ERRORS[code] ?? 'Something went wrong. Try again.');
  });
  s.connect();
}

/** Fits the picture into the stage and lets touch users zoom and pan. */
function makeView() {
  const c = $('screen'), stage = $('stage');
  const v = {
    scale: 1, x: 0, y: 0, min: 1,
    fit() { const r = stage.getBoundingClientRect(); v.min = v.scale = Math.min(r.width / c.width, r.height / c.height); v.x = (r.width - c.width * v.scale) / 2; v.y = (r.height - c.height * v.scale) / 2; v.apply(); },
    apply() { c.style.transform = `translate(${v.x}px,${v.y}px) scale(${v.scale})`; },
    zoom(k, cx, cy) { const r = stage.getBoundingClientRect(), n = Math.min(Math.max(v.scale * k, v.min), v.min * 8); cx -= r.left; cy -= r.top; v.x = cx - ((cx - v.x) * n) / v.scale; v.y = cy - ((cy - v.y) * n) / v.scale; v.scale = n; v.clamp(); },
    pan(dx, dy) { v.x += dx; v.y += dy; v.clamp(); },
    clamp() { const r = stage.getBoundingClientRect(), lim = (p, size, box) => (size <= box ? (box - size) / 2 : Math.min(0, Math.max(box - size, p))); v.x = lim(v.x, c.width * v.scale, r.width); v.y = lim(v.y, c.height * v.scale, r.height); v.apply(); },
    point(px, py) { const r = stage.getBoundingClientRect(); return [Math.min(c.width - 1, Math.max(0, (px - r.left - v.x) / v.scale)), Math.min(c.height - 1, Math.max(0, (py - r.top - v.y) / v.scale))]; },
    get zoomed() { return v.scale > v.min * 1.02; },
  };
  return v;
}
new ResizeObserver(() => view?.fit()).observe($('stage'));

function drawDisplays() {
  const p = session?.peer; if (!p) return;
  $('displays').hidden = p.displays.length < 2;
  $('displays').replaceChildren(...p.displays.map((_, i) => new Option(`Screen ${i + 1}`, i, false, i === session.display)));
}
function buildKeys(platform) {
  const combos = platform === 'Mac OS'
    ? { 'Cmd + Tab': ['MetaLeft', 'Tab'], 'Cmd + Space': ['MetaLeft', 'Space'], 'Cmd + W': ['MetaLeft', 'KeyW'] }
    : { 'Ctrl + Alt + Del': 'CtrlAltDel', 'Alt + Tab': ['AltLeft', 'Tab'], 'Alt + F4': ['AltLeft', 'F4'], 'Windows key': ['MetaLeft'], 'Ctrl + W': ['ControlLeft', 'KeyW'], 'Ctrl + T': ['ControlLeft', 'KeyT'], 'Print Screen': ['PrintScreen'], 'Lock screen': 'LockScreen' };
  $('keys').replaceChildren(new Option('Keys', ''), ...Object.keys(combos).map((k) => new Option(k, k)));
  $('keys').onchange = () => { const c = combos[$('keys').value]; $('keys').value = ''; if (typeof c === 'string') session.control(c, true, [], true); else if (c) session.combo(c); $('screen').focus(); };
}

$('connect').onsubmit = (e) => { e.preventDefault(); start($('id').value); };
$('id').oninput = () => { if (/^[\d\s]*$/.test($('id').value) && $('id').selectionStart === $('id').value.length) $('id').value = show($('id').value); };
$('cancel').onclick = () => finish();
$('end').onclick = () => finish();
$('toggle').onclick = () => { const bare = $('session').classList.toggle('bare'); $('toggle').setAttribute('aria-expanded', String(!bare)); };
$('full').onclick = async () => {
  if (document.fullscreenElement) return document.exitFullscreen();
  await $('session').requestFullscreen?.();
  // Where allowed, Alt+Tab, Esc and similar go to the remote computer in full screen.
  navigator.keyboard?.lock?.().catch(() => {});
  $('screen').focus();
};
if (!document.documentElement.requestFullscreen) $('full').hidden = true;
$('keyboard').onclick = () => $('typing').focus();
$('keyboard').hidden = !matchMedia('(any-pointer: coarse)').matches;
$('displays').onchange = () => { session.selectDisplay(+$('displays').value); $('screen').focus(); };
$('quality').onchange = () => { session.setQuality($('quality').value); $('screen').focus(); };
addEventListener('beforeunload', (e) => { if (session?.peer) e.preventDefault(); });
addEventListener('pagehide', () => session?.close(true));
if (!window.isSecureContext) $('message').textContent = 'Open this page over https to connect.';
decodable();
// An ID in the link (/#123456789) survives the trip to Google.
const store = { get() { try { return sessionStorage.getItem('id') ?? ''; } catch { return ''; } }, set(v) { try { sessionStorage.setItem('id', v); } catch {} } };
if (location.hash.length > 1) store.set(location.hash.slice(1));
const hash = store.get();
const query = new URLSearchParams(location.search), back = query.get('signin');
if (location.search) history.replaceState(null, '', '/');
account(back ?? '').then(async () => { if (query.get('order')) await returned(query.get('order')); if (signedIn && !plan.pro_until) gate(); });
if (/^[A-Za-z0-9_-]{6,16}$/.test(hash)) $('id').value = show(hash);
export { start };
if (cfg.expose) window.altair = { get session() { return session; } };
