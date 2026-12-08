-- =====================================================================
-- 258 再許諾先報告書V1（sublicense_register_v1）の登録
--
--   単独ボードゲーム契約V1（boardgame_license_v1）の再許諾先を、被許諾者から許諾者へ知らせる報告書。契約書とは別の 1 通。
--   契約書（r3）の 02「再許諾」・03 が「被許諾者が許諾者に交付する再許諾先報告書（本契約書の番号を記載した別の文書）」として受ける。
--
--   ・新しいキーとして足す。既存のひな形には触れない。
--   ・報告書なので署名欄は置かない。原契約の条件（料率など）は変えない（料率の列も無い）。
--   ・項目（入力欄）はコードが持つ（documents/sublicense-register.ts の SUBLICENSE_REGISTER_V1_VARIABLES）。variables は空。
--   ・採番は SLR。決定しても契約は立たない。
--   ・アプリ側は sublicense_register_v1 を扱う版が先に出ていること（出ていないと入力欄が空で出る）。
--
--   本文は infra/v3/templates/sublicense_register_v1.html（このファイルは infra/v3/tools/make-template-sql.mjs が組み立てる）。
--   何度流しても同じ（未登録なら登録、登録済みで本文が同じなら何もしない、本文が違えば新しい版）。
--
--   実行: Cloud SQL Studio にそのまま貼る／ローカルは
--         docker compose run --rm ops sql /v3/258_sublicense_register_v1.sql
--   止めるとき: UPDATE v3.document_templates SET is_active = false WHERE template_key = 'sublicense_register_v1';
-- =====================================================================

BEGIN;

DO $do$
DECLARE
  html constant text := $tpl$<!-- sublicense_register_v1 r2 -->
<!--
  再許諾先報告書V1（sublicense_register_v1）。単独ボードゲーム契約V1（boardgame_license_v1）の再許諾先を、
  被許諾者から許諾者へ知らせる報告書。本番へは infra/v3/258 が運ぶ（infra/v3/tools/make-template-sql.mjs で本文から作る）。
  差し込みは documents/sublicense-register.ts の sublicenseRegisterPatch。
    ・報告書なので署名欄は置かない。原契約の条件（料率など）は変えない
    ・原契約（契約書の番号）を必ず書く。契約書 03 が「本契約書の番号を記載した別の文書」として受ける
-->
<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="utf-8">
<title>再許諾先報告書 {{docNo}}</title>
<style>
  @page {
    size: A4 portrait;
    margin: 12mm 14mm 11mm;
    @top-right {
      content: "ARC-LICENSE / SUBLICENSEE REPORT";
      font: 6pt "Aptos", "Yu Gothic", "Noto Sans CJK JP", "IPAGothic", sans-serif; color: #888;
      vertical-align: bottom; padding-bottom: 3mm;
    }
    @bottom-right {
      content: "{{docNo}}　再許諾先報告書";
      font: 6pt "Aptos", "Yu Gothic", "Noto Sans CJK JP", "IPAGothic", sans-serif; color: #777;
      vertical-align: top; padding-top: 3mm;
    }
  }
  html, body { margin: 0; padding: 0; }
  body {
    font-family: "Aptos", "Yu Gothic", "Noto Sans CJK JP", "IPAGothic", sans-serif;
    font-size: 7pt; line-height: 1.5; color: #1c1c1c;
  }
  p { margin: 0 0 1.2mm; }
  .en { color: #777; font-weight: normal; letter-spacing: .04em; }
  h1 { font-size: 19pt; margin: 0; letter-spacing: .04em; }
  .title-en { font-size: 7pt; color: #777; margin: 0 0 3mm; letter-spacing: .08em; }

  /* 罫線は上の濃い線と行の下の薄い線だけ（縦線なし）。 */
  table { width: 100%; border-collapse: collapse; }
  td, th { padding: .6mm 1.2mm; vertical-align: top; text-align: left; font-weight: normal; }
  .meta td { border-top: 1px solid #222; border-bottom: .5px solid #bebebe; }
  .meta .k, .party .k { color: #888; font-weight: bold; margin-right: 1.5em; }
  .meta b { font-weight: bold; }
  .parties { margin: 1.5mm 0 2mm; }
  .parties td { width: 50%; border-top: 1px solid #222; border-bottom: .5px solid #bebebe; padding: 1.2mm 1.5mm; }
  .party .k { display: block; margin: 0 0 .5mm; letter-spacing: .06em; }
  .party .name { font-weight: bold; }

  h2 { font-size: 9pt; margin: 3mm 0 1.2mm; padding-bottom: .6mm; border-bottom: 1px solid #222;
       break-after: avoid; page-break-after: avoid; }
  h2 .no { color: #999; font-size: 7.5pt; margin-right: 1.2em; }
  h2 .en { font-size: 6.5pt; margin-left: 1.2em; }
  h3 { font-size: 7pt; margin: 2.5mm 0 1mm; break-after: avoid; }

  .kv td { border-bottom: .5px solid #d0d0d0; }
  .kv tr:first-child td { border-top: .5px solid #555; }
  .kv td.k { width: 22mm; background: #f5f5f5; font-weight: bold; white-space: nowrap; }
  .kv tr { break-inside: avoid; page-break-inside: avoid; }

  .grid th { background: #f2f2f2; font-weight: bold; border-top: 1px solid #555; border-bottom: .5px solid #999; }
  .grid td { border-bottom: .5px solid #d0d0d0; }
  .grid td.c, .grid th.c { text-align: center; }
  .grid tr { break-inside: avoid; page-break-inside: avoid; }
  .grid thead { display: table-header-group; }
  .grid tfoot td { background: #f5f5f5; font-weight: bold; border-top: .5px solid #555; }
  .grid td.sub { color: #555; border-bottom: .5px solid #d0d0d0; }
  .grid tr.has-sub td { border-bottom: none; }
  .grid tr.memo td { background: #fafafa; color: #555; }
  .role { color: #777; display: block; }
  .lead { color: #555; }
  .addr { display: flex; justify-content: space-between; align-items: flex-start; margin: 1mm 0 3mm; }
  .addr .to { font-size: 10pt; font-weight: bold; border-bottom: .5px solid #555; padding: 0 6mm .6mm 0; }
  .addr .from { text-align: left; min-width: 70mm; }
  .addr .from .name { font-weight: bold; }
  .rows td.no { width: 6mm; text-align: center; color: #777; }
  .rows td.date { white-space: nowrap; }
  .empty { color: #888; padding: 2mm 1.2mm; }
  .end { text-align: right; margin-top: 2mm; }
</style>
</head>
<body>

<h1>再許諾先報告書</h1>
<p class="title-en">SUBLICENSEE REPORT</p>

<table class="meta">
  <tr>
    <td><span class="k">DATE</span><b>{{formatDateDot issueDate}}</b></td>
    <td><span class="k">NO.</span><b>{{docNo}}</b></td>
    <td><span class="k">AGREEMENT</span><b>{{contractNo}}</b></td>
  </tr>
</table>

<div class="addr">
  <div class="to">{{licensorName}} {{licensorHonorific}}</div>
  <div class="from">
    <div class="name">{{licenseeName}}</div>
    {{#if licenseeAddress}}<div>{{licenseeAddress}}</div>{{/if}}
    {{#if licenseeRep}}<div>{{licenseeRep}}</div>{{/if}}
    {{#if licenseeContact}}<div>担当：{{licenseeContact}}</div>{{/if}}
  </div>
</div>

<p>{{contractTitle}}（番号 {{contractNo}}。以下「原契約」という。）に基づく再許諾先を、下記のとおり報告いたします。</p>

<h2><span class="no">01</span>原契約<span class="en">AGREEMENT</span></h2>
<table class="kv">
  <tr><td class="k">原契約</td><td>{{contractTitle}}（番号 {{contractNo}}）</td></tr>
  {{#if productName}}<tr><td class="k">対象製品</td><td>「{{productName}}」</td></tr>{{/if}}
</table>

<h2><span class="no">02</span>再許諾先<span class="en">SUBLICENSEES</span></h2>
<table class="grid rows">
  <thead>
    <tr><th class="c">No.</th><th>再許諾先</th><th>取引モデル</th><th>地域</th><th>言語</th><th>開始日</th><th>終了日</th><th>備考</th></tr>
  </thead>
  <tbody>
  {{#each rows}}
    <tr><td class="no">{{add @index 1}}</td><td><b>{{partner}}</b></td><td>{{dealModel}}</td><td>{{region}}</td><td>{{language}}</td><td class="date">{{formatDate startDate}}</td><td class="date">{{formatDate endDate}}</td><td>{{note}}</td></tr>
  {{else}}
    <tr><td colspan="8" class="empty">再許諾先はありません。</td></tr>
  {{/each}}
  </tbody>
</table>
<p class="lead" style="margin-top:1.5mm">本報告は原契約の条件を変更するものではありません。許諾料その他の条件は原契約によります。終了日の欄が空の再許諾先は、原契約の許諾期間によります。</p>
{{#if remarks}}<h2><span class="no">03</span>備考<span class="en">REMARKS</span></h2>
<p>{{remarks}}</p>{{/if}}

<p class="end">以上</p>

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
   WHERE t.template_key = 'sublicense_register_v1';
  IF tpl_id IS NULL THEN
    INSERT INTO v3.document_templates (template_key, label, category, number_prefix, is_active)
    VALUES ('sublicense_register_v1', '再許諾先報告書V1', base_category, 'SLR', true)
    RETURNING id INTO tpl_id;
  ELSE
    UPDATE v3.document_templates SET number_prefix = COALESCE(number_prefix, 'SLR'), is_active = true WHERE id = tpl_id;
  END IF;
  IF cur IS NOT DISTINCT FROM html THEN
    RAISE NOTICE '258: 再許諾先報告書V1は登録済み（本文も同じ）。何もしません';
    RETURN;
  END IF;
  SELECT COALESCE(max(version_no), 0) + 1 INTO next_no
    FROM v3.document_template_versions WHERE template_id = tpl_id;
  INSERT INTO v3.document_template_versions (template_id, version_no, html_source, variables, comment, created_by)
  VALUES (tpl_id, next_no, html, vars, '258: 再許諾先報告書V1', 'sql:258')
  RETURNING id INTO new_id;
  UPDATE v3.document_templates SET current_version_id = new_id WHERE id = tpl_id;
  RAISE NOTICE '258: 再許諾先報告書V1を版 % として登録しました（版id %）', next_no, new_id;
END
$do$;

COMMIT;

-- 確認
SELECT t.template_key AS キー, t.label AS 名前, t.number_prefix AS 採番, t.is_active AS 有効,
       v.version_no AS 版, length(v.html_source) AS 本文の長さ,
       (strpos(v.html_source, '<!-- sublicense_register_v1 r2 -->') > 0) AS 目印
  FROM v3.document_templates t
  LEFT JOIN v3.document_template_versions v ON v.id = t.current_version_id
 WHERE t.template_key = 'sublicense_register_v1';
