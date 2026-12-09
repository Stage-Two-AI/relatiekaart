// Relatiekaart – scherm
'use strict';

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const norm = (s) => String(s ?? '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/ß/g, 'ss');
const today = () => new Date().toISOString().slice(0, 10);
const fmtDate = (d) => {
  if (!d) return 'zonder datum';
  const [y, m, dd] = d.split('-').map(Number);
  return new Date(y, m - 1, dd).toLocaleDateString('nl-NL', { day: 'numeric', month: 'short', year: 'numeric' });
};
const COLORS = ['#AFB42B', '#212121', '#C2185B', '#0288D1', '#F9C80E', '#0F9D58', '#9C27B0', '#A52714', '#F57C00', '#5D4037', '#00897B', '#3949AB'];

const state = {
  user: null, locations: [], visits: [], actions: [],
  byId: new Map(), visitsByLoc: new Map(), actionsByLoc: new Map(), catColor: new Map(),
  selected: null, view: 'locations', filtered: [],
};

// ---------- API ----------
async function api(path, opts = {}) {
  const res = await fetch(path, {
    method: opts.method || 'GET',
    headers: opts.body ? { 'content-type': 'application/json' } : {},
    body: opts.body ? JSON.stringify(opts.body) : undefined,
    credentials: 'same-origin',
  });
  let data = null;
  try { data = await res.json(); } catch { /* geen json */ }
  if (res.status === 401 && !path.startsWith('/api/login') && !path.startsWith('/api/password')) { showAuth(false); throw new Error(data?.error || 'Niet ingelogd'); }
  if (!res.ok) throw new Error(data?.error || `Fout ${res.status}`);
  return data;
}

function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => t.classList.add('hidden'), 3000);
}

// ---------- inloggen ----------
let setupMode = false;
function showAuth(setup) {
  setupMode = setup;
  $('#app').classList.add('hidden');
  $('#detail').classList.add('hidden');
  $('#auth').classList.remove('hidden');
  $('#authNameRow').classList.toggle('hidden', !setup);
  $('#authBtn').textContent = setup ? 'Beheerder aanmaken' : 'Inloggen';
  $('#authIntro').textContent = setup
    ? 'Welkom! Maak eerst je eigen beheerdersaccount aan. Daarna kun je collega’s toevoegen en je kaart inlezen.'
    : 'Log in met je gebruikersnaam en wachtwoord.';
  $('#authForm [name=password]').setAttribute('autocomplete', setup ? 'new-password' : 'current-password');
}

$('#authForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = new FormData(e.target);
  $('#authError').textContent = '';
  try {
    await api(setupMode ? '/api/setup' : '/api/login', { method: 'POST', body: Object.fromEntries(f) });
    e.target.reset();
    await start();
  } catch (err) { $('#authError').textContent = err.message; }
});

$('#logoutBtn').addEventListener('click', async () => {
  await api('/api/logout', { method: 'POST' }).catch(() => {});
  showAuth(false);
});

$('#pwBtn').addEventListener('click', async () => {
  const current = prompt('Je huidige wachtwoord:');
  if (current === null) return;
  const pw = prompt('Nieuw wachtwoord (minstens 8 tekens):');
  if (pw === null) return;
  try { await api('/api/password', { method: 'POST', body: { current, password: pw } }); toast('Wachtwoord gewijzigd.'); }
  catch (err) { alert(err.message); }
});

async function start() {
  const st = await api('/api/status');
  if (st.setupNeeded) return showAuth(true);
  if (!st.user) return showAuth(false);
  state.user = st.user;
  $('#auth').classList.add('hidden');
  $('#app').classList.remove('hidden');
  $('#userName').textContent = st.user.name;
  $$('.admin-only').forEach((el) => el.classList.toggle('hidden', st.user.role !== 'admin'));
  initMap();
  await loadData(true);
}

// ---------- gegevens ----------
async function loadData(fit = false) {
  const d = await api('/api/data');
  state.locations = d.locations; state.visits = d.visits; state.actions = d.actions;
  indexData();
  renderCategories();
  refresh(fit);
}

function indexData() {
  state.byId = new Map(state.locations.map((l) => [l.id, l]));
  state.visitsByLoc = new Map();
  for (const v of state.visits) {
    if (!state.visitsByLoc.has(v.location_id)) state.visitsByLoc.set(v.location_id, []);
    state.visitsByLoc.get(v.location_id).push(v);
  }
  for (const list of state.visitsByLoc.values()) {
    // nieuwste bovenaan; zonder datum onderaan in de oorspronkelijke volgorde
    list.sort((a, b) => (b.date || '').localeCompare(a.date || '') || (a.date ? b.sort - a.sort : a.sort - b.sort));
  }
  state.actionsByLoc = new Map();
  for (const a of state.actions) {
    if (!state.actionsByLoc.has(a.location_id)) state.actionsByLoc.set(a.location_id, []);
    state.actionsByLoc.get(a.location_id).push(a);
  }
  const cats = [...new Set(state.locations.map((l) => l.category || ''))];
  cats.forEach((c, i) => { if (!state.catColor.has(c)) state.catColor.set(c, COLORS[state.catColor.size % COLORS.length]); });
  for (const l of state.locations) {
    const vs = state.visitsByLoc.get(l.id) || [];
    l._last = vs.reduce((m, v) => (v.date && v.date > m ? v.date : m), '');
    const acts = state.actionsByLoc.get(l.id) || [];
    l._hay = norm([l.name, l.category, l.address, l.info, ...vs.map((v) => v.text + ' ' + (v.author_name || '')), ...acts.map((a) => a.text)].join('\n'));
    l._hayName = norm(l.name);
    l._hayAddr = norm(l.address + ' ' + l.name);
    l._contacts = extractContacts([l.info, ...vs.map((v) => v.text)]);
    l._hayContact = norm([...l._contacts.people, ...l._contacts.emails, ...l._contacts.phones, ...l._contacts.webs].join('\n'));
    l._hayContactDigits = l._contacts.phones.map((p) => p.replace(/\D/g, '')).join(' ');
  }
  $('#actionCount').textContent = state.actions.filter((a) => !a.done).length || '';
}

function renderCategories() {
  const cats = [...state.catColor.keys()].filter((c) => state.locations.some((l) => (l.category || '') === c));
  const sel = $('#catFilter'), cur = sel.value;
  sel.innerHTML = '<option value="">Alle segmenten</option>' +
    cats.map((c) => `<option value="${esc(c)}">${esc(c || 'Zonder segment')} (${state.locations.filter((l) => (l.category || '') === c).length})</option>`).join('');
  sel.value = cats.includes(cur) ? cur : '';
  $('#catList').innerHTML = cats.filter(Boolean).map((c) => `<option value="${esc(c)}">`).join('');
}

// ---------- zoeken ----------
const tokens = () => norm($('#search').value).split(/\s+/).filter(Boolean);
const matches = (hay, toks) => toks.every((t) => hay.includes(t));

function highlight(text, toks) {
  let html = esc(text);
  if (!toks.length) return html;
  const re = new RegExp('(' + toks.map((t) => esc(t).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')', 'gi');
  return html.replace(re, '<mark>$1</mark>');
}

function snippetFor(loc, toks) {
  if (!toks.length) return '';
  const where = $('#searchIn').value;
  if (where === 'name') return '';
  if (where === 'address') return loc.address || '';
  if (where === 'contact') {
    const c = loc._contacts;
    return [...c.people, ...c.phones, ...c.emails].filter((x) => matches(norm(x) + ' ' + x.replace(/\D/g, ''), toks)).slice(0, 3).join(' · ');
  }
  const sources = [loc.address, loc.info, ...(state.visitsByLoc.get(loc.id) || []).map((v) => v.text)];
  for (const s of sources) {
    const n = norm(s);
    const i = n.indexOf(toks[0]);
    if (i >= 0 && !norm(loc.name).includes(toks[0])) {
      const from = Math.max(0, i - 50);
      return (from ? '…' : '') + s.slice(from, i + 90).replace(/\s+/g, ' ') + '…';
    }
  }
  return '';
}

function refresh(fit = false) {
  const toks = tokens();
  const cat = $('#catFilter').value;
  const where = $('#searchIn').value;
  const hayOf = (l) => where === 'name' ? l._hayName : where === 'address' ? l._hayAddr
    : where === 'contact' ? l._hayContact + ' ' + l._hayContactDigits : l._hay + ' ' + l._hayContactDigits;
  let list = state.locations.filter((l) => (!cat || (l.category || '') === cat) && matches(hayOf(l), toks));
  if ($('#sortBy').value === 'recent') list = [...list].sort((a, b) => b._last.localeCompare(a._last) || a.name.localeCompare(b.name));
  state.filtered = list;
  renderList(toks);
  renderMarkers(fit);
  if (state.view === 'actions') renderActions();
}

function renderList(toks) {
  const list = state.filtered;
  $('#listCount').textContent = `${list.length} van ${state.locations.length} adressen`;
  if (!state.locations.length) {
    $('#locList').innerHTML = `<li class="muted">Nog geen adressen. ${state.user.role === 'admin' ? 'Lees je kaart in via <b>Beheer</b>.' : 'Vraag de beheerder om de kaart in te lezen.'}</li>`;
    return;
  }
  $('#locList').innerHTML = list.slice(0, 500).map((l) => {
    const open = (state.actionsByLoc.get(l.id) || []).filter((a) => !a.done).length;
    const snip = snippetFor(l, toks);
    return `<li data-id="${l.id}" class="${state.selected === l.id ? 'selected' : ''}">
      <div class="loc-name">${highlight(l.name, toks)}</div>
      <div class="loc-meta"><span class="dot" style="background:${state.catColor.get(l.category || '')}"></span>
        <span>${esc(l.category || 'Zonder segment')}</span>
        ${l.address ? `<span>· ${highlight(cityOf(l.address), toks)}</span>` : ''}
        ${l._last ? `<span>· laatst ${fmtDate(l._last)}</span>` : ''}
        ${open ? `<span>· ${open} open actie${open > 1 ? 's' : ''}</span>` : ''}
        ${l.lat == null ? '<span>· geen plek op kaart</span>' : ''}</div>
      ${snip ? `<div class="snippet">${highlight(snip, toks)}</div>` : ''}
    </li>`;
  }).join('');
}

$('#locList').addEventListener('click', (e) => {
  const li = e.target.closest('li[data-id]');
  if (li) openDetail(Number(li.dataset.id), true);
});

let searchTimer;
$('#search').addEventListener('input', () => { clearTimeout(searchTimer); searchTimer = setTimeout(() => refresh(false), 150); });
$('#catFilter').addEventListener('change', () => refresh(true));
$('#sortBy').addEventListener('change', () => refresh(false));
$('#searchIn').addEventListener('change', () => refresh(false));

// ---------- kaart ----------
let map, cluster;
const markers = new Map();
function initMap() {
  if (map) return;
  map = L.map('map').setView([51.2, 9.5], 6);
  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19, attribution: '&copy; OpenStreetMap',
  }).addTo(map);
  cluster = L.markerClusterGroup({ maxClusterRadius: 40, showCoverageOnHover: false });
  map.addLayer(cluster);
}

function markerFor(l) {
  let m = markers.get(l.id);
  const color = state.catColor.get(l.category || '');
  const key = `${l.lat},${l.lng},${color},${l.name}`;
  if (m && m._key === key) return m;
  m = L.marker([l.lat, l.lng], {
    title: l.name,
    icon: L.divIcon({ className: '', html: `<div class="map-pin" style="background:${color}"></div>`, iconSize: [16, 16], iconAnchor: [8, 8] }),
  });
  m._key = key;
  m.bindTooltip(esc(l.name));
  m.on('click', () => openDetail(l.id, false));
  markers.set(l.id, m);
  return m;
}

function renderMarkers(fit) {
  if (!cluster) return;
  cluster.clearLayers();
  const ms = state.filtered.filter((l) => l.lat != null && l.lng != null).map(markerFor);
  cluster.addLayers(ms);
  if (fit && ms.length) map.fitBounds(L.featureGroup(ms).getBounds(), { padding: [30, 30], maxZoom: 12 });
}

// mobiel: lijst / kaart
$$('.mobile-switch button').forEach((b) => b.addEventListener('click', () => setPane(b.dataset.pane)));
function setPane(p) {
  $$('.mobile-switch button').forEach((x) => x.classList.toggle('active', x.dataset.pane === p));
  $('.split').dataset.pane = p;
  if (p === 'map') setTimeout(() => map.invalidateSize(), 50);
}
$('.split').dataset.pane = 'list';

// ---------- tabbladen ----------
$$('.tabs button').forEach((b) => b.addEventListener('click', () => setView(b.dataset.view)));
function setView(v) {
  state.view = v;
  $$('.tabs button').forEach((x) => x.classList.toggle('active', x.dataset.view === v));
  $$('.view').forEach((x) => x.classList.toggle('hidden', x.id !== 'view-' + v));
  $('.filters').classList.toggle('hidden', v === 'admin');
  if (v === 'actions') renderActions();
  if (v === 'admin') loadUsers();
  if (v === 'locations') setTimeout(() => map.invalidateSize(), 50);
}

// ---------- detail ----------
function openDetail(id, pan) {
  const l = state.byId.get(id);
  if (!l) return;
  state.selected = id;
  $$('#locList li').forEach((li) => li.classList.toggle('selected', Number(li.dataset.id) === id));
  if (pan && l.lat != null && state.view === 'locations') {
    const m = markers.get(id);
    if (m && cluster.hasLayer(m)) cluster.zoomToShowLayer(m, () => m.openTooltip());
  }
  renderDetail();
  $('#detail').classList.remove('hidden');
}

function renderDetail() {
  const l = state.byId.get(state.selected);
  if (!l) { $('#detail').classList.add('hidden'); return; }
  const toks = tokens();
  const vs = state.visitsByLoc.get(l.id) || [];
  const acts = (state.actionsByLoc.get(l.id) || []).sort((a, b) => a.done - b.done || (b.date || '').localeCompare(a.date || ''));
  const canEdit = (v) => state.user.role === 'admin' || v.author_id === state.user.id;
  const route = l.lat != null ? `<a href="https://www.google.com/maps/dir/?api=1&destination=${l.lat},${l.lng}" target="_blank" rel="noopener">Route in Google Maps ↗</a>` : '<span class="muted">Nog geen plek op de kaart</span>';
  $('#detailBody').innerHTML = `
    <h2>${highlight(l.name, toks)}</h2>
    <div class="loc-meta"><span class="dot" style="background:${state.catColor.get(l.category || '')}"></span>${esc(l.category || 'Zonder segment')} · ${route}</div>
    ${l.address ? `<div class="address">📍 ${highlight(l.address, toks)}</div>` : ''}
    ${contactBlock(l._contacts, toks)}
    ${l.info ? `<h3>Algemene info</h3><div class="info">${linkify(highlight(l.info, toks))}</div>` : ''}

    <h3>Actiepunten</h3>
    <ul class="action-list">${acts.map((a) => actionItem(a, false)).join('') || '<li class="muted small">Geen actiepunten.</li>'}</ul>
    <form id="addActionForm" class="row" style="margin-top:8px">
      <input name="text" placeholder="Nieuw actiepunt, bijv. Actie Erik: offerte sturen">
      <button>Toevoegen</button>
    </form>

    <h3>Bezoekverslagen (${vs.length})</h3>
    <form id="addVisitForm" class="add-box">
      <div class="row"><input type="date" name="date" value="${today()}"><span class="muted small" style="padding-top:8px">Schrijver: ${esc(state.user.name)}</span></div>
      <textarea name="text" rows="4" placeholder="Wat is er besproken? Met wie? Welke afspraken?" style="margin-top:6px"></textarea>
      <button class="primary" style="margin-top:6px">Verslag opslaan</button>
    </form>
    ${vs.map((v) => `
      <div class="visit" data-id="${v.id}">
        <div class="visit-head"><span><b>${fmtDate(v.date)}</b>${v.author_name && v.author_name !== 'import' ? ' · ' + esc(v.author_name) : ''}</span>
          ${canEdit(v) ? '<span class="visit-tools"><button data-act="edit">Bewerk</button> <button data-act="del" class="danger">Wis</button></span>' : ''}</div>
        <div class="visit-text">${linkify(highlight(v.text, toks))}</div>
      </div>`).join('')}
    <p class="muted small">Laatst gewijzigd door ${esc(l.updated_by || '-')}.</p>`;

  $('#addVisitForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target));
    if (!f.text.trim()) return;
    try {
      const v = await api('/api/visits', { method: 'POST', body: { ...f, location_id: l.id } });
      state.visits.push(v); indexData(); refresh(); renderDetail(); toast('Verslag opgeslagen.');
    } catch (err) { alert(err.message); }
  });
  $('#addActionForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const text = e.target.text.value.trim();
    if (!text) return;
    try {
      const a = await api('/api/actions', { method: 'POST', body: { text, location_id: l.id } });
      state.actions.push(a); indexData(); refresh(); renderDetail();
    } catch (err) { alert(err.message); }
  });
  $$('#detailBody .visit-tools button').forEach((b) => b.addEventListener('click', () => {
    const id = Number(b.closest('.visit').dataset.id);
    b.dataset.act === 'del' ? deleteVisit(id) : editVisit(id);
  }));
}

function linkify(html) {
  return html
    .replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" target="_blank" rel="noopener">$1</a>')
    .replace(/(?<![\w.\/])((?:www\.)[^\s<]+\.[a-z]{2,}[^\s<]*)/gi, '<a href="https://$1" target="_blank" rel="noopener">$1</a>')
    .replace(/([\w.+-]+@[\w-]+\.[\w.-]+\w)/g, '<a href="mailto:$1">$1</a>');
}

function editVisit(id) {
  const v = state.visits.find((x) => x.id === id);
  const el = $(`.visit[data-id="${id}"]`);
  el.innerHTML = `<form class="add-box">
      <input type="date" name="date" value="${v.date || ''}">
      <textarea name="text" rows="8" style="margin-top:6px">${esc(v.text)}</textarea>
      <div class="row" style="margin-top:6px"><button class="primary">Opslaan</button><button type="button" data-cancel>Annuleren</button></div>
    </form>`;
  $('[data-cancel]', el).addEventListener('click', renderDetail);
  $('form', el).addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const nv = await api(`/api/visits/${id}`, { method: 'PUT', body: Object.fromEntries(new FormData(e.target)) });
      Object.assign(v, nv); indexData(); refresh(); renderDetail(); toast('Verslag aangepast.');
    } catch (err) { alert(err.message); }
  });
}

async function deleteVisit(id) {
  if (!confirm('Dit verslag echt wissen?')) return;
  try {
    await api(`/api/visits/${id}`, { method: 'DELETE' });
    state.visits = state.visits.filter((x) => x.id !== id); indexData(); refresh(); renderDetail();
  } catch (err) { alert(err.message); }
}

$('#detailClose').addEventListener('click', () => { $('#detail').classList.add('hidden'); state.selected = null; $$('#locList li.selected').forEach((li) => li.classList.remove('selected')); });
$('#editLocBtn').addEventListener('click', () => openLocForm(state.byId.get(state.selected)));
$('#deleteLocBtn').addEventListener('click', async () => {
  const l = state.byId.get(state.selected);
  if (!confirm(`"${l.name}" met alle verslagen en actiepunten verwijderen?`)) return;
  try {
    await api(`/api/locations/${l.id}`, { method: 'DELETE' });
    $('#detail').classList.add('hidden'); state.selected = null; await loadData(); toast('Adres verwijderd.');
  } catch (err) { alert(err.message); }
});

// ---------- actiepunten ----------
function actionItem(a, withLoc) {
  const l = state.byId.get(a.location_id);
  return `<li class="${a.done ? 'done' : ''}" data-aid="${a.id}">
    <input type="checkbox" ${a.done ? 'checked' : ''} title="Afgerond">
    <div class="a-text">${linkify(highlight(a.text, tokens()))}
      <div class="a-meta">${withLoc && l ? `<span class="a-loc" data-loc="${l.id}">${esc(l.name)}</span> · ` : ''}${fmtDate(a.date)}${a.created_by && a.created_by !== 'import' ? ' · ' + esc(a.created_by) : ''}${a.done ? ` · afgerond${a.done_by ? ' door ' + esc(a.done_by) : ''}` : ''}</div>
    </div>
    <button class="link" data-delaction title="Wissen">✕</button>
  </li>`;
}

function renderActions() {
  const toks = tokens();
  const showDone = $('#showDone').checked;
  const cat = $('#catFilter').value;
  const list = state.actions.filter((a) => {
    const l = state.byId.get(a.location_id);
    if (!l || (!showDone && a.done)) return false;
    if (cat && (l.category || '') !== cat) return false;
    return matches(norm(a.text + ' ' + l.name + ' ' + l.category), toks);
  }).sort((a, b) => a.done - b.done || (b.date || '').localeCompare(a.date || ''));
  $('#actionList').innerHTML = list.map((a) => actionItem(a, true)).join('') || '<li class="muted">Geen actiepunten gevonden.</li>';
}
$('#showDone').addEventListener('change', renderActions);

document.addEventListener('change', async (e) => {
  if (!e.target.matches('.action-list input[type=checkbox]')) return;
  const id = Number(e.target.closest('li').dataset.aid);
  try {
    const a = await api(`/api/actions/${id}`, { method: 'PUT', body: { done: e.target.checked } });
    Object.assign(state.actions.find((x) => x.id === id), a);
    indexData(); refresh();
    if (state.selected) renderDetail();
    if (state.view === 'actions') renderActions();
  } catch (err) { alert(err.message); e.target.checked = !e.target.checked; }
});
document.addEventListener('click', async (e) => {
  const loc = e.target.closest('.a-loc');
  if (loc) return openDetail(Number(loc.dataset.loc), false);
  const del = e.target.closest('[data-delaction]');
  if (!del) return;
  if (!confirm('Dit actiepunt wissen? (Afvinken bewaart het als afgerond.)')) return;
  const id = Number(del.closest('li').dataset.aid);
  try {
    await api(`/api/actions/${id}`, { method: 'DELETE' });
    state.actions = state.actions.filter((x) => x.id !== id); indexData(); refresh();
    if (state.selected) renderDetail();
    if (state.view === 'actions') renderActions();
  } catch (err) { alert(err.message); }
});

// ---------- adres toevoegen / bewerken ----------
let miniMap, miniMarker, editingId = null;
function openLocForm(l) {
  editingId = l ? l.id : null;
  const f = $('#locForm');
  f.reset();
  $('#locFormTitle').textContent = l ? 'Adres bewerken' : 'Nieuw adres';
  f.name.value = l?.name || ''; f.category.value = l?.category ?? $('#catFilter').value; f.info.value = l?.info || '';
  f.address.value = l?.address || '';
  f.lat.value = l?.lat ?? ''; f.lng.value = l?.lng ?? '';
  $('#locError').textContent = ''; $('#geoMsg').textContent = ''; $('#geoQuery').value = '';
  $('#locModal').classList.remove('hidden');
  if (!miniMap) {
    miniMap = L.map('miniMap').setView([51.2, 9.5], 5);
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; OpenStreetMap' }).addTo(miniMap);
    miniMap.on('click', async (e) => {
      setPoint(e.latlng.lat, e.latlng.lng);
      const f = $('#locForm');
      if (!f.address.value.trim()) { const a = await reverseGeocode(e.latlng.lat, e.latlng.lng).catch(() => ''); if (a) f.address.value = a; }
    });
  }
  setTimeout(() => {
    miniMap.invalidateSize();
    if (miniMarker) { miniMap.removeLayer(miniMarker); miniMarker = null; }
    if (l?.lat != null) { setPoint(l.lat, l.lng); miniMap.setView([l.lat, l.lng], 14); }
    else miniMap.setView(map.getCenter(), Math.min(map.getZoom(), 8));
  }, 50);
}
function setPoint(lat, lng) {
  const f = $('#locForm');
  f.lat.value = lat.toFixed(7); f.lng.value = lng.toFixed(7);
  if (!miniMarker) miniMarker = L.marker([lat, lng], { draggable: true }).addTo(miniMap).on('dragend', (e) => { const p = e.target.getLatLng(); setPoint(p.lat, p.lng); });
  else miniMarker.setLatLng([lat, lng]);
  $('#geoMsg').textContent = `Plek gekozen (${lat.toFixed(5)}, ${lng.toFixed(5)}). Je kunt de punaise nog verslepen.`;
}
$('#geoBtn').addEventListener('click', async () => {
  const q = $('#geoQuery').value.trim() || $('#locForm').address.value.trim();
  if (!q) return;
  $('#geoMsg').textContent = 'Zoeken…';
  try {
    const r = await fetch('https://nominatim.openstreetmap.org/search?format=json&limit=1&accept-language=nl&q=' + encodeURIComponent(q));
    const d = await r.json();
    if (!d.length) { $('#geoMsg').textContent = 'Niet gevonden. Probeer alleen straat + plaats, of klik op de kaart.'; return; }
    setPoint(Number(d[0].lat), Number(d[0].lon));
    if (!$('#locForm').address.value.trim()) $('#locForm').address.value = q;
    miniMap.setView([Number(d[0].lat), Number(d[0].lon)], 15);
  } catch { $('#geoMsg').textContent = 'Zoeken lukte niet. Klik dan op de kaart.'; }
});
$('#geoQuery').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('#geoBtn').click(); } });
$('#locCancel').addEventListener('click', () => $('#locModal').classList.add('hidden'));
$('#newLocBtn').addEventListener('click', () => openLocForm(null));
$('#locForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const body = Object.fromEntries(new FormData(e.target));
  try {
    const l = await api(editingId ? `/api/locations/${editingId}` : '/api/locations', { method: editingId ? 'PUT' : 'POST', body });
    $('#locModal').classList.add('hidden');
    if (editingId) Object.assign(state.byId.get(editingId), l); else state.locations.push(l);
    indexData(); renderCategories(); refresh();
    openDetail(l.id, true);
    toast('Adres opgeslagen.');
  } catch (err) { $('#locError').textContent = err.message; }
});

// ---------- beheer: gebruikers ----------
async function loadUsers() {
  try {
    const users = await api('/api/users');
    $('#userRows').innerHTML = users.map((u) => `<tr data-uid="${u.id}">
      <td>${esc(u.name)}</td><td>${esc(u.username)}</td>
      <td>${u.role === 'admin' ? 'Beheerder' : 'Gebruiker'}</td>
      <td>${u.active ? 'Actief' : '<span class="error">Geblokkeerd</span>'}</td>
      <td>${u.id === state.user.id ? '<span class="muted small">dat ben jij</span>' : `
        <button data-u="pw">Nieuw wachtwoord</button>
        <button data-u="role">${u.role === 'admin' ? 'Maak gebruiker' : 'Maak beheerder'}</button>
        <button data-u="active">${u.active ? 'Blokkeer' : 'Deblokkeer'}</button>
        <button data-u="del" class="danger">Verwijder</button>`}</td></tr>`).join('');
    $$('#userRows button').forEach((b) => b.addEventListener('click', async () => {
      const id = Number(b.closest('tr').dataset.uid);
      const u = users.find((x) => x.id === id);
      try {
        if (b.dataset.u === 'pw') {
          const pw = prompt(`Nieuw wachtwoord voor ${u.name} (minstens 8 tekens):`);
          if (!pw) return;
          await api(`/api/users/${id}`, { method: 'PUT', body: { password: pw } });
          toast('Wachtwoord ingesteld. Geef het door aan ' + u.name + '.');
        } else if (b.dataset.u === 'role') {
          await api(`/api/users/${id}`, { method: 'PUT', body: { role: u.role === 'admin' ? 'user' : 'admin' } });
        } else if (b.dataset.u === 'active') {
          await api(`/api/users/${id}`, { method: 'PUT', body: { active: !u.active } });
        } else if (b.dataset.u === 'del') {
          if (!confirm(`${u.name} verwijderen? Verslagen van deze persoon blijven bewaard.`)) return;
          await api(`/api/users/${id}`, { method: 'DELETE' });
        }
        loadUsers();
      } catch (err) { alert(err.message); }
    }));
  } catch (err) { toast(err.message); }
}
$('#newUserForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('#newUserError').textContent = '';
  try {
    await api('/api/users', { method: 'POST', body: Object.fromEntries(new FormData(e.target)) });
    e.target.reset(); loadUsers(); toast('Gebruiker toegevoegd.');
  } catch (err) { $('#newUserError').textContent = err.message; }
});

// ---------- beheer: KML inlezen ----------
const DATE_RE = [
  { re: /(\d{4})-(\d{1,2})-(\d{1,2})/, f: (m) => [m[1], m[2], m[3]] },
  { re: /(\d{1,2})-(\d{1,2})-(\d{4})/, f: (m) => [m[3], m[2], m[1]] },
];
function findDate(line) {
  // vroegste datum in de regel
  let best = null;
  for (const { re, f } of DATE_RE) {
    const m = line.match(re);
    if (m && (!best || m.index < best.index)) {
      const [y, mo, d] = f(m).map(Number);
      if (y >= 1990 && y <= 2100 && mo >= 1 && mo <= 12 && d >= 1 && d <= 31) best = { index: m.index, value: `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}` };
    }
  }
  return best && best.index < 60 ? best.value : null;
}

function htmlToText(html) {
  const withBreaks = html.replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|li|h\d)>/gi, '\n');
  const doc = new DOMParser().parseFromString(withBreaks, 'text/html');
  return (doc.body.textContent || '').replace(/ /g, ' ').replace(/[ \t]+\n/g, '\n').trim();
}

const ACTION_RE = /^[\s\-–•o*]*(Actie(?:punt)?\b[^:\n]{0,40}:\s*(.+))$/i;

function parseKml(text) {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  if (doc.getElementsByTagName('parsererror').length) throw new Error('Dit lijkt geen geldig KML-bestand.');
  const child = (el, tag) => [...el.children].find((c) => c.localName === tag);
  const items = [];
  for (const pm of doc.getElementsByTagName('Placemark')) {
    let folder = pm.parentElement, category = '';
    while (folder && folder.localName !== 'Folder') folder = folder.parentElement;
    if (folder) category = (child(folder, 'name')?.textContent || '').trim();
    const name = (child(pm, 'name')?.textContent || '').replace(/\s+/g, ' ').trim();
    const coord = pm.getElementsByTagName('coordinates')[0]?.textContent.trim().split(/\s+/)[0].split(',');
    const lng = coord ? Number(coord[0]) : null, lat = coord ? Number(coord[1]) : null;
    const desc = htmlToText(child(pm, 'description')?.textContent || '');

    // Splits de beschrijving in blokken (lege regel ertussen). Blok met datum = bezoekverslag.
    const blocks = desc.split(/\n\s*\n/).map((b) => b.trim()).filter(Boolean);
    const info = [], visits = [], actions = [];
    for (const b of blocks) {
      const date = findDate(b.split('\n')[0]);
      if (!date && !visits.length) info.push(b);
      else visits.push({ date, text: b });
      for (const line of b.split('\n')) {
        const m = line.match(ACTION_RE);
        if (m && m[2].trim()) actions.push({ date, text: m[1].trim() });
      }
    }
    items.push({
      name, category, lat: isFinite(lat) ? lat : null, lng: isFinite(lng) ? lng : null,
      info: info.join('\n\n'), visits, actions,
    });
  }
  return items;
}

$('#importBtn').addEventListener('click', async () => {
  const file = $('#kmlFile').files[0];
  const status = $('#importStatus');
  if (!file) { status.textContent = 'Kies eerst een bestand.'; return; }
  const replace = $('[name=importMode]:checked').value === 'replace';
  if (replace && !confirm('Weet je het zeker? ALLE adressen, verslagen en actiepunten in de app worden gewist en opnieuw ingelezen.')) return;
  let items;
  try {
    if (/\.kmz$/i.test(file.name)) throw new Error('Dit is een KMZ-bestand. Exporteer opnieuw en vink "Exporteren als KML" aan.');
    items = parseKml(await file.text());
  } catch (err) { status.textContent = err.message; return; }
  if (!replace) {
    const have = new Set(state.locations.map((l) => norm(l.name)));
    items = items.filter((it) => !have.has(norm(it.name)));
  }
  if (!items.length) { status.textContent = 'Geen nieuwe adressen gevonden om toe te voegen.'; return; }

  // In kleine porties versturen (de database accepteert maar een beperkt aantal opdrachten per keer).
  const chunks = []; let cur = [], size = 0;
  for (const it of items) {
    const n = 1 + it.visits.length + it.actions.length;
    if (cur.length && size + n > 40) { chunks.push(cur); cur = []; size = 0; }
    cur.push(it); size += n;
  }
  if (cur.length) chunks.push(cur);

  $('#importBtn').disabled = true;
  let done = 0;
  try {
    for (let i = 0; i < chunks.length; i++) {
      status.textContent = `Bezig met inlezen… ${done} van ${items.length} adressen`;
      await api('/api/import', { method: 'POST', body: { items: chunks[i], replace: replace && i === 0 } });
      done += chunks[i].length;
    }
    const nv = items.reduce((s, it) => s + it.visits.length, 0), na = items.reduce((s, it) => s + it.actions.length, 0);
    status.textContent = `Klaar! ${done} adressen ingelezen, met ${nv} bezoekverslagen en ${na} actiepunten.`;
    await loadData(true);
  } catch (err) {
    status.textContent = `Gestopt na ${done} adressen: ${err.message}`;
    await loadData();
  } finally { $('#importBtn').disabled = false; }
});

// ---------- contactgegevens uit de tekst ----------
const PEOPLE_RE = /(contac?t ?persoon|contactpersonen|ansprechpartner(in)?|eigenaar|inhaber|geschäftsführ|filial+leit|filialleiter|marktleitung|standortleiter|bedrijfsleider|inkoper|einkauf|prokurist|präsident|vorstand|branchmanager)/i;
function extractContacts(texts) {
  const all = texts.filter(Boolean).join('\n');
  const uniq = (arr) => [...new Map(arr.map((x) => [norm(x).replace(/\s+/g, ''), x])).values()];
  const emails = uniq((all.match(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g) || []).map((e) => e.replace(/\.$/, '')));
  const webs = uniq((all.match(/\b(?:https?:\/\/|www\.)[^\s<>,;]+/gi) || []).map((w) => w.replace(/[.)]+$/, '')));
  const phones = uniq((all.match(/(?:\+|\(?0)[\d\s()\/.-]{6,}\d/g) || [])
    .map((p) => p.trim().replace(/\s+/g, ' '))
    .filter((p) => { const d = p.replace(/\D/g, ''); return d.length >= 8 && d.length <= 16 && !/^\d{1,2}-\d{1,2}-\d{4}$/.test(p); }));
  const people = uniq(all.split('\n').map((x) => x.replace(/^[\s\-–•o*]+/, '').trim())
    .filter((x) => x.length < 160 && PEOPLE_RE.test(x)));
  return { emails, webs, phones, people };
}
function contactBlock(c, toks) {
  if (!c.emails.length && !c.phones.length && !c.webs.length && !c.people.length) return '';
  const tel = (p) => p.replace(/[^\d+]/g, '').replace(/^00/, '+');
  return `<h3>Contactgegevens <span class="muted small">(uit de tekst gehaald)</span></h3><div class="contacts">
    ${c.people.map((p) => `<div>👤 ${highlight(p, toks)}</div>`).join('')}
    ${c.phones.map((p) => `<div>📞 <a href="tel:${esc(tel(p))}">${highlight(p, toks)}</a></div>`).join('')}
    ${c.emails.map((e) => `<div>✉️ <a href="mailto:${esc(e)}">${highlight(e, toks)}</a></div>`).join('')}
    ${c.webs.map((w) => `<div>🌐 <a href="${esc(/^http/i.test(w) ? w : 'https://' + w)}" target="_blank" rel="noopener">${highlight(w, toks)}</a></div>`).join('')}
  </div>`;
}

// ---------- adressen opzoeken (OpenStreetMap) ----------
function cityOf(address) {
  const m = address.match(/\b\d{4,5}\s+([^,]+)/);
  return m ? m[1].trim() : address.split(',').slice(-2, -1)[0]?.trim() || address;
}
async function reverseGeocode(lat, lng) {
  const r = await fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&addressdetails=1&accept-language=de&lat=${lat}&lon=${lng}`);
  if (!r.ok) throw new Error('Opzoeken mislukt');
  const d = await r.json();
  const a = d.address || {};
  const street = [a.road || a.pedestrian || a.industrial || a.hamlet, a.house_number].filter(Boolean).join(' ');
  const city = a.city || a.town || a.village || a.municipality || a.suburb || '';
  const place = [a.postcode, city].filter(Boolean).join(' ');
  const country = a.country_code && a.country_code !== 'de' ? (a.country || '') : '';
  return [street, place, country].filter(Boolean).join(', ');
}
$('#geocodeBtn').addEventListener('click', async () => {
  const todo = state.locations.filter((l) => !l.address && l.lat != null);
  const st = $('#geocodeStatus');
  if (!todo.length) { st.textContent = 'Alle adressen met een plek op de kaart hebben al een adresregel.'; return; }
  $('#geocodeBtn').disabled = true;
  let done = 0, failed = 0, pending = [];
  const flush = async () => { if (pending.length) { await api('/api/addresses', { method: 'POST', body: { items: pending } }); pending = []; } };
  try {
    for (const l of todo) {
      st.textContent = `Bezig… ${done} van ${todo.length} opgezocht${failed ? `, ${failed} niet gevonden` : ''}. Laat deze pagina open.`;
      try {
        const a = await reverseGeocode(l.lat, l.lng);
        if (a) { l.address = a; pending.push({ id: l.id, address: a }); } else failed++;
      } catch { failed++; }
      done++;
      if (pending.length >= 20) await flush();
      await new Promise((r) => setTimeout(r, 1100)); // OpenStreetMap staat 1 verzoek per seconde toe
    }
    await flush();
    st.textContent = `Klaar! ${done - failed} adressen gevonden${failed ? `, ${failed} niet gevonden (vul die zelf in via Bewerken)` : ''}.`;
  } catch (err) {
    st.textContent = `Gestopt: ${err.message}. Klik nog een keer om verder te gaan.`;
  } finally {
    $('#geocodeBtn').disabled = false;
    indexData(); refresh();
  }
});

// ---------- starten ----------
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (!$('#locModal').classList.contains('hidden')) $('#locModal').classList.add('hidden');
    else $('#detailClose').click();
  }
});
start().catch((err) => { console.error(err); });
