-- =====================================================================
-- 264 変更合意書（報酬額の変更。fee_amendment）の登録
--
--   検収・支払が済んだ定額の条件の報酬を、後から増やす／減らすときの書面（server/documents/fee-amendment.ts）。
--   ・上段が変更合意書（甲乙の署名欄・電子印影の枠）、下段が 増額 → 支払通知書（兼 仕入明細書）／減額 → 請求書。
--   ・減額は返還だけ。ほかの支払と相殺しない（取適法）。返還は入金待ち（payments.direction = in）として追う。
--   ・番号は原契約（発注書）の番号に枝番 -A1, -A2 …。原契約の番号が無ければ AMD の連番（ARC-AMD-年-連番）。
--   ・決定すると、条件の金額を変更後に直し（新しい版）、差額を「調整」の実績に立てて結び、増額は支払を起こす。
--   ・項目はコードが持つ（variables は空）。
--
--   本文は infra/v3/templates/fee_amendment.html（このファイルは infra/v3/tools/make-template-sql.mjs が組み立てる）。
--   何度流しても同じ（未登録なら登録、登録済みで本文が同じなら何もしない、本文が違えば新しい版）。
--
--   実行: Cloud SQL Studio にそのまま貼る／ローカルは
--         docker compose run --rm ops sql /v3/264_fee_amendment.sql
--   止めるとき: UPDATE v3.document_templates SET is_active = false WHERE template_key = 'fee_amendment';
-- =====================================================================

BEGIN;

DO $do$
DECLARE
  html constant text := $tpl$<!DOCTYPE html>
{{!-- 変更合意書（報酬額の変更）。支払済み・検収済みの条件の報酬を後から増減するときの書面。
     上段が変更合意書、下段が 増額 → 支払通知書（兼 仕入明細書）／ 減額 → 請求書（返還の請求）。
     減額は返還だけ（相殺しない。取適法）。番号は原契約（発注書）の番号に -A1, -A2 … を付ける。
     下段は 1 ページ目に収まらなければ、まとめて 2 ページ目へ送る（.lower の break-inside: avoid）。
     値はコードが組む（server/documents/fee-amendment.ts の feeAmendmentPatch）。本文は infra/v3/264 で登録。 --}}
<html lang="ja">
<head>
<meta charset="UTF-8">
<title>変更合意書</title>
<style>
  @page { size: A4; margin: 12mm 11mm; }
  body { font-family: "Noto Sans CJK JP", "Hiragino Sans", "Yu Gothic", "Meiryo", sans-serif; font-size: 9pt; line-height: 1.5; color: #222; margin: 0; padding: 16px; }
  table { border-collapse: collapse; }
  .mono { font-family: "IBM Plex Mono", Menlo, Consolas, monospace; }
  .num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
  .muted { color: #555; font-size: 8pt; }
  .meta { text-align: right; font-size: 8pt; }
  .title { text-align: center; margin: 2px 0 0; }
  .title h1 { font-size: 16pt; letter-spacing: .2em; margin: 0; display: inline; }
  .title .ken { font-size: 10pt; letter-spacing: .1em; color: #444; margin-left: 6px; }
  hr.rule { border: none; border-top: 1px solid #333; margin: 6px 0 8px; }
  .block-h { margin: 0 0 6px; }
  .block-h b { font-size: 11pt; letter-spacing: .15em; border-left: 4px solid #22385c; padding-left: 6px; }
  .block-h span { margin-left: 8px; }
  p.sec { font-size: 9pt; font-weight: 700; margin: 8px 0 3px; border-bottom: 1px solid #bdbdbd; padding-bottom: 1px; page-break-after: avoid; break-after: avoid; }
  p.sec span { font-weight: 400; }
  table.kv { width: 100%; font-size: 8.3pt; }
  table.kv th, table.kv td { border: 1px solid #d9d9d9; padding: 3px 7px; text-align: left; vertical-align: top; }
  table.kv th { background: #f4f4f2; font-weight: 600; white-space: nowrap; width: 13%; }
  table.items { width: 100%; font-size: 8.3pt; }
  table.items th, table.items td { border: 1px solid #d9d9d9; padding: 3px 6px; vertical-align: top; }
  table.items th { background: #f4f4f2; font-weight: 600; }
  table.items thead { display: table-header-group; }
  table.items tr, ol.terms li { page-break-inside: avoid; break-inside: avoid; }
  ol.terms { margin: 2px 0 0; padding-left: 1.6em; font-size: 8.5pt; }
  ol.terms li { margin: 1px 0; }
  .plus { color: #1b5e20; font-weight: 700; }
  .minus { color: #b71c1c; font-weight: 700; }
  table.sig { width: 100%; margin: 12px 0 6px; page-break-inside: avoid; break-inside: avoid; }
  table.sig td.side { width: 49%; vertical-align: top; padding: 0; }
  table.sig td.gap { width: 2%; }
  table.party-sig { width: 100%; font-size: 8.5pt; }
  table.party-sig td { padding: 5px 4px 3px; vertical-align: bottom; }
  table.party-sig td.who { width: 18px; font-size: 11pt; font-weight: 700; text-align: center; vertical-align: top; padding-top: 4px; color: #22385c; }
  table.party-sig td.k { width: 38px; font-size: 7.5pt; color: #666; letter-spacing: .08em; white-space: nowrap; }
  table.party-sig td.v { border-bottom: 1px solid #9a9a9a; }
  table.party-sig td.v.addr { font-size: 7.6pt; }
  table.party-sig td.seal { width: 66px; padding: 2px 0 0 8px; vertical-align: middle; }
  table.party-sig td.seal div { width: 58px; height: 58px; border: 1px dashed #b5b5b5; border-radius: 3px; color: #c4c4c4; font-size: 8pt; text-align: center; line-height: 58px; }
  .lower { page-break-inside: avoid; break-inside: avoid; }
  .cut { margin: 16px 0 14px; border-top: 1.5px dashed #888; text-align: center; height: 0; }
  .cut span { position: relative; top: -9px; background: #fff; padding: 0 10px; font-size: 7.5pt; color: #777; letter-spacing: .1em; }
  table.party { width: 100%; margin-bottom: 6px; }
  table.party td { vertical-align: top; padding: 0 10px 0 0; width: 50%; }
  table.party td + td { border-left: 1px solid #d9d9d9; padding-left: 10px; }
  .pname { font-size: 12pt; font-weight: 700; border-bottom: 1px solid #333; padding-bottom: 2px; margin-bottom: 3px; }
  table.big { width: 100%; border: 1.5px solid #333; margin: 6px 0; }
  table.big td { padding: 7px 12px; }
  table.big td.k { font-size: 9.5pt; font-weight: 700; }
  table.big td.v { font-size: 17pt; font-weight: 700; text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
  table.totals { margin-left: auto; font-size: 8.3pt; min-width: 300px; }
  table.totals td { padding: 2px 8px; }
  table.totals tr.t td { border-top: 2px solid #333; font-weight: 700; }
</style>
</head>
<body data-layout="fee-amendment-r1">

<div class="meta">文書番号 <b class="mono">{{DOC_NO}}</b>　／　発行日 {{formatDate documentDate}}</div>
<div class="title"><h1>変更合意書</h1><span class="ken">{{faKen}}</span></div>
<hr class="rule">

<div class="block-h"><b>変更合意書</b><span class="muted">{{faHeadNote}}</span></div>
<p style="margin:0 0 4px">{{faPartyAName}}（以下「甲」）と {{faPartyBName}}（以下「乙」）は、下記の原契約について、報酬額を次のとおり変更することに合意する。</p>
<table class="kv">
  <tr><th>原契約</th><td>{{{faOriginHtml}}}</td></tr>
  {{#if faSettledText}}<tr><th>検収・支払</th><td>{{faSettledText}}</td></tr>{{/if}}
</table>

<p class="sec">変更の内容 <span class="muted">（金額は税抜・{{faUnit}}）</span></p>
<table class="items">
  <colgroup><col style="width:24px"><col><col style="width:66px"><col style="width:66px"><col style="width:66px"><col style="width:27%"></colgroup>
  <thead>
    <tr><th>No.</th><th>品目・業務</th><th class="num">変更前</th><th class="num">変更後</th><th class="num">差額</th><th>理由</th></tr>
  </thead>
  <tbody>
    {{#each faLines}}
    <tr><td>{{no}}</td><td>{{name}}{{#if detail}}<div class="muted">{{detail}}</div>{{/if}}</td><td class="num">{{beforeStr}}</td><td class="num">{{afterStr}}</td><td class="num {{../faDiffClass}}">{{diffStr}}</td><td>{{reason}}</td></tr>
    {{/each}}
  </tbody>
</table>

<p class="sec">合意事項</p>
<ol class="terms">
  <li>原契約に定める上記業務の報酬額を、上記「変更後」の額に変更する。</li>
  {{#if faIsIncrease}}
  <li>甲は、差額に消費税を加えた額を、後記の支払通知書のとおり乙に支払う。</li>
  {{else}}
  <li>乙は、既に受領した報酬のうち差額に消費税を加えた額を、後記の請求書のとおり甲に返還する。</li>
  {{/if}}
  <li>本合意は {{formatDate faEffectiveOn}} から効力を生ずる。</li>
  <li>本合意に定めのない事項は原契約に従う。原契約と本合意が抵触するときは本合意が優先する。</li>
  {{#if faNote}}<li>{{faNote}}</li>{{/if}}
</ol>

<table class="sig"><tr>
  <td class="side"><table class="party-sig">
    <tr><td class="who" rowspan="{{faPartyARows}}">甲</td><td class="k">所在地</td><td class="v addr">{{faPartyAAddress}}</td><td class="seal" rowspan="{{faPartyARows}}"><div>印</div></td></tr>
    <tr><td class="k">名称</td><td class="v">{{faPartyAName}}</td></tr>
    {{#if faPartyARep}}<tr><td class="k">代表者</td><td class="v">{{faPartyARep}}</td></tr>{{/if}}
  </table></td>
  <td class="gap"></td>
  <td class="side"><table class="party-sig">
    <tr><td class="who" rowspan="{{faPartyBRows}}">乙</td><td class="k">{{faPartyBAddressLabel}}</td><td class="v addr">{{faPartyBAddress}}</td><td class="seal" rowspan="{{faPartyBRows}}"><div>印</div></td></tr>
    <tr><td class="k">{{faPartyBNameLabel}}</td><td class="v">{{faPartyBName}}</td></tr>
    {{#if faPartyBRep}}<tr><td class="k">代表者</td><td class="v">{{faPartyBRep}}</td></tr>{{/if}}
  </table></td>
</tr></table>
<div class="muted" style="margin-top:3px">本合意は電子署名により成立し、甲乙は各自その電磁的記録を保管する。</div>

<div class="lower">
<div class="cut"><span>ここから下は{{faLowerTitle}}</span></div>

<div class="block-h"><b>{{faLowerTitle}}</b><span class="muted">{{faLowerNote}}</span></div>
<table class="party"><tr>
  <td><div class="pname">{{faPartyBName}}　{{faHonorific}}</div>{{#if faIsIncrease}}<div class="muted">登録番号 {{#if INVOICE_REGISTRATION_NUMBER}}{{INVOICE_REGISTRATION_NUMBER}}{{else}}未登録{{/if}}</div>{{/if}}</td>
  <td><div style="font-weight:700">{{faPartyAName}}</div><div class="muted">{{faPartyAAddress}}{{#if COMPANY_INVOICE_NO}}<br>登録番号 {{COMPANY_INVOICE_NO}}{{/if}}{{#if STAFF_NAME}}<br>担当：{{#if STAFF_DEPARTMENT}}{{STAFF_DEPARTMENT}} {{/if}}{{STAFF_NAME}}{{#if STAFF_EMAIL}}（{{STAFF_EMAIL}}）{{/if}}{{/if}}</div></td>
</tr></table>
{{#if faIsIncrease}}
<p style="margin:0 0 2px">上記の変更合意に基づき、下記のとおりお支払いします。</p>
{{else}}
<p style="margin:0 0 2px">上記の変更合意に基づき、既にお支払いした報酬のうち下記の額の返還をご請求します。</p>
{{/if}}
<table class="big"><tr><td class="k">{{faAmountLabel}}</td><td class="v{{#unless faIsIncrease}} minus{{/unless}}">{{faTotalStr}}</td></tr></table>
<table class="items">
  <tr><th>品目・業務</th><th class="num">金額（税抜）</th><th class="num">税率</th></tr>
  <tr><td>{{faLowerItem}}</td><td class="num">{{faDiffAbsStr}}</td><td class="num">{{faTaxRateLabel}}</td></tr>
</table>
<table class="totals">
  <tr><td>小計（税抜）</td><td class="num">{{faDiffAbsStr}}{{faUnit}}</td></tr>
  <tr><td>消費税（{{faTaxRateLabel}}）</td><td class="num">{{faTaxStr}}{{faUnit}}</td></tr>
  <tr class="t"><td>{{faTotalLabel}}</td><td class="num">{{faTotalStr}}</td></tr>
</table>
<table class="kv" style="margin-top:6px">
  <tr><th>{{faDueLabel}}</th><td>{{#if faDueOn}}{{formatDate faDueOn}}{{else}}—{{/if}}</td><th>方法</th><td>{{faMethod}}</td></tr>
  <tr><th>振込先</th><td colspan="3">{{#if faBank}}{{faBank}}{{else}}—{{/if}}</td></tr>
</table>
{{#if faIsIncrease}}
<div class="muted" style="margin-top:4px">※ 実際のお振込額は、源泉徴収税を計算し控除した後の額です（源泉徴収の対象でない場合は上記の額のとおりです）。</div>
<div class="muted" style="margin-top:2px">本書は仕入明細書を兼ねます。記載内容をご確認のうえ、相違がある場合は受領後 5 営業日以内に上記担当までご連絡ください。ご連絡がない場合は、記載内容のとおり確認されたものとして取り扱います。</div>
{{else}}
<div class="muted" style="margin-top:4px">記載内容に相違がある場合は、受領後 5 営業日以内に上記担当までご連絡ください。</div>
{{/if}}
</div>

</body>
</html>
$tpl$;
  vars constant jsonb := '[]'::jsonb;
  tpl_id bigint;
  cur text;
  base_category text;
  next_no int;
  new_id bigint;
BEGIN
  SELECT category INTO base_category FROM v3.document_templates WHERE template_key = 'inspection_certificate';

  SELECT t.id, v.html_source INTO tpl_id, cur
    FROM v3.document_templates t
    LEFT JOIN v3.document_template_versions v ON v.id = t.current_version_id
   WHERE t.template_key = 'fee_amendment';
  IF tpl_id IS NULL THEN
    INSERT INTO v3.document_templates (template_key, label, category, number_prefix, is_active)
    VALUES ('fee_amendment', '変更合意書（報酬額の変更）', base_category, 'AMD', true)
    RETURNING id INTO tpl_id;
  ELSE
    UPDATE v3.document_templates SET number_prefix = COALESCE(number_prefix, 'AMD'), is_active = true WHERE id = tpl_id;
  END IF;
  IF cur IS NOT DISTINCT FROM html THEN
    RAISE NOTICE '264: 変更合意書（報酬額の変更）は登録済み（本文も同じ）。何もしません';
    RETURN;
  END IF;
  SELECT COALESCE(max(version_no), 0) + 1 INTO next_no
    FROM v3.document_template_versions WHERE template_id = tpl_id;
  INSERT INTO v3.document_template_versions (template_id, version_no, html_source, variables, comment, created_by)
  VALUES (tpl_id, next_no, html, vars, '264: 変更合意書（報酬額の変更）', 'sql:264')
  RETURNING id INTO new_id;
  UPDATE v3.document_templates SET current_version_id = new_id WHERE id = tpl_id;
  RAISE NOTICE '264: 変更合意書（報酬額の変更）を版 % として登録しました（版id %）', next_no, new_id;
END
$do$;

COMMIT;

-- 確認
SELECT t.template_key AS キー, t.label AS 名前, t.number_prefix AS 採番, t.is_active AS 有効,
       v.version_no AS 版, length(v.html_source) AS 本文の長さ,
       (strpos(v.html_source, 'data-layout="fee-amendment-r1') > 0) AS 目印
  FROM v3.document_templates t
  LEFT JOIN v3.document_template_versions v ON v.id = t.current_version_id
 WHERE t.template_key = 'fee_amendment';
