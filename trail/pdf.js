// Trail Reports: the PDF. Page 1 is the summary and a small map, then the trail log, then notes with pictures.
import { MI, miles, totalLen, guessedLen, byClass, stretches, sortedNotes, atTime, catOf, coords, clock, longDay, inkOn } from './core.js';

export const TILES = 'https://basemap.nationalmap.gov/arcgis/rest/services/USGSTopo/MapServer/tile/{z}/{y}/{x}';
export const tileUrl = (z, x, y) => TILES.replace('{z}', z).replace('{x}', x).replace('{y}', y);

let lib;
export function loadLib() {
  return lib ||= new Promise((ok, no) => {
    const s = document.createElement('script');
    s.src = 'vendor/jspdf.umd.min.js';
    s.onload = () => ok(window.jspdf.jsPDF);
    s.onerror = () => { lib = null; s.remove(); no(new Error('The PDF tool didn’t load')); };
    document.head.append(s);
  });
}

const world = (lat, lng) => {          // 0..1 across the web map
  const s = Math.sin(lat * Math.PI / 180);
  return [(lng + 180) / 360, .5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)];
};
async function tile(z, x, y, until) {
  const url = tileUrl(z, x, y);
  const hit = await caches?.match(url).catch(() => null);
  const res = hit || await fetch(url, { signal: AbortSignal.timeout(Math.max(1, until - Date.now())) });
  if (!res.ok) throw new Error('tile');
  return createImageBitmap(await res.blob());
}

// Draws the track on a topo background. Without a signal or a saved map the background stays plain.
export async function mapImage(h, W, H, { wash = .25 } = {}) {
  const pts = h.segs.flatMap(s => s.pts);
  const notes = sortedNotes(h);
  const all = [...pts, ...notes.filter(n => n.lat != null).map(n => [n.lat, n.lng])];
  if (!all.length) return null;
  const xy = all.map(p => world(p[0], p[1]));
  const x0 = Math.min(...xy.map(p => p[0])), x1 = Math.max(...xy.map(p => p[0]));
  const y0 = Math.min(...xy.map(p => p[1])), y1 = Math.max(...xy.map(p => p[1]));
  const pad = 70, fit = Math.min((W - 2 * pad) / Math.max(x1 - x0, 1e-9), (H - 2 * pad) / Math.max(y1 - y0, 1e-9));
  const zoom = Math.min(16.4, Math.log2(fit / 256)), size = 256 * 2 ** zoom;
  const left = (x0 + x1) / 2 * size - W / 2, top = (y0 + y1) / 2 * size - H / 2;
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const g = c.getContext('2d');
  g.fillStyle = '#f1eee6'; g.fillRect(0, 0, W, H);

  const z = Math.max(0, Math.min(16, Math.round(zoom))), side = size / 2 ** z, until = Date.now() + 12000, jobs = [];
  for (let tx = Math.floor(left / side); tx * side < left + W; tx++) {
    for (let ty = Math.max(0, Math.floor(top / side)); ty * side < top + H && ty < 2 ** z; ty++) {
      jobs.push(tile(z, ((tx % 2 ** z) + 2 ** z) % 2 ** z, ty, until).then(img => g.drawImage(img, tx * side - left, ty * side - top, side + .6, side + .6)));
    }
  }
  const drawn = (await Promise.allSettled(jobs)).filter(r => r.status === 'fulfilled').length;
  if (drawn && wash) { g.fillStyle = `rgba(255,255,255,${wash})`; g.fillRect(0, 0, W, H); }

  const at = p => { const w = world(p[0], p[1]); return [w[0] * size - left, w[1] * size - top]; };
  g.lineJoin = g.lineCap = 'round';
  for (const pass of [0, 1]) for (const s of h.segs) {
    if (s.pts.length < 2) continue;
    g.beginPath(); s.pts.forEach((p, i) => g[i ? 'lineTo' : 'moveTo'](...at(p)));
    g.lineWidth = pass ? 8 : 14; g.strokeStyle = pass ? catOf(h, s.cat).color : '#fff'; g.stroke();
  }
  const dot = (p, r, fill, ink, text) => {
    const [x, y] = at(p);
    g.beginPath(); g.arc(x, y, r, 0, 7); g.fillStyle = fill; g.fill(); g.lineWidth = 3; g.strokeStyle = ink; g.stroke();
    g.fillStyle = ink; g.font = 'bold 17px Helvetica, Arial, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(text, x, y + 1);
  };
  notes.forEach((n, i) => { if (n.lat != null) dot([n.lat, n.lng], 14, '#fff', '#0d0d0d', String(i + 1)); });
  if (pts.length > 1) { dot(pts.at(-1), 15, '#0d0d0d', '#fff', 'E'); dot(pts[0], 15, '#0d0d0d', '#fff', 'S'); }

  // Scale bar
  const midLat = (all.reduce((a, p) => a + p[0], 0) / all.length) * Math.PI / 180;
  const perPx = 40075016.686 * Math.cos(midLat) / size;
  const pick = [.05, .1, .25, .5, 1, 2, 5, 10, 20].filter(m => m * MI / perPx < W / 3).at(-1) || .05, bar = pick * MI / perPx;
  g.fillStyle = 'rgba(255,255,255,.85)'; g.fillRect(14, H - 48, bar + 24, 36);
  g.fillStyle = '#0d0d0d'; g.fillRect(26, H - 24, bar, 4); g.textAlign = 'left'; g.font = '17px Helvetica, Arial, sans-serif'; g.fillText(`${pick} mi`, 26, H - 36);
  return { data: c.toDataURL('image/jpeg', .85), drawn: drawn === jobs.length ? 'all' : drawn ? 'some' : 'none' };
}

export async function shrink(blob, max = 1300) {
  const img = await createImageBitmap(blob), k = Math.min(1, max / Math.max(img.width, img.height));
  const c = document.createElement('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height); img.close?.();
  return { data: c.toDataURL('image/jpeg', .78), w: c.width, h: c.height };
}

// The built-in PDF fonts only know Western European letters.
export const plain = s => String(s ?? '').normalize('NFC').replace(/\t/g, '  ').replace(/[\u2192\u2794]/g, '->').replace(/\u2212/g, '-').replace(/[\u202f\u2009\u00a0]/g, ' ')
  .replace(/[^\n\x20-\x7e\xa1-\xff\u2013\u2014\u2018\u2019\u201c\u201d\u2022\u2026\u20ac\u2122\u0152\u0153\u0160\u0161\u017d\u017e\u0178]/gu, '').trim();

// photos: Map of id -> { blob }
export async function buildPdf(h, photos) {
  const JsPDF = await loadLib();
  const doc = new JsPDF({ unit: 'pt', format: 'letter', compress: true });
  const L = 48, R = 564, W = R - L, BOTTOM = 738;
  let y = 54;
  const font = (size, style = 'normal', color = '#0d0d0d') => { doc.setFont('helvetica', style); doc.setFontSize(size); doc.setTextColor(color); };
  const need = n => { if (y + n > BOTTOM) { doc.addPage(); y = 54; return true; } return false; };
  const para = (text, size = 10.5, x = L, w = W) => {
    font(size);
    for (const line of doc.splitTextToSize(plain(text), w)) { need(size * 1.4); font(size); doc.text(line, x, y + size); y += size * 1.4; }
  };
  const swatch = (color, x, top, s = 10) => { doc.setFillColor(color); doc.setDrawColor('#0d0d0d'); doc.setLineWidth(.5); doc.rect(x, top, s, s, 'FD'); };
  const fitText = (s, w) => { s = plain(s); if (doc.getTextWidth(s) <= w) return s; while (s && doc.getTextWidth(s + '…') > w) s = s.slice(0, -1); return s.trimEnd() + '…'; };
  const heading = s => { font(14, 'bold'); doc.text(s, L, y + 14); y += 26; };

  const total = totalLen(h), rows = byClass(h), list = stretches(h), notes = sortedNotes(h);
  const pics = notes.reduce((a, n) => a + n.photos.filter(id => photos.has(id)).length, 0);

  // ---- page 1
  font(24, 'bold');
  for (const line of doc.splitTextToSize(plain(h.name) || 'Trail report', W).slice(0, 2)) { doc.text(line, L, y + 20); y += 28; }
  font(10.5, 'normal', '#555555');
  doc.text(`Trail report  •  ${longDay(h.created)}${h.by ? `  •  ${plain(h.by)}` : ''}`, L, y + 10); y += 24;
  font(12, 'bold');
  doc.text(`${miles(total)} miles   •   ${notes.length} note${notes.length === 1 ? '' : 's'}   •   ${pics} photo${pics === 1 ? '' : 's'}`, L, y + 12); y += 24;

  if (rows.length) {
    let x = L;
    for (const s of list) { const w = W * s.len / total; doc.setFillColor(s.cat.color); doc.rect(x, y, w, 14, 'F'); x += w; }
    doc.setDrawColor('#0d0d0d'); doc.setLineWidth(.7); doc.rect(L, y, W, 14); y += 18;
    font(8, 'normal', '#555555'); doc.text('Start', L, y + 7); doc.text('End', R, y + 7, { align: 'right' }); y += 18;
    for (const r of rows) {
      swatch(r.cat.color, L, y + 2);
      font(10, 'bold'); doc.text(fitText(r.cat.name, 116), L + 18, y + 10.5);
      font(9.5, 'normal', '#555555'); doc.text(fitText(r.cat.desc, 262), L + 142, y + 10.5);
      font(10); doc.text(`${miles(r.len)} mi`, L + 466, y + 10.5, { align: 'right' }); doc.text(`${Math.round(r.share * 100)}%`, R, y + 10.5, { align: 'right' });
      y += 17;
    }
    y += 8;
  } else para('No track was recorded.');

  font(10.5);
  const summary = plain(h.summary), lines = summary ? doc.splitTextToSize(summary, W).length * 14.7 : 0;
  const onFirst = lines && y + lines + 30 + 230 < BOTTOM;
  if (onFirst) { para(summary); y += 10; }
  const mh = Math.min(330, BOTTOM - y - 16);
  let map = null;
  if (mh > 120) {
    map = await mapImage(h, 1100, Math.round(1100 * mh / W));
    if (map) {
      doc.addImage(map.data, 'JPEG', L, y, W, mh); doc.setDrawColor('#0d0d0d'); doc.setLineWidth(.7); doc.rect(L, y, W, mh); y += mh + 4;
      font(8, 'normal', '#555555');
      doc.text(`S start, E end, numbers are the notes that follow. North is up.  ${map.drawn === 'none' ? 'Topo background not available offline.' : 'Base map: USGS The National Map.'}`, L, y + 8);
    }
  }

  // ---- details
  if ((lines && !onFirst) || list.length || notes.length) { doc.addPage(); y = 54; }
  if (lines && !onFirst) { heading('Summary'); para(summary); y += 16; }
  if (list.length) {
    need(70); heading('Trail log');
    const head = () => {
      font(8.5, 'bold', '#555555');
      doc.text('Class', L + 18, y + 9); doc.text('From mile', L + 260, y + 9, { align: 'right' }); doc.text('To mile', L + 320, y + 9, { align: 'right' }); doc.text('Length', L + 386, y + 9, { align: 'right' }); doc.text('Starts at', R, y + 9, { align: 'right' });
      y += 14; doc.setDrawColor('#0d0d0d'); doc.setLineWidth(.7); doc.line(L, y, R, y); y += 4;
    };
    head();
    for (const s of list) {
      if (need(16)) head();
      swatch(s.cat.color, L, y + 1.5, 9); font(9.5);
      doc.text(fitText(s.cat.name, 170), L + 18, y + 9.5); doc.text(miles(s.from), L + 260, y + 9.5, { align: 'right' }); doc.text(miles(s.to), L + 320, y + 9.5, { align: 'right' });
      doc.text(`${miles(s.len)} mi`, L + 386, y + 9.5, { align: 'right' }); doc.text(coords(s.start), R, y + 9.5, { align: 'right' });
      y += 16;
    }
    const guess = guessedLen(h);
    if (guess > 30) { y += 4; font(8.5, 'normal', '#555555'); need(12); doc.text(`Includes ${miles(guess)} mi drawn as straight lines where GPS was off.`, L, y + 8); y += 14; }
    y += 18;
  }
  if (notes.length) {
    need(120); heading('Notes and photos');
    for (const [i, n] of notes.entries()) {
      const w = atTime(h, n.at), cat = catOf(h, w.cat);
      const imgs = [];
      for (const id of n.photos) { const p = photos.get(id); if (p) try { imgs.push(await shrink(p.blob)); } catch { imgs.push(null); } }
      const col = (W - 14) / 2, boxes = imgs.filter(Boolean).map(im => { const k = Math.min(col / im.w, 290 / im.h); return { ...im, pw: im.w * k, ph: im.h * k }; });
      font(10.5);
      const textH = n.text ? doc.splitTextToSize(plain(n.text), W - 26).length * 14.7 : 0;
      // Keep the heading with its text and first row of pictures when they fit on one page.
      need(Math.min(40 + Math.min(textH, 200) + (boxes.length ? Math.max(...boxes.slice(0, 2).map(b => b.ph)) + 8 : 0), BOTTOM - 54));
      doc.setFillColor(cat.color); doc.circle(L + 9, y + 9, 9, 'F');
      font(i > 98 ? 7.5 : 9.5, 'bold', inkOn(cat.color)); doc.text(String(i + 1), L + 9, y + 12.5, { align: 'center' });
      font(11, 'bold'); doc.text(fitText(`Mile ${miles(w.m)}  •  ${cat.name}`, W - 200), L + 26, y + 13);
      font(8.5, 'normal', '#555555'); doc.text(`${clock(n.t).replace(/\u202f/g, ' ')}${n.lat != null ? `  •  ${coords([n.lat, n.lng])}` : ''}`, R, y + 13, { align: 'right' });
      y += 24;
      if (n.text) { para(n.text, 10.5, L + 26, W - 26); y += 4; }
      for (let k = 0; k < boxes.length; k += 2) {
        const row = boxes.slice(k, k + 2), rh = Math.max(...row.map(b => b.ph));
        need(rh + 8);
        row.forEach((b, j) => doc.addImage(b.data, 'JPEG', L + j * (col + 14), y, b.pw, b.ph));
        y += rh + 10;
      }
      if (imgs.includes(null)) { font(9, 'italic', '#555555'); need(14); doc.text('A photo could not be read.', L + 26, y + 9); y += 14; }
      y += 14;
    }
  }
  const n = doc.getNumberOfPages();
  for (let i = 1; i <= n; i++) {
    doc.setPage(i); font(8, 'normal', '#555555');
    doc.text(fitText(`${h.name}  •  ${longDay(h.created)}`, W - 80), L, 764); doc.text(`Page ${i} of ${n}`, R, 764, { align: 'right' });
  }
  return { blob: doc.output('blob'), map: map?.drawn || 'none' };
}
