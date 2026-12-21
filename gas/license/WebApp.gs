/**
 * 起票の画面をウェブアプリとして出すための共通の部品（事業部にスプレッドシートを触らせない）。
 * 売買基本契約・業務委託の発注書・ライセンス契約の作成ツールで共通に使う（このファイルをそのまま各プロジェクトに置く）。
 *
 * しくみ：ウェブアプリを「導入した人（法務）として実行」「組織内の全員が開ける」で出す。
 *   台帳・一覧・書面のフォルダを読むのも書くのも導入した人の権限なので、事業部には何も共有しなくてよい。
 *   開いた人は Session.getActiveUser() で分かる（同じ Workspace の組織の中だけ）。起票者の欄にはこれを書く。
 *
 * ★ 画面（google.script.run）からは、名前が _ で終わらない関数を、開ける人なら誰でも呼べる。
 *   台帳や一覧をそのまま返す関数・状態を変える関数は、名前を _ で終えるか、先頭で lbAssertRequester_()／持ち主の確認を入れること。
 *
 * スクリプトのプロパティ：
 *   APPROVERS        法務のメール（カンマ区切り）。承認と、他の人の起票の操作ができる
 *   REQUESTERS       起票できる人（省略可。空なら組織内の全員）。メールか @ドメイン をカンマ区切り
 *   LEDGER_SHEET_ID  台帳のスプレッドシートの ID（スプレッドシートに付けていないプロジェクトのときだけ）
 *   WEBAPP_URL       起票の画面の URL（省略可。メールに書く。空ならいまの導入の URL）
 */

/** 開いている人のメール（小文字）。分からなければ投げる（導入した人の名前で起票させない）。 */
function lbUser_() {
  var email = Session.getActiveUser().getEmail();
  if (!email) throw new Error('開いている人が分かりません。社内の Google アカウントでログインして開き直してください');
  return email.toLowerCase();
}
function lbList_(name) {
  return (PropertiesService.getScriptProperties().getProperty(name) || '').split(/[,\s]+/).filter(String).map(function (s) { return s.toLowerCase(); });
}
/** 法務（APPROVERS）か。 */
function lbIsStaff_(email) { return lbList_('APPROVERS').indexOf(String(email).toLowerCase()) >= 0; }

/** 起票できる人か。できれば、その人のメールを返す。 */
function lbAssertRequester_() {
  var me = lbUser_();
  var allow = lbList_('REQUESTERS');
  if (!allow.length || lbIsStaff_(me)) return me;
  var ok = allow.some(function (a) { return a === me || (a.charAt(0) === '@' && me.slice(-a.length) === a); });
  if (!ok) throw new Error(me + ' は起票できる人に入っていません。法務に依頼してください');
  return me;
}
/** その書類を扱える人か（起票した本人か、法務）。 */
function lbAssertOwner_(creator, what) {
  var me = lbUser_();
  if (String(creator).toLowerCase() !== me && !lbIsStaff_(me)) throw new Error((what || 'この書類') + ' を扱えるのは、起票した人か法務だけです');
  return me;
}

/** 台帳のスプレッドシート。付いているものがあればそれ、無ければ LEDGER_SHEET_ID。 */
function lbSpreadsheet_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  if (ss) return ss;
  var id = PropertiesService.getScriptProperties().getProperty('LEDGER_SHEET_ID');
  if (!id) throw new Error('台帳のスプレッドシートが設定されていません（スクリプトのプロパティ LEDGER_SHEET_ID）');
  return SpreadsheetApp.openById(id);
}

/** 採番・状態の変更の排他。ウェブアプリでも効くよう、スクリプト単位で取る。使い終えたら releaseLock()。 */
function lbLock_() {
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  return lock;
}

/** 起票の画面の URL（メールに書く）。 */
function lbWebUrl_() {
  return PropertiesService.getScriptProperties().getProperty('WEBAPP_URL') || ScriptApp.getService().getUrl() || '';
}

/** Drive のファイルを、画面で開ける形（名前と base64）にする。フォルダを共有しないで PDF を渡すため。 */
function lbFileForBrowser_(fileId) {
  var blob = DriveApp.getFileById(fileId).getBlob();
  return { name: blob.getName(), type: blob.getContentType(), base64: Utilities.base64Encode(blob.getBytes()) };
}

/**
 * 既存のツール（売買基本契約・発注書）への組み込み方：
 *   1. このファイルをプロジェクトに足す。APPROVERS（と、絞るなら REQUESTERS）を入れる
 *   2. doGet を足す：function doGet() { lbAssertRequester_(); return HtmlService.createHtmlOutputFromFile('Form').setTitle('…'); }
 *      （入れない人には理由を出す。gas/license/Ui.gs の doGet を参照）
 *   3. SpreadsheetApp.getActiveSpreadsheet() を lbSpreadsheet_() に、LockService.getDocumentLock() を lbLock_() に置き換える
 *   4. 起票者を書くところを lbUser_() にする（Session.getEffectiveUser() は導入した人になるので使わない）
 *   5. 画面から呼ぶ関数（起票・送信・取消・自分の起票の一覧・PDF）の先頭に lbAssertRequester_()／lbAssertOwner_(起票者) を入れる。
 *      それ以外の関数は名前を _ で終える（メニュー・トリガーから呼ぶものは _ にできないので、中で SpreadsheetApp.getUi() を使うか法務の確認を入れる）
 *   6. SpreadsheetApp.getUi() を使う処理（メニュー・ダイアログ）は法務用としてそのまま残してよい
 *   7. 導入 › 新しい導入 › ウェブアプリ：「自分として実行」「組織内の全員」。出た URL を事業部に配る。
 *      台帳・一覧・書面のフォルダの共有から事業部を外す
 */
