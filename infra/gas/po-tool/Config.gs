/**
 * 発注書作成ツール：既定値（台帳の見出し・タイトル設定の初期値）。
 * タイトル設定は台帳のスプレッドシートのシート「タイトル設定」に持つ。ここの値は初期設定で 1 回入れるだけ。
 */

var CONFIG = {
  LEDGER_NAME: '業務委託発注書_発注番号台帳',
  OUTPUT_FOLDER_NAME: '業務委託発注書_出力',
  TMP_FOLDER_NAME: '業務委託発注書_読み込み用（自動で消します）',
  NUMBER_PREFIX: 'ARC-POX',

  /**
   * 保存先は法務共有に固定（共有ドライブ「G1060_法務部」›「法務共有」）。
   * 台帳・発注書の PDF・取り込んだ進行表は、だれが使ってもこの中の「業務委託発注書_出力」に置く。
   * 画面の設定では変えられない。変えるときはここを書き換えて clasp push する。
   */
  LEGAL_FOLDER_ID: '1e7_saBqerqhn94cgeoiiO-fqpkdpF6Ej',
  LEGAL_DRIVE_ID: '0AAI52PM4CuD_Uk9PVA',
  LEGAL_LABEL: '共有ドライブ「G1060_法務部」›「法務共有」',   // 法務が決めるまでの仮（設定で変えられる）

  SHEETS: { ledger: '台帳', lines: '明細', history: '修正履歴', vendors: '取引先', titles: 'タイトル設定' },

  /** 台帳：1 発注 1 行（最新の版の内容）。見出しの名前で読む（並びを変えても読める）。 */
  LEDGER_HEADER: ['発注番号', '版', '状態', 'タイトル', '発注日', '発注先コード', '発注先', '発注先の区分', '作家', '件名', '品目数',
    '報酬（税抜）', '消費税', '合計', '源泉徴収', '最も遅い納期', '最も遅い支払期日', 'GoogleドキュメントURL', 'PDF URL',
    '元の進行表', '元のシート', '進行表の鍵', '読み込み日時', '作成日時', '作成者', '最終修正日時', '最終修正者', 'メモ'],

  /** 明細：1 明細 1 行。版ごとに残す（訂正のときに前の版と比べる）。 */
  LINES_HEADER: ['発注番号', '版', '行', '鍵', '品目の番号', '品目の名前', '作家', '報酬（税抜）', 'ラフの期日', '納期', '締め日', '支払期日', '仕様（JSON）', '進行表の行'],

  HISTORY_HEADER: ['発注番号', '版', '日時', '作成者', '理由', '変わった項目', '受注者の同意', '前の版のPDF', '新しい版のPDF'],

  VENDORS_HEADER: ['取引先コード', '名称（紙に書く名前）', '区分（個人／法人）', '別名（進行表での書き方。読点区切り）', '屋号', '住所', '担当者', 'メール',
    'インボイス登録番号', '源泉徴収（する／しない）', '振込先', 'メモ'],

  TITLES_HEADER: ['タイトルコード', 'タイトル名', '有効', '設定（JSON）', '最終更新'],

  STATUS: { issued: '発行済', canceled: '取消' }
};

/** 全タイトル共通の列の別名（タイトル設定で足せる）。 */
var COMMON_ROLES = {
  itemNo: ['カードNo.', 'カードNo', 'カード番号', 'No.'],
  itemName: ['カード名', '品目'],
  artist: ['作家名'],
  amount: ['原稿料'],
  due: ['完成'],
  rough: ['ラフ'],
  closing: ['AL〆', 'AL締', 'AL締め'],
  purpose: ['使用用途'],
  note: ['備考']
};

/** 紙に出さない列（社内・版元向け）。 */
var COMMON_HIDDEN = ['ヨミ', '管理費込み', 'ラフ希望', '完成希望', 'B〆', 'フレーバーテキスト'];

function spec_(label, aliases) { return { label: label, aliases: aliases || [label] }; }

/** タイトルごとの設定の形（docs/gas-outsourcing-po-tool.md §0.1・§0.2）。 */
function defaultTitleConfig_(code, name, spec) {
  return {
    code: code, name: name,
    columns: { roles: JSON.parse(JSON.stringify(COMMON_ROLES)), spec: spec, hidden: COMMON_HIDDEN.slice() },
    payRule: { monthOffset: 1, payDay: 20 },               // 締め日（AL〆）の翌月 20 日
    subject: '{タイトル名} イラスト制作（{期}分）',
    // 発注書の本文・約款は発注台帳アプリと同じ（PoHtml.gs）。タイトルごとに変えられるのは特約だけ
    defaults: { specialTerms: '' },
    outputFolderId: ''   // 空なら共通の出力フォルダ（法務共有の中のフォルダだけ）
  };
}

var DEFAULT_TITLES = [
  defaultTitleConfig_('NARUTO', 'NARUTO カードゲーム', [
    spec_('色'), spec_('レアリティ'), spec_('サポート名'), spec_('特徴'), spec_('画角', ['画角', '画格']),
    spec_('想定時期', ['アニメ大区分（想定時期）', 'アニメ大区分', '想定時期']), spec_('シーン想定'), spec_('イラスト指定')
  ]),
  defaultTitleConfig_('OP', 'ONE PIECE カードゲーム', [
    spec_('色'), spec_('レアリティ'), spec_('カード種類'), spec_('特徴'), spec_('画角', ['画角', '画格']),
    spec_('キャラ備考'), spec_('キャラ衣装'), spec_('イラスト指定')
  ]),
  defaultTitleConfig_('BS', 'バトルスピリッツ', [
    spec_('色'), spec_('レアリティ'), spec_('カード種類'), spec_('画格', ['画格', '画角']), spec_('系統'),
    spec_('デザイン・造形', ['スピリットデザイン・造形', 'デザイン・造形']), spec_('イラスト指定'), spec_('背景')
  ])
];
