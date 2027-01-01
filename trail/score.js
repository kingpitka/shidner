// Trail Reports, play mode: difficulty grades and the hike score, worked out the way Matthew's Hikes sheet does it.
import { MI, dist, stretches, totalLen } from './core.js';

export const GRADES = [
  { id: 'easy', color: '#00e000', name: 'Easy', desc: '', under: 4 },
  { id: 'medium', color: '#0096ff', name: 'Medium', desc: '', under: 5.5 },
  { id: 'hard', color: '#ff9300', name: 'Hard', desc: '', under: 6.5 },
  { id: 'advanced', color: '#ff2600', name: 'Advanced', desc: '', under: 8 },
  { id: 'insane', color: '#5e5e5e', name: 'Insane', desc: '', under: Infinity },
];
export const bandOf = score => GRADES.find(g => score < g.under);

// Technicality: the worst of each group counts once, and the groups add up.
export const TECH = [
  { name: 'Steepness', items: [['steep', 'Steep trail', 1], ['hands', 'Hands needed', 2], ['climb', 'Climbing needed', 3], ['ropes', 'Ropes needed', 4]] },
  { name: 'Water', items: [['cross', 'Water crossing', 1], ['knee', 'Water above knee', 2], ['waist', 'Water above waist', 3]] },
  { name: 'Footing', items: [['roots', 'Bumps and roots', 1], ['crumbly', 'Gravelly or crumbly', 2], ['icy', 'Treacherous or icy', 3]] },
  { name: 'Route', items: [['rough', 'Rough trail', 1], ['finding', 'Route finding', 2]] },
  { name: 'Glacier', items: [['glacier', 'Glacier walking', 1], ['crossing', 'Glacier crossing', 2]] },
];
export const FALL = ['', 'You can fall and get hurt', 'You can fall and die'];
const ITEM = new Map(TECH.flatMap(g => g.items.map(i => [i[0], { id: i[0], name: i[1], pts: i[2], group: g.name }])));
export const whyText = s => [...(s.why || []).map(id => ITEM.get(id)?.name).filter(Boolean), FALL[s.exp || 0]].filter(Boolean)
  .map((t, i) => i ? t[0].toLowerCase() + t.slice(1) : t).join(', ');

export const KINDS = ['Viewpoint', 'Cool feature', 'Historic site', 'Waterfall', 'Water source', 'Campsite', 'Wildlife', 'Caution'];

const r1 = x => Math.round(x * 10 + 1e-9) / 10;
const log = x => Math.log(x) / Math.log(1.6);
export const distScore = mi => mi <= 0 ? 0 : mi < 20 ? r1(log(mi) + 1.55) : r1((mi - 20) / 5) + 8;
export const elevScore = ft => ft <= 0 ? 0 : ft < 4000 ? r1(log(ft) - 9.7) : r1((ft - 4000) / 1000) + 8;
// The average of the three highest of the four scores.
export const total = four => r1([...four].sort((a, b) => b - a).slice(0, 3).reduce((a, b) => a + b, 0) / 3);

// Climb and descent in metres. Phone altitude wanders, so it's smoothed and small wobbles are ignored.
export function climb(pts) {
  const e = pts.map(p => p[4]).filter(v => v != null && isFinite(v));
  if (e.length < 2) return null;
  const near = (list, n, f) => list.map((_, i) => f(list.slice(Math.max(0, i - n), i + n + 1)));
  const s = near(near(e, 1, w => w.sort((a, b) => a - b)[w.length >> 1]), 3, w => w.reduce((a, b) => a + b, 0) / w.length);
  let up = 0, down = 0, ref = s[0];
  for (const v of s) { if (v - ref > 6) { up += v - ref; ref = v; } else if (ref - v > 6) { down += ref - v; ref = v; } }
  const d = s.at(-1) - ref; if (d > 0) up += d; else down -= d;
  return { up, down };
}

export function techScore(segs) {
  const top = TECH.map(g => g.items.filter(i => segs.some(s => s.why?.includes(i[0]))).at(-1)).filter(Boolean);
  return { pts: top.reduce((a, i) => a + i[2], 0), why: top.map(i => `${i[1].toLowerCase()} ${i[2]}`).join(', ') };
}
const part = share => share <= 0 ? -1 : share < .05 ? 0 : share <= .5 ? 1 : share < .85 ? 2 : 3;
const AMOUNT = ['in a spot or two', 'on some of the hike', 'on more than half the trail', 'on almost all of the trail'];
export function fallScore(list) {
  const all = list.reduce((a, s) => a + s.len, 0) || 1;
  const share = n => list.filter(s => (s.seg.exp || 0) >= n).reduce((a, s) => a + s.len, 0) / all;
  const hurt = part(share(1)), die = part(share(2));
  const a = hurt < 0 ? 0 : [1, 2, 3, 4][hurt], b = die < 0 ? 0 : [3, 5, 7, 9][die];
  return b >= a && b ? { pts: b, why: `you can fall and die ${AMOUNT[die]}` } : a ? { pts: a, why: `you can fall and get hurt ${AMOUNT[hurt]}` } : { pts: 0, why: '' };
}

// Everything worked out from the recording, with anything typed in by hand (h.over) used instead.
export function scoreHike(h) {
  const c = climb(h.segs.flatMap(s => s.pts)), list = stretches(h), x = h.oneway ? 2 : 1;
  const tech = techScore(h.segs), fall = fallScore(list);
  const auto = { mi: Math.round(totalLen(h) * x / MI * 10) / 10, ft: c ? Math.round((h.oneway ? c.up + c.down : c.up) * 3.28084 / 50) * 50 : 0, tech: tech.pts, exp: fall.pts };
  const o = h.over || {}, v = {};
  for (const k of ['mi', 'ft', 'tech', 'exp']) v[k] = o[k] ?? auto[k];
  const d = distScore(v.mi), e = elevScore(v.ft), score = total([d, e, v.tech, v.exp]);
  return { ...v, auto, d, e, score, band: bandOf(score), techWhy: o.tech == null ? tech.why : '', fallWhy: o.exp == null ? fall.why : '', noElev: !c && o.ft == null };
}
// A track that ends far from where it began was most likely an out-and-back recorded one way.
export function looksOneWay(h) {
  const pts = h.segs.flatMap(s => s.pts);
  return pts.length > 1 && dist(pts[0], pts.at(-1)) > Math.max(400, totalLen(h) * .25);
}
export const sectionsText = h => stretches(h).map(s => ({ ...s, why: whyText(s.seg), note: s.seg.note || '', climb: climb(s.seg.pts) }));
