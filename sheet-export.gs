// Shidner <-> Google Sheet. Paste into a new project at script.new, fill in the two values,
// then Deploy > New deployment > Web app (Execute as: Me, Who has access: Anyone).
// Keep the real key out of the public repo.
const SHEET_ID = 'PASTE_SHEET_ID';
const KEY = 'PASTE_LONG_RANDOM_KEY';

const RESERVED = ['days', 'pacts', 'export log', 'inbox'];   // the Pacts export owns the first two
const INBOX = ['ID', 'Added', 'Tool', 'Entry', 'Status', 'Result', 'Applied'];

function reply(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}
function allowed(e) {
  return KEY.indexOf('PASTE') !== 0 && e && e.parameter && e.parameter.key === KEY;
}
function doGet(e) {
  return reply(allowed(e) ? { ok: true } : { ok: false, error: 'denied' });
}
// Body: {tab, header, rows} replaces that one tab's contents.
// {action: 'inbox'} returns the Inbox rows with no Status; {action: 'inbox-done', results: [{id, status, result}]} fills it in.
function doPost(e) {
  if (!allowed(e)) return reply({ ok: false, error: 'denied' });
  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(20000);
    const d = JSON.parse(e.postData.contents);
    if (d.action === 'inbox') return reply({ ok: true, entries: waiting(inbox()) });
    if (d.action === 'inbox-done') return reply({ ok: true, marked: mark(inbox(), d.results || []) });
    const tab = String(d.tab || '').trim();
    if (!tab || RESERVED.indexOf(tab.toLowerCase()) >= 0) return reply({ ok: false, error: 'bad tab' });
    const book = SpreadsheetApp.openById(SHEET_ID);
    const width = d.header.length;
    const rows = [d.header].concat(d.rows).map(function (r) {
      return Array.from({ length: width }, function (_, i) { return safe(r[i]); });
    });
    const sheet = book.getSheetByName(tab) || book.insertSheet(tab, book.getNumSheets());
    if (sheet.getMaxRows() < rows.length) sheet.insertRowsAfter(sheet.getMaxRows(), rows.length - sheet.getMaxRows());
    if (sheet.getMaxColumns() < width) sheet.insertColumnsAfter(sheet.getMaxColumns(), width - sheet.getMaxColumns());
    sheet.clearContents();
    sheet.getRange(1, 1, rows.length, width).setValues(rows);
    sheet.setFrozenRows(1);
    note(book, tab, d.rows.length);
    return reply({ ok: true, rows: d.rows.length });
  } catch (err) {
    return reply({ ok: false, error: String(err && err.message || err) });
  } finally {
    lock.releaseLock();
  }
}
function inbox() {
  const book = SpreadsheetApp.openById(SHEET_ID);
  const sheet = book.getSheetByName('Inbox') || book.insertSheet('Inbox', book.getNumSheets());
  if (!sheet.getLastRow()) { sheet.appendRow(INBOX); sheet.setFrozenRows(1); }
  return sheet;
}
function waiting(sheet) {
  const last = sheet.getLastRow();
  if (last < 2) return [];
  return sheet.getRange(2, 1, last - 1, 5).getDisplayValues()
    .filter(function (r) { return r[0].trim() && r[3].trim() && !r[4].trim(); })
    .map(function (r) { return { id: r[0].trim(), tool: r[2].trim(), entry: r[3] }; });
}
// Only rows still without a Status are marked.
function mark(sheet, results) {
  const last = sheet.getLastRow();
  if (last < 2) return 0;
  const rows = sheet.getRange(2, 1, last - 1, 5).getDisplayValues();
  const now = Utilities.formatDate(new Date(), 'America/Anchorage', 'yyyy-MM-dd HH:mm');
  let n = 0;
  results.forEach(function (x) {
    rows.forEach(function (r, i) {
      if (r[0].trim() !== x.id || r[4].trim()) return;
      sheet.getRange(i + 2, 5, 1, 3).setValues([[safe(x.status), safe(x.result), now]]);
      r[4] = x.status; n++;
    });
  });
  return n;
}
// Text stays exactly as typed: nothing becomes a formula, and "1/2" doesn't become a date.
function safe(v) {
  if (v === null || v === undefined) return '';
  if (typeof v === 'string' && /^([=+\-@']|\d+[\/.\-]\d+$)/.test(v)) return "'" + v;
  return v;
}
// One line per tab in "Export log", so it's clear how fresh each one is.
function note(book, tab, count) {
  const log = book.getSheetByName('Export log') || book.insertSheet('Export log', book.getNumSheets());
  if (!log.getLastRow()) { log.appendRow(['Tab', 'Rows', 'Updated']); log.setFrozenRows(1); }
  const names = log.getRange(1, 1, log.getLastRow(), 1).getValues().map(function (r) { return String(r[0]); });
  const at = names.indexOf(tab);
  const row = at > 0 ? at + 1 : log.getLastRow() + 1;
  log.getRange(row, 1, 1, 3).setValues([[tab, count, Utilities.formatDate(new Date(), 'America/Anchorage', 'yyyy-MM-dd HH:mm')]]);
}
