-- =====================================================================
-- 259 再許諾・他社販売（OEM）の通知書・承諾書（sublicense_notice・sublicense_consent）の登録
--
--   個別利用許諾条件書V5（r5）の 02「再許諾」「他社販売（OEM）」の行の手続きの書面。作品 › 権利とお金の流れ から作る。
--   ・sublicense_notice（通知書・SLN）… 事前承諾が不要の取引モデル。事前に通知し、別紙3 に記載したものとする。メールで送る
--   ・sublicense_consent（承諾書・SLC）… 事前承諾が要る取引モデル。末尾に許諾者の承諾欄。送るときの既定は CloudSign
--   本文は 2 つで共用（項目はコードが持つ。variables は空）。合意（契約）には繋がない。
--
--   本文は infra/v3/templates/sublicense_notice.html（このファイルは infra/v3/tools/make-template-sql.mjs が組み立てる）。
--   何度流しても同じ（未登録なら登録、登録済みで本文が同じなら何もしない、本文が違えば新しい版）。
--
--   実行: Cloud SQL Studio にそのまま貼る／ローカルは
--         docker compose run --rm ops sql /v3/259_sublicense_notice.sql
--   止めるとき: UPDATE v3.document_templates SET is_active = false WHERE template_key = 'sublicense_notice';
-- =====================================================================

BEGIN;

DO $do$
DECLARE
  html constant text := $tpl$<!-- sublicense_notice r1 -->
<!DOCTYPE html>
{{!-- 再許諾・他社販売（OEM）の通知書／承諾書。2 つのひな形（sublicense_notice・sublicense_consent）で共用する本文。
     個別利用許諾条件書V5（r5）の 02「再許諾」「他社販売（OEM）」の行の手続きの書面。
       通知書（isConsent = false）… 事前承諾が不要の取引モデル。事前に通知し、別紙3 に記載する。許諾者の署名欄なし
       承諾書（isConsent = true） … 事前承諾が要る取引モデル。末尾に許諾者の承諾欄（記名＋署名／押印）
     値は server/documents/sublicense-notice.ts（sublicenseNoticePatch）。登録は infra/v3/259。 --}}
<html lang="ja">
<head>
<meta charset="UTF-8">
<title>{{docTitle}} {{docNo}}</title>
<style>
  @page { size: A4; margin: 14mm 16mm 14mm; }
  body { font-family: "Noto Sans CJK JP", "Hiragino Sans", "Yu Gothic", "Meiryo", sans-serif; font-size: 9.5pt; line-height: 1.6; color: #222; margin: 0; }
  .meta { text-align: right; font-size: 8.5pt; margin-bottom: 8px; }
  .meta b { font-family: "IBM Plex Mono", Menlo, Consolas, monospace; font-weight: 500; }
  table { border-collapse: collapse; }
  table.party { width: 100%; margin-bottom: 14px; }
  table.party td { vertical-align: top; width: 50%; }
  .to-name { font-size: 12.5pt; font-weight: 700; border-bottom: 1px solid #333; padding-bottom: 2px; margin-bottom: 4px; display: inline-block; min-width: 70%; }
  .muted { font-size: 8.5pt; color: #555; white-space: pre-wrap; }
  .from { text-align: right; }
  .from-name { font-weight: 700; font-size: 10.5pt; }
  h1 { font-size: 16pt; text-align: center; letter-spacing: .2em; margin: 6px 0 12px; }
  p.lead { margin: 0 0 10px; }
  p.ki { text-align: center; margin: 8px 0; }
  table.items { width: 100%; font-size: 9pt; margin-bottom: 10px; }
  table.items th, table.items td { border: 1px solid #c9c9c9; padding: 5px 8px; vertical-align: top; text-align: left; }
  table.items th { background: #f4f4f2; width: 26%; font-weight: 600; white-space: nowrap; }
  table.items td { white-space: pre-wrap; }
  ol.notes { margin: 4px 0 12px; padding-left: 1.4em; font-size: 8.8pt; }
  ol.notes li { margin: 2px 0; }
  .end { text-align: right; margin: 6px 0 14px; }
  .consent { border: 1.5px solid #333; padding: 10px 14px; page-break-inside: avoid; }
  .consent h2 { font-size: 11pt; margin: 0 0 6px; letter-spacing: .1em; }
  .consent .row { display: flex; gap: 10mm; margin-top: 8px; align-items: flex-end; }
  .consent .lbl { font-size: 8.5pt; color: #555; }
  .consent .box { flex: 1; height: 18pt; border-bottom: 1px solid #333; }
  .consent .sign-box { flex: 1; height: 17mm; border: 1px solid #999; }
</style>
</head>
<body>
<div class="meta">文書番号 <b>{{docNo}}</b>　　{{formatDate docDate}}</div>

<table class="party">
  <tr>
    <td>
      <div class="to-name">{{licensorName}}　{{licensorHonorific}}</div>
      {{#if licensorRep}}<div class="muted">{{licensorRep}} 様</div>{{/if}}
      {{#if licensorAddress}}<div class="muted">{{licensorAddress}}</div>{{/if}}
    </td>
    <td class="from">
      <div class="from-name">{{licenseeName}}</div>
      {{#if licenseeAddress}}<div class="muted">{{licenseeAddress}}</div>{{/if}}
      {{#if licenseeRep}}<div class="muted">{{licenseeRep}}</div>{{/if}}
      {{#if licenseeContact}}<div class="muted">担当：{{licenseeContact}}</div>{{/if}}
    </td>
  </tr>
</table>

<h1>{{docTitle}}</h1>

{{#if isConsent}}
<p class="lead">当社は、{{licensorName}}（以下「許諾者」という。）との間の{{#if contractTitle}}{{contractTitle}}{{else}}個別利用許諾条件書{{/if}}{{#if contractNo}}（{{contractNo}}）{{/if}}（以下「本条件書」という。）の定めに基づき、下記のとおり{{subject}}を行いたく、許諾者の事前の書面による承諾をお願いいたします。ご承諾いただける場合は、末尾の承諾欄にご署名又はご記名押印のうえ、{{#if replyBy}}{{formatDate replyBy}}までに{{/if}}ご返送くださいますようお願いいたします。</p>
{{else}}
<p class="lead">当社は、{{licensorName}}（以下「許諾者」という。）との間の{{#if contractTitle}}{{contractTitle}}{{else}}個別利用許諾条件書{{/if}}{{#if contractNo}}（{{contractNo}}）{{/if}}（以下「本条件書」という。）の定めに基づき、下記のとおり{{subject}}について事前にお知らせいたします。</p>
{{/if}}

<p class="ki">記</p>
<table class="items">
  <tr><th>対象契約</th><td>{{#if contractTitle}}{{contractTitle}}{{/if}}{{#if contractNo}}{{#if contractTitle}}（{{/if}}{{contractNo}}{{#if contractTitle}}）{{/if}}{{/if}}</td></tr>
  <tr><th>対象製品・対象著作物</th><td>{{productName}}</td></tr>
  <tr><th>取引モデル</th><td>{{model}}</td></tr>
  <tr><th>{{partnerLabel}}</th><td>{{partnerName}}{{#if partnerAddress}}
{{partnerAddress}}{{/if}}</td></tr>
  {{#if isOem}}<tr><th>販売名義・ブランド</th><td>{{#if brand}}{{brand}}{{else}}{{partnerName}}{{/if}}</td></tr>{{/if}}
  <tr><th>地域</th><td>{{region}}</td></tr>
  <tr><th>言語</th><td>{{language}}</td></tr>
  {{#if rateText}}<tr><th>料率</th><td>{{rateText}}（本条件書に基づき当社が許諾者に支払う許諾料の料率）</td></tr>{{/if}}
  <tr><th>開始日（予定）</th><td>{{#if startOn}}{{formatDate startOn}}{{else}}未定（決まり次第お知らせします）{{/if}}</td></tr>
  {{#if detail}}<tr><th>内容</th><td>{{detail}}</td></tr>{{/if}}
  {{#if remarks}}<tr><th>備考</th><td>{{remarks}}</td></tr>{{/if}}
</table>

<ol class="notes">
  {{#if isConsent}}
  <li>許諾者が本書により承諾したときは、上記の{{partnerLabel}}は、本条件書の別紙3「再許諾先一覧」に記載されたものとします。</li>
  {{else}}
  <li>本書の到達をもって、上記の{{partnerLabel}}は、本条件書の別紙3「再許諾先一覧」に記載されたものとします。</li>
  {{/if}}
  <li>{{partnerLabel}}による利用の範囲、許諾料の算定及び支払、監修、表示その他の条件は、本条件書及び基本契約の定めによります。当社は、{{partnerLabel}}にこれらの定めを遵守させます。</li>
  {{#if isConsent}}{{else}}<li>本書の内容についてご意見がある場合は、本書の到達後 10 営業日以内に上記の当社担当までご連絡ください。</li>{{/if}}
</ol>
<div class="end">以上</div>

{{#if isConsent}}
<div class="consent">
  <h2>承　諾</h2>
  <div>許諾者は、本書記載の{{subject}}を承諾します。</div>
  <div class="row"><span class="lbl">承諾日</span><span class="box"></span></div>
  <div class="row"><span class="lbl">許諾者</span><span>{{licensorName}}{{#if licensorRep}}　{{licensorRep}}{{/if}}</span></div>
  <div class="row"><span class="lbl">署名又は記名押印</span><span class="sign-box"></span></div>
</div>
{{/if}}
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
  SELECT category INTO base_category FROM v3.document_templates WHERE template_key = 'individual_license_terms_v4';

  SELECT t.id, v.html_source INTO tpl_id, cur
    FROM v3.document_templates t
    LEFT JOIN v3.document_template_versions v ON v.id = t.current_version_id
   WHERE t.template_key = 'sublicense_notice';
  IF tpl_id IS NULL THEN
    INSERT INTO v3.document_templates (template_key, label, category, number_prefix, is_active)
    VALUES ('sublicense_notice', '再許諾・他社販売の通知書', base_category, 'SLN', true)
    RETURNING id INTO tpl_id;
  ELSE
    UPDATE v3.document_templates SET number_prefix = COALESCE(number_prefix, 'SLN'), is_active = true WHERE id = tpl_id;
  END IF;
  IF cur IS NOT DISTINCT FROM html THEN
    RAISE NOTICE '259: 再許諾・他社販売の通知書は登録済み（本文も同じ）。何もしません';
    RETURN;
  END IF;
  SELECT COALESCE(max(version_no), 0) + 1 INTO next_no
    FROM v3.document_template_versions WHERE template_id = tpl_id;
  INSERT INTO v3.document_template_versions (template_id, version_no, html_source, variables, comment, created_by)
  VALUES (tpl_id, next_no, html, vars, '259: 再許諾・他社販売の通知書', 'sql:259')
  RETURNING id INTO new_id;
  UPDATE v3.document_templates SET current_version_id = new_id WHERE id = tpl_id;
  RAISE NOTICE '259: 再許諾・他社販売の通知書を版 % として登録しました（版id %）', next_no, new_id;
END
$do$;

COMMIT;

-- 確認
SELECT t.template_key AS キー, t.label AS 名前, t.number_prefix AS 採番, t.is_active AS 有効,
       v.version_no AS 版, length(v.html_source) AS 本文の長さ,
       (strpos(v.html_source, '<!-- sublicense_notice r1 -->') > 0) AS 目印
  FROM v3.document_templates t
  LEFT JOIN v3.document_template_versions v ON v.id = t.current_version_id
 WHERE t.template_key = 'sublicense_notice';

-- =====================================================================
-- 259 再許諾・他社販売（OEM）の通知書・承諾書（sublicense_notice・sublicense_consent）の登録
--

--
--   本文は infra/v3/templates/sublicense_notice.html（このファイルは infra/v3/tools/make-template-sql.mjs が組み立てる）。
--   何度流しても同じ（未登録なら登録、登録済みで本文が同じなら何もしない、本文が違えば新しい版）。
--
--   実行: Cloud SQL Studio にそのまま貼る／ローカルは
--         docker compose run --rm ops sql /v3/259_sublicense_notice.sql
--   止めるとき: UPDATE v3.document_templates SET is_active = false WHERE template_key = 'sublicense_consent';
-- =====================================================================

BEGIN;

DO $do$
DECLARE
  html constant text := $tpl$<!-- sublicense_notice r1 -->
<!DOCTYPE html>
{{!-- 再許諾・他社販売（OEM）の通知書／承諾書。2 つのひな形（sublicense_notice・sublicense_consent）で共用する本文。
     個別利用許諾条件書V5（r5）の 02「再許諾」「他社販売（OEM）」の行の手続きの書面。
       通知書（isConsent = false）… 事前承諾が不要の取引モデル。事前に通知し、別紙3 に記載する。許諾者の署名欄なし
       承諾書（isConsent = true） … 事前承諾が要る取引モデル。末尾に許諾者の承諾欄（記名＋署名／押印）
     値は server/documents/sublicense-notice.ts（sublicenseNoticePatch）。登録は infra/v3/259。 --}}
<html lang="ja">
<head>
<meta charset="UTF-8">
<title>{{docTitle}} {{docNo}}</title>
<style>
  @page { size: A4; margin: 14mm 16mm 14mm; }
  body { font-family: "Noto Sans CJK JP", "Hiragino Sans", "Yu Gothic", "Meiryo", sans-serif; font-size: 9.5pt; line-height: 1.6; color: #222; margin: 0; }
  .meta { text-align: right; font-size: 8.5pt; margin-bottom: 8px; }
  .meta b { font-family: "IBM Plex Mono", Menlo, Consolas, monospace; font-weight: 500; }
  table { border-collapse: collapse; }
  table.party { width: 100%; margin-bottom: 14px; }
  table.party td { vertical-align: top; width: 50%; }
  .to-name { font-size: 12.5pt; font-weight: 700; border-bottom: 1px solid #333; padding-bottom: 2px; margin-bottom: 4px; display: inline-block; min-width: 70%; }
  .muted { font-size: 8.5pt; color: #555; white-space: pre-wrap; }
  .from { text-align: right; }
  .from-name { font-weight: 700; font-size: 10.5pt; }
  h1 { font-size: 16pt; text-align: center; letter-spacing: .2em; margin: 6px 0 12px; }
  p.lead { margin: 0 0 10px; }
  p.ki { text-align: center; margin: 8px 0; }
  table.items { width: 100%; font-size: 9pt; margin-bottom: 10px; }
  table.items th, table.items td { border: 1px solid #c9c9c9; padding: 5px 8px; vertical-align: top; text-align: left; }
  table.items th { background: #f4f4f2; width: 26%; font-weight: 600; white-space: nowrap; }
  table.items td { white-space: pre-wrap; }
  ol.notes { margin: 4px 0 12px; padding-left: 1.4em; font-size: 8.8pt; }
  ol.notes li { margin: 2px 0; }
  .end { text-align: right; margin: 6px 0 14px; }
  .consent { border: 1.5px solid #333; padding: 10px 14px; page-break-inside: avoid; }
  .consent h2 { font-size: 11pt; margin: 0 0 6px; letter-spacing: .1em; }
  .consent .row { display: flex; gap: 10mm; margin-top: 8px; align-items: flex-end; }
  .consent .lbl { font-size: 8.5pt; color: #555; }
  .consent .box { flex: 1; height: 18pt; border-bottom: 1px solid #333; }
  .consent .sign-box { flex: 1; height: 17mm; border: 1px solid #999; }
</style>
</head>
<body>
<div class="meta">文書番号 <b>{{docNo}}</b>　　{{formatDate docDate}}</div>

<table class="party">
  <tr>
    <td>
      <div class="to-name">{{licensorName}}　{{licensorHonorific}}</div>
      {{#if licensorRep}}<div class="muted">{{licensorRep}} 様</div>{{/if}}
      {{#if licensorAddress}}<div class="muted">{{licensorAddress}}</div>{{/if}}
    </td>
    <td class="from">
      <div class="from-name">{{licenseeName}}</div>
      {{#if licenseeAddress}}<div class="muted">{{licenseeAddress}}</div>{{/if}}
      {{#if licenseeRep}}<div class="muted">{{licenseeRep}}</div>{{/if}}
      {{#if licenseeContact}}<div class="muted">担当：{{licenseeContact}}</div>{{/if}}
    </td>
  </tr>
</table>

<h1>{{docTitle}}</h1>

{{#if isConsent}}
<p class="lead">当社は、{{licensorName}}（以下「許諾者」という。）との間の{{#if contractTitle}}{{contractTitle}}{{else}}個別利用許諾条件書{{/if}}{{#if contractNo}}（{{contractNo}}）{{/if}}（以下「本条件書」という。）の定めに基づき、下記のとおり{{subject}}を行いたく、許諾者の事前の書面による承諾をお願いいたします。ご承諾いただける場合は、末尾の承諾欄にご署名又はご記名押印のうえ、{{#if replyBy}}{{formatDate replyBy}}までに{{/if}}ご返送くださいますようお願いいたします。</p>
{{else}}
<p class="lead">当社は、{{licensorName}}（以下「許諾者」という。）との間の{{#if contractTitle}}{{contractTitle}}{{else}}個別利用許諾条件書{{/if}}{{#if contractNo}}（{{contractNo}}）{{/if}}（以下「本条件書」という。）の定めに基づき、下記のとおり{{subject}}について事前にお知らせいたします。</p>
{{/if}}

<p class="ki">記</p>
<table class="items">
  <tr><th>対象契約</th><td>{{#if contractTitle}}{{contractTitle}}{{/if}}{{#if contractNo}}{{#if contractTitle}}（{{/if}}{{contractNo}}{{#if contractTitle}}）{{/if}}{{/if}}</td></tr>
  <tr><th>対象製品・対象著作物</th><td>{{productName}}</td></tr>
  <tr><th>取引モデル</th><td>{{model}}</td></tr>
  <tr><th>{{partnerLabel}}</th><td>{{partnerName}}{{#if partnerAddress}}
{{partnerAddress}}{{/if}}</td></tr>
  {{#if isOem}}<tr><th>販売名義・ブランド</th><td>{{#if brand}}{{brand}}{{else}}{{partnerName}}{{/if}}</td></tr>{{/if}}
  <tr><th>地域</th><td>{{region}}</td></tr>
  <tr><th>言語</th><td>{{language}}</td></tr>
  {{#if rateText}}<tr><th>料率</th><td>{{rateText}}（本条件書に基づき当社が許諾者に支払う許諾料の料率）</td></tr>{{/if}}
  <tr><th>開始日（予定）</th><td>{{#if startOn}}{{formatDate startOn}}{{else}}未定（決まり次第お知らせします）{{/if}}</td></tr>
  {{#if detail}}<tr><th>内容</th><td>{{detail}}</td></tr>{{/if}}
  {{#if remarks}}<tr><th>備考</th><td>{{remarks}}</td></tr>{{/if}}
</table>

<ol class="notes">
  {{#if isConsent}}
  <li>許諾者が本書により承諾したときは、上記の{{partnerLabel}}は、本条件書の別紙3「再許諾先一覧」に記載されたものとします。</li>
  {{else}}
  <li>本書の到達をもって、上記の{{partnerLabel}}は、本条件書の別紙3「再許諾先一覧」に記載されたものとします。</li>
  {{/if}}
  <li>{{partnerLabel}}による利用の範囲、許諾料の算定及び支払、監修、表示その他の条件は、本条件書及び基本契約の定めによります。当社は、{{partnerLabel}}にこれらの定めを遵守させます。</li>
  {{#if isConsent}}{{else}}<li>本書の内容についてご意見がある場合は、本書の到達後 10 営業日以内に上記の当社担当までご連絡ください。</li>{{/if}}
</ol>
<div class="end">以上</div>

{{#if isConsent}}
<div class="consent">
  <h2>承　諾</h2>
  <div>許諾者は、本書記載の{{subject}}を承諾します。</div>
  <div class="row"><span class="lbl">承諾日</span><span class="box"></span></div>
  <div class="row"><span class="lbl">許諾者</span><span>{{licensorName}}{{#if licensorRep}}　{{licensorRep}}{{/if}}</span></div>
  <div class="row"><span class="lbl">署名又は記名押印</span><span class="sign-box"></span></div>
</div>
{{/if}}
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
  SELECT category INTO base_category FROM v3.document_templates WHERE template_key = 'individual_license_terms_v4';

  SELECT t.id, v.html_source INTO tpl_id, cur
    FROM v3.document_templates t
    LEFT JOIN v3.document_template_versions v ON v.id = t.current_version_id
   WHERE t.template_key = 'sublicense_consent';
  IF tpl_id IS NULL THEN
    INSERT INTO v3.document_templates (template_key, label, category, number_prefix, is_active)
    VALUES ('sublicense_consent', '再許諾・他社販売の承諾書', base_category, 'SLC', true)
    RETURNING id INTO tpl_id;
  ELSE
    UPDATE v3.document_templates SET number_prefix = COALESCE(number_prefix, 'SLC'), is_active = true WHERE id = tpl_id;
  END IF;
  IF cur IS NOT DISTINCT FROM html THEN
    RAISE NOTICE '259: 再許諾・他社販売の承諾書は登録済み（本文も同じ）。何もしません';
    RETURN;
  END IF;
  SELECT COALESCE(max(version_no), 0) + 1 INTO next_no
    FROM v3.document_template_versions WHERE template_id = tpl_id;
  INSERT INTO v3.document_template_versions (template_id, version_no, html_source, variables, comment, created_by)
  VALUES (tpl_id, next_no, html, vars, '259: 再許諾・他社販売の承諾書', 'sql:259')
  RETURNING id INTO new_id;
  UPDATE v3.document_templates SET current_version_id = new_id WHERE id = tpl_id;
  RAISE NOTICE '259: 再許諾・他社販売の承諾書を版 % として登録しました（版id %）', next_no, new_id;
END
$do$;

COMMIT;

-- 確認
SELECT t.template_key AS キー, t.label AS 名前, t.number_prefix AS 採番, t.is_active AS 有効,
       v.version_no AS 版, length(v.html_source) AS 本文の長さ,
       (strpos(v.html_source, '<!-- sublicense_notice r1 -->') > 0) AS 目印
  FROM v3.document_templates t
  LEFT JOIN v3.document_template_versions v ON v.id = t.current_version_id
 WHERE t.template_key = 'sublicense_consent';
