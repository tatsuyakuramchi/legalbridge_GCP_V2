/**
 * 商品売買基本契約書 作成ツール ― 設定
 *
 * スクリプトプロパティ（setup() が自動で作成。手で変更してもよい）
 *   OUTPUT_FOLDER_ID … 出力先フォルダ（Googleドキュメント・PDF・台帳を保存）
 *   LEDGER_ID        … 書類番号の台帳（スプレッドシート）
 *   TPL_BUY / TPL_CREDIT / TPL_PREPAY … 雛形のGoogleドキュメント
 *   ARC_BANK         … 当社の振込先（売主版の既定値）
 *   ARC_INVOICE_NO   … 当社の適格請求書発行事業者の登録番号（売主版の既定値）
 *   LB_DIRECTORY_ID  … LegalBridge が書き出す一覧（取引先）のスプレッドシートの ID（Directory.gs）。
 *                      入れると、相手方を一覧から選べる。選んだ取引先ID を台帳に残し、LegalBridge はその ID で取引先に当てる
 */

/** 契約書の種類 */
const VERSIONS = {
  buy:    { label: '買主版（当社が仕入れる）',            variant: '買主版',            prefix: 'ARC-PUR', tpl: 'TPL_BUY',    docxName: '商品売買基本契約書_買主版_テンプレート.docx', key: '買主版_テンプレート' },
  credit: { label: '売主版・掛売（当社が掛けで売る）',      variant: '売主版・掛売',      prefix: 'ARC-SAL', tpl: 'TPL_CREDIT', docxName: '商品売買基本契約書_売主版_掛売_テンプレート.docx', key: '掛売_テンプレート' },
  prepay: { label: '売主版・前払／代引（当社が売る）',      variant: '売主版・前払／代引', prefix: 'ARC-SAL', tpl: 'TPL_PREPAY', docxName: '商品売買基本契約書_売主版_前払代引_テンプレート.docx', key: '前払代引_テンプレート' },
};

/** 変更覚書の雛形（契約書の版とは別に管理する） */
const MEMO_KIND = { label: '変更覚書', variant: '変更覚書', tpl: 'TPL_MEMO', docxName: '商品売買基本契約書_変更覚書_テンプレート.docx', key: '変更覚書_テンプレート' };
/** 雛形の種類（契約書3種＋変更覚書） */
function tplKind_(k) { return VERSIONS[k] || (k === 'memo' ? MEMO_KIND : null); }
function tplKeys_() { return Object.keys(VERSIONS).concat(['memo']); }

/** 当社の当事者表示（変更覚書の当事者・署名欄に使う）。設定画面の「当社情報」で変えられる。未設定ならこの値 */
const ARC_PARTY = { name: '株式会社アークライト', address: '東京都千代田区神田小川町１－２　風雲堂ビル２階', rep: '代表取締役　青柳　昌行' };
function arcParty_() {
  const p = PropertiesService.getScriptProperties();
  return { name: p.getProperty('ARC_NAME') || ARC_PARTY.name, address: p.getProperty('ARC_ADDRESS') || ARC_PARTY.address, rep: p.getProperty('ARC_REP') || ARC_PARTY.rep };
}

/**
 * 選択項目（雛形の {{cb:変数:番号}} を ☑／☐ に置き換える）。
 * options は契約書の表示順。v は使う版。
 */
const CHOICES = {
  order_acceptance: { label: '個別契約の成立方法', v: ['buy'],
    options: { buy: ['みなし承諾（期限内に回答がなければ承諾）', '明示の承諾まで不成立'] } },
  delivery_cost: { label: '納入費用・送料', v: ['buy', 'credit', 'prepay'], def: { credit: 2 },
    options: { buy: ['乙負担（甲の要請により事前に合意した特別配送・緊急配送の追加費用は甲負担）', '甲負担'],
               credit: ['甲負担', '乙負担', '1回の出荷に係る代金の総額（税抜）が基準額未満は甲負担、以上は乙負担'],
               prepay: ['甲負担', '乙負担', '1回の出荷に係る代金の総額（税抜）が基準額未満は甲負担、以上は乙負担'] } },
  billing_basis: { label: '締めの基準日', v: ['buy', 'credit'],
    options: { buy: ['検収日', '納品日（届先での受領日）'], credit: ['出荷日', '届先での受領日'] } },
  title_transfer: { label: '所有権の移転時期', v: ['credit'],
    options: { credit: ['代金の完済時（完済前も転売可）', '出荷時', '届先での受領時'] } },
  security_deposit: { label: '保証金', v: ['credit'],
    options: { credit: ['なし', 'あり'] } },
  payment_method: { label: '決済方法', v: ['prepay'],
    options: { prepay: ['前払い', '代金引換（届先が甲の場合に限る）', '個別契約で選択（定めがないときは前払い）'] } },
  sell_off_period: { label: '在庫販売期間', v: ['buy', 'credit', 'prepay'],
    options: { buy: ['期限なし', '期限あり（月数を入力）'], credit: ['期限なし', '期限あり（月数を入力）'], prepay: ['期限なし', '期限あり（月数を入力）'] } },
};

/** 数値・文字の入力項目（雛形の {{変数}} に差し込む）。def は既定値。 */
const FIELDS = {
  // 取引条件
  order_reply_days:          { label: '注文への回答期限（営業日）', v: ['buy'], def: { buy: '3' }, num: true, req: true },
  free_shipping_threshold:   { label: '送料の基準額（税抜・円）', v: ['credit', 'prepay'], def: { credit: '30000', prepay: '30000' }, num: true, reqIf: ['delivery_cost', 2] },
  inspection_days:           { label: '検品期間（営業日）', v: ['buy', 'credit', 'prepay'], def: { buy: '32', credit: '5', prepay: '5' }, num: true, req: true },
  closing_day:               { label: '締日（数字または「末」）', v: ['buy', 'credit'], def: { buy: '末', credit: '末' }, req: true },
  payment_day:               { label: '支払日（数字または「末」）', v: ['buy', 'credit'], def: { buy: '末', credit: '末' }, req: true },
  credit_limit:              { label: '取引限度額（万円）', v: ['credit'], num: true, req: true },
  security_deposit_amount:   { label: '保証金の額（万円）', v: ['credit'], num: true, reqIf: ['security_deposit', 1] },
  prepay_days:               { label: '前払いの期限（請求日から○日）', v: ['prepay'], def: { prepay: '7' }, num: true, req: true },
  term_years:                { label: '有効期間（年）', v: ['buy', 'credit', 'prepay'], def: { buy: '1', credit: '1', prepay: '1' }, num: true, req: true },
  renewal_notice_months:     { label: '更新拒絶の通知期限（満了の○か月前）', v: ['buy', 'credit', 'prepay'], def: { buy: '1', credit: '1', prepay: '1' }, num: true, req: true },
  termination_notice_months: { label: '中途解約予告期間（か月）', v: ['buy', 'credit', 'prepay'], def: { buy: '3', credit: '3', prepay: '3' }, num: true, req: true },
  breach_cure_days:          { label: '履行の催告期間（営業日以上）', v: ['buy', 'credit', 'prepay'], def: { buy: '15', credit: '15', prepay: '15' }, num: true, req: true },
  sell_off_months:           { label: '在庫販売期間（か月）', v: ['buy', 'credit', 'prepay'], num: true, reqIf: ['sell_off_period', 1] },
  // 相手方
  cp_name:     { label: '相手方の名称（個人事業主は「屋号こと氏名」）', v: ['buy', 'credit', 'prepay'], req: true },
  cp_address:  { label: '相手方の住所', v: ['buy', 'credit', 'prepay'], req: true },
  cp_rep:      { label: '相手方の役職・代表者名（個人事業主は氏名）', v: ['buy', 'credit', 'prepay'], req: true },
  contract_date: { label: '締結日（空欄なら日付欄を空けて出力）', v: ['buy', 'credit', 'prepay'], date: true },
  // 決済情報
  cp_bank:     { label: '相手方の振込先（金融機関・支店・種別・口座番号・名義）', v: ['buy'], req: true },
  bank_fee:    { label: '振込手数料の負担', v: ['buy'], def: { buy: '乙負担' }, select: ['乙負担', '甲負担'] },
  cp_invoice:  { label: '相手方のインボイス登録番号（未登録なら空欄）', v: ['buy'] },
  arc_bank:    { label: '当社の振込先', v: ['credit', 'prepay'], prop: 'ARC_BANK', req: true },
  arc_invoice_no: { label: '当社の登録番号（T＋13桁）', v: ['credit', 'prepay'], prop: 'ARC_INVOICE_NO', req: true },
  // 通知先
  arc_contact: { label: '当社の担当者（部署・氏名）', v: ['buy', 'credit', 'prepay'], req: true },
  arc_email:   { label: '当社の担当者メール', v: ['buy', 'credit', 'prepay'], req: true, user: true },
  arc_tel:     { label: '当社の担当者電話', v: ['buy', 'credit', 'prepay'], req: true },
  cp_contact:  { label: '相手方の担当者（部署・氏名）', v: ['buy', 'credit', 'prepay'], req: true },
  cp_email:    { label: '相手方の担当者メール', v: ['buy', 'credit', 'prepay'], req: true },
  cp_tel:      { label: '相手方の担当者電話', v: ['buy', 'credit', 'prepay'], req: true },
  cp_cc:       { label: '相手方のCC宛先（任意）', v: ['buy', 'credit', 'prepay'] },
  // 特約
  tokki:       { label: '特約事項（変更する条項と内容を特定して記載。なければ空欄）', v: ['buy', 'credit', 'prepay'], textarea: true },
};

const SRC_FOLDER_NAME = '雛形_差し替え用';  // 元のWord（3本）を置くフォルダ
const TPL_FOLDER_NAME = '雛形';            // setup() が変換したGoogleドキュメント

const BLANK_NUM = '　　';             // 空欄の数値欄（下線だけ残す）
const BLANK_DATE = '　　　　年　　月　　日';
/**
 * 台帳（スプレッドシート）の列。1件1行で、相手方と取引条件の選択・入力内容を記録する。
 * key は FIELDS／CHOICES の変数名か、下の特別な列（_ で始まる）。その版で使わない項目は「―」。
 * 選択項目は、選んだ選択肢の文言で記録する。
 */
const LEDGER_COLS = [
  ['_doc_no', '書類番号'], ['_variant', '種類'], ['_created', '作成日時'], ['_user', '作成者'], ['contract_date', '締結日'],
  ['cp_name', '相手方の名称'], ['cp_address', '相手方の住所'], ['cp_rep', '相手方の代表者'],
  ['cp_contact', '相手方の担当者'], ['cp_email', '相手方のメール'], ['cp_tel', '相手方の電話'], ['cp_cc', '相手方のCC'],
  ['arc_contact', '当社の担当者'], ['arc_email', '当社のメール'], ['arc_tel', '当社の電話'],
  ['order_acceptance', '個別契約の成立方法'], ['order_reply_days', '回答期限（営業日）'],
  ['delivery_cost', '納入費用・送料'], ['free_shipping_threshold', '送料の基準額（円）'],
  ['inspection_days', '検品期間（営業日）'], ['title_transfer', '所有権の移転時期'], ['billing_basis', '締めの基準日'],
  ['closing_day', '締日'], ['payment_day', '支払日'], ['payment_method', '決済方法'], ['prepay_days', '前払いの期限（日）'],
  ['credit_limit', '取引限度額（万円）'], ['security_deposit', '保証金'], ['security_deposit_amount', '保証金の額（万円）'],
  ['cp_bank', '相手方の振込先'], ['bank_fee', '振込手数料の負担'], ['cp_invoice', '相手方のインボイス登録番号'],
  ['arc_bank', '当社の振込先'], ['arc_invoice_no', '当社の登録番号'],
  ['term_years', '有効期間（年）'], ['renewal_notice_months', '更新拒絶の通知期限（か月前）'],
  ['termination_notice_months', '中途解約予告期間（か月）'], ['breach_cure_days', '履行の催告期間（営業日）'],
  ['sell_off_period', '在庫販売期間'], ['sell_off_months', '在庫販売期間（か月）'], ['tokki', '特約事項'],
  ['_status', '状態'], ['_doc_url', 'GoogleドキュメントURL'], ['_pdf_url', 'PDF URL'], ['_json', '入力内容（JSON）'],
  // クラウドサイン連携（列は末尾に追加。既存の台帳でも setup() の再実行で見出しが付く）
  ['_route', '承認ルート'], ['_cs_id', 'クラウドサイン書類ID'], ['_cs_requested', '送信依頼日時'], ['_cs_requester', '送信依頼者'], ['_memo', 'メモ（差戻し理由など）'],
  // 修正版・変更覚書（列は末尾に追加）
  ['_rev', '版'], ['_rev_at', '最終修正日時'], ['_rev_by', '最終修正者'], ['_memos', '変更覚書'],
  // LegalBridge の取引先ID（一覧から選んだとき。列は末尾に追加。手入力の契約は空）
  ['_party_id', '取引先ID'],
];
const HISTORY_SHEET = '修正履歴';
const HISTORY_HEADER = ['書類番号', '種別', '版・覚書番号', '日時', '作成者', '理由', '変わった項目', '前の版のPDF', '新しいPDF', '新しいGoogleドキュメント'];
/** 修正版を作れる状態／変更覚書を作れる状態 */
const REVISABLE = ['作成済', '送信依頼中', '差戻し'];
const MEMO_ALLOWED = ['送信済', '締結済'];
const LEDGER_HEADER = LEDGER_COLS.map(c => c[1]);
const NA = '―';
