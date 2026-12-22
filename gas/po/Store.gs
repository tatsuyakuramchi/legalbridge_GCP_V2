/**
 * 発注書作成ツール：設定・台帳・取引先・タイトル設定の読み書き。
 * シートは見出しの名前で読む・書く（列の並びを変えても動く）。
 */

// ───────────── 設定（スクリプトのプロパティ） ─────────────

var SETTING_KEYS = ['ledgerId', 'outputFolderId', 'tmpFolderId', 'numberPrefix', 'users', 'admins',
  'companyName', 'companyAddress', 'companyRep', 'companyDept', 'staffName', 'staffPhone', 'legalEmail', 'taxRate',
  'mailTestTo', 'mailBodyFirst', 'mailBodyRevised',
  // LegalBridge が書き出す一覧（取引先を毎朝ここから取り込む。Directory.gs が同じ名前のプロパティを読む）
  'LB_DIRECTORY_ID'];

function getSettings_() {
  var p = PropertiesService.getScriptProperties().getProperties(), s = {};
  SETTING_KEYS.forEach(function (k) { s[k] = p[k] || ''; });
  if (!s.numberPrefix) s.numberPrefix = CONFIG.NUMBER_PREFIX;
  if (!s.taxRate) s.taxRate = '0.1';
  return s;
}

/** 保存先（法務共有の中）は初期設定だけが決める。画面の「保存」では変えない。 */
var LOCKED_KEYS = ['ledgerId', 'outputFolderId', 'tmpFolderId'];

function saveSettings_(input) {
  var props = PropertiesService.getScriptProperties();
  SETTING_KEYS.forEach(function (k) {
    if (input[k] === undefined || LOCKED_KEYS.indexOf(k) >= 0) return;
    var v = String(input[k]).trim();
    if (/(Id|_ID)$/.test(k)) v = idFromUrl_(v);
    props.setProperty(k, v);
  });
  return getSettings_();
}

/** Google ドライブの URL から ID を取り出す（ID をそのまま貼っても可）。 */
function idFromUrl_(v) {
  var m = /\/(?:d|folders)\/([A-Za-z0-9_-]{20,})/.exec(v) || /[?&]id=([A-Za-z0-9_-]{20,})/.exec(v);
  return m ? m[1] : v;
}

function emails_(csv) { return String(csv || '').split(/[,、\s]+/).map(function (s) { return s.trim().toLowerCase(); }).filter(Boolean); }

function currentUser_() { return (Session.getActiveUser().getEmail() || '').toLowerCase(); }

function isAdmin_(email) {
  var s = getSettings_(), owner = (Session.getEffectiveUser().getEmail() || '').toLowerCase();
  return email === owner || emails_(s.admins).indexOf(email) >= 0;
}

/** 使える人：設定の「使える人」と管理者だけ。 */
function guard_(adminOnly) {
  var me = currentUser_();
  if (!me) throw new Error('会社の Google アカウントで開いてください');
  if (isAdmin_(me)) return me;
  if (adminOnly) throw new Error('この操作は管理者だけができます');
  if (emails_(getSettings_().users).indexOf(me) < 0) throw new Error('このツールは使えません（' + me + '）。法務に連絡してください');
  return me;
}

// ───────────── 保存先（法務共有に固定） ─────────────

var LEGAL_CHECKED_ = {};

/** ファイル・フォルダが法務共有の共有ドライブ（CONFIG.LEGAL_DRIVE_ID）にあるか。 */
function inLegalDrive_(id) {
  if (!id) return false;
  if (LEGAL_CHECKED_[id] !== undefined) return LEGAL_CHECKED_[id];
  var ok = false;
  try {
    var f = Drive.Files.get(id, { fields: 'id,driveId,trashed', supportsAllDrives: true });
    ok = f.driveId === CONFIG.LEGAL_DRIVE_ID && !f.trashed;
  } catch (e) { ok = false; }
  LEGAL_CHECKED_[id] = ok;
  return ok;
}

/**
 * 保存先（台帳・出力フォルダ）がいまどうなっているか。
 * ''＝まだ決めていない／'ok'＝法務共有の中／'outside'＝法務共有の外／'trashed'＝ごみ箱／'missing'＝見つからない（消えたか、デプロイした人に権限が無い）
 */
function fileState_(id) {
  if (!id) return '';
  try {
    var f = Drive.Files.get(id, { fields: 'id,driveId,trashed', supportsAllDrives: true });
    if (f.trashed) return 'trashed';
    return f.driveId === CONFIG.LEGAL_DRIVE_ID ? 'ok' : 'outside';
  } catch (e) { return 'missing'; }
}

/** 設定の画面に出す保存先：場所（URL）と状態。「どこにあるか分からない」を無くすため、いつも出す。 */
function places_() {
  var s = getSettings_();
  var one = function (id, url) {
    var state = fileState_(id), name = '';
    if (state && state !== 'missing') { try { name = DriveApp.getFileById(id).getName(); } catch (e) { try { name = DriveApp.getFolderById(id).getName(); } catch (e2) { /* 名前は無くてもよい */ } } }
    return { id: id, state: state, url: id ? url + id : '', name: name };
  };
  return { ledger: one(s.ledgerId, 'https://docs.google.com/spreadsheets/d/'), output: one(s.outputFolderId, 'https://drive.google.com/drive/folders/'),
    me: Session.getEffectiveUser().getEmail() };
}

function assertLegal_(id, what) {
  if (!inLegalDrive_(id)) throw new Error(what + 'が法務共有（' + CONFIG.LEGAL_LABEL + '）にありません。管理者が「設定」の「初期設定を実行」を押してください（法務共有に移します）');
}

/** 発注書の PDF を置くフォルダ。タイトルに出力フォルダがあればそれ（法務共有の中に限る）、無ければ共通。 */
function outputFolder_(title) {
  var id = (title && title.outputFolderId) || getSettings_().outputFolderId;
  if (!id) throw new Error('出力フォルダがまだありません。管理者が「設定」の「初期設定を実行」を押してください');
  assertLegal_(id, (title && title.outputFolderId) ? 'タイトル「' + title.name + '」の出力フォルダ' : '出力フォルダ');
  return DriveApp.getFolderById(id);
}

// ───────────── シート ─────────────

function ledgerBook_() {
  var id = getSettings_().ledgerId;
  if (!id) throw new Error('台帳がまだありません。管理者が「設定」の「初期設定を実行」を押してください');
  assertLegal_(id, '台帳');
  try { return SpreadsheetApp.openById(id); }
  catch (e) { throw new Error('台帳を開けません。ゴミ箱に移されていないか確かめてください（作り直すと発注番号が 1 に戻るので、自動では作り直しません）'); }
}

function sheet_(name, header) {
  var book = ledgerBook_(), sh = book.getSheetByName(name);
  if (!sh) {
    sh = book.insertSheet(name);
    sh.getRange(1, 1, 1, header.length).setValues([header]).setFontWeight('bold');
    sh.setFrozenRows(1);
  } else {
    // 見出しが足りなければ右に足す（並びは変えない）
    var have = sh.getRange(1, 1, 1, Math.max(sh.getLastColumn(), 1)).getValues()[0].map(String);
    var add = header.filter(function (h) { return have.indexOf(h) < 0; });
    if (add.length) sh.getRange(1, have.filter(String).length + 1, 1, add.length).setValues([add]).setFontWeight('bold');
  }
  return sh;
}

/** 見出しの名前で読む。返り値：[{見出し: 値, _row: 行番号}] */
function readObjects_(sh) {
  var values = sh.getDataRange().getValues();
  if (values.length < 2) return [];
  var head = values[0].map(String);
  return values.slice(1).map(function (row, i) {
    var o = { _row: i + 2 };
    head.forEach(function (h, j) { if (h) o[h] = row[j]; });
    return o;
  });
}

function writeObject_(sh, obj, rowNumber) {
  var head = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(String);
  var row = rowNumber ? sh.getRange(rowNumber, 1, 1, head.length).getValues()[0] : head.map(function () { return ''; });
  head.forEach(function (h, j) { if (h && obj[h] !== undefined) row[j] = obj[h]; });
  if (rowNumber) sh.getRange(rowNumber, 1, 1, head.length).setValues([row]);
  else sh.appendRow(row);
}

function appendObjects_(sh, objs) {
  if (!objs.length) return;
  var head = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(String);
  var rows = objs.map(function (o) { return head.map(function (h) { return o[h] === undefined ? '' : o[h]; }); });
  sh.getRange(sh.getLastRow() + 1, 1, rows.length, head.length).setValues(rows);
}

// ───────────── 採番 ─────────────

/** PREFIX-YYYY-NNNN。台帳の 1 列目の最大 + 1（ロックの中で呼ぶ）。 */
function nextNumber_(year) {
  var prefix = getSettings_().numberPrefix, re = new RegExp('^' + prefix.replace(/[-]/g, '\\-') + '-' + year + '-(\\d{4})$'), max = 0;
  readObjects_(sheet_(CONFIG.SHEETS.ledger, CONFIG.LEDGER_HEADER)).forEach(function (o) {
    var m = re.exec(String(o['発注番号'] || ''));
    if (m) max = Math.max(max, Number(m[1]));
  });
  return prefix + '-' + year + '-' + ('000' + (max + 1)).slice(-4);
}

// ───────────── 取引先 ─────────────

function listVendors_() {
  return readObjects_(sheet_(CONFIG.SHEETS.vendors, CONFIG.VENDORS_HEADER)).filter(function (o) { return o['取引先コード'] && o['名称（紙に書く名前）']; }).map(function (o) {
    return {
      key: String(o['取引先コード']), name: String(o['名称（紙に書く名前）']),
      kind: /法人/.test(o['区分（個人／法人）']) ? '法人' : '個人',
      aliases: String(o['別名（進行表での書き方。読点区切り）'] || '').split(/[、,]/).map(function (s) { return s.trim(); }).filter(Boolean),
      tradeName: String(o['屋号'] || ''), address: String(o['住所'] || ''), contact: String(o['担当者'] || ''), email: String(o['メール'] || ''),
      invoiceNo: String(o['インボイス登録番号'] || ''), withholding: /^する/.test(String(o['源泉徴収（する／しない）'] || '')), bank: String(o['振込先'] || '')
    };
  });
}

/** 紙・台帳に書く名前（個人で屋号があれば「屋号こと氏名」）。 */
function vendorDisplayName_(v) { return v.kind === '個人' && v.tradeName ? v.tradeName + 'こと' + v.name : v.name; }

// ───────────── タイトル設定 ─────────────

function listTitles_(includeDisabled) {
  return readObjects_(sheet_(CONFIG.SHEETS.titles, CONFIG.TITLES_HEADER)).filter(function (o) {
    return o['タイトルコード'] && (includeDisabled || o['有効'] === true || o['有効'] === 'TRUE' || o['有効'] === '有効');
  }).map(function (o) {
    var cfg;
    try { cfg = JSON.parse(o['設定（JSON）']); } catch (e) { throw new Error('タイトル設定「' + o['タイトルコード'] + '」の JSON が読めません：' + e.message); }
    cfg.code = String(o['タイトルコード']); cfg.name = String(o['タイトル名'] || cfg.name || cfg.code);
    cfg.enabled = o['有効'] === true || o['有効'] === 'TRUE' || o['有効'] === '有効';
    cfg._row = o._row;
    return cfg;
  });
}

function getTitle_(code) {
  var t = listTitles_(true).filter(function (c) { return c.code === code; })[0];
  if (!t) throw new Error('タイトル「' + code + '」がありません');
  if (!t.enabled) throw new Error('タイトル「' + code + '」は使わない設定です');
  return t;
}

function validateTitle_(cfg) {
  if (!/^[A-Za-z0-9_-]{1,20}$/.test(cfg.code || '')) throw new Error('タイトルコードは半角英数字（20 字まで）にしてください（URL に使います）');
  if (!cfg.columns || !cfg.columns.roles) throw new Error('列の対応がありません');
  Lib.ROLES.forEach(function (r) {
    if (r.required && !(cfg.columns.roles[r.key] || []).length) throw new Error('「' + r.label + '」の見出しを 1 つ以上入れてください');
  });
  (cfg.columns.spec || []).forEach(function (s) { if (!s.label) throw new Error('仕様の列に表示名のないものがあります'); });
  if (cfg.outputFolderId) {
    cfg.outputFolderId = idFromUrl_(String(cfg.outputFolderId).trim());
    if (!inLegalDrive_(cfg.outputFolderId)) throw new Error('タイトルの出力フォルダは法務共有（' + CONFIG.LEGAL_LABEL + '）の中のフォルダにしてください。空なら共通の出力フォルダです');
  }
  var pd = cfg.payRule && cfg.payRule.payDay;
  if (!(pd === 'end' || (Number(pd) >= 1 && Number(pd) <= 31))) throw new Error('支払日は 1〜31 か「end」（月末）にしてください');
}

function saveTitle_(cfg, by) {
  validateTitle_(cfg);
  var sh = sheet_(CONFIG.SHEETS.titles, CONFIG.TITLES_HEADER);
  var existing = readObjects_(sh).filter(function (o) { return String(o['タイトルコード']) === cfg.code; })[0];
  var copy = JSON.parse(JSON.stringify(cfg)); delete copy._row; delete copy.enabled;
  writeObject_(sh, {
    'タイトルコード': cfg.code, 'タイトル名': cfg.name, '有効': cfg.enabled === false ? 'FALSE' : 'TRUE',
    '設定（JSON）': JSON.stringify(copy, null, 1), '最終更新': Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy/MM/dd HH:mm') + ' ' + (by || '')
  }, existing ? existing._row : null);
}

// ───────────── 台帳・明細・修正履歴 ─────────────

function listOrders_() {
  return readObjects_(sheet_(CONFIG.SHEETS.ledger, CONFIG.LEDGER_HEADER)).filter(function (o) { return o['発注番号']; });
}

function findOrder_(number) {
  var o = listOrders_().filter(function (x) { return String(x['発注番号']) === String(number).trim(); })[0];
  if (!o) throw new Error('発注番号「' + number + '」が台帳にありません');
  return o;
}

/** 同じ進行表の鍵（タイトル＋月＋シート名。Lib.progressKey）・発注先から出した、取消でない発注（訂正の候補）。 */
function findOrderFor_(progressKey, vendorKey) {
  return listOrders_().filter(function (o) {
    return o['状態'] !== CONFIG.STATUS.canceled && String(o['進行表の鍵']) === progressKey && String(o['発注先コード']) === vendorKey;
  })[0] || null;
}

/** ある版の明細（Lib.diffLines に渡せる形）。 */
function linesOf_(number, rev) {
  return readObjects_(sheet_(CONFIG.SHEETS.lines, CONFIG.LINES_HEADER)).filter(function (o) {
    return String(o['発注番号']) === String(number) && Number(o['版']) === Number(rev);
  }).sort(function (a, b) { return Number(a['行']) - Number(b['行']); }).map(function (o) {
    var d = function (v) { return v instanceof Date ? Utilities.formatDate(v, 'Asia/Tokyo', 'yyyy-MM-dd') : (v ? String(v) : null); };
    return {
      key: String(o['鍵']), itemNo: String(o['品目の番号'] || ''), itemName: String(o['品目の名前'] || ''), artist: String(o['作家'] || ''),
      amount: Number(o['報酬（税抜）']) || 0, rough: d(o['ラフの期日']), due: d(o['納期']), closing: d(o['締め日']), payDue: d(o['支払期日']),
      spec: JSON.parse(o['仕様（JSON）'] || '[]'), rowNumber: o['進行表の行'] || ''
    };
  });
}
