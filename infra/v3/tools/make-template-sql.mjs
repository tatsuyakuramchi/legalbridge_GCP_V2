// 本文が 1 ファイルで完結するひな形（部分テンプレートに頼らない）の登録 SQL を templates/ から組み立てる。
//   node infra/v3/tools/make-template-sql.mjs
// 本文（templates/*.html）を直したらこれを流して SQL を作り直す。
// SQL は Cloud SQL Studio にそのまま貼れる（psql のメタコマンドを使わない）。
// 何度流しても同じ：未登録なら登録、登録済みで本文が同じなら何もしない、本文が違えば新しい版。
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");

// ライセンス契約の作成ツール（GAS）から持ってきた 3 通に共通の項目。相手先・自社・番号・日付は自動で入る。
const LICENSE_GAS_COMMON = [
  { name: "DOC_NO", label: "書類番号", group: "I. 当事者", dbField: "auto.docNumber", noGuess: true },
  { name: "ISSUE_DATE", label: "作成日", type: "date", group: "I. 当事者", required: true, dbField: "auto.today", noGuess: true },
  { name: "LICENSOR_NAME", label: "許諾者（相手方）の名称", group: "I. 当事者", required: true, from: "condition.counterparty.name" },
  { name: "LICENSOR_ADDRESS", label: "許諾者（相手方）の住所", type: "textarea", group: "I. 当事者", from: "condition.counterparty.address" },
  { name: "LICENSOR_REP", label: "許諾者（相手方）の代表者", group: "I. 当事者", dbField: "vendor.vendor_rep_line", noGuess: true },
  { name: "COMPANY_NAME", label: "被許諾者（自社）の名称", group: "I. 当事者", from: "company.name" },
  { name: "COMPANY_ADDRESS", label: "被許諾者（自社）の住所", group: "I. 当事者", from: "company.address" },
  { name: "COMPANY_REP", label: "被許諾者（自社）の代表者", group: "I. 当事者", from: "company.rep" },
  { name: "TARGET_AGREEMENT_NO", label: "原契約の番号", group: "II. 原契約", required: true, noGuess: true,
    helpText: "変更・不更新・解除の対象の契約（個別条件書か基本契約）の番号" },
  { name: "TARGET_AGREEMENT_TITLE", label: "原契約の件名", group: "II. 原契約", required: true, noGuess: true },
  { name: "CURRENT_END_DATE", label: "現在の期間満了日", type: "date", group: "II. 原契約", noGuess: true }
];
const LICENSE_GAS_INTRO = `--   ライセンス契約の作成ツール（GAS。gas/license/templates/）のひな形を、システムの差し込みに直して置く。
--   事業部は GAS で起票し、法務はシステムからも同じ書面を作れる（文言・見た目は同じ）。
--   ・変更合意書（license_amendment・LAM）… 期間の延長／更新、許諾料に関する条件の変更、再許諾先・販売者の追加。入れた章だけ出る
--   ・契約不更新通知書（license_nonrenewal_notice・LNR）
--   ・解除合意書（license_termination・LTM）
--   ・項目はひな形の宣言（variables）。相手先・自社・番号・日付は自動、原契約の番号・件名・日付などは画面で入れる。
--   ・紙を作るだけ。契約の期間・条件明細・解除は、決定のあと画面で記録する（GAS の台帳の取り込みのようには自動で入らない）。
--   ・採番は GAS（ARC-GLA・GLN・GLX）と別の系列にして、番号がぶつからないようにしている。`;

const TARGETS = [
  {
    no: "169", key: "service_completion_notice", label: "役務提供完了通知書",
    body: "templates/service_completion_notice.html", mark: 'data-layout="scn-v1',
    prefix: "SC",
    // 分類は国内の検収書と同じ（文書の一覧・送付・経理提出で検収書と同じ扱い）。
    categoryFrom: "inspection_certificate",
    out: "169_service_completion_notice.sql",
    variables: [
      { name: "confirm_deadline", label: "確認期限", type: "date", group: "I. 基本情報",
        helpText: "送付日から 10 営業日。空なら発行日から数えて仮置きする" },
      { name: "remarks", label: "備考（追記）", type: "textarea", group: "III. 備考",
        helpText: "備考の末尾に 1 項目として出る" }
    ],
    title: "役務提供完了通知書（service_completion_notice）の登録",
    intro: `--   準委任で時間精算（月間包括枠＋実績時間。A-073）の委託料の決済文書。検収書の役務提供版：
--   成果物の検収ではなく、その月の役務の提供が完了したことを確認する。
--
--   ・V3 は、決済文書を作るときに条件が時間精算（conditions.time_settlement）なら
--     検収書ではなくこのひな形を既定にする（作業テーブル・取引管理・支払文書処理）。
--   ・明細は実績 1 件を 包括枠／超過／未消化の控除 の行に分けて出す（template-context.ts）。
--   ・受注者に登録番号があれば副題「兼 仕入明細書」。確認期限は送付日から 10 営業日。
--   ・署名欄は金額が発注時の合意と違うとき（超過・未消化の精算、予定と違う額）だけ出る。
--   ・採番は SC（ARC-SC-年-連番）。分類は国内の検収書と同じ。`
  },
  // r3（279）：遅延損害金の行（late_fees）と合計の欄。169 と同じ本文から組む（本文が違えば新しい版として入る）。
  {
    no: "279", key: "service_completion_notice", label: "役務提供完了通知書",
    body: "templates/service_completion_notice.html", mark: 'data-layout="scn-v1',
    prefix: "SC",
    // 分類は国内の検収書と同じ（文書の一覧・送付・経理提出で検収書と同じ扱い）。
    categoryFrom: "inspection_certificate",
    out: "279_service_completion_notice_r3.sql",
    variables: [
      { name: "confirm_deadline", label: "確認期限", type: "date", group: "I. 基本情報",
        helpText: "送付日から 10 営業日。空なら発行日から数えて仮置きする" },
      { name: "remarks", label: "備考（追記）", type: "textarea", group: "III. 備考",
        helpText: "備考の末尾に 1 項目として出る" }
    ],
    title: "役務提供完了通知書（service_completion_notice）r3：遅延損害金の行と合計の欄",
    intro: `--   準委任で時間精算（月間包括枠＋実績時間。A-073）の委託料の決済文書。検収書の役務提供版：
--   成果物の検収ではなく、その月の役務の提供が完了したことを確認する。
--
--   ・V3 は、決済文書を作るときに条件が時間精算（conditions.time_settlement）なら
--     検収書ではなくこのひな形を既定にする（作業テーブル・取引管理・支払文書処理）。
--   ・明細は実績 1 件を 包括枠／超過／未消化の控除 の行に分けて出す（template-context.ts）。
--   ・受注者に登録番号があれば副題「兼 仕入明細書」。確認期限は送付日から 10 営業日。
--   ・署名欄は金額が発注時の合意と違うとき（超過・未消化の精算、予定と違う額）だけ出る。
--   ・採番は SC（ARC-SC-年-連番）。分類は国内の検収書と同じ。`
  },
  // r4（281）：遅延損害金の行があるとき、備考に清算条項。169 と同じ本文から組む（本文が違えば新しい版として入る）。
  {
    no: "281", key: "service_completion_notice", label: "役務提供完了通知書",
    body: "templates/service_completion_notice.html", mark: 'data-layout="scn-v1',
    prefix: "SC",
    // 分類は国内の検収書と同じ（文書の一覧・送付・経理提出で検収書と同じ扱い）。
    categoryFrom: "inspection_certificate",
    out: "281_service_completion_notice_r4.sql",
    variables: [
      { name: "confirm_deadline", label: "確認期限", type: "date", group: "I. 基本情報",
        helpText: "送付日から 10 営業日。空なら発行日から数えて仮置きする" },
      { name: "remarks", label: "備考（追記）", type: "textarea", group: "III. 備考",
        helpText: "備考の末尾に 1 項目として出る" }
    ],
    title: "役務提供完了通知書（service_completion_notice）r3：遅延損害金の行と合計の欄",
    intro: `--   準委任で時間精算（月間包括枠＋実績時間。A-073）の委託料の決済文書。検収書の役務提供版：
--   成果物の検収ではなく、その月の役務の提供が完了したことを確認する。
--
--   ・V3 は、決済文書を作るときに条件が時間精算（conditions.time_settlement）なら
--     検収書ではなくこのひな形を既定にする（作業テーブル・取引管理・支払文書処理）。
--   ・明細は実績 1 件を 包括枠／超過／未消化の控除 の行に分けて出す（template-context.ts）。
--   ・受注者に登録番号があれば副題「兼 仕入明細書」。確認期限は送付日から 10 営業日。
--   ・署名欄は金額が発注時の合意と違うとき（超過・未消化の精算、予定と違う額）だけ出る。
--   ・採番は SC（ARC-SC-年-連番）。分類は国内の検収書と同じ。`
  },
  {
    no: "198", key: "payment_report", label: "支払報告書",
    body: "templates/payment_report.html", mark: 'data-layout="prp-v1',
    prefix: "PRP",
    // 分類は利用許諾料計算書と同じ（支払の帳票）。文書の作成のひな形一覧には出さない（documents/repository.ts）。
    categoryFrom: "royalty_statement",
    out: "198_payment_report.sql",
    variables: [
      { name: "remarks", label: "備考", type: "textarea", group: "備考",
        helpText: "合計の下に出る。画面（支払・お金 → 支払報告書（文書））で入れる" }
    ],
    title: "支払報告書（payment_report）の登録",
    intro: `--   許諾者・受注者 1 件の、一定期間の支払を 1 通にまとめて報告する帳票。検収書 v2（170・189）の
--   件数が多い版の組み方（概要の表 → 明細の表 → 右寄せの合計）を下敷きにしている。
--
--   ・載るのは決定済みの検収書・役務提供完了通知書・利用許諾料計算書（相手先で集める）。
--   ・「支払日ごとの一覧」（文書 1 件 = 1 行、支払日の見出しで区切る）と、別紙「明細」
--     （検収書は紙に刷った明細の行、計算書は計算書の明細）に並べる。
--   ・支払日は支払の記録（支払済みは支払日、未払いは期日）。支払が無ければ文書に刷った支払予定日。
--   ・値は apps/legalbridge-v3/src/server/paydocs/payment-report-doc.ts が組み立てる。
--   ・登録しなくても画面は既定の本文（paydocs/payment-report-template.ts）で描ける。
--     登録すると DB の現行版で描く（本文の手直しを版で残せる）。`
  },
  {
    no: "204", key: "rights_matrix_report", label: "許諾地域・許諾言語レポート",
    body: "templates/rights_matrix_report.html", mark: 'data-layout="rmr-v1',
    prefix: "RMR",
    // 分類は支払報告書と同じ（帳票）。文書の作成のひな形一覧には出さない（documents/repository.ts）。
    categoryFrom: "payment_report",
    out: "204_rights_matrix_report.sql",
    variables: [
      { name: "remarks", label: "備考", type: "textarea", group: "備考",
        helpText: "表の下に出る。画面（作品台帳 › 地域×言語 → レポート）で入れる" }
    ],
    title: "許諾地域・許諾言語レポート（rights_matrix_report）の登録",
    intro: `--   作品の「地域×言語」の表（ライセンスマトリクス。作品 › 地域×言語、作品台帳 › 地域×言語の一覧）を
--   紙（HTML・PDF）にする帳票。A4 横。
--
--   ・1 通のひな形で 2 つの形を描く：作品 1 点（行＝許諾地域・列＝許諾言語）と、
--     作品をまたぐ一覧（行＝作品・列＝許諾言語。地域を選ぶか、全地域を畳む）。
--   ・マス＝そこを覆う OUT の利用許諾（取引先名）。作者から取った範囲と照らし、
--     独占のぶつかり・範囲外・空きを色と印（✕ △ ◉ ○）で出す。作品 1 点には「要確認」と「許諾の一覧」も付く。
--   ・値は apps/legalbridge-v3/src/server/works/rights-matrix-report.ts が組み立てる（集計は画面と同じ rights-matrix.ts）。
--   ・登録しなくても画面は既定の本文（works/rights-matrix-report-template.ts）で描ける。
--     登録すると DB の現行版で描く（本文の手直しを版で残せる）。`
  },
  {
    no: "212", key: "license_master_v5", label: "著作物利用許諾基本契約書V5",
    body: "templates/license_master_v5.html", mark: "<!-- license_master_v5 r8 -->",
    prefix: "LIC",
    categoryFrom: "license_master",
    out: "212_v5_license_templates.sql",
    variables: [],
    title: "著作物利用許諾基本契約書V5（license_master_v5）の登録",
    intro: `--   出版・ボードゲーム共通の基本契約（著作物利用許諾基本契約書V5）と、その個別条件書V5 の 3 本を一度に登録する。
--   事業別条項（出版／ボードゲーム）は基本契約に置かず、個別条件書に置く（基本契約V5 第3条第5項）。
--
--   ・V5 は新しいキーとして足す。既存のひな形（license_master・pub_master_*・individual_license_terms_v3/v4・
--     pub_license_terms_v3/_annex/_multi）と、その版で作った文書には触れない（旧基本契約の相手先は従来の条件書）。
--   ・項目（入力欄）はコードが持つ（LICENSE_MASTER_V5_VARIABLES・LICENSE_TERMS_VARIABLES・PUB_TERMS_VARIABLES）。variables は空。
--   ・採番は従来の帯を続ける（基本契約 LIC／ボードゲームの条件書 ILT／出版の条件書 PUBT）。
--   ・アプリ側は V5 のキーを扱う版（documents/license-master-v5.ts ほか）が先に出ていること。`
  },
  {
    no: "212", key: "individual_license_terms_v5", label: "個別利用許諾条件書V5（ボードゲーム）",
    body: "templates/individual_license_terms_v5.html", mark: "<!-- individual_license_terms_v5 r5 -->",
    prefix: "ILT",
    categoryFrom: "individual_license_terms_v4",
    out: "212_v5_license_templates.sql",
    variables: [],
    title: "個別利用許諾条件書V5・ボードゲーム（individual_license_terms_v5）の登録",
    intro: `--   出版・ボードゲーム共通の基本契約（著作物利用許諾基本契約書V5）と、その個別条件書V5 の 3 本を一度に登録する。
--   事業別条項（出版／ボードゲーム）は基本契約に置かず、個別条件書に置く（基本契約V5 第3条第5項）。
--
--   ・V5 は新しいキーとして足す。既存のひな形（license_master・pub_master_*・individual_license_terms_v3/v4・
--     pub_license_terms_v3/_annex/_multi）と、その版で作った文書には触れない（旧基本契約の相手先は従来の条件書）。
--   ・項目（入力欄）はコードが持つ（LICENSE_MASTER_V5_VARIABLES・LICENSE_TERMS_VARIABLES・PUB_TERMS_VARIABLES）。variables は空。
--   ・採番は従来の帯を続ける（基本契約 LIC／ボードゲームの条件書 ILT／出版の条件書 PUBT）。
--   ・アプリ側は V5 のキーを扱う版（documents/license-master-v5.ts ほか）が先に出ていること。`
  },
  {
    no: "212", key: "pub_license_terms_v5", label: "個別利用許諾条件書V5（出版・一覧形式）",
    body: "templates/pub_license_terms_v5.html", mark: "<!-- pub_license_terms_v5 r13 -->",
    prefix: "PUBT",
    categoryFrom: "pub_license_terms_v3",
    out: "212_v5_license_templates.sql",
    variables: [],
    title: "個別利用許諾条件書V5・出版 一覧形式（pub_license_terms_v5）の登録",
    intro: `--   出版・ボードゲーム共通の基本契約（著作物利用許諾基本契約書V5）と、その個別条件書V5 の 3 本を一度に登録する。
--   事業別条項（出版／ボードゲーム）は基本契約に置かず、個別条件書に置く（基本契約V5 第3条第5項）。
--
--   ・V5 は新しいキーとして足す。既存のひな形（license_master・pub_master_*・individual_license_terms_v3/v4・
--     pub_license_terms_v3/_annex/_multi）と、その版で作った文書には触れない（旧基本契約の相手先は従来の条件書）。
--   ・項目（入力欄）はコードが持つ（LICENSE_MASTER_V5_VARIABLES・LICENSE_TERMS_VARIABLES・PUB_TERMS_VARIABLES）。variables は空。
--   ・採番は従来の帯を続ける（基本契約 LIC／ボードゲームの条件書 ILT／出版の条件書 PUBT）。
--   ・アプリ側は V5 のキーを扱う版（documents/license-master-v5.ts ほか）が先に出ていること。`
  },
  {
    no: "212", key: "pub_license_terms_v5_annex", label: "個別利用許諾条件書V5（出版・別紙形式）",
    body: "templates/pub_license_terms_v5_annex.html", mark: "<!-- pub_license_terms_v5_annex r13 -->",
    prefix: "PUBT",
    categoryFrom: "pub_license_terms_v3_annex",
    out: "212_v5_license_templates.sql",
    variables: [],
    title: "個別利用許諾条件書V5・出版 別紙形式（pub_license_terms_v5_annex）の登録",
    intro: `--   出版・ボードゲーム共通の基本契約（著作物利用許諾基本契約書V5）と、その個別条件書V5 の 3 本を一度に登録する。
--   事業別条項（出版／ボードゲーム）は基本契約に置かず、個別条件書に置く（基本契約V5 第3条第5項）。
--
--   ・V5 は新しいキーとして足す。既存のひな形（license_master・pub_master_*・individual_license_terms_v3/v4・
--     pub_license_terms_v3/_annex/_multi）と、その版で作った文書には触れない（旧基本契約の相手先は従来の条件書）。
--   ・項目（入力欄）はコードが持つ（LICENSE_MASTER_V5_VARIABLES・LICENSE_TERMS_VARIABLES・PUB_TERMS_VARIABLES）。variables は空。
--   ・採番は従来の帯を続ける（基本契約 LIC／ボードゲームの条件書 ILT／出版の条件書 PUBT）。
--   ・アプリ側は V5 のキーを扱う版（documents/license-master-v5.ts ほか）が先に出ていること。`
  },
  {
    no: "219", key: "secondary_use_terms", label: "二次利用追加条件書",
    body: "templates/secondary_use_terms.html", mark: "<!-- secondary_use_terms r5 -->",
    prefix: "SUT",
    // 分類は出版の条件書と同じ（許諾の条件を定める紙）。
    categoryFrom: "pub_license_terms_v3",
    out: "219_secondary_use_terms.sql",
    variables: [],
    title: "二次利用追加条件書（secondary_use_terms）の登録",
    intro: `--   商品化・映像化・デジタルゲーム化その他の二次利用と、その再許諾の条件を定める追加条件書。
--   出版の基本契約は、これらの利用を「別途合意したときに限り許諾する」と定める。その別途合意を 1 枚にする。
--     ・出版等許諾基本契約書（pub_master_*）… 第4条第1項の「追加条件書」
--     ・著作物利用許諾基本契約書V5（license_master_v5）… 第3条の個別条件書（個別条件書の「二次利用」の行の別途合意）
--   当事者の呼び方（許諾者・被許諾者／甲・乙）と参照する条は、基本契約が V5 かどうかで出し分ける。
--
--   ・契約の画面で基本契約を開き、「二次利用追加条件書を作る」から作る（条件明細は先に要らない）。
--   ・利用（商品化・映像化 …）を 1 行ずつ並べる。決定のとき、行から条件明細（取得 IN の利用許諾）を作り、
--     この紙の個別契約（基本契約の下。番号は紙の番号）に載せる。
--   ・項目（入力欄）はコードが持つ（documents/secondary-use.ts の SECONDARY_USE_VARIABLES）。variables は空。
--   ・採番は SUT（ARC-SUT-年-連番）。分類は出版の条件書と同じ。
--   ・アプリ側は secondary_use_terms を扱う版が先に出ていること。`
  }
  ,{
    no: "233", key: "license_master", label: "ライセンス利用許諾基本契約書",
    body: "templates/license_master.html", mark: "<!-- license_master r9 -->",
    prefix: "LIC",
    categoryFrom: "license_master",
    out: "233_license_master_design.sql",
    variablesFile: "templates/license_master.variables.json",
    title: "ライセンス利用許諾基本契約書（license_master）r9：見た目を商品売買基本契約書にそろえる",
    intro: `--   ボードゲームのライセンス基本契約書。本文は templates/license_master.html が正。
--
--   r9 で直したこと（232 の r8 を置き換える。231・232 を流していなくてもこれだけでよい）
--   ・見た目を商品売買基本契約書（GAS の作成ツール）にそろえた：ゴシック体、右上に締結日・書類番号、
--     当事者と前文のグレーの囲み、見出し「1. 基本条件（頭書き）／2. 契約条項／3. 特記事項／署名」（左の太線）、
--     取引条件の表（右端に条番号）、支払および通知先、署名欄は末尾に 2 列（署名／押印の枠つき）、
--     下の余白に書類名・番号・ページ（n / 全体）
--   ・署名欄の前に「本契約の成立を証するため…各1通を保有する」の一文を置いた（売買契約書と同じ）
--   ・条文（第1条〜第23条）の文言は変えていない
--   r7・r8 からのもの：契約開始日・契約期間（か月。年に直す）・終了期日・予告期間・更新後の期間、
--     第8条の文言、契約の記録への反映
--   決定済みの文書は変わらない。下書きはプレビューの時点で新しい版を使う。`
  }
  ,{
    no: "256", key: "service_master", label: "業務委託基本契約書",
    body: "templates/service_master.html", mark: "<!-- service_master r5 -->",
    prefix: "SVC",
    categoryFrom: "license_master",
    out: "256_service_master_r4.sql",
    variables: [],
    title: "業務委託基本契約書（service_master）r4：有効期間・自動更新・終了の申入れ期限を基本条件の項目で決める",
    intro: `--   r4（255 の r3 を置き換える。255 のファイルは r3 のまま残す）
--   ・有効期間を基本条件の項目で決める：契約期間（1・2・3・5年）、自動更新（1・2・3年／自動更新しない）、
--     終了の申入れ期限（1・2・3・6か月前）。基本条件の「有効期間」にその値が出て、第16条はそれを指す。
--
--   r3（253 の r2 を置き換えた版）
--   ・約款では簡素にしていた条を、基本契約として十分な形にした：
--     第10条 秘密保持（定義・除外・開示できる相手・公的機関の命令・返還と消去・終了後5年）
--     第11条 個人情報の保護（委託個人情報の目的外利用・第三者提供・外国への提供と保存の禁止、安全管理措置、
--            報告と調査、再委託先の監督、事故時の通知と協力、返還・消去、受注者が個人のときの利用目的と個人番号）
--     第14条 反社会的勢力の排除（該当しない者の範囲・不当要求の禁止・関与する第三者・無催告解除・損害賠償）
--     第19条 準拠法・合意管轄（東京地方裁判所または東京簡易裁判所の専属的合意管轄）
--     あわせて 第15条（賠償の上限から秘密保持・個人情報・反社の違反を外す）、第18条 通知・協議、第20条 存続 を置いた。
--   ・第1条〜第9条の番号は約款第2版と同じ（発注書の「約款第3条」が同じ条を指す）。第10条以降は約款と番号が違う。
--
--   業務委託基本契約書を作り直す（同じキー service_master の新しい版）。
--
--   ・体裁は著作物利用許諾基本契約書V5（license_master_v5）と同じ：右上に締結日・書類番号、当事者と前文のグレーの囲み、
--     「1. 基本条件／2. 契約条項／3. 特約事項／4. 署名」、署名欄は 2 列（署名／押印の枠）、下の余白に書類名・番号・ページ。
--   ・条文は業務委託基本契約約款（スポット契約用）第2版（terms_spot_2026_r2・全15条）を基本契約の形に直したもの。
--     第1条〜第15条の番号と見出しは約款と同じ（発注書の「約款第3条」などが同じ条を指す）。
--     個別契約は発注書への受注者の署名で成立（第1条）、第16条 有効期間（締結日から1年、満了の1か月前までに申入れがなければ1年ごとに自動更新）、第17条 従前の取引 を足した。
--   ・項目（入力欄）はコードが持つ（documents/service-master.ts の SERVICE_MASTER_VARIABLES）。この版の variables は空。
--     項目を持つ旧版で作った文書（決定済み）は旧版の本文と項目のまま。下書きはプレビューの時点でこの版を使う。
--   ・アプリ側は service-master.ts を含む版が先に出ていること（出ていないと、この版の入力欄が空で出る）。
--   戻すとき: UPDATE v3.document_templates d SET current_version_id = v.id FROM v3.document_template_versions v
--              WHERE d.template_key = 'service_master' AND v.template_id = d.id AND v.version_no = （前の版番号）;`
  }
  ,{
    // 212 と同じ本文。212 は流し済み（deploy-migrations.txt の前）なので、直した版はこれが運ぶ。
    no: "258", key: "individual_license_terms_v5", label: "個別利用許諾条件書V5（ボードゲーム）",
    body: "templates/individual_license_terms_v5.html", mark: "<!-- individual_license_terms_v5 r5 -->",
    prefix: "ILT",
    categoryFrom: "individual_license_terms_v4",
    out: "258_individual_license_terms_v5_r5.sql",
    variables: [],
    title: "個別利用許諾条件書V5・ボードゲーム（individual_license_terms_v5）r5：再許諾・他社販売（OEM）の事前承諾",
    intro: `--   r5（257 の r4 を置き換える）
--   ・取引モデル別の許諾範囲の表に「事前承諾」の列（再許諾・自社製造他社販売に 要／不要（事前に通知））。
--   ・02 許諾条件に「他社販売（OEM）」の行（要：販売者ごとに事前の書面による承諾／不要：事前に通知して別紙3 に記載）。
--   ・再許諾の「不要」の文に、事前の通知と別紙3 への記載を足した。再許諾の行は再許諾の取引モデルの設定で書き分ける。
--   ・r4 の署名日の枠（18pt）はそのまま。
--   決定済みの文書は変わらない（出したときの版のまま）。下書きはプレビューの時点で新しい版を使う。
--   戻すとき: UPDATE v3.document_templates d SET current_version_id = v.id FROM v3.document_template_versions v
--              WHERE d.template_key = 'individual_license_terms_v5' AND v.template_id = d.id AND v.version_no = （前の版番号）;`
  }
  ,{
    // 再許諾・他社販売（OEM）の通知書／承諾書。本文は 1 つで 2 つのひな形（server/documents/sublicense-notice.ts）。
    no: "259", key: "sublicense_notice", label: "再許諾・他社販売の通知書",
    body: "templates/sublicense_notice.html", mark: "<!-- sublicense_notice r1 -->",
    prefix: "SLN",
    // 分類は個別利用許諾条件書と同じ（その条件書の手続きの書面）。
    categoryFrom: "individual_license_terms_v4",
    out: "259_sublicense_notice.sql",
    variables: [],
    title: "再許諾・他社販売（OEM）の通知書・承諾書（sublicense_notice・sublicense_consent）の登録",
    intro: `--   個別利用許諾条件書V5（r5）の 02「再許諾」「他社販売（OEM）」の行の手続きの書面。作品 › 権利とお金の流れ から作る。
--   ・sublicense_notice（通知書・SLN）… 事前承諾が不要の取引モデル。事前に通知し、別紙3 に記載したものとする。メールで送る
--   ・sublicense_consent（承諾書・SLC）… 事前承諾が要る取引モデル。末尾に許諾者の承諾欄。送るときの既定は CloudSign
--   本文は 2 つで共用（項目はコードが持つ。variables は空）。合意（契約）には繋がない。`
  }
  ,{
    no: "259", key: "sublicense_consent", label: "再許諾・他社販売の承諾書",
    body: "templates/sublicense_notice.html", mark: "<!-- sublicense_notice r1 -->",
    prefix: "SLC",
    categoryFrom: "individual_license_terms_v4",
    out: "259_sublicense_notice.sql",
    variables: [],
    title: "再許諾・他社販売（OEM）の通知書・承諾書（sublicense_notice・sublicense_consent）の登録",
    intro: ""
  }
  ,{
    // 219 と同じ本文。219 は流し済みなので、直した版はこれが運ぶ。
    no: "260", key: "secondary_use_terms", label: "二次利用追加条件書",
    body: "templates/secondary_use_terms.html", mark: "<!-- secondary_use_terms r5 -->",
    prefix: "SUT",
    categoryFrom: "pub_license_terms_v3",
    out: "260_secondary_use_terms_r2.sql",
    variables: [],
    title: "二次利用追加条件書（secondary_use_terms）r2：許諾者が作る・販売数量で数える行",
    intro: `--   r2（219 の r1 を置き換える）
--   グッズ（当社が作って製造数で払う）と、許諾者（著者）が作ったデータを当社が売って販売数で払うものを、同じ紙に並べられるようにした。
--   自社で行う行に「作る者（当社／許諾者）」と「数量（製造数量／販売数量）」を選ぶ欄がある（documents/secondary-use.ts）。
--   ・02 実施する者：作る者が許諾者の行は「制作：甲（許諾者）」を添える
--   ・05 支払・報告：販売数量の行は「集計期間（既定は四半期）ごとの販売数量（返品・返金を除く）について、翌月末日までに支払う」
--   ・06 監修・承認：許諾者が作る行は「許諾者が制作して提供し、被許諾者は提供から n 営業日以内に販売に使えるかを回答する。
--     形式の変換・見本・宣伝素材などの軽微な調整はでき、それを超える変更は承諾を得る」
--   ・07 権利の帰属：許諾者が作ったものの著作権は許諾者に残り、対象著作物として 02 の範囲で許諾する。第三者の権利を侵害しない保証
--   ・08 終了時：販売数量の行は「終了日以後の新規の販売を停止。購入者の再ダウンロード・更新データの提供は続けられる」
--   その行が無い紙は r1 と同じ文面（見出しの英語の副題に「データ販売」を足しただけ）。
--   決定済みの文書は変わらない（出したときの版のまま）。下書きはプレビューの時点で新しい版を使う。
--   アプリ側は作る者・数量の欄を扱う版が先に出ていること（出ていないと、その欄が無いだけで r1 と同じ紙になる）。
--   戻すとき: UPDATE v3.document_templates d SET current_version_id = v.id FROM v3.document_template_versions v
--              WHERE d.template_key = 'secondary_use_terms' AND v.template_id = d.id AND v.version_no = （前の版番号）;`
  }
  ,{
    // 219・260 と同じ本文。260 は流し済みなので、直した版はこれが運ぶ。
    no: "261", key: "secondary_use_terms", label: "二次利用追加条件書",
    body: "templates/secondary_use_terms.html", mark: "<!-- secondary_use_terms r5 -->",
    prefix: "SUT",
    categoryFrom: "pub_license_terms_v3",
    out: "261_secondary_use_terms_r3.sql",
    variables: [],
    title: "二次利用追加条件書（secondary_use_terms）r3：販売サイトからの受領額・再許諾しない紙・05 の主語",
    intro: `--   r3（260 の r2 を置き換える）
--   当社が BOOTH などの販売サイトで自ら売るデータ（PDF など）のために直した。販売サイトは販売の委託先で、再許諾先ではない。
--   ・算定の基礎に「販売サイトからの受領額」：対価は「乙が販売サイトの運営者から当該販売の対価として現実に受領した金額（税抜）× 料率」、
--     05 は「集計期間ごとに販売サイトの運営者から受領した金額について支払う」
--   ・03 を「再許諾・委託」にして常に出す。再許諾の行が無ければ「再許諾しない」。自社の行は製造・流通・販売の委託
--     （販売サイトの運営者への販売の委託を含む。V5 は基本契約第5条第1項）ができ、委託は再許諾にあたらない
--   ・05 の各行に主語（乙／被許諾者）を付けた。支払時期の欄に文を丸ごと打っても「までに支払う。」が重ならない（アプリ側で整える）
--   ・再許諾の行が無い紙には、05 の報告・07 の二次的著作物と著作権表示・08 の再許諾先の文を出さない
--   ・利用区分に「その他（電子データ販売）」（アプリ側）
--   決定済みの文書は変わらない（出したときの版のまま）。下書きはプレビューの時点で新しい版を使う。
--   戻すとき: UPDATE v3.document_templates d SET current_version_id = v.id FROM v3.document_template_versions v
--              WHERE d.template_key = 'secondary_use_terms' AND v.template_id = d.id AND v.version_no = （前の版番号）;`
  }
  ,{
    // 219・260・261 と同じ本文。261 は流し済みなので、直した版はこれが運ぶ。
    no: "262", key: "secondary_use_terms", label: "二次利用追加条件書",
    body: "templates/secondary_use_terms.html", mark: "<!-- secondary_use_terms r5 -->",
    prefix: "SUT",
    categoryFrom: "pub_license_terms_v3",
    out: "262_secondary_use_terms_r4.sql",
    variables: [],
    title: "二次利用追加条件書（secondary_use_terms）r4：許諾者が作るものの位置づけ・07 の著作権表示・許諾期間・監修の行",
    intro: `--   r4（261 の r3 を置き換える）
--   ・作る者が許諾者の行を 2 つに分けた（06）
--       自ら提供：許諾者が自らの判断で作って提供する。基本契約第12条の委託業務に当たらず、制作の報酬は払わない。
--                 乙の回答は販売するかどうかに限り、修正は求めない（報酬の無い委託・修正の繰り返しと読まれないように）
--       発注書で依頼：乙が第12条の発注書で制作を委託する。仕様・納期・報酬・検収・修正の範囲は発注書。利用の対価（04）は別
--   ・06 の監修の対象・回答の期限（甲が乙の制作物を見る）と「監修で承認した改変」の一文は、当社・再許諾先が作る行があるときだけ出す
--   ・07 の著作権表示：再許諾の行が無い紙で「表示を行い（基本契約第16条）。」と切れていたのを「表示を行う（…）。」に直した
--   ・02 の許諾期間を「（出版の個別条件書の番号）の許諾期間と同じ（更新を含む）」にできる（アプリ側。文のときは折り返す）
--   ・アプリ側：電子データ販売の行で利用の内容が空なら既定の文、販売の支払時期の既定を「当該集計期間の翌四半期の末日」、
--     算定の基礎に料率や「当社」が入っていたら決定の前に注意
--   決定済みの文書は変わらない（出したときの版のまま）。下書きはプレビューの時点で新しい版を使う。
--   戻すとき: UPDATE v3.document_templates d SET current_version_id = v.id FROM v3.document_template_versions v
--              WHERE d.template_key = 'secondary_use_terms' AND v.template_id = d.id AND v.version_no = （前の版番号）;`
  },
  {
    no: "265", key: "intl_license_master", label: "ライセンス契約書（海外翻訳出版）",
    body: "templates/intl_license_master.html", mark: "<!-- intl_license_master r2 -->",
    // 採番は基本契約と同じ LIC（ARC-LIC-年-連番）。基本契約の番号の揃え（alignMasterNumber）にそのまま乗る。
    prefix: "LIC", categoryFrom: "license_master",
    out: "265_intl_license_templates.sql",
    variables: [],
    title: "ライセンス契約書（海外翻訳出版。intl_license_master）r1 の登録",
    intro: `--   当社＝ライセンサー、海外の出版社＝ライセンシー（OUT）の翻訳出版の基本契約。英文正本＋和文参考訳を 1 通に持ち、
--   「出力する言語」で英文のみ／和文のみにもできる。ARC-LIC-2026-9002（v23）を下敷きに、取引に固有の値を項目に出した汎用版：
--   ・言語・国・通貨・印税率・最低保証部数・期間・源泉税率・仲裁機関・振込先は入力項目（国を選ぶと通貨・仲裁機関・源泉税率の既定が入る）
--   ・電子版／販売促進ツール／クラウドファンディング／既存契約の承継（第16条・別表1）はオン・オフ。許諾料の号の記号と項番号は詰める
--   ・項目はコード（apps/legalbridge-v3/src/server/documents/intl-license.ts）が持つ。この SQL は本文だけを運ぶ
--   ・発行すると基本契約（agreements, kind=master, OUT）と条件（v3.intl_license_terms）を記録する（266 の表）`
  },
  {
    no: "265", key: "intl_license_addendum", label: "作品追加覚書（海外翻訳出版）",
    body: "templates/intl_license_addendum.html", mark: "<!-- intl_license_addendum r1 -->",
    prefix: "LWA", categoryFrom: "pub_license_terms_v3",
    out: "265_intl_license_templates.sql",
    variables: [],
    title: "作品追加覚書（海外翻訳出版。intl_license_addendum）r1 の登録",
    intro: `--   ライセンス契約書（intl_license_master）の別紙 A。1 通で 1 つ以上の作品を許諾作品に追加する（行＝作品）。
--   ・初刷定額＝販売定価×紙版印税率×最低保証部数。言語・地域・期間・印税率・通貨の既定は基本契約の記録から入る
--   ・発行すると作品ごとに OUT の条件（紙・電子）を作り、v3.intl_license_works に記録する（請求書の品目の種になる）
--   ・採番は LWA（ARC-LWA-年-連番）`
  },
  {
    no: "265", key: "intl_license_invoice", label: "請求書（海外翻訳出版・初刷定額）",
    body: "templates/intl_license_invoice.html", mark: "<!-- intl_license_invoice r1 -->",
    prefix: "LIV", categoryFrom: "royalty_statement",
    out: "265_intl_license_templates.sql",
    variables: [],
    title: "請求書（海外翻訳出版・初刷定額。intl_license_invoice）r1 の登録",
    intro: `--   ライセンス契約書（intl_license_master）の別紙 A-1。作品追加覚書の初刷定額を請求する（英文＋和文）。
--   ・品目は作品追加覚書の作品（v3.intl_license_works）から種を入れ、手で直せる。源泉税は控除後の振込額を注記する
--   ・採番は LIV（ARC-LIV-年-連番）`
  }
  ,{
    // 変更合意書（報酬額の変更）。上段が合意書、下段が 増額→支払通知書（兼 仕入明細書）／減額→請求書（返還）。
    no: "264", key: "fee_amendment", label: "変更合意書（報酬額の変更）",
    body: "templates/fee_amendment.html", mark: 'data-layout="fee-amendment-r1',
    prefix: "AMD",
    // 分類は国内の検収書と同じ（文書の一覧・送付・経理提出で決済文書と同じ扱い）。
    categoryFrom: "inspection_certificate",
    out: "264_fee_amendment.sql",
    variables: [],
    title: "変更合意書（報酬額の変更。fee_amendment）の登録",
    intro: `--   検収・支払が済んだ定額の条件の報酬を、後から増やす／減らすときの書面（server/documents/fee-amendment.ts）。
--   ・上段が変更合意書（甲乙の署名欄・電子印影の枠）、下段が 増額 → 支払通知書（兼 仕入明細書）／減額 → 請求書。
--   ・減額は返還だけ。ほかの支払と相殺しない（取適法）。返還は入金待ち（payments.direction = in）として追う。
--   ・番号は原契約（発注書）の番号に枝番 -A1, -A2 …。原契約の番号が無ければ AMD の連番（ARC-AMD-年-連番）。
--   ・決定すると、条件の金額を変更後に直し（新しい版）、差額を「調整」の実績に立てて結び、増額は支払を起こす。
--   ・項目はコードが持つ（variables は空）。`
  }
  ,{
    // 出版・対象著作物明細方式（画集・アンソロジー）。基本契約V5 の下の条件書版。条文は法務部の引継ぎ資料のまま。
    no: "267", key: "pub_collected_terms_v5", label: "個別利用許諾条件書V5（出版・対象著作物明細方式）",
    body: "templates/pub_collected_terms_v5.html", mark: "<!-- pub_collected_terms_v5 r4 -->",
    prefix: "PUBT",
    categoryFrom: "pub_license_terms_v3_annex",
    out: "267_pub_collected_templates.sql",
    variables: [],
    title: "個別利用許諾条件書V5・出版 対象著作物明細方式（pub_collected_terms_v5）の登録",
    intro: `--   画集・アンソロジーなど、1 冊に多数の著作物を収録する出版物の契約（server/documents/pub-collected.ts）。
--   ・対象出版物（書目）は出版の条件書V5 と同じく条件明細から組む（料率・独占・許諾期間は条件明細の写し）。
--   ・収録する著作物は別紙「対象著作物明細」。決定すると Rev.0 として v3.pub_collected_list_versions（268）に残り、
--     以後は文書の「対象著作物明細」から改訂明細（Rev.1, 2 …）を作り、受領日を記録する（最新の合意は受領済みの版から）。
--   ・項目はコードが持つ（variables は空）。採番は出版の条件書と同じ PUBT。`
  }
  ,{
    // 同じ方式の独立版（基本契約なし。一般条項 30 条を本文に持つ）。
    no: "267", key: "pub_collected_license", label: "著作物利用許諾契約書（出版用・独立版）",
    body: "templates/pub_collected_license.html", mark: "<!-- pub_collected_license r5 -->",
    prefix: "PUBL",
    categoryFrom: "pub_license_terms_v3_annex",
    out: "267_pub_collected_templates.sql",
    variables: [],
    title: "著作物利用許諾契約書 出版・対象著作物明細方式・独立版（pub_collected_license）の登録",
    intro: `--   基本契約を結ばない単発の取引用。要目・契約条項（第1条〜第30条）・別紙「対象著作物明細」からなる。
--   ・差し込み・対象著作物明細の扱いは条件書版（pub_collected_terms_v5）と同じ。採番は PUBL（ARC-PUBL-年-連番）。
--   ・項目はコードが持つ（variables は空）。`
  }
  ,{
    // 出版許諾契約書（共著用・基本契約なしの 1 通）。画集の独立版から別紙と対象著作物明細の条を外し、第4条を「共著」に。叩き台。
    no: "282", key: "pub_coauthor_license", label: "出版許諾契約書（共著用）",
    body: "templates/pub_coauthor_license.html", mark: "<!-- pub_coauthor_license r4 -->",
    prefix: "PUBL",
    categoryFrom: "pub_license_terms_v3_annex",
    out: "282_pub_coauthor_license.sql",
    variables: [],
    title: "出版許諾契約書 共著用・基本契約なしの 1 通（pub_coauthor_license）の登録",
    intro: `--   共著の作品しか無い人と、基本契約を結ばずに 1 通で済ませるための契約書（server/documents/coauthor-license.ts）。
--   ・要目と契約条項（第1条〜第28条。第4条が共著）だけで、別紙は無い。共著者 1 人に 1 通。
--   ・書目は出版の条件書V5 と同じく条件明細から組み、料率は甲（共著者）の取り分で「2%（全体 10%）」の形で出る。
--   ・採番は独立版と同じ PUBL（ARC-PUBL-年-連番）。項目はコードが持つ（variables は空）。
--   ・叩き台。法務部の確認の前に本番で使うときは、止めるとき の SQL で選べないようにしておく。`
  }
  ,{
    no: "283", key: "pub_collected_license", label: "著作物利用許諾契約書（出版用・独立版）",
    body: "templates/pub_collected_license.html", mark: "<!-- pub_collected_license r5 -->",
    prefix: "PUBL",
    categoryFrom: "pub_license_terms_v3_annex",
    out: "283_pub_contracts_review.sql",
    variables: [],
    title: "著作物利用許諾契約書 出版用・独立版（pub_collected_license）r5：出版全般で使える形に（第1条〜第31条）",
    intro: `--   出版の契約書の見直し（2026-12。法務レビューの指摘の反映）。
--   本文が違えば新しい版として入る。決定済みの文書は中身を凍らせてあるので、過去の PDF は変わらない。
--   戻すときは、ひとつ前の版へ current_version_id を向け直す。
--   ・画集専用（対象著作物明細方式）から出版全般へ。別紙「対象著作物明細」は任意（別紙なしなら要目の一覧で特定）。
--   ・明細の改訂は 乙が送信 → 甲の承認（10 営業日で承認とみなす）。許諾条件は明細の改訂では変わらない。
--   ・権利の帰属（第5条）を新設。媒体の限定・独占の内容・出版権（第80条第1項第1号・第2号）・未刊行・算定方式の特則・
--     終了後の措置（重ねて払わない・権利侵害のときは続けない）・従前の合意の 3 区分と文書の優先関係。`
  }
  ,{
    no: "283", key: "pub_collected_terms_v5", label: "個別利用許諾条件書V5（出版・対象著作物明細方式）",
    body: "templates/pub_collected_terms_v5.html", mark: "<!-- pub_collected_terms_v5 r4 -->",
    prefix: "PUBT",
    categoryFrom: "pub_license_terms_v3_annex",
    out: "283_pub_contracts_review.sql",
    variables: [],
    title: "個別利用許諾条件書V5・出版 対象著作物明細方式（pub_collected_terms_v5）r4",
    intro: `--   出版の契約書の見直し（2026-12。法務レビューの指摘の反映）。
--   本文が違えば新しい版として入る。決定済みの文書は中身を凍らせてあるので、過去の PDF は変わらない。
--   戻すときは、ひとつ前の版へ current_version_id を向け直す。
--   ・別紙の名前を「対象著作物明細」に。改訂は 乙が送信 → 甲の承認（10 営業日で承認とみなす）。
--   ・独占の内容、出版権（第1号・第2号、著作者への通知）、著作物ごとの権利処理、書名変更は通知で足りる、を足した。`
  }
  ,{
    no: "283", key: "pub_license_terms_v5", label: "個別利用許諾条件書V5（出版・一覧形式）",
    body: "templates/pub_license_terms_v5.html", mark: "<!-- pub_license_terms_v5 r13 -->",
    prefix: "PUBT",
    categoryFrom: "pub_license_terms_v3",
    out: "283_pub_contracts_review.sql",
    variables: [],
    title: "個別利用許諾条件書V5・出版 一覧形式（pub_license_terms_v5）r13",
    intro: `--   出版の契約書の見直し（2026-12。法務レビューの指摘の反映）。
--   本文が違えば新しい版として入る。決定済みの文書は中身を凍らせてあるので、過去の PDF は変わらない。
--   戻すときは、ひとつ前の版へ current_version_id を向け直す。
--   ・07 出版に関する定め：独占の内容、出版権（第1号・第2号、著作者への通知、全集等）、書名変更・書誌情報は通知で足りる。`
  }
  ,{
    no: "283", key: "pub_license_terms_v5_annex", label: "個別利用許諾条件書V5（出版・別紙形式）",
    body: "templates/pub_license_terms_v5_annex.html", mark: "<!-- pub_license_terms_v5_annex r13 -->",
    prefix: "PUBT",
    categoryFrom: "pub_license_terms_v3_annex",
    out: "283_pub_contracts_review.sql",
    variables: [],
    title: "個別利用許諾条件書V5・出版 別紙形式（pub_license_terms_v5_annex）r13",
    intro: `--   出版の契約書の見直し（2026-12。法務レビューの指摘の反映）。
--   本文が違えば新しい版として入る。決定済みの文書は中身を凍らせてあるので、過去の PDF は変わらない。
--   戻すときは、ひとつ前の版へ current_version_id を向け直す。
--   ・07 出版に関する定め：一覧形式 r13 と同じ。`
  }
  ,{
    no: "283", key: "license_master_v5", label: "著作物利用許諾基本契約書V5",
    body: "templates/license_master_v5.html", mark: "<!-- license_master_v5 r8 -->",
    prefix: "LIC",
    categoryFrom: "license_master",
    out: "283_pub_contracts_review.sql",
    variables: [],
    title: "著作物利用許諾基本契約書V5（license_master_v5）r8",
    intro: `--   出版の契約書の見直し（2026-12。法務レビューの指摘の反映）。
--   本文が違えば新しい版として入る。決定済みの文書は中身を凍らせてあるので、過去の PDF は変わらない。
--   戻すときは、ひとつ前の版へ current_version_id を向け直す。
--   ・条の番号は変えない。第7条（著作者人格権の尊重：甲が処理する著作者の同意。不行使の定めは置かない）、第8条（公表前の著作物の外部 AI への入力）、
--     第15条（改変の責任の切り分け）、第17条（侵害対応への協力）、第19条（個人番号）、第20条（承継人の通知・支払の留保）、
--     第21条（不可抗力の通知・長期化）、第22条（是正できない重大な違反）、第24条・第25条（終了後：重ねて払わない・権利侵害のときは続けない）、
--     第29条（通知先の変更）。`
  }
  ,{
    no: "284", key: "service_master", label: "業務委託基本契約書",
    body: "templates/service_master.html", mark: "<!-- service_master r5 -->",
    prefix: "SVC",
    categoryFrom: "license_master",
    out: "284_moral_rights_respect.sql",
    variables: [],
    title: "業務委託基本契約書（service_master）r5：著作者人格権の尊重",
    intro: `--   著作者人格権の定めを「尊重」に揃える（2026-12）。
--   本文が違えば新しい版として入る。決定済みの文書は中身を凍らせてあるので、過去の PDF は変わらない。
--   戻すときは、ひとつ前の版へ current_version_id を向け直す。
--   ・第7条第1項の「著作者人格権を行使しない」を外し、第4項〜第6項を足した（尊重・氏名表示・名誉声望、
--     通常必要な修正と実質的な変更の承諾、受注者以外の著作者の同意）。約款第2版（225）も同じ文言。`
  }
  ,{
    no: "284", key: "secondary_use_terms", label: "二次利用追加条件書",
    body: "templates/secondary_use_terms.html", mark: "<!-- secondary_use_terms r5 -->",
    prefix: "SUT",
    categoryFrom: "pub_license_terms_v3",
    out: "284_moral_rights_respect.sql",
    variables: [],
    title: "二次利用追加条件書（secondary_use_terms）r5：著作者人格権の尊重",
    intro: `--   著作者人格権の定めを「尊重」に揃える（2026-12）。
--   本文が違えば新しい版として入る。決定済みの文書は中身を凍らせてあるので、過去の PDF は変わらない。
--   戻すときは、ひとつ前の版へ current_version_id を向け直す。
--   ・「人格権への配慮」の行を「著作者人格権の尊重」に。実質的な変更は許諾者の事前の承諾、
--     監修で承認した改変は承諾を得たものとする（「異議を述べない」をやめた）。`
  }
  ,{
    no: "284", key: "intl_license_master", label: "ライセンス契約書（海外翻訳出版）",
    body: "templates/intl_license_master.html", mark: "<!-- intl_license_master r2 -->",
    prefix: "LIC", categoryFrom: "license_master",
    out: "284_moral_rights_respect.sql",
    variables: [],
    title: "ライセンス契約書（海外翻訳出版。intl_license_master）r2：著作者人格権の尊重",
    intro: `--   著作者人格権の定めを「尊重」に揃える（2026-12）。
--   本文が違えば新しい版として入る。決定済みの文書は中身を凍らせてあるので、過去の PDF は変わらない。
--   戻すときは、ひとつ前の版へ current_version_id を向け直す。
--   ・第5条第6項（英文・和文）：制作者から不行使の約束を取る定めを、ローカライズ版の利用・修正への同意の取得と
--     著作者人格権の尊重に改めた。`
  },
  // 286：ライセンス契約の作成ツール（GAS）のひな形のうち、システムに無かった 3 通（変更合意書・不更新通知書・解除合意書）。
  // 個別条件書・再許諾／OEM の通知書と承諾書は、システムのひな形（individual_license_terms_v5・sublicense_notice・sublicense_consent）がある。
  {
    no: "286", key: "license_amendment", label: "変更合意書（ライセンス。延長・条件変更・再許諾先の追加）",
    body: "templates/license_amendment.html", mark: "<!-- license_amendment r2 -->",
    prefix: "LAM", categoryFrom: "individual_license_terms_v4", out: "286_license_gas_templates.sql",
    variables: [
      ...LICENSE_GAS_COMMON,
      { name: "NEW_END_DATE", label: "新しい期間満了日", type: "date", group: "III. 期間の延長・更新",
        helpText: "入れると「期間の延長」の章が出る。延長・更新しないなら空のまま" },
      { name: "IS_RENEWAL", label: "自動更新の契約（「期間の更新」として書く）", type: "boolean", group: "III. 期間の延長・更新",
        helpText: "自動更新の契約で、更新後の期間満了日を確認するとき。オフなら「期間の延長」" },
      { name: "CHANGE_DETAILS", label: "条件の変更の内容", type: "textarea", group: "IV. 条件の変更",
        placeholder: "CL-2026-00012：料率 6% → 7%、適用開始日 2027年4月1日",
        helpText: "条件番号ごとに 1 行。入れると「許諾料に関する条件の変更」の章が出る。決定のあと、条件明細は画面で改訂する" },
      { name: "PARTNER_NAME", label: "追加する相手先の名称", group: "V. 再許諾先・販売者の追加", helpText: "入れると「再許諾先・販売者の追加」の章が出る", noGuess: true },
      { name: "PARTNER_ADDRESS", label: "追加する相手先の住所", group: "V. 再許諾先・販売者の追加", noGuess: true },
      { name: "PARTNER_KIND", label: "追加の区分", type: "select", options: ["再許諾先", "販売者（他社販売（OEM））"], default: "再許諾先", group: "V. 再許諾先・販売者の追加" },
      { name: "PARTNER_MODEL", label: "取引モデル", type: "select", options: ["再許諾", "他社販売（OEM）"], default: "再許諾", group: "V. 再許諾先・販売者の追加" },
      { name: "PARTNER_CONDITION_NAME", label: "対象の条件の名称", group: "V. 再許諾先・販売者の追加", noGuess: true },
      { name: "PARTNER_CONDITION_NO", label: "対象の条件番号", group: "V. 再許諾先・販売者の追加", noGuess: true },
      { name: "PARTNER_BRAND", label: "販売名義・ブランド", group: "V. 再許諾先・販売者の追加", helpText: "他社販売（OEM）のとき。空なら行を出さない", noGuess: true },
      { name: "PARTNER_REGIONS", label: "地域", group: "V. 再許諾先・販売者の追加", noGuess: true },
      { name: "PARTNER_LANGUAGES", label: "言語", group: "V. 再許諾先・販売者の追加", noGuess: true },
      { name: "PARTNER_RATE", label: "料率", group: "V. 再許諾先・販売者の追加", default: "原契約の料率のとおり", placeholder: "4%", noGuess: true },
      { name: "PARTNER_LIST", label: "追加先を記載する一覧", type: "select",
        options: ["再許諾先の一覧（別紙3があるときは別紙3）", "販売者の一覧（別紙に定めがあるときは当該別紙）"],
        default: "再許諾先の一覧（別紙3があるときは別紙3）", group: "V. 再許諾先・販売者の追加",
        helpText: "他社販売（OEM）の販売者を足すときは「販売者の一覧」" },
      { name: "PARTNER_START", label: "開始日（予定）", group: "V. 再許諾先・販売者の追加", default: "本合意の締結日", noGuess: true }
    ],
    title: "ライセンス契約の変更合意書・契約不更新通知書・解除合意書の登録（GAS の作成ツールのひな形をシステムにも置く）",
    intro: LICENSE_GAS_INTRO
  },
  {
    no: "286", key: "license_nonrenewal_notice", label: "契約不更新通知書（ライセンス）",
    body: "templates/license_nonrenewal_notice.html", mark: "<!-- license_nonrenewal_notice r1 -->",
    prefix: "LNR", categoryFrom: "individual_license_terms_v4", out: "286_license_gas_templates.sql",
    variables: [
      ...LICENSE_GAS_COMMON,
      { name: "LICENSOR_HONORIFIC", label: "敬称", type: "select", options: ["御中", "様"], default: "御中", group: "I. 当事者" },
      { name: "STAFF_NAME", label: "自社の担当", group: "I. 当事者", dbField: "staff.name" },
      { name: "NOTICE_DATE", label: "通知日", type: "date", group: "III. 不更新", required: true, dbField: "auto.today", noGuess: true,
        helpText: "原契約の更新拒絶の通知期限までの日付にする" }
    ],
    title: "契約不更新通知書（license_nonrenewal_notice）の登録",
    intro: LICENSE_GAS_INTRO
  },
  {
    no: "286", key: "license_termination", label: "解除合意書（ライセンス）",
    body: "templates/license_termination.html", mark: "<!-- license_termination r1 -->",
    prefix: "LTM", categoryFrom: "individual_license_terms_v4", out: "286_license_gas_templates.sql",
    variables: [
      ...LICENSE_GAS_COMMON,
      { name: "TERMINATION_DATE", label: "解除日", type: "date", group: "III. 解除", required: true, noGuess: true },
      { name: "SELL_OFF_PERIOD", label: "在庫販売期間", group: "III. 解除", default: "なし", placeholder: "解除日から6か月間", noGuess: true },
      { name: "SETTLEMENT_TERMS", label: "清算の内容", type: "textarea", group: "III. 解除", default: "原契約の定めによる。", noGuess: true }
    ],
    title: "解除合意書（license_termination）の登録",
    intro: LICENSE_GAS_INTRO
  },
  // 287：変更合意書 r2（GAS の AMEND.html の直しに合わせる。286 と同じ本文から組む）。
  {
    no: "287", key: "license_amendment", label: "変更合意書（ライセンス。延長・条件変更・再許諾先の追加）",
    body: "templates/license_amendment.html", mark: "<!-- license_amendment r2 -->",
    prefix: "LAM", categoryFrom: "individual_license_terms_v4", out: "287_license_amendment_r2.sql",
    variables: [
      ...LICENSE_GAS_COMMON,
      { name: "NEW_END_DATE", label: "新しい期間満了日", type: "date", group: "III. 期間の延長・更新",
        helpText: "入れると「期間の延長」の章が出る。延長・更新しないなら空のまま" },
      { name: "IS_RENEWAL", label: "自動更新の契約（「期間の更新」として書く）", type: "boolean", group: "III. 期間の延長・更新",
        helpText: "自動更新の契約で、更新後の期間満了日を確認するとき。オフなら「期間の延長」" },
      { name: "CHANGE_DETAILS", label: "条件の変更の内容", type: "textarea", group: "IV. 条件の変更",
        placeholder: "CL-2026-00012：料率 6% → 7%、適用開始日 2027年4月1日",
        helpText: "条件番号ごとに 1 行。入れると「許諾料に関する条件の変更」の章が出る。決定のあと、条件明細は画面で改訂する" },
      { name: "PARTNER_NAME", label: "追加する相手先の名称", group: "V. 再許諾先・販売者の追加", helpText: "入れると「再許諾先・販売者の追加」の章が出る", noGuess: true },
      { name: "PARTNER_ADDRESS", label: "追加する相手先の住所", group: "V. 再許諾先・販売者の追加", noGuess: true },
      { name: "PARTNER_KIND", label: "追加の区分", type: "select", options: ["再許諾先", "販売者（他社販売（OEM））"], default: "再許諾先", group: "V. 再許諾先・販売者の追加" },
      { name: "PARTNER_MODEL", label: "取引モデル", type: "select", options: ["再許諾", "他社販売（OEM）"], default: "再許諾", group: "V. 再許諾先・販売者の追加" },
      { name: "PARTNER_CONDITION_NAME", label: "対象の条件の名称", group: "V. 再許諾先・販売者の追加", noGuess: true },
      { name: "PARTNER_CONDITION_NO", label: "対象の条件番号", group: "V. 再許諾先・販売者の追加", noGuess: true },
      { name: "PARTNER_BRAND", label: "販売名義・ブランド", group: "V. 再許諾先・販売者の追加", helpText: "他社販売（OEM）のとき。空なら行を出さない", noGuess: true },
      { name: "PARTNER_REGIONS", label: "地域", group: "V. 再許諾先・販売者の追加", noGuess: true },
      { name: "PARTNER_LANGUAGES", label: "言語", group: "V. 再許諾先・販売者の追加", noGuess: true },
      { name: "PARTNER_RATE", label: "料率", group: "V. 再許諾先・販売者の追加", default: "原契約の料率のとおり", placeholder: "4%", noGuess: true },
      { name: "PARTNER_LIST", label: "追加先を記載する一覧", type: "select",
        options: ["再許諾先の一覧（別紙3があるときは別紙3）", "販売者の一覧（別紙に定めがあるときは当該別紙）"],
        default: "再許諾先の一覧（別紙3があるときは別紙3）", group: "V. 再許諾先・販売者の追加",
        helpText: "他社販売（OEM）の販売者を足すときは「販売者の一覧」" },
      { name: "PARTNER_START", label: "開始日（予定）", group: "V. 再許諾先・販売者の追加", default: "本合意の締結日", noGuess: true }
    ],
    title: "ライセンス契約の変更合意書 r2：販売者（OEM）の追加は「販売者の一覧」に記載すると書く",
    intro: `--   286 の変更合意書（license_amendment）の r2。GAS のひな形（gas/license/templates/AMEND.html）の直しに合わせる。
--   ・再許諾先・販売者の追加の章：追加先を記載する一覧を項目（PARTNER_LIST）にする。
--     再許諾先は「再許諾先の一覧（別紙3があるときは別紙3）」、販売者（OEM）は「販売者の一覧（別紙に定めがあるときは当該別紙）」。
--   ・契約の画面の「変更・終了の書面を作る」（documents/license-desk.ts）が、取引モデルから自動で入れる。`
  }
];

function build(t) {
  const html = readFileSync(join(root, t.body), "utf8").trimEnd();
  if (!html.includes(t.mark)) throw new Error(`${t.body} に目印 ${t.mark} がありません`);
  if (html.includes("$tpl$")) throw new Error("本文に $tpl$ が含まれています（引用符と衝突）");
  // 項目が多いひな形（V1 から移した license_master など）は、項目の定義を別の JSON に置く。
  const vars = t.variablesFile ? JSON.parse(readFileSync(join(root, t.variablesFile), "utf8")) : t.variables;
  const variables = JSON.stringify(vars).replace(/'/g, "''");
  return `-- =====================================================================
-- ${t.no} ${t.title}
--
${t.intro}
--
--   本文は infra/v3/${t.body}（このファイルは infra/v3/tools/make-template-sql.mjs が組み立てる）。
--   何度流しても同じ（未登録なら登録、登録済みで本文が同じなら何もしない、本文が違えば新しい版）。
--
--   実行: Cloud SQL Studio にそのまま貼る／ローカルは
--         docker compose run --rm ops sql /v3/${t.out}
--   止めるとき: UPDATE v3.document_templates SET is_active = false WHERE template_key = '${t.key}';
-- =====================================================================

BEGIN;

DO $do$
DECLARE
  html constant text := $tpl$${html}
$tpl$;
  vars constant jsonb := '${variables}'::jsonb;
  tpl_id bigint;
  cur text;
  base_category text;
  next_no int;
  new_id bigint;
BEGIN
  SELECT category INTO base_category FROM v3.document_templates WHERE template_key = '${t.categoryFrom}';

  SELECT t.id, v.html_source INTO tpl_id, cur
    FROM v3.document_templates t
    LEFT JOIN v3.document_template_versions v ON v.id = t.current_version_id
   WHERE t.template_key = '${t.key}';
  IF tpl_id IS NULL THEN
    INSERT INTO v3.document_templates (template_key, label, category, number_prefix, is_active)
    VALUES ('${t.key}', '${t.label}', base_category, '${t.prefix}', true)
    RETURNING id INTO tpl_id;
  ELSE
    UPDATE v3.document_templates SET number_prefix = COALESCE(number_prefix, '${t.prefix}'), is_active = true WHERE id = tpl_id;
  END IF;
  IF cur IS NOT DISTINCT FROM html THEN
    RAISE NOTICE '${t.no}: ${t.label}は登録済み（本文も同じ）。何もしません';
    RETURN;
  END IF;
  SELECT COALESCE(max(version_no), 0) + 1 INTO next_no
    FROM v3.document_template_versions WHERE template_id = tpl_id;
  INSERT INTO v3.document_template_versions (template_id, version_no, html_source, variables, comment, created_by)
  VALUES (tpl_id, next_no, html, vars, '${t.no}: ${t.label}', 'sql:${t.no}')
  RETURNING id INTO new_id;
  UPDATE v3.document_templates SET current_version_id = new_id WHERE id = tpl_id;
  RAISE NOTICE '${t.no}: ${t.label}を版 % として登録しました（版id %）', next_no, new_id;
END
$do$;

COMMIT;

-- 確認
SELECT t.template_key AS キー, t.label AS 名前, t.number_prefix AS 採番, t.is_active AS 有効,
       v.version_no AS 版, length(v.html_source) AS 本文の長さ,
       (strpos(v.html_source, '${t.mark}') > 0) AS 目印
  FROM v3.document_templates t
  LEFT JOIN v3.document_template_versions v ON v.id = t.current_version_id
 WHERE t.template_key = '${t.key}';
`;
}

export function buildAll() {
  // 同じ out のひな形は 1 本の SQL にまとめる（V5 の 4 本は 212 に並べて登録する）。
  const outs = new Map();
  for (const t of TARGETS) outs.set(t.out, [...(outs.get(t.out) ?? []), build(t)]);
  return [...outs].map(([out, parts]) => ({ out: join(root, out), sql: parts.join("\n") }));
}

if (process.argv[1] && process.argv[1].endsWith("make-template-sql.mjs")) {
  for (const { out, sql } of buildAll()) {
    if (process.argv.includes("--check")) {
      let cur = "";
      try { cur = readFileSync(out, "utf8"); } catch { cur = ""; }
      if (cur !== sql) { console.error(`${out} が templates/ と食い違っています。node infra/v3/tools/make-template-sql.mjs で作り直してください。`); process.exit(1); }
      console.log(`${out}: 一致しています。`);
    } else {
      writeFileSync(out, sql);
      console.log(`${out} を書き出しました（${sql.split("\n").length} 行）`);
    }
  }
}
