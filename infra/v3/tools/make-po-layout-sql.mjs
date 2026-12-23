// 発注書のひな形改訂 SQL（147 国内版・148 海外版）を templates/ の本文と CSS から組み立てる。
//   node infra/v3/tools/make-po-layout-sql.mjs
// 本文（*_v3_body.html）と足す CSS（*_v3_css.txt）を直したらこれを流して SQL を作り直す。
// SQL は Cloud SQL Studio にそのまま貼れる（psql のメタコマンドを使わない）。
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");

const TARGETS = [
  {
    // r7（223）：台帳のマッピングから描く発注書（docs/v3-outsourcing-orders.md §6.1・§14）。
    // 1 ページ目は高さ固定の表で組み、署名欄を下端に固定（クラウドサインの入力枠の座標をそろえる）。
    // 明細は品目 × 欄（値はアプリが po7 として差す。documents/po-sheet.ts）。186（r6）はそのまま残し、223 が置き換える。
    // 約款第2版（terms_spot_2026_r2。225 で登録）を登録してから流す（本文は「署名で成立」を前提にしている）。
    // 無ければ止める（部品が無いと描画で落ちる）。
    no: "223", key: "purchase_order", label: "発注書",
    body: "templates/purchase_order_r7_body.html", css: "templates/purchase_order_r7_css.txt",
    mark: 'data-layout="po-v3-2026-12r7"', family: 'data-layout="po-v3',
    out: "223_po_layout_v3_r7.sql",
    // r7 はまだ直す（発注台帳の欄を足すなど）。目印があっても本文が違えば新しい版として入れ直す。
    refresh: true,
    versionComment: "r7（品目 × 欄の明細・共通の条件の帯・未定の欄・通知特約・署名欄を下端に固定）",
    termsPlaceholder: null,
    requiresPartial: { key: "terms_spot_2026_r2", sql: "225_terms_spot_2026_r2.sql" },
    title: "発注書のひな形 r7：明細を品目 × 欄で描き、共通の条件の帯・未定の欄・通知特約、署名欄は 1 ページ目の下端に固定",
    intro: `--   1 ページ目：当事者と担当者（住所は 2 行分の高さ、登録番号・代表者は次の行）→ 件名 →（暫定版）
--   当初の発注である旨 → 発注の内容（報酬・明細の件数）→ 共通の条件の帯（検査・完成の条件・
--   支払方法・生成AIの利用・適用される法令）→ 支払情報（金融機関・口座・名義・源泉徴収。
--   金融機関と名義は 2 行分の高さ）→ 署名欄。1 ページ目は高さ固定の表で、署名欄は下端に固定。
--   2 ページ目：明細（品目ごとに契約形態・仕様・数量・単価・納期…。全品目で同じ欄は「共通の条件」に
--   1 回だけ。未定の欄は理由と予定日）→ 定まっていない欄の要約 → 通知特約 → 手数料・経費・
--   利用許諾条件・特約・備考 → 約款。
--
--   ・「受領確認（承諾）」は「発注内容の承諾」「署名日」に改め、着手による承諾の文言は削る。
--   ・末尾の「通知先」節は、当事者の欄の下の担当者に移す。
--   ・新しい手入力（PAYMENT_DAY・APPLICABLE_LAW・AI_POLICY・INSPECTION_RULE・RECEIPT_PLACE・
--     NOTICE_TERMS・REVISION_COUNT_INCLUDED・ORDER_KIND）は項目の宣言に足す（無ければ既定で出る）。`,
    checks: `       (strpos(v.html_source, '■ 発注内容の承諾') > 0) AS 承諾欄,
       (strpos(v.html_source, 'r7-band') > 0) AS 共通の条件,
       (strpos(v.html_source, 'po7.lines') > 0) AS 品目x欄,
       (strpos(v.html_source, '通知特約') > 0) AS 通知特約,`,
    addVariables: [
      { name: "PAYMENT_DAY", label: "支払日（受領月の翌月の何日。空なら個人は20日・法人は末日）", type: "text", group: "支払" },
      { name: "APPLICABLE_LAW", label: "適用される法令（空なら個人はフリーランス法・法人は取適法を仮に置く）", type: "text", group: "取引条件" },
      { name: "AI_POLICY", label: "生成AIの利用（空なら事前の承諾が必要）", type: "text", group: "取引条件" },
      { name: "INSPECTION_RULE", label: "検査（空なら受領日から10営業日以内）", type: "text", group: "取引条件" },
      { name: "RECEIPT_PLACE", label: "受領の場所（空なら発注者が指定する場所）", type: "text", group: "取引条件" },
      { name: "NOTICE_TERMS", label: "通知特約（外部ディレクターの扱い・連絡の CC など）", type: "textarea", group: "通知" },
      { name: "REVISION_COUNT_INCLUDED", label: "報酬に含む修正の回数（決まっているときだけ）", type: "number", group: "取引条件" },
      { name: "ORDER_KIND", label: "種別の表示（補充・変更。空なら未定の欄の有無で 暫定版／なし）", type: "text", group: "基本情報" }
    ]
  },
  {
    // r4（180）：初版の利用許諾料を報酬として払う発注（A-077）。確定額に仮計算の注記、明細の報酬名に
    // 「（仮計算。確定は特約第3項）」、利用許諾条件の表に対象の明細・非加算・個別契約・クレジット表記。
    // 147（r2）・176（r3）の SQL はそのまま残し、180 が置き換える。
    // r5（184）：初版の利用許諾料で払う行の支払方法と注記を「制作報酬（初版の利用許諾料の算定方法による）」に
    // （特約第1項の構造に合わせる。A-093）。180（r4）はそのまま残し、184 が置き換える。
    // r6（186）：仮計算の注記を「見込みの額。納品後に確定し、減額しない」に。消費税等の精算文書を検収書・計算書に（A-099）。
    no: "186", key: "purchase_order", label: "発注書",
    body: "templates/purchase_order_v3_body.html", css: "templates/purchase_order_v3_css.txt",
    mark: 'data-layout="po-v3-2026-10r6"', family: 'data-layout="po-v3',
    out: "186_po_layout_v3_r6.sql",
    // 約款は本文に書いてある（{{> terms_spot_2026}}）。
    termsPlaceholder: null,
    title: "発注書のひな形：1 ページ目を固定し、明細は 2 ページ目から（署名式・利用許諾条件つき）",
    intro: `--   これまでの発注書は明細の行数で承諾欄が 2 ページ目へ流れ、紙ごとに署名の
--   位置が変わっていた。1 ページ目を「宛先・発注概要・支払情報・受領確認
--   （承諾）」の行数が決まった表だけで組み、業務明細・手数料・経費・利用
--   許諾条件・特約・通知先は強制改ページの後（2 ページ目以降）に置く。
--
--   ・受領確認（承諾）：受注者の欄（名前・住所・法人で担当者の登録があるとき
--     だけ担当）と、承諾日（12pt が入る下線）・署名の欄。押印欄は無い（署名式）。
--   ・発注署名欄＝あり（SHOW_ORDER_SIGN_SECTION）のときは、同じ場所に
--     発注者・受注者の署名欄（署名日・署名）を出す（甲・乙の表記は使わない）。
--   ・Word に貼っても枠が再現できるよう、箱と署名の下線は表（セルの罫線）で組む。
--   ・成果物の帰属先が受注者の品目があれば「■ 利用許諾条件」の表（利用形態／
--     料率・額／MG・AG／期間／地域・言語）を出す。台帳に無ければ
--     「利用許諾の条件は別途定める」と 1 行で出す。値はアプリが
--     license_terms（A-048）として差す。`,
    checks: `       (strpos(v.html_source, '■ 受領確認（承諾）') > 0) AS 承諾欄,
       (strpos(v.html_source, 'sign-both') > 0) AS 両者署名欄,
       (strpos(v.html_source, '■ 利用許諾条件') > 0) AS 利用許諾条件,`
  },
  {
    // r4（181）：License Terms に対象の明細（Covers）・個別契約・Credit line、確定額の行に報酬名。
    // 148（r2）・177（r3）の SQL はそのまま残し、181 が置き換える。
    // r5（185）：provisional の行の Payment と注記を production fee に（A-093）。181（r4）はそのまま残す。
    // r6（187）：provisional の注記を A-099 に合わせる。
    no: "187", key: "intl_purchase_order", label: "海外版の発注書",
    body: "templates/intl_purchase_order_v3_body.html", css: "templates/intl_purchase_order_v3_css.txt",
    mark: 'data-layout="ipo-v3-2026-10r6"', family: 'data-layout="ipo-v3',
    out: "187_intl_po_layout_v3_r6.sql",
    // 約款の partial 名は現行版の本文から拾って差す（海外版の約款名はここでは決めない）。
    termsPlaceholder: "__TERMS_BLOCK__",
    termsFallback: "terms_spot_intl_2026",
    title: "海外版の発注書のひな形：国内版（147）と同じレイアウトに（Page 1 固定・署名式・License Terms）",
    intro: `--   国内版（147）と同じ考え方。1 ページ目を To/From・Order Summary・Payment・
--   Acceptance（または Signatures）の行数が決まった表だけで組み、Line Items・
--   Other Fees・Expenses・License Terms・Special Terms・Notices は改ページの後。
--
--   ・Acceptance：Contractor の欄（名前・住所・法人で担当者の登録があるときだけ
--     Attn）と Date（12pt が入る 44mm の下線）・Signature。押印欄は無い。
--   ・発注署名欄＝あり なら同じ場所に Purchaser / Contractor の署名欄。
--   ・金額は通貨コード付き（JPY 246,000 / USD 2,460.00）。日付は英語表記。
--   ・Bank Account は取引先の海外口座（A-051）から Bank・Branch・SWIFT/BIC・Country／
--     Beneficiary・Account No.・IBAN・Routing No.・Currency／Bank Address・Intermediary を
--     小さめの 2〜3 行で出す（空の項目は出さない）。手数料は remitting＝発注者・
--     receiving＝受注者。Withholding Tax は Applicable / Not applicable。
--     r2：r1 は銀行名しか出なかった（SWIFT などの差し込み先が無かった）。
--   ・約款（Standard Terms）の partial は現行版の本文にある {{> 名前}} を拾って
--     同じ名前で差す。現行版に無ければ約款は付けない。
--   ・CSS は全部を書く（現行版の head に頼らない）。`,
    checks: `       (strpos(v.html_source, '■ ACCEPTANCE') > 0) AS acceptance,
       (strpos(v.html_source, 'SWIFT/BIC: {{SWIFT_BIC}}') > 0) AS bank_details,
       (strpos(v.html_source, 'sign-both') > 0) AS signatures,
       (strpos(v.html_source, '■ LICENSE TERMS') > 0) AS license_terms,
       (strpos(v.html_source, '{{> ') > 0) AS terms_partial,`
  },
  {
    // r7（290）：発注台帳から出す海外向けの発注書（orders.intl。289）。値はアプリが ipo として差す（documents/intl-po-sheet.ts）。
    // 題に種別（PROVISIONAL／SUPPLEMENT／AMENDMENT）、当初の発注である旨、未定の事項（理由と予定期日）、確定・延長・変更の印、
    // 補充・変更の書面の 1 ページ目、補充は署名欄なし（交付の記録）。ipo が無い発注書（一括作成・文書作成の画面）は r6 と同じに出る。
    // 187（r6）の SQL と本文（intl_purchase_order_v3_body.html）はそのまま残し、290 が置き換える。
    no: "290", key: "intl_purchase_order", label: "海外版の発注書",
    body: "templates/intl_purchase_order_r7_body.html", css: "templates/intl_purchase_order_r7_css.txt",
    mark: 'data-layout="ipo-v3-2026-12r7"', family: 'data-layout="ipo-v3',
    out: "290_intl_po_layout_v3_r7.sql",
    // r7 はまだ直す（台帳の欄を足すなど）。目印があっても本文が違えば新しい版として入れ直す。
    refresh: true,
    versionComment: "r7（発注台帳から出す：種別・未定の事項・確定や変更の印・補充と変更の書面）",
    termsPlaceholder: "__TERMS_BLOCK__",
    termsFallback: "terms_spot_intl_2026",
    title: "海外版の発注書のひな形 r7：発注台帳から出せるようにする（未定の事項・補充と変更の書面を英文で）",
    intro: `--   発注台帳の海外向け（v3.orders.intl。289）から出す発注書。値はアプリが ipo として差す。
--   ・題に種別：PROVISIONAL（未定の事項がある当初の発注）／SUPPLEMENT · Rev. n（補充）／AMENDMENT · Rev. n（変更）。
--   ・当初の発注：未定の事項は明細の品目の下と「MATTERS TO BE DETERMINED」に、理由と予定期日つきで出す。
--     数量・単価が未定の品目の額は「To be determined」、確定額の小計は「+ amounts to be determined」。
--   ・補充・変更の書面：1 ページ目は ORDER SUMMARY・PAYMENT の代わりに、定めた事項・予定期日の延長・変更の内容
--     （変更前 → 変更後）・担当者の変更・なお未定の事項。補充は署名欄を置かず交付の記録、変更は受注者の承諾の署名。
--     約款は第 1 版にだけ付ける。
--   ・台帳の「検査」「受領の場所」「生成AIの利用」「報酬に含む修正の回数」は、入れたときだけ GENERAL CONDITIONS に出す
--     （空なら Standard Terms のとおり）。通知先の追加・通知特約は NOTICES に出す。
--   ・ipo が無い発注書（一括作成・文書作成の画面から作る海外発注書）は r6 と同じに出る。`,
    checks: `       (strpos(v.html_source, 'ACCEPTANCE OF AMENDMENT') > 0) AS acceptance,
       (strpos(v.html_source, 'ipo.revision') > 0) AS ledger_revision,
       (strpos(v.html_source, 'MATTERS TO BE DETERMINED') > 0) AS open_matters,
       (strpos(v.html_source, 'RECORD OF DELIVERY') > 0) AS supplement_delivery,
       (strpos(v.html_source, '{{> ') > 0) AS terms_partial,`
  },
  {
    // r2（189）：頭書きの契約種別を、今回検収する行の契約形式を重複なく並べたもの（請負／準委任）にする（A-118）。
    // r3（236）：明細の品目の下に「算定: 固定／定期払い／ロイヤリティ／時間積算 ＋ 根拠の行」を出す
    //            （役務提供完了通知書と同じ欄 calc_label・basis_text。documents/calc-basis.ts）。
    // r4（278）：遅延損害金の行（late_fees。支払期日に遅れた代金の遅延損害金。消費税・源泉徴収の対象外）と
    //            合計の「遅延損害金（対象外）」、備考の計算方法（documents/late-interest.ts）。236 の SQL はそのまま残す。
    // r5（280）：遅延損害金の行があるとき、備考に清算条項（記載の遅延損害金の支払で支払遅延に係る遅延損害金を清算）。278 の SQL はそのまま残す。
    no: "280", key: "inspection_certificate", label: "検収書",
    body: "templates/inspection_certificate_v2_body.html", css: "templates/inspection_certificate_v2_css.txt",
    mark: 'data-layout="ins-v2-2026-12r5"', family: 'data-layout="ins-v2',
    out: "280_inspection_layout_v2_r5.sql",
    termsPlaceholder: null,
    title: "検収書のひな形 v2 r5：遅延損害金の行・合計の欄と、備考の清算条項",
    intro: `--   役務提供完了通知書（169）と同じ考え方で検収書を組み直す。
--   宛先と当社を横に並べ、件名〜基本契約を「■ 検収概要」の表に、明細は 1 本の表（No.・品目・
--   発注番号・納品日・数量・単価・金額）、合計は表の下に右寄せの小さな欄（小計・消費税・実費・
--   お支払額・お支払予定日・振込先）。「支払条件・発注情報」「通知先」の表と、別表の変更履歴は出さない。
--
--   ・金額が当初から変わったとき（変更履歴があるとき）だけ「■ 変更内容の確認」の署名欄を出す（従来どおり）。
--   ・分納をまとめた検収書は「■ 支払済みの分（参考）」に前回までの行を出す。
--   ・差し込む名前は変えない（delivery_line_items・other_fees・expenses・taxableSubtotalExTaxStr …）。
--     項目の宣言（variables）も現行版のまま。
--   ・r3：明細の品目の下に「算定: 固定／定期払い／ロイヤリティ／時間積算」と根拠の行（単価 × 数量、
--     1回あたり × 全n回、料率と式、基本委託料・超過・控除）を出す。ひな形は契約の種類で決まり
--     （請負 → 検収書、準委任 → 役務提供完了通知書）、算定方式は行ごとの別の軸。
--   ・r4：遅延損害金の行（late_fees。元本 × 年率 × 遅れた日数 ÷ 365）と合計の「遅延損害金（対象外）」。
--     お支払額（grandTotalPayableStr）に含める。消費税・源泉徴収の対象外。277（条件の種類）を先に流す。`,
    checks: `       (strpos(v.html_source, '■ 検収概要') > 0) AS 検収概要,
       (strpos(v.html_source, '{{calc_label}}') > 0) AS 算定方式,
       (strpos(v.html_source, 'late_fees') > 0) AS 遅延損害金,
       (strpos(v.html_source, '■ 検収内容') > 0) AS 検収内容,
       (strpos(v.html_source, 'signature-section') > 0) AS 署名欄,`
  }
];

function build(t) {
  const body = readFileSync(join(root, t.body), "utf8").trimEnd();
  const css = readFileSync(join(root, t.css), "utf8").trimEnd();
  if (!body.includes(t.mark)) throw new Error(`${t.body} に目印 ${t.mark} がありません`);
  for (const [name, text] of [["本文", body], ["CSS", css]]) {
    if (text.includes("$q$")) throw new Error(`${name}に $q$ が含まれています（引用符と衝突）`);
  }
  if (t.termsPlaceholder && !body.includes(t.termsPlaceholder)) {
    throw new Error(`${t.body} に約款の差し込み位置 ${t.termsPlaceholder} がありません`);
  }
  const termsSql = t.termsPlaceholder ? `
  -- 約款の partial 名は現行版から拾う（{{> 名前}}）。無ければ、登録済みの既定の約款
  -- （${t.termsFallback}。150 などで登録）を使う。どちらも無ければ約款は付けない。
  terms_partial := COALESCE(
    substring(src from '\\{\\{>\\s*([A-Za-z0-9_]+)\\s*\\}\\}'),
    (SELECT p.template_key FROM v3.document_templates p
      WHERE p.template_key = '${t.termsFallback}' AND p.category = 'partial' AND p.is_active));
  IF terms_partial IS NULL THEN
    RAISE NOTICE '${t.no}: 現行版に約款の partial（{{> …}}）が無いので、約款は付けません';
    body_text := replace(body_text, '${t.termsPlaceholder}', '');
  ELSE
    body_text := replace(body_text, '${t.termsPlaceholder}',
      E'{{#unless HAS_BASE_CONTRACT}}\\n{{> ' || terms_partial || E'}}\\n{{/unless}}');
  END IF;` : "";

  return `-- =====================================================================
-- ${t.title}
--
${t.intro}
--
--   やり方は 120・137 と同じ。現行版の <head>（CSS）を残して </style> の前に
--   CSS を足し、<body>…</body> を丸ごと置き換えた新しい版を作って
--   current_version_id を差し替える。項目の宣言（variables）は現行版のまま。
${t.refresh ? `--   適用済み（本文に ${t.mark} がある）でも、組み直した本文が現行版と違えば新しい版として入れ直す
--   （r7 を直したら、このファイルを流し直すだけでよい）。同じなら何もしない。同じレイアウトの` : `--   適用済み（本文に ${t.mark} がある）なら何もしない。同じレイアウトの`}
--   古い改訂が入っていれば、${t.no} より前の版の head を下敷きにして
--   新しい改訂に置き換える（手で前の版に戻さなくてよい）。
--
--   実行: Cloud SQL Studio にそのまま貼る／ローカルは
--         docker compose run --rm ops sql /v3/${t.out}
--   戻すとき: UPDATE v3.document_templates SET current_version_id = <前の版id>
--            WHERE template_key = '${t.key}';（前の版id は NOTICE に出る）
--   注意: すでに決定した文書は決定時の版で描画される。直すなら訂正版を出す。
--   元の本文と CSS: infra/v3/${t.body} / ${t.css.replace("templates/", "")}
--   （このファイルは infra/v3/tools/make-po-layout-sql.mjs が組み立てる）
-- =====================================================================

BEGIN;

DO $do$
DECLARE
  src text;
${t.refresh ? "  cur_src text;\n" : ""}  head text;
  new_html text;
  body_text text;
  terms_partial text;
  tpl_id bigint;
  from_version bigint;
  from_no int;
  base_version bigint;
  base_no int;
  next_no int;
  new_id bigint;
  body_pos int;
  css_add constant text := $q$
${css}
$q$;
  new_body constant text := $q$${body}$q$;
BEGIN
${t.requiresPartial ? `  IF NOT EXISTS (SELECT 1 FROM v3.document_templates t
                  WHERE t.template_key = '${t.requiresPartial.key}' AND t.current_version_id IS NOT NULL) THEN
    RAISE EXCEPTION '部品 ${t.requiresPartial.key} がありません。先に infra/v3/${t.requiresPartial.sql} を流してください';
  END IF;
` : ""}  SELECT t.id, v.id, v.version_no, v.html_source INTO tpl_id, from_version, from_no, src
    FROM v3.document_templates t
    JOIN v3.document_template_versions v ON v.id = t.current_version_id
   WHERE t.template_key = '${t.key}';
  IF src IS NULL THEN
    RAISE EXCEPTION '${t.key} のひな形が見つかりません';
  END IF;
${t.refresh ? "  cur_src := src;\n" : `  IF strpos(src, '${t.mark}') > 0 THEN
    RAISE NOTICE '${t.no}: 適用済み（本文に ${t.mark} がある）。何もしません';
    RETURN;
  END IF;`}
  -- 同じレイアウトの古い改訂が入っていれば、${t.no} より前の版（元の head/CSS を
  -- 持つ版）を下敷きにして置き換える。手で前の版に戻す必要はない。
  IF strpos(src, '${t.family}') > 0 THEN
    SELECT v.id, v.version_no, v.html_source INTO base_version, base_no, src
      FROM v3.document_template_versions v
     WHERE v.template_id = tpl_id AND strpos(v.html_source, '${t.family}') = 0
     ORDER BY v.version_no DESC LIMIT 1;
    IF src IS NULL THEN
      RAISE EXCEPTION '${t.no} より前の版が見つかりません（146 で書き出した本文から作り直してください）';
    END IF;
    RAISE NOTICE '${t.no}: 古い改訂（版 %）を置き換える。head は版 % から', from_no, base_no;
  END IF;
  body_pos := strpos(src, '<body');
  IF body_pos = 0 THEN
    RAISE EXCEPTION '<body が見つかりません。146 で現行版を書き出して確かめてください';
  END IF;
  head := left(src, body_pos - 1);
  IF (length(head) - length(replace(head, '</style>', ''))) / length('</style>') <> 1 THEN
    RAISE EXCEPTION '</style> が <head> に 1 箇所ではありません。146 で現行版を確かめてください';
  END IF;
  body_text := new_body;${termsSql}
  new_html := replace(head, '</style>', css_add || E'\\n</style>') || body_text || E'\\n</html>\\n';
${t.refresh ? `  IF new_html = cur_src THEN
    RAISE NOTICE '${t.no}: 適用済み（現行版 % の本文と同じ）。何もしません', from_no;
    RETURN;
  END IF;
` : ""}
  SELECT COALESCE(max(version_no), 0) + 1 INTO next_no
    FROM v3.document_template_versions WHERE template_id = tpl_id;
  INSERT INTO v3.document_template_versions (template_id, version_no, html_source, variables, comment, created_by)
  SELECT tpl_id, next_no, new_html, ${t.addVariables ? `(SELECT COALESCE(v.variables, '[]'::jsonb) || COALESCE(jsonb_agg(n.x), '[]'::jsonb)
            FROM jsonb_array_elements($q$${JSON.stringify(t.addVariables)}$q$::jsonb) AS n(x)
           WHERE NOT EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(v.variables, '[]'::jsonb)) AS o(y)
                              WHERE o.y->>'name' = n.x->>'name'))` : 'v.variables'},
         format('${t.no}: ${t.versionComment ?? "1 ページ目固定・明細は 2 ページ目から・署名式・利用許諾条件"}（%s 版の項目を引き継ぎ）', from_no),
         'sql:${t.no}'
    FROM v3.document_template_versions v WHERE v.id = from_version
  RETURNING id INTO new_id;
  UPDATE v3.document_templates SET current_version_id = new_id WHERE id = tpl_id;
  RAISE NOTICE '${t.no}: ${t.key} 前の版 id=%（版 %）→ 新しい版 id=%（版 %）', from_version, from_no, new_id, next_no;
END
$do$;

COMMIT;

-- 確認：現行版に目印があり、承諾欄・署名欄・利用許諾条件・改ページが揃っていること
SELECT t.template_key AS ひな形, v.version_no AS 版, v.id AS 版id,
       (strpos(v.html_source, '${t.mark}') > 0) AS 新レイアウト,
       (strpos(v.html_source, 'class="page-break"') > 0) AS 改ページ,
${t.checks}
       (strpos(v.html_source, 'class="sign-box"') = 0) AS 押印欄なし,
       jsonb_array_length(COALESCE(v.variables, '[]'::jsonb)) AS 項目数
  FROM v3.document_templates t
  JOIN v3.document_template_versions v ON v.id = t.current_version_id
 WHERE t.template_key = '${t.key}';
`;
}

for (const t of TARGETS) {
  const sql = build(t);
  writeFileSync(join(root, t.out), sql);
  console.log(`infra/v3/${t.out} を書き出しました（${sql.split("\n").length} 行）`);
}
