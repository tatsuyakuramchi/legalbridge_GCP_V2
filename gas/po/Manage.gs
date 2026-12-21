/**
 * 発注書作成ツール：ゲーム毎の管理台帳と、メールの一斉送信（手順 ③〜⑦）。
 *
 * 管理台帳：ゲームごとに 1 つの Google スプレッドシート（法務共有の「業務委託発注書_出力」›「管理台帳」）。
 *   ③ 取り込んだ進行表を、月ごとに 1 枚のシートとして写し、右に「■」の列を足す。そのシートから第 1 版を発行する。
 *   以後はこのシートが進行表のかわり。変更は表に直接入力する（進行表を読み直さない）。
 * ⑤ シートが直されると（onManageEdit）、■準備 に「確認中」を書き、少し待ってから（manageTick）前の版と比べて
 *   訂正版を準備する：変更の理由・受注者の同意がそろえば「準備完了」にして下書きの PDF を作る。
 * ④⑥ 作家・会社へメールで送る（PDF を添付）。⑥ は送るときに訂正版を発行する（同じ発注番号で版を上げる）。
 * ⑦ ■納品検収完了日 が発注の全品目にそろうと、台帳の状態を「業務完了」にする。
 */

var MANAGE = {
  FOLDER: '管理台帳',
  INFO: '管理台帳：',
  TOOL_COLS: ['■発注番号', '■版', '■状態', '■準備', '■変わった項目'],
  INPUT_COLS: ['■変更の理由', '■受注者の同意', '■納品検収完了日'],
  READY: '準備完了',
  NEW_READY: '準備完了（新規）',
  ATTN: '要対応：',
  WAIT: '変更あり（確認中）',
  QUIET_MS: 60 * 1000,       // 最後の入力からこれだけ待って準備する（入力の途中で準備しない）
  TICK_MINUTES: 5
};

function manageCols_() { return MANAGE.TOOL_COLS.concat(MANAGE.INPUT_COLS); }
function isReady_(state) { return String(state || '').indexOf(MANAGE.READY) === 0; }

// ───────────── 管理台帳（ブック） ─────────────

function manageBookId_(code) { return PropertiesService.getScriptProperties().getProperty('manageBook:' + code) || ''; }

function manageUrl_(bookId) { return 'https://docs.google.com/spreadsheets/d/' + bookId + '/edit'; }

/** ゲームの管理台帳。無ければ（create のとき）法務共有に作り、使える人に編集を許し、変更の見張りを付ける。 */
function manageBook_(cfg, create) {
  var id = manageBookId_(cfg.code);
  if (id) {
    assertLegal_(id, '管理台帳（' + cfg.name + '）');
    return SpreadsheetApp.openById(id);
  }
  if (!create) return null;
  var out = outputFolder_(null), it = out.getFoldersByName(MANAGE.FOLDER);
  var folder = it.hasNext() ? it.next() : out.createFolder(MANAGE.FOLDER);
  var book = SpreadsheetApp.create('管理台帳_' + cfg.name + '（' + cfg.code + '）');
  DriveApp.getFileById(book.getId()).moveTo(folder);
  PropertiesService.getScriptProperties().setProperty('manageBook:' + cfg.code, book.getId());
  LEGAL_CHECKED_[book.getId()] = true;
  shareManageBooks_([book.getId()]);
  ensureTriggers_(book.getId());
  return book;
}

/** 全ゲームの管理台帳：[{ code, name, id }] */
function listManageBooks_() {
  var props = PropertiesService.getScriptProperties().getProperties();
  return listTitles_(true).filter(function (t) { return props['manageBook:' + t.code]; })
    .map(function (t) { return { code: t.code, name: t.name, id: props['manageBook:' + t.code] }; });
}

/** 管理台帳を、使える人・管理者が編集できるようにする（共有ドライブのメンバーでなくても入力できるように）。返り値：うまくいかなかった理由。 */
function shareManageBooks_(ids) {
  var s = getSettings_(), who = emails_(s.users).concat(emails_(s.admins)), warn = [];
  if (!who.length) return warn;
  (ids || listManageBooks_().map(function (b) { return b.id; })).forEach(function (id) {
    try { DriveApp.getFileById(id).addEditors(who); }
    catch (e) { warn.push('管理台帳の共有ができませんでした（' + e.message + '）。法務共有の設定で、ファイルを個別に共有できるか確かめてください'); }
  });
  return warn;
}

/** 変更の見張り：管理台帳ごとの onEdit と、5 分ごとの準備。デプロイした人の権限で動く。 */
function ensureTriggers_(bookId) {
  var ts = ScriptApp.getProjectTriggers();
  var has = function (fn, src) { return ts.some(function (t) { return t.getHandlerFunction() === fn && (!src || t.getTriggerSourceId() === src); }); };
  if (bookId && !has('onManageEdit', bookId)) ScriptApp.newTrigger('onManageEdit').forSpreadsheet(bookId).onEdit().create();
  if (!has('manageTick')) ScriptApp.newTrigger('manageTick').timeBased().everyMinutes(MANAGE.TICK_MINUTES).create();
}

/** 1 行目の説明から、月と元のシート名を読む。管理台帳のシートでなければ null。 */
function manageSheetInfo_(sh) {
  var a1 = String(sh.getRange(1, 1).getValue() || '');
  if (a1.indexOf(MANAGE.INFO) !== 0) return null;
  var p = Lib.inferPeriod(a1), m = /元のシート：(.+?)\s／/.exec(a1);
  return { period: p, sourceSheet: m ? m[1] : '' };
}

/** ② のとき：同じ月・同じ元のシートから作った管理台帳のシートの名前（無ければ ''）。 */
function findManageSheet_(cfg, period, sourceSheet) {
  var id = manageBookId_(cfg.code);
  if (!id || !period) return '';
  var book;
  try { book = SpreadsheetApp.openById(id); } catch (e) { return ''; }
  var hit = book.getSheets().filter(function (sh) {
    var info = manageSheetInfo_(sh);
    return info && info.period && info.period.y === period.y && info.period.m === period.m && Lib.norm(info.sourceSheet) === Lib.norm(sourceSheet);
  })[0];
  return hit ? hit.getName() : '';
}

// ───────────── ③ 管理台帳を作って第 1 版を発行 ─────────────

/**
 * 取り込んだ進行表（url）を、ゲームの管理台帳の新しいシートに写し、そのシートから選んだ発注先の第 1 版を発行する。
 * 選ばなかった・直す行がある発注先は、管理台帳で直すと ⑤ で「準備完了（新規）」になり、⑥ で発行できる。
 */
function createManage_(url, code, sheetName, selections, by) {
  var cfg = getTitle_(code);
  var pv = buildPreview_(url, code, sheetName, true);
  if (pv.needChoice) throw new Error('シートを選んでください');
  if (pv.problems.length) throw new Error(pv.problems.join('\n'));
  if (pv.manageSheet) throw new Error('この月の管理台帳（シート「' + pv.manageSheet + '」）はもうあります。変更は管理台帳に直接入力してください（⑤）');

  var book = manageBook_(cfg, true);
  var name = String(pv.sheetName).slice(0, 80);
  if (book.getSheetByName(name)) name = name + '（' + pv.period.y + '年' + pv.period.m + '月）';
  if (book.getSheetByName(name)) throw new Error('管理台帳に同じ名前のシート「' + name + '」があります');

  var values = pv._values, hr = pv.headerRow, cols = manageCols_();
  var width = values.reduce(function (m, r) { return Math.max(m, r.length); }, 0);
  var info = MANAGE.INFO + cfg.name + ' ' + pv.period.y + '年' + pv.period.m + '月分（元のシート：' + pv.sheetName + ' ／ ファイル：' + pv.fileName + '）。' +
    'シートの名前とこの行は変えないでください。変更は表に直接入力します。黄色の列（■変更の理由・■受注者の同意・■納品検収完了日）も入力に使います。灰色の ■ の列はツールが書きます。';
  var rows = [[info]].concat(values).map(function (r) {
    var o = []; for (var i = 0; i < width + cols.length; i++) o.push(r[i] === undefined ? '' : r[i]);
    return o;
  });
  cols.forEach(function (c, j) { rows[hr + 1][width + j] = c; });

  var sh = book.insertSheet(name);
  sh.getRange(1, 1, rows.length, rows[0].length).setValues(rows);
  var dataRows = Math.max(rows.length - (hr + 2), 1);
  sh.getRange(hr + 2, 1, 1, rows[0].length).setFontWeight('bold');
  sh.getRange(hr + 2, width + 1, dataRows + 1, MANAGE.TOOL_COLS.length).setBackground('#eeeeee');
  sh.getRange(hr + 2, width + MANAGE.TOOL_COLS.length + 1, dataRows + 1, MANAGE.INPUT_COLS.length).setBackground('#fff2cc');
  sh.setFrozenRows(hr + 2);
  // 作ったときの空のシート（「シート1」）を消す
  book.getSheets().forEach(function (x) { if (x.getName() !== name && x.getLastRow() === 0 && book.getSheets().length > 1) book.deleteSheet(x); });

  var res = selections && selections.length ? issueFromProgress_(manageUrl_(book.getId()), code, name, selections, by) : { done: [], skipped: [] };
  var sync = syncSheet_(cfg, book, name);
  return { bookUrl: manageUrl_(book.getId()) + '#gid=' + sh.getSheetId(), sheetName: name, done: res.done, skipped: res.skipped, sync: sync };
}

// ───────────── ⑤⑦ 管理台帳を読んで、準備・業務完了を書く ─────────────

/** 文字列のかんたんなハッシュ（下書きを作り直すかの見分けに使う）。 */
function hash_(s) {
  var h = 5381;
  for (var i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

function cellDate_(v) {
  if (v instanceof Date) return Utilities.formatDate(v, 'Asia/Tokyo', 'yyyy-MM-dd');
  var t = Lib.text(v);
  if (!t) return '';
  var d = Lib.parseDate(t, { y: new Date().getFullYear(), m: new Date().getMonth() + 1 });
  return d && d.ymd ? d.ymd : t;
}

/** 下書き（⑤）を置くフォルダ。 */
function draftFolder_() {
  var out = outputFolder_(null), it = out.getFoldersByName('訂正の下書き（送ると消えます）');
  return it.hasNext() ? it.next() : out.createFolder('訂正の下書き（送ると消えます）');
}

function trashFile_(url) {
  if (!url) return;
  try { DriveApp.getFileById(idFromUrl_(String(url))).setTrashed(true); } catch (e) { /* 消えていてもよい */ }
}

/**
 * 管理台帳の 1 シートを読んで、発注先ごとに
 *   ・前の版との差 → ■準備（準備完了／要対応）と、訂正の準備（台帳のシート）・下書きの PDF
 *   ・■納品検収完了日 が全品目にそろう → 台帳の状態を業務完了（⑦）
 * を書く。■ の灰色の列を書き直す。返り値：{ problems, orders: [{ vendorName, number, state, diffText }] }
 */
function syncSheet_(cfg, book, sheetName) {
  var bookId = book.getId(), sh = book.getSheetByName(sheetName);
  if (!sh) return { problems: ['管理台帳にシート「' + sheetName + '」がありません'], orders: [] };
  var pv = buildPreview_(manageUrl_(bookId), cfg.code, sheetName, true);
  if (pv.needChoice || pv.problems.length) return { problems: pv.problems.length ? pv.problems : ['シートを読めません'], orders: [] };

  var values = pv._values, hr = pv.headerRow, header = values[hr].map(Lib.norm), col = {};
  var width = values.reduce(function (m, r) { return Math.max(m, r.length); }, 0);
  manageCols_().forEach(function (c) {
    col[c] = header.indexOf(Lib.norm(c));
    if (col[c] < 0) {   // ■ の列を消されていたら右に足す
      col[c] = width++;
      sh.getRange(hr + 1, col[c] + 1).setValue(c);
    }
  });
  var n = values.length - hr - 1;
  var out = {};
  MANAGE.TOOL_COLS.forEach(function (c) { out[c] = []; for (var i = 0; i < n; i++) out[c].push(''); });
  var put = function (rowNumber, c, v) { var i = rowNumber - 1 - (hr + 1); if (i >= 0 && i < n) out[c][i] = v; };
  var cell = function (rowNumber, c) { return (values[rowNumber - 1] || [])[col[c]]; };

  var ledger = sheet_(CONFIG.SHEETS.ledger, CONFIG.LEDGER_HEADER), orders = listOrders_();
  var prepSh = sheet_(CONFIG.SHEETS.prep, CONFIG.PREP_HEADER), preps = readObjects_(prepSh);
  var vendors = listVendors_(), s = getSettings_(), result = { problems: [], orders: [] }, seen = {};

  pv.orders.forEach(function (o) {
    var rowsN = o.lines.map(function (l) { return l.rowNumber; });
    var reason = rowsN.map(function (r) { return Lib.text(cell(r, '■変更の理由')); }).filter(Boolean)[0] || '';
    var consent = rowsN.some(function (r) { return /^(済|はい|得た|同意|ok|yes|✓|○|〇)/i.test(Lib.text(cell(r, '■受注者の同意'))); });
    var doneDates = rowsN.map(function (r) { return cellDate_(cell(r, '■納品検収完了日')); });
    var L = o.existing ? orders.filter(function (x) { return String(x['発注番号']) === o.existing.number; })[0] : null;
    var state = '', diffText = '';
    seen[o.vendorKey] = true;

    if (L) {
      // 前の版で進行表から直接出した発注も、この管理台帳で見るようにする
      if (String(L['元の進行表']) !== bookId || String(L['元のシート']) !== sheetName) {
        writeObject_(ledger, { '元の進行表': bookId, '元のシート': sheetName }, L._row);
        L['元の進行表'] = bookId; L['元のシート'] = sheetName;
      }
      // ⑦ 納品検収完了日が全品目にそろえば業務完了（消せば発行済に戻す）
      var allDone = doneDates.length && doneDates.every(Boolean);
      if (allDone && L['状態'] === CONFIG.STATUS.issued) {
        var last = doneDates.slice().sort().pop();
        writeObject_(ledger, { '状態': CONFIG.STATUS.done, '業務完了日': last }, L._row);
        L['状態'] = CONFIG.STATUS.done;
      } else if (!allDone && L['状態'] === CONFIG.STATUS.done) {
        writeObject_(ledger, { '状態': CONFIG.STATUS.issued, '業務完了日': '' }, L._row);
        L['状態'] = CONFIG.STATUS.issued;
      }
      if (!o.diff.same) {
        diffText = diffText_(o.diff);
        if (L['状態'] === CONFIG.STATUS.done) state = MANAGE.ATTN + '業務完了の発注は訂正しません。変更を戻してください';
        else if (L['状態'] === CONFIG.STATUS.canceled) state = MANAGE.ATTN + '取消の発注です。変更を戻してください';
        else if (o.errors.length) state = MANAGE.ATTN + o.errors.join(' ／ ');
        else if (!reason) state = MANAGE.ATTN + '■変更の理由 を書いてください';
        else if (o.diff.consent.length && !consent) state = MANAGE.ATTN + '受注者の同意が要る変更です（' + o.diff.consent.join('、') + '）。同意を得たら ■受注者の同意 に「済」と入れてください';
        else state = MANAGE.READY;
      }
    } else {
      state = o.errors.length ? MANAGE.ATTN + o.errors.join(' ／ ') : MANAGE.NEW_READY;
    }

    var nextRev = L ? Number(L['版']) + 1 : 1;
    var statusText = L ? L['状態'] + (L['状態'] === CONFIG.STATUS.issued ? (Number(L['送付した版'] || 0) >= Number(L['版']) ? '・送付済' : '・未送付') : '') : '未発行';
    var shown = state === MANAGE.READY ? state + '（第' + nextRev + '版。⑥ で送れます）' : state === MANAGE.NEW_READY ? state + '（⑥ で発行して送れます）' : state;
    rowsN.forEach(function (r, i) {
      put(r, '■発注番号', L ? String(L['発注番号']) : '');
      put(r, '■版', L ? Number(L['版']) : '');
      put(r, '■状態', statusText);
      put(r, '■準備', shown);
      put(r, '■変わった項目', i === 0 ? diffText : '');
    });

    // 訂正の準備（台帳のシート）と下書きの PDF
    var key = pv.progressKey + '|' + o.vendorKey;
    var rec = preps.filter(function (x) { return String(x['鍵']) === key; })[0] || null;
    var vendor = vendors.filter(function (v) { return v.key === o.vendorKey; })[0];
    var prepKey = hash_(JSON.stringify([o.lines.map(function (l) { return [l.key, l.itemNo, l.itemName, l.artist, l.amount, l.rough, l.due, l.payDue, l.spec]; }), reason, nextRev, todayYmd_()]));
    var draft = rec ? String(rec['下書きPDF'] || '') : '';
    if (isReady_(state) && vendor) {
      if (!rec || String(rec['準備の鍵']) !== prepKey || !draft) {
        trashFile_(draft);
        var po = buildPo_({ cfg: cfg, vendor: vendor, artists: o.artists, lines: o.lines, subject: L ? String(L['件名']) : subjectOf_(cfg, pv.period, vendor),
          specialTerms: L ? String(L['特約'] || '') : '', existing: L, reason: reason, by: L ? String(L['最終修正者'] || L['作成者'] || '') : '' }, L ? String(L['発注番号']) : '（発行のときに振ります）', nextRev, todayYmd_());
        po.draft = true;
        draft = renderOrder_(po, draftFolder_()).pdfUrl;
      }
    } else if (draft) { trashFile_(draft); draft = ''; }
    if (rec || state) {
      writeObject_(prepSh, {
        '鍵': key, 'タイトル': cfg.code, '管理台帳': bookId, 'シート': sheetName, '発注先コード': o.vendorKey, '発注先': o.vendorName,
        '発注番号': L ? String(L['発注番号']) : '', '次の版': nextRev, '準備': state, '変わった項目': diffText, '理由': reason, '同意': consent ? '得た' : '',
        '下書きPDF': draft, '準備の鍵': isReady_(state) ? prepKey : '', '更新日時': nowText_()
      }, rec ? rec._row : null);
    }
    result.orders.push({ vendorName: o.vendorName, number: L ? String(L['発注番号']) : '', state: state, diffText: diffText });
  });

  // 取引先に当てられない行・発注から外した行
  pv.unresolved.forEach(function (u) { put(u.rowNumber, '■準備', MANAGE.ATTN + u.error); });
  pv.excluded.forEach(function (x) { put(x.rowNumber, '■準備', '対象外：' + x.reason); });

  // このシートから出した発注で、行がすべて消えたもの
  orders.filter(function (x) { return String(x['元の進行表']) === bookId && String(x['元のシート']) === sheetName && !seen[String(x['発注先コード'])] && x['状態'] === CONFIG.STATUS.issued; })
    .forEach(function (x) { result.problems.push(x['発注番号'] + '（' + x['発注先'] + '）の行が管理台帳からなくなりました。取り消すときは法務に連絡してください'); });

  if (n > 0) MANAGE.TOOL_COLS.forEach(function (c) { sh.getRange(hr + 2, col[c] + 1, n, 1).setValues(out[c].map(function (v) { return [v]; })); });
  return result;
}

/** 管理台帳（ブック ID）の 1 シートを準備し直す。 */
function syncManaged_(bookId, sheetName) {
  var b = listManageBooks_().filter(function (x) { return x.id === bookId; })[0];
  if (!b) return null;
  var cfg = getTitle_(b.code), book = SpreadsheetApp.openById(bookId);
  return withLock_(function () { return syncSheet_(cfg, book, sheetName); });
}

/** すべての管理台帳（code があればそのゲームだけ）を準備し直す。返り値：[{ game, sheet, problems, orders }] */
function syncAll_(code) {
  var out = [];
  listManageBooks_().filter(function (b) { return !code || b.code === code; }).forEach(function (b) {
    var book = SpreadsheetApp.openById(b.id), cfg = getTitle_(b.code);
    book.getSheets().forEach(function (sh) {
      if (!manageSheetInfo_(sh)) return;
      var r = withLock_(function () { return syncSheet_(cfg, book, sh.getName()); });
      out.push({ game: b.name, sheet: sh.getName(), problems: r.problems, orders: r.orders });
    });
  });
  var props = PropertiesService.getScriptProperties(), all = props.getProperties();
  Object.keys(all).forEach(function (k) { if (k.indexOf('pending:') === 0) props.deleteProperty(k); });
  return out;
}

// ───────────── 見張り（トリガー） ─────────────

/** 管理台帳が直されたとき（インストール型の onEdit）。■準備 に「確認中」を書き、準備を待つ印を残すだけ（重い処理はしない）。 */
function onManageEdit(e) {
  try {
    var sh = e.range.getSheet();
    if (!manageSheetInfo_(sh)) return;
    var top = sh.getRange(1, 1, Math.min(16, sh.getLastRow()), sh.getLastColumn()).getValues(), hr = -1, cPrep = -1, tool = [];
    for (var r = 0; r < top.length && hr < 0; r++) {
      var c = top[r].map(Lib.norm).indexOf(Lib.norm('■準備'));
      if (c >= 0) { hr = r; cPrep = c; tool = MANAGE.TOOL_COLS.map(function (t) { return top[r].map(Lib.norm).indexOf(Lib.norm(t)); }); }
    }
    if (hr < 0) return;
    var r1 = e.range.getRow(), r2 = r1 + e.range.getNumRows() - 1, c1 = e.range.getColumn() - 1, c2 = c1 + e.range.getNumColumns() - 1;
    if (r2 < hr + 2) return;   // 説明・見出しの行
    var onlyTool = true;
    for (var cc = c1; cc <= c2; cc++) if (tool.indexOf(cc) < 0) onlyTool = false;
    if (onlyTool) return;      // ツールの列を直されても見ない（次の準備で書き直す）
    var from = Math.max(r1, hr + 2), rows = [];
    for (var i = from; i <= r2; i++) rows.push([MANAGE.WAIT]);
    sh.getRange(from, cPrep + 1, rows.length, 1).setValues(rows);
    PropertiesService.getScriptProperties().setProperty('pending:' + sh.getParent().getId() + ':' + sh.getName(), String(Date.now()));
  } catch (err) { console.error(err); }
}

/** 5 分ごと：直されてから少したった管理台帳のシートを準備し直す。 */
function manageTick() {
  var props = PropertiesService.getScriptProperties(), all = props.getProperties(), now = Date.now();
  Object.keys(all).filter(function (k) { return k.indexOf('pending:') === 0; }).forEach(function (k) {
    if (now - Number(all[k]) < MANAGE.QUIET_MS) return;
    var rest = k.slice('pending:'.length), i = rest.indexOf(':');
    try { syncManaged_(rest.slice(0, i), rest.slice(i + 1)); } catch (e) { console.error(e); }
    if (props.getProperty(k) === all[k]) props.deleteProperty(k);
  });
}

// ───────────── ④⑥ メールで送る ─────────────

function fill_(tpl, x) {
  return String(tpl).replace(/\{([^{}]+)\}/g, function (m, k) { return x[k] === undefined ? m : String(x[k]); });
}

/**
 * 台帳の 1 行（最新の版）を、取引先のメールへ PDF を添えて送る。送った版を台帳に残す。
 * 設定の「テストの送り先」があれば、そこにだけ送り、送ったことにはしない。
 * メールはウェブアプリをデプロイした人のアカウントから出る（返信先は押した人）。
 */
function sendOrderMail_(L, by, extra) {
  var s = getSettings_();
  var vendor = listVendors_().filter(function (v) { return v.key === String(L['発注先コード']); })[0];
  if (!vendor) throw new Error('取引先「' + L['発注先'] + '」が取引先シートにありません');
  if (!vendor.email) throw new Error('取引先「' + L['発注先'] + '」のメールが未登録です（取引先シートの「メール」）');
  var rev = Number(L['版']), test = Lib.text(s.mailTestTo);
  var x = {
    '発注先': L['発注先'], '件名': L['件名'], '発注番号': L['発注番号'], '版': rev, '当社名': s.companyName, '部署': s.companyDept,
    '担当者': s.staffName || by, '担当者メール': by, '理由': (extra && extra.reason) || '', '変わった項目': (extra && extra.diffText) || ''
  };
  var subject = (test ? '【テスト】' : '') + (rev > 1 ? '【発注書・訂正（第' + rev + '版）】' : '【発注書】') + L['件名'] + '（' + L['発注番号'] + '）';
  var body = fill_(rev > 1 ? (s.mailBodyRevised || CONFIG.MAIL_REVISED) : (s.mailBodyFirst || CONFIG.MAIL_FIRST), x);
  if (test) body = '（テスト：本番では ' + vendor.email + ' に送ります）\n\n' + body;
  var pdf = DriveApp.getFileById(idFromUrl_(String(L['PDF URL']))).getBlob();
  MailApp.sendEmail({ to: test || vendor.email, cc: by, replyTo: by, name: s.companyName || '', subject: subject, body: body, attachments: [pdf] });
  if (!test) {
    writeObject_(sheet_(CONFIG.SHEETS.ledger, CONFIG.LEDGER_HEADER), { '送付した版': rev, 'メール送信日時': nowText_(), 'メール送信先': vendor.email }, L._row);
  }
  return { number: String(L['発注番号']), rev: rev, vendorName: String(L['発注先']), to: test || vendor.email, test: !!test };
}

/** ④ 発行したがまだ送っていない版を送る。numbers：発注番号の配列。 */
function sendIssued_(numbers, by) {
  var done = [], skipped = [], touched = {};
  numbers.forEach(function (no) {
    try {
      var L = findOrder_(no);
      if (L['状態'] !== CONFIG.STATUS.issued) throw new Error('状態が「' + L['状態'] + '」です');
      if (Number(L['送付した版'] || 0) >= Number(L['版'])) throw new Error('第' + L['版'] + '版はもう送ってあります');
      done.push(sendOrderMail_(L, by, null));
      if (L['元の進行表']) touched[L['元の進行表'] + ':' + L['元のシート']] = true;
    } catch (e) { skipped.push({ number: no, reason: e.message }); }
  });
  resyncTouched_(touched);
  return { done: done, skipped: skipped };
}

/** ⑥ 準備完了の訂正版（と新規）を発行して送る。keys：訂正の準備の鍵。管理台帳を読み直してから発行する。 */
function sendPrepared_(keys, by) {
  var preps = readObjects_(sheet_(CONFIG.SHEETS.prep, CONFIG.PREP_HEADER)), done = [], skipped = [], groups = {}, touched = {};
  keys.forEach(function (k) {
    var r = preps.filter(function (x) { return String(x['鍵']) === k; })[0];
    if (!r) { skipped.push({ key: k, reason: '準備が見つかりません（もう送ったかもしれません）' }); return; }
    var g = r['管理台帳'] + ':' + r['シート'];
    (groups[g] = groups[g] || { code: String(r['タイトル']), bookId: String(r['管理台帳']), sheet: String(r['シート']), keys: [] }).keys.push(k);
  });
  Object.keys(groups).forEach(function (gk) {
    var g = groups[gk], cfg = getTitle_(g.code), book = SpreadsheetApp.openById(g.bookId);
    withLock_(function () { syncSheet_(cfg, book, g.sheet); });   // 送る直前の内容で確かめ直す
    var now = readObjects_(sheet_(CONFIG.SHEETS.prep, CONFIG.PREP_HEADER)), sel = [], recs = {};
    g.keys.forEach(function (k) {
      var r = now.filter(function (x) { return String(x['鍵']) === k; })[0];
      if (!r || !isReady_(r['準備'])) { skipped.push({ key: k, vendorName: r ? String(r['発注先']) : '', reason: r ? String(r['準備'] || '変更がなくなりました') : '準備が見つかりません' }); return; }
      var L = r['発注番号'] ? findOrder_(r['発注番号']) : null;
      recs[String(r['発注先コード'])] = r;
      sel.push({ vendorKey: String(r['発注先コード']), reason: String(r['理由'] || ''), consent: String(r['同意']) === '得た', specialTerms: L ? String(L['特約'] || '') : '' });
    });
    if (!sel.length) return;
    var res = issueFromProgress_(manageUrl_(g.bookId), g.code, g.sheet, sel, by);
    res.skipped.forEach(function (x) { skipped.push({ vendorName: x.vendorName || x.vendorKey, reason: x.reason }); });
    res.done.forEach(function (d) {
      var L = findOrder_(d.number), r = recs[String(L['発注先コード'])] || {};
      try { done.push(sendOrderMail_(L, by, { reason: r['理由'], diffText: r['変わった項目'] })); }
      catch (e) { skipped.push({ number: d.number, vendorName: d.vendorName, reason: '発行しましたが、メールを送れませんでした：' + e.message + '（④ から送り直せます）' }); }
      trashFile_(r['下書きPDF']);
    });
    touched[g.bookId + ':' + g.sheet] = true;
  });
  resyncTouched_(touched);
  return { done: done, skipped: skipped };
}

function resyncTouched_(touched) {
  Object.keys(touched).forEach(function (k) {
    var i = k.indexOf(':');
    try { syncManaged_(k.slice(0, i), k.slice(i + 1)); } catch (e) { console.error(e); }
  });
}

// ───────────── 画面に出す状況 ─────────────

/** 手順の画面・④⑥・⑤⑦ に出す一覧。 */
function manageStatus_() {
  var orders = listOrders_(), books = listManageBooks_();
  var preps = readObjects_(sheet_(CONFIG.SHEETS.prep, CONFIG.PREP_HEADER)).filter(function (r) { return r['準備']; });
  var readyNos = {};
  preps.forEach(function (r) { if (isReady_(r['準備']) && r['発注番号']) readyNos[String(r['発注番号'])] = true; });
  var vendors = listVendors_(), mailOf = function (k) { var v = vendors.filter(function (x) { return x.key === String(k); })[0]; return v ? v.email : ''; };
  var bookName = {}; books.forEach(function (b) { bookName[b.id] = b.name; });
  var row = function (o) {
    return { number: String(o['発注番号']), rev: Number(o['版']), sentRev: Number(o['送付した版'] || 0), status: String(o['状態']), title: String(o['タイトル']),
      vendor: String(o['発注先']), email: mailOf(o['発注先コード']), subject: String(o['件名']), total: Number(o['合計']) || 0, pdfUrl: String(o['PDF URL']),
      sentAt: String(o['メール送信日時'] || ''), doneAt: o['業務完了日'] instanceof Date ? Utilities.formatDate(o['業務完了日'], 'Asia/Tokyo', 'yyyy-MM-dd') : String(o['業務完了日'] || ''),
      game: bookName[String(o['元の進行表'])] || '', sheet: String(o['元のシート'] || '') };
  };
  var prep = function (r) {
    return { key: String(r['鍵']), game: bookName[String(r['管理台帳'])] || String(r['タイトル']), sheet: String(r['シート']), vendor: String(r['発注先']),
      number: String(r['発注番号'] || ''), nextRev: Number(r['次の版']) || 1, state: String(r['準備']), diffText: String(r['変わった項目'] || ''),
      reason: String(r['理由'] || ''), draftUrl: String(r['下書きPDF'] || ''), bookUrl: manageUrl_(String(r['管理台帳'])) };
  };
  var s = getSettings_();
  return {
    games: listTitles_(false).map(function (t) { return { code: t.code, name: t.name }; }),
    books: books.map(function (b) { return { code: b.code, name: b.name, url: manageUrl_(b.id) }; }),
    unsent: orders.filter(function (o) { return o['状態'] === CONFIG.STATUS.issued && Number(o['送付した版'] || 0) < Number(o['版']) && !readyNos[String(o['発注番号'])]; }).map(row),
    ready: preps.filter(function (r) { return isReady_(r['準備']); }).map(prep),
    attention: preps.filter(function (r) { return String(r['準備']).indexOf(MANAGE.ATTN) === 0; }).map(prep),
    issued: orders.filter(function (o) { return o['状態'] === CONFIG.STATUS.issued; }).length,
    done: orders.filter(function (o) { return o['状態'] === CONFIG.STATUS.done; }).map(row),
    pending: Object.keys(PropertiesService.getScriptProperties().getProperties()).filter(function (k) { return k.indexOf('pending:') === 0; }).length,
    mailTestTo: s.mailTestTo || '', sender: Session.getEffectiveUser().getEmail()
  };
}
