// Shidner — site shell: sign-in, page tree, page frames with synced saved data, admin.
import { initializeApp } from 'https://www.gstatic.com/firebasejs/12.19.0/firebase-app.js';
import {
  getAuth, onAuthStateChanged, signInWithEmailAndPassword, createUserWithEmailAndPassword,
  signOut, updatePassword, reauthenticateWithCredential, EmailAuthProvider,
} from 'https://www.gstatic.com/firebasejs/12.19.0/firebase-auth.js';
import {
  getFirestore, doc, getDoc, getDocs, setDoc, updateDoc, collection, query, where,
  writeBatch, runTransaction, serverTimestamp, onSnapshot,
} from 'https://www.gstatic.com/firebasejs/12.19.0/firebase-firestore.js';
import { firebaseConfig, ADMIN_USERNAME, USER_EMAIL_DOMAIN } from './firebase-config.js';
import { toSheet, plannerSeed, hash } from './sheet-export.js?v=2';
import { TOOLS, EntryError, applyEntry } from './sheet-inbox.js?v=1';

// ---------------------------------------------------------------- helpers
const $ = (sel, root = document) => root.querySelector(sel);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const CHUNK = 250000;                 // characters per Firestore document (stays under the 1 MiB limit)
const MAX_DATA_CHUNKS = 16;           // saved data per page tops out around 4 MB (browser localStorage holds ~5 MB)
const LIVE_KEY_RE = /^[A-Za-z0-9_~-]{1,200}$/;   // item names on a page edited together
const MAX_LIVE_ITEM = 50000;          // characters per item; firestore.rules has the same limit
const CLIENT = Math.random().toString(36).slice(2, 8);
const USERNAME_RE = /^[a-z0-9][a-z0-9_-]{2,23}$/;

const chunk = (s, n = CHUNK) => { const out = []; for (let i = 0; i < s.length; i += n) out.push(s.slice(i, i + n)); return out.length ? out : ['']; };
const emailFor = u => `${u}@${USER_EMAIL_DOMAIN}`;
const usernameOf = user => (user?.email || '').split('@')[0];
const lsGet = (k, d) => { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };
const fmtDate = ts => { const d = ts?.toDate?.(); return d ? d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '—'; };
const slugify = s => s.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/ß/g, 'ss')
  .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'page';

let awake = null, askingAwake = false;   // screen lock state, used by keepAwake
let toastTimer;
function toast(msg, ms = 2600) {
  const t = $('#toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, ms);
}
function show(id) {
  for (const s of ['#splash', '#setup', '#login', '#app']) $(s).hidden = s !== id;
}
function friendlyError(err) {
  const code = err?.code || '';
  const map = {
    'auth/invalid-credential': 'Wrong username or password.',
    'auth/wrong-password': 'Wrong username or password.',
    'auth/user-not-found': 'Wrong username or password.',
    'auth/invalid-email': 'That username has characters that aren’t allowed.',
    'auth/email-already-in-use': 'That username is taken.',
    'auth/weak-password': 'Passwords need at least 6 characters.',
    'auth/too-many-requests': 'Too many attempts. Wait a minute and try again.',
    'auth/network-request-failed': 'Can’t reach the server. Check your connection.',
    'auth/operation-not-allowed': 'Accounts aren’t switched on yet: enable Email/Password sign-in in Firebase.',
    'auth/requires-recent-login': 'Please sign out and back in, then try again.',
    'permission-denied': 'Permission denied. If you just set up Firebase, check that the rules are published.',
    'unavailable': 'Can’t reach the database. Check your connection.',
  };
  return map[code] || map[code.replace(/^firestore\//, '')] || (err?.message ? `Something went wrong (${code || err.message}).` : 'Something went wrong.');
}

// ---------------------------------------------------------------- state
const S = {
  user: null, username: '', isAdmin: false,
  pages: [],             // [{id, title, folder, order, hidden, n, legacyKeys, shareWith, shareFrom, shareFromName, updatedAt}]
  htmlCache: new Map(),  // id -> {stamp, html}
  frame: null,           // the open page: {pageId, token, el, savedJSON, rev, n, pending, pendingJSON, saving, timer}
  route: '',
};
let auth, db;
let loginNotice = '';

// ---------------------------------------------------------------- boot
function configured() {
  return firebaseConfig && firebaseConfig.apiKey && !String(firebaseConfig.apiKey).startsWith('PASTE');
}
if (!configured()) {
  show('#setup');
} else {
  const app = initializeApp(firebaseConfig);
  auth = getAuth(app);
  db = getFirestore(app);
  wireLogin();
  wireApp();
  onAuthStateChanged(auth, user => { onAuth(user).catch(err => fatal(err)); });
}

function fatal(err) {
  console.error(err);
  show('#login');
  setLoginError(friendlyError(err));
}

async function onAuth(user) {
  S.user = user;
  closeFrame(true);
  resetExport();
  if (!user) {
    S.pages = []; show('#login'); setMode('signin');
    if (loginNotice) { setLoginError(loginNotice); loginNotice = ''; }
    return;
  }
  S.username = usernameOf(user);
  S.isAdmin = S.username === ADMIN_USERNAME;
  const ok = await ensureProfile(user);
  if (!ok) return;
  await loadPages();
  show('#app');
  $('#nav-account').textContent = S.username;
  $('#nav-admin').hidden = !S.isAdmin;
  renderTree();
  route();
  startExport();
}

async function ensureProfile(user) {
  const ref = doc(db, 'users', user.uid);
  const snap = await getDoc(ref);
  if (!snap.exists()) {
    await setDoc(ref, { username: S.username, status: 'active', createdAt: serverTimestamp(), lastSeen: serverTimestamp() });
    return true;
  }
  if (snap.data().status !== 'active') {
    loginNotice = 'This account has been deleted.';
    await signOut(auth);
    return false;
  }
  updateDoc(ref, { lastSeen: serverTimestamp() }).catch(() => {});
  return true;
}

// ---------------------------------------------------------------- login
let mode = 'signin';
function setMode(m) {
  mode = m;
  const up = m === 'signup';
  $('#tab-signin').setAttribute('aria-selected', String(!up));
  $('#tab-signup').setAttribute('aria-selected', String(up));
  $('#confirm-wrap').hidden = !up;
  $('#signup-hint').hidden = !up;
  $('#login-pass').autocomplete = up ? 'new-password' : 'current-password';
  $('#login-submit').textContent = up ? 'Create account' : 'Sign in';
  setLoginError('');
}
function setLoginError(msg) {
  const e = $('#login-error');
  e.textContent = msg || ''; e.hidden = !msg;
}
function wireLogin() {
  $('#tab-signin').addEventListener('click', () => setMode('signin'));
  $('#tab-signup').addEventListener('click', () => setMode('signup'));
  $('#login-form').addEventListener('submit', async e => {
    e.preventDefault();
    const username = $('#login-user').value.trim().toLowerCase();
    const pass = $('#login-pass').value;
    if (!username || !pass) return setLoginError('Enter a username and password.');
    const btn = $('#login-submit');
    try {
      if (mode === 'signup') {
        if (!USERNAME_RE.test(username)) return setLoginError('Usernames use 3–24 lowercase letters, numbers, hyphens or underscores, starting with a letter or number.');
        if (pass.length < 6) return setLoginError('Passwords need at least 6 characters.');
        if (pass !== $('#login-pass2').value) return setLoginError('The two passwords don’t match.');
        btn.disabled = true;
        await createUserWithEmailAndPassword(auth, emailFor(username), pass);
      } else {
        btn.disabled = true;
        await signInWithEmailAndPassword(auth, emailFor(username), pass);
      }
      $('#login-pass').value = ''; $('#login-pass2').value = '';
    } catch (err) {
      setLoginError(friendlyError(err));
    } finally {
      btn.disabled = false;
    }
  });
}

// ---------------------------------------------------------------- app chrome
function wireApp() {
  $('#signout').addEventListener('click', async () => {
    await flushSave();
    await settleLive();
    await signOut(auth);
    location.hash = '#/';
  });
  $('#menu-btn').addEventListener('click', () => setNav(!$('#app').classList.contains('nav-open')));
  $('#scrim').addEventListener('click', () => setNav(false));
  $('#filter').addEventListener('input', () => renderTree());
  $('#tree').addEventListener('click', e => {
    const btn = e.target.closest('.folder > button');
    if (btn) {
      const li = btn.parentElement;
      const open = li.getAttribute('aria-expanded') !== 'true';
      li.setAttribute('aria-expanded', String(open));
      btn.setAttribute('aria-expanded', String(open));
      const collapsed = new Set(lsGet('shidner:collapsed', []));
      open ? collapsed.delete(li.dataset.path) : collapsed.add(li.dataset.path);
      lsSet('shidner:collapsed', [...collapsed]);
      return;
    }
    if (e.target.closest('a')) setNav(false);
  });
  window.addEventListener('hashchange', route);
  window.addEventListener('message', onFrameMessage);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushSave().then(exportWaiting);
    else comeBack();
  });
  window.addEventListener('focus', comeBack);
  document.addEventListener('visibilitychange', keepAwake);
  window.addEventListener('click', keepAwake, true);
  keepAwake();
  window.addEventListener('beforeunload', e => {
    const f = S.frame;
    if (f && (f.pending || f.saving || f.liveBusy)) { flushSave(); e.preventDefault(); e.returnValue = ''; }
  });
}

// Keeps a phone or tablet from dimming and locking while the site is on screen. The phone drops the
// lock whenever the site goes out of view, and some only grant it after a tap, so this runs again on
// every return and tap (the page frame reports its own taps, which don't reach the shell).
async function keepAwake() {
  if (askingAwake || (awake && !awake.released) || document.visibilityState !== 'visible') return;
  if (!navigator.wakeLock || !matchMedia('(pointer: coarse)').matches) return;
  askingAwake = true;
  try { awake = await navigator.wakeLock.request('screen'); }
  catch {}                                    // refused, e.g. battery saver; the next tap tries again
  finally { askingAwake = false; }
}

function setNav(open) {
  $('#app').classList.toggle('nav-open', open);
  $('#menu-btn').setAttribute('aria-expanded', String(open));
  $('#scrim').hidden = !open;
}
function setSync(state, text) {
  const el = $('#sync');
  el.dataset.state = state;
  el.textContent = text || '';
}

// ---------------------------------------------------------------- pages registry
async function loadPages() {
  const col = collection(db, 'pages');
  const snap = await getDocs(S.isAdmin ? col : query(col, where('hidden', '==', false)));
  const byId = new Map(snap.docs.map(d => [d.id, { id: d.id, ...d.data() }]));
  if (!S.isAdmin) {
    // Pages the admin shared with this user, hidden ones included.
    try {
      const shared = await getDocs(query(col, where('shareWith', 'array-contains', S.username)));
      for (const d of shared.docs) byId.set(d.id, { id: d.id, ...d.data() });
    } catch (err) { console.warn('Shared pages not loaded:', err); }
    // Pages this user edits together with the admin.
    try {
      const joint = await getDocs(query(col, where('editWith', 'array-contains', S.username)));
      for (const d of joint.docs) byId.set(d.id, { id: d.id, ...d.data() });
    } catch (err) { console.warn('Pages edited together not loaded:', err); }
  }
  S.pages = [...byId.values()];
  sortPages();
}
// A page with "Edits with" names keeps one live copy that the admin and those people all change.
// Anyone in "Shared with" can watch that copy.
const listed = (p, field) => Array.isArray(p?.[field]) && p[field].includes(S.username);
const liveEdit = p => !!p?.editWith?.length && (S.isAdmin || listed(p, 'editWith'));
const liveView = p => liveEdit(p) || (!!p?.editWith?.length && listed(p, 'shareWith'));
// A page shared with this user opens the sharer's saved data, read-only.
const sharedView = p => !!(p && !liveView(p) && p.shareFrom && p.shareFrom !== S.user?.uid
  && Array.isArray(p.shareWith) && p.shareWith.includes(S.username));
const pageTag = p => liveEdit(p) ? 'live' : sharedView(p) || liveView(p) ? 'read-only'
  : S.isAdmin && p.hidden && p.shareWith?.length ? 'shared' : p.hidden ? 'hidden' : '';
function sortPages() {
  S.pages.sort((a, b) => (a.order ?? 999) - (b.order ?? 999) || String(a.title).localeCompare(String(b.title)));
}
// Tools with their own address in this repo, because they need what a page frame can't have (GPS, offline
// use, room for photos). Only the admin sees them listed; the address itself is open to anyone.
const TOOLS_HERE = [{ id: 'trail-reports', title: 'Trail Reports', folder: 'Tools', order: 190, href: 'trail/' }];
const listedPages = () => S.isAdmin ? [...S.pages, ...TOOLS_HERE] : S.pages;
const pageHref = p => p.href || `#/p/${encodeURIComponent(p.id)}`;
const pageById = id => S.pages.find(p => p.id === id);
const folderParts = p => String(p.folder || '').split('/').map(s => s.trim()).filter(Boolean);

function buildTree(pages) {
  const root = { name: '', path: '', folders: new Map(), pages: [], min: Infinity };
  for (const p of pages) {
    let node = root;
    node.min = Math.min(node.min, p.order ?? 999);
    let path = '';
    for (const part of folderParts(p)) {
      path = path ? `${path}/${part}` : part;
      if (!node.folders.has(part)) node.folders.set(part, { name: part, path, folders: new Map(), pages: [], min: Infinity });
      node = node.folders.get(part);
      node.min = Math.min(node.min, p.order ?? 999);
    }
    node.pages.push(p);
  }
  return root;
}
function countPages(node) {
  let n = node.pages.length;
  for (const f of node.folders.values()) n += countPages(f);
  return n;
}
// Folders and pages share one ordering: each folder sorts by its lowest page order.
function entries(node) {
  const items = [
    ...[...node.folders.values()].map(f => ({ kind: 'folder', order: f.min, title: f.name, node: f })),
    ...node.pages.map(p => ({ kind: 'page', order: p.order ?? 999, title: p.title, page: p })),
  ];
  return items.sort((a, b) => a.order - b.order || a.title.localeCompare(b.title));
}

const CARET = '<svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d="M1 3l4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>';
function renderTree() {
  const q = $('#filter').value.trim().toLowerCase();
  const pages = listedPages().filter(p => !q || `${p.title} ${p.folder || ''}`.toLowerCase().includes(q));
  const collapsed = new Set(lsGet('shidner:collapsed', []));
  const current = S.route.startsWith('#/p/') ? decodeURIComponent(S.route.slice(4)) : '';
  const renderNode = node => '<ul>' + entries(node).map(e => {
    if (e.kind === 'folder') {
      const open = q ? true : !collapsed.has(e.node.path);
      return `<li class="folder" data-path="${esc(e.node.path)}" aria-expanded="${open}">`
        + `<button type="button" aria-expanded="${open}">${CARET}<span>${esc(e.node.name)}</span><span class="count">${countPages(e.node)}</span></button>`
        + renderNode(e.node) + '</li>';
    }
    const p = e.page;
    const tag = pageTag(p);
    return `<li><a href="${esc(pageHref(p))}" class="${p.hidden && S.isAdmin ? 'is-hidden' : ''}"${p.id === current ? ' aria-current="page"' : ''}>`
      + `<span>${esc(p.title)}</span>${tag ? `<span class="tag">${tag}</span>` : ''}</a></li>`;
  }).join('') + '</ul>';
  $('#tree').innerHTML = pages.length ? renderNode(buildTree(pages))
    : `<p class="empty">${q ? 'No pages match.' : (S.isAdmin ? 'No pages yet. Add some in Admin.' : 'No pages yet.')}</p>`;
}

// ---------------------------------------------------------------- routing
async function route() {
  if (!S.user) return;
  const h = location.hash || '#/';
  S.route = h;
  for (const v of ['home', 'page', 'admin', 'account']) $('#view-' + v).hidden = true;
  $('#nav-admin').removeAttribute('aria-current');
  $('#nav-account').removeAttribute('aria-current');
  renderTree();
  if (h.startsWith('#/p/')) {
    const id = decodeURIComponent(h.slice(4));
    $('#view-page').hidden = false;
    await openPage(id);
    return;
  }
  await closeFrame();
  setSync('idle', '');
  if (h === '#/admin' && S.isAdmin) {
    $('#crumb').textContent = 'Admin';
    $('#nav-admin').setAttribute('aria-current', 'page');
    $('#view-admin').hidden = false;
    renderAdmin();
  } else if (h === '#/account') {
    $('#crumb').textContent = 'Account';
    $('#nav-account').setAttribute('aria-current', 'page');
    $('#view-account').hidden = false;
    renderAccount();
  } else {
    $('#crumb').textContent = '';
    $('#view-home').hidden = false;
    renderHome();
  }
}

function renderHome() {
  const tops = entries(buildTree(listedPages()));
  const loose = tops.filter(e => e.kind === 'page').map(e => e.page);
  const groups = tops.filter(e => e.kind === 'folder').map(e => ({ name: e.node.name, pages: flatten(e.node) }));
  if (loose.length) groups.unshift({ name: 'Pages', pages: loose });
  const tile = p => {
    const sub = folderParts(p).slice(1).join(' / ');
    const label = [sub, pageTag(p)].filter(Boolean).join(' · ');
    return `<a class="tile" href="${esc(pageHref(p))}"><strong>${esc(p.title)}</strong>${label ? `<span>${esc(label)}</span>` : ''}</a>`;
  };
  $('#view-home').innerHTML = `<div class="hero"><h1>Welcome, ${esc(S.username)}</h1><p>${S.pages.length} page${S.pages.length === 1 ? '' : 's'} in the lab.</p></div>`
    + groups.map(g => `<section class="group"><h2>${esc(g.name)}</h2><div class="cards">${g.pages.map(tile).join('')}</div></section>`).join('')
    + (S.pages.length ? '' : `<p class="group">${S.isAdmin ? 'Nothing here yet. Open <a href="#/admin">Admin</a> to import your pages.' : 'Nothing here yet.'}</p>`);
}
function flatten(node) {
  const out = [];
  for (const e of entries(node)) e.kind === 'page' ? out.push(e.page) : out.push(...flatten(e.node));
  return out;
}

// ---------------------------------------------------------------- page HTML
async function loadPageHtml(page) {
  const stamp = `${page.updatedAt?.seconds ?? ''}:${page.n ?? ''}`;
  const hit = S.htmlCache.get(page.id);
  if (hit && hit.stamp === stamp) return hit.html;
  const snap = await getDocs(collection(db, 'pages', page.id, 'chunks'));
  const parts = snap.docs.map(d => ({ i: Number(d.id), html: d.data().html || '' })).sort((a, b) => a.i - b.i);
  const n = page.n ?? parts.length;
  const html = parts.filter(p => p.i < n).map(p => p.html).join('');
  S.htmlCache.set(page.id, { stamp, html });
  return html;
}

// ---------------------------------------------------------------- saved data (per user, per page)
const dataRef = (pageId, i = 0, uid = S.user.uid) => doc(db, 'users', uid, 'pageData', i ? `${pageId}~${i}` : pageId);

async function loadUserData(pageId, uid = S.user.uid, get = getDoc) {
  const meta = await get(dataRef(pageId, 0, uid));
  if (!meta.exists()) return { exists: false, items: {}, rev: null, n: 0 };
  const m = meta.data();
  const n = Math.max(1, m.n || 1);
  const rest = await Promise.all(Array.from({ length: n - 1 }, (_, k) => get(dataRef(pageId, k + 1, uid))));
  const json = [m.c0 || '', ...rest.map(s => (s.exists() ? s.data().c || '' : ''))].join('');
  let items = {};
  try { items = JSON.parse(json || '{}') || {}; } catch { items = {}; }
  return { exists: true, items, rev: m.rev || null, n };
}

// Works with a batch or a transaction.
function putUserData(batch, pageId, json, prevN) {
  const parts = chunk(json);
  if (parts.length > MAX_DATA_CHUNKS) throw Object.assign(new Error('too large'), { code: 'too-large' });
  const rev = `${Date.now().toString(36)}-${CLIENT}`;
  batch.set(dataRef(pageId), { n: parts.length, c0: parts[0], rev, updatedAt: serverTimestamp() });
  for (let i = 1; i < parts.length; i++) batch.set(dataRef(pageId, i), { c: parts[i] });
  for (let i = parts.length; i < prevN; i++) batch.delete(dataRef(pageId, i));
  return { rev, n: parts.length };
}
async function saveUserData(pageId, json, prevN) {
  const batch = writeBatch(db);
  const res = putUserData(batch, pageId, json, prevN);
  await batch.commit();
  return res;
}

// ---------------------------------------------------------------- the page frame
// Pages run in a sandboxed iframe with no access to this site's login. Their localStorage is
// replaced by an in-memory copy of the user's saved data; every change is posted back here and
// written to Firestore, so it follows the user to any browser.
// A shared page gets the sharer's data instead, read-only: window.shidner tells the page so, and
// nothing it changes is saved.
// A page edited together also gets window.shidner.live: on(fn) is called with {full, ops} (every item
// first, then changes as people make them) and set(ops) writes. ops maps an item name to a string, or
// to null to delete it.
// The nSuns page also gets window.shidner.pacts(id, {date, exercise}) when the admin is signed in. It adds
// one workout to the admin's Pacts page and resolves to {ok, result}.
function shimScript(token, items, parentOrigin, info) {
  const safe = v => JSON.stringify(v).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
  const data = safe(items);
  return `<script>(function(){
var TOKEN=${JSON.stringify(token)},PARENT=${JSON.stringify(parentOrigin)},data=${data},timer=null,RO=${info.readOnly ? 'true' : 'false'};
var info=${safe(info)},heard=null;
if(info.live)info.live=Object.freeze({
on:function(fn){heard=fn;parent.postMessage({shidner:TOKEN,type:'live-on'},PARENT);},
set:function(ops){if(!RO)parent.postMessage({shidner:TOKEN,type:'live-set',ops:ops},PARENT);}});
var asked={};
if(info.pacts)info.pacts=function(id,entry){return new Promise(function(done){asked[id]=done;parent.postMessage({shidner:TOKEN,type:'pacts',id:id,entry:entry},PARENT);});};
window.addEventListener('message',function(e){var d=e.data;if(e.source!==parent||!d||d.shidner!==TOKEN)return;
if(d.pacts){var done=asked[d.pacts];delete asked[d.pacts];if(done)done({ok:!!d.ok,result:String(d.result||'')});return;}
if(heard)heard({full:!!d.full,ops:d.ops});});
try{Object.defineProperty(window,'shidner',{value:Object.freeze(info),configurable:true});}catch(e){}
var own=function(k){return Object.prototype.hasOwnProperty.call(data,k);};
function send(){clearTimeout(timer);timer=null;if(RO)return;try{parent.postMessage({shidner:TOKEN,type:'set',items:data},PARENT);}catch(e){}}
function soon(){clearTimeout(timer);timer=setTimeout(send,250);}
var api={
getItem:function(k){k=String(k);return own(k)?data[k]:null;},
setItem:function(k,v){k=String(k);v=String(v);if(data[k]===v)return;data[k]=v;soon();},
removeItem:function(k){k=String(k);if(!own(k))return;delete data[k];soon();},
clear:function(){data={};soon();},
key:function(i){var ks=Object.keys(data);return i>=0&&i<ks.length?ks[i]:null;}};
var store=new Proxy(api,{
get:function(t,p){if(p==='length')return Object.keys(data).length;if(typeof p!=='string'||p in t)return t[p];return own(p)?data[p]:undefined;},
set:function(t,p,v){if(typeof p==='string')api.setItem(p,v);return true;},
deleteProperty:function(t,p){api.removeItem(p);return true;},
has:function(t,p){return p in t||own(p);},
ownKeys:function(){return Object.keys(data);},
getOwnPropertyDescriptor:function(t,p){if(own(p))return{value:data[p],writable:true,enumerable:true,configurable:true};}});
var mem={},sess={getItem:function(k){return Object.prototype.hasOwnProperty.call(mem,k)?mem[k]:null;},setItem:function(k,v){mem[String(k)]=String(v);},removeItem:function(k){delete mem[k];},clear:function(){mem={};},key:function(i){return Object.keys(mem)[i]||null;},get length(){return Object.keys(mem).length;}};
try{Object.defineProperty(window,'localStorage',{value:store,configurable:true});}catch(e){}
try{Object.defineProperty(window,'sessionStorage',{value:sess,configurable:true});}catch(e){}
window.addEventListener('pagehide',function(){if(timer)send();});
var lastTitle=null;function sendTitle(){var t=String(document.title||'');if(t===lastTitle)return;lastTitle=t;try{parent.postMessage({shidner:TOKEN,type:'title',title:t},PARENT);}catch(e){}}
try{var td=Object.getOwnPropertyDescriptor(Document.prototype,'title');Object.defineProperty(document,'title',{configurable:true,enumerable:true,get:function(){return td.get.call(document);},set:function(v){td.set.call(document,v);sendTitle();}});}catch(e){}
document.addEventListener('DOMContentLoaded',sendTitle);
window.addEventListener('click',function(){parent.postMessage({shidner:TOKEN,type:'tap'},PARENT);},true);
document.addEventListener('click',function(e){var a=e.target&&e.target.closest&&e.target.closest('a[href]');if(!a||a.target)return;var h=a.getAttribute('href')||'';if(/^(https?:|mailto:|tel:)/i.test(h)){a.target='_blank';a.rel='noopener';}},true);
})();<\/script>`;
}
function injectShim(html, shim) {
  const head = /<head[^>]*>/i.exec(html);
  if (head) return html.slice(0, head.index + head[0].length) + shim + html.slice(head.index + head[0].length);
  const root = /<html[^>]*>/i.exec(html);
  if (root) return html.slice(0, root.index + root[0].length) + '<head>' + shim + '</head>' + html.slice(root.index + root[0].length);
  return shim + html;
}

function pageStatus(title, text) {
  const el = $('#page-status');
  el.innerHTML = `<h2>${esc(title)}</h2>${text ? `<p>${esc(text)}</p>` : ''}`;
  el.hidden = false;
}

let openSeq = 0;
async function openPage(id, opts = {}) {
  const seq = ++openSeq;
  const page = pageById(id);
  $('#crumb').textContent = page ? [...folderParts(page), page.title].join(' / ') : '';
  if (!opts.reload) await closeFrame();
  if (!page) { pageStatus('Page not found', 'It may have been removed or hidden.'); setSync('idle', ''); return; }
  if (!opts.reload) { pageStatus('Loading…'); setSync('idle', ''); }
  try {
    const shared = sharedView(page), live = liveView(page);
    const [html, data] = await Promise.all([loadPageHtml(page), loadUserData(id, shared ? page.shareFrom : S.user.uid)]);
    if (seq !== openSeq) return;
    let items = data.items;
    let migrated = false;
    if (!shared && !data.exists && Array.isArray(page.legacyKeys)) {
      // One-time import of data the old site kept in this browser's own storage.
      for (const k of page.legacyKeys) {
        try { const v = localStorage.getItem(k); if (v != null) { items[k] = v; migrated = true; } } catch {}
      }
    }
    mountFrame(page, html, items, data, shared, live);
    if (migrated) {
      S.frame.pending = items; S.frame.pendingJSON = JSON.stringify(items);
      await doSave();
      toast('Imported your saved data from this browser.');
    }
  } catch (err) {
    if (seq !== openSeq) return;
    console.error(err);
    pageStatus('Couldn’t open this page', friendlyError(err));
    setSync('error', 'Not loaded');
  }
}

function mountFrame(page, html, items, data, shared = false, live = false) {
  const token = (crypto.randomUUID ? crypto.randomUUID() : String(Math.random()).slice(2)) + CLIENT;
  const el = document.createElement('iframe');
  el.title = page.title;
  el.setAttribute('sandbox', 'allow-scripts allow-forms allow-modals allow-popups allow-popups-to-escape-sandbox allow-downloads');
  el.setAttribute('allow', 'clipboard-write; fullscreen');
  const readOnly = shared || (live && !liveEdit(page));
  const pacts = sendsToPacts(page) && !readOnly;
  const info = { readOnly, owner: shared ? (page.shareFromName || '') : S.username, user: S.username, live, ...(pacts ? { pacts } : {}) };
  el.srcdoc = injectShim(html, shimScript(token, items, location.origin, info));
  const host = $('#frame-host');
  S.frame?.unsub?.();
  host.replaceChildren(el);
  $('#page-status').hidden = true;
  document.title = page.title;
  S.frame = {
    pageId: page.id, token, el, savedJSON: JSON.stringify(items), rev: data.rev, n: data.n,
    pending: null, pendingJSON: null, saving: false, timer: null, again: false,
    readOnly, pacts, dataUid: shared ? page.shareFrom : S.user.uid,
    live, liveItems: null, liveBusy: 0, heard: false, unsub: null,
  };
  if (live) startLive(S.frame);
  else if (shared) setSync('idle', `Read-only${page.shareFromName ? ` · ${page.shareFromName}` : ''}`);
  else setSync('saved', data.exists ? 'Saved' : 'Synced');
}

// ---------------------------------------------------------------- pages edited together
// One Firestore document per item at pages/<id>/live/<item>, so two people changing different things
// never overwrite each other. The listener passes other people's changes to the page as they happen.
function liveStatus(f) {
  if (S.frame !== f) return;
  if (f.liveBusy) setSync('saving', navigator.onLine ? 'Saving…' : 'Offline · will save');
  else if (f.liveItems) setSync('saved', f.readOnly ? 'Live · read-only' : 'Live');
  else setSync('pending', 'Connecting…');
}
function postLive(f, ops, full) {
  // The sandboxed page has no origin of its own, so '*' is the only target that reaches it.
  f.el.contentWindow?.postMessage({ shidner: f.token, ops, full }, '*');
}
function startLive(f) {
  liveStatus(f);
  f.unsub = onSnapshot(collection(db, 'pages', f.pageId, 'live'), { includeMetadataChanges: true }, snap => {
    if (S.frame !== f || (!f.liveItems && snap.metadata.fromCache)) return;   // wait for the server's copy
    const first = !f.liveItems, ops = {};
    const changes = first ? snap.docs.map(d => ({ type: 'added', doc: d })) : snap.docChanges({ includeMetadataChanges: true });
    f.liveItems ??= {};
    for (const ch of changes) {
      const k = ch.doc.id;
      if (ch.type === 'removed') { delete f.liveItems[k]; ops[k] = null; continue; }
      f.liveItems[k] = String(ch.doc.data().v ?? '');
      if (!ch.doc.metadata.hasPendingWrites) ops[k] = f.liveItems[k];   // the page already has its own changes
    }
    if (f.heard) {
      if (first) postLive(f, f.liveItems, true);
      else if (Object.keys(ops).length) postLive(f, ops, false);
    }
    liveStatus(f);
    if (!first && Object.keys(ops).length) exportSoon(f.pageId);
  }, err => {
    console.error(err);
    if (S.frame !== f) return;
    f.unsub = null; f.el.remove();
    pageStatus('Couldn’t open the live copy', friendlyError(err));
    setSync('error', 'Not loaded');
  });
}
async function writeLive(f, ops) {
  const list = Object.entries(ops).filter(([k, v]) => LIVE_KEY_RE.test(k) && (v === null || (typeof v === 'string' && v.length <= MAX_LIVE_ITEM)));
  if (list.length < Object.keys(ops).length) toast('Part of that change is too large to save.', 5000);
  if (!list.length) return;
  f.liveBusy++; liveStatus(f);
  try {
    const jobs = [];
    for (let i = 0; i < list.length; i += 20) {
      const batch = writeBatch(db);
      for (const [k, v] of list.slice(i, i + 20)) {
        const ref = doc(db, 'pages', f.pageId, 'live', k);
        v === null ? batch.delete(ref) : batch.set(ref, { v, by: S.username, at: serverTimestamp() });
      }
      jobs.push(batch.commit());
    }
    await Promise.all(jobs);
  } catch (err) {
    console.error(err);
    toast(`Not saved. ${friendlyError(err)}`, 6000);
  } finally { f.liveBusy--; liveStatus(f); }
}
// Leaving the site drops writes that haven't reached the server, so give them a moment.
async function settleLive(ms = 4000) {
  const end = Date.now() + ms;
  while (S.frame?.liveBusy && Date.now() < end) await new Promise(r => setTimeout(r, 100));
}

async function closeFrame(silent) {
  if (S.frame) {
    S.frame.unsub?.();
    if (!silent) await flushSave();
    clearTimeout(S.frame.timer);
    if (!silent) exportWaiting();
    S.frame = null;
  }
  $('#frame-host').replaceChildren();
  document.title = 'Shidner';
}

function onFrameMessage(e) {
  const f = S.frame;
  if (!f || e.source !== f.el.contentWindow) return;
  const d = e.data;
  if (!d || d.shidner !== f.token) return;
  if (d.type === 'tap') { keepAwake(); return; }
  if (d.type === 'title') {                  // the page's own title (e.g. a running clock) goes on the browser tab
    if (typeof d.title === 'string') document.title = d.title.trim().slice(0, 120) || pageById(f.pageId)?.title || 'Shidner';
    return;
  }
  if (f.live && d.type === 'live-on') {
    f.heard = true;
    if (f.liveItems) postLive(f, f.liveItems, true);
    return;
  }
  if (f.live && d.type === 'live-set') {
    if (!f.readOnly && d.ops && typeof d.ops === 'object') writeLive(f, d.ops);
    return;
  }
  if (d.type === 'pacts') {
    if (f.pacts) workoutToPacts(f, d);
    return;
  }
  if (d.type !== 'set' || typeof d.items !== 'object' || f.readOnly) return;
  const json = JSON.stringify(d.items);
  if (json === (f.pendingJSON ?? f.savedJSON)) return;
  f.pending = d.items; f.pendingJSON = json;
  setSync('pending', 'Unsaved');
  clearTimeout(f.timer);
  f.timer = setTimeout(doSave, 700);
}

async function doSave() {
  const f = S.frame;
  if (!f || !f.pending) return;
  if (f.saving) { f.again = true; return f.saving; }
  clearTimeout(f.timer);
  const json = f.pendingJSON, pageId = f.pageId;
  f.pending = null; f.pendingJSON = null;
  setSync('saving', 'Saving…');
  f.saving = (async () => {
    try {
      const res = await saveUserData(pageId, json, f.n || 0);
      f.savedJSON = json; f.rev = res.rev; f.n = res.n;
      if (S.frame === f && !f.pending) setSync('saved', 'Saved');
      exportSoon(pageId);
    } catch (err) {
      console.error(err);
      if (err.code === 'too-large') {
        setSync('error', 'Too large to save');
        toast('This page’s data is too large to save to your account.', 5000);
      } else if (S.frame === f) {
        if (!f.pending) { f.pending = JSON.parse(json); f.pendingJSON = json; }
        setSync('error', 'Offline · retrying');
        f.timer = setTimeout(doSave, 5000);
      }
    }
  })();
  await f.saving;
  f.saving = false;
  if (f.again) { f.again = false; await doSave(); }
}
async function flushSave() {
  const f = S.frame;
  if (!f) return;
  if (f.saving) await f.saving;
  if (f.pending) await doSave();
}

// When the tab comes back into view, pick up changes made in another browser.
let lastCheck = 0;
async function checkRemote() {
  const f = S.frame;
  if (!f || f.pending || f.saving || Date.now() - lastCheck < 3000) return;
  lastCheck = Date.now();
  try {
    const snap = await getDoc(dataRef(f.pageId, 0, f.dataUid));
    if (S.frame !== f || f.pending || f.saving) return;
    const rev = snap.exists() ? snap.data().rev : null;
    if (rev && rev !== f.rev) {
      await openPage(f.pageId, { reload: true });
      toast(f.readOnly ? 'Updated with the latest changes.' : 'Updated with changes from another browser.');
    }
  } catch {}
}

// ---------------------------------------------------------------- Google Sheet export (admin only)
// Chosen pages are copied to a Google Sheet, one tab each: at sign-in, and shortly after a change.
// The link holds a key, so it's kept with the admin's own saved data and never in this repo.
// Page ids can't start with "_", so this document never collides with a page's data.
const EXPORT_WAIT = 20000;
const X = { cfg: null, timers: new Map(), queue: Promise.resolve(), status: new Map(), warned: false, inbox: '', inboxAt: 0 };
const exportRef = () => doc(db, 'users', S.user.uid, 'pageData', '_export');
const exportOn = id => !!(S.isAdmin && X.cfg?.link && X.cfg.pages.includes(id) && pageById(id));

function resetExport() {
  X.timers.forEach(clearTimeout);
  Object.assign(X, { cfg: null, timers: new Map(), queue: Promise.resolve(), status: new Map(), warned: false, inbox: '', inboxAt: 0 });
}
async function loadExport() {
  const d = (await getDoc(exportRef())).data() || {};
  X.cfg = { link: d.link || '', pages: Array.isArray(d.pages) ? d.pages : [], sent: d.sent || {} };
  return X.cfg;
}
async function startExport() {
  if (!S.isAdmin) return;
  try {
    await loadExport();
    checkInbox();   // first, so the copies that follow include what it adds
    X.cfg.pages.forEach(id => exportPage(id));
  } catch (err) { console.warn('Sheet export not started:', err); }
}
function exportSoon(id) {
  if (!exportOn(id)) return;
  clearTimeout(X.timers.get(id));
  X.timers.set(id, setTimeout(() => exportPage(id), EXPORT_WAIT));
}
function exportWaiting() { for (const id of [...X.timers.keys()]) exportPage(id); }
// One at a time, always from the saved copy in the database, so the sheet never gets an older version.
function exportPage(id, force = false) {
  clearTimeout(X.timers.get(id)); X.timers.delete(id);
  const cfg = X.cfg;
  return X.queue = X.queue.then(async () => {
    if (X.cfg !== cfg || !exportOn(id)) return;
    try {
      const page = pageById(id);
      const items = page.editWith?.length
        ? Object.fromEntries((await getDocs(collection(db, 'pages', id, 'live'))).docs.map(d => [d.id, String(d.data().v ?? '')]))
        : (await loadUserData(id)).items;
      const body = JSON.stringify(toSheet(page.title, items, plannerSeed(await loadPageHtml(page))));
      const mark = hash(cfg.link + body);
      if (!force && cfg.sent[id] === mark) { X.status.set(id, 'Up to date'); return; }
      // text/plain keeps this a simple request; Apps Script can't answer a CORS preflight.
      const res = await fetch(cfg.link, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body });
      const out = await res.json();
      if (!out.ok) throw new Error(out.error === 'denied' ? 'the key in the link is wrong' : out.error || 'the sheet refused it');
      cfg.sent[id] = mark;
      X.status.set(id, `Sent ${out.rows} rows at ${new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`);
      await setDoc(exportRef(), { sent: { [id]: mark } }, { merge: true });
    } catch (err) {
      console.error('Sheet export:', err);
      X.status.set(id, `Not sent: ${err instanceof TypeError ? 'can’t reach the sheet' : err.message}`);
      if (!X.warned) { X.warned = true; toast('A page didn’t reach the Google Sheet. See Admin.', 5000); }
    }
  }).finally(renderExportStatus);
}

// ---------------------------------------------------------------- Google Sheet inbox (admin only)
// Entries waiting in the sheet's Inbox tab are added to the admin's saved data at sign-in and when the
// tab comes back into view. Each one is saved in the same transaction as a note of its id in
// pageData/_inbox, so it can't go in twice, even with Shidner open in two places.
const INBOX_EVERY = 30000;
const inboxRef = () => doc(db, 'users', S.user.uid, 'pageData', '_inbox');

async function comeBack() {
  await checkRemote();
  if (S.isAdmin && X.cfg?.link && Date.now() - X.inboxAt > INBOX_EVERY) checkInbox();
}
async function callSheet(link, body) {
  const res = await fetch(link, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify(body) });
  return res.json();
}
function checkInbox() {
  const cfg = X.cfg;
  if (!cfg?.link) return;
  X.inboxAt = Date.now();
  return X.queue = X.queue.then(async () => {
    if (X.cfg !== cfg) return;
    const got = await callSheet(cfg.link, { action: 'inbox' });
    if (!got.ok) { X.inbox = got.error === 'bad tab' ? 'The Google script needs its update before entries can come in.' : `Not checked: ${got.error}`; return; }
    const results = [];
    let added = 0;
    for (const row of got.entries) {
      if (X.cfg !== cfg) return;
      let r;
      try { r = await takeEntry(row); if (r.fresh) added++; }
      catch (err) {
        if (!(err instanceof EntryError)) { console.error('Inbox:', err); continue; }   // stays in the sheet for next time
        r = { status: 'error', result: err.message };
      }
      results.push({ id: row.id, status: r.status, result: r.result });
    }
    const bad = results.filter(r => r.status === 'error').length, left = got.entries.length - results.length;
    X.inbox = `Checked at ${new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}${added ? ` · ${added} added` : ''}${bad ? ` · ${bad} couldn’t be added` : ''}${left ? ` · ${left} will be retried` : ''}`;
    if (added || bad) toast(`From your sheet: ${[added && `${added} added`, bad && `${bad} couldn’t be added (see its Inbox tab)`].filter(Boolean).join(', ')}.`, 5000);
    if (results.length) await callSheet(cfg.link, { action: 'inbox-done', results });
  }).catch(err => { console.error('Inbox:', err); X.inbox = 'Not checked: can’t reach the sheet'; }).finally(renderExportStatus);
}
// A workout finished on the nSuns page goes to the admin's own Pacts the same way a sheet entry does.
// Nobody else's page gets this: see info.pacts in mountFrame.
const sendsToPacts = page => S.isAdmin && /nsuns/i.test(page.title);
async function workoutToPacts(f, { id, entry }) {
  const uid = S.user.uid;
  const job = X.queue.then(() => {
    if (!S.isAdmin || S.user?.uid !== uid) throw new EntryError('Signed out');
    if (!/^[a-z0-9]{1,24}$/i.test(id)) throw new EntryError('That workout has no usable id');
    return takeEntry({ id: `nsuns-${id}`, tool: 'pacts', entry: JSON.stringify({ op: 'day', date: entry?.date, exercise: [entry?.exercise || {}] }) });
  });
  X.queue = job.catch(() => {});
  let back;
  try { back = { ok: true, result: (await job).result }; }
  catch (err) {
    if (!(err instanceof EntryError)) console.error('Pacts:', err);
    back = { ok: false, result: err instanceof EntryError ? err.message : friendlyError(err) };
  }
  if (S.frame === f) f.el.contentWindow?.postMessage({ shidner: f.token, pacts: id, ...back }, '*');
}
async function takeEntry(row) {
  const mark = hash(`${row.tool}|${row.entry}`), title = TOOLS[String(row.tool).trim().toLowerCase()];
  const pages = title ? S.pages.filter(p => title.test(String(p.title).trim())) : [];
  if (pages.length !== 1) throw new EntryError(pages.length ? `More than one page is called ${row.tool}` : `No page for “${row.tool}”`);
  const page = pages[0];
  if (page.editWith?.length) throw new EntryError(`${page.title} is edited together with others, which the inbox can’t write to yet`);
  const html = await loadPageHtml(page);
  // If the page is open or opening, put it away first so it can't save an older copy over this.
  const showing = () => S.route.startsWith('#/p/') && decodeURIComponent(S.route.slice(4)) === page.id;
  const wasShowing = showing();
  let out;
  if (wasShowing) {
    await flushSave();
    if (S.frame?.pending) throw new Error('unsaved changes');   // offline; try again later
    openSeq++;
    if (S.frame?.pageId === page.id) await closeFrame();
    pageStatus('Updating…');
  }
  try {
    out = await runTransaction(db, async tx => {
      const seen = (await tx.get(inboxRef())).data()?.done?.[row.id];
      if (seen) {
        if (seen.mark !== mark) throw new EntryError('That ID was already used for a different entry');
        return { status: 'done', result: seen.result };
      }
      const data = await loadUserData(page.id, S.user.uid, ref => tx.get(ref));
      const { items, note } = applyEntry(row, data.items, { html, seed: plannerSeed(html) });
      putUserData(tx, page.id, JSON.stringify(items), data.n);
      tx.set(inboxRef(), { done: { [row.id]: { mark, result: note, page: page.id, at: Date.now() } } }, { merge: true });
      return { status: 'done', result: note, fresh: true };
    });
    if (out.fresh) exportSoon(page.id);
    return out;
  } finally {
    if (showing() && (wasShowing || out?.fresh)) await openPage(page.id, { reload: true });
  }
}

async function renderExport() {
  const box = $('#export-pages');
  try { if (!X.cfg) await loadExport(); } catch (err) { box.innerHTML = `<p class="error">${esc(friendlyError(err))}</p>`; return; }
  $('#export-link').value = X.cfg.link;
  // Before the first save, suggest the tool pages. Pacts has its own export, so it isn't suggested.
  const on = p => X.cfg.link ? X.cfg.pages.includes(p.id) : /^(time|timekeep|trip|trip board|planner|.*week planner)$/i.test(String(p.title).trim());
  box.innerHTML = S.pages.map(p => `<label class="export-row"><input type="checkbox" value="${esc(p.id)}" ${on(p) ? 'checked' : ''}> ${esc(p.title)} <span class="muted" data-status="${esc(p.id)}"></span></label>`).join('');
  renderExportStatus();
  $('#export-form').onsubmit = async e => {
    e.preventDefault();
    const link = $('#export-link').value.trim();
    if (link && !/^https:\/\/script\.google\.com\/\S+\/exec\?key=[^&\s]+$/.test(link)) return toast('The link should look like https://script.google.com/…/exec?key=…', 5000);
    const pages = [...box.querySelectorAll('input:checked')].map(i => i.value);
    try {
      await setDoc(exportRef(), { link, pages, sent: {} });
      X.cfg = { link, pages, sent: {} };
      X.status.clear(); renderExportStatus();
      if (!link) return toast('Export turned off.');
      toast('Saved. Sending now…');
      pages.forEach(id => { X.status.set(id, 'Sending…'); exportPage(id, true); });
      renderExportStatus();
    } catch (err) { toast(friendlyError(err), 5000); }
  };
}
function renderExportStatus() {
  const inbox = $('#inbox-status');
  if (inbox) inbox.textContent = X.inbox;
  document.querySelectorAll('[data-status]').forEach(el => { el.textContent = X.status.get(el.dataset.status) || ''; });
}

// ---------------------------------------------------------------- account
function renderAccount() {
  $('#view-account').innerHTML = `<div class="panel"><h1>Account</h1>
    <p class="note">Signed in as <strong>${esc(S.username)}</strong>${S.isAdmin ? ' (admin)' : ''}.</p>
    <form id="pw-form" class="account-card" novalidate>
      <h2 style="font:400 1.4rem/1 var(--display);letter-spacing:.05em;margin:0 0 14px">Change password</h2>
      <label class="field"><span>Current password</span><input id="pw-old" type="password" autocomplete="current-password"></label>
      <label class="field"><span>New password</span><input id="pw-new" type="password" autocomplete="new-password"></label>
      <label class="field"><span>Confirm new password</span><input id="pw-new2" type="password" autocomplete="new-password"></label>
      <p id="pw-error" class="error" role="alert" hidden></p>
      <button class="btn primary" type="submit">Update password</button>
    </form></div>`;
  $('#pw-form').addEventListener('submit', async e => {
    e.preventDefault();
    const err = $('#pw-error');
    const fail = m => { err.textContent = m; err.hidden = false; };
    err.hidden = true;
    const oldPw = $('#pw-old').value, pw = $('#pw-new').value;
    if (pw.length < 6) return fail('Passwords need at least 6 characters.');
    if (pw !== $('#pw-new2').value) return fail('The two new passwords don’t match.');
    try {
      await reauthenticateWithCredential(S.user, EmailAuthProvider.credential(S.user.email, oldPw));
      await updatePassword(S.user, pw);
      e.target.reset();
      toast('Password updated.');
    } catch (ex) { fail(friendlyError(ex)); }
  });
}

// ---------------------------------------------------------------- admin
async function renderAdmin() {
  const v = $('#view-admin');
  v.innerHTML = `
  <div class="panel">
    <h1>Admin</h1>
    <p class="note">Pages live in the database, not in the GitHub repo, so hidden pages stay private. Every signed-in user sees visible pages; hidden pages are only shown to you.</p>
    <p class="note"><strong>Shared with</strong> lists usernames, separated by commas. They see that page even when it’s hidden, showing <em>your</em> saved data for it, read-only. Leave it empty to share with nobody.</p>
    <p class="note"><strong>Edits with</strong> lists usernames who change a page together with you. The page then has one live copy that you all see and edit at once. It only works on pages built for it, such as Trip board. Have each person create their account before you add their name, so nobody else can claim it.</p>
  </div>
  <div class="panel">
    <h2>Pages</h2>
    <div class="toolbar">
      <label class="btn">Import bundle<input id="import-bundle" type="file" accept=".json,application/json"></label>
      <button id="export-bundle" class="btn" type="button">Export all pages</button>
    </div>
    <form id="add-form" class="addform" novalidate>
      <label class="field"><span>New page: HTML file</span><input id="add-file" type="file" accept=".html,.htm,text/html"></label>
      <label class="field"><span>Title</span><input id="add-title" placeholder="From the file’s title"></label>
      <label class="field"><span>Folder</span><input id="add-folder" placeholder="e.g. Tools" list="folder-list"></label>
      <button class="btn primary" type="submit">Add page</button>
    </form>
    <datalist id="folder-list"></datalist>
    <div class="table-wrap"><table class="grid" id="pages-table"></table></div>
  </div>
  <div class="panel">
    <h2>Google Sheet export</h2>
    <p class="note">Ticked pages are copied to your Google Sheet, one tab each, when you sign in and about 20 seconds after a change. Each copy replaces that page’s tab. Pacts sends its own days to the sheet, so leave it unticked.</p>
    <form id="export-form" novalidate>
      <label class="field"><span>Export link</span><input id="export-link" type="url" autocomplete="off" spellcheck="false" placeholder="https://script.google.com/macros/s/…/exec?key=…"></label>
      <div id="export-pages"></div>
      <button class="btn primary" type="submit">Save and send</button>
    </form>
    <p class="note">Entries waiting in the sheet’s Inbox tab are added to Time, Trips, Planner and Pacts when you sign in or come back to this tab. <span id="inbox-status"></span></p>
  </div>
  <div class="panel">
    <h2>Users</h2>
    <p class="note">Deleting an account signs that person out for good and erases their saved data. The username stays reserved; to remove the login itself, delete it under Authentication in the Firebase console.</p>
    <div class="table-wrap"><table class="grid" id="users-table"><tbody><tr><td class="muted">Loading…</td></tr></tbody></table></div>
  </div>`;
  renderPagesTable();
  wireAdmin();
  renderExport();
  renderUsersTable();
}

function renderPagesTable() {
  const folders = [...new Set(S.pages.map(p => p.folder).filter(Boolean))].sort();
  $('#folder-list').innerHTML = folders.map(f => `<option value="${esc(f)}">`).join('');
  const rows = S.pages.map(p => `<tr data-id="${esc(p.id)}">
      <td><input type="text" data-field="title" value="${esc(p.title)}" aria-label="Title"></td>
      <td><input type="text" data-field="folder" value="${esc(p.folder || '')}" list="folder-list" aria-label="Folder"></td>
      <td><input type="number" data-field="order" value="${esc(p.order ?? '')}" aria-label="Order"></td>
      <td><input type="checkbox" data-field="visible" aria-label="Visible to users" ${p.hidden ? '' : 'checked'}></td>
      <td><input type="text" data-field="share" value="${esc((p.shareWith || []).join(', '))}" placeholder="nobody" aria-label="Shared with (usernames)"></td>
      <td><input type="text" data-field="edit" value="${esc((p.editWith || []).join(', '))}" placeholder="nobody" aria-label="Edits with (usernames)"></td>
      <td class="muted">${p.size ? Math.round(p.size / 1024) + ' KB' : ''}</td>
      <td><div class="actions">
        <a class="btn small" href="#/p/${encodeURIComponent(p.id)}">Open</a>
        <label class="btn small">Replace<input type="file" data-act="replace" accept=".html,.htm,text/html"></label>
        <button class="btn small" type="button" data-act="download">Download</button>
        <button class="btn small danger" type="button" data-act="delete">Delete</button>
      </div></td></tr>`).join('');
  $('#pages-table').innerHTML = `<thead><tr><th>Title</th><th>Folder</th><th>Order</th><th>Visible</th><th>Shared with</th><th>Edits with</th><th>Size</th><th></th></tr></thead>
    <tbody>${rows || '<tr><td colspan="8" class="muted">No pages yet. Import the bundle or add an HTML file.</td></tr>'}</tbody>`;
}

function wireAdmin() {
  const table = $('#pages-table');
  table.addEventListener('change', async e => {
    const tr = e.target.closest('tr[data-id]');
    if (!tr) return;
    const page = pageById(tr.dataset.id);
    const field = e.target.dataset.field;
    try {
      if (e.target.dataset.act === 'replace') {
        const file = e.target.files[0];
        e.target.value = '';
        if (!file) return;
        await savePage({ ...page }, await file.text());
        toast(`Replaced ${page.title}.`);
      } else if (field) {
        const patch = {};
        if (field === 'title') { const t = e.target.value.trim(); if (!t) { e.target.value = page.title; return; } patch.title = t; }
        if (field === 'folder') patch.folder = e.target.value.split('/').map(s => s.trim()).filter(Boolean).join('/');
        if (field === 'order') patch.order = Number(e.target.value) || 0;
        if (field === 'visible') patch.hidden = !e.target.checked;
        if (field === 'share' || field === 'edit') {
          const names = [...new Set(e.target.value.split(/[\s,;]+/).map(n => n.trim().toLowerCase()).filter(Boolean))];
          const bad = names.filter(n => !USERNAME_RE.test(n));
          if (bad.length) { e.target.value = (page[field + 'With'] || []).join(', '); return toast(`Not a username: ${bad.join(', ')}`, 5000); }
          const others = names.filter(n => n !== S.username);
          if (field === 'edit') Object.assign(patch, { editWith: others, shareWith: page.shareWith || [] });   // the rules read both
          else Object.assign(patch, { shareWith: others, shareFrom: S.user.uid, shareFromName: S.username });
          e.target.value = others.join(', ');
        }
        patch.metaUpdatedAt = serverTimestamp();
        await updateDoc(doc(db, 'pages', page.id), patch);
        Object.assign(page, patch);
        sortPages(); renderTree();
        toast(field === 'edit' ? (patch.editWith.length ? `Edited together with ${patch.editWith.join(', ')}.` : 'Only you edit this page.') : field === 'share' ? (patch.shareWith.length ? `Shared with ${patch.shareWith.join(', ')}.` : 'Not shared.') : 'Saved.');
      }
    } catch (err) { toast(friendlyError(err), 5000); }
  });
  table.addEventListener('click', async e => {
    const btn = e.target.closest('button[data-act]');
    if (!btn) return;
    const page = pageById(btn.closest('tr').dataset.id);
    try {
      if (btn.dataset.act === 'download') {
        download(`${page.id}.html`, await loadPageHtml(page), 'text/html');
      } else if (btn.dataset.act === 'delete') {
        if (!confirm(`Delete “${page.title}”? This removes the page for everyone.`)) return;
        await deletePage(page);
        toast(`Deleted ${page.title}.`);
      }
    } catch (err) { toast(friendlyError(err), 5000); }
  });

  $('#add-file').addEventListener('change', async e => {
    const file = e.target.files[0];
    if (!file || $('#add-title').value) return;
    const m = /<title[^>]*>([^<]*)<\/title>/i.exec(await file.text());
    $('#add-title').value = (m ? m[1].trim() : '') || file.name.replace(/\.html?$/i, '');
  });
  $('#add-form').addEventListener('submit', async e => {
    e.preventDefault();
    const file = $('#add-file').files[0];
    if (!file) return toast('Choose an HTML file first.');
    const title = $('#add-title').value.trim() || file.name.replace(/\.html?$/i, '');
    let id = slugify(title), n = 2;
    while (pageById(id)) id = `${slugify(title)}-${n++}`;
    const folder = $('#add-folder').value.split('/').map(s => s.trim()).filter(Boolean).join('/');
    const order = Math.max(0, ...S.pages.map(p => p.order || 0)) + 10;
    try {
      await savePage({ id, title, folder, order, hidden: false }, await file.text());
      e.target.reset();
      toast(`Added ${title}.`);
    } catch (err) { toast(friendlyError(err), 5000); }
  });

  $('#import-bundle').addEventListener('change', async e => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    let bundle;
    try { bundle = JSON.parse(await file.text()); } catch { return toast('That file isn’t a page bundle.'); }
    const list = Array.isArray(bundle?.pages) ? bundle.pages.filter(p => p && p.id && p.title && typeof p.html === 'string') : [];
    if (!list.length) return toast('That file has no pages in it.');
    const clash = list.filter(p => pageById(p.id)).length;
    if (!confirm(`Import ${list.length} page${list.length === 1 ? '' : 's'}?${clash ? ` ${clash} already exist and will be replaced.` : ''}`)) return;
    let done = 0;
    try {
      for (const p of list) {
        toast(`Importing ${++done} of ${list.length}…`, 60000);
        const meta = { id: slugify(p.id), title: String(p.title), folder: String(p.folder || ''), order: Number(p.order) || 0, hidden: !!p.hidden };
        if (Array.isArray(p.legacyKeys)) meta.legacyKeys = p.legacyKeys.map(String);
        if (Array.isArray(p.shareWith)) Object.assign(meta, { shareWith: p.shareWith.map(String), shareFrom: String(p.shareFrom || ''), shareFromName: String(p.shareFromName || '') });
        if (Array.isArray(p.editWith)) meta.editWith = p.editWith.map(String);
        await savePage(meta, p.html);
      }
      toast(`Imported ${list.length} pages.`);
    } catch (err) { toast(`Stopped after ${done - 1} pages: ${friendlyError(err)}`, 6000); }
  });

  $('#export-bundle').addEventListener('click', async () => {
    try {
      toast('Collecting pages…', 60000);
      const pages = [];
      for (const p of S.pages) {
        const entry = { id: p.id, title: p.title, folder: p.folder || '', order: p.order ?? 0, hidden: !!p.hidden, html: await loadPageHtml(p) };
        if (p.legacyKeys) entry.legacyKeys = p.legacyKeys;
        if (p.shareWith?.length) Object.assign(entry, { shareWith: p.shareWith, shareFrom: p.shareFrom || '', shareFromName: p.shareFromName || '' });
        if (p.editWith?.length) entry.editWith = p.editWith;
        pages.push(entry);
      }
      download(`shidner-pages-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify({ format: 'shidner-pages', version: 1, pages }), 'application/json');
      toast(`Exported ${pages.length} pages.`);
    } catch (err) { toast(friendlyError(err), 5000); }
  });
}

async function savePage(meta, html) {
  const parts = chunk(html);
  const prev = pageById(meta.id);
  const prevN = prev?.n || 0;
  const batch = writeBatch(db);
  const record = {
    title: meta.title, folder: meta.folder || '', order: meta.order ?? 0, hidden: !!meta.hidden,
    n: parts.length, size: html.length, updatedAt: serverTimestamp(),
  };
  if (meta.legacyKeys) record.legacyKeys = meta.legacyKeys;
  if (Array.isArray(meta.shareWith)) Object.assign(record, { shareWith: meta.shareWith, shareFrom: meta.shareFrom || '', shareFromName: meta.shareFromName || '' });
  if (Array.isArray(meta.editWith)) record.editWith = meta.editWith;
  batch.set(doc(db, 'pages', meta.id), record);
  parts.forEach((h, i) => batch.set(doc(db, 'pages', meta.id, 'chunks', String(i)), { html: h }));
  for (let i = parts.length; i < prevN; i++) batch.delete(doc(db, 'pages', meta.id, 'chunks', String(i)));
  await batch.commit();
  const fresh = await getDoc(doc(db, 'pages', meta.id));
  const page = { id: meta.id, ...fresh.data() };
  S.pages = S.pages.filter(p => p.id !== meta.id).concat(page);
  S.htmlCache.set(meta.id, { stamp: `${page.updatedAt?.seconds ?? ''}:${page.n ?? ''}`, html });
  sortPages(); renderTree();
  if (!$('#view-admin').hidden) renderPagesTable();
}

async function deletePage(page) {
  // The live copy goes first; Firestore keeps documents under a deleted page otherwise.
  const live = page.editWith ? (await getDocs(collection(db, 'pages', page.id, 'live'))).docs : [];
  for (let i = 0; i < live.length; i += 400) {
    const b = writeBatch(db);
    live.slice(i, i + 400).forEach(d => b.delete(d.ref));
    await b.commit();
  }
  const batch = writeBatch(db);
  for (let i = 0; i < Math.max(1, page.n || 1); i++) batch.delete(doc(db, 'pages', page.id, 'chunks', String(i)));
  batch.delete(doc(db, 'pages', page.id));
  await batch.commit();
  S.pages = S.pages.filter(p => p.id !== page.id);
  S.htmlCache.delete(page.id);
  renderTree(); renderPagesTable();
}

async function renderUsersTable() {
  const table = $('#users-table');
  try {
    const snap = await getDocs(collection(db, 'users'));
    const users = snap.docs.map(d => ({ uid: d.id, ...d.data() }))
      .sort((a, b) => (a.status === 'deleted') - (b.status === 'deleted') || String(a.username).localeCompare(String(b.username)));
    table.innerHTML = `<thead><tr><th>Username</th><th>Created</th><th>Last seen</th><th>Status</th><th></th></tr></thead><tbody>`
      + users.map(u => `<tr data-uid="${esc(u.uid)}" data-name="${esc(u.username)}">
        <td>${esc(u.username)}${u.username === ADMIN_USERNAME ? ' <span class="tag">admin</span>' : ''}</td>
        <td class="muted">${fmtDate(u.createdAt)}</td>
        <td class="muted">${fmtDate(u.lastSeen)}</td>
        <td><span class="status-pill ${esc(u.status)}">${esc(u.status)}</span></td>
        <td>${u.status === 'active' && u.username !== ADMIN_USERNAME ? '<button class="btn small danger" type="button" data-act="delete-user">Delete</button>' : ''}</td>
      </tr>`).join('') + '</tbody>';
  } catch (err) {
    table.innerHTML = `<tbody><tr><td class="error">${esc(friendlyError(err))}</td></tr></tbody>`;
  }
  table.onclick = async e => {
    const btn = e.target.closest('button[data-act="delete-user"]');
    if (!btn) return;
    const tr = btn.closest('tr');
    const name = tr.dataset.name;
    if (!confirm(`Delete ${name}? They’ll be signed out for good and their saved data will be erased.`)) return;
    try {
      btn.disabled = true;
      await updateDoc(doc(db, 'users', tr.dataset.uid), { status: 'deleted' });
      await wipeUserData(tr.dataset.uid);
      toast(`Deleted ${name}.`);
      renderUsersTable();
    } catch (err) { btn.disabled = false; toast(friendlyError(err), 5000); }
  };
}

// The admin can't list another user's data, so delete every possible document for every page.
async function wipeUserData(uid) {
  const refs = [];
  for (const p of S.pages) {
    refs.push(doc(db, 'users', uid, 'pageData', p.id));
    for (let i = 1; i < MAX_DATA_CHUNKS; i++) refs.push(doc(db, 'users', uid, 'pageData', `${p.id}~${i}`));
  }
  for (let i = 0; i < refs.length; i += 450) {
    const batch = writeBatch(db);
    refs.slice(i, i + 450).forEach(r => batch.delete(r));
    await batch.commit();
  }
}

function download(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
