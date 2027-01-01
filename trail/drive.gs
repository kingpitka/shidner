// Trail Reports -> Google Drive.
// Saves photos, notes, tracks and PDFs to "Trail Reports/<hike name>/" in the Drive of whoever deploys it.
// Setup: script.google.com > New project > paste this > set KEY to something long and random > Save.
// Deploy > New deployment > Web app > Execute as: Me > Who has access: Anyone > Deploy, and allow access.
// In Trail Reports > Settings, paste the web app link with ?key=YOUR_KEY on the end.
// Don't commit a copy that has the real key in it: this repo is public.
const KEY = 'PASTE_A_KEY';
const ROOT = 'Trail Reports';
const MARK = 'trail-reports:';   // in each file's description, so only files this script made are ever replaced

function reply(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}
function allowed(e) {
  return KEY.indexOf('PASTE') !== 0 && e && e.parameter && e.parameter.key === KEY;
}
function doGet(e) {
  return reply(allowed(e) ? { ok: true } : { ok: false, error: 'denied' });
}
// Body: {action:'check'} or {folder, name, id, mime, data (base64), replace}
function doPost(e) {
  if (!allowed(e)) return reply({ ok: false, error: 'denied' });
  const lock = LockService.getScriptLock();
  try {
    const d = JSON.parse(e.postData.contents);
    lock.waitLock(25000);
    const root = rootFolder();
    if (d.action === 'check') return reply({ ok: true, url: root.getUrl() });
    if (!d.folder || !d.name || !d.id || !d.data) return reply({ ok: false, error: 'incomplete' });
    const folder = child(root, String(d.folder));
    const old = mine(folder, String(d.id));
    if (old.length && !d.replace) return reply({ ok: true, url: folder.getUrl() });
    const file = folder.createFile(Utilities.newBlob(Utilities.base64Decode(d.data), d.mime, String(d.name)));
    file.setDescription(MARK + d.id);
    old.forEach(function (f) { f.setTrashed(true); });
    return reply({ ok: true, url: folder.getUrl() });
  } catch (err) {
    return reply({ ok: false, error: String(err && err.message || err) });
  } finally {
    lock.releaseLock();
  }
}
// The root is remembered by id, so it can be renamed or moved inside Drive.
function rootFolder() {
  const props = PropertiesService.getScriptProperties();
  const id = props.getProperty('root');
  if (id) {
    try { const f = DriveApp.getFolderById(id); if (!f.isTrashed()) return f; } catch (err) {}
  }
  const made = DriveApp.createFolder(ROOT);
  props.setProperty('root', made.getId());
  return made;
}
function child(root, name) {
  const it = root.getFoldersByName(name);
  return it.hasNext() ? it.next() : root.createFolder(name);
}
function mine(folder, id) {
  const out = [], it = folder.getFiles();
  while (it.hasNext()) { const f = it.next(); if (f.getDescription() === MARK + id) out.push(f); }
  return out;
}
