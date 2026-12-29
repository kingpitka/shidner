// Shidner: applies entries from the Google Sheet's Inbox tab to a page's saved data. No Firebase or DOM here.
// One entry is {tool, ops}. All its ops go in, or none do. Nothing already saved is changed unless an op says so.
const TZ = 'America/Anchorage';
const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const MIN = 60000, DAY = 86400000;

export const TOOLS = {   // page titles each tool goes by
  time: /^(time|timekeep)$/i,
  trip: /^trips?( ?board)?$/i,
  planner: /planner$/i,
  pacts: /^pacts$/i,
};

// A problem with the entry itself. It goes back to the sheet; anything else is retried later.
export class EntryError extends Error {}
const fail = m => { throw new EntryError(m); };
const need = (ok, m) => ok || fail(m);
const parse = v => { try { return JSON.parse(v); } catch { return undefined; } };
const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
const text = (v, max = 2000) => (v == null ? '' : String(v).trim().slice(0, max));
const same = (a, b) => String(a).trim().toLowerCase() === String(b).trim().toLowerCase();
const only = (o, keys, what) => { for (const k of Object.keys(o)) need(keys.includes(k), `${what}: unknown field “${k}”`); };
function pick(list, name, what, get = x => x.name) {
  const hits = list.filter(x => same(get(x), name) || same(x.id ?? '', name));
  need(hits.length === 1, `${what} “${name}” ${hits.length ? 'matches more than one' : 'not found'}. Choices: ${list.map(get).join(', ')}`);
  return hits[0];
}

function day(v) {
  const s = String(v ?? '');
  const t = /^\d{4}-\d{2}-\d{2}$/.test(s) ? Date.parse(`${s}T00:00:00Z`) : NaN;
  need(Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === s, `“${s}” isn’t a date like 2026-12-29`);
  return s;
}
function minutes(v, end = false) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(v ?? ''));
  const n = m ? m[1] * 60 + +m[2] : NaN;
  need(n <= 1440 && +m[2] < 60 && (n < 1440 || end), `“${v ?? ''}” isn’t a time like 13:30`);
  return n;
}
const clock = n => `${String(Math.floor(n / 60)).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}`;
const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
function local(ts) {
  const p = Object.fromEntries(fmt.formatToParts(new Date(ts)).map(x => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}
function epoch(date, mins) {   // Alaska clock time -> timestamp, through daylight saving changes
  const want = Date.parse(`${day(date)}T00:00:00Z`) + mins * MIN;
  let t = want;
  for (let i = 0; i < 3; i++) { const l = local(t); t += want - Date.parse(`${l.date}T${l.time}:00Z`); }
  return t;
}

// ---- Time: {op:'add', date, start, end, category, note?, overlap?}
//      {op:'change'|'remove', date, start, set?:{date,start,end,category,note}}  date + start name the entry
function time(d, ops, ctx) {
  const span = o => {
    const a = minutes(o.start), b = minutes(o.end, true), start = epoch(o.date, a);
    const end = b > a ? epoch(o.date, b) : epoch(o.date, b + 1440);   // past midnight
    need(end - start >= MIN && end - start < DAY, 'An entry needs a start and a later end');
    need(end <= ctx.now + 5 * MIN, `${o.date} ${o.end} hasn’t happened yet`);
    return { start, end };
  };
  const free = (s, o) => {
    const hit = d.sessions.find(x => x !== s && x.start < s.end - MIN && x.end > s.start + MIN);
    need(o.overlap || !hit, hit && `Overlaps the entry ${local(hit.start).date} ${local(hit.start).time}–${local(hit.end).time}`);
  };
  const cat = n => pick(d.categories.filter(c => !c.archived), n, 'Category').id;
  return ops.map((o, i) => {
    if (o.op === 'add') {
      only(o, ['op', 'date', 'start', 'end', 'category', 'note', 'overlap'], 'Time');
      const s = { id: ctx.uid(i), catId: cat(o.category), ...span(o), note: text(o.note), pomo: false, exported: false };
      free(s, o);
      d.sessions.push(s);
      return `added ${o.category} ${o.date} ${o.start}–${o.end}`;
    }
    only(o, ['op', 'date', 'start', 'set', 'overlap'], 'Time');
    const at = `${day(o.date)} ${clock(minutes(o.start))}`;
    const hits = d.sessions.filter(s => { const l = local(s.start); return `${l.date} ${l.time}` === at; });
    need(hits.length === 1, `${hits.length || 'No'} entries start at ${at}`);
    const s = hits[0];
    if (o.op === 'remove') { d.sessions.splice(d.sessions.indexOf(s), 1); return `removed the entry at ${at}`; }
    const set = isObj(o.set) ? o.set : fail('Time: change needs “set”');
    only(set, ['date', 'start', 'end', 'category', 'note'], 'Time');
    if ('category' in set) s.catId = cat(set.category);
    if ('note' in set) s.note = text(set.note);
    if (set.date || set.start || set.end) {
      const was = { ...local(s.start), end: local(s.end).time }, keep = { start: s.start, end: s.end };
      Object.assign(s, span({ date: set.date || was.date, start: set.start || was.time, end: set.end || was.end }));
      if (!set.date && !set.start) s.start = keep.start;   // keep the seconds of whichever side didn't change
      if (!set.date && !set.end) s.end = keep.end;
      need(s.end > s.start, 'The entry would end before it starts');
      free(s, o);
    }
    return `changed the entry at ${at}`;
  });
}

// ---- Trip: {op:'add', date, from, to, mode?, dep?, arr?, vehicle?, driver?, people?, trailer?, flight?, notes?, cargo?:[names], duplicate?}
//      {op:'change', id, set:{same fields}}   {op:'remove', id}
const TRIP = ['date', 'from', 'to', 'mode', 'dep', 'arr', 'vehicle', 'driver', 'people', 'trailer', 'flight', 'notes'];
function trip(d, ops, ctx) {
  const list = k => (Array.isArray(d[k]) ? d[k] : d[k] = []);
  const id = (k, v, what) => (v ? pick(list(k), v, what).id : '');
  const hhmm = v => (v ? clock(minutes(v)) : '');
  const read = o => {
    const r = {};
    for (const k of TRIP) {
      if (!(k in o)) continue;
      const v = o[k];
      r[k] = k === 'date' ? day(v)
        : k === 'from' || k === 'to' ? pick(list('locs'), v, 'Place', x => x.id).id
        : k === 'mode' ? (['drive', 'fly'].includes(v) ? v : fail('Trip: mode is drive or fly'))
        : k === 'dep' || k === 'arr' ? hhmm(v)
        : k === 'vehicle' ? id('vehicles', v, 'Vehicle')
        : k === 'trailer' ? id('trailers', v, 'Trailer')
        : k === 'driver' ? id('people', v, 'Person')
        : k === 'people' ? [...new Set((Array.isArray(v) ? v : fail('Trip: people is a list')).map(p => id('people', p, 'Person')))]
        : text(v);
    }
    return r;
  };
  const check = t => {
    need(t.date && t.from && t.to, 'A trip needs a date, from and to');
    need(t.from !== t.to, 'A trip needs two different places');
    if (t.driver && !t.people.includes(t.driver)) t.people.push(t.driver);
    const v = list('vehicles').find(x => x.id === t.vehicle);
    return v && t.people.length > v.seats ? ` (note: ${t.people.length} people, ${v.name} seats ${v.seats})` : '';
  };
  const label = t => `${t.date} ${t.from} to ${t.to}`;
  return ops.map((o, i) => {
    if (o.op === 'add') {
      only(o, ['op', ...TRIP, 'cargo', 'duplicate'], 'Trip');
      const t = { id: ctx.uid(i), n: ctx.now - 1798500000000 + i, mode: 'drive', from: '', to: '', date: '', dep: '', arr: '', vehicle: '', driver: '', people: [], flight: '', notes: '', trailer: '', ...read(o) };
      const note = check(t);
      const twin = d.trips.find(x => label(x) === label(t) && (x.people || []).some(p => t.people.includes(p)));
      need(o.duplicate || !twin, twin && `Already on the board: ${label(twin)} (id ${twin.id})`);
      d.trips.push(t);
      const cargo = o.cargo == null ? [] : Array.isArray(o.cargo) ? o.cargo : fail('Trip: cargo is a list');
      cargo.forEach((c, j) => list('cargo').push({ id: ctx.uid(`${i}c${j}`), name: text(c, 200), size: '', icon: 'box', trips: [t.id], loc: '', date: '', notes: '', done: false }));
      return `added ${label(t)}${note}`;
    }
    only(o, ['op', 'id', 'set'], 'Trip');
    const t = d.trips.find(x => x.id === o.id) || fail(`No trip with id ${o.id}`);
    if (o.op === 'remove') {
      need(!list('cargo').some(c => (c.trips || []).includes(t.id)), 'That trip has cargo on it; remove it on the page');
      d.trips.splice(d.trips.indexOf(t), 1);
      return `removed ${label(t)}`;
    }
    const set = isObj(o.set) ? o.set : fail('Trip: change needs “set”');
    only(set, TRIP, 'Trip');
    Object.assign(t, read(set));
    t.people = t.people || [];
    return `changed ${label(t)}${check(t)}`;
  });
}

// ---- Planner (the template week): {op:'add', location?, day, start, end, title, category, place?, note?, optional?, overlap?}
//      {op:'change'|'remove', location?, day, start, title?, set?:{day,start,end,title,category,place,note,optional}}
function planner(d, ops, ctx) {
  const locs = Array.isArray(d.locations) ? d.locations : [{ name: 'Valdez', events: d.events ||= [] }];
  const dow = v => { const i = DAYS.indexOf(String(v ?? '').slice(0, 3).toLowerCase()); need(i >= 0, `“${v ?? ''}” isn’t a weekday`); return i; };
  const cat = v => pick(d.categories, v, 'Category').id;
  const fit = (l, e, o) => {
    need(e.end > e.start, 'A block needs a start and a later end, on one day');
    const hit = l.events.find(x => x !== e && x.day === e.day && x.start < e.end && x.end > e.start);
    need(o.overlap || !hit, hit && `Overlaps “${hit.title}” ${clock(hit.start)}–${clock(hit.end)}`);
  };
  const extra = (e, o) => {
    for (const [k, f] of [['place', 'location'], ['note', 'note']]) if (k in o) { if (text(o[k])) e[f] = text(o[k]); else delete e[f]; }
    if ('optional' in o) { if (o.optional) e.optional = true; else delete e.optional; }
  };
  const done = [], checks = [];
  ops.forEach((o, i) => {
    const l = o.location ? pick(locs, o.location, 'Location') : locs[0];
    const where = `${l.name} ${String(o.day).slice(0, 3)} ${o.start}`;
    if (o.op === 'add') {
      only(o, ['op', 'location', 'day', 'start', 'end', 'title', 'category', 'place', 'note', 'optional', 'overlap'], 'Planner');
      const e = { id: ctx.uid(i), day: dow(o.day), start: minutes(o.start), end: minutes(o.end, true), title: text(o.title, 200) || fail('Planner: a block needs a title'), cat: cat(o.category) };
      extra(e, o);
      l.events.push(e); checks.push([l, e, o]);
      return done.push(`added ${e.title}, ${where}`);
    }
    only(o, ['op', 'location', 'day', 'start', 'title', 'set', 'overlap'], 'Planner');
    const hits = l.events.filter(e => e.day === dow(o.day) && e.start === minutes(o.start) && (!o.title || same(e.title, o.title)));
    need(hits.length === 1, `${hits.length || 'No'} blocks at ${where}`);
    const e = hits[0];
    if (o.op === 'remove') { l.events.splice(l.events.indexOf(e), 1); return done.push(`removed ${e.title}, ${where}`); }
    const set = isObj(o.set) ? o.set : fail('Planner: change needs “set”');
    only(set, ['day', 'start', 'end', 'title', 'category', 'place', 'note', 'optional'], 'Planner');
    if ('day' in set) e.day = dow(set.day);
    if ('start' in set) e.start = minutes(set.start);
    if ('end' in set) e.end = minutes(set.end, true);
    if ('title' in set) e.title = text(set.title, 200);
    if ('category' in set) e.cat = cat(set.category);
    extra(e, set);
    if (set.day || set.start || set.end) checks.push([l, e, o]);
    done.push(`changed ${e.title}, ${where}`);
  });
  // Checked at the end, so one entry can shorten a block and put another in the gap.
  checks.forEach(([l, e, o]) => l.events.includes(e) && fit(l, e, o));
  return done;
}

// ---- Pacts: {op:'day', date, place?:'V'|'M'|'T', sick?, pacts?:{code:'kept'|'missed'|'excused'}, why?:{code:reason},
//       counts?:{weekly or monthly code:n}, exercise?:[{type,min,sec?,dist?,hr?,lifts?,str?,torey?,others?,lift?,wt?,reps?}],
//       contacts?:[{friend,kind,note?,new?}], replace?, finish?}
// Works on the whole set of saved values, since Pacts keeps one per month of days and year of contacts.
const ST = { kept: 1, missed: 0, excused: 2 };
const EX = ['Bike trainer', 'Strength (nSuns)', 'Run', 'Trail run', 'Hike', 'Ski', 'Skate', 'Swim', 'Climb', 'Packraft', 'Stretch / mobility', 'Bodyweight', 'Walk', 'Other'];
const LIFTS = ['Squat', 'Bench', 'Deadlift', 'OHP'], KINDS = ['Call', 'Text', 'Email', 'Letter', 'Visit'];
const DISTS = [['Mile', 1], ['5K', 3.10686], ['10K', 6.21371], ['Half marathon', 13.1094], ['Marathon', 26.2188], ['50K', 31.0686], ['50 miles', 50]];
const e1 = (w, r) => (r > 1 ? w * (1 + r / 30) : w);
function pacts(get, ops, ctx) {
  const meta = get('pacts:meta/main', null) || fail('Pacts has no saved data yet');
  const built = [...String(ctx.html || '').matchAll(/\{c:'([^']+)',p:'(.)',f:'(.)'(.*)\}/g)].map(m => ({ c: m[1], p: m[2], f: m[3], a: /\ba:'/.test(m[4]) }));
  const all = built.concat(meta.custom || []);
  const pact = c => all.find(p => p.c === c) || (built.length || !/^[VMTE]-[DWM]\d+$/.test(c) ? fail(`No pact ${c}`) : { c, p: c[0], f: c[2] });
  const said = [];
  ops.forEach((o, i) => {
    need(o.op === 'day', 'Pacts entries use op “day”');
    only(o, ['op', 'date', 'place', 'sick', 'pacts', 'why', 'counts', 'exercise', 'contacts', 'replace', 'finish'], 'Pacts');
    const date = day(o.date), skipped = [];
    need(date <= local(ctx.now).date, `${date} hasn’t happened yet`);
    const month = get(`pacts:days/${date.slice(0, 7)}`, {}); month.d ||= {};
    const isNew = !month.d[date], m = +date.slice(5, 7);
    const r = month.d[date] ||= { place: m >= 5 && m <= 9 ? 'M' : 'V', st: {}, why: {}, inc: {}, ex: [] };
    r.st ||= {}; r.why ||= {}; r.inc ||= {}; r.ex ||= [];
    if (o.place) {
      need(['V', 'M', 'T'].includes(o.place), 'Pacts: place is V, M or T');
      if (isNew || o.replace || r.place === o.place) r.place = o.place; else skipped.push(`place stays ${r.place}`);
    }
    if ('sick' in o) { if (o.sick) r.sick = true; else if (o.replace) delete r.sick; }
    const here = (c, f) => {
      const p = pact(c);
      need(p.p === 'E' || p.p === r.place, `${c} doesn’t apply on a ${r.place} day`);
      need(f.includes(p.f), `${c} is ${p.f === 'D' ? 'a daily pact; use “pacts”' : 'counted over a week or month; use “counts”'}`);
      return p;
    };
    for (const [c, v] of Object.entries(o.pacts || {})) {
      here(c, 'D');
      need(v in ST, `${c}: kept, missed or excused, not “${v}”`);
      const why = text(o.why?.[c], 500);
      need(v === 'kept' || why || (r.st[c] === ST[v] && r.why[c]), `${c} is ${v}, so it needs a reason`);
      if (c in r.st && r.st[c] !== ST[v] && !o.replace) { skipped.push(`${c} was already logged differently`); continue; }
      r.st[c] = ST[v];
      if (v === 'kept') delete r.why[c]; else if (why && (o.replace || !r.why[c])) r.why[c] = why;
    }
    for (const c of Object.keys(o.why || {})) need(o.pacts && c in o.pacts, `${c} has a reason but no status`);
    for (const [c, n] of Object.entries(o.counts || {})) {
      need(!here(c, 'WM').a, `${c} is counted from exercise or contacts; log those instead`);
      need(Number.isInteger(n) && n > 0 && n <= 20, `${c}: count must be a whole number`);
      r.inc[c] = (r.inc[c] || 0) + n;
    }
    for (const x of o.exercise || []) {
      only(x, ['type', 'min', 'sec', 'dist', 'hr', 'lifts', 'str', 'torey', 'others', 'lift', 'wt', 'reps'], 'Exercise');
      need(EX.includes(x.type), `Exercise “${x.type}” not found. Choices: ${EX.join(', ')}`);
      const min = x.sec ? Math.round(x.sec / 6) / 10 : +x.min;
      need(min > 0 && min <= 1440, 'Exercise needs minutes');
      const s = { type: x.type, min, dist: x.dist ? String(x.dist) : '', hr: text(x.hr, 100), lifts: text(x.lifts, 500), str: x.str ?? x.type === 'Strength (nSuns)', torey: !!x.torey, others: !!x.others };
      if (x.sec) s.sec = Math.round(x.sec);
      if (x.lift) { need(LIFTS.includes(x.lift) && +x.wt > 0, `Lift is one of ${LIFTS.join(', ')}, with a weight`); Object.assign(s, { lift: x.lift, wt: +x.wt, reps: +x.reps || 1 }); }
      r.ex.push(s);
      record(meta, s, date).forEach(v => said.push(`new record ${v}`));
    }
    for (const [j, c] of (o.contacts || []).entries()) {
      only(c, ['friend', 'kind', 'note', 'new'], 'Contact');
      need(KINDS.includes(c.kind), `Contact “${c.kind}” not found. Choices: ${KINDS.join(', ')}`);
      meta.friends ||= [];
      if (c.new && text(c.friend) && !meta.friends.some(f => same(f.n, c.friend))) meta.friends.push({ n: text(c.friend, 100), r: false, b: '' });
      const f = pick(meta.friends, c.friend, 'Friend', x => x.n).n;
      const year = get(`pacts:contacts/${date.slice(0, 4)}`, {}); year.c ||= [];
      if (year.c.some(x => x.d === date && x.f === f && x.k === c.kind)) { skipped.push(`${c.kind} with ${f} was already logged`); continue; }
      year.c.push({ id: ctx.uid(`${i}k${j}`), d: date, f, k: c.kind, ...(text(c.note) ? { n: text(c.note) } : {}) });
    }
    // Pacts sends finished days to the sheet itself. Ask it to send this one again, or for the first time.
    const sent = get('pacts-export:days', {});
    if (sent[date]) sent[date].ok = false;
    else if (o.finish) sent[date] = { by: 'button', ok: false, at: null };
    said.push(`logged ${date}${skipped.length ? ` (not changed: ${skipped.join('; ')})` : ''}`);
  });
  return said;
}
// The same records Pacts looks for when exercise is logged on the page.
function record(meta, e, d) {
  const out = [], pr = meta.prs;
  if (!pr) return out;
  if (e.str && e.lift) {
    const cur = pr.lifts?.[e.lift];
    if (cur && e1(e.wt, e.reps) > e1(cur.w, cur.r) + 0.01) { pr.lifts[e.lift] = { w: e.wt, r: e.reps, d }; out.push(`${e.lift} ${e.wt} x ${e.reps}`); }
  }
  if ((e.type === 'Run' || e.type === 'Trail run') && +e.dist > 0 && e.sec) {
    const n = DISTS.find(([, v]) => Math.abs(e.dist - v) / v <= 0.02)?.[0], road = e.type === 'Run' ? 'Road' : 'Trail';
    const cur = n && pr.runs?.[`${road}|${n}`];
    if (n && pr.runs && (!cur || e.sec < cur.s)) {
      pr.runs[`${road}|${n}`] = { s: e.sec, d };
      const h = Math.floor(e.sec / 3600), p = v => String(v).padStart(2, '0'), mm = Math.floor(e.sec % 3600 / 60);
      out.push(`${road} ${n} ${h ? `${h}:${p(mm)}` : mm}:${p(e.sec % 60)}`);
    }
  }
  if (out.length) (meta.prLog ||= []).push(...out.map(v => ({ d, k: v.split(' ')[0], v })));
  return out;
}

const isTime = o => Array.isArray(o.categories) && Array.isArray(o.sessions);
const isWeek = o => Array.isArray(o.categories) && (Array.isArray(o.locations) || Array.isArray(o.events));
const isTrip = o => Array.isArray(o.trips) && Array.isArray(o.people) && Array.isArray(o.locs);

// row: {id, tool, entry} from the sheet. items: the page's saved data. ctx: {now, html, seed}.
// Returns {items, note}: a new set of values and a short line about what happened.
export function applyEntry(row, items, { now = Date.now(), html = '', seed = null } = {}) {
  const tool = String(row.tool || '').trim().toLowerCase();
  need(Object.hasOwn(TOOLS, tool), `Unknown tool “${row.tool}”`);
  const raw = parse(row.entry);
  const ops = Array.isArray(raw) ? raw : [raw];
  need(ops.length && ops.every(isObj), 'The entry isn’t valid JSON');
  const out = { ...items };
  const slug = String(row.id).toLowerCase().replace(/[^a-z0-9]/g, '');
  const ctx = { now, html, uid: k => `w${slug}x${k}` };

  if (tool === 'pacts') {
    const open = new Map();
    const get = (k, blank) => {
      if (!open.has(k)) {
        const v = out[k] == null ? blank : parse(out[k]);
        need(v !== undefined, `Pacts has data in ${k} that can’t be read`);
        if (v === null) return null;
        open.set(k, v);
      }
      return open.get(k);
    };
    const said = pacts(get, ops, ctx);
    open.forEach((v, k) => { if (out[k] != null || Object.keys(v).length) out[k] = JSON.stringify(v); });
    return { items: out, note: said.join('; ') };
  }

  const [run, fits] = { time: [time, isTime], trip: [trip, isTrip], planner: [planner, isWeek] }[tool];
  need(ops.every(o => ['add', 'change', 'remove'].includes(o.op)), 'op is add, change or remove');
  const found = Object.entries(items).map(([k, v]) => {
    const o = parse(v);
    return isObj(o) && typeof o.json === 'string' ? { k, wrap: o, data: parse(o.json) } : { k, data: o };
  }).filter(x => isObj(x.data) && fits(x.data));
  let hit = found[0];
  need(found.length < 2, 'That page has more than one saved copy');
  if (!hit && tool === 'planner' && seed) {   // never edited: start from the week built into the page
    const k = /['"]([\w-]*planner:draft\d*)['"]/.exec(html)?.[1];
    if (k) hit = { k, wrap: {}, data: structuredClone(seed) };
  }
  need(hit, 'That page has no saved data yet. Change something on it once, then try again');
  const note = run(hit.data, ops, ctx).join('; ');
  const json = JSON.stringify(hit.data);
  out[hit.k] = hit.wrap ? JSON.stringify({ ...hit.wrap, json, at: now }) : json;
  return { items: out, note };
}
