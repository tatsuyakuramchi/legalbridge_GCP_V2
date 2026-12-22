/**
 * 発注書作成ツール（業務委託・基本契約なし）：Web アプリの入口と、画面から呼ぶ関数（google.script.run）。
 * 設計：docs/gas-outsourcing-po-tool.md
 *
 * 画面から呼ぶ関数は api で始め、最初に guard_() で使える人か確かめる。
 * 返す値は画面に出す形（Date は使わず、日付は 'yyyy-MM-dd' の文字）。
 */

function doGet(e) {
  var t = HtmlService.createTemplateFromFile('Index');
  t.initialTitle = (e && e.parameter && e.parameter.title) || '';
  return t.evaluate().setTitle('業務委託 発注書 作成ツール').setXFrameOptionsMode(HtmlService.XFrameOptionsMode.DEFAULT);
}

function run_(adminOnly, fn) {
  var me = guard_(adminOnly);
  return fn(me);
}

function apiBootstrap() {
  var me = currentUser_();
  var admin = me && isAdmin_(me);
  var allowed = admin || emails_(getSettings_().users).indexOf(me) >= 0;
  var s = getSettings_();
  var out = { me: me, admin: admin, allowed: allowed, ready: false, notLegal: false, ledgerGone: false, legalLabel: CONFIG.LEGAL_LABEL, titles: [], vendors: [] };
  if (!allowed || !s.ledgerId) return out;
  // 台帳が法務共有の外（前の版でマイドライブに作ったなど）なら、初期設定で移すまで使わせない
  if (!inLegalDrive_(s.ledgerId) || !inLegalDrive_(s.outputFolderId)) {
    var st = fileState_(s.ledgerId);
    if (st === 'missing' || st === 'trashed') out.ledgerGone = true; else out.notLegal = true;
    return out;
  }
  out.ready = true;
  out.titles = listTitles_(admin).map(function (t) { return { code: t.code, name: t.name, enabled: t.enabled, spec: t.columns.spec.map(function (x) { return x.label; }) }; });
  out.vendors = listVendors_().map(function (v) { return { key: v.key, name: vendorDisplayName_(v), kind: v.kind }; });
  return out;
}

function apiPreview(url, titleCode, sheetName) {
  return run_(false, function () { return buildPreview_(url, titleCode, sheetName || null); });
}

function apiIssueFromProgress(url, titleCode, sheetName, selections) {
  return run_(false, function (me) { return issueFromProgress_(url, titleCode, sheetName, selections || [], me); });
}

function apiIssueFromForm(payload) {
  return run_(false, function (me) { return issueFromForm_(payload, me); });
}

function apiLoadOrder(number) {
  return run_(false, function () { return loadOrder_(number); });
}

/** 訂正：元の進行表（または差し替えた進行表）を読み直して、その発注の発注先の分だけ前の版と比べる。 */
function apiPreviewRevision(number, url, sheetName) {
  return run_(false, function () {
    var o = loadOrder_(number);
    if (o.status === CONFIG.STATUS.canceled) throw new Error('取消の発注は訂正できません');
    var src = url || (o.sourceId ? 'https://drive.google.com/file/d/' + o.sourceId + '/view' : '');
    if (!src) throw new Error('この発注は入力フォームで作ったものです。「フォームで直す」を使ってください');
    var pv = buildPreview_(src, o.titleCode, sheetName || o.sheetName || null);
    if (pv.needChoice || pv.problems.length) return pv;
    pv.orders = pv.orders.filter(function (x) { return x.vendorKey === o.vendorKey; });
    pv.orders.forEach(function (x) {
      x.existing = { number: o.number, rev: o.rev, status: o.status };
      x.diff = Lib.diffLines(linesOf_(o.number, o.rev), x.lines);
    });
    pv.revisionOf = o.number;
    pv.url = src;
    return pv;
  });
}

/** 訂正：差し替えた進行表から再発行する（元の進行表から出した発注でなくても、発注番号で当てる）。 */
function apiIssueRevisionFromProgress(number, url, sheetName, reason, consent) {
  return run_(false, function (me) {
    var o = loadOrder_(number);
    var src = url || 'https://drive.google.com/file/d/' + o.sourceId + '/view';
    var pv = buildPreview_(src, o.titleCode, sheetName || o.sheetName || null);
    if (pv.needChoice) throw new Error('シートを選んでください');
    if (pv.problems.length) throw new Error(pv.problems.join('\n'));
    var grp = pv.orders.filter(function (x) { return x.vendorKey === o.vendorKey; })[0];
    if (!grp) throw new Error('進行表に、この発注先（' + o.vendorName + '）の行がありません。発注をやめるときは法務に取消を頼んでください');
    if (grp.errors.length) throw new Error('直す行があります：\n' + grp.errors.join('\n'));
    var cfg = getTitle_(o.titleCode), vendor = listVendors_().filter(function (v) { return v.key === o.vendorKey; })[0];
    var res = withLock_(function () {
      var existing = findOrder_(number);
      var diff = Lib.diffLines(linesOf_(number, existing['版']), grp.lines);
      checkRevision_(diff, reason, consent);
      return issueOne_({
        cfg: cfg, vendor: vendor, artists: grp.artists, lines: grp.lines, subject: String(existing['件名']), specialTerms: String(existing['特約'] || ''),
        source: { id: pv.sourceId, fileName: pv.fileName, sheetName: pv.sheetName, key: pv.progressKey }, existing: existing, reason: reason, consent: consent, diff: diff, by: me
      });
    });
    // 管理台帳から出した発注なら、管理台帳の ■ の列を書き直す
    if (pv.sourceId === manageBookId_(o.titleCode)) { try { syncManaged_(pv.sourceId, pv.sheetName); } catch (e) { console.error(e); } }
    return res;
  });
}

// ───────────── 手順 ③〜⑦（Manage.gs） ─────────────

/** ③ 取り込んだ進行表から管理台帳のシートを作り、選んだ発注先の第 1 版を発行する。 */
function apiCreateManage(url, titleCode, sheetName, selections) {
  return run_(false, function (me) { return createManage_(url, titleCode, sheetName, selections || [], me); });
}

/** 手順の画面・④⑥・⑤⑦ の一覧。 */
function apiManageStatus() {
  return run_(false, function () { return manageStatus_(); });
}

/** ⑤ 管理台帳の変更を今すぐ確かめる（5 分を待たない）。 */
function apiSyncNow(code) {
  return run_(false, function () { return { results: syncAll_(code || ''), status: manageStatus_() }; });
}

/** ④ 発行済・未送付の発注書をメールで送る。 */
function apiSendIssued(numbers) {
  return run_(false, function (me) { var r = sendIssued_(numbers || [], me); r.status = manageStatus_(); return r; });
}

/** ⑥ 準備完了の訂正版（と新規）を発行してメールで送る。 */
function apiSendPrepared(keys) {
  return run_(false, function (me) { var r = sendPrepared_(keys || [], me); r.status = manageStatus_(); return r; });
}

/** Excel のアップロード：保存して URL を返す（画面はこの URL で「読み込む」）。 */
function apiUploadSource(fileName, base64) {
  return run_(false, function () { return saveUpload_(fileName, base64); });
}

function apiRecentOrders() {
  return run_(false, function () {
    return listOrders_().slice(-30).reverse().map(function (o) {
      return { number: String(o['発注番号']), rev: Number(o['版']), status: String(o['状態']), title: String(o['タイトル']), vendor: String(o['発注先']), subject: String(o['件名']), total: Number(o['合計']) || 0, pdfUrl: String(o['PDF URL']) };
    });
  });
}

// ───────────── 管理者 ─────────────

function apiGetSettings() { return run_(true, function () { return withPlaces_(getSettings_()); }); }
function withPlaces_(s) { s.places = places_(); s.vendorSync = vendorSyncStatus_(); return s; }
function apiRenderSample() { return run_(true, function () { return renderSample_(); }); }
function apiSaveSettings(input) {
  return run_(true, function () { var s = saveSettings_(input); shareManageBooks_(null); return withPlaces_(s); });
}

function apiGetTitle(code) {
  return run_(false, function () {
    if (!code) return defaultTitleConfig_('', '', [{ label: 'イラスト指定', aliases: ['イラスト指定'] }]);
    var t = listTitles_(true).filter(function (c) { return c.code === code; })[0];
    if (!t) throw new Error('タイトル「' + code + '」がありません');
    delete t._row;
    return t;
  });
}

function apiSaveTitle(cfg) { return run_(false, function (me) { saveTitle_(cfg, me); return apiBootstrap(); }); }

/** タイトルを複製して足す：設定をまるごと写し、コードと名前だけ変える。 */
function apiCopyTitle(fromCode, newCode, newName) {
  return run_(false, function (me) {
    var t = listTitles_(true).filter(function (c) { return c.code === fromCode; })[0];
    if (!t) throw new Error('複製元のタイトル「' + fromCode + '」がありません');
    if (listTitles_(true).some(function (c) { return c.code === newCode; })) throw new Error('タイトルコード「' + newCode + '」はもうあります');
    delete t._row; t.code = newCode; t.name = newName || newCode; t.enabled = true;
    saveTitle_(t, me);
    return apiBootstrap();
  });
}

/**
 * 初期設定：法務共有（CONFIG.LEGAL_FOLDER_ID）の中に出力フォルダ・台帳（台帳・明細・修正履歴・取引先・タイトル設定のシート）を作り、
 * タイトル設定の初期値（NARUTO・OP・BS）を入れる。何度押しても既存のデータは消さない。
 * 前の版でマイドライブなどに作った台帳・PDF は、法務共有の出力フォルダに移す（ファイルの ID・URL は変わらない）。
 */
function apiSetup() {
  return run_(true, function (me) {
    var props = PropertiesService.getScriptProperties(), s = getSettings_(), moved = [];
    var legal;
    try { legal = DriveApp.getFolderById(CONFIG.LEGAL_FOLDER_ID); }
    catch (e) { throw new Error('法務共有（' + CONFIG.LEGAL_LABEL + '）を開けません。デプロイした人（' + Session.getEffectiveUser().getEmail() + '）を共有ドライブのメンバー（コンテンツ管理者）にしてください'); }

    // 出力フォルダ：法務共有の中に無ければ作る（同じ名前のフォルダがあればそれを使う）
    var out = null, oldOut = null;
    if (s.outputFolderId && inLegalDrive_(s.outputFolderId)) out = DriveApp.getFolderById(s.outputFolderId);
    else {
      if (s.outputFolderId) { try { oldOut = DriveApp.getFolderById(s.outputFolderId); } catch (e) { /* 消えていれば移すものは無い */ } }
      var it = legal.getFoldersByName(CONFIG.OUTPUT_FOLDER_NAME);
      out = it.hasNext() ? it.next() : legal.createFolder(CONFIG.OUTPUT_FOLDER_NAME);
      props.setProperty('outputFolderId', out.getId());
    }
    LEGAL_CHECKED_[out.getId()] = true;

    // 台帳：無ければ作る。法務共有の外にあれば移す（作り直すと発注番号が 1 に戻るので、移す）
    if (!s.ledgerId) {
      var book = SpreadsheetApp.create(CONFIG.LEDGER_NAME);
      DriveApp.getFileById(book.getId()).moveTo(out);
      props.setProperty('ledgerId', book.getId());
      book.getSheets()[0].setName(CONFIG.SHEETS.ledger);
    } else if (!inLegalDrive_(s.ledgerId)) {
      // 台帳そのものが無い（消えた・ごみ箱・権限が無い）ときは、移せない。理由と直し方をはっきり返す
      var gone = fileState_(s.ledgerId);
      if (gone === 'trashed') throw new Error('台帳がごみ箱にあります。Drive のごみ箱から元に戻してから、もう一度押してください。戻せないときは、この画面の「保存先」にある「台帳を作り直す」を押してください');
      if (gone === 'missing') throw new Error('台帳が見つかりません（消されたか、デプロイした人 ' + Session.getEffectiveUser().getEmail() + ' に権限がありません）。この画面の「保存先」にある「台帳を作り直す」を押してください');
      try { DriveApp.getFileById(s.ledgerId).moveTo(out); }
      catch (e) { throw new Error('台帳を法務共有に移せません（' + e.message + '）。台帳を手で「' + CONFIG.OUTPUT_FOLDER_NAME + '」に移してから、もう一度押してください'); }
      moved.push('台帳');
    }
    LEGAL_CHECKED_[getSettings_().ledgerId] = true;

    // 前の出力フォルダの中身（PDF・取り込んだ進行表）を移す。読み込み用の一時フォルダは移さない
    if (oldOut) moved.push.apply(moved, moveContents_(oldOut, out));
    ['tmpFolderId', 'uploadFolderId'].forEach(function (k) {
      var id = props.getProperty(k);
      if (id && !inLegalDrive_(id)) props.deleteProperty(k);
    });

    var ledger = sheet_(CONFIG.SHEETS.ledger, CONFIG.LEDGER_HEADER);
    if (ledger.getLastRow() < 1 || !ledger.getRange(1, 1).getValue()) {
      ledger.getRange(1, 1, 1, CONFIG.LEDGER_HEADER.length).setValues([CONFIG.LEDGER_HEADER]).setFontWeight('bold');
      ledger.setFrozenRows(1);
    }
    sheet_(CONFIG.SHEETS.lines, CONFIG.LINES_HEADER);
    sheet_(CONFIG.SHEETS.history, CONFIG.HISTORY_HEADER);
    sheet_(CONFIG.SHEETS.vendors, CONFIG.VENDORS_HEADER);
    var have = listTitles_(true).map(function (t) { return t.code; });
    DEFAULT_TITLES.forEach(function (t) { if (have.indexOf(t.code) < 0) saveTitle_(t, me); });
    return { settings: withPlaces_(getSettings_()), ledgerUrl: ledgerBook_().getUrl(), outputFolderUrl: out.getUrl(), moved: moved,
      oldFolderUrl: oldOut ? oldOut.getUrl() : '' };
  });
}

/**
 * 台帳を作り直す：覚えている台帳が見つからない・ごみ箱にあるときだけ。台帳が生きているうちは断る（まちがって番号を 1 に戻さないため）。
 * 前の台帳の ID は ledgerIdOld に残す（あとで見つかったときに戻せるように）。
 */
function apiRecreateLedger() {
  return run_(true, function () {
    var props = PropertiesService.getScriptProperties(), id = getSettings_().ledgerId, st = fileState_(id);
    if (id && st !== 'missing' && st !== 'trashed') throw new Error('台帳はまだあります。作り直しません（保存先の「台帳」のリンクから開けます）');
    if (id) { props.setProperty('ledgerIdOld', id); props.deleteProperty('ledgerId'); delete LEGAL_CHECKED_[id]; }
    var r = apiSetup();
    r.recreated = true;
    return r;
  });
}

/** from の中のファイルを to に移す（フォルダは同じ名前のフォルダを to の中に作って中身を移す）。返り値：移したものの説明。 */
function moveContents_(from, to) {
  var done = [], n = 0, files = from.getFiles();
  while (files.hasNext()) { files.next().moveTo(to); n++; }
  if (n) done.push(from.getName() + ' のファイル ' + n + ' 件');
  var folders = from.getFolders();
  while (folders.hasNext()) {
    var f = folders.next(), name = f.getName();
    if (name === CONFIG.TMP_FOLDER_NAME) continue;
    var it = to.getFoldersByName(name), dest = it.hasNext() ? it.next() : to.createFolder(name);
    done.push.apply(done, moveContents_(f, dest));
  }
  return done;
}

function include_(name) { return HtmlService.createHtmlOutputFromFile(name).getContent(); }

/**
 * 権限の許可：clasp push のあと、デプロイした人がスクリプトエディタでこの関数を 1 回実行する。
 * トリガー（管理台帳の見張り）・メールの送信・ファイルの共有の権限を、まとめて許可するため。
 */
function authorize() {
  ScriptApp.getProjectTriggers();
  MailApp.getRemainingDailyQuota();
  DriveApp.getRootFolder();
  SpreadsheetApp.getActiveSpreadsheet();
  return 'ok';
}
