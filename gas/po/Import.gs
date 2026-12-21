/**
 * 発注書作成ツール：進行表（xlsx か Google スプレッドシート）を読む。
 * xlsx は GAS で直接読めないので、Google スプレッドシートに変換した写しを読み込み用のフォルダに作り、読んだら消す（元のファイルは触らない）。
 */

/** URL から ファイル ID と gid。 */
function parseSourceUrl_(url) {
  var s = String(url || '').trim();
  var id = idFromUrl_(s);
  if (!/^[A-Za-z0-9_-]{20,}$/.test(id)) throw new Error('進行表の URL が読めません');
  var g = /[#&?]gid=(\d+)/.exec(s);
  return { id: id, gid: g ? Number(g[1]) : null };
}

/**
 * 進行表の 1 枚のシートの値を読む。
 * sheetName を渡せばそのシート。無ければ、Google スプレッドシートは gid のシート、xlsx は見出し（作家名・報酬）がそろうシート。
 * 返り値：{ sourceId, fileName, sheetName, sheetNames（候補）, values, needChoice }
 */
function readSource_(url, cfg, sheetName) {
  var src = parseSourceUrl_(url), file;
  try { file = DriveApp.getFileById(src.id); } catch (e) { throw new Error('進行表を開けません（共有されているか確かめてください）'); }
  var mime = file.getMimeType(), book, copyId = null;
  if (mime === MimeType.GOOGLE_SHEETS) book = SpreadsheetApp.openById(src.id);
  else if (/spreadsheetml|ms-excel/.test(mime)) {
    var meta = Drive.Files.copy({ name: '[読み込み用] ' + file.getName(), mimeType: MimeType.GOOGLE_SHEETS, parents: [tmpFolder_().getId()] }, src.id, { supportsAllDrives: true });
    copyId = meta.id;
    book = SpreadsheetApp.openById(copyId);
  } else throw new Error('進行表は Excel（xlsx）か Google スプレッドシートにしてください（' + mime + '）');

  try {
    var sheets = book.getSheets(), target = null;
    if (sheetName) target = book.getSheetByName(sheetName);
    else if (copyId === null && src.gid !== null) target = sheets.filter(function (s) { return s.getSheetId() === src.gid; })[0] || null;
    var candidates = sheets.filter(function (s) {
      var top = s.getRange(1, 1, Math.min(15, Math.max(s.getLastRow(), 1)), Math.max(s.getLastColumn(), 1)).getValues();
      return Lib.findHeaderRow(top, cfg) >= 0;
    }).map(function (s) { return s.getName(); });
    if (!target) {
      if (candidates.length === 1) target = book.getSheetByName(candidates[0]);
      else if (!candidates.length) throw new Error('「' + cfg.columns.roles.artist[0] + '」と「' + cfg.columns.roles.amount[0] + '」の列があるシートが見つかりません。タイトルが合っているか確かめてください');
      else return { sourceId: src.id, fileName: file.getName(), sheetNames: candidates, needChoice: true };
    }
    return {
      sourceId: src.id, fileName: file.getName(), sheetName: target.getName(), sheetNames: candidates, needChoice: false,
      values: target.getDataRange().getValues()
    };
  } finally {
    if (copyId) { try { DriveApp.getFileById(copyId).setTrashed(true); } catch (e) { /* 消せなくても読み込みは続ける */ } }
  }
}

/**
 * アップロードされた進行表（Excel）を、出力フォルダの「取り込んだ進行表」に保存して、その URL を返す。
 * 以後は URL から読むのと同じ流れ（保存したファイルが「元の進行表」として台帳に残る）。
 */
function saveUpload_(fileName, base64) {
  var name = String(fileName || '').trim();
  if (!/\.(xlsx|xlsm|xls)$/i.test(name)) throw new Error('Excel のファイル（.xlsx）を選んでください（' + name + '）');
  var bytes = Utilities.base64Decode(String(base64 || ''));
  if (!bytes.length) throw new Error('ファイルが空です');
  if (bytes.length > 20 * 1024 * 1024) throw new Error('ファイルが大きすぎます（20MB まで）');
  var mime = /\.xls$/i.test(name) ? 'application/vnd.ms-excel' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  var stamp = Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyyMMdd-HHmm');
  var file = uploadFolder_().createFile(Utilities.newBlob(bytes, mime, stamp + '_' + name));
  return { url: 'https://drive.google.com/file/d/' + file.getId() + '/view', name: name, savedAs: file.getName() };
}

function uploadFolder_() {
  var props = PropertiesService.getScriptProperties();
  var id = props.getProperty('uploadFolderId');
  if (id && inLegalDrive_(id)) { try { return DriveApp.getFolderById(id); } catch (e) { /* 作り直す */ } }
  var f = outputFolder_(null).createFolder('取り込んだ進行表');
  props.setProperty('uploadFolderId', f.getId());
  return f;
}

function tmpFolder_() {
  var s = getSettings_();
  if (s.tmpFolderId && inLegalDrive_(s.tmpFolderId)) { try { return DriveApp.getFolderById(s.tmpFolderId); } catch (e) { /* 作り直す */ } }
  var f = outputFolder_(null).createFolder(CONFIG.TMP_FOLDER_NAME);
  PropertiesService.getScriptProperties().setProperty('tmpFolderId', f.getId());
  return f;
}

/**
 * 進行表を読んで、発注先ごとの発注（案）を作る。発行はしない。
 * 返り値（画面に出す）：
 *   { title, fileName, sheetName, period, problems, notices, footer,
 *     excluded: [{rowNumber, itemName, artist, reason}], unresolved: [{rowNumber, itemName, artist, error}],
 *     orders: [{ vendorKey, vendorName, kind, artists, lines, totals, errors, warnings,
 *                existing: { number, rev, status } | null, diff | null }] }
 */
function buildPreview_(url, titleCode, sheetName, keepValues) {
  var cfg = getTitle_(titleCode);
  // 管理台帳の「■」の列は紙に出さない（新しい列として知らせない）
  cfg.columns.hidden = (cfg.columns.hidden || []).concat(manageCols_());
  var src = readSource_(url, cfg, sheetName);
  if (src.needChoice) return { needChoice: true, sheetNames: src.sheetNames, fileName: src.fileName };

  var period = Lib.inferPeriod(src.fileName, src.sheetName, (src.values[0] || []).join(' '));
  var notices = [];
  var now = new Date(), head = (src.values[0] || []).join(' ');
  if (!period) {
    period = Lib.inferMonth(now, src.sheetName, head, src.fileName);
    if (period) notices.push('年が書かれていないので「' + period.m + '月」を ' + period.y + '年' + period.m + '月分として読みました（年は今日に近い年）。違うときはファイル名に「2026年10月分」のように入れてください');
  }
  if (!period) {
    period = { y: now.getFullYear(), m: now.getMonth() + 1 };
    notices.push('ファイル名・表題から「◯年◯月分」が読めないので、年のない日付は今月（' + period.y + '年' + period.m + '月）に近い年にしました');
  }
  var read = Lib.readSheet(src.values, cfg, { period: period, payRule: cfg.payRule });
  var res = {
    title: { code: cfg.code, name: cfg.name }, sourceId: src.sourceId, progressKey: Lib.progressKey(cfg.code, period, src.sheetName), fileName: src.fileName, sheetName: src.sheetName, sheetNames: src.sheetNames,
    period: period, problems: read.problems, notices: notices.concat(read.notices), footer: read.footer, excluded: [], unresolved: [], orders: []
  };
  res.headerRow = read.headerRow;
  if (keepValues) res._values = src.values;
  // ③ の前に：このゲームの管理台帳に、同じ月・同じシートから作ったシートがもうあるか
  res.manageSheet = src.sourceId === manageBookId_(cfg.code) ? '' : findManageSheet_(cfg, period, src.sheetName);
  if (read.problems.length) return res;

  read.rows.forEach(function (l) { if (l.excluded) res.excluded.push({ rowNumber: l.rowNumber, itemName: l.itemName, artist: l.artist, reason: l.excluded }); });
  var vendors = listVendors_();
  var g = Lib.groupByVendor(read.rows, vendors);
  res.unresolved = g.unresolved.map(function (u) { return { rowNumber: u.line.rowNumber, itemName: u.line.itemName, artist: u.line.artist, error: u.error }; });
  var taxRate = Number(getSettings_().taxRate);

  res.orders = g.groups.map(function (grp) {
    var errors = [], warnings = [];
    grp.lines.forEach(function (l) {
      l.errors.forEach(function (e) { errors.push(l.rowNumber + '行目（' + l.itemName + '）：' + e); });
      l.warnings.forEach(function (w) { warnings.push(l.rowNumber + '行目（' + l.itemName + '）：' + w); });
    });
    if (!grp.vendor.email) warnings.push('取引先「' + grp.vendor.name + '」のメールが未登録です');
    if (!grp.vendor.address) warnings.push('取引先「' + grp.vendor.name + '」の住所が未登録です');
    var o = {
      vendorKey: grp.vendorKey, vendorName: vendorDisplayName_(grp.vendor), kind: grp.vendor.kind, artists: grp.artists,
      lines: grp.lines, totals: Lib.totals(grp.lines, { taxRate: taxRate, withholding: grp.vendor.withholding }),
      errors: errors, warnings: warnings, existing: null, diff: null
    };
    var ex = findOrderFor_(res.progressKey, grp.vendorKey);
    if (ex) {
      o.existing = { number: String(ex['発注番号']), rev: Number(ex['版']), status: String(ex['状態']) };
      o.diff = Lib.diffLines(linesOf_(ex['発注番号'], ex['版']), grp.lines);
    }
    return o;
  });
  return res;
}
