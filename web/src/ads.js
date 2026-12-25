// Free use runs on passes: one poster, then some minutes of connected time, a reminder, the next poster.
// The session underneath stays connected, because the one-time password it came in with is already spent.
const $ = (id) => document.getElementById(id);
const KEY = 'pass';
const read = () => { try { return Math.max(0, +sessionStorage.getItem(KEY) || 0); } catch { return 0; } };
let left = read(), showing = null;
const keep = (ms) => { left = Math.max(0, ms); try { sessionStorage.setItem(KEY, String(Math.round(left))); } catch {} };
const clock = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

async function config() {
  try { const r = await fetch('/auth/ads', { cache: 'no-store' }); const c = r.ok ? await r.json() : null; return c?.on ? c : null; } catch { return null; }
}
// Indonesian posters for people in Indonesia or with an Indonesian browser, English ones for everybody else.
const LANG = /^Asia\/(Jakarta|Pontianak|Makassar|Jayapura)$/.test(Intl.DateTimeFormat().resolvedOptions().timeZone) || navigator.languages.some((l) => /^id\b/i.test(l)) ? 'id' : 'en';
async function load(c) {
  const mine = c.posters.filter((p) => !p.lang || p.lang === LANG), some = mine.length ? mine : c.posters;
  const p = some[Math.floor(Math.random() * some.length)], img = $('poster');
  img.src = innerHeight > innerWidth && p.tall ? p.tall : p.wide; img.alt = p.name || 'Sponsored poster';
  const a = $('posterLink');
  if (p.link) a.href = p.link; else a.removeAttribute('href');
  let t; const late = new Promise((_, no) => { t = setTimeout(() => no(new Error('late')), 10e3); });
  try { await Promise.race([img.decode(), late]); return true; } catch { return false; } finally { clearTimeout(t); }
}

/** Shows a poster if one is due. False only when the person chose to disconnect. */
export function gate({ disconnect } = {}) {
  if (showing) return showing;
  if (left > 0) return Promise.resolve(true);
  return (showing = (async () => {
    const c = await config();
    // Nothing to show, or it did not load: nobody waits for an empty screen.
    if (!c || !(await load(c))) { keep((c?.minutes ?? 10) * 60e3); return true; }
    const d = $('ad'), next = $('adNext');
    $('adEnd').hidden = !disconnect; next.disabled = true;
    $('adText').textContent = `Then you have ${c.minutes} minutes of free use.`;
    let seen = 0, last = performance.now(), followed = false, open = true;
    const draw = () => { const s = Math.max(0, Math.ceil(c.seconds - seen / 1000)); next.textContent = s ? `Continue in ${s}` : 'Continue'; next.disabled = s > 0; };
    d.oncancel = (e) => e.preventDefault();
    // A second Esc closes a dialog without asking; it comes straight back.
    d.onclose = () => { if (open) d.showModal(); };
    $('posterLink').onclick = () => { followed = true; };
    draw(); d.showModal();
    return new Promise((done) => {
      // Time counts while the poster can be seen, or while the person looks at what it links to.
      const timer = setInterval(() => { const now = performance.now(); if (!document.hidden || followed) seen += now - last; last = now; draw(); }, 200);
      const end = (ok) => { open = false; clearInterval(timer); d.close(); done(ok); };
      next.onclick = () => { if (seen >= c.seconds * 1000) { keep(c.minutes * 60e3); end(true); } };
      $('adEnd').onclick = () => { end(false); disconnect(); };
    });
  })().finally(() => { showing = null; }));
}

/** Counts connected time down, reminds, and calls `due` when it is used up. Returns a function that stops it. */
export function meter(due) {
  let last = Date.now(), c = null, asked = 0, busy = false;
  // The owner may switch posters on or off at any time, so look again every minute.
  const look = async () => { asked = Date.now(); c = await config(); };
  look();
  const t = setInterval(async () => {
    const now = Date.now(), d = now - last; last = now;
    if (busy) return;
    keep(left - d);
    const s = Math.ceil(left / 1000);
    if (now - asked > 60e3) look();
    $('meter').hidden = !c || s > c.warn;
    if (c && s <= c.warn) $('meter').textContent = `Free time ends in ${clock(s)}. After a ${c.seconds}-second ad you continue where you left off.`;
    if (left > 0) return;
    busy = true; $('meter').hidden = true;
    try { await due(); } finally { busy = false; last = Date.now(); }
  }, 1000);
  return () => { clearInterval(t); $('meter').hidden = true; };
}
