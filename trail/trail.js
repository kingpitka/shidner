// Trail Reports: record a hike, label the trail as you walk, add photos and notes, export a PDF, save to Drive.
// Everything is kept on the phone first (IndexedDB), so it all works without a signal.
import {
  DEFAULT_CATS, LONG_GAP, addFix, atTime, byClass, carry, catOf, clock, coords, day, dist, dropSeg, fileSafe, gpx, inkOn, lastPt, longDay,
  miles, nearest, notesText, photoName, segLen, sortedNotes, splitSeg, stretches, switchCat, totalLen,
} from './core.js';
import { TILES, tileUrl, buildPdf } from './pdf.js';
import { buildGuide } from './guide.js';
import { FALL, GRADES, KINDS, TECH, looksOneWay, scoreHike, sectionsText, whyText } from './score.js';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const clone = o => JSON.parse(JSON.stringify(o));
const HOME = [61.43, -142.92];   // McCarthy

// ---------------------------------------------------------------- storage
const SKEY = 'trail-reports.v1';
const cfg = Object.assign({ cats: clone(DEFAULT_CATS), by: '', mode: 'work', drive: '', active: null, paused: false }, (() => { try { return JSON.parse(localStorage.getItem(SKEY)) || {}; } catch { return {}; } })());
const saveCfg = () => { try { localStorage.setItem(SKEY, JSON.stringify(cfg)); } catch {} };

let dbp;
const db = () => dbp ||= new Promise((ok, no) => {
  const r = indexedDB.open('trail-reports', 1);
  r.onupgradeneeded = () => { r.result.createObjectStore('hikes', { keyPath: 'id' }); r.result.createObjectStore('photos', { keyPath: 'id' }).createIndex('hike', 'hike'); };
  r.onsuccess = () => { r.result.onclose = () => { dbp = null; }; ok(r.result); };
  r.onerror = () => { dbp = null; no(r.error); };
});
async function tx(store, mode, fn) {
  const d = await db();
  return new Promise((ok, no) => {
    const t = d.transaction(store, mode), req = fn(t.objectStore(store));
    t.oncomplete = () => ok(req?.result); t.onerror = t.onabort = () => no(t.error || new Error('storage'));
  });
}
const allHikes = () => tx('hikes', 'readonly', s => s.getAll());
const getHike = id => tx('hikes', 'readonly', s => s.get(id));
const getPhoto = id => tx('photos', 'readonly', s => s.get(id));
const putPhoto = p => tx('photos', 'readwrite', s => { s.put(p); });
const hikePhotos = async id => new Map((await tx('photos', 'readonly', s => s.index('hike').getAll(id))).map(p => [p.id, { ...p, blob: new Blob([p.data], { type: 'image/jpeg' }) }]));

// The open hike lives in H. Edits go through touch(), which saves now and marks it as not yet in Drive.
let H = null, saveTimer = null;
async function save(h = H) {
  if (!h) return;
  clearTimeout(saveTimer); saveTimer = null;
  try { await tx('hikes', 'readwrite', s => { s.put(h); }); }
  catch (e) { console.error(e); toast('Couldn’t save on this phone. Free up some storage.', 8000); }
}
const saveSoon = () => { saveTimer ||= setTimeout(() => save(), 4000); };
function touch() { if (!H) return; H.rev++; save(); if (H.ended) syncSoon(20000); }

// ---------------------------------------------------------------- small UI helpers
let toastTimer;
function toast(msg, ms = 3200) { const t = $('#toast'); t.textContent = msg; t.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, ms); }
function view(name) { for (const v of ['home', 'settings', 'hike']) $('#' + v).hidden = v !== name; }
const sheet = $('#sheet');
let sheetClosed = null;
function openSheet(html, onClose) { sheetClosed = null; if (sheet.open) sheet.close(); sheet.innerHTML = html; sheetClosed = onClose || null; sheet.showModal(); sheet.scrollTop = 0; }
sheet.addEventListener('close', () => { if (sheet.open) return; for (const u of urls.splice(0)) URL.revokeObjectURL(u); const f = sheetClosed; sheetClosed = null; f?.(); });
sheet.addEventListener('click', e => { if (e.target === sheet) { const r = sheet.getBoundingClientRect(); if (e.clientY < r.top || e.clientX < r.left || e.clientX > r.right || e.clientY > r.bottom) sheet.close(); } });
const urls = [];
const picUrl = blob => { const u = URL.createObjectURL(blob); urls.push(u); return u; };
const catButton = (c, on) => `<button type="button" class="cat" data-cat="${esc(c.id)}" aria-pressed="${!!on}" style="background:${esc(c.color)};color:${inkOn(c.color)}">${esc(c.name)}</button>`;

// Play mode grades a hike for other hikers. The mode is set when a hike starts; older reports are all work.
const playing = h => h?.mode === 'play';
const noteName = (h, n, num) => playing(h) ? n.name || n.kind || 'Stop' : `Note ${num}`;
const makePdf = (h, photos) => (playing(h) ? buildGuide : buildPdf)(h, photos);
const textFor = (h, photos) => {
  if (!playing(h)) return notesText(h, photos);
  const s = scoreHike(h);
  return notesText(h, photos, [`Score ${s.score.toFixed(1)}, ${s.band.name}`, `${s.mi} miles, ${s.ft} ft, technicality ${s.tech}, exposure ${s.exp}`, ...(h.tagline ? ['', h.tagline] : []), '',
    ...sectionsText(h).flatMap(c => [`Mile ${miles(c.from)} to ${miles(c.to)}, ${c.cat.name}${c.why ? `: ${c.why}` : ''}`, ...(c.note ? [c.note] : [])])]);
};

// Why a section has its grade: the reasons on Matthew's sheet, plus his own words.
const whyHtml = s => `${TECH.map(g => `<p class="pick-h">${g.name}</p><div class="pick" data-group>${g.items.map(([id, name]) => `<button type="button" data-why="${id}" aria-pressed="${!!s.why?.includes(id)}">${name}</button>`).join('')}</div>`).join('')}
  <p class="pick-h">If you fall</p><div class="pick">${[1, 2].map(n => `<button type="button" data-exp="${n}" aria-pressed="${s.exp === n}">${FALL[n].replace('You can fall and', 'You could')}</button>`).join('')}</div>
  <label class="field"><span>Notes for hikers</span><textarea data-wnote placeholder="Loose scree; stay left of the gully">${esc(s.note)}</textarea></label>`;
function wireWhy(s, after) {
  $$('[data-why]', sheet).forEach(b => { b.onclick = () => {
    const on = b.getAttribute('aria-pressed') !== 'true', row = $$('[data-why]', b.parentElement);
    s.why = (s.why || []).filter(id => !row.some(r => r.dataset.why === id));
    if (on) s.why.push(b.dataset.why);
    row.forEach(r => r.setAttribute('aria-pressed', String(on && r === b))); after();
  }; });
  $$('[data-exp]', sheet).forEach(b => { b.onclick = () => {
    s.exp = s.exp === +b.dataset.exp ? 0 : +b.dataset.exp;
    $$('[data-exp]', sheet).forEach(r => r.setAttribute('aria-pressed', String(s.exp === +r.dataset.exp))); after();
  }; });
  $('[data-wnote]', sheet).oninput = e => { s.note = e.target.value; H.rev++; saveSoon(); };
}
function whySheet() {
  const s = H.segs.at(-1), g = catOf(H, s.cat);
  openSheet(`<h2>Why ${esc(g.name.toLowerCase())}?</h2><p class="muted small">Recording carries on. You can fill this in later too.</p>${whyHtml(s)}<button class="btn primary wide" data-do="ok">Done</button>`, () => { if (H) { save(); if (recording()) liveStats(); } });
  wireWhy(s, save); $('[data-do=ok]', sheet).onclick = () => sheet.close();
}

// ---------------------------------------------------------------- map
let map, trackLayer, pinLayer, me, lines = [], follow = true, mapTap = null;
function ensureMap() {
  if (map) { map.invalidateSize(); return; }
  map = L.map('map', { zoomControl: false, attributionControl: false, center: HOME, zoom: 12, maxZoom: 18 });
  L.tileLayer(TILES, { maxNativeZoom: 16, maxZoom: 18, crossOrigin: true, attribution: 'USGS The National Map' }).addTo(map);
  L.control.attribution({ position: 'bottomleft', prefix: '<a href="https://leafletjs.com">Leaflet</a>' }).addTo(map);
  trackLayer = L.layerGroup().addTo(map); pinLayer = L.layerGroup().addTo(map);
  map.on('dragstart', () => { follow = false; });
  map.on('click', e => { if (mapTap) { const f = mapTap; endMapTap(); f(e.latlng); } });
  new ResizeObserver(() => map.invalidateSize()).observe($('#map'));
}
function drawTrack() {
  trackLayer.clearLayers(); lines = [];
  H.segs.forEach((s, i) => {
    const ll = s.pts.map(p => [p[0], p[1]]);
    const under = L.polyline(ll, { color: '#fff', weight: 10, interactive: false }).addTo(trackLayer);
    const over = L.polyline(ll, { color: catOf(H, s.cat).color, weight: 6, interactive: false }).addTo(trackLayer);
    const hit = L.polyline(ll, { weight: 30, opacity: 0 }).addTo(trackLayer);
    hit.on('click', e => { if (mapTap) return; L.DomEvent.stop(e); const n = nearest({ segs: [s] }, e.latlng.lat, e.latlng.lng); stretchSheet(i, n.pi); });
    lines.push([under, over, hit]);
  });
  for (const [, over] of lines) over.bringToFront();
  for (const [, , hit] of lines) hit.bringToFront();
}
function drawPins() {
  pinLayer.clearLayers();
  sortedNotes(H).forEach((n, i) => {
    if (n.lat == null) return;
    L.marker([n.lat, n.lng], { icon: L.divIcon({ className: '', html: `<div class="pin" style="width:28px;height:28px">${i + 1}</div>`, iconSize: [28, 28] }), title: `${i + 1}. ${noteName(H, n, i + 1)}` })
      .on('click', () => { if (!mapTap) noteSheet(n.id); }).addTo(pinLayer);
  });
}
function fitTrack() {
  const pts = H.segs.flatMap(s => s.pts).concat(H.notes.filter(n => n.lat != null).map(n => [n.lat, n.lng]));
  if (pts.length) map.fitBounds(L.latLngBounds(pts.map(p => [p[0], p[1]])).pad(.12), { maxZoom: 16, animate: false });
}
function showMe(p) {
  if (!me) me = L.marker([p[0], p[1]], { icon: L.divIcon({ className: 'me', iconSize: [20, 20] }), interactive: false, zIndexOffset: 500 });
  me.setLatLng([p[0], p[1]]).addTo(map);
  if (follow && recording()) map.setView([p[0], p[1]], Math.max(map.getZoom(), 15), { animate: false });
}
function askMapTap(msg, fn) {
  mapTap = fn;
  const m = $('#mapmsg'); m.hidden = false; $('#locate').hidden = true;
  m.innerHTML = `<span>${esc(msg)}</span><button class="btn" type="button">Cancel</button>`;
  $('button', m).onclick = endMapTap;
}
function endMapTap() { mapTap = null; $('#mapmsg').hidden = true; $('#locate').hidden = false; }
$('#locate').addEventListener('click', () => { if (recording()) { follow = true; const p = fix || lastPt(H); if (p) map.setView([p[0], p[1]], Math.max(map.getZoom(), 15)); } else if (H) fitTrack(); });

// ---------------------------------------------------------------- GPS and recording
let watch = null, fix = null, fixAt = 0, gpsError = '', lock = null, lockFailed = false;
const recording = () => !!(H && !H.ended);
function startGps() {
  stopGps();
  if (!navigator.geolocation) { gpsError = 'This browser has no GPS'; return gpsLabel(); }
  watch = navigator.geolocation.watchPosition(onFix, e => {
    gpsError = e.code === 1 ? 'Location is blocked. Allow it in the phone’s settings' : '';
    gpsLabel();
  }, { enableHighAccuracy: true, maximumAge: 0, timeout: 30000 });
  gpsLabel();
}
function stopGps() { if (watch != null) navigator.geolocation.clearWatch(watch); watch = null; }
function onFix(g) {
  const c = g.coords;
  // The time is when the phone reports it: some phones stamp readings with an odd clock.
  fix = [c.latitude, c.longitude, Date.now(), c.accuracy, c.altitude ?? null]; fixAt = Date.now(); gpsError = '';
  if (!recording()) return;
  if (!cfg.paused) {
    const before = H.segs.length, got = addFix(H, fix);
    if (got) {
      if (got === 'guess') toast('GPS was off for a while, so that part is a straight line.', 5000);
      if (got === 'break') toast(`GPS was off for over ${LONG_GAP / 60000} minutes, so there’s a break in the line.`, 6000);
      if (H.segs.length !== before || lines.length !== H.segs.length) drawTrack();
      else for (const l of lines.at(-1)) l.addLatLng([fix[0], fix[1]]);
      liveStats();
    }
    saveSoon();
  }
  showMe(fix); gpsLabel();
}
function gpsLabel() {
  const el = $('#gps'); if (!recording()) { el.hidden = true; return; }
  el.hidden = false;
  const stale = Date.now() - fixAt > 30000;
  let text, bad = false;
  if (gpsError) { text = gpsError; bad = true; }
  else if (cfg.paused) text = 'Paused';
  else if (!fix || stale) { text = 'Looking for GPS'; bad = !!fix; }
  else if (fix[3] > 35) { text = `Weak GPS (±${Math.round(fix[3] * 3.28)} ft)`; bad = true; }
  else text = `Recording, ±${Math.round(fix[3] * 3.28)} ft`;
  if (lockFailed && !cfg.paused && !bad) text += '. Screen may lock';
  if (el.textContent !== text) el.textContent = text;
  el.dataset.bad = bad;
}
setInterval(gpsLabel, 5000);

async function keepAwake() {
  if (!recording() || cfg.paused) { lock?.release?.().catch(() => {}); lock = null; return; }
  if (document.visibilityState !== 'visible' || (lock && !lock.released)) return;
  try { lock = await navigator.wakeLock.request('screen'); lockFailed = false; }
  catch { lockFailed = true; }
  gpsLabel();
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') { if (saveTimer) save(); return; }
  if (recording()) { startGps(); keepAwake(); }   // phones often drop the GPS feed in the background
  syncSoon(1500);
});
window.addEventListener('pagehide', () => { if (saveTimer) save(); });
document.addEventListener('click', keepAwake, true);

function liveStats() {
  $('#miles').textContent = `${miles(totalLen(H))} mi`;
  const seg = H.segs.at(-1);
  $('#now').textContent = `${catOf(H, seg.cat).name}: ${miles(segLen(seg))} mi`;
  if (playing(H)) { const w = [whyText(seg), seg.note].filter(Boolean).join('. '); $('#why').textContent = w ? `Why: ${w}` : 'Say why it’s this grade'; }
  if (!$('#pocket').hidden) $('#pocket b').textContent = $('#miles').textContent;
}
function drawPanel() {
  const cur = H.segs.at(-1).cat;
  $('#cats').innerHTML = H.cats.filter(c => !c.gone || c.id === cur).map(c => catButton(c, c.id === cur)).join('');
  $('#cats').classList.toggle('five', playing(H)); $('#why').hidden = !playing(H); $('#t-note').textContent = playing(H) ? 'Feature' : 'Note';
  $('#t-stop').textContent = cfg.paused ? 'Resume' : 'Pause';
  $('#t-pocket').textContent = cfg.paused ? 'Finish' : 'Pocket';
  $('#t-pocket').classList.toggle('primary', cfg.paused);
  liveStats();
}
$('#cats').addEventListener('click', e => {
  const b = e.target.closest('[data-cat]'); if (!b) return;
  switchCat(H, b.dataset.cat); navigator.vibrate?.(40);
  drawPanel(); drawTrack(); save(); if (playing(H)) whySheet();
});
$('#why').addEventListener('click', whySheet);
$('#gear').addEventListener('click', () => showSettings());
$('#t-stop').addEventListener('click', () => { cfg.paused ? resume() : pause(); });
$('#t-pocket').addEventListener('click', () => { if (cfg.paused) finish(); else pocket(); });
function pause() { cfg.paused = true; saveCfg(); save(); drawPanel(); gpsLabel(); keepAwake(); }
function resume() {
  cfg.paused = false; saveCfg();
  const s = H.segs.at(-1);
  if (s.pts.length) H.segs.push({ ...carry(s), gap: true, pts: [] });   // no line across the pause
  save(); drawPanel(); drawTrack(); startGps(); keepAwake();
}
function finish() {
  H.segs = H.segs.filter(s => s.pts.length > 1 || (s.pts.length && H.segs.length === 1));
  if (!H.segs.length) H.segs = [{ cat: H.cats[0].id, gap: false, pts: [] }];
  if (playing(H) && H.oneway == null) H.oneway = looksOneWay(H);
  H.ended = Date.now(); cfg.active = null; cfg.paused = false; saveCfg(); stopGps(); keepAwake();
  me?.remove(); touch(); showHike(H.id);
}

// Pocket mode: a black screen that ignores stray taps. The screen has to stay on for the GPS to keep running.
function pocket() { $('#pocket').hidden = false; liveStats(); keepAwake(); }
{
  let hold; const b = $('#pocket button');
  const stop = () => { clearTimeout(hold); b.textContent = 'Hold to open'; };
  b.addEventListener('pointerdown', () => { b.textContent = 'Keep holding'; hold = setTimeout(() => { stop(); $('#pocket').hidden = true; }, 900); });
  for (const ev of ['pointerup', 'pointercancel', 'pointerleave']) b.addEventListener(ev, stop);
  b.addEventListener('contextmenu', e => e.preventDefault());
  b.addEventListener('keydown', e => { if (e.key === 'Enter') $('#pocket').hidden = true; });
}

// ---------------------------------------------------------------- photos and notes
async function toJpeg(file) {
  let img;
  try { img = await createImageBitmap(file, { imageOrientation: 'from-image' }); }
  catch {
    const u = URL.createObjectURL(file);
    try { img = new Image(); img.src = u; await img.decode(); } finally { setTimeout(() => URL.revokeObjectURL(u), 5000); }
  }
  const w = img.width, h = img.height, k = Math.min(1, 2048 / Math.max(w, h));
  const c = document.createElement('canvas'); c.width = Math.round(w * k); c.height = Math.round(h * k);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height); img.close?.();
  const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', .85));
  if (!blob) throw new Error('image');
  return blob.arrayBuffer();
}
function newNote(at = Date.now()) {
  const live = recording(), p = live ? (Date.now() - fixAt < 120000 ? fix : lastPt(H)) : null;
  const n = { id: uid(), t: at, at: live ? at : (lastPt(H)?.[2] ?? at), lat: p ? p[0] : null, lng: p ? p[1] : null, text: '', photos: [], ...(playing(H) ? { kind: '', name: '' } : {}) };
  return n;
}
let camNote = null, camNew = null;    // the note a picked photo belongs to, or one made where the photo button was pressed
$('#t-photo').addEventListener('click', () => { camNote = null; camNew = newNote(); $('#cam').click(); });
$('#t-note').addEventListener('click', () => { const n = newNote(); H.notes.push(n); save(); drawPins(); noteSheet(n.id, true); });
for (const id of ['cam', 'lib']) $('#' + id).addEventListener('change', async e => {
  const files = [...e.target.files]; e.target.value = '';
  const h = H; if (!files.length || !h) return;
  toast(files.length > 1 ? `Saving ${files.length} photos` : 'Saving photo', 20000);
  let n = h.notes.find(x => x.id === camNote), bad = 0;
  const added = [];
  for (const f of files) {
    try {
      h.photoAt = Math.max(Date.now(), (h.photoAt || 0) + 1000);   // a second apart, because the file name is the time
      const ph = { id: uid(), hike: h.id, t: h.photoAt, data: await toJpeg(f), sent: '' };
      await putPhoto(ph); added.push(ph.id);
    } catch (err) { console.error(err); bad++; }
  }
  if (added.length) {
    if (!n) { n = camNew || newNote(); h.notes.push(n); }
    n.photos.push(...added); h.rev++; await save(h);
  }
  $('#toast').hidden = true;
  if (bad) toast(`${bad === 1 ? 'A photo' : bad + ' photos'} couldn’t be saved. The phone may be low on storage.`, 7000);
  if (H === h && n) { drawPins(); if (!recording()) drawReport(); noteSheet(n.id); }
  syncSoon(5000);
});

async function noteSheet(id, focus) {
  const n = H.notes.find(x => x.id === id); if (!n) return;
  const num = sortedNotes(H).indexOf(n) + 1, w = atTime(H, n.at);
  const pics = (await Promise.all(n.photos.map(getPhoto))).filter(Boolean);
  const done = () => { if (!H) return; if (!n.text.trim() && !n.photos.length && !n.kind && !n.name) H.notes = H.notes.filter(x => x !== n); touch(); drawPins(); if (!recording()) drawReport(); };
  const play = playing(H);
  openSheet(`<h2>${play ? `Stop ${num}` : `Note ${num}`}</h2><p class="muted small">Mile ${miles(w.m)}, ${esc(catOf(H, w.cat).name)}, ${clock(n.t)}${n.lat == null ? '. Not on the map yet' : ''}</p>
    ${play ? `<div class="pick">${KINDS.map(k => `<button type="button" data-kind="${k}" aria-pressed="${n.kind === k}">${k}</button>`).join('')}</div><label class="field"><span>Name</span><input type="text" id="n-name" maxlength="60" placeholder="Jumbo Creek overlook" value="${esc(n.name)}"></label>` : ''}
    <div class="pics"></div>
    <label class="field"><span>What’s here</span><textarea id="n-text" placeholder="${play ? 'What’s worth stopping for' : 'Washout, 30 ft gone'}">${esc(n.text)}</textarea></label>
    <div class="row"><button class="btn" data-do="cam">Take photo</button><button class="btn" data-do="lib">Add from phone</button></div>
    <div class="row" style="margin-top:10px"><button class="btn" data-do="move">${n.lat == null ? 'Put on map' : 'Move pin'}</button><button class="btn danger" data-do="del">Delete</button></div>
    <button class="btn primary wide" data-do="ok" style="margin-top:10px">Done</button>`, done);
  for (const p of pics) {
    const b = document.createElement('button'), i = document.createElement('img');
    b.type = 'button'; b.setAttribute('aria-label', 'Open photo'); i.alt = ''; i.src = picUrl(new Blob([p.data], { type: 'image/jpeg' })); b.append(i); $('.pics', sheet).append(b);
    b.onclick = () => photoSheet(n, p);
  }
  const ta = $('#n-text');
  ta.oninput = () => { n.text = ta.value; H.rev++; saveSoon(); };
  if (play) {
    $('#n-name').oninput = e => { n.name = e.target.value; H.rev++; saveSoon(); };
    $$('[data-kind]', sheet).forEach(b => { b.onclick = () => { n.kind = n.kind === b.dataset.kind ? '' : b.dataset.kind; $$('[data-kind]', sheet).forEach(r => r.setAttribute('aria-pressed', String(r.dataset.kind === n.kind))); H.rev++; saveSoon(); }; });
  } else if (focus) ta.focus();
  const on = (k, f) => { $(`[data-do=${k}]`, sheet).onclick = f; };
  on('ok', () => sheet.close());
  on('cam', () => { camNote = n.id; $('#cam').click(); });
  on('lib', () => { camNote = n.id; $('#lib').click(); });
  on('del', async () => {
    if (!confirm('Delete this note and its photos?')) return;
    for (const p of n.photos) await tx('photos', 'readwrite', s => { s.delete(p); });
    n.text = n.kind = n.name = ''; n.photos = []; sheet.close();
  });
  on('move', () => {
    const keep = n.text || n.photos.length || n.kind || n.name;
    if (!keep) return toast('Write something or add a photo first.');
    sheet.close();
    askMapTap('Tap where this note goes', ll => {
      n.lat = ll.lat; n.lng = ll.lng;
      const near = nearest(H, ll.lat, ll.lng);
      if (near && near.d < 300) n.at = near.p[2];
      touch(); drawPins(); if (!recording()) drawReport(); noteSheet(n.id);
    });
  });
}
function photoSheet(n, p) {
  openSheet(`<img alt="Photo" style="width:100%;max-height:65dvh;object-fit:contain"><div class="row" style="margin-top:12px"><button class="btn danger" data-do="del">Delete photo</button><button class="btn primary" data-do="ok">Back</button></div>`, () => noteSheet(n.id));
  $('img', sheet).src = picUrl(new Blob([p.data], { type: 'image/jpeg' }));
  $('[data-do=ok]', sheet).onclick = () => sheet.close();
  $('[data-do=del]', sheet).onclick = async () => {
    if (!confirm('Delete this photo?')) return;
    await tx('photos', 'readwrite', s => { s.delete(p.id); });
    n.photos = n.photos.filter(x => x !== p.id); touch(); sheet.close();
  };
}
// Tapping a stretch: change its class, split it where it was tapped, or remove it.
function stretchSheet(i, pi) {
  const s = H.segs[i], info = stretches(H).find(x => x.i === i); if (!s || !info) return;
  const mid = pi > 0 && pi < s.pts.length - 1, live = recording() && i === H.segs.length - 1;
  openSheet(`<h2>Mile ${miles(info.from)} to ${miles(info.to)}</h2><p class="muted small">${miles(info.len)} mi, ${esc(info.cat.name)}</p>
    <div class="catgrid${playing(H) ? ' five' : ''}">${H.cats.filter(c => !c.gone || c.id === s.cat).map(c => catButton(c, c.id === s.cat)).join('')}</div>
    ${playing(H) ? whyHtml(s) : ''}
    <div class="row">${mid ? '<button class="btn" data-do="split">Split where I tapped</button>' : ''}${live ? '' : '<button class="btn danger" data-do="del">Remove stretch</button>'}</div>
    ${mid || pi != null ? '' : '<p class="small muted" style="margin-top:12px">To split it, tap the line on the map where the trail changes.</p>'}
    <button class="btn primary wide" data-do="ok" style="margin-top:10px">Done</button>`);
  const after = () => { touch(); drawTrack(); if (recording()) drawPanel(); else drawReport(); };
  $$('[data-cat]', sheet).forEach(b => { b.onclick = () => {
    s.cat = b.dataset.cat; after(); if (!playing(H)) return sheet.close();
    $$('[data-cat]', sheet).forEach(r => r.setAttribute('aria-pressed', String(r === b)));
  }; });
  if (playing(H)) { wireWhy(s, after); sheetClosed = after; }
  $('[data-do=ok]', sheet).onclick = () => sheet.close();
  const sp = $('[data-do=split]', sheet), del = $('[data-do=del]', sheet);
  if (sp) sp.onclick = () => { if (splitSeg(H, i, pi)) { after(); sheet.close(); stretchSheet(i + 1); toast('Split. Pick the class for the second part.'); } };
  if (del) del.onclick = () => { if (!confirm('Remove this stretch from the track? Notes stay.')) return; dropSeg(H, i); if (!H.segs.length) H.segs = [{ cat: H.cats[0].id, gap: false, pts: [] }]; after(); sheet.close(); };
}

// ---------------------------------------------------------------- screens
async function showHome() {
  H = null; stopGps(); endMapTap();
  const hikes = (await allHikes()).sort((a, b) => b.created - a.created);
  view('home');
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  const touchy = matchMedia('(pointer: coarse)').matches;
  $('#home .col').innerHTML = `<div class="bar"><h1>Trail Reports</h1><button class="btn" id="h-set">Settings</button></div>
    ${touchy && !standalone ? `<p class="hint">Before your first hike, add this page to your home screen (Share or the browser menu, then Add to Home Screen) and open it from there. It then opens without a signal, and the phone is less likely to clear it. Reports made in the browser don’t move over.</p>` : ''}
    <div class="seg2" role="group" aria-label="Mode"><button type="button" data-mode="work" aria-pressed="${cfg.mode !== 'play'}">Work</button><button type="button" data-mode="play" aria-pressed="${cfg.mode === 'play'}">Play</button></div>
    <p class="small muted" id="h-mode"></p>
    <label class="field"><span>Hike name</span><input type="text" id="h-name" list="h-names" autocomplete="off" placeholder="Nugget Creek"></label>
    <datalist id="h-names">${[...new Set(hikes.map(h => h.name))].map(n => `<option value="${esc(n)}">`).join('')}</datalist>
    <button class="btn hot wide" id="h-start">Start recording</button>
    <h2>Reports</h2>${hikes.length ? `<ul class="list">${hikes.map(h => `<li><button class="item" data-id="${esc(h.id)}"><span class="grow">${esc(h.name)}<br><span class="small muted">${playing(h) ? 'Play' : 'Work'}, ${day(h.created)}${cfg.drive ? (inDrive(h) ? ', in Drive' : ', waiting for Drive') : ''}</span></span><span class="num">${h.ended ? playing(h) ? `${scoreHike(h).score.toFixed(1)}, ` : '' : ''}${h.ended ? `${miles(totalLen(h))} mi` : 'Recording'}</span></button></li>`).join('')}</ul>` : '<p class="muted">Your reports will be listed here.</p>'}
    ${standalone ? '' : '<p style="margin-top:28px"><a href="../">Back to Shidner</a></p>'}`;
  const modes = () => { $('#h-mode').textContent = cfg.mode === 'play' ? 'A trail guide for other hikers: graded sections, sights and a difficulty score.' : 'A trail condition report: what shape it’s in and what needs fixing.'; $$('[data-mode]', $('#home')).forEach(b => b.setAttribute('aria-pressed', String(b.dataset.mode === cfg.mode))); };
  $$('[data-mode]', $('#home')).forEach(b => { b.onclick = () => { cfg.mode = b.dataset.mode; saveCfg(); modes(); }; }); modes();
  $('#h-set').onclick = showSettings;
  const go = async () => {
    const name = $('#h-name').value.replace(/\s+/g, ' ').trim();
    if (!name) { $('#h-name').focus(); return toast('Give the hike a name first.'); }
    const play = cfg.mode === 'play', cats = clone(play ? GRADES.map(({ under, ...g }) => g) : cfg.cats);
    const h = { id: uid(), mode: play ? 'play' : 'work', name, created: Date.now(), ended: null, by: cfg.by, summary: '', cats, segs: [{ cat: cats[0].id, gap: false, pts: [] }], notes: [], rev: 1, sent: 0 };
    await save(h); navigator.storage?.persist?.().catch(() => {});
    cfg.active = h.id; cfg.paused = false; saveCfg(); follow = true; showHike(h.id);
  };
  $('#h-start').onclick = go; $('#h-name').onkeydown = e => { if (e.key === 'Enter') go(); };
  $$('[data-id]', $('#home')).forEach(b => { b.onclick = () => showHike(b.dataset.id); });
}
async function showHike(id) {
  H = (H?.id === id && H) || await getHike(id);
  if (!H) { cfg.active = null; saveCfg(); return showHome(); }
  const live = recording();
  $('#hike').dataset.mode = live ? 'live' : 'report'; $('#panel').hidden = !live; $('#gear').hidden = !live; $('#report').hidden = live;
  view('hike'); ensureMap(); endMapTap(); drawTrack(); drawPins(); gpsLabel();
  if (live) {
    follow = true; drawPanel(); const p = lastPt(H); if (p) map.setView([p[0], p[1]], 15);
    startGps(); keepAwake();
  } else { me?.remove(); fitTrack(); $('#report').scrollTop = 0; drawReport(); }
}
function drawReport() {
  const el = $('#report'), top = el.scrollTop, list = stretches(H), total = totalLen(H), notes = sortedNotes(H), play = playing(H);
  el.innerHTML = `<div class="bar" style="margin-bottom:4px"><button class="btn link" id="r-back">All reports</button><button class="btn link" id="r-name">Rename</button></div>
    <h1 style="overflow-wrap:anywhere">${esc(H.name)}</h1><p class="muted small" style="margin-top:6px">${esc(longDay(H.created))}</p>
    <div class="row"><button class="btn hot" id="r-pdf">Export PDF</button><button class="btn" id="r-drive">${cfg.drive ? 'Save to Drive' : 'Connect Drive'}</button></div><p class="small muted" id="r-sync" style="margin-top:8px"></p>
    ${play ? `<div class="score"><b id="sc-n"></b><span id="sc-b"></span></div>
      <label class="check"><input type="checkbox" id="sc-one"${H.oneway ? ' checked' : ''}><span>Out and back, and I recorded one way</span></label>
      <div class="nums">${[['mi', 'Distance, miles'], ['ft', 'Elevation, feet'], ['tech', 'Technicality'], ['exp', 'Exposure']].map(([k, n]) => `<label for="sc-${k}">${n}</label><input id="sc-${k}" data-k="${k}" inputmode="decimal" autocomplete="off" value="${esc(H.over?.[k] ?? '')}"><output id="so-${k}"></output>`).join('')}</div><p class="small muted" id="sc-why"></p>` : ''}
    <h2>${miles(total)} miles${play ? ' recorded' : ''}</h2><div class="strip" aria-hidden="true">${list.map(s => `<i style="width:${s.len / total * 100}%;background:${esc(s.cat.color)}"></i>`).join('')}</div>
    <ul class="list">${byClass(H).map(r => `<li class="item" style="display:flex;gap:12px;align-items:center;padding:8px 2px"><span class="chip" style="background:${esc(r.cat.color)}"></span><span class="grow">${esc(r.cat.name)}</span><span>${miles(r.len)} mi, ${Math.round(r.share * 100)}%</span></li>`).join('')}</ul>
    ${play ? `<h2>Write-up</h2><label class="field"><span>Tagline, a sentence or two for the first page</span><textarea id="r-tag" maxlength="260">${esc(H.tagline)}</textarea></label><label class="field"><span>Full write-up</span>` : '<h2>Summary</h2><label class="field"><span>Goes on the first page of the PDF</span>'}<textarea id="r-sum">${esc(H.summary)}</textarea></label>
    <label class="field"><span>Report by</span><input type="text" id="r-by" value="${esc(H.by)}"></label>
    <h2>${play ? 'Stops and photos' : 'Notes and photos'}</h2>${notes.length ? `<ul class="list">${notes.map((n, i) => { const w = atTime(H, n.at), c = catOf(H, w.cat); return `<li><button class="item" data-note="${esc(n.id)}"><span class="badge" style="background:${esc(c.color)};color:${inkOn(c.color)}">${i + 1}</span><span class="grow">${play && (n.name || n.kind) ? `${esc([n.name, n.kind].filter(Boolean).join(', '))}<br>` : ''}${esc(n.text.slice(0, 120)) || (play && (n.name || n.kind)) ? esc(n.text.slice(0, 120)) : '<span class="muted">No text</span>'}<br><span class="small muted">Mile ${miles(w.m)}${n.photos.length ? `, ${n.photos.length} photo${n.photos.length > 1 ? 's' : ''}` : ''}</span></span></button></li>`; }).join('')}</ul>` : `<p class="muted">${play ? 'No stops yet.' : 'No notes yet.'}</p>`}
    <button class="btn" id="r-add" style="margin-top:12px">${play ? 'Add a stop' : 'Add a note'}</button>
    <h2>${play ? 'Sections' : 'Stretches'}</h2><p class="small muted">${play ? 'Tap one to change its grade or say why.' : 'Tap one to change its class.'} Tap the line on the map to split it.</p>
    <ul class="list">${list.map(s => `<li><button class="item" data-seg="${s.i}"><span class="chip" style="background:${esc(s.cat.color)}"></span><span class="grow">${esc(s.cat.name)}<br><span class="small muted">Mile ${miles(s.from)} to ${miles(s.to)}${play ? esc([whyText(s.seg), s.seg.note].filter(Boolean).map(t => `. ${t}`).join('')) || '. No reasons yet' : ''}</span></span><span class="num">${miles(s.len)} mi</span></button></li>`).join('')}</ul>
    <h2>More</h2><div class="row"><button class="btn" id="r-gpx">Export GPX</button><button class="btn" id="r-more">Keep recording</button><button class="btn danger" id="r-del">Delete report</button></div>`;
  el.scrollTop = top; syncLabel();
  if (play) {
    const show = () => {
      const s = scoreHike(H); $('#sc-n').textContent = s.score.toFixed(1); $('#sc-n').style.background = s.band.color; $('#sc-b').textContent = `${s.band.name} difficulty`;
      for (const [k, v] of [['mi', s.d], ['ft', s.e], ['tech', s.tech], ['exp', s.exp]]) { $(`#so-${k}`).textContent = (+v).toFixed(1); $(`#sc-${k}`).placeholder = s.auto[k]; }
      $('#sc-why').textContent = `${s.noElev ? 'The phone gave no altitude, so type the elevation. ' : ''}${s.techWhy ? `Technicality: ${s.techWhy}. ` : ''}${s.fallWhy ? `Exposure: ${s.fallWhy}. ` : ''}Gray numbers come from the recording and your sections; type over one to change it.`;
    };
    show();
    const changed = () => { H.rev++; saveSoon(); syncSoon(20000); show(); };
    $('#sc-one').onchange = e => { H.oneway = e.target.checked; changed(); };
    $$('[data-k]', el).forEach(i => { i.oninput = () => { const t = i.value.replace(/,/g, '').trim(), v = Number(t); H.over = { ...H.over }; if (t && isFinite(v) && v >= 0) H.over[i.dataset.k] = v; else delete H.over[i.dataset.k]; changed(); }; });
    $('#r-tag').oninput = e => { H.tagline = e.target.value; H.rev++; saveSoon(); syncSoon(20000); };
  }
  $('#r-back').onclick = async () => { if (saveTimer) await save(); showHome(); };
  $('#r-name').onclick = () => { const v = prompt('Hike name', H.name)?.replace(/\s+/g, ' ').trim(); if (v && v !== H.name) { H.name = v; touch(); drawReport(); } };
  $('#r-sum').oninput = e => { H.summary = e.target.value; H.rev++; saveSoon(); syncSoon(20000); };
  $('#r-by').oninput = e => { H.by = e.target.value; H.rev++; cfg.by = H.by; saveCfg(); saveSoon(); syncSoon(20000); };
  $$('[data-note]', el).forEach(b => { b.onclick = () => noteSheet(b.dataset.note); });
  $$('[data-seg]', el).forEach(b => { b.onclick = () => stretchSheet(+b.dataset.seg); });
  $('#r-add').onclick = () => { const n = newNote(); H.notes.push(n); save(); noteSheet(n.id, true); };
  $('#r-pdf').onclick = exportPdf;
  $('#r-drive').onclick = async () => { if (!cfg.drive) return showSettings(); if (saveTimer) await save(); sync(true); };
  $('#r-gpx').onclick = () => offer([new File([gpx(H)], `${day(H.created)} ${fileSafe(H.name)}.gpx`, { type: 'application/gpx+xml' })]);
  $('#r-more').onclick = async () => {
    if (cfg.active) return toast('Finish the other recording first.');
    H.ended = null; cfg.active = H.id; cfg.paused = true; saveCfg(); await save(); showHike(H.id); toast('Tap Resume when you’re back on the trail.');
  };
  $('#r-del').onclick = async () => {
    if (!confirm(`Delete “${H.name}” and its photos from this phone? Copies in Drive stay.`)) return;
    const id = H.id; clearTimeout(saveTimer); saveTimer = null; H = null;
    for (const p of (await hikePhotos(id)).keys()) await tx('photos', 'readwrite', s => { s.delete(p); });
    await tx('hikes', 'readwrite', s => { s.delete(id); }); showHome();
  };
}

// ---------------------------------------------------------------- export
const pdfName = h => `${day(h.created)} ${fileSafe(h.name)} ${playing(h) ? 'trail guide' : 'report'}.pdf`;
function download(f) { const a = document.createElement('a'); a.href = URL.createObjectURL(f); a.download = f.name; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 60000); }
// Home-screen apps on iPhone can't download, so phones get the share sheet (Save to Files, Mail, Messages).
async function offer(files) {
  if (matchMedia('(pointer: coarse)').matches && navigator.canShare?.({ files })) {
    try { await navigator.share({ files }); return; } catch (e) { if (e.name === 'AbortError') return; if (e.name === 'NotAllowedError') return offerAgain(files); }
  }
  files.forEach(download);
}
// Sharing has to follow a tap closely; a long PDF build can use that up, so ask for one more.
function offerAgain(files) {
  openSheet(`<h2>Ready</h2><p>${esc(files[0].name)}</p><button class="btn hot wide">Share or save</button>`);
  $('button', sheet).onclick = () => { navigator.share({ files }).catch(e => { if (e.name !== 'AbortError') files.forEach(download); }); sheet.close(); };
}
async function exportPdf() {
  const b = $('#r-pdf'), h = H; b.disabled = true; b.textContent = 'Making PDF';
  try {
    if (saveTimer) await save();
    const { blob, map: m } = await makePdf(h, await hikePhotos(h.id));
    if (m !== 'all') toast(m === 'none' ? 'No signal or saved map, so the map has no topo background.' : 'Part of the topo background is missing.', 6000);
    await offer([new File([blob], pdfName(h), { type: 'application/pdf' })]);
  } catch (e) { console.error(e); toast(`The PDF couldn’t be made: ${e.message}`, 7000); }
  b.disabled = false; b.textContent = 'Export PDF';
}

// ---------------------------------------------------------------- Google Drive
// Photos go up as soon as there's a signal. Notes, track and PDF go up when the hike is finished, and again after edits.
// An uploaded photo remembers the folder name it went to, so renaming the hike sends everything to the new folder.
let syncing = false, syncTimer, syncNote = '';
const inDrive = h => !!h.ended && h.sent === h.rev && h.sentTo === cfg.drive;
function syncSoon(ms) { if (!cfg.drive) return; clearTimeout(syncTimer); syncTimer = setTimeout(() => sync(), ms); }
async function callDrive(body, link = cfg.drive) {
  // text/plain keeps this a simple request; Apps Script can't answer a CORS preflight.
  const res = await fetch(link, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify(body) });
  const out = await res.json();
  if (!out.ok) throw new Error(out.error === 'denied' ? 'the key in the Drive link is wrong' : out.error || 'Drive refused it');
  return out;
}
const b64 = blob => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result.slice(r.result.indexOf(',') + 1)); r.onerror = () => no(r.error); r.readAsDataURL(blob); });
function syncLabel(text) {
  if (text != null) syncNote = text;
  const el = $('#r-sync'); if (!el || !H) return;
  el.textContent = !cfg.drive ? 'Saved on this phone only.' : syncNote || (inDrive(H) ? 'Saved to Drive.' : 'Not in Drive yet.');
}
async function sync(loud) {
  if (!cfg.drive || syncing) { if (loud && syncing) toast('Already saving to Drive.'); return; }
  syncing = true;
  const link = cfg.drive; let again = false, sent = 0;
  try {
    for (const row of await allHikes()) {
      const h = H?.id === row.id ? H : row;
      const folder = fileSafe(h.name), where = `${link}|${folder}`, photos = await hikePhotos(h.id);
      const used = new Set(h.notes.flatMap(n => n.photos)), todo = [...photos.values()].filter(p => used.has(p.id) && p.sent !== where);
      if (!todo.length && (!h.ended || inDrive(h))) continue;
      for (const [i, p] of todo.entries()) {
        syncLabel(`Saving photo ${i + 1} of ${todo.length} to Drive`);
        await callDrive({ folder, name: photoName(p), id: p.id, mime: 'image/jpeg', data: await b64(p.blob) }, link); sent++;
        const now = await getPhoto(p.id); if (now) await putPhoto({ ...now, sent: where });
      }
      if (!h.ended) continue;
      const rev = h.rev, stem = `${day(h.created)} ${folder}`;
      syncLabel('Saving the report to Drive');
      await callDrive({ folder, name: `${stem} notes.txt`, id: `${h.id}-notes`, mime: 'text/plain', replace: true, data: await b64(new Blob([textFor(h, photos)])) }, link);
      await callDrive({ folder, name: `${stem} track.gpx`, id: `${h.id}-track`, mime: 'application/gpx+xml', replace: true, data: await b64(new Blob([gpx(h)])) }, link);
      await callDrive({ folder, name: pdfName(h), id: `${h.id}-pdf`, mime: 'application/pdf', replace: true, data: await b64((await makePdf(h, photos)).blob) }, link); sent++;
      const live = H?.id === h.id ? H : await getHike(h.id);
      if (live) { live.sent = rev; live.sentTo = link; await save(live); if (live.rev !== rev) again = true; }
    }
    syncLabel(''); if (loud) toast(sent ? 'Saved to Drive.' : 'Drive is already up to date.');
  } catch (e) {
    console.error('Drive:', e);
    const why = e instanceof TypeError ? 'no signal' : e.message;
    syncLabel(`Not in Drive yet: ${why}. It tries again when you open the app.`); if (loud) toast(`Not saved to Drive: ${why}.`, 6000);
  } finally { syncing = false; }
  if (again) syncSoon(20000);
}
window.addEventListener('online', () => syncSoon(2000));

// ---------------------------------------------------------------- settings
function showSettings() {
  const back = H?.id; view('settings');
  const el = $('#settings .col');
  el.innerHTML = `<div class="bar"><h1>Settings</h1><button class="btn" id="s-back">Done</button></div>
    <h2>Trail classes for work mode</h2><p class="small muted">Changes apply to new hikes and the one you’re recording. Finished reports keep the classes they were made with.</p>
    <div id="s-cats"></div><div class="row" style="margin-top:12px"><button class="btn" id="s-add">Add a class</button><button class="btn" id="s-reset">Back to the 8 defaults</button></div>
    <h2>Google Drive</h2><p class="small muted">Photos, notes, track and PDF go to Trail Reports / hike name. Paste the link from your Google script.</p>
    <label class="field"><span>Drive link</span><input type="url" id="s-drive" autocomplete="off" spellcheck="false" placeholder="https://script.google.com/macros/s/…/exec?key=…" value="${esc(cfg.drive)}"></label>
    <div class="row"><button class="btn" id="s-test">Save and test</button></div><p class="small" id="s-msg" role="status" style="margin-top:8px"></p>
    <h2>Map without a signal</h2><p class="small muted">While you have a signal, save the topo map for where you’re going.</p><button class="btn" id="s-map"${cfg.active ? ' disabled' : ''}>${cfg.active ? 'Finish recording first' : 'Save a map area'}</button>
    <h2>Your name</h2><label class="field"><span>Shown on reports</span><input type="text" id="s-by" value="${esc(cfg.by)}"></label>`;
  const store = async () => {
    saveCfg();
    const id = cfg.active, h = id && (H?.id === id ? H : await getHike(id)); if (!h || playing(h)) return;
    // Removed classes stay in the hike being recorded while something still uses them.
    const used = new Set(h.segs.map(s => s.cat));
    h.cats = [...clone(cfg.cats), ...h.cats.filter(c => used.has(c.id) && !cfg.cats.some(k => k.id === c.id)).map(c => ({ ...c, gone: true }))];
    await save(h);
  };
  const rows = () => {
    $('#s-cats').innerHTML = cfg.cats.map((c, i) => `<div class="editcat" data-i="${i}"><input type="color" value="${esc(c.color)}" aria-label="Color for ${esc(c.name)}"><input type="text" class="name" maxlength="24" value="${esc(c.name)}" aria-label="Name"><button class="btn danger" style="padding:0" aria-label="Remove ${esc(c.name)}">×</button><input type="text" class="desc" maxlength="90" value="${esc(c.desc)}" aria-label="Description"></div>`).join('');
    $$('.editcat', el).forEach(r => {
      const c = cfg.cats[+r.dataset.i];
      $('[type=color]', r).oninput = e => { c.color = e.target.value; store(); };
      $('.name', r).onchange = e => { c.name = e.target.value.trim() || c.name; e.target.value = c.name; store(); };
      $('.desc', r).onchange = e => { c.desc = e.target.value.trim(); store(); };
      $('button', r).onclick = () => { if (cfg.cats.length < 2) return toast('Keep at least one class.'); if (!confirm(`Remove “${c.name}”?`)) return; cfg.cats.splice(+r.dataset.i, 1); store(); rows(); };
    });
    $('#s-add').disabled = cfg.cats.length >= 12;
  };
  rows();
  $('#s-add').onclick = () => { cfg.cats.push({ id: uid(), color: '#12b5b0', name: 'New class', desc: '' }); store(); rows(); const n = $$('.editcat .name', el).at(-1); n.focus(); n.select(); };
  $('#s-reset').onclick = () => { if (confirm('Replace your classes with the 8 defaults?')) { cfg.cats = clone(DEFAULT_CATS); store(); rows(); } };
  $('#s-by').oninput = e => { cfg.by = e.target.value.trim(); saveCfg(); };
  $('#s-test').onclick = async () => {
    const link = $('#s-drive').value.trim(), msg = $('#s-msg');
    if (!link) { cfg.drive = ''; saveCfg(); msg.textContent = 'Drive is off.'; return; }
    if (!/^https:\/\/script\.google\.com\/\S+\/exec\?key=[^&\s]+$/.test(link)) { msg.textContent = 'The link should look like https://script.google.com/…/exec?key=…'; return; }
    cfg.drive = link; saveCfg(); msg.textContent = 'Checking';
    try {
      const out = await callDrive({ action: 'check' });
      msg.textContent = 'Connected. ';
      if (/^https:\/\/drive\.google\.com\//.test(out.url)) { const a = document.createElement('a'); a.href = out.url; a.target = '_blank'; a.rel = 'noopener'; a.textContent = 'Open the folder'; msg.append(a); }
      syncSoon(500);
    } catch (e) { msg.textContent = `Saved, but not working: ${e instanceof TypeError ? 'can’t reach Google. Check your signal, and that the script’s access is set to Anyone' : e.message}.`; }
  };
  $('#s-map').onclick = mapArea;
  $('#s-back').onclick = () => (cfg.active ? showHike(cfg.active) : back ? showHike(back) : showHome());
}

// Saves topo tiles for the area in view, down to the closest zoom.
function mapArea() {
  view('hike'); H = null; stopGps(); ensureMap(); trackLayer.clearLayers(); pinLayer.clearLayers(); me?.remove();
  $('#panel').hidden = $('#report').hidden = true; $('#gps').hidden = $('#gear').hidden = $('#locate').hidden = true;
  const m = $('#mapmsg'); m.hidden = false;
  m.innerHTML = '<span id="a-size"></span><span class="row" style="flex-wrap:nowrap"><button class="btn primary" id="a-save">Save</button><button class="btn" id="a-done">Done</button></span>';
  const LIMIT = 1500;
  const tiles = () => {
    const b = map.getBounds(), out = [];
    for (let z = Math.max(8, Math.min(16, Math.floor(map.getZoom())) - 2); z <= 16; z++) {
      const a = map.project(b.getNorthWest(), z).divideBy(256).floor(), c = map.project(b.getSouthEast(), z).divideBy(256).floor();
      if ((c.x - a.x + 1) * (c.y - a.y + 1) + out.length > LIMIT) return null;
      for (let x = a.x; x <= c.x; x++) for (let y = a.y; y <= c.y; y++) out.push(tileUrl(z, x, y));
    }
    return out;
  };
  let busy = false;
  const size = () => { if (busy) return; const t = tiles(); $('#a-size').textContent = t ? `This view: ${t.length} map squares` : 'Zoom in to your trail'; $('#a-save').disabled = !t; };
  const quit = () => { busy = false; map.off('moveend', size); endMapTap(); showSettings(); };
  map.on('moveend', size); size();
  $('#a-done').onclick = quit;
  $('#a-save').onclick = async () => {
    const list = tiles(); if (!list) return;
    busy = true; $('#a-save').disabled = true;
    const c = await caches.open('trail-tiles'); let done = 0, bad = 0;
    const work = async () => {
      while (list.length && busy) {
        const u = list.pop();
        try { if (!await c.match(u)) { const r = await fetch(u); if (!r.ok) throw 0; await c.put(u, r); } } catch { bad++; }
        done++; if (busy) $('#a-size').textContent = `Saved ${done - bad} of ${done + list.length}`;
      }
    };
    await Promise.all(Array.from({ length: 6 }, work));
    if (!busy) return;
    busy = false; navigator.storage?.persist?.().catch(() => {});
    $('#a-size').textContent = bad ? `${bad} squares didn’t load. Save again to retry.` : 'Map saved on this phone.'; $('#a-save').disabled = false;
  };
}

// ---------------------------------------------------------------- start
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(e => console.warn('Offline copy not saved:', e));
(async () => {
  try {
    if (cfg.active) {
      const h = await getHike(cfg.active), p = h && lastPt(h);
      // Reopened long after the last reading: wait for Resume rather than recording the drive home.
      const seen = Math.max(h?.seen || 0, p?.[2] || 0);
      if (p && Date.now() - seen > LONG_GAP && !cfg.paused) { cfg.paused = true; saveCfg(); toast(`Recording stopped at ${clock(seen)}. Tap Resume or Finish.`, 7000); }
      await showHike(cfg.active);
    } else await showHome();
  } catch (e) { console.error(e); view('home'); $('#home .col').textContent = 'Trail Reports can’t open its storage here. Private browsing blocks it; try a normal window.'; }
  syncSoon(3000);
})();
