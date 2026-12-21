/** 台帳の読み書き。列は見出しの名前で扱う（並びを変えても動く）。 */

function sheet_(name, cols) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name);
    sh.getRange(1, 1, 1, cols.length).setValues([cols]).setFontWeight('bold');
    sh.setFrozenRows(1);
  }
  return sh;
}
function header_(sh) { return sh.getRange(1, 1, 1, sh.getLastColumn()).getDisplayValues()[0]; }

/** 最初に 1 回：シートと見出しを用意する。足りない見出しは右に足す。 */
function setupSheets() {
  [[SHEET_LEDGER, LEDGER_COLS], [SHEET_CONDITIONS, CONDITION_COLS]].forEach(function (p) {
    var sh = sheet_(p[0], p[1]);
    var have = header_(sh);
    p[1].filter(function (c) { return have.indexOf(c) < 0; }).forEach(function (c) {
      sh.getRange(1, sh.getLastColumn() + 1).setValue(c).setFontWeight('bold');
    });
    // 番号・ID を数や日付に読み替えさせない。
    sh.getRange(2, 1, sh.getMaxRows() - 1, sh.getMaxColumns()).setNumberFormat('@');
  });
}

function appendRow_(sh, record) {
  var head = header_(sh);
  sh.appendRow(head.map(function (h) { return record[h] === undefined || record[h] === null ? '' : String(record[h]); }));
}

/** 書類番号の行（オブジェクト）と行番号。無ければ投げる。 */
function findDoc_(docNo) {
  var sh = sheet_(SHEET_LEDGER, LEDGER_COLS);
  var head = header_(sh);
  var values = sh.getDataRange().getDisplayValues();
  var at = head.indexOf('書類番号');
  for (var i = 1; i < values.length; i++) {
    if (values[i][at] === docNo) {
      var o = {};
      head.forEach(function (h, j) { o[h] = values[i][j]; });
      return { row: i + 1, record: o, sheet: sh, header: head };
    }
  }
  throw new Error('書類番号 ' + docNo + ' が台帳にありません');
}

function updateDoc_(docNo, patch) {
  var f = findDoc_(docNo);
  Object.keys(patch).forEach(function (k) {
    var c = f.header.indexOf(k);
    if (c >= 0) f.sheet.getRange(f.row, c + 1).setValue(String(patch[k] === null || patch[k] === undefined ? '' : patch[k]));
  });
}

function conditionsOf_(docNo) {
  var sh = sheet_(SHEET_CONDITIONS, CONDITION_COLS);
  var head = header_(sh);
  return sh.getDataRange().getDisplayValues().slice(1)
    .filter(function (r) { return r[head.indexOf('書類番号')] === docNo; })
    .map(function (r) { var o = {}; head.forEach(function (h, j) { o[h] = r[j]; }); return o; });
}

/** 採番：接頭辞-年-4 桁。台帳の中でいちばん大きい番号の次（同時に起票しても重ならないようロックする）。 */
function nextDocNo_(prefix) {
  var year = Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy');
  var base = prefix + '-' + year + '-';
  var sh = sheet_(SHEET_LEDGER, LEDGER_COLS);
  var at = header_(sh).indexOf('書類番号');
  var max = 0;
  sh.getDataRange().getDisplayValues().slice(1).forEach(function (r) {
    if (String(r[at]).indexOf(base) === 0) max = Math.max(max, Number(String(r[at]).slice(base.length)) || 0);
  });
  return base + ('0000' + (max + 1)).slice(-4);
}
