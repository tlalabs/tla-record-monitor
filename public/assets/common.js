// Shared by the Monitor, Control and Settings pages (review 6.4), loaded before each page's own script.
'use strict';
const $ = id => document.getElementById(id);
// anything from a device, a setting or a person goes through esc() before it goes into HTML
const esc = t => String(t ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
// media left: 2h 41m, or 12m 05s under an hour
const fmtRem = s => {
  if (s == null) return '—';
  s = Math.max(0, Math.floor(s));
  const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, sec = s % 60;
  if (h) return `${h}h ${String(m).padStart(2, '0')}m`;
  return `${m}m ${String(sec).padStart(2, '0')}s`;
};
// plain text as paragraphs: a blank line starts a new one, a line break stays a line break
const paras = t => String(t ?? '').split(/\n\s*\n/).map(p => `<p>${esc(p.trim()).replace(/\n/g, '<br>')}</p>`).join('');

// The in-page question (review 5.9), on the page's <dialog id="dAsk">: a promise, true for the go button.
// Live updates keep running behind it, Enter doesn't answer it (the focus starts on Cancel, and a key already
// down when it opened, such as the Enter that saved a field, doesn't count), Esc is Cancel. text: plain text
// instead of html. no: '' leaves only the go button (a message, not a question). wait: the go button is held
// off that many ms, so a quick double press can't answer it. On top of another dialog it opens above it.
// Each page sets ask.kind (the default kind), ask.kinds (kind → the go button's class; others: 'primary') and
// ask.danger (the title's class for kind 'danger').
function ask({ title, html, text, yes = 'OK', no = 'Cancel', kind = ask.kind, wait = 0 }) {
  if (html == null) html = paras(text);
  return new Promise(res => {
    const d = $('dAsk'), y = $('askYes'), n = $('askNo');
    $('askTitle').textContent = title; $('askTitle').className = kind === 'danger' ? ask.danger : '';
    $('askBody').innerHTML = html; y.textContent = yes; n.textContent = no || ''; n.hidden = !no;
    y.className = ask.kinds[kind] ?? 'primary';
    clearTimeout(d._t); y.disabled = wait > 0; if (wait > 0) d._t = setTimeout(() => { y.disabled = false; }, wait);
    d._fresh = true;
    if (!d._keys) { d._keys = true; for (const t of ['keydown', 'keypress', 'keyup']) d.addEventListener(t, e => { if (t === 'keydown') d._fresh = false; else if (d._fresh) { e.preventDefault(); e.stopPropagation(); } }, true); }
    const done = v => { d.close(); y.onclick = n.onclick = d.oncancel = null; res(v); };
    y.onclick = () => done(true); n.onclick = () => done(false); d.oncancel = e => { e.preventDefault(); done(false); };
    d.showModal(); (no ? n : y).focus();
  });
}
ask.kind = ''; ask.kinds = { plain: '' }; ask.danger = 'warn';

// The theme Settings chose (review 8.2), from the snapshot's theme: its stylesheet after the page's own, and its
// logo or mark before the title. The server puts both in before it sends the page; this follows a change live.
const brandHtml = t => !t ? '' : t.logo ? `<img src="${esc(t.logo)}" alt="${esc(t.mark || t.label)}">` : t.mark ? `<span class="mark">${esc(t.mark)}</span>` : '';
function applyTheme(t) {
  const key = t ? [t.css, t.logo, t.mark].join('|') : '';
  if (applyTheme.key === key) return;
  applyTheme.key = key;
  let l = $('themeCss');
  if (t) {
    if (!l) { l = document.createElement('link'); l.id = 'themeCss'; l.rel = 'stylesheet'; document.head.appendChild(l); }
    if (l.getAttribute('href') !== t.css) l.setAttribute('href', t.css);
  } else if (l) l.remove();
  const b = $('brand');
  if (b) { const h = brandHtml(t); if (b.innerHTML !== h) b.innerHTML = h; b.hidden = !h; }
}
