-- =====================================================================
-- 258 再許諾先一覧V1（sublicense_register_v1）の登録
--
--   単独ボードゲーム契約V1（boardgame_license_v1）の再許諾先を、契約書とは別の 1 通にしたもの。
--   契約書（r2）の 02「再許諾」・03 が「許諾者と被許諾者が署名した再許諾先一覧（本契約書の番号を記載した別の文書）」として受ける。
--
--   ・新しいキーとして足す。既存のひな形には触れない。
--   ・署名欄を出すと署名で原契約の一部になり、原契約と異なるときはこの一覧が優先する（再許諾先ごとの料率を定めるとき）。
--     出さないときは、再許諾先を知らせる通知（原契約の条件のまま）。
--   ・項目（入力欄）はコードが持つ（documents/sublicense-register.ts の SUBLICENSE_REGISTER_V1_VARIABLES）。variables は空。
--   ・採番は SLR。決定しても契約は立たない（契約は原契約のまま）。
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
  html constant text := $tpl$<!-- sublicense_register_v1 r1 -->
<!--
  再許諾先一覧V1（sublicense_register_v1）。単独ボードゲーム契約V1（boardgame_license_v1）の再許諾先を別の 1 通にしたもの。
  本番へは infra/v3/258 が運ぶ（infra/v3/tools/make-template-sql.mjs で本文から作る）。
  差し込みは documents/sublicense-register.ts の sublicenseRegisterPatch。
    ・原契約（契約書の番号）を必ず書く。契約書 03 が「本契約書の番号を記載した別の文書」として受ける
    ・署名欄を出すと、署名で原契約の一部になり、原契約と異なるときはこの一覧が優先する（料率を定めるとき）
    ・署名欄を出さないときは、再許諾先を知らせる通知として送る（料率は原契約のまま）
-->
<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="utf-8">
<title>再許諾先一覧 {{docNo}}</title>
<style>
  @page {
    size: A4 portrait;
    margin: 12mm 14mm 11mm;
    @top-right {
      content: "ARC-LICENSE / SUBLICENSEE REGISTER";
      font: 6pt "Aptos", "Yu Gothic", "Noto Sans CJK JP", "IPAGothic", sans-serif; color: #888;
      vertical-align: bottom; padding-bottom: 3mm;
    }
    @bottom-right {
      content: "{{docNo}}　再許諾先一覧";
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
  .sign { margin-top: 4mm; break-inside: avoid; page-break-inside: avoid; }
  .sign td { width: 50%; border-top: 1px solid #222; padding: 1.5mm 1.5mm 2mm; }
  .sign td + td { padding-left: 5mm; }
  .sign .who { color: #888; font-weight: bold; letter-spacing: .06em; }
  .party-sign { display: flex; align-items: flex-start; gap: 3mm; min-height: 9mm; }
  .party-sign .names { flex: 1; }
  /* 印の枠。 */
  .stamp { width: 15mm; height: 15mm; border: .5px dashed #888; border-radius: 50%;
           display: flex; align-items: center; justify-content: center; color: #aaa; font-size: 8pt; }
  /* 署名日・署名の枠。高さは 12pt 固定（CloudSign の入力欄をこの枠に合わせる）。 */
  .field { display: flex; align-items: center; gap: 2mm; margin-top: 1.2mm; }
  .field .lbl { width: 10mm; color: #555; }
  .field .box { flex: 1; height: 12pt; box-sizing: border-box; border: .5px solid #999; }
  /* 記名＋署名／押印の枠（ハイブリッド）。名称・代表者を左に刷り、右に印の丸。署名はこの枠に重ねる。 */
  .field.seal-row { align-items: stretch; }
  .sign .field .lbl { width: 14mm; }
  .field.seal-row .lbl { line-height: 1.3; align-self: center; white-space: nowrap; }
  .field .sign-box { height: 17mm; display: flex; align-items: center; justify-content: space-between; padding: 0 2mm; }
  .sign-box .pname { line-height: 1.45; }
  .sign-box .stamp { width: 13mm; height: 13mm; flex: none; }
  .lead { color: #555; }
  .rows td.no { width: 6mm; text-align: center; color: #777; }
  .rows td.rate { text-align: right; white-space: nowrap; }
  .rows td.date { white-space: nowrap; }
  .empty { color: #888; padding: 2mm 1.2mm; }
  .tail { break-inside: avoid; page-break-inside: avoid; }
</style>
</head>
<body>

<h1>再許諾先一覧</h1>
<p class="title-en">SUBLICENSEE REGISTER</p>

<table class="meta">
  <tr>
    <td><span class="k">ISSUED</span><b>{{formatDateDot issueDate}}</b></td>
    <td><span class="k">NO.</span><b>{{docNo}}</b></td>
    <td><span class="k">AGREEMENT</span><b>{{contractNo}}</b></td>
  </tr>
</table>

<table class="parties">
  <tr>
    <td class="party">
      <span class="k">LICENSOR / 許諾者</span>
      <div class="name">{{licensorName}}</div>
      <div>{{licensorAddress}}</div>
      {{#if licensorRep}}<div>{{licensorRep}}</div>{{/if}}
    </td>
    <td class="party">
      <span class="k">LICENSEE / 被許諾者</span>
      <div class="name">{{licenseeName}}</div>
      <div>{{licenseeAddress}}</div>
      {{#if licenseeRep}}<div>{{licenseeRep}}</div>{{/if}}
    </td>
  </tr>
</table>

<h2><span class="no">01</span>原契約<span class="en">AGREEMENT</span></h2>
<table class="kv">
  <tr><td class="k">原契約</td><td>{{contractTitle}}（番号 {{contractNo}}。以下「原契約」という。）</td></tr>
  {{#if productName}}<tr><td class="k">対象製品</td><td>「{{productName}}」</td></tr>{{/if}}
</table>
{{#if showSignature}}
<p style="margin-top:2mm">許諾者と被許諾者は、原契約に基づく再許諾先と、再許諾先ごとの条件を次のとおり定める。本書は原契約の一部となり、本書と原契約が異なるときは本書が優先する。本書に定めのない事項は原契約による。料率の欄が空の再許諾先には、原契約の料率を適用する。</p>
{{else}}
<p style="margin-top:2mm">被許諾者は、原契約に基づき、次の者に対象著作物の利用を再許諾したことを許諾者に通知する。各再許諾先には原契約の料率その他の条件を適用し、本書は原契約の条件を変更しない。</p>
{{/if}}

<h2><span class="no">02</span>再許諾先<span class="en">SUBLICENSEES</span></h2>
<table class="grid rows">
  <thead>
    <tr><th class="c">No.</th><th>再許諾先</th><th>取引モデル</th><th>地域</th><th>言語</th><th class="c">料率</th><th>開始日</th><th>終了日</th><th>備考</th></tr>
  </thead>
  <tbody>
  {{#each rows}}
    <tr><td class="no">{{add @index 1}}</td><td><b>{{partner}}</b></td><td>{{dealModel}}</td><td>{{region}}</td><td>{{language}}</td><td class="rate">{{#if rate}}{{rate}}{{else}}原契約による{{/if}}</td><td class="date">{{formatDate startDate}}</td><td class="date">{{formatDate endDate}}</td><td>{{note}}</td></tr>
  {{else}}
    <tr><td colspan="9" class="empty">再許諾先はない。</td></tr>
  {{/each}}
  </tbody>
</table>
<p class="lead" style="margin-top:1.5mm">料率は、原契約に基づき被許諾者が許諾者に支払う許諾料の率をいい、再許諾先から被許諾者が受け取る対価の率ではない。終了日の欄が空の再許諾先は、原契約の許諾期間による。</p>

{{#if showSignature}}
<div class="tail">
<p style="margin-top:3mm">本書の成立を証するため、本書の電磁的記録を作成し、許諾者および被許諾者が署名（電子契約サービスによる署名を含む。）のうえ、各自保管する。</p>
<table class="sign">
  <tr>
    <td>
      <span class="who">LICENSOR / 許諾者</span>
      <div class="field"><span class="lbl">署名日</span><span class="box"></span></div>
      <div class="field seal-row"><span class="lbl">記名<br>署名／押印</span><span class="box sign-box"><span class="pname"><b>{{licensorName}}</b>{{#if licensorIsCorp}}{{#if licensorRep}}<br>{{licensorRep}}{{/if}}{{/if}}</span><span class="stamp">印</span></span></div>
    </td>
    <td>
      <span class="who">LICENSEE / 被許諾者</span>
      <div class="field"><span class="lbl">署名日</span><span class="box"></span></div>
      <div class="field seal-row"><span class="lbl">記名<br>署名／押印</span><span class="box sign-box"><span class="pname"><b>{{licenseeName}}</b>{{#if licenseeRep}}<br>{{licenseeRep}}{{/if}}</span><span class="stamp">印</span></span></div>
    </td>
  </tr>
</table>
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
   WHERE t.template_key = 'sublicense_register_v1';
  IF tpl_id IS NULL THEN
    INSERT INTO v3.document_templates (template_key, label, category, number_prefix, is_active)
    VALUES ('sublicense_register_v1', '再許諾先一覧V1', base_category, 'SLR', true)
    RETURNING id INTO tpl_id;
  ELSE
    UPDATE v3.document_templates SET number_prefix = COALESCE(number_prefix, 'SLR'), is_active = true WHERE id = tpl_id;
  END IF;
  IF cur IS NOT DISTINCT FROM html THEN
    RAISE NOTICE '258: 再許諾先一覧V1は登録済み（本文も同じ）。何もしません';
    RETURN;
  END IF;
  SELECT COALESCE(max(version_no), 0) + 1 INTO next_no
    FROM v3.document_template_versions WHERE template_id = tpl_id;
  INSERT INTO v3.document_template_versions (template_id, version_no, html_source, variables, comment, created_by)
  VALUES (tpl_id, next_no, html, vars, '258: 再許諾先一覧V1', 'sql:258')
  RETURNING id INTO new_id;
  UPDATE v3.document_templates SET current_version_id = new_id WHERE id = tpl_id;
  RAISE NOTICE '258: 再許諾先一覧V1を版 % として登録しました（版id %）', next_no, new_id;
END
$do$;

COMMIT;

-- 確認
SELECT t.template_key AS キー, t.label AS 名前, t.number_prefix AS 採番, t.is_active AS 有効,
       v.version_no AS 版, length(v.html_source) AS 本文の長さ,
       (strpos(v.html_source, '<!-- sublicense_register_v1 r1 -->') > 0) AS 目印
  FROM v3.document_templates t
  LEFT JOIN v3.document_template_versions v ON v.id = t.current_version_id
 WHERE t.template_key = 'sublicense_register_v1';
