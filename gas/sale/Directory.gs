/**
 * LegalBridge が書き出す一覧（取引先・契約・条件・作品・書き出し情報）を読む。
 * 売買基本契約・業務委託の発注書・ライセンス契約の作成ツールで共通に使う（このファイルをそのまま各プロジェクトに置く）。
 *
 * 一覧は LegalBridge が丸ごと入れ替える（設定 › 作成ツール（GAS）用の一覧）。ツールは読むだけ。
 * 起票では、相手先を名前で打たせずに一覧から選ばせ、選んだ行の「取引先ID」を台帳の「取引先ID」の列に残す。
 * LegalBridge の取り込みは、その ID で取引先に当てる（名前の表記ゆれで取り込めないことが無くなる）。
 *
 * スクリプトのプロパティ：LB_DIRECTORY_ID … 一覧のスプレッドシートの ID
 */
var LB_DIRECTORY = {
  parties: '取引先', agreements: '契約', conditions: '条件', works: '作品', info: '書き出し情報'
};

/** シートを、見出しをキーにしたオブジェクトの配列で返す（6 分キャッシュ。大きいシートはキャッシュしない）。 */
function lbDirectoryRows_(sheetName) {
  var cache = CacheService.getScriptCache();
  var key = 'lbdir:' + sheetName;
  var hit = cache.get(key);
  if (hit) return JSON.parse(hit);
  var id = PropertiesService.getScriptProperties().getProperty('LB_DIRECTORY_ID');
  if (!id) throw new Error('一覧のスプレッドシートが設定されていません（スクリプトのプロパティ LB_DIRECTORY_ID）');
  var m = /\/d\/([A-Za-z0-9_-]{20,})/.exec(id); if (m) id = m[1];   // URL を貼っても動くようにする
  id = id.trim();
  var sheet = SpreadsheetApp.openById(id).getSheetByName(sheetName);
  if (!sheet) throw new Error('一覧にシート「' + sheetName + '」がありません。LegalBridge の設定から「いま書き出す」を押してください');
  var values = sheet.getDataRange().getDisplayValues();
  var header = values.shift() || [];
  var rows = values.filter(function (r) { return r[0] !== ''; }).map(function (r) {
    var o = {};
    header.forEach(function (h, i) { o[h] = r[i]; });
    return o;
  });
  var json = JSON.stringify(rows);
  if (json.length < 90000) cache.put(key, json, 360);
  return rows;
}

function lbParties_() { return lbDirectoryRows_(LB_DIRECTORY.parties); }
function lbAgreements_() { return lbDirectoryRows_(LB_DIRECTORY.agreements); }
function lbConditions_() { return lbDirectoryRows_(LB_DIRECTORY.conditions); }
function lbWorks_() { return lbDirectoryRows_(LB_DIRECTORY.works); }

/** 取引先 1 件（取引先ID で）。無ければ投げる。 */
function lbParty_(partyId) {
  var hit = lbParties_().filter(function (p) { return String(p['取引先ID']) === String(partyId); })[0];
  if (!hit) throw new Error('取引先ID ' + partyId + ' が一覧にありません。LegalBridge に取引先を登録して、一覧を書き出し直してください');
  return hit;
}

/** 契約 1 件（契約番号で）。 */
function lbAgreement_(agreementNo) {
  var hit = lbAgreements_().filter(function (a) { return a['契約番号'] === agreementNo; })[0];
  if (!hit) throw new Error('契約 ' + agreementNo + ' が一覧にありません');
  return hit;
}

/** 書き出し情報（項目 → 値）。標準の範囲や、書き出した日時。 */
function lbInfo_() {
  var out = {};
  lbDirectoryRows_(LB_DIRECTORY.info).forEach(function (r) { out[r['項目']] = r['値']; });
  return out;
}

/** 一覧が古くないか（既定 36 時間）。古ければ起票の画面に出す文を返す。 */
function lbDirectoryStaleNote_(hours) {
  var at = lbInfo_()['書き出した日時'];
  if (!at) return '一覧の書き出し日時が分かりません';
  var age = (Date.now() - new Date(at).getTime()) / 3600000;
  return age > (hours || 36) ? '一覧が ' + Math.floor(age) + ' 時間前のものです。新しい取引先が出ないときは、法務に「いま書き出す」を頼んでください' : '';
}

/**
 * 既存のツール（売買基本契約・発注書）への組み込み方：
 *   1. このファイルをプロジェクトに足し、スクリプトのプロパティ LB_DIRECTORY_ID を入れる
 *   2. 台帳の見出しに「取引先ID」の列を足す（位置はどこでもよい。LegalBridge は見出しの名前で読む）
 *   3. 入力フォームの相手方の欄を、lbParties_() の選択にする。選んだら lbParty_(id) の
 *      名称・住所・代表者の肩書・代表者・メール・担当者・インボイス登録番号 を各欄に入れる（手で直せるままにしてよい）
 *   4. 台帳に書くとき、「取引先ID」に選んだ ID を入れる
 */
