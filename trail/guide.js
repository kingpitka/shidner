// Trail Reports, play mode: the trail guide PDF, laid out like Matthew's own Trail Guides.
import { miles, sortedNotes, atTime, coords, stretches, byClass } from './core.js';
import { loadLib, mapImage, shrink, plain } from './pdf.js';
import { scoreHike, sectionsText } from './score.js';

export async function buildGuide(h, photos) {
  const JsPDF = await loadLib();
  const doc = new JsPDF({ unit: 'pt', format: 'letter', compress: true });
  const X0 = 28, X1 = 584, Y0 = 28, Y1 = 748, L = 58, R = 554, W = R - L, BOTTOM = Y1 - 22;
  let y = 0;
  const font = (size, style = 'normal', color = '#000000') => { doc.setFont('helvetica', style); doc.setFontSize(size); doc.setTextColor(color); };
  const frame = () => { doc.setDrawColor('#000000'); doc.setLineWidth(1.5); doc.rect(X0, Y0, X1 - X0, Y1 - Y0); };
  const page = () => { doc.addPage(); frame(); y = Y0 + 26; };
  const need = n => { if (y + n > BOTTOM) page(); };
  const split = (s, w, size, style = 'normal') => { font(size, style); return doc.splitTextToSize(plain(s), w); };
  const fit = (s, w) => { s = plain(s); if (doc.getTextWidth(s) <= w) return s; while (s && doc.getTextWidth(s + '…') > w) s = s.slice(0, -1); return s.trimEnd() + '…'; };
  // Text with a bold lead-in, wrapped as one paragraph. An empty line starts a new one.
  const prose = (lead, text, size = 11, x = L, w = W) => {
    plain(text).split(/\n\s*\n|\n/).filter(p => p.trim()).forEach((p, pi) => {
      font(size, 'bold'); const head = pi ? '' : lead, in0 = head ? doc.getTextWidth(head + ' ') : 0;
      font(size); let rest = p.trim(), first = true;
      while (rest) {
        const ind = first ? in0 : 0, line = doc.splitTextToSize(rest, w - ind)[0];
        need(size * 1.3);
        if (first && head) { font(size, 'bold'); doc.text(head, x, y + size); }
        font(size); doc.text(line, x + ind, y + size); y += size * 1.3;
        rest = rest.slice(line.length).trimStart(); first = false;
      }
      y += size * .9;
    });
  };
  const box = (x, top, s, fill, text, size) => {
    doc.setFillColor('#bdbdbd'); doc.rect(x + 2, top + 3, s, s, 'F');
    doc.setFillColor(fill); doc.rect(x, top, s, s, 'F');
    font(size); doc.text(text, x + s / 2, top + s / 2 + size * .36, { align: 'center' });
  };
  const s = scoreHike(h), notes = sortedNotes(h), sections = sectionsText(h);

  // ---- page 1: title band, score, tagline, map
  frame(); doc.setFillColor('#000000'); doc.rect(X0, Y0, X1 - X0, 72, 'F');
  let ts = 28; font(ts, 'normal', '#ffffff'); while (ts > 16 && doc.getTextWidth(plain(h.name)) > X1 - X0 - 20) font(--ts, 'normal', '#ffffff');
  doc.text(fit(h.name, X1 - X0 - 20), X0 + 8, Y0 + 36);
  box(54, 124, 80, s.band.color, s.score.toFixed(1), 46);
  font(12.5, 'normal', '#222222'); doc.text(`${s.band.name} Difficulty`, 94, 224, { align: 'center' });
  y = 130; const tx = 186, tw = X1 - 30 - tx;
  if (h.tagline?.trim()) {
    const lead = 'Tagline: '; font(12, 'bold'); const in0 = doc.getTextWidth(lead); doc.text(lead, tx, y + 11);
    font(12); let rest = plain(h.tagline).replace(/\s+/g, ' '), n = 0;
    while (rest && n < 4) { const line = doc.splitTextToSize(rest, tw - (n ? 0 : in0))[0]; doc.text(n === 3 && line.length < rest.length ? fit(rest, tw) : line, tx + (n ? 0 : in0), y + 11); rest = rest.slice(line.length).trimStart(); y += 16; n++; }
  }
  y = Math.max(y + 14, 198);
  const pair = (a, b, x) => { font(12, 'bold'); doc.text(a, x, y + 11); const w = doc.getTextWidth(a + ' '); font(12); doc.text(b, x + w, y + 11); };
  pair('Total Distance:', `${+s.mi.toFixed(1)} miles`, tx); pair('Total Elevation:', s.noElev ? 'not recorded' : `${Math.round(s.ft).toLocaleString('en-US')} feet`, tx + 180);
  y = Math.max(y + 32, 244);
  const rows = byClass(h), mw = 508, mx = (X0 + X1 - mw) / 2, mh = Y1 - y - 78;
  const map = await mapImage(h, 1100, Math.round(1100 * mh / mw), { wash: 0 });
  if (map) { doc.addImage(map.data, 'JPEG', mx, y, mw, mh); y += mh + 12; }
  let lx = mx;
  for (const r of rows) {
    doc.setFillColor(r.cat.color); doc.rect(lx, y, 11, 11, 'F'); font(10); const t = `${r.cat.name} ${miles(r.len, 1)} mi`;
    doc.text(t, lx + 16, y + 9.5); lx += 16 + doc.getTextWidth(t) + 16;
  }
  font(8.5, 'normal', '#555555'); if (map) doc.text(`S start, E end. Numbers are the stops described later.${h.oneway ? ' The colors cover one direction.' : ''}${map.drawn === 'none' ? '' : ' Base map: USGS The National Map.'}`, mx, y + 27);

  // ---- page 2: technicality and exposure, then the write-up
  page(); y = 62;
  const mid = (X0 + X1) / 2, num = v => String(+(+v).toFixed(1));
  box(mid - 114, y, 82, '#d6d6d6', num(s.tech), 48); box(mid + 32, y, 82, '#d6d6d6', num(s.exp), 48);
  font(12.5, 'normal', '#222222'); doc.text('Technicality', mid - 73, y + 104, { align: 'center' }); doc.text('Exposure', mid + 73, y + 104, { align: 'center' }); y += 122;
  const because = [s.techWhy && `Technicality: ${s.techWhy}.`, s.fallWhy && `Exposure: ${s.fallWhy}.`].filter(Boolean).join(' ');
  if (because) { for (const l of split(because, W - 40, 9.5)) { font(9.5, 'normal', '#555555'); doc.text(l, mid, y + 9, { align: 'center' }); y += 13; } }
  y += 16;
  if (h.summary?.trim()) prose('Full Write-Up:', h.summary);

  const title = t => { need(90); y += 6; font(17); doc.text(t, L, y + 16); y += 30; };
  if (sections.length) {
    title('Section by Section');
    for (const c of sections) {
      const ft = c.climb ? [c.climb.up >= 15 && `up ${Math.round(c.climb.up * 3.28084 / 10) * 10} ft`, c.climb.down >= 15 && `down ${Math.round(c.climb.down * 3.28084 / 10) * 10} ft`].filter(Boolean).join(', ') : '';
      need(Math.min(190, 24 + (c.why ? 15 * split(c.why, W - 22, 11).length : 0) + (c.note ? 15 * split(c.note, W - 22, 11).length : 0)));
      doc.setFillColor(c.cat.color); doc.rect(L, y + 1, 13, 13, 'F');
      font(12, 'bold'); doc.text(c.cat.name, L + 22, y + 12); const nx = L + 22 + doc.getTextWidth(c.cat.name) + 10;
      font(11, 'normal', '#555555'); doc.text(`Mile ${miles(c.from, 1)} to ${miles(c.to, 1)}${ft ? `, ${ft}` : ''}`, nx, y + 12); y += 20;
      if (c.why) { for (const l of split(c.why + '.', W - 22, 11, 'italic')) { need(15); font(11, 'italic'); doc.text(l, L + 22, y + 10); y += 14.3; } y += 3; }
      if (c.note) { prose('', c.note, 11, L + 22, W - 22); y -= 4; }
      y += 8;
    }
  }
  if (notes.length) {
    title('Along the Way');
    for (const [i, n] of notes.entries()) {
      const at = atTime(h, n.at), pics = [];
      for (const id of n.photos) { const p = photos.get(id); if (p) try { pics.push(await shrink(p.blob)); } catch { /* unreadable photo: leave it out */ } }
      const col = (W - 14) / 2, boxes = pics.map(im => { const k = Math.min((pics.length === 1 ? W * .72 : col) / im.w, 290 / im.h); return { ...im, pw: im.w * k, ph: im.h * k }; });
      const tl = n.text ? split(n.text, W - 30, 11).length * 14.3 : 0;
      need(Math.min(36 + Math.min(tl, 180) + (boxes.length ? Math.max(...boxes.slice(0, 2).map(b => b.ph)) + 8 : 0), BOTTOM - Y0 - 30));
      doc.setFillColor('#000000'); doc.circle(L + 10, y + 9, 10, 'F'); font(i > 98 ? 8 : 10.5, 'bold', '#ffffff'); doc.text(String(i + 1), L + 10, y + 12.6, { align: 'center' });
      font(12, 'bold'); doc.text(fit(n.name || n.kind || 'Stop', W - 210), L + 30, y + 13);
      font(9.5, 'normal', '#555555'); doc.text([n.name && n.kind, `mile ${miles(at.m, 1)}`, n.lat != null && coords([n.lat, n.lng])].filter(Boolean).join(', '), R, y + 13, { align: 'right' }); y += 24;
      if (n.text) { prose('', n.text, 11, L + 30, W - 30); y -= 3; }
      for (let k = 0; k < boxes.length; k += 2) {
        const row = boxes.slice(k, k + 2), rh = Math.max(...row.map(b => b.ph)); need(rh + 8);
        row.forEach((b, j) => doc.addImage(b.data, 'JPEG', L + j * (col + 14), y, b.pw, b.ph)); y += rh + 10;
      }
      y += 10;
    }
  }
  return { blob: doc.output('blob'), map: map?.drawn || 'none' };
}
