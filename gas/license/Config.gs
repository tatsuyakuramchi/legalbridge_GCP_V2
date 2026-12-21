/**
 * ライセンス契約（ボードゲーム）の作成ツール。台帳のスプレッドシートに付けて使う（コンテナバインド）。
 *
 * 事業部が起票 → 採番・書面を作る・標準の範囲か確かめる →（範囲外・解除・条件変更は法務が承認）→
 * クラウドサインへ送信（通知書はメールで送付）→ 毎朝クラウドサインの状態を台帳に戻す。
 * LegalBridge は台帳を毎朝読み、締結済（通知書は通知済）の行だけ契約・条件の台帳に入れる。
 *
 * 見出しは LegalBridge の取り込み（apps/legalbridge-v3/src/server/integrations/license-ledger.ts の
 * LEDGER_HEADER・CONDITION_HEADER）と同じ。変えるときは両方（docs/v3-license-ledger.md）。
 *
 * スクリプトのプロパティ：
 *   LB_DIRECTORY_ID      一覧のスプレッドシートの ID（LegalBridge が書き出す）
 *   CLOUDSIGN_CLIENT_ID  クラウドサインのクライアント ID
 *   OUTPUT_FOLDER_ID     書面（Google ドキュメント・PDF）を置く Drive のフォルダ
 *   APPROVERS            承認できる人のメール（カンマ区切り。法務）
 *   NOTICE_FROM_NAME     通知書のメールの差出人名（省略可）
 *   NOTICE_CC            通知書のメールの CC（省略可。法務）
 *   TEMPLATE_<種類のキー> 書面のひな形（Google ドキュメント）の ID。キーは下の KINDS の key
 *                        ひな形の元は templates/<キー>.html（Google ドキュメントに変換して置く）
 *   COMPANY_NAME         自社の名称（書面の被許諾者・差出人）。COMPANY_ADDRESS 住所／COMPANY_REP 代表者／COMPANY_CONTACT 担当（省略可）
 */
var SHEET_LEDGER = '台帳';
var SHEET_CONDITIONS = '条件';

var LEDGER_COLS = ['書類番号', '種類', '作成日時', '作成者', '状態', '取引先ID', '相手方の名称', '相手方のメール', '対象の契約番号',
  '向き', '件名', '締結日', '開始日', '終了日', '自動更新', '更新の単位（か月）', '更新拒絶の通知期限（か月前）', '新しい終了日', '不更新の通知日',
  '解除日', '在庫販売期間（か月）', '清算の内容', '取引モデル', '対象の条件番号', '追加する相手先の取引先ID', '追加する相手先の名称',
  '追加する相手先の住所', '販売名義', '許諾地域', '許諾言語', '追加する相手先の料率（%）', '追加の開始日', '範囲の判定', '判定の理由',
  '承認ルート', 'GoogleドキュメントURL', 'PDF URL', 'クラウドサイン書類ID', '送信依頼日時', '送信依頼者', 'メモ（差戻し理由など）', '入力内容（JSON）'];
var CONDITION_COLS = ['書類番号', '行', '条件番号', '作品ID', '作品', '名称', '利用区分', '独占', '再許諾', '事前承諾', '算定方式',
  '料率（%）', '単価（円）', '定額（円）', '最低保証（円）', '前払保証（円）', '計算の基礎', '地域', '言語', '開始日', '終了日', '報告の周期',
  '支払条件', '適用開始日', '備考'];

/**
 * 書面の種類。label は台帳の「種類」に入る文字（LegalBridge はこの文字で種類を読む）。
 * sign … true はクラウドサインで締結、false は通知書（メールで送付して「通知済」）。
 */
var KINDS = [
  { key: 'TERMS', label: '個別条件書', prefix: 'ARC-GLT', sign: true },
  { key: 'EXTEND', label: '延長合意', prefix: 'ARC-GLE', sign: true },
  { key: 'RENEW', label: '更新確認', prefix: 'ARC-GLE', sign: true },
  { key: 'AMEND', label: '条件変更', prefix: 'ARC-GLA', sign: true },
  { key: 'DECLINE', label: '不更新通知', prefix: 'ARC-GLN', sign: false },
  { key: 'TERMINATE', label: '解除合意', prefix: 'ARC-GLX', sign: true },
  { key: 'SUB_NOTICE', label: '再許諾先の追加（通知書）', prefix: 'ARC-GLS', sign: false },
  { key: 'SUB_CONSENT', label: '再許諾先の追加（承諾書）', prefix: 'ARC-GLS', sign: true },
  { key: 'OEM_NOTICE', label: 'OEM先の追加（通知書）', prefix: 'ARC-GLS', sign: false },
  { key: 'OEM_CONSENT', label: 'OEM先の追加（承諾書）', prefix: 'ARC-GLS', sign: true }
];

var STATUS = { CREATED: '作成済', REVIEW: '承認待ち', REJECTED: '差戻し', REQUESTED: '送信依頼中', SENT: '送信済',
               EXECUTED: '締結済', NOTIFIED: '通知済', CANCELED: '取消', DECLINED: '却下' };

function kindByKey_(key) {
  var k = KINDS.filter(function (x) { return x.key === key; })[0];
  if (!k) throw new Error('書面の種類が読めません（' + key + '）');
  return k;
}
function kindByLabel_(label) {
  var k = KINDS.filter(function (x) { return x.label === label; })[0];
  if (!k) throw new Error('書面の種類が読めません（' + label + '）');
  return k;
}
function prop_(name, required) {
  var v = PropertiesService.getScriptProperties().getProperty(name);
  if (!v && required) throw new Error('スクリプトのプロパティ ' + name + ' が設定されていません');
  return v || '';
}
function me_() { return Session.getActiveUser().getEmail() || Session.getEffectiveUser().getEmail(); }
function now_() { return Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy/MM/dd HH:mm:ss'); }
