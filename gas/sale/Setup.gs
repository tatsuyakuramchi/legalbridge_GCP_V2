/**
 * 初期設定と雛形の登録
 *   setup()           … 出力フォルダ・台帳・雛形・トリガーをまとめて用意する（何度実行してもよい）
 *   updateTemplates() … 「雛形_差し替え用」のWordで雛形を入れ替える
 * どちらも管理者用の設定画面からも実行できる（Admin.gs）。
 */
function setup() {
  const base = ensureBase_();
  const props = PropertiesService.getScriptProperties();
  const msgs = [];

  // 雛形：未登録の版だけ登録（差し替え用フォルダ → 同梱 → ドライブ全体の順で探す）
  tplKeys_().forEach(k => {
    const ver = tplKind_(k);
    if (props.getProperty(ver.tpl)) { msgs.push(`登録済み：${ver.variant}`); return; }
    const src = findSource_(k, base, true);
    if (!src) { msgs.push(`見つかりません：名前に「${ver.key}」を含むファイル`); return; }
    registerTemplate_(k, src, base);
    msgs.push(`登録：${ver.variant}（元ファイル：${src.getName()}）`);
  });

  // 当社情報・クラウドサインの既定値
  const me = Session.getEffectiveUser().getEmail();
  if (!props.getProperty('CS_ENV')) props.setProperty('CS_ENV', 'sandbox');
  if (!props.getProperty('CS_LEGAL_EMAIL')) props.setProperty('CS_LEGAL_EMAIL', 'legal@arclight.co.jp');
  if (!props.getProperty('ADMIN_EMAILS')) props.setProperty('ADMIN_EMAILS', [me, 'legal@arclight.co.jp'].filter(Boolean).join(','));
  routeSheet_();
  historySheet_();
  installTriggers_();
  msgs.push('クラウドサイン：' + (props.getProperty('CS_CLIENT_ID') ? `連携あり（${props.getProperty('CS_ENV')}）` : 'クライアントIDが未設定（設定画面で入力）'));

  const log = ['出力先：' + base.folder.getUrl(), `雛形の置き場：${SRC_FOLDER_NAME} → ${base.srcFolder.getUrl()}`].concat(msgs).join('\n');
  Logger.log(log);
  return log;
}

/**
 * 雛形を入れ替える（条文を直したとき）
 * 「雛形_差し替え用」フォルダの3本を新しいWordに置き換えてから実行する。古いGoogleドキュメントの雛形はゴミ箱に移す。
 */
function updateTemplates() {
  const base = ensureBase_(), msgs = [];
  tplKeys_().forEach(k => {
    const src = findSource_(k, base, false);
    if (!src) { msgs.push(`見つかりません：${tplKind_(k).variant}（${SRC_FOLDER_NAME} に「${tplKind_(k).key}」を含むファイルがない）`); return; }
    registerTemplate_(k, src, base);
    msgs.push(`入れ替え：${tplKind_(k).variant}（元ファイル：${src.getName()}）`);
  });
  Logger.log(msgs.join('\n'));
  return msgs.join('\n');
}

/** 出力フォルダ・台帳・雛形フォルダを用意して返す */
function ensureBase_() {
  const props = PropertiesService.getScriptProperties();
  // 出力フォルダ：未設定、または削除・ゴミ箱・権限切れで開けなければ作り直す
  let folder = openOrNull_(() => DriveApp.getFolderById(props.getProperty('OUTPUT_FOLDER_ID')));
  if (!folder) {
    folder = DriveApp.createFolder('商品売買基本契約書_出力');
    props.setProperty('OUTPUT_FOLDER_ID', folder.getId());
  }
  // 台帳：開けないときは作り直さない（書類番号が振り直しになるため）。復元を案内する
  const ledgerId = props.getProperty('LEDGER_ID');
  if (ledgerId && !openOrNull_(() => DriveApp.getFileById(ledgerId))) {
    throw new Error(`台帳（ID：${ledgerId}）を開けません。ドライブのゴミ箱にあれば復元してください。作り直す場合は、管理者がスクリプトプロパティ LEDGER_ID を削除してから初期設定を実行してください（書類番号は1から振り直しになります）。`);
  }
  if (!ledgerId) {
    const ss = SpreadsheetApp.create('商品売買基本契約書_書類番号台帳');
    ss.getSheets()[0].setName('台帳');
    DriveApp.getFileById(ss.getId()).moveTo(folder);
    props.setProperty('LEDGER_ID', ss.getId());
  }
  formatLedger_(SpreadsheetApp.openById(props.getProperty('LEDGER_ID')).getSheets()[0]);
  const sub = (name) => folder.getFoldersByName(name).hasNext() ? folder.getFoldersByName(name).next() : folder.createFolder(name);
  return { folder: folder, srcFolder: sub(SRC_FOLDER_NAME), tplFolder: sub(TPL_FOLDER_NAME) };
}

/** 元ファイルを探す。差し替え用フォルダの最新 → （allowBundled なら）同梱のWord → ドライブ全体 */
function findSource_(k, base, allowBundled) {
  const ver = tplKind_(k);
  const q = `title contains '${ver.key}' and trashed = false and (mimeType = '${MimeType.MICROSOFT_WORD}' or mimeType = '${MimeType.GOOGLE_DOCS}')`;
  const newest = (it) => { let f = null; while (it.hasNext()) { const x = it.next();
    if (x.getParents().hasNext() && x.getParents().next().getId() === base.tplFolder.getId()) continue;
    if (!f || x.getLastUpdated() > f.getLastUpdated()) f = x; } return f; };
  let src = newest(base.srcFolder.searchFiles(q));
  if (!src && allowBundled) src = createBundled_(k, base);   // 作った直後は検索に出ないことがあるので、作ったものを使う
  if (!src && allowBundled) src = newest(DriveApp.searchFiles(q));
  return src;
}

/** 同梱のWordを差し替え用フォルダに作る */
function createBundled_(k, base) {
  const t = TEMPLATE_DOCX[k];
  if (!t) return null;
  return base.srcFolder.createFile(Utilities.newBlob(Utilities.base64Decode(t.b64), MimeType.MICROSOFT_WORD, t.name));
}

/** 元ファイルをGoogleドキュメントに変換して登録。前の雛形はゴミ箱へ */
function registerTemplate_(k, src, base) {
  const ver = tplKind_(k), props = PropertiesService.getScriptProperties();
  const name = `商品売買基本契約書_${ver.key}`;
  const id = src.getMimeType() === MimeType.GOOGLE_DOCS
    ? src.makeCopy(name, base.tplFolder).getId()
    : Drive.Files.create({ name: name, mimeType: MimeType.GOOGLE_DOCS, parents: [base.tplFolder.getId()] }, src.getBlob(), { supportsAllDrives: true }).id;
  let check;
  try { check = checkTemplate_(id); }
  catch (e) { DriveApp.getFileById(id).setTrashed(true); throw e; }   // 雛形でなければ登録しない
  const old = props.getProperty(ver.tpl);
  props.setProperty(ver.tpl, id);
  if (old && old !== id) { try { DriveApp.getFileById(old).setTrashed(true); } catch (e) {} }
  return check;
}

/** 雛形の差し込み記号を数える（書類番号の記号がなければ雛形ではないとみなす） */
function checkTemplate_(id) {
  const text = DocumentApp.openById(id).getBody().getText();
  const tokens = (text.match(/\{\{[a-z_:0-9]+\}\}/g) || []).length;
  if (text.indexOf('{{doc_no}}') < 0) throw new Error('差し込み記号（{{doc_no}} など）が見つかりません。雛形用のWordか確認してください。');
  return tokens;
}

/** 台帳の見出し行と書式 */
function formatLedger_(sh) {
  const n = LEDGER_HEADER.length;
  if (sh.getMaxColumns() < n) sh.insertColumnsAfter(sh.getMaxColumns(), n - sh.getMaxColumns());
  sh.getRange(1, 1, 1, n).setValues([LEDGER_HEADER]).setFontWeight('bold').setBackground('#f2f2f2').setWrap(true);
  sh.setFrozenRows(1);
  sh.setFrozenColumns(1);
  const col = (k) => LEDGER_COLS.findIndex(c => c[0] === k) + 1;
  sh.getRange(2, col('_created'), sh.getMaxRows() - 1, 1).setNumberFormat('yyyy/mm/dd hh:mm');
  sh.getRange(2, col('contract_date'), sh.getMaxRows() - 1, 1).setNumberFormat('yyyy/mm/dd');
  sh.getRange(2, col('_rev_at'), sh.getMaxRows() - 1, 1).setNumberFormat('yyyy/mm/dd hh:mm');
  const f = sh.getFilter();
  if (f && f.getRange().getNumColumns() < n) f.remove();
  if (sh.getFilter() === null) sh.getRange(1, 1, sh.getMaxRows(), n).createFilter();
  // 状態の列は選択式
  sh.getRange(2, col('_status'), sh.getMaxRows() - 1, 1).setDataValidation(
    SpreadsheetApp.newDataValidation().requireValueInList(STATUS_LIST, true).setAllowInvalid(false).build());
}

/** 毎日の状態同期（朝7時台）と、台帳の差戻し通知のトリガーを入れる（重複しない） */
function installTriggers_() {
  const have = ScriptApp.getProjectTriggers().map(t => t.getHandlerFunction());
  if (have.indexOf('syncCloudSign') < 0) ScriptApp.newTrigger('syncCloudSign').timeBased().everyDays(1).atHour(7).inTimezone('Asia/Tokyo').create();
  if (have.indexOf('onLedgerEdit') < 0) {
    const id = PropertiesService.getScriptProperties().getProperty('LEDGER_ID');
    ScriptApp.newTrigger('onLedgerEdit').forSpreadsheet(id).onEdit().create();
  }
}

/** 開けなければ（ID違い・削除・ゴミ箱・権限なし）null を返す */
function openOrNull_(fn) {
  try {
    const x = fn();
    if (!x) return null;
    if (typeof x.isTrashed === 'function' && x.isTrashed()) return null;
    return x;
  } catch (e) {
    return null;
  }
}

/** 修正履歴シート（台帳スプレッドシートの中） */
function historySheet_() {
  const ss = SpreadsheetApp.openById(PropertiesService.getScriptProperties().getProperty('LEDGER_ID'));
  let sh = ss.getSheetByName(HISTORY_SHEET);
  if (!sh) {
    sh = ss.insertSheet(HISTORY_SHEET);
    sh.getRange(1, 1, 1, HISTORY_HEADER.length).setValues([HISTORY_HEADER]).setFontWeight('bold').setBackground('#f2f2f2');
    sh.setFrozenRows(1);
    sh.getRange(2, 4, sh.getMaxRows() - 1, 1).setNumberFormat('yyyy/mm/dd hh:mm');
  }
  return sh;
}
