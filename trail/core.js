// Trail Reports: default trail classes and the track maths. No page code in here.
export const MI = 1609.344;
export const DEFAULT_CATS = [
  { id: 'good', color: '#2f9e44', name: 'Good', desc: 'Good quality, no work needed' },
  { id: 'light', color: '#f2c200', name: 'Light work', desc: 'Some brushing and tread work, not bad' },
  { id: 'brush', color: '#f07b0c', name: 'Heavy brushing', desc: 'Overgrown, needs a real brushing crew' },
  { id: 'tread', color: '#8a5a33', name: 'Tread repair', desc: 'Eroded, rutted, sloughing or rooty tread' },
  { id: 'wet', color: '#1c7ed6', name: 'Wet / drainage', desc: 'Mud, standing water, needs drainage or turnpike' },
  { id: 'trees', color: '#9c36b5', name: 'Downed trees', desc: 'Blowdown across the trail, needs saw work' },
  { id: 'hazard', color: '#e03131', name: 'Hazard', desc: 'Unsafe: slide, bad crossing, exposure' },
  { id: 'reroute', color: '#111111', name: 'Reroute', desc: 'Washed out or gone, needs a complete reroute' },
];

export const LONG_GAP = 30 * 60000;   // no GPS for longer than this: leave a break instead of a straight line
export const SHORT_GAP = 60000;       // no GPS for longer than this: the line is a guess, so count it as one

// Track points are [lat, lng, time, accuracy m, elevation m].
export function dist(a, b) {
  const r = Math.PI / 180, dLat = (b[0] - a[0]) * r, dLng = (b[1] - a[1]) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * r) * Math.cos(b[0] * r) * Math.sin(dLng / 2) ** 2;
  return 12742000 * Math.asin(Math.min(1, Math.sqrt(h)));
}
export function segLen(s) {
  let m = 0;
  for (let i = 1; i < s.pts.length; i++) m += dist(s.pts[i - 1], s.pts[i]);
  return m;
}
export const totalLen = h => h.segs.reduce((m, s) => m + segLen(s), 0);
export function guessedLen(h) {
  let m = 0;
  for (const s of h.segs) for (let i = 1; i < s.pts.length; i++) if (s.pts[i][2] - s.pts[i - 1][2] > SHORT_GAP && dist(s.pts[i - 1], s.pts[i]) > 60) m += dist(s.pts[i - 1], s.pts[i]);
  return m;
}
export const lastPt = h => h.segs.at(-1)?.pts.at(-1) || null;
export const catOf = (h, id) => h.cats.find(c => c.id === id) || { id, name: 'Unlabeled', color: '#777777', desc: '' };

// Should this GPS reading become a point on the track?
export function keepFix(prev, p) {
  const acc = p[3] ?? 99;
  if (!prev) return acc <= 50;
  const dt = (p[2] - prev[2]) / 1000;
  if (dt <= 0) return false;
  if (acc > (dt > 90 ? 60 : 35)) return false;
  const d = dist(prev, p);
  if (d < Math.min(15, Math.max(6, acc * 0.8))) return false;   // standing still: GPS wanders a few metres
  return d / dt < 20;                                           // a jump faster than 45 mph is a bad reading
}
// A new stretch that goes on as the last one was: same class, same reasons. Its written note stays behind.
export const carry = s => ({ cat: s.cat, ...(s.why ? { why: [...s.why] } : {}), ...(s.exp ? { exp: s.exp } : {}) });
// Adds the point. Returns 'line', 'guess' (GPS was off for a while), 'break' (too long to join) or ''.
export function addFix(h, p) {
  const prev = lastPt(h), seg = h.segs.at(-1);
  const seen = Math.max(h.seen || 0, prev?.[2] || 0);   // the last reading of any kind, so a long lunch isn't a gap
  h.seen = p[2];
  if (!keepFix(seg.pts.length ? prev : null, p)) return '';
  if (!seg.pts.length) { seg.pts.push(p); return 'line'; }
  const gap = p[2] - seen;
  if (gap > LONG_GAP) { h.segs.push({ ...carry(seg), gap: true, pts: [p] }); return 'break'; }
  seg.pts.push(p);
  return gap > SHORT_GAP && dist(prev, p) > 60 ? 'guess' : 'line';
}
export function switchCat(h, id, now = Date.now()) {
  const cur = h.segs.at(-1), before = h.segs.at(-2);
  if (cur.cat === id) return;
  // A mis-tap corrected within a few steps goes back into the stretch it interrupted.
  if (before && !cur.gap && before.cat === id && segLen(cur) < 15) {
    before.pts.push(...cur.pts.slice(1)); h.segs.pop(); return;
  }
  if (cur.pts.length < 2) { cur.cat = id; return; }
  // Same place, but stamped with the moment of the switch, so notes made before it keep the old class.
  const p = cur.pts.at(-1).slice(); p[2] = Math.max(p[2], now);
  h.segs.push({ cat: id, gap: false, pts: [p] });
}
export function nearest(h, lat, lng) {
  let best = null;
  h.segs.forEach((s, si) => s.pts.forEach((p, pi) => {
    const d = dist(p, [lat, lng]);
    if (!best || d < best.d) best = { d, si, pi, p };
  }));
  return best;
}
export function splitSeg(h, si, pi) {
  const s = h.segs[si];
  if (pi < 1 || pi > s.pts.length - 2) return false;
  h.segs.splice(si, 1, { ...s, pts: s.pts.slice(0, pi + 1) }, { ...carry(s), gap: false, pts: s.pts.slice(pi) });
  return true;
}
export function dropSeg(h, si) {
  h.segs.splice(si, 1);
  if (h.segs[si]) h.segs[si].gap = true;
}
// Where a moment falls on the track: metres from the start, and the class there.
export function atTime(h, t) {
  let m = 0, out = { m: 0, cat: h.segs[0]?.cat };
  for (const s of h.segs) {
    if (!s.pts.length) { if (!s.gap) out.cat = s.cat; continue; }
    if (s.pts[0][2] > t) break;
    out = { m, cat: s.cat };
    for (let i = 1; i < s.pts.length; i++) {
      m += dist(s.pts[i - 1], s.pts[i]);
      if (s.pts[i][2] <= t) out.m = m;
    }
  }
  return out;
}
// Stretches with their distances along the trail. Ones with no length are left out.
export function stretches(h) {
  let m = 0;
  return h.segs.map((s, i) => { const len = segLen(s), from = m; m += len; return { i, cat: catOf(h, s.cat), from, to: m, len, start: s.pts[0], gap: s.gap, seg: s }; })
    .filter(s => s.len > 0);
}
export function byClass(h) {
  const list = stretches(h), total = list.reduce((a, s) => a + s.len, 0) || 1;
  return h.cats.map(cat => {
    const own = list.filter(s => s.cat.id === cat.id), len = own.reduce((a, s) => a + s.len, 0);
    return { cat, len, n: own.length, share: len / total };
  }).filter(r => r.n);
}
export const sortedNotes = h => [...h.notes].sort((a, b) => a.at - b.at || a.t - b.t);
export const miles = (m, d = 2) => (m / MI).toFixed(d);
export const coords = p => `${p[0].toFixed(5)}, ${p[1].toFixed(5)}`;
export const day = t => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
export const clock = t => new Date(t).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
export const longDay = t => new Date(t).toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
export const inkOn = hex => {
  const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255).map(v => v <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4);
  const l = .2126 * r + .7152 * g + .0722 * b;
  return (1.05 / (l + .05)) >= ((l + .05) / .055) ? '#ffffff' : '#0d0d0d';
};
export const fileSafe = s => String(s).replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '-').replace(/\s+/g, ' ').trim().slice(0, 120) || 'Hike';
export const photoName = ph => `${day(ph.t)} ${new Date(ph.t).toTimeString().slice(0, 8).replace(/:/g, '.')}.jpg`;

export function gpx(h) {
  const x = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c])).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
  const iso = t => new Date(t).toISOString();
  const wpts = sortedNotes(h).filter(n => n.lat != null).map((n, i) => `<wpt lat="${n.lat}" lon="${n.lng}"><time>${iso(n.t)}</time><name>${x(n.name || n.kind || `Note ${i + 1}`)}</name><desc>${x(n.text)}</desc></wpt>`);
  const trks = h.segs.filter(s => s.pts.length > 1).map((s, i) => `<trk><name>${x(`${i + 1}. ${catOf(h, s.cat).name}`)}</name><desc>${x(s.note || catOf(h, s.cat).desc)}</desc><trkseg>`
    + s.pts.map(p => `<trkpt lat="${p[0]}" lon="${p[1]}">${p[4] != null ? `<ele>${p[4].toFixed(1)}</ele>` : ''}<time>${iso(p[2])}</time></trkpt>`).join('') + '</trkseg></trk>');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="Trail Reports" xmlns="http://www.topografix.com/GPX/1/1"><metadata><name>${x(h.name)}</name><time>${iso(h.created)}</time></metadata>\n${[...wpts, ...trks].join('\n')}\n</gpx>\n`;
}
export function notesText(h, photos, extra = []) {
  const out = [h.name, longDay(h.created) + (h.by ? ` · ${h.by}` : ''), `${miles(totalLen(h))} miles`, ''];
  for (const r of byClass(h)) out.push(`${miles(r.len)} mi  ${r.cat.name}${r.cat.desc ? `: ${r.cat.desc}` : ''}`);
  if (extra.length) out.push('', ...extra);
  if (h.summary) out.push('', h.summary);
  sortedNotes(h).forEach((n, i) => {
    const w = atTime(h, n.at);
    out.push('', `${i + 1}. ${[n.kind, n.name].filter(Boolean).map(s => `${s}, `).join('')}Mile ${miles(w.m)}, ${catOf(h, w.cat).name}, ${clock(n.t)}${n.lat != null ? `, ${coords([n.lat, n.lng])}` : ''}`);
    if (n.text) out.push(n.text);
    for (const id of n.photos) { const p = photos.get(id); if (p) out.push(`Photo: ${photoName(p)}`); }
  });
  return out.join('\r\n') + '\r\n';
}
