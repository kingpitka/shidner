// Shidner: turns a page's saved data into rows for the Google Sheet. No Firebase or DOM here.
// The receiving end is sheet-export.gs.
const TZ = 'America/Anchorage';
const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const MAX_CELL = 45000;   // Google Sheets allows 50,000 characters in a cell
const RESERVED = ['days', 'pacts', 'export log', 'inbox'];   // tabs the Pacts export and the script keep for themselves
const SECRET = /^pacts-export:link$/;   // holds a key, so it stays out of the sheet

const parse = v => { try { return JSON.parse(v); } catch { return undefined; } };
const isObj = v => !!v && typeof v === 'object';
const pad = n => String(n).padStart(2, '0');
const clock = m => `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;
const round = (n, d) => Number(n.toFixed(d));
const stampFmt = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
function local(ts) {
  const p = Object.fromEntries(stampFmt.formatToParts(new Date(ts)).map(x => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}

// Saved values are JSON strings; the week planner wraps its week in {json, at}.
function objects(items) {
  return Object.values(items).map(parse).map(v => (isObj(v) && typeof v.json === 'string' ? parse(v.json) : v)).filter(isObj);
}

function timeRows(d) {
  const cats = new Map(d.categories.map(c => [c.id, c]));
  const rows = d.sessions.slice().sort((a, b) => a.start - b.start).map(s => {
    const c = cats.get(s.catId) || { name: 'Deleted category', rate: 0 }, min = (s.end - s.start) / 60000;
    const from = local(s.start), to = local(s.end), rate = Math.max(0, Number(c.rate) || 0);
    return [from.date, from.time, to.time, round(min, 1), round(min / 60, 2), c.name, rate, round(min / 60 * rate, 2), s.pomo ? 'yes' : '', s.note || ''];
  });
  return { header: ['Date', 'Start', 'End', 'Minutes', 'Hours', 'Category', 'Rate', 'Value', 'Pomodoro', 'Note'], rows };
}

function plannerRows(d) {
  const cats = new Map(d.categories.map(c => [c.id, c.name]));
  const locs = Array.isArray(d.locations) ? d.locations : [{ name: 'Valdez', weekStart: d.weekStart, events: d.events }];
  const rows = locs.flatMap(l => (l.events || []).slice().sort((a, b) => a.day - b.day || a.start - b.start).map(e => [
    l.name || '', l.weekStart || '', DAYS[e.day] || '', clock(e.start), clock(e.end), round((e.end - e.start) / 60, 2),
    e.title || cats.get(e.cat) || '', cats.get(e.cat) || '', e.optional ? 'yes' : '', e.location || '', e.note || '',
  ]));
  return { header: ['Location', 'Template week', 'Day', 'Start', 'End', 'Hours', 'Title', 'Category', 'Optional', 'Place', 'Note'], rows };
}

// Any other page: one row per saved value, so nothing depends on how the page is built.
function plainRows(items) {
  const rows = [];
  const walk = (item, path, v) => {
    if (isObj(v) && Object.keys(v).length) for (const k of Object.keys(v)) walk(item, path ? `${path}.${k}` : k, v[k]);
    else rows.push([item, path, isObj(v) || v == null ? '' : v]);
  };
  for (const k of Object.keys(items).filter(k => !SECRET.test(k)).sort()) { const v = parse(items[k]); walk(k, '', v === undefined ? items[k] : v); }
  return { header: ['Item', 'Field', 'Value'], rows };
}

const isWeek = o => Array.isArray(o.categories) && (Array.isArray(o.locations) || Array.isArray(o.events));

// The planner saves nothing until its first edit; until then it shows the week built into its HTML.
export function plannerSeed(html) {
  const m = /<script[^>]*id="seed"[^>]*>([\s\S]*?)<\/script>/i.exec(html || '');
  const o = m && parse(m[1]);
  return isObj(o) && isWeek(o) ? o : null;
}

export function tabName(title) {
  const t = String(title || '').replace(/[\[\]*?:\/\\']/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'Page';
  return RESERVED.includes(t.toLowerCase()) ? `${t} page` : t;
}

// items: the page's saved data, name -> string. seed: plannerSeed() of its HTML, or null.
export function toSheet(title, items, seed = null) {
  const objs = objects(items);
  const time = objs.find(o => Array.isArray(o.categories) && Array.isArray(o.sessions));
  const week = objs.find(isWeek) || seed;
  const t = time ? timeRows(time) : week ? plannerRows(week) : plainRows(items);
  return { tab: tabName(title), header: t.header, rows: t.rows.map(r => r.map(v => (typeof v === 'string' ? v.slice(0, MAX_CELL) : v))) };
}

export function hash(s) {
  let a = 5381, b = 52711;
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); a = (a * 33 ^ c) >>> 0; b = (b * 31 + c) >>> 0; }
  return `${s.length}-${a.toString(36)}-${b.toString(36)}`;
}
