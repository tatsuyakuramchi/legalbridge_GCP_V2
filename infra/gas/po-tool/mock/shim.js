// モック：GAS の部品（スプレッドシート・ドライブ・プロパティ・メールなど）をブラウザの中で模す。
// 本物の .gs（Lib・Config・Store・Import・Issue・Code）はこの後に読み込まれ、そのまま動く。
var MOCK = { seq: 0, books: {}, files: {}, props: {}, mails: [], docs: [], triggers: [], me: 'owner@arclight.co.jp' };

function mockSheet_(name) {
  var sh = { _name: name, _id: ++MOCK.seq, _v: [] };
  sh.getName = function () { return sh._name; };
  sh.setName = function (n) { sh._name = n; return sh; };
  sh.getSheetId = function () { return sh._id; };
  sh.getLastRow = function () { return sh._v.length; };
  sh.getLastColumn = function () { return sh._v.reduce(function (m, r) { return Math.max(m, r.length); }, 0); };
  sh.setFrozenRows = function () { return sh; };
  sh.appendRow = function (row) { sh._v.push(row.slice()); return sh; };
  sh.getDataRange = function () { return { getValues: function () { var w = sh.getLastColumn(); return sh._v.map(function (r) { var o = []; for (var i = 0; i < w; i++) o.push(r[i] === undefined ? '' : r[i]); return o; }); } }; };
  sh.getParent = function () { return sh._book; };
  sh.getRange = function (r, c, nr, nc) {
    nr = nr || 1; nc = nc || 1;
    return {
      getRow: function () { return r; }, getColumn: function () { return c; }, getNumRows: function () { return nr; }, getNumColumns: function () { return nc; }, getSheet: function () { return sh; },
      setBackground: function () {}, setFontWeight: function () {},
      setValue: function (v) { while (sh._v.length < r) sh._v.push([]); sh._v[r - 1][c - 1] = v; },
      getValues: function () { var o = []; for (var i = 0; i < nr; i++) { var row = []; for (var j = 0; j < nc; j++) { var v = (sh._v[r - 1 + i] || [])[c - 1 + j]; row.push(v === undefined ? '' : v); } o.push(row); } return o; },
      getValue: function () { var v = (sh._v[r - 1] || [])[c - 1]; return v === undefined ? '' : v; },
      setValues: function (vals) { vals.forEach(function (row, i) { var R = r - 1 + i; while (sh._v.length <= R) sh._v.push([]); row.forEach(function (v, j) { sh._v[R][c - 1 + j] = v; }); }); return { setFontWeight: function () {} }; }
    };
  };
  return sh;
}
function mockBook_(name, id) {
  var b = { _id: id || ('book' + ('000000000000000000000000' + (++MOCK.seq)).slice(-24)), _name: name, _sheets: [mockSheet_('シート1')] };
  b.getId = function () { return b._id; };
  b.getUrl = function () { return '#ledger'; };
  b.getSheets = function () { return b._sheets; };
  b.getSheetByName = function (n) { return b._sheets.filter(function (s) { return s._name === n; })[0] || null; };
  b.insertSheet = function (n) { var s = mockSheet_(n); s._book = b; b._sheets.push(s); return s; };
  b.deleteSheet = function (s) { b._sheets = b._sheets.filter(function (x) { return x !== s; }); };
  b._sheets.forEach(function (s) { s._book = b; });
  MOCK.books[b._id] = b;
  MOCK.files[b._id] = { name: name, mime: 'application/vnd.google-apps.spreadsheet' };
  return b;
}

var PropertiesService = { getScriptProperties: function () { return { getProperties: function () { return Object.assign({}, MOCK.props); }, getProperty: function (k) { return k in MOCK.props ? MOCK.props[k] : null; }, setProperty: function (k, v) { MOCK.props[k] = v; }, deleteProperty: function (k) { delete MOCK.props[k]; } }; } };
var Session = { getActiveUser: function () { return { getEmail: function () { return MOCK.me; } }; }, getEffectiveUser: function () { return { getEmail: function () { return 'owner@arclight.co.jp'; } }; } };
var SpreadsheetApp = { openById: function (id) { if (!MOCK.books[id]) throw new Error('ファイルがありません（モック）'); return MOCK.books[id]; }, create: function (n) { return mockBook_(n); } };
var MimeType = { GOOGLE_SHEETS: 'application/vnd.google-apps.spreadsheet', PDF: 'application/pdf' };
var DriveApp = {
  getFileById: function (id) { var f = MOCK.files[id]; if (!f) throw new Error('no'); return { getMimeType: function () { return f.mime; }, getName: function () { return f.name; }, moveTo: function () {}, setTrashed: function () { f.trashed = true; }, addEditors: function (w) { f.editors = w; }, getBlob: function () { return { name: f.name }; } }; },
  getFolderById: function (id) {
    return {
      getId: function () { return id; }, getUrl: function () { return '#folder'; },
      createFolder: function () { return DriveApp.getFolderById('folder' + (++MOCK.seq)); },
      getFoldersByName: function () { return { hasNext: function () { return false; } }; },
      createFile: function (blob) { var fid = 'upload' + ('0000000000000000000000' + (++MOCK.seq)).slice(-22); MOCK.files[fid] = { name: blob.name, mime: blob.mime, bytes: blob.bytes }; return { getId: function () { return fid; }, getName: function () { return blob.name; } }; }
    };
  },
  getRootFolder: function () { return { createFolder: function () { return { getId: function () { return 'folder' + (++MOCK.seq); } }; } }; }
};
// Drive API（v3）の Files.copy：xlsx を Google スプレッドシートに変換する。モックでは SheetJS で読んで表にする
// Files.get：モックでは全部「法務共有の共有ドライブにある」とする
var Drive = { Files: { get: function (id) { return { id: id, driveId: CONFIG.LEGAL_DRIVE_ID, trashed: false }; }, copy: function (meta, id) {
  var f = MOCK.files[id];
  if (typeof XLSX === 'undefined') throw new Error('モックに Excel を読む部品（SheetJS）が入っていません');
  var wb = XLSX.read(f.bytes, { type: 'array', cellDates: true });
  var b = mockBook_(meta.name);
  b._sheets = wb.SheetNames.map(function (n) {
    var sh = mockSheet_(n);
    sh._v = XLSX.utils.sheet_to_json(wb.Sheets[n], { header: 1, raw: true, defval: '' }).map(function (r) {
      return r.map(function (c) { return c instanceof Date ? new Date(c.getTime() + 60000 * 0) : c; });
    });
    return sh;
  });
  return { id: b._id };
} } };
var ScriptApp = {
  getProjectTriggers: function () { return MOCK.triggers.map(function (t) { return { getHandlerFunction: function () { return t.fn; }, getTriggerSourceId: function () { return t.src || null; } }; }); },
  newTrigger: function (fn) { var t = { fn: fn }, b = { forSpreadsheet: function (id) { t.src = id; return b; }, onEdit: function () { return b; }, timeBased: function () { return b; }, everyMinutes: function () { return b; }, create: function () { MOCK.triggers.push(t); } }; return b; }
};
var LockService = { getScriptLock: function () { return { tryLock: function () { return true; }, releaseLock: function () {} }; } };
var Utilities = {
  base64Decode: function (b64) { var bin = atob(b64), u = new Uint8Array(bin.length); for (var i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return u; },
  newBlob: function (bytes, mime, name) { return { bytes: bytes, mime: mime, name: name }; },
  formatDate: function (d, tz, f) {
    var p = function (n) { return ('0' + n).slice(-2); };
    return f.replace('yyyy', d.getFullYear()).replace('MM', p(d.getMonth() + 1)).replace('dd', p(d.getDate())).replace('HH', p(d.getHours())).replace('mm', p(d.getMinutes()));
  }
};
var MailApp = { sendEmail: function (m) { MOCK.mails.push(m); } };
var HtmlService = { createHtmlOutputFromFile: function (name) { return { getContent: function () { return MOCK_FILES[name] || ''; } }; } };

// google.script.run を模す（少し待ってから返す。返す値は本物と同じく JSON にできる形に写す）
var google = { script: { run: (function () {
  function runner(ok, ng) {
    return new Proxy({}, { get: function (_, name) {
      if (name === 'withSuccessHandler') return function (f) { return runner(f, ng); };
      if (name === 'withFailureHandler') return function (f) { return runner(ok, f); };
      return function () {
        var args = Array.prototype.slice.call(arguments);
        setTimeout(function () {
          try { var v = window[name].apply(null, args); if (ok) ok(v === undefined ? v : JSON.parse(JSON.stringify(v))); }
          catch (e) { console.error(e); if (ng) ng(e); }
        }, 250);
      };
    } });
  }
  return runner(null, null);
})() } };
