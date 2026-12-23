-- =====================================================================
-- 286 ライセンス契約の変更合意書・契約不更新通知書・解除合意書の登録（GAS の作成ツールのひな形をシステムにも置く）
--
--   ライセンス契約の作成ツール（GAS。gas/license/templates/）のひな形を、システムの差し込みに直して置く。
--   事業部は GAS で起票し、法務はシステムからも同じ書面を作れる（文言・見た目は同じ）。
--   ・変更合意書（license_amendment・LAM）… 期間の延長／更新、許諾料に関する条件の変更、再許諾先・販売者の追加。入れた章だけ出る
--   ・契約不更新通知書（license_nonrenewal_notice・LNR）
--   ・解除合意書（license_termination・LTM）
--   ・項目はひな形の宣言（variables）。相手先・自社・番号・日付は自動、原契約の番号・件名・日付などは画面で入れる。
--   ・紙を作るだけ。契約の期間・条件明細・解除は、決定のあと画面で記録する（GAS の台帳の取り込みのようには自動で入らない）。
--   ・採番は GAS（ARC-GLA・GLN・GLX）と別の系列にして、番号がぶつからないようにしている。
--
--   本文は infra/v3/templates/license_amendment.html（このファイルは infra/v3/tools/make-template-sql.mjs が組み立てる）。
--   何度流しても同じ（未登録なら登録、登録済みで本文が同じなら何もしない、本文が違えば新しい版）。
--
--   実行: Cloud SQL Studio にそのまま貼る／ローカルは
--         docker compose run --rm ops sql /v3/286_license_gas_templates.sql
--   止めるとき: UPDATE v3.document_templates SET is_active = false WHERE template_key = 'license_amendment';
-- =====================================================================

BEGIN;

DO $do$
DECLARE
  html constant text := $tpl$<!-- license_amendment r2 -->
<!--
  変更合意書（license_amendment）。期間の延長・更新、許諾料に関する条件の変更、再許諾先・販売者の追加を 1 通にまとめる。入れた章だけ出る。
  ライセンス契約の作成ツール（GAS。gas/license/templates/AMEND.html）のひな形を、システムの差し込み（Handlebars）に直したもの。
  項目はひな形の宣言（variables。infra/v3/tools/make-template-sql.mjs）で、相手先・自社・番号・日付は自動、ほかは画面で入れる。
  文言を直すときは GAS の側も合わせる。本番へは infra/v3/286 が運ぶ。
-->
<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="utf-8">
<title>{{DOC_NO}} 変更合意書</title>
<style>
@page { size: A4 portrait; margin: 14mm 16mm 13mm; }
body { font-family: "Noto Sans JP","Yu Gothic","Hiragino Sans","Meiryo",sans-serif; font-size: 8.5pt; line-height: 1.6; color: #1c1c1c; margin: 0; }
p { margin: 0 0 1.6mm; }
h1 { font-size: 19pt; margin: 0; letter-spacing: .04em; }
.title-en { font-size: 7pt; color: #777777; margin: 0 0 3mm; letter-spacing: .08em; }
table { width: 100%; border-collapse: collapse; }
td, th { padding: 1mm 1.5mm; vertical-align: top; text-align: left; font-weight: normal; }
.meta td { border-top: 1px solid #222222; border-bottom: 1px solid #bebebe; }
.k { color: #888888; font-weight: bold; letter-spacing: .06em; }
.parties { margin: 1.5mm 0 3mm; }
.parties td { width: 50%; border-top: 1px solid #222222; border-bottom: 1px solid #bebebe; padding: 1.5mm; }
.name { font-weight: bold; }
h2 { font-size: 10pt; margin: 4mm 0 1.5mm; padding-bottom: .6mm; border-bottom: 1px solid #222222; }
h2 .no { color: #999999; font-size: 8.5pt; }
h2 .en { color: #777777; font-size: 7pt; font-weight: normal; letter-spacing: .04em; }
.kv td { border-bottom: 1px solid #d0d0d0; }
.kv tr.first td { border-top: 1px solid #555555; }
.kv td.key { width: 24%; background: #f5f5f5; font-weight: bold; }
.grid th { background: #f2f2f2; font-weight: bold; border-top: 1px solid #555555; border-bottom: 1px solid #999999; }
.grid td { border-bottom: 1px solid #d0d0d0; }
.lead { color: #555555; }
.sign { margin-top: 5mm; }
.sign td { width: 50%; border-top: 1px solid #222222; padding: 1.5mm 1.5mm 2mm; }
.box td { border: 1px solid #999999; height: 16mm; vertical-align: middle; }
.box td.lbl { width: 24%; border: none; color: #555555; height: auto; }
.box td.day { height: 7mm; }
.box td.seal { width: 14mm; text-align: center; color: #aaaaaa; border-left: none; }
.box td.pname { border-right: none; }
/* 章の番号（01, 02 …）。出ない章は数えない。 */
body { counter-reset: sec; }
h2 { counter-increment: sec; }
h2 .no::before { content: counter(sec, decimal-leading-zero); }
td.pre { white-space: pre-wrap; }
</style>
</head>
<body>
<h1>変更合意書</h1>
<p class="title-en">AMENDMENT AGREEMENT ／ ボードゲーム</p>
<table class="meta"><tr><td><span class="k">ISSUED</span>　<b>{{formatDate ISSUE_DATE}}</b></td><td><span class="k">NO.</span>　<b>{{DOC_NO}}</b></td><td><span class="k">REF</span>　<b>{{TARGET_AGREEMENT_NO}}</b></td></tr></table>
<table class="parties"><tr>
<td><span class="k">LICENSOR / 許諾者</span><br><span class="name">{{LICENSOR_NAME}}</span><br>{{LICENSOR_ADDRESS}}<br>{{LICENSOR_REP}}</td>
<td><span class="k">LICENSEE / 被許諾者</span><br><span class="name">{{COMPANY_NAME}}</span><br>{{COMPANY_ADDRESS}}<br>{{COMPANY_REP}}</td>
</tr></table>
<p>許諾者と被許諾者は、下記の原契約について、以下のとおり合意する。</p>
<h2><span class="no"></span>　原契約　<span class="en">ORIGINAL AGREEMENT</span></h2>
<table class="kv">
<tr class="first"><td class="key">原契約</td><td>{{TARGET_AGREEMENT_TITLE}}（{{TARGET_AGREEMENT_NO}}）</td></tr>
<tr><td class="key">現在の期間満了日</td><td>{{formatDate CURRENT_END_DATE}}</td></tr>
</table>
{{#if NEW_END_DATE}}{{#unless IS_RENEWAL}}<h2><span class="no"></span>　期間の延長　<span class="en">TERM EXTENSION</span></h2>
<table class="kv">
<tr class="first"><td class="key">延長後の期間満了日</td><td>{{formatDate NEW_END_DATE}}</td></tr>
<tr><td class="key">期間の延長</td><td>原契約の期間を延長し、期間満了日を上記のとおりとする。原契約に基づく個別の許諾条件の許諾期間も、同日まで延長する。締結日が現在の期間満了日より後であるときも、延長は現在の期間満了日の翌日から効力を生じる。</td></tr>
</table>
{{/unless}}{{/if}}
{{#if NEW_END_DATE}}{{#if IS_RENEWAL}}<h2><span class="no"></span>　期間の更新　<span class="en">RENEWAL</span></h2>
<table class="kv">
<tr class="first"><td class="key">更新後の期間満了日</td><td>{{formatDate NEW_END_DATE}}</td></tr>
<tr><td class="key">更新の確認</td><td>原契約が現在の期間満了日の翌日から更新されること、及び更新後の期間満了日を上記のとおりとすることを確認する。原契約に基づく個別の許諾条件の許諾期間も、同日までとする。更新後の期間の満了時における更新は、原契約の定めに従う。</td></tr>
</table>
{{/if}}{{/if}}
{{#if CHANGE_DETAILS}}<h2><span class="no"></span>　許諾料に関する条件の変更　<span class="en">ROYALTY TERMS</span></h2>
<p>原契約に定める次の条件を、次のとおり変更する。記載のない項目は変更しない。変更後の条件は、次に記載した適用開始日（記載がないときは本合意の締結日）以後に生じる許諾料の算定から適用する。</p>
<table class="kv">
<tr class="first"><td class="key">変更の内容</td><td class="pre">{{CHANGE_DETAILS}}</td></tr>
</table>
{{/if}}
{{#if PARTNER_NAME}}<h2><span class="no"></span>　再許諾先・販売者の追加　<span class="en">SUBLICENSE / OEM</span></h2>
<p>許諾者は、被許諾者が次の{{PARTNER_KIND}}を追加することを、本合意により承諾する。次の{{PARTNER_KIND}}は、原契約の{{PARTNER_LIST}}に記載されたものとする。</p>
<table class="kv">
<tr class="first"><td class="key">対象の条件</td><td>{{PARTNER_CONDITION_NAME}}（{{PARTNER_CONDITION_NO}}）</td></tr>
<tr><td class="key">取引モデル</td><td>{{PARTNER_MODEL}}</td></tr>
<tr><td class="key">{{PARTNER_KIND}}</td><td>{{PARTNER_NAME}}<br>{{PARTNER_ADDRESS}}</td></tr>
{{#if PARTNER_BRAND}}<tr><td class="key">販売名義・ブランド</td><td>{{PARTNER_BRAND}}</td></tr>{{/if}}
<tr><td class="key">地域 / 言語</td><td>{{PARTNER_REGIONS}} / {{PARTNER_LANGUAGES}}</td></tr>
<tr><td class="key">料率</td><td>{{PARTNER_RATE}}（原契約に基づき被許諾者が許諾者に支払う許諾料の料率）</td></tr>
<tr><td class="key">開始日（予定）</td><td>{{PARTNER_START}}</td></tr>
<tr><td class="key">条件の遵守</td><td>追加する相手先による利用の範囲、許諾料の算定及び支払、監修、表示その他の条件は、原契約及び基本契約の定めによる。被許諾者は、追加する相手先にこれらの定めを遵守させる。</td></tr>
</table>
{{/if}}
<h2><span class="no"></span>　その他　<span class="en">GENERAL</span></h2>
<table class="kv">
<tr class="first"><td class="key">その他の条件</td><td>本合意に定める事項を除き、原契約の各条項は従前のとおり効力を有する。本合意と原契約が抵触するときは、本合意が優先する。</td></tr>
</table>
<p class="lead">許諾者及び被許諾者は、本書の成立を証するため、本書の電磁的記録を作成し、各自電子署名を施して保管する。書面により締結する場合は本書2通を作成し、記名押印のうえ各1通を保有する。</p>
<table class="sign"><tr>
<td><span class="k">LICENSOR / 許諾者</span>
<table class="box"><tr><td class="lbl">署名日</td><td class="day" colspan="2"></td></tr>
<tr><td class="lbl">記名<br>署名／押印</td><td class="pname">{{LICENSOR_NAME}}<br>{{LICENSOR_REP}}</td><td class="seal">印</td></tr></table></td>
<td><span class="k">LICENSEE / 被許諾者</span>
<table class="box"><tr><td class="lbl">署名日</td><td class="day" colspan="2"></td></tr>
<tr><td class="lbl">記名<br>署名／押印</td><td class="pname">{{COMPANY_NAME}}<br>{{COMPANY_REP}}</td><td class="seal">印</td></tr></table></td>
</tr></table>
</body>
</html>
$tpl$;
  vars constant jsonb := '[{"name":"DOC_NO","label":"書類番号","group":"I. 当事者","dbField":"auto.docNumber","noGuess":true},{"name":"ISSUE_DATE","label":"作成日","type":"date","group":"I. 当事者","required":true,"dbField":"auto.today","noGuess":true},{"name":"LICENSOR_NAME","label":"許諾者（相手方）の名称","group":"I. 当事者","required":true,"from":"condition.counterparty.name"},{"name":"LICENSOR_ADDRESS","label":"許諾者（相手方）の住所","type":"textarea","group":"I. 当事者","from":"condition.counterparty.address"},{"name":"LICENSOR_REP","label":"許諾者（相手方）の代表者","group":"I. 当事者","dbField":"vendor.vendor_rep_line","noGuess":true},{"name":"COMPANY_NAME","label":"被許諾者（自社）の名称","group":"I. 当事者","from":"company.name"},{"name":"COMPANY_ADDRESS","label":"被許諾者（自社）の住所","group":"I. 当事者","from":"company.address"},{"name":"COMPANY_REP","label":"被許諾者（自社）の代表者","group":"I. 当事者","from":"company.rep"},{"name":"TARGET_AGREEMENT_NO","label":"原契約の番号","group":"II. 原契約","required":true,"noGuess":true,"helpText":"変更・不更新・解除の対象の契約（個別条件書か基本契約）の番号"},{"name":"TARGET_AGREEMENT_TITLE","label":"原契約の件名","group":"II. 原契約","required":true,"noGuess":true},{"name":"CURRENT_END_DATE","label":"現在の期間満了日","type":"date","group":"II. 原契約","noGuess":true},{"name":"NEW_END_DATE","label":"新しい期間満了日","type":"date","group":"III. 期間の延長・更新","helpText":"入れると「期間の延長」の章が出る。延長・更新しないなら空のまま"},{"name":"IS_RENEWAL","label":"自動更新の契約（「期間の更新」として書く）","type":"boolean","group":"III. 期間の延長・更新","helpText":"自動更新の契約で、更新後の期間満了日を確認するとき。オフなら「期間の延長」"},{"name":"CHANGE_DETAILS","label":"条件の変更の内容","type":"textarea","group":"IV. 条件の変更","placeholder":"CL-2026-00012：料率 6% → 7%、適用開始日 2027年4月1日","helpText":"条件番号ごとに 1 行。入れると「許諾料に関する条件の変更」の章が出る。決定のあと、条件明細は画面で改訂する"},{"name":"PARTNER_NAME","label":"追加する相手先の名称","group":"V. 再許諾先・販売者の追加","helpText":"入れると「再許諾先・販売者の追加」の章が出る","noGuess":true},{"name":"PARTNER_ADDRESS","label":"追加する相手先の住所","group":"V. 再許諾先・販売者の追加","noGuess":true},{"name":"PARTNER_KIND","label":"追加の区分","type":"select","options":["再許諾先","販売者（他社販売（OEM））"],"default":"再許諾先","group":"V. 再許諾先・販売者の追加"},{"name":"PARTNER_MODEL","label":"取引モデル","type":"select","options":["再許諾","他社販売（OEM）"],"default":"再許諾","group":"V. 再許諾先・販売者の追加"},{"name":"PARTNER_CONDITION_NAME","label":"対象の条件の名称","group":"V. 再許諾先・販売者の追加","noGuess":true},{"name":"PARTNER_CONDITION_NO","label":"対象の条件番号","group":"V. 再許諾先・販売者の追加","noGuess":true},{"name":"PARTNER_BRAND","label":"販売名義・ブランド","group":"V. 再許諾先・販売者の追加","helpText":"他社販売（OEM）のとき。空なら行を出さない","noGuess":true},{"name":"PARTNER_REGIONS","label":"地域","group":"V. 再許諾先・販売者の追加","noGuess":true},{"name":"PARTNER_LANGUAGES","label":"言語","group":"V. 再許諾先・販売者の追加","noGuess":true},{"name":"PARTNER_RATE","label":"料率","group":"V. 再許諾先・販売者の追加","default":"原契約の料率のとおり","placeholder":"4%","noGuess":true},{"name":"PARTNER_LIST","label":"追加先を記載する一覧","type":"select","options":["再許諾先の一覧（別紙3があるときは別紙3）","販売者の一覧（別紙に定めがあるときは当該別紙）"],"default":"再許諾先の一覧（別紙3があるときは別紙3）","group":"V. 再許諾先・販売者の追加","helpText":"他社販売（OEM）の販売者を足すときは「販売者の一覧」"},{"name":"PARTNER_START","label":"開始日（予定）","group":"V. 再許諾先・販売者の追加","default":"本合意の締結日","noGuess":true}]'::jsonb;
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
   WHERE t.template_key = 'license_amendment';
  IF tpl_id IS NULL THEN
    INSERT INTO v3.document_templates (template_key, label, category, number_prefix, is_active)
    VALUES ('license_amendment', '変更合意書（ライセンス。延長・条件変更・再許諾先の追加）', base_category, 'LAM', true)
    RETURNING id INTO tpl_id;
  ELSE
    UPDATE v3.document_templates SET number_prefix = COALESCE(number_prefix, 'LAM'), is_active = true WHERE id = tpl_id;
  END IF;
  IF cur IS NOT DISTINCT FROM html THEN
    RAISE NOTICE '286: 変更合意書（ライセンス。延長・条件変更・再許諾先の追加）は登録済み（本文も同じ）。何もしません';
    RETURN;
  END IF;
  SELECT COALESCE(max(version_no), 0) + 1 INTO next_no
    FROM v3.document_template_versions WHERE template_id = tpl_id;
  INSERT INTO v3.document_template_versions (template_id, version_no, html_source, variables, comment, created_by)
  VALUES (tpl_id, next_no, html, vars, '286: 変更合意書（ライセンス。延長・条件変更・再許諾先の追加）', 'sql:286')
  RETURNING id INTO new_id;
  UPDATE v3.document_templates SET current_version_id = new_id WHERE id = tpl_id;
  RAISE NOTICE '286: 変更合意書（ライセンス。延長・条件変更・再許諾先の追加）を版 % として登録しました（版id %）', next_no, new_id;
END
$do$;

COMMIT;

-- 確認
SELECT t.template_key AS キー, t.label AS 名前, t.number_prefix AS 採番, t.is_active AS 有効,
       v.version_no AS 版, length(v.html_source) AS 本文の長さ,
       (strpos(v.html_source, '<!-- license_amendment r2 -->') > 0) AS 目印
  FROM v3.document_templates t
  LEFT JOIN v3.document_template_versions v ON v.id = t.current_version_id
 WHERE t.template_key = 'license_amendment';

-- =====================================================================
-- 286 契約不更新通知書（license_nonrenewal_notice）の登録
--
--   ライセンス契約の作成ツール（GAS。gas/license/templates/）のひな形を、システムの差し込みに直して置く。
--   事業部は GAS で起票し、法務はシステムからも同じ書面を作れる（文言・見た目は同じ）。
--   ・変更合意書（license_amendment・LAM）… 期間の延長／更新、許諾料に関する条件の変更、再許諾先・販売者の追加。入れた章だけ出る
--   ・契約不更新通知書（license_nonrenewal_notice・LNR）
--   ・解除合意書（license_termination・LTM）
--   ・項目はひな形の宣言（variables）。相手先・自社・番号・日付は自動、原契約の番号・件名・日付などは画面で入れる。
--   ・紙を作るだけ。契約の期間・条件明細・解除は、決定のあと画面で記録する（GAS の台帳の取り込みのようには自動で入らない）。
--   ・採番は GAS（ARC-GLA・GLN・GLX）と別の系列にして、番号がぶつからないようにしている。
--
--   本文は infra/v3/templates/license_nonrenewal_notice.html（このファイルは infra/v3/tools/make-template-sql.mjs が組み立てる）。
--   何度流しても同じ（未登録なら登録、登録済みで本文が同じなら何もしない、本文が違えば新しい版）。
--
--   実行: Cloud SQL Studio にそのまま貼る／ローカルは
--         docker compose run --rm ops sql /v3/286_license_gas_templates.sql
--   止めるとき: UPDATE v3.document_templates SET is_active = false WHERE template_key = 'license_nonrenewal_notice';
-- =====================================================================

BEGIN;

DO $do$
DECLARE
  html constant text := $tpl$<!-- license_nonrenewal_notice r1 -->
<!--
  契約不更新通知書（license_nonrenewal_notice）。自動更新の契約を、期間満了で更新しないと通知する。
  ライセンス契約の作成ツール（GAS。gas/license/templates/DECLINE.html）のひな形を、システムの差し込み（Handlebars）に直したもの。
  項目はひな形の宣言（variables。infra/v3/tools/make-template-sql.mjs）で、相手先・自社・番号・日付は自動、ほかは画面で入れる。
  文言を直すときは GAS の側も合わせる。本番へは infra/v3/286 が運ぶ。
-->
<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="utf-8">
<title>{{DOC_NO}} 契約不更新通知書</title>
<style>
@page { size: A4; margin: 14mm 16mm 14mm; }
body { font-family: "Noto Sans JP","Yu Gothic","Hiragino Sans","Meiryo",sans-serif; font-size: 9.5pt; line-height: 1.6; color: #222222; margin: 0; }
p { margin: 0 0 10px; }
.meta { text-align: right; font-size: 8.5pt; margin-bottom: 8px; }
table { border-collapse: collapse; width: 100%; }
table.party { margin-bottom: 14px; }
table.party td { vertical-align: top; width: 50%; }
.to-name { font-size: 12.5pt; font-weight: bold; border-bottom: 1px solid #333333; padding-bottom: 2px; margin: 0 0 4px; }
.muted { font-size: 8.5pt; color: #555555; margin: 0; }
td.from { text-align: right; }
.from-name { font-weight: bold; font-size: 10.5pt; margin: 0; }
h1 { font-size: 16pt; text-align: center; letter-spacing: .2em; margin: 6px 0 12px; }
p.ki { text-align: center; margin: 8px 0; }
table.items { font-size: 9pt; margin-bottom: 10px; }
table.items th, table.items td { border: 1px solid #c9c9c9; padding: 5px 8px; vertical-align: top; text-align: left; }
table.items th { background: #f4f4f2; width: 26%; font-weight: bold; }
p.note { font-size: 8.8pt; margin: 0 0 4px; }
p.end { text-align: right; margin: 6px 0 14px; }
table.consent td { border: 2px solid #333333; padding: 10px 14px; }
table.consent h2 { font-size: 11pt; margin: 0 0 6px; letter-spacing: .1em; }
table.cbox { margin-top: 8px; }
table.cbox td { border: none; padding: 0 8px 0 0; vertical-align: bottom; }
table.cbox td.lbl { font-size: 8.5pt; color: #555555; width: 12%; }
table.cbox td.line { border-bottom: 1px solid #333333; height: 18pt; width: 24%; }
table.cbox td.sig { border: 1px solid #999999; height: 17mm; vertical-align: middle; padding: 0 8px; }
/* 章の番号（01, 02 …）。出ない章は数えない。 */
body { counter-reset: sec; }
h2 { counter-increment: sec; }
h2 .no::before { content: counter(sec, decimal-leading-zero); }
td.pre { white-space: pre-wrap; }
</style>
</head>
<body>
<p class="meta">文書番号 <b>{{DOC_NO}}</b>　　{{formatDate ISSUE_DATE}}</p>
<table class="party"><tr>
<td><p class="to-name">{{LICENSOR_NAME}}　{{LICENSOR_HONORIFIC}}</p><p class="muted">{{LICENSOR_REP}}</p><p class="muted">{{LICENSOR_ADDRESS}}</p></td>
<td class="from"><p class="from-name">{{COMPANY_NAME}}</p><p class="muted">{{COMPANY_ADDRESS}}</p><p class="muted">{{COMPANY_REP}}</p><p class="muted">担当：{{STAFF_NAME}}</p></td>
</tr></table>
<h1>契約不更新通知書</h1>
<p>当社は、貴殿との間の下記の原契約について、期間満了をもって更新しないことを、原契約の定めに基づき、本書により通知いたします。</p>
<p class="ki">記</p>
<table class="items">
<tr><th>原契約</th><td>{{TARGET_AGREEMENT_TITLE}}（{{TARGET_AGREEMENT_NO}}）</td></tr>
<tr><th>期間満了日（終了日）</th><td>{{formatDate CURRENT_END_DATE}}</td></tr>
<tr><th>通知日</th><td>{{formatDate NOTICE_DATE}}</td></tr>
</table>
<p class="note">原契約は、上記の期間満了日をもって終了します。終了後の在庫の販売、許諾料の報告及び支払その他の措置は、原契約（基本契約があるときは基本契約を含みます。）の終了後の措置に関する定めによります。</p>
<p class="note">終了日までに生じた許諾料については、原契約の定めに従い、報告及び支払を行います。</p>
<p class="end">以上</p>
</body>
</html>
$tpl$;
  vars constant jsonb := '[{"name":"DOC_NO","label":"書類番号","group":"I. 当事者","dbField":"auto.docNumber","noGuess":true},{"name":"ISSUE_DATE","label":"作成日","type":"date","group":"I. 当事者","required":true,"dbField":"auto.today","noGuess":true},{"name":"LICENSOR_NAME","label":"許諾者（相手方）の名称","group":"I. 当事者","required":true,"from":"condition.counterparty.name"},{"name":"LICENSOR_ADDRESS","label":"許諾者（相手方）の住所","type":"textarea","group":"I. 当事者","from":"condition.counterparty.address"},{"name":"LICENSOR_REP","label":"許諾者（相手方）の代表者","group":"I. 当事者","dbField":"vendor.vendor_rep_line","noGuess":true},{"name":"COMPANY_NAME","label":"被許諾者（自社）の名称","group":"I. 当事者","from":"company.name"},{"name":"COMPANY_ADDRESS","label":"被許諾者（自社）の住所","group":"I. 当事者","from":"company.address"},{"name":"COMPANY_REP","label":"被許諾者（自社）の代表者","group":"I. 当事者","from":"company.rep"},{"name":"TARGET_AGREEMENT_NO","label":"原契約の番号","group":"II. 原契約","required":true,"noGuess":true,"helpText":"変更・不更新・解除の対象の契約（個別条件書か基本契約）の番号"},{"name":"TARGET_AGREEMENT_TITLE","label":"原契約の件名","group":"II. 原契約","required":true,"noGuess":true},{"name":"CURRENT_END_DATE","label":"現在の期間満了日","type":"date","group":"II. 原契約","noGuess":true},{"name":"LICENSOR_HONORIFIC","label":"敬称","type":"select","options":["御中","様"],"default":"御中","group":"I. 当事者"},{"name":"STAFF_NAME","label":"自社の担当","group":"I. 当事者","dbField":"staff.name"},{"name":"NOTICE_DATE","label":"通知日","type":"date","group":"III. 不更新","required":true,"dbField":"auto.today","noGuess":true,"helpText":"原契約の更新拒絶の通知期限までの日付にする"}]'::jsonb;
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
   WHERE t.template_key = 'license_nonrenewal_notice';
  IF tpl_id IS NULL THEN
    INSERT INTO v3.document_templates (template_key, label, category, number_prefix, is_active)
    VALUES ('license_nonrenewal_notice', '契約不更新通知書（ライセンス）', base_category, 'LNR', true)
    RETURNING id INTO tpl_id;
  ELSE
    UPDATE v3.document_templates SET number_prefix = COALESCE(number_prefix, 'LNR'), is_active = true WHERE id = tpl_id;
  END IF;
  IF cur IS NOT DISTINCT FROM html THEN
    RAISE NOTICE '286: 契約不更新通知書（ライセンス）は登録済み（本文も同じ）。何もしません';
    RETURN;
  END IF;
  SELECT COALESCE(max(version_no), 0) + 1 INTO next_no
    FROM v3.document_template_versions WHERE template_id = tpl_id;
  INSERT INTO v3.document_template_versions (template_id, version_no, html_source, variables, comment, created_by)
  VALUES (tpl_id, next_no, html, vars, '286: 契約不更新通知書（ライセンス）', 'sql:286')
  RETURNING id INTO new_id;
  UPDATE v3.document_templates SET current_version_id = new_id WHERE id = tpl_id;
  RAISE NOTICE '286: 契約不更新通知書（ライセンス）を版 % として登録しました（版id %）', next_no, new_id;
END
$do$;

COMMIT;

-- 確認
SELECT t.template_key AS キー, t.label AS 名前, t.number_prefix AS 採番, t.is_active AS 有効,
       v.version_no AS 版, length(v.html_source) AS 本文の長さ,
       (strpos(v.html_source, '<!-- license_nonrenewal_notice r1 -->') > 0) AS 目印
  FROM v3.document_templates t
  LEFT JOIN v3.document_template_versions v ON v.id = t.current_version_id
 WHERE t.template_key = 'license_nonrenewal_notice';

-- =====================================================================
-- 286 解除合意書（license_termination）の登録
--
--   ライセンス契約の作成ツール（GAS。gas/license/templates/）のひな形を、システムの差し込みに直して置く。
--   事業部は GAS で起票し、法務はシステムからも同じ書面を作れる（文言・見た目は同じ）。
--   ・変更合意書（license_amendment・LAM）… 期間の延長／更新、許諾料に関する条件の変更、再許諾先・販売者の追加。入れた章だけ出る
--   ・契約不更新通知書（license_nonrenewal_notice・LNR）
--   ・解除合意書（license_termination・LTM）
--   ・項目はひな形の宣言（variables）。相手先・自社・番号・日付は自動、原契約の番号・件名・日付などは画面で入れる。
--   ・紙を作るだけ。契約の期間・条件明細・解除は、決定のあと画面で記録する（GAS の台帳の取り込みのようには自動で入らない）。
--   ・採番は GAS（ARC-GLA・GLN・GLX）と別の系列にして、番号がぶつからないようにしている。
--
--   本文は infra/v3/templates/license_termination.html（このファイルは infra/v3/tools/make-template-sql.mjs が組み立てる）。
--   何度流しても同じ（未登録なら登録、登録済みで本文が同じなら何もしない、本文が違えば新しい版）。
--
--   実行: Cloud SQL Studio にそのまま貼る／ローカルは
--         docker compose run --rm ops sql /v3/286_license_gas_templates.sql
--   止めるとき: UPDATE v3.document_templates SET is_active = false WHERE template_key = 'license_termination';
-- =====================================================================

BEGIN;

DO $do$
DECLARE
  html constant text := $tpl$<!-- license_termination r1 -->
<!--
  解除合意書（license_termination）。原契約を合意で解除し、在庫販売期間と清算を定める。
  ライセンス契約の作成ツール（GAS。gas/license/templates/TERMINATE.html）のひな形を、システムの差し込み（Handlebars）に直したもの。
  項目はひな形の宣言（variables。infra/v3/tools/make-template-sql.mjs）で、相手先・自社・番号・日付は自動、ほかは画面で入れる。
  文言を直すときは GAS の側も合わせる。本番へは infra/v3/286 が運ぶ。
-->
<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="utf-8">
<title>{{DOC_NO}} 解除合意書</title>
<style>
@page { size: A4 portrait; margin: 14mm 16mm 13mm; }
body { font-family: "Noto Sans JP","Yu Gothic","Hiragino Sans","Meiryo",sans-serif; font-size: 8.5pt; line-height: 1.6; color: #1c1c1c; margin: 0; }
p { margin: 0 0 1.6mm; }
h1 { font-size: 19pt; margin: 0; letter-spacing: .04em; }
.title-en { font-size: 7pt; color: #777777; margin: 0 0 3mm; letter-spacing: .08em; }
table { width: 100%; border-collapse: collapse; }
td, th { padding: 1mm 1.5mm; vertical-align: top; text-align: left; font-weight: normal; }
.meta td { border-top: 1px solid #222222; border-bottom: 1px solid #bebebe; }
.k { color: #888888; font-weight: bold; letter-spacing: .06em; }
.parties { margin: 1.5mm 0 3mm; }
.parties td { width: 50%; border-top: 1px solid #222222; border-bottom: 1px solid #bebebe; padding: 1.5mm; }
.name { font-weight: bold; }
h2 { font-size: 10pt; margin: 4mm 0 1.5mm; padding-bottom: .6mm; border-bottom: 1px solid #222222; }
h2 .no { color: #999999; font-size: 8.5pt; }
h2 .en { color: #777777; font-size: 7pt; font-weight: normal; letter-spacing: .04em; }
.kv td { border-bottom: 1px solid #d0d0d0; }
.kv tr.first td { border-top: 1px solid #555555; }
.kv td.key { width: 24%; background: #f5f5f5; font-weight: bold; }
.grid th { background: #f2f2f2; font-weight: bold; border-top: 1px solid #555555; border-bottom: 1px solid #999999; }
.grid td { border-bottom: 1px solid #d0d0d0; }
.lead { color: #555555; }
.sign { margin-top: 5mm; }
.sign td { width: 50%; border-top: 1px solid #222222; padding: 1.5mm 1.5mm 2mm; }
.box td { border: 1px solid #999999; height: 16mm; vertical-align: middle; }
.box td.lbl { width: 24%; border: none; color: #555555; height: auto; }
.box td.day { height: 7mm; }
.box td.seal { width: 14mm; text-align: center; color: #aaaaaa; border-left: none; }
.box td.pname { border-right: none; }
/* 章の番号（01, 02 …）。出ない章は数えない。 */
body { counter-reset: sec; }
h2 { counter-increment: sec; }
h2 .no::before { content: counter(sec, decimal-leading-zero); }
td.pre { white-space: pre-wrap; }
</style>
</head>
<body>
<h1>解除合意書</h1>
<p class="title-en">TERMINATION AGREEMENT ／ ボードゲーム</p>
<table class="meta"><tr><td><span class="k">ISSUED</span>　<b>{{formatDate ISSUE_DATE}}</b></td><td><span class="k">NO.</span>　<b>{{DOC_NO}}</b></td><td><span class="k">REF</span>　<b>{{TARGET_AGREEMENT_NO}}</b></td></tr></table>
<table class="parties"><tr>
<td><span class="k">LICENSOR / 許諾者</span><br><span class="name">{{LICENSOR_NAME}}</span><br>{{LICENSOR_ADDRESS}}<br>{{LICENSOR_REP}}</td>
<td><span class="k">LICENSEE / 被許諾者</span><br><span class="name">{{COMPANY_NAME}}</span><br>{{COMPANY_ADDRESS}}<br>{{COMPANY_REP}}</td>
</tr></table>
<p>許諾者と被許諾者は、下記の原契約を合意により解除することとし、以下のとおり合意する。</p>
<h2><span class="no"></span>　原契約　<span class="en">ORIGINAL AGREEMENT</span></h2>
<table class="kv">
<tr class="first"><td class="key">原契約</td><td>{{TARGET_AGREEMENT_TITLE}}（{{TARGET_AGREEMENT_NO}}）</td></tr>
<tr><td class="key">現在の期間満了日</td><td>{{formatDate CURRENT_END_DATE}}</td></tr>
</table>
<h2><span class="no"></span>　合意の内容　<span class="en">TERMS</span></h2>
<table class="kv">
<tr class="first"><td class="key">合意解除</td><td>原契約を、{{formatDate TERMINATION_DATE}}（以下「解除日」という。）をもって、将来に向かって合意により解除する。原契約が基本契約であるときは、これに基づく個別条件書も、解除日をもって終了する。</td></tr>
<tr><td class="key">在庫販売期間</td><td>{{SELL_OFF_PERIOD}}</td></tr>
<tr><td class="key">在庫の販売</td><td>被許諾者は、解除日に製造済みの対象製品の在庫（解除日に製造に着手していたものを含む。）を、解除日から上記の在庫販売期間、販売することができる。期間が「なし」のときは、解除日以後、販売しない。被許諾者は、解除日から30日以内に在庫数を許諾者に報告し、在庫販売期間の満了後に最終の報告を行う。在庫の販売に係る許諾料は、原契約の定めにより算定し、支払う。</td></tr>
<tr><td class="key">清算</td><td>{{SETTLEMENT_TERMS}}　解除日までに生じた許諾料の報告及び支払の義務は、解除後も存続する。</td></tr>
<tr><td class="key">再許諾先の取扱い</td><td>被許諾者は、原契約に基づく再許諾先及び他社販売の販売者に解除を通知し、在庫の販売及び清算について本合意と同じ取扱いを求める。</td></tr>
<tr><td class="key">存続条項</td><td>原契約（基本契約があるときは基本契約を含む。）において契約終了後も効力を有すると定められた条項は、解除後もなお効力を有する。</td></tr>
<tr><td class="key">清算条項</td><td>許諾者及び被許諾者は、本合意に定めるもののほか、原契約に関し、両者間に何らの債権債務がないことを相互に確認する。</td></tr>
</table>
<p class="lead">許諾者及び被許諾者は、本書の成立を証するため、本書の電磁的記録を作成し、各自電子署名を施して保管する。書面により締結する場合は本書2通を作成し、記名押印のうえ各1通を保有する。</p>
<table class="sign"><tr>
<td><span class="k">LICENSOR / 許諾者</span>
<table class="box"><tr><td class="lbl">署名日</td><td class="day" colspan="2"></td></tr>
<tr><td class="lbl">記名<br>署名／押印</td><td class="pname">{{LICENSOR_NAME}}<br>{{LICENSOR_REP}}</td><td class="seal">印</td></tr></table></td>
<td><span class="k">LICENSEE / 被許諾者</span>
<table class="box"><tr><td class="lbl">署名日</td><td class="day" colspan="2"></td></tr>
<tr><td class="lbl">記名<br>署名／押印</td><td class="pname">{{COMPANY_NAME}}<br>{{COMPANY_REP}}</td><td class="seal">印</td></tr></table></td>
</tr></table>
</body>
</html>
$tpl$;
  vars constant jsonb := '[{"name":"DOC_NO","label":"書類番号","group":"I. 当事者","dbField":"auto.docNumber","noGuess":true},{"name":"ISSUE_DATE","label":"作成日","type":"date","group":"I. 当事者","required":true,"dbField":"auto.today","noGuess":true},{"name":"LICENSOR_NAME","label":"許諾者（相手方）の名称","group":"I. 当事者","required":true,"from":"condition.counterparty.name"},{"name":"LICENSOR_ADDRESS","label":"許諾者（相手方）の住所","type":"textarea","group":"I. 当事者","from":"condition.counterparty.address"},{"name":"LICENSOR_REP","label":"許諾者（相手方）の代表者","group":"I. 当事者","dbField":"vendor.vendor_rep_line","noGuess":true},{"name":"COMPANY_NAME","label":"被許諾者（自社）の名称","group":"I. 当事者","from":"company.name"},{"name":"COMPANY_ADDRESS","label":"被許諾者（自社）の住所","group":"I. 当事者","from":"company.address"},{"name":"COMPANY_REP","label":"被許諾者（自社）の代表者","group":"I. 当事者","from":"company.rep"},{"name":"TARGET_AGREEMENT_NO","label":"原契約の番号","group":"II. 原契約","required":true,"noGuess":true,"helpText":"変更・不更新・解除の対象の契約（個別条件書か基本契約）の番号"},{"name":"TARGET_AGREEMENT_TITLE","label":"原契約の件名","group":"II. 原契約","required":true,"noGuess":true},{"name":"CURRENT_END_DATE","label":"現在の期間満了日","type":"date","group":"II. 原契約","noGuess":true},{"name":"TERMINATION_DATE","label":"解除日","type":"date","group":"III. 解除","required":true,"noGuess":true},{"name":"SELL_OFF_PERIOD","label":"在庫販売期間","group":"III. 解除","default":"なし","placeholder":"解除日から6か月間","noGuess":true},{"name":"SETTLEMENT_TERMS","label":"清算の内容","type":"textarea","group":"III. 解除","default":"原契約の定めによる。","noGuess":true}]'::jsonb;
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
   WHERE t.template_key = 'license_termination';
  IF tpl_id IS NULL THEN
    INSERT INTO v3.document_templates (template_key, label, category, number_prefix, is_active)
    VALUES ('license_termination', '解除合意書（ライセンス）', base_category, 'LTM', true)
    RETURNING id INTO tpl_id;
  ELSE
    UPDATE v3.document_templates SET number_prefix = COALESCE(number_prefix, 'LTM'), is_active = true WHERE id = tpl_id;
  END IF;
  IF cur IS NOT DISTINCT FROM html THEN
    RAISE NOTICE '286: 解除合意書（ライセンス）は登録済み（本文も同じ）。何もしません';
    RETURN;
  END IF;
  SELECT COALESCE(max(version_no), 0) + 1 INTO next_no
    FROM v3.document_template_versions WHERE template_id = tpl_id;
  INSERT INTO v3.document_template_versions (template_id, version_no, html_source, variables, comment, created_by)
  VALUES (tpl_id, next_no, html, vars, '286: 解除合意書（ライセンス）', 'sql:286')
  RETURNING id INTO new_id;
  UPDATE v3.document_templates SET current_version_id = new_id WHERE id = tpl_id;
  RAISE NOTICE '286: 解除合意書（ライセンス）を版 % として登録しました（版id %）', next_no, new_id;
END
$do$;

COMMIT;

-- 確認
SELECT t.template_key AS キー, t.label AS 名前, t.number_prefix AS 採番, t.is_active AS 有効,
       v.version_no AS 版, length(v.html_source) AS 本文の長さ,
       (strpos(v.html_source, '<!-- license_termination r1 -->') > 0) AS 目印
  FROM v3.document_templates t
  LEFT JOIN v3.document_template_versions v ON v.id = t.current_version_id
 WHERE t.template_key = 'license_termination';
