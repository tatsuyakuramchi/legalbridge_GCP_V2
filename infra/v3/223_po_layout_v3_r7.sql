-- =====================================================================
-- 発注書のひな形 r7：明細を品目 × 欄で描き、共通の条件の帯・未定の欄・通知特約、署名欄は 1 ページ目の下端に固定
--
--   1 ページ目：当事者と担当者（住所は 2 行分の高さ、登録番号・代表者は次の行）→ 件名 →（暫定版）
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
--     NOTICE_TERMS・REVISION_COUNT_INCLUDED・ORDER_KIND）は項目の宣言に足す（無ければ既定で出る）。
--
--   やり方は 120・137 と同じ。現行版の <head>（CSS）を残して </style> の前に
--   CSS を足し、<body>…</body> を丸ごと置き換えた新しい版を作って
--   current_version_id を差し替える。項目の宣言（variables）は現行版のまま。
--   適用済み（本文に data-layout="po-v3-2026-12r7" がある）でも、組み直した本文が現行版と違えば新しい版として入れ直す
--   （r7 を直したら、このファイルを流し直すだけでよい）。同じなら何もしない。同じレイアウトの
--   古い改訂が入っていれば、223 より前の版の head を下敷きにして
--   新しい改訂に置き換える（手で前の版に戻さなくてよい）。
--
--   実行: Cloud SQL Studio にそのまま貼る／ローカルは
--         docker compose run --rm ops sql /v3/223_po_layout_v3_r7.sql
--   戻すとき: UPDATE v3.document_templates SET current_version_id = <前の版id>
--            WHERE template_key = 'purchase_order';（前の版id は NOTICE に出る）
--   注意: すでに決定した文書は決定時の版で描画される。直すなら訂正版を出す。
--   元の本文と CSS: infra/v3/templates/purchase_order_r7_body.html / purchase_order_r7_css.txt
--   （このファイルは infra/v3/tools/make-po-layout-sql.mjs が組み立てる）
-- =====================================================================

BEGIN;

DO $do$
DECLARE
  src text;
  cur_src text;
  head text;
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
  /* ---- r7: 1 ページ目は高さ固定の表（署名欄を下端に固定）、2 ページ目の明細は品目 × 欄 ----
     クラウドサインの入力枠を座標で置くので、1 ページ目の署名欄は内容の量で動かさない。
     Word に貼っても枠が再現できるよう、枠と罫線は表（セルの罫線）で組む。flex・grid・div の枠線は使わない。 */
  @page { size: A4; margin: 12mm 12mm 14mm; }
  body { color: #222; }
  p.section-mark { font-size: 10pt; font-weight: 700; letter-spacing: .04em; margin: 10px 0 4px; padding: 0 0 3px;
                   border: 0; border-bottom: 1px solid #bdbdbd; page-break-after: avoid; break-after: avoid-page; }
  p.section-mark.first { margin-top: 4px; }
  table.summary { width: 100%; border-collapse: collapse; }
  table.summary th, table.items th { background: #f4f4f2; border: 1px solid #d9d9d9; color: #333; font-weight: 600; text-align: left; }
  table.summary td, table.items td { border: 1px solid #d9d9d9; }
  table.summary.compact th, table.summary.compact td { padding: 4px 8px; font-size: 9pt; vertical-align: top; }
  table.items { width: 100%; border-collapse: collapse; margin-top: 2px; font-size: 9pt; }
  table.items th, table.items td { padding: 4px 6px; vertical-align: top; }
  .total-amount { font-size: 13pt; font-weight: 700; }
  .amount-note { font-size: 8pt; color: #555; }
  .page-break { page-break-before: always; break-before: page; }
  table.sheet-title { width: 100%; border-collapse: collapse; margin-bottom: 8px; }
  table.sheet-title td { border: 0; border-bottom: 1px solid #333; padding: 0 0 3px; vertical-align: bottom; }
  table.sheet-title td.t { font-size: 12pt; font-weight: 700; letter-spacing: 2px; }
  table.sheet-title td.doc-sub { font-size: 8.5pt; color: #555; }
  table.box { width: 100%; border-collapse: collapse; margin-top: 4px; }
  table.box td { border: 1px solid #d9d9d9; padding: 8px 10px; font-size: 9pt; }
  table.sign2 { width: 100%; border-collapse: collapse; margin-top: 4px; font-size: 9.5pt; page-break-inside: avoid; }
  table.sign2 th { background: #f4f4f2; border: 1px solid #d9d9d9; padding: 5px 8px; text-align: left; font-weight: 600; color: #333; }
  table.sign2 td { border: 1px solid #d9d9d9; padding: 8px 10px; vertical-align: top; }
  table.sign2 p { margin: 0; }
  table.sign2 p.who { font-weight: 700; font-size: 10.5pt; margin-bottom: 2px; }
  table.sign2 p.muted { font-size: 9pt; color: #555; }
  table.sign-lines { border-collapse: collapse; width: 100%; margin-top: 6px; }
  table.sign-lines td { border: 0; padding: 0; vertical-align: bottom; }
  table.sign-lines td.lbl { width: 14mm; font-size: 8.5pt; color: #555; padding: 0 0 2px; white-space: nowrap; }
  table.sign-lines td.ul { border-bottom: 1px solid #333; height: 7.5mm; font-size: 12pt; line-height: 1; padding: 0 4px 1px; }
  table.sign-lines td.ul.date { width: 44mm; }
  table.sign-lines td.ul.name { height: 9mm; }
  table.sign-lines td.pad { width: auto; }
  table.sign-lines tr + tr td { padding-top: 5px; }
  table.sign-lines tr + tr td.ul { padding-top: 0; }
  p.accept-note { font-size: 8.5pt; color: #555; margin: 4px 0 0; line-height: 1.5; }
  p.foot-note { font-size: 8pt; color: #777; margin: 4px 0 0; }
  table.items thead { display: table-header-group; }
  table.items tr, table.box { page-break-inside: avoid; break-inside: avoid-page; }

  /* 1 ページ目：印刷できる高さ（297 − 12 − 14 = 271mm）より低い固定の表。上の段は上詰め、下の段（署名欄）は下詰め。
     268mm では余裕が 1mm ほどしか無く、PDF を作る環境の字の高さの違いで、最後の 1 行（※ の注記）だけが
     次ページへ落ちることがあった。262mm にして署名欄を 6mm 上げ、下に余裕を持たせる（2026-12-03）。
     中身が多くて表が伸びる場合の上限（収まるかの判定）は 268mm のまま（documents/page-fit-core.ts）。 */
  table.r7-p1 { width: 100%; height: 262mm; border-collapse: collapse; page-break-inside: avoid; break-inside: avoid-page; }
  table.r7-p1 > tbody > tr > td, table.r7-p1 > tr > td { border: 0; padding: 0; }
  td.r7-top { vertical-align: top; }
  /* 詰めた 1 ページ目（2026-12-04）。中身が多くて 1 ページ目に収まらないときだけ、アプリが po7.compact を立てる
     （orders/service.ts）。上の段の行間・セルの上下の余白・段落の間だけを詰める。字の大きさと署名欄（下の段）は変えない
     （クラウドサインの入力枠の位置が動かないように）。 */
  table.r7-p1.r7-tight td.r7-top { line-height: 1.3; }
  table.r7-p1.r7-tight td.r7-top table th, table.r7-p1.r7-tight td.r7-top table td { padding-top: 2px !important; padding-bottom: 2px !important; }
  table.r7-p1.r7-tight td.r7-top p, table.r7-p1.r7-tight td.r7-top div { margin-top: 1px !important; margin-bottom: 1px !important; }
  table.r7-p1.r7-tight td.r7-top p.section-mark { margin: 5px 0 2px !important; padding-bottom: 1px; }
  table.r7-p1.r7-tight td.r7-top table { margin-top: 2px !important; margin-bottom: 2px !important; }
  td.r7-bottom { vertical-align: bottom; height: 1px; }

  table.r7-head { width: 100%; border-collapse: collapse; border-bottom: 2px solid #222; margin-bottom: 8px; }
  table.r7-head td { border: 0; padding: 0 0 4px; vertical-align: bottom; }
  table.r7-head td.t { font-size: 20pt; font-weight: 700; letter-spacing: .12em; }
  table.r7-head td.m { font-size: 8.5pt; color: #444; text-align: right; line-height: 1.5; }
  .r7-kind { display: inline-block; font-size: 9pt; font-weight: 700; letter-spacing: 0; border: 1.5px solid #222; padding: 1px 6px; margin-left: 8px; vertical-align: middle; }

  table.r7-party { width: 100%; border-collapse: collapse; }
  table.r7-party td { border: 0; padding: 0; vertical-align: top; width: 50%; }
  table.r7-party td.l { padding-right: 12px; }
  table.r7-party td.r { padding-left: 12px; border-left: 1px solid #cfcfcf; }
  .r7-lbl { font-size: 7.5pt; color: #666; }
  .r7-nm { font-size: 11.5pt; font-weight: 700; }
  .r7-sm { font-size: 8pt; color: #444; }
  .r7-tanto { margin-top: 4px; padding-top: 3px; border-top: 1px solid #d9d9d9; font-size: 8.5pt; line-height: 1.5; }
  /* 住所は 2 行分の高さを常に取る（長い住所で署名欄の位置が動かないように）。登録番号・代表者は次の行。 */
  .r7-addr { font-size: 8pt; color: #444; line-height: 1.45; height: 2.9em; overflow: hidden; }
  table.r7-notice { width: 100%; border-collapse: collapse; margin-top: 0; border: 1px solid #d9d9d9; font-size: 8.5pt; page-break-inside: avoid; break-inside: avoid-page; }
  table.r7-notice th { width: 20%; background: #f4f4f2; border-top: 1px solid #d9d9d9; padding: 3px 8px; text-align: left; font-weight: 600; }
  table.r7-notice td { border-top: 1px solid #d9d9d9; padding: 3px 8px; }
  p.r7-subject { font-size: 9pt; margin: 6px 0 0; }
  p.r7-subject strong { font-size: 10.5pt; }
  table.r7-decl { width: 100%; border-collapse: collapse; margin-top: 6px; }
  table.r7-decl td { border: 0; border-left: 3px solid #222; background: #f6f6f4; padding: 5px 8px; font-size: 8.5pt; }

  table.r7-band { width: 100%; border-collapse: collapse; margin-top: 0; border: 1px solid #d9d9d9; font-size: 9pt; }
  table.r7-band th { width: 24%; background: #f4f4f2; border: 1px solid #d9d9d9; padding: 4px 8px; text-align: left; font-weight: 600; vertical-align: top; }
  table.r7-band td { border: 1px solid #d9d9d9; padding: 4px 8px; vertical-align: top; }
  table.r7-kv th { width: 24%; }
  table.r7-pay tr.two td { height: 9mm; }

  table.r7-common { width: 100%; border-collapse: collapse; margin: 2px 0 4px; font-size: 8.5pt; }
  table.r7-common th { width: 16%; border: 1px dashed #aaa; border-right: 0; padding: 3px 7px; text-align: left; font-weight: 600; color: #444; background: #fff; }
  table.r7-common td { border: 1px dashed #aaa; border-left: 0; padding: 3px 7px; }
  table.r7-line { width: 100%; table-layout: fixed; border-collapse: collapse; margin-top: 5px; font-size: 8.5pt; page-break-inside: avoid; break-inside: avoid-page; }
  table.r7-line col.k { width: 14%; }
  table.r7-line col.v { width: 36%; }
  table.r7-line tr.lh td { background: #f1f1f1; border: 1px solid #cfcfcf; padding: 4px 7px; font-size: 9.5pt; }
  table.r7-line tr.lh td.amt { text-align: right; white-space: nowrap; }
  table.r7-line th { border: 0; border-left: 1px solid #cfcfcf; padding: 2px 7px; text-align: left; font-weight: 600; color: #555; white-space: nowrap; vertical-align: top; }
  table.r7-line td { border: 0; padding: 2px 7px; vertical-align: top; }
  table.r7-line tr:last-child th, table.r7-line tr:last-child td { border-bottom: 1px solid #cfcfcf; padding-bottom: 4px; }
  table.r7-line tr td:last-child { border-right: 1px solid #cfcfcf; }
  /* 仕様は複数行になる。明細の幅いっぱいの 1 行で、改行をそのまま出す。 */
  table.r7-line tr.spec th { border-top: 1px dotted #d9d9d9; padding-top: 4px; }
  table.r7-line tr.spec td { border-top: 1px dotted #d9d9d9; padding-top: 4px; line-height: 1.55; }
  table.r7-special td { border-top: 0; }
  /* 対価の型の札（単価×数量・定額定期・業績連動） */
  .r7-ptag { display: inline-block; font-size: 7pt; font-weight: 700; border: 1px solid #555; border-radius: 2px; padding: 0 3px; margin-right: 4px; vertical-align: 1px; white-space: nowrap; }
  /* 利用許諾条件のカード */
  table.r7-lic { width: 100%; table-layout: fixed; border-collapse: collapse; margin-top: 5px; border: 1px solid #d9d9d9; font-size: 8.5pt; page-break-inside: avoid; break-inside: avoid-page; }
  table.r7-lic col.k { width: 14%; }
  table.r7-lic col.v { width: 36%; }
  table.r7-lic tr.lh td { background: #f1f1f1; border-bottom: 1px solid #cfcfcf; padding: 4px 7px; font-size: 9pt; }
  table.r7-lic th { border: 0; padding: 2px 7px; text-align: left; font-weight: 600; color: #555; white-space: nowrap; vertical-align: top; }
  table.r7-lic td { border: 0; padding: 2px 7px; vertical-align: top; }
  p.r7-subtotal { text-align: right; font-size: 9.5pt; margin: 6px 0 0; }
  .r7-open { color: #9a3412; font-weight: 700; }
  .r7-why { color: #9a3412; font-size: 7.5pt; }
  .r7-old { color: #888; text-decoration: line-through; }
  .r7-mk { display: inline-block; font-size: 7pt; font-weight: 700; border-radius: 2px; padding: 0 3px; margin-left: 4px; vertical-align: 1px; white-space: nowrap; }
  .r7-mk-conf { background: #d5f5e1; color: #0b4d2a; }
  .r7-mk-ext { background: #fde7c8; color: #7a3a00; }
  .r7-mk-chg { background: #dbe7f7; color: #1e3f6b; }

/* 補充・変更の書面（1 ページ目の表） */
table.r7-rev { width: 100%; border-collapse: collapse; margin-top: 0; border: 1px solid #d9d9d9; font-size: 8.5pt; }
table.r7-rev tr.cols th { background: #f4f4f2; font-weight: 600; text-align: left; padding: 2px 6px; border-top: 1px solid #d9d9d9; }
table.r7-rev th { width: 22%; background: #f4f4f2; text-align: left; font-weight: 600; padding: 3px 6px; border-top: 1px solid #d9d9d9; vertical-align: top; }
table.r7-rev td { padding: 3px 6px; border-top: 1px solid #d9d9d9; vertical-align: top; }
table.r7-rev td.old { color: #666; text-decoration: line-through; }

/* 見出しはどの節も「■ 見出し」（p.section-mark）にそろえる。帯の注記は見出しの後ろに小さく。 */
p.section-mark span.sm-note { font-size: 8pt; font-weight: 400; letter-spacing: 0; color: #555; }

/* 見出しの番号（1. 2. …）。出る節は版の種別（暫定版・補充・変更）や中身で変わるので、番号は手で振らずに数える。
   1 ページ目から数え、別紙（明細）は 1 からに戻す。番号は描画のあとに文字として入れる（span.r7-no。Word に貼っても残る。
   documents/render.ts の bakeSectionNumbers）。CSS のカウンタはやめた。 */
p.section-mark span.r7-no { font-weight: 700; }
$q$;
  new_body constant text := $q$<body data-layout="po-v3-2026-12r7" data-r7-num="text">
{{!-- 発注書 r7（docs/v3-outsourcing-orders.md §6.1・§14）。
     1 ページ目：当事者と担当者 → 件名 →（暫定版）当初の発注である旨 → 発注の内容 → 共通の条件の帯 → 支払情報 → 署名欄（下端に固定）。
     2 ページ目：明細（品目 × 欄。値はアプリが po7 として組む）→ 内容が定められない事項の一覧 → 手数料・経費・利用許諾条件・特約・備考 → 約款。
     署名欄はクラウドサインの入力枠を座標で置くので、1 ページ目の下端から動かさない（1 ページ目は高さ固定の表で組む）。
     Word に貼っても枠が再現できるよう、枠と罫線は表で組む。 --}}
{{#*inline "r7field"}}{{#if tag}}<span class="r7-ptag">{{tag}}</span>{{/if}}{{#if open}}<span class="r7-open">未定</span><span class="r7-why">（{{open.reason}}／{{open.due}}まで{{#if open.hint}}。見込み {{open.hint}}{{/if}}）</span>{{else}}{{#if (eq mark "chg")}}<span class="r7-old">{{old}}</span> → {{/if}}<span style="white-space:pre-line;">{{value}}</span>{{/if}}{{#if mark}}<span class="r7-mk r7-mk-{{mark}}">{{mark_label}}</span>{{/if}}{{/inline}}

{{#*inline "r7revision"}}
{{!-- 補充・変更の書面の 1 ページ目（発注台帳。po7.revision は orders/ledger.ts の revisionPaper）。 --}}
{{#with po7.revision}}
{{#if (eq kind "change")}}
<p class="section-mark">変更の内容</p>
<table class="summary compact r7-kv">
  <tr><th>変更の区分</th><td>{{change_category}}</td></tr>
  <tr><th>変更の理由</th><td style="white-space:pre-line;">{{change_reason}}</td></tr>
  {{#if cost_text}}<tr><th>費用の扱い</th><td style="white-space:pre-line;">{{cost_text}}</td></tr>{{/if}}
</table>
{{#if changes.length}}
<p class="section-mark">変更する事項</p>
<table class="r7-rev" cellspacing="0" cellpadding="0">
  <tr class="cols"><th>品目</th><th>項目</th><th>変更前</th><th>変更後</th></tr>
  {{#each changes}}<tr><td>{{item}}</td><td>{{label}}</td><td class="old">{{old}}</td><td style="white-space:pre-line;">{{now}}</td></tr>{{/each}}
</table>
{{/if}}
{{#if added.length}}<p class="r7-sm">追加する品目：{{#each added}}{{this}}{{#unless @last}}、{{/unless}}{{/each}}（明細は次ページ）</p>{{/if}}
{{#if removed.length}}<p class="r7-sm">取りやめる品目：{{#each removed}}{{this}}{{#unless @last}}、{{/unless}}{{/each}}</p>{{/if}}
{{/if}}
{{#if (or (eq kind "supplement") contacts_changed)}}
<p class="section-mark">担当者（通知先）{{#if contacts_changed}}<span class="sm-note">　変更があります（本書面の交付の日から）</span>{{/if}}</p>
<table class="r7-rev" cellspacing="0" cellpadding="0">
  {{#each contacts}}<tr><th>{{label}}</th><td colspan="2">{{#if changed}}<span class="r7-old">{{#if before}}{{before}}{{else}}（なし）{{/if}}</span> → {{#if after}}{{after}}{{else}}（なし）{{/if}}<span class="r7-mk r7-mk-chg">変更</span>{{else}}{{after}}{{/if}}</td></tr>{{/each}}
</table>
{{/if}}
{{#if defined.length}}
<p class="section-mark">補充により定める事項</p>
<table class="r7-rev" cellspacing="0" cellpadding="0">
  <tr class="cols"><th>品目</th><th>項目</th><th>定める内容</th><th>確定の根拠</th></tr>
  {{#each defined}}<tr><td>{{item}}</td><td>{{label}}</td><td style="white-space:pre-line;">{{value}}</td><td>{{basis}}</td></tr>{{/each}}
</table>
{{/if}}
{{#if extended.length}}
<p class="section-mark">定める予定期日の変更（合意）</p>
<table class="r7-rev" cellspacing="0" cellpadding="0">
  <tr class="cols"><th>品目</th><th>項目</th><th>定める予定期日</th><th>理由</th></tr>
  {{#each extended}}<tr><td>{{item}}</td><td>{{label}}</td><td><span class="r7-old">{{formatDate from}}</span> → {{formatDate to}}</td><td>{{reason}}</td></tr>{{/each}}
</table>
{{/if}}
<p class="section-mark">内容が定められない事項{{#if (eq kind "supplement")}}（引き続き）{{/if}}</p>
<table class="r7-rev" cellspacing="0" cellpadding="0">
  {{#if still_open.length}}
  <tr class="cols"><th>品目</th><th>項目</th><th>定められない理由</th><th>定める予定期日</th></tr>
  {{#each still_open}}<tr><td>{{item}}</td><td>{{label}}</td><td>{{reason}}</td><td>{{formatDate due}}まで</td></tr>{{/each}}
  {{else}}<tr><td colspan="4">ありません（本書面により、内容が定められない事項はすべて定まりました）</td></tr>{{/if}}
</table>
{{/with}}
{{/inline}}

<table class="r7-p1{{#if po7.compact}} r7-tight{{/if}}" cellspacing="0" cellpadding="0">
<tr><td class="r7-top">

<!-- ===== ヘッダ ===== -->
<table class="r7-head" cellspacing="0" cellpadding="0">
  <tr>
    <td class="t">発注書{{#if po7.director}}<span class="r7-sm">（外部ディレクター業務）</span>{{/if}}{{#if po7.kind_label}}<span class="r7-kind">{{po7.kind_label}}</span>{{/if}}</td>
    <td class="m">発注番号: {{ORDER_NO}}{{#if isReissue}}{{#unless (eq showReissueBanner false)}}（元: {{BASE_DOC_NO}}）{{/unless}}{{/if}}<br>
      発注日: {{#if 発注日}}{{formatDate 発注日}}{{else}}{{#if order_date}}{{formatDate order_date}}{{else}}{{formatDate (or ORDER_DATE (concat ORDER_DATE_YEAR "-" ORDER_DATE_MONTH "-" ORDER_DATE_DAY))}}{{/if}}{{/if}}</td>
  </tr>
</table>

<!-- ===== 当事者と担当者（通知先） ===== -->
<table class="r7-party" cellspacing="0" cellpadding="0">
  <tr>
    <td class="l">
      <div class="r7-lbl">発注先（受注者）</div>
      <div class="r7-nm">{{VENDOR_NAME}}{{#if VENDOR_SUFFIX}}　{{VENDOR_SUFFIX}}{{else}}　御中{{/if}}</div>
      {{#if VENDOR_REPRESENTATIVE_SAMA}}<div class="r7-sm">{{VENDOR_REPRESENTATIVE_SAMA}}</div>{{/if}}
      <div class="r7-addr">{{VENDOR_ADDRESS}}</div>
      <div class="r7-sm">{{#if INVOICE_REGISTRATION_NUMBER}}登録番号 {{INVOICE_REGISTRATION_NUMBER}}{{else}}&nbsp;{{/if}}</div>
      <div class="r7-tanto">{{#if VENDOR_CONTACT_NAME}}担当：{{VENDOR_CONTACT_NAME}}<br>{{/if}}{{VENDOR_EMAIL}}{{#if VENDOR_CONTACT_PHONE}}　{{VENDOR_CONTACT_PHONE}}{{/if}}</div>
    </td>
    <td class="r">
      <div class="r7-lbl">発注者</div>
      <div class="r7-nm">{{PARTY_A_NAME}}</div>
      <div class="r7-addr">{{PARTY_A_ADDRESS}}</div>
      <div class="r7-sm">{{#if PARTY_A_REP}}{{PARTY_A_REP}}{{else}}&nbsp;{{/if}}</div>
      <div class="r7-tanto">担当：{{#if STAFF_DEPARTMENT}}{{STAFF_DEPARTMENT}}　{{/if}}{{STAFF_NAME}}<br>{{STAFF_EMAIL}}{{#if STAFF_PHONE}}　{{STAFF_PHONE}}{{/if}}</div>
    </td>
  </tr>
</table>

{{#if PROJECT_TITLE}}<p class="r7-subject">件名：<strong>{{PROJECT_TITLE}}</strong></p>{{/if}}
{{#if po7.revision}}<table class="r7-decl" cellspacing="0" cellpadding="0"><tr><td>{{#if po7.is_supplement}}本書面は、{{formatDate po7.revision.base_date}}付け発注書（発注番号 {{po7.revision.base_no}}）で内容が定められなかった事項等を<strong>補充</strong>して明示するもので、同発注書と<strong>一体</strong>として効力を有します。本書面に記載のない事項は、同発注書（その後の補充・変更を含みます）のとおりです。{{else}}本書面は、{{formatDate po7.revision.base_date}}付け発注書（発注番号 {{po7.revision.base_no}}）の内容を<strong>変更</strong>するもので、受注者の承諾により成立し、同発注書と<strong>一体</strong>として効力を有します。本書面に記載のない事項は、同発注書（その後の補充・変更を含みます）のとおりです。{{/if}}</td></tr></table>{{else}}{{#if po7.supersedes_text}}<table class="r7-decl" cellspacing="0" cellpadding="0"><tr><td>{{po7.supersedes_text}}</td></tr></table>{{/if}}{{#if po7.has_open}}<table class="r7-decl" cellspacing="0" cellpadding="0"><tr><td>本発注は、仕様の検討を含む業務の<strong>当初の発注</strong>です。本書面で「未定」とした事項（内容が定められない事項）は、記載の定める予定期日までに補充の書面で明示します。</td></tr></table>{{/if}}{{/if}}

{{#if po7.revision}}{{> r7revision}}{{else}}
<!-- ===== 発注の内容 ===== -->
<p class="section-mark">発注の内容</p>
<table class="summary compact r7-kv">
  <tr>
    <th>報酬（税抜）</th>
    <td>
      {{#if (gt grandTotalExTax 0)}}{{#if po7.has_amount_open}}<strong class="total-amount">{{po7.subtotal}}</strong><strong>　＋ 未定分</strong>{{else}}<strong class="total-amount">¥ {{formatCurrency grandTotalExTax}}</strong>{{/if}}
      {{#if po7.has_amount_open}}<div class="amount-note">確定した品目の額です。数量が未定の品目は明細の単価で算定します。{{#if other_fees_count}}その他手数料は別に加算します。{{/if}}</div>{{/if}}
      {{#if po7.reward_note}}<div class="amount-note">＋ {{po7.reward_note}}</div>{{/if}}
      {{else}}{{#if has_performance_incentive}}<strong>報酬はインセンティブ報酬による</strong><span class="amount-note">／ 計算方法は明細のとおり</span>{{else}}<strong>報酬は利用許諾料に含む</strong><span class="amount-note">／ 算定方法は明細記載の計算方法のとおり</span>{{/if}}{{/if}}
    </td>
  </tr>
  <tr>
    <th>明細</th>
    <td>業務 {{items_count}} 件{{#if other_fees_count}}・その他手数料 {{other_fees_count}} 件{{/if}}{{#if expenses_count}}・経費 {{expenses_count}} 件{{/if}}（次ページ）。品目ごとの契約形態・権利の帰属・対価の計算・数量・納期・仕様は明細のとおり{{#if po7.has_licenses}}（利用許諾条件は明細の下）{{/if}}{{#if po7.director}}。外部ディレクターの業務の範囲と取り決めは次ページ{{/if}}</td>
  </tr>
  {{#each po7.overall}}<tr>
    <th>{{label}}</th>
    <td>{{#if open}}<strong>未定</strong>（{{open.reason}}。{{formatDate open.due}}までに定める）{{else}}{{value}}{{/if}}</td>
  </tr>{{/each}}
</table>

<!-- ===== 共通の条件（全品目に適用する原則） ===== -->
<p class="section-mark">共通の条件<span class="sm-note">　明細で別に定めた品目を除き、全品目に適用</span></p>
<table class="r7-band" cellspacing="0" cellpadding="0">
  <tr><th>検査</th><td>{{po7.inspection_rule}}</td></tr>
  <tr><th>完成の条件</th><td><strong>請負</strong>：成果物を納品し、発注者の担当者が校了（確認）を通知した時に完成・受領（納期に発注者の管理下にあるものは、その日に受領）<br><strong>役務提供（準委任）</strong>：役務の提供を終えた時に受領</td></tr>
  <tr><th>支払方法</th><td>{{#each po7.pay_lines}}{{#if tag}}<span class="r7-ptag">{{tag}}</span>{{/if}}{{text}}<br>{{/each}}<span class="r7-sm">いずれも受注者の指定口座へ振込（振込手数料は{{#if TRANSFER_FEE_PAYER}}{{TRANSFER_FEE_PAYER}}{{else}}発注者{{/if}}負担）</span></td></tr>
  <tr><th>生成AIの利用</th><td>{{po7.ai_policy}}</td></tr>
  <tr><th>適用される法令</th><td>{{#if po7.applicable_law}}{{po7.applicable_law}}{{else}}—{{/if}}</td></tr>
</table>

<!-- ===== 支払情報（金融機関・名義は 2 行分の高さを確保） ===== -->
<p class="section-mark">支払情報</p>
<table class="summary compact r7-kv r7-pay">
  <tr class="two"><th>金融機関・支店</th><td>{{#if BANK_NAME}}{{BANK_NAME}}　{{BRANCH_NAME}}{{else}}<span style="white-space:pre-wrap;">{{BANK_INFO}}</span>{{/if}}</td></tr>
  <tr><th>口座</th><td>{{ACCOUNT_TYPE}}　{{ACCOUNT_NUMBER}}</td></tr>
  <tr class="two"><th>口座名義</th><td>{{ACCOUNT_HOLDER_KANA}}</td></tr>
  <tr><th>源泉徴収</th><td>{{#if WITHHOLDING_TAX}}{{WITHHOLDING_TAX}}{{else}}—{{/if}}</td></tr>
</table>
{{/if}}

</td></tr>
<tr><td class="r7-bottom">

{{#if po7.is_supplement}}
<!-- ===== 補充：受注者の承諾を要しない明示。署名欄は置かず、交付の記録を残す ===== -->
<p class="section-mark">交付の記録</p>
<table class="sign2 sign-accept" cellspacing="0" cellpadding="0">
  <tr><th style="width:40%;">交付先</th><th>交付の日・方法</th></tr>
  <tr>
    <td style="height:20mm;"><p class="who">{{VENDOR_NAME}}</p>{{#if VENDOR_CONTACT_NAME}}<p class="muted">担当: {{VENDOR_CONTACT_NAME}}</p>{{/if}}</td>
    <td style="height:20mm;">
      <table class="sign-lines" cellspacing="0" cellpadding="0">
        <tr><td class="lbl">交付日</td><td class="ul date"></td><td class="pad"></td></tr>
        <tr><td class="lbl">方法</td><td class="ul name" colspan="2">{{#if VENDOR_EMAIL}}電子メール（{{VENDOR_EMAIL}}）{{/if}}</td></tr>
      </table>
    </td>
  </tr>
</table>
<p class="accept-note">本書面は、補充の明示であり、受注者の承諾を要しません。本書面の内容に異議があるときは、受注者は約款第3条第3項により協議を求めることができます。</p>
{{else}}{{#if SHOW_ORDER_SIGN_SECTION}}
<!-- ===== 署名欄（発注者・受注者の両方が署名するとき） ===== -->
<p class="section-mark">署名欄</p>
<table class="sign2 sign-both" cellspacing="0" cellpadding="0">
  <tr><th style="width:50%;">発注者</th><th style="width:50%;">受注者</th></tr>
  <tr>
    <td style="height:30mm;">
      <p class="who">{{PARTY_A_NAME}}</p>
      <table class="sign-lines" cellspacing="0" cellpadding="0">
        <tr><td class="lbl">署名日</td><td class="ul date"></td><td class="pad"></td></tr>
        <tr><td class="lbl">署名</td><td class="ul name" colspan="2"></td></tr>
      </table>
    </td>
    <td style="height:30mm;">
      <p class="who">{{VENDOR_NAME}}</p>
      <table class="sign-lines" cellspacing="0" cellpadding="0">
        <tr><td class="lbl">署名日</td><td class="ul date"></td><td class="pad"></td></tr>
        <tr><td class="lbl">署名</td><td class="ul name" colspan="2"></td></tr>
      </table>
    </td>
  </tr>
</table>
{{else}}
<!-- ===== 発注内容の承諾：受注者だけが署名する ===== -->
<p class="section-mark">{{#if po7.is_change}}変更内容の承諾{{else}}発注内容の承諾{{/if}}</p>
<table class="sign2 sign-accept" cellspacing="0" cellpadding="0">
  <tr><th style="width:40%;">受注者</th><th>署名日・署名</th></tr>
  <tr>
    <td style="height:26mm;">
      <p class="who">{{VENDOR_NAME}}</p>
      {{#if (eq VENDOR_IS_CORPORATION "法人")}}{{#if VENDOR_CONTACT_NAME}}<p class="muted" style="margin-top:4px;">担当: {{VENDOR_CONTACT_NAME}}</p>{{/if}}{{/if}}
    </td>
    <td style="height:26mm;">
      <table class="sign-lines" cellspacing="0" cellpadding="0">
        <tr><td class="lbl">署名日</td><td class="ul date">{{#if VENDOR_ACCEPT_DATE}}{{formatDate VENDOR_ACCEPT_DATE}}{{/if}}</td><td class="pad"></td></tr>
        <tr><td class="lbl">署名</td><td class="ul name" colspan="2"></td></tr>
      </table>
      <p class="muted" style="margin-top:3px; font-size:8pt;">{{#if (eq VENDOR_IS_CORPORATION "法人")}}受注者の権限ある代表者または担当者が署名{{else}}受注者本人が署名{{/if}}</p>
    </td>
  </tr>
</table>
{{/if}}
<p class="accept-note">{{#if po7.is_change}}本変更は、受注者が本書面に署名した時に成立します。{{else}}{{#if HAS_BASE_CONTRACT}}本発注書は基本契約{{#if MASTER_CONTRACT_REF}}（{{MASTER_CONTRACT_REF}}）{{/if}}に基づき発行され、定めのない事項は当該基本契約の定めによります。{{else}}本契約は、受注者が本発注書に署名した時に成立し、別紙「業務委託基本契約約款（スポット契約用）」が適用されます。{{/if}}{{/if}}</p>
{{/if}}
<p class="foot-note">※ 業務明細{{#if po7.has_open}}・内容が定められない事項{{/if}}{{#if po7.has_notice_terms}}・通知特約{{/if}}{{#if SPECIAL_TERMS}}・特約{{/if}}{{#if po7.mail_rule}}・連絡の方法{{/if}}は次ページ。{{#unless po7.revision}}{{#unless HAS_BASE_CONTRACT}}約款は末尾に添付。{{/unless}}{{/unless}}</p>

</td></tr>
</table>

<!-- ===== 2 ページ目：明細 ===== -->
<p class="page-break r7-renum" style="page-break-before:always; margin:0; height:0;"></p>
<table class="sheet-title" cellspacing="0" cellpadding="0">
  <tr>
    <td class="t">発注書　別紙（明細）</td>
    <td class="doc-sub" style="text-align:right;">発注番号: {{ORDER_NO}}{{#if PROJECT_TITLE}}　／　件名: {{PROJECT_TITLE}}{{/if}}</td>
  </tr>
</table>

<p class="section-mark first">業務明細</p>
{{#if po7.lines}}
{{#if po7.common}}
<table class="r7-common" cellspacing="0" cellpadding="0">
  {{#each po7.common}}<tr><th>{{label}}</th><td>{{value}}<span class="r7-sm">（全品目に共通）</span></td></tr>{{/each}}
</table>
{{/if}}
{{#each po7.lines}}
<table class="r7-line" cellspacing="0" cellpadding="0"><colgroup><col class="k"><col class="v"><col class="k"><col class="v"></colgroup>
  <tr class="lh"><td colspan="3"><strong>{{no}}　{{name}}</strong></td><td class="amt">{{#if amount_open}}<span class="r7-open">{{amount}}</span>{{else}}{{amount}}{{/if}}</td></tr>
  {{#each rows}}
  <tr>
    <th>{{left.label}}</th><td>{{> r7field left}}</td>
    {{#if right}}<th>{{right.label}}</th><td>{{> r7field right}}</td>{{else}}<th></th><td></td>{{/if}}
  </tr>
  {{/each}}
  {{#if spec}}<tr class="spec"><th>{{spec.label}}</th><td colspan="3">{{> r7field spec}}</td></tr>{{/if}}
</table>
{{/each}}
<p class="r7-subtotal">{{po7.subtotal_label}}　<strong>{{po7.subtotal}}</strong>{{#if po7.has_amount_open}}<span class="r7-sm">　未定の品目は補充の書面で確定</span>{{/if}}</p>
{{else}}{{#if po7.revision}}
<p class="r7-sm">本書面で明細を補充・変更する品目はありません（1 ページ目の事項のとおり）。</p>
{{else}}
<table class="r7-line" cellspacing="0" cellpadding="0"><colgroup><col class="k"><col class="v"><col class="k"><col class="v"></colgroup>
  <tr class="lh"><td colspan="3"><strong>No.1　{{ITEM_NAME}}</strong></td><td class="amt">¥ {{formatCurrency grandTotalExTax}}</td></tr>
</table>
{{/if}}{{/if}}

{{#if po7.has_open}}
<p class="section-mark">内容が定められない事項（明細から集めた一覧）</p>
<table class="items">
  <thead><tr><th class="l">項目</th><th class="l">定められない理由</th><th class="l" style="width:22%;">定める予定期日</th></tr></thead>
  <tbody>
    {{#each po7.open_summary}}<tr><td class="l">{{items}}</td><td class="l">{{reason}}</td><td class="l">{{due}}</td></tr>{{/each}}
  </tbody>
</table>
{{/if}}

{{#if po7.director}}
<!-- ===== 外部ディレクターの業務（発注台帳の orders.kind = director） ===== -->
<p class="section-mark">外部ディレクターの業務</p>
<table class="r7-notice" cellspacing="0" cellpadding="0">
  {{#if po7.director.scope}}<tr><th>業務の範囲</th><td style="white-space:pre-line;">{{po7.director.scope}}</td></tr>{{/if}}
  {{#each po7.director.terms}}<tr><th>{{add @index 1}}</th><td>{{this}}</td></tr>{{/each}}
</table>
{{/if}}

{{#if po7.has_notice_terms}}
<!-- ===== 通知特約（通知先の追加、外部ディレクター・CC などの取り決め） ===== -->
<p class="section-mark">通知特約</p>
<table class="r7-notice" cellspacing="0" cellpadding="0">
  {{#each po7.notice_contacts}}<tr><th>{{label}}</th><td>{{name}}{{#if contact}}　{{contact}}{{/if}}</td></tr>{{/each}}
  {{#if po7.notice_note}}<tr><td colspan="2" style="white-space:pre-line;">{{po7.notice_note}}</td></tr>{{/if}}
</table>
{{/if}}

{{#if po7.mail_rule}}
<!-- ===== 連絡の方法（発注台帳から出す紙。件名に発注番号、CC に取り込みのアドレス） ===== -->
<p class="section-mark">連絡の方法</p>
<p class="r7-sm" style="margin:2px 0 6px;">{{po7.mail_rule}}</p>
{{/if}}

{{#if SPECIAL_TERMS}}
<!-- ===== 本件業務の特約（作成フォームで定型文を選ぶか、自由に書く） ===== -->
<p class="section-mark">本件業務の特約</p>
<table class="r7-notice r7-special" cellspacing="0" cellpadding="0">
  <tr><td style="white-space:pre-wrap;">{{SPECIAL_TERMS}}</td></tr>
</table>
{{/if}}

<p class="r7-sm" style="margin-top:6px;">修正と変更の扱いは約款第3条によります{{#if REVISION_COUNT_INCLUDED}}（本発注では、確定後の軽微な修正は品目ごとに{{REVISION_COUNT_INCLUDED}}回まで報酬に含みます）{{/if}}。</p>

<!-- ===== その他手数料 ===== -->
{{#if other_fees}}
{{#if (gt (length other_fees) 0)}}
<p class="section-mark">その他手数料（税抜・合計に加算）</p>
<table class="items">
  <thead>
    <tr>
      <th style="width:6mm;">No</th>
      <th class="l">項目名</th>
      <th class="right" style="width:30mm;">金額（税抜）</th>
      <th class="l">摘要</th>
    </tr>
  </thead>
  <tbody>
    {{#each other_fees}}
    <tr>
      <td class="center">{{or line_no (index1 @index)}}</td>
      <td class="l"><strong>{{fee_name}}</strong></td>
      <td class="right">{{formatYen amount}}</td>
      <td class="l">{{remarks}}</td>
    </tr>
    {{/each}}
    <tr>
      <td colspan="2" class="right"><strong>手数料 小計（税抜）</strong></td>
      <td class="right"><strong>¥ {{formatCurrency otherFeesTotal}}</strong></td>
      <td></td>
    </tr>
  </tbody>
</table>
{{/if}}
{{/if}}

<!-- ===== 経費 ===== -->
{{#if expenses}}
{{#if (gt (length expenses) 0)}}
<p class="section-mark">経費（交通費等／税込み額）</p>
<table class="items">
  <thead>
    <tr>
      <th style="width:6mm;">No</th>
      <th class="l">費目</th>
      <th class="center" style="width:24mm;">発生日</th>
      <th class="right" style="width:26mm;">金額（税込）</th>
      <th class="l">摘要</th>
    </tr>
  </thead>
  <tbody>
    {{#each expenses}}
    <tr>
      <td class="center">{{or line_no (index1 @index)}}</td>
      <td class="l"><strong>{{expense_name}}</strong>{{#if spec}}<div style="font-size:8pt;color:#666;">{{spec}}</div>{{/if}}</td>
      <td class="center">{{formatDate spent_date}}</td>
      <td class="right">{{formatYen amount_inc_tax}}</td>
      <td class="l">{{remarks}}</td>
    </tr>
    {{/each}}
    <tr>
      <td colspan="3" class="right"><strong>経費合計（税込）</strong></td>
      <td class="right"><strong>¥ {{formatCurrency expensesTotalIncTax}}</strong></td>
      <td></td>
    </tr>
  </tbody>
</table>
<p style="margin-top:4px; font-size:8.5pt; color:#555;">※ 経費は税込み額にて精算します。本発注書に記載の各項目の領収書原本またはそのコピーを添付してください。</p>
{{/if}}
{{/if}}

<!-- ===== 利用許諾条件（権利を受注者に留保する品目があるとき。許諾ごとのカード L-1, L-2 …） ===== -->
{{#if (or po7.has_licenses po7.license_missing)}}
<p class="section-mark">利用許諾条件（権利を受注者に留保する品目）</p>
{{#if po7.license_missing}}
<table class="box" cellspacing="0" cellpadding="0"><tr><td>利用許諾の条件は別途定める。</td></tr></table>
{{/if}}
{{#each po7.licenses}}
<table class="r7-lic" cellspacing="0" cellpadding="0"><colgroup><col class="k"><col class="v"><col class="k"><col class="v"></colgroup>
  <tr class="lh"><td colspan="4"><strong>{{no}}</strong>　{{usage}}{{#if covers}}　<span class="r7-sm">{{covers}}</span>{{/if}}{{#if contract}}　<span class="r7-sm">{{contract}}</span>{{/if}}</td></tr>
  <tr><th>地域・言語</th><td>{{scope}}</td><th>期間</th><td>{{term}}</td></tr>
  <tr><th>利用許諾料</th><td colspan="3">{{fee}}</td></tr>
  <tr><th>計算の契機と支払</th><td colspan="3"><span class="r7-ptag">{{trigger_label}}</span>{{calc}}</td></tr>
  <tr><th>前払・最低保証</th><td colspan="3">{{guarantee}}</td></tr>
  {{#if note}}<tr><th>備考</th><td colspan="3">{{note}}</td></tr>{{/if}}
  {{#if credit}}<tr><th>クレジット表記</th><td colspan="3">{{credit}}</td></tr>{{/if}}
</table>
{{/each}}
{{/if}}

<!-- ===== 備考 ===== -->
{{#if REMARKS}}
<p class="section-mark">備考</p>
<table class="box" cellspacing="0" cellpadding="0"><tr><td>
  {{#if REMARKS_FIXED}}<p style="white-space:pre-wrap; margin:0;">{{REMARKS_FIXED}}</p>{{/if}}
  {{#if REMARKS_FREE}}<p style="white-space:pre-wrap; margin:{{#if REMARKS_FIXED}}8px{{else}}0{{/if}} 0 0;">{{REMARKS_FREE}}</p>{{/if}}
  {{#unless (or REMARKS_FIXED REMARKS_FREE)}}<p style="white-space:pre-wrap; margin:0;">{{REMARKS}}</p>{{/unless}}
</td></tr></table>
{{/if}}

{{!-- 基本契約なしの場合は約款第2版（terms_spot_2026_r2。署名で成立・全15条）を別紙としてPDF末尾に添付。
     r6 までの発注書は第1版（terms_spot_2026）のまま（部品は描画のときの版が入るので、キーを分けている） --}}
{{#unless po7.revision}}{{#unless HAS_BASE_CONTRACT}}
{{> terms_spot_2026_r2}}
{{/unless}}{{/unless}}
</body>$q$;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM v3.document_templates t
                  WHERE t.template_key = 'terms_spot_2026_r2' AND t.current_version_id IS NOT NULL) THEN
    RAISE EXCEPTION '部品 terms_spot_2026_r2 がありません。先に infra/v3/225_terms_spot_2026_r2.sql を流してください';
  END IF;
  SELECT t.id, v.id, v.version_no, v.html_source INTO tpl_id, from_version, from_no, src
    FROM v3.document_templates t
    JOIN v3.document_template_versions v ON v.id = t.current_version_id
   WHERE t.template_key = 'purchase_order';
  IF src IS NULL THEN
    RAISE EXCEPTION 'purchase_order のひな形が見つかりません';
  END IF;
  cur_src := src;

  -- 同じレイアウトの古い改訂が入っていれば、223 より前の版（元の head/CSS を
  -- 持つ版）を下敷きにして置き換える。手で前の版に戻す必要はない。
  IF strpos(src, 'data-layout="po-v3') > 0 THEN
    SELECT v.id, v.version_no, v.html_source INTO base_version, base_no, src
      FROM v3.document_template_versions v
     WHERE v.template_id = tpl_id AND strpos(v.html_source, 'data-layout="po-v3') = 0
     ORDER BY v.version_no DESC LIMIT 1;
    IF src IS NULL THEN
      RAISE EXCEPTION '223 より前の版が見つかりません（146 で書き出した本文から作り直してください）';
    END IF;
    RAISE NOTICE '223: 古い改訂（版 %）を置き換える。head は版 % から', from_no, base_no;
  END IF;
  body_pos := strpos(src, '<body');
  IF body_pos = 0 THEN
    RAISE EXCEPTION '<body が見つかりません。146 で現行版を書き出して確かめてください';
  END IF;
  head := left(src, body_pos - 1);
  IF (length(head) - length(replace(head, '</style>', ''))) / length('</style>') <> 1 THEN
    RAISE EXCEPTION '</style> が <head> に 1 箇所ではありません。146 で現行版を確かめてください';
  END IF;
  body_text := new_body;
  new_html := replace(head, '</style>', css_add || E'\n</style>') || body_text || E'\n</html>\n';
  IF new_html = cur_src THEN
    RAISE NOTICE '223: 適用済み（現行版 % の本文と同じ）。何もしません', from_no;
    RETURN;
  END IF;

  SELECT COALESCE(max(version_no), 0) + 1 INTO next_no
    FROM v3.document_template_versions WHERE template_id = tpl_id;
  INSERT INTO v3.document_template_versions (template_id, version_no, html_source, variables, comment, created_by)
  SELECT tpl_id, next_no, new_html, (SELECT COALESCE(v.variables, '[]'::jsonb) || COALESCE(jsonb_agg(n.x), '[]'::jsonb)
            FROM jsonb_array_elements($q$[{"name":"PAYMENT_DAY","label":"支払日（受領月の翌月の何日。空なら個人は20日・法人は末日）","type":"text","group":"支払"},{"name":"APPLICABLE_LAW","label":"適用される法令（空なら個人はフリーランス法・法人は取適法を仮に置く）","type":"text","group":"取引条件"},{"name":"AI_POLICY","label":"生成AIの利用（空なら事前の承諾が必要）","type":"text","group":"取引条件"},{"name":"INSPECTION_RULE","label":"検査（空なら受領日から10営業日以内）","type":"text","group":"取引条件"},{"name":"RECEIPT_PLACE","label":"受領の場所（空なら発注者が指定する場所）","type":"text","group":"取引条件"},{"name":"NOTICE_TERMS","label":"通知特約（外部ディレクターの扱い・連絡の CC など）","type":"textarea","group":"通知"},{"name":"REVISION_COUNT_INCLUDED","label":"報酬に含む修正の回数（決まっているときだけ）","type":"number","group":"取引条件"},{"name":"ORDER_KIND","label":"種別の表示（補充・変更。空なら未定の欄の有無で 暫定版／なし）","type":"text","group":"基本情報"}]$q$::jsonb) AS n(x)
           WHERE NOT EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(v.variables, '[]'::jsonb)) AS o(y)
                              WHERE o.y->>'name' = n.x->>'name')),
         format('223: r7（品目 × 欄の明細・共通の条件の帯・未定の欄・通知特約・署名欄を下端に固定）（%s 版の項目を引き継ぎ）', from_no),
         'sql:223'
    FROM v3.document_template_versions v WHERE v.id = from_version
  RETURNING id INTO new_id;
  UPDATE v3.document_templates SET current_version_id = new_id WHERE id = tpl_id;
  RAISE NOTICE '223: purchase_order 前の版 id=%（版 %）→ 新しい版 id=%（版 %）', from_version, from_no, new_id, next_no;
END
$do$;

COMMIT;

-- 確認：現行版に目印があり、承諾欄・署名欄・利用許諾条件・改ページが揃っていること
SELECT t.template_key AS ひな形, v.version_no AS 版, v.id AS 版id,
       (strpos(v.html_source, 'data-layout="po-v3-2026-12r7"') > 0) AS 新レイアウト,
       (strpos(v.html_source, 'class="page-break"') > 0) AS 改ページ,
       (strpos(v.html_source, '■ 発注内容の承諾') > 0) AS 承諾欄,
       (strpos(v.html_source, 'r7-band') > 0) AS 共通の条件,
       (strpos(v.html_source, 'po7.lines') > 0) AS 品目x欄,
       (strpos(v.html_source, '通知特約') > 0) AS 通知特約,
       (strpos(v.html_source, 'class="sign-box"') = 0) AS 押印欄なし,
       jsonb_array_length(COALESCE(v.variables, '[]'::jsonb)) AS 項目数
  FROM v3.document_templates t
  JOIN v3.document_template_versions v ON v.id = t.current_version_id
 WHERE t.template_key = 'purchase_order';
