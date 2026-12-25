// The owner's page for the posters. Every change is saved at once; the server decides who is an admin.
const $ = (id) => document.getElementById(id);
const say = (t, bad) => { $('said').textContent = t; $('said').style.color = bad ? 'var(--bad)' : 'var(--dim)'; };

async function call(path, body) {
  let r, o = {};
  try { r = await fetch('/auth/admin/' + path, body === undefined ? { cache: 'no-store' } : { method: 'POST', body }); o = await r.json(); } catch { return say('Server tidak terjangkau. Perubahan belum tersimpan.', true); }
  if (r.status === 401 || r.status === 403) {
    $('door').hidden = false; $('panel').hidden = true; $('email').textContent = o.email ?? '';
    $('doorText').textContent = o.error; $('doorIn').textContent = o.email ? 'Ganti akun' : 'Masuk dengan Google';
    return;
  }
  // An error answer carries the state as it still is.
  if (o.posters) draw(o);
  if (body !== undefined) say(o.error ?? 'Tersimpan.', !!o.error);
}
const send = (path, o) => call(path, JSON.stringify(o));

function draw(o) {
  $('panel').hidden = false; $('door').hidden = true; $('email').textContent = o.email;
  $('on').checked = o.on;
  $('state').textContent = !o.on ? 'Iklan mati' : o.running ? 'Iklan aktif' : 'Iklan menyala, tetapi belum ada poster yang bisa tayang';
  for (const k of ['seconds', 'minutes', 'warn']) $(k).value = o[k];
  $('list').replaceChildren(...o.posters.map((p) => {
    const n = $('item').content.cloneNode(true).firstElementChild, q = '?id=' + encodeURIComponent(p.id), get = (c) => n.querySelector('.' + c);
    get('on').checked = p.on; get('on').onchange = (e) => send('edit' + q, { on: e.target.checked });
    for (const k of ['name', 'link', 'lang']) { get(k).value = p[k] ?? ''; get(k).onchange = (e) => send('edit' + q, { [k]: e.target.value }); }
    for (const k of ['wide', 'tall']) {
      const f = get(k);
      if (p[k]) { const i = new Image(); i.src = p[k]; i.alt = 'Ganti gambar'; f.nextElementSibling.replaceWith(i); }
      f.onchange = () => { if (f.files[0]) { say('Mengunggah.'); call(`image${q}&side=${k}`, f.files[0]); } };
    }
    get('remove').onclick = (e) => { if (e.target.dataset.sure) call('remove' + q, ''); else { e.target.dataset.sure = 1; e.target.textContent = 'Klik lagi untuk menghapus'; } };
    return n;
  }));
}
$('on').onchange = () => send('settings', { on: $('on').checked });
for (const k of ['seconds', 'minutes', 'warn']) $(k).onchange = () => send('settings', { [k]: $(k).valueAsNumber });
$('add').onclick = () => call('add', '');
call('ads');
