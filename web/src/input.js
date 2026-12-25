// Mouse, wheel, keyboard and touch on the remote screen. Returns a function that detaches it all.
import { Session } from './engine.js';

const BUTTON = [1, 4, 2, 8, 16];

export function attachInput(session, canvas, typing, view) {
  const stop = new AbortController();
  const on = (el, type, fn, opts) => el.addEventListener(type, fn, { signal: stop.signal, ...opts });
  const mods = Session.mods;

  // --- mouse and pen: one move per frame is enough ---
  let pending = null, raf = 0;
  const flush = () => { cancelAnimationFrame(raf); raf = 0; if (pending) { session.mouse('move', ...pending); pending = null; } };
  const move = (x, y, m) => { pending = [x, y, 0, m]; raf ||= requestAnimationFrame(flush); };
  const held = new Set();
  let last = [0, 0];
  on(canvas, 'pointerdown', (e) => {
    if (e.pointerType === 'touch') return;
    e.preventDefault(); canvas.focus(); canvas.setPointerCapture(e.pointerId);
    button(e, true);
  });
  // With a button already down, further buttons arrive as mouse events only.
  on(canvas, 'mousedown', (e) => { if (e.sourceCapabilities?.firesTouchEvents) return; button(e, true); });
  on(canvas, 'mouseup', (e) => { if (e.sourceCapabilities?.firesTouchEvents) return; button(e, false); });
  on(canvas, 'pointerup', (e) => { if (e.pointerType !== 'touch') button(e, false); });
  function button(e, down) {
    const b = BUTTON[e.button];
    if (!b || held.has(b) === down) return;
    if (down) held.add(b); else held.delete(b);
    pending = null; flush();
    session.mouse(down ? 'down' : 'up', ...view.point(e.clientX, e.clientY), b, mods(e));
  }
  on(canvas, 'pointermove', (e) => { if (e.pointerType !== 'touch') move(...(last = view.point(e.clientX, e.clientY)), mods(e)); });
  on(canvas, 'contextmenu', (e) => e.preventDefault());
  let wx = 0, wy = 0;
  const wheel = (dx, dy, m) => {
    wx += dx; wy += dy;
    const sx = Math.trunc(wx / 100), sy = Math.trunc(wy / 100);
    if (!sx && !sy) return;
    wx -= sx * 100; wy -= sy * 100;
    session.mouse('wheel', -sx, -sy, 0, m);
  };
  on(canvas, 'wheel', (e) => { e.preventDefault(); const k = e.deltaMode === 1 ? 34 : e.deltaMode === 2 ? 300 : 1; wheel(e.deltaX * k, e.deltaY * k, mods(e)); }, { passive: false });

  // --- keyboard ---
  const key = (e, down) => {
    if (e.isComposing || e.key === 'Process' || e.key === 'Unidentified') return;
    if (session.key(e, down)) e.preventDefault();
  };
  on(canvas, 'keydown', (e) => key(e, true));
  on(canvas, 'keyup', (e) => key(e, false));
  const letGo = () => { session.releaseKeys(); for (const b of held) session.mouse('up', ...last, b); held.clear(); };
  on(canvas, 'blur', letGo);
  on(window, 'blur', letGo);
  // On-screen keyboards report text, not keys. One character stays in the box so Backspace is noticed.
  const reset = () => { typing.value = ' '; typing.setSelectionRange(1, 1); };
  on(typing, 'focus', reset);
  on(typing, 'input', (e) => {
    if (e.isComposing) return;
    if (e.inputType === 'deleteContentBackward') { session.control('Backspace', true); session.control('Backspace', false); }
    else if (e.inputType === 'insertLineBreak') { session.control('Return', true); session.control('Return', false); }
    else { const t = typing.value.replace(/^ /, ''); if (t) session.type(t); }
    reset();
  });
  on(typing, 'compositionend', () => { const t = typing.value.replace(/^ /, ''); if (t) session.type(t); reset(); });

  // --- touch: tap clicks, holding right-clicks, one finger drags (or pans when zoomed), two fingers scroll or zoom ---
  const fingers = new Map();
  let g = null;
  const mid = () => { const [a, b] = [...fingers.values()]; return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, d: Math.hypot(a.x - b.x, a.y - b.y) }; };
  on(canvas, 'pointerdown', (e) => {
    if (e.pointerType !== 'touch') return;
    e.preventDefault(); canvas.setPointerCapture(e.pointerId);
    fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (fingers.size === 1) {
      const at = view.point(e.clientX, e.clientY);
      g = { kind: 'tap', x: e.clientX, y: e.clientY, at };
      g.timer = setTimeout(() => { if (g?.kind === 'tap') { g.kind = 'done'; click(at, 2); navigator.vibrate?.(15); } }, 550);
    } else if (fingers.size === 2 && g) {
      clearTimeout(g.timer);
      if (g.kind === 'drag') session.mouse('up', ...view.point(g.x, g.y), 1);
      const m = mid(); g = { kind: 'two', ...m, d0: m.d };
    }
  });
  const click = (at, b) => { session.mouse('move', ...at); session.mouse('down', ...at, b); session.mouse('up', ...at, b); };
  on(canvas, 'pointermove', (e) => {
    const f = fingers.get(e.pointerId);
    if (!f || !g) return;
    f.x = e.clientX; f.y = e.clientY;
    if (g.kind === 'two' && fingers.size === 2) {
      const m = mid();
      if (!g.mode && Math.abs(m.d - g.d0) > 24) g.mode = 'zoom';
      if (!g.mode && Math.hypot(m.x - g.x, m.y - g.y) > 10) g.mode = 'scroll';
      if (g.mode === 'zoom') { view.zoom(m.d / g.d, m.x, m.y); view.pan(m.x - g.x, m.y - g.y); }
      else if (g.mode === 'scroll') wheel((g.x - m.x) * 3, (g.y - m.y) * 3, []);
      if (g.mode) Object.assign(g, m);
      return;
    }
    if (g.kind === 'tap' && Math.hypot(e.clientX - g.x, e.clientY - g.y) > 9) {
      clearTimeout(g.timer);
      g.kind = view.zoomed ? 'pan' : 'drag';
      if (g.kind === 'drag') { session.mouse('move', ...g.at); session.mouse('down', ...g.at, 1); }
    }
    if (g.kind === 'pan') view.pan(e.clientX - g.x, e.clientY - g.y);
    else if (g.kind === 'drag') move(...view.point(e.clientX, e.clientY), []);
    if (g.kind !== 'tap') { g.x = e.clientX; g.y = e.clientY; }
  });
  const up = (e) => {
    if (!fingers.delete(e.pointerId) || !g) return;
    clearTimeout(g.timer);
    if (g.kind === 'tap' && e.type === 'pointerup') click(g.at, 1);
    else if (g.kind === 'drag') { flush(); session.mouse('up', ...view.point(e.clientX, e.clientY), 1); }
    if (g.kind !== 'two' || !fingers.size) g = fingers.size ? { kind: 'done' } : null; else g = { kind: 'done' };
  };
  on(canvas, 'pointerup', up);
  on(canvas, 'pointercancel', up);

  return () => { letGo(); cancelAnimationFrame(raf); stop.abort(); };
}
