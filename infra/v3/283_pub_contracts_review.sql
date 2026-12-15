-- =====================================================================
-- 283 著作物利用許諾契約書 出版用・独立版（pub_collected_license）r4：出版全般で使える形に（第1条〜第31条）
--
--   出版の契約書の見直し（2026-12。法務レビューの指摘の反映。法務部の確認前は配備の一覧に入れない）。
--   本文が違えば新しい版として入る。決定済みの文書は中身を凍らせてあるので、過去の PDF は変わらない。
--   戻すときは、ひとつ前の版へ current_version_id を向け直す。
--   ・画集専用（対象著作物明細方式）から出版全般へ。別紙「対象著作物明細」は任意（別紙なしなら要目の一覧で特定）。
--   ・明細の改訂は 乙が送信 → 甲の承認（10 営業日で承認とみなす）。許諾条件は明細の改訂では変わらない。
--   ・権利の帰属（第5条）を新設。媒体の限定・独占の内容・出版権（第80条第1項第1号・第2号）・未刊行・算定方式の特則・
--     終了後の措置（重ねて払わない・権利侵害のときは続けない）・従前の合意の 3 区分と文書の優先関係。
--
--   本文は infra/v3/templates/pub_collected_license.html（このファイルは infra/v3/tools/make-template-sql.mjs が組み立てる）。
--   何度流しても同じ（未登録なら登録、登録済みで本文が同じなら何もしない、本文が違えば新しい版）。
--
--   実行: Cloud SQL Studio にそのまま貼る／ローカルは
--         docker compose run --rm ops sql /v3/283_pub_contracts_review.sql
--   止めるとき: UPDATE v3.document_templates SET is_active = false WHERE template_key = 'pub_collected_license';
-- =====================================================================

BEGIN;

DO $do$
DECLARE
  html constant text := $tpl$<!-- pub_collected_license r4 -->
<!--
  著作物利用許諾契約書（出版用・独立版。pub_collected_license）。基本契約なしで単独で完結する出版の許諾契約。
  r3（2026-12）：画集・アンソロジー専用（収録作品リスト方式）から、出版全般で使える形に改めた（第1条〜第31条）。
    ・対象著作物は別紙「対象著作物明細」か、別紙を付さず要目の一覧で特定する（noAnnex）。
    ・明細の改訂は 乙が送信 → 甲の承認（10営業日で承認とみなす）。許諾条件は明細の改訂では変わらない。
    ・権利の帰属（第5条）を新設。媒体の限定・独占の内容・出版権（第80条第1項第1号・第2号）・未刊行・算定方式の特則を足した。
  本番へは infra/v3/283 が運ぶ（infra/v3/tools/make-template-sql.mjs で本文から作る）。法務部の確認前は配備の一覧に入れない。
  差し込みは pubTermsPatch＋collectedPatch（documents/pub-collected.ts）の値。
  末尾の別紙「対象著作物明細」は、listOnly のときだけ単体で出る（改訂明細の送付用。documents/pub-collected-store.ts）。
-->
<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="utf-8">
<title>{{docNo}} 著作物利用許諾契約書（出版用・独立版）</title>
<style>
  @page { size: A4; margin: 14mm 14mm 16mm 14mm; }
  * { box-sizing: border-box; }
  body { font-family: "Noto Sans CJK JP", "Noto Sans JP", sans-serif; font-size: 8.6pt; line-height: 1.55; color: #222; margin: 0; }
  .runhead { text-align: right; font-size: 6.5pt; letter-spacing: .08em; color: #888; margin-bottom: 4mm; }
  h1 { font-size: 20pt; margin: 0; letter-spacing: .04em; }
  .sub { font-size: 8pt; letter-spacing: .12em; color: #666; margin: 1mm 0 3mm; }
  .meta { display: flex; justify-content: space-between; border-top: 1.4px solid #222; border-bottom: 1px solid #bbb; padding: 1.5mm 0; font-size: 8pt; margin-bottom: 3mm; }
  .meta b { font-size: 6.5pt; letter-spacing: .1em; color: #666; margin-right: 3mm; font-weight: 500; }
  .parties { display: flex; gap: 6mm; margin-bottom: 3mm; }
  .parties > div { flex: 1; }
  .plabel { font-size: 6.5pt; letter-spacing: .1em; color: #666; border-bottom: 1px solid #bbb; margin-bottom: 1mm; }
  .pname { font-weight: 700; }
  p.lead { margin: 2mm 0 3mm; }
  h2 { font-size: 10pt; margin: 5mm 0 1.5mm; padding-bottom: 1mm; border-bottom: 1px solid #222; break-after: avoid; }
  h2 .no { margin-right: 2.5mm; }
  h2 .en { font-size: 6.5pt; letter-spacing: .12em; color: #777; font-weight: 400; margin-left: 2mm; }
  table { width: 100%; border-collapse: collapse; }
  table.kv td { border-bottom: 1px solid #ddd; padding: 1.2mm 1.5mm; vertical-align: top; }
  table.kv td.k { width: 24mm; background: #f2f2f2; font-weight: 700; white-space: nowrap; }
  table.list { font-size: 8pt; }
  table.list th { background: #f2f2f2; font-weight: 700; text-align: left; padding: 1.2mm 1.5mm; border-bottom: 1px solid #999; }
  table.list td { padding: 1.2mm 1.5mm; border-bottom: 1px solid #ddd; vertical-align: top; }
  table.list td.med { white-space: nowrap; }
  table.list td.med span { display: block; font-size: 7.4pt; color: #444; }
  table.list tr.subrow td { border-bottom: 1px solid #bbb; color: #444; font-size: 7.6pt; padding-top: 0; }
  tr, td { break-inside: avoid; }
  .note { font-size: 7.6pt; color: #444; }
  ol.tok { margin: 0; padding-left: 4.5mm; }
  /* 署名欄：クラウドサイン入力用に12pt・広い行間 */
  .sign { display: flex; gap: 6mm; margin-top: 6mm; break-inside: avoid; }
  .sign > div { flex: 1; }
  .sign table td { font-size: 12pt; line-height: 2.2; padding: 1.5mm 2mm; border-bottom: 1px solid #ccc; vertical-align: middle; }
  .sign table td.k { width: 26mm; font-size: 9pt; color: #555; }
  .seal { float: right; width: 15mm; height: 15mm; border: 1px solid #bbb; border-radius: 50%; text-align: center; line-height: 15mm; font-size: 8pt; color: #aaa; }
  .foot { text-align: right; font-size: 6.5pt; color: #888; margin-top: 4mm; }
  .annex { break-before: page; }
  .annex-head { display: flex; justify-content: space-between; align-items: baseline; border-bottom: 1.4px solid #222; padding-bottom: 1.5mm; margin-bottom: 2mm; }
  .annex-head h1 { font-size: 15pt; }
  .rev { font-size: 9pt; }
  .rev b { font-size: 6.5pt; letter-spacing: .1em; color: #666; font-weight: 500; margin: 0 1.5mm 0 4mm; }
  .art h3 { font-size: 9pt; margin: 3mm 0 .8mm; break-after: avoid; }
  .art p { margin: 0 0 .8mm; text-align: justify; }
  .art p.indent { padding-left: 4mm; }
  .pending { border: 0.3mm solid #999; padding: 4mm; margin: 3mm 0; font-size: 10pt; }
</style>
</head>
<body>

{{#unless listOnly}}
<div class="runhead">ARC-LICENSE / STANDALONE / PUBLISHING</div>
<h1>著作物利用許諾契約書</h1>
<div class="sub">COPYRIGHT LICENSE AGREEMENT ／ PUBLISHING LICENSE ／ 出版用（独立版）</div>
<div class="meta">
  <span><b>ISSUED</b>{{formatDateDot signDate}}</span>
  <span><b>NO.</b>{{docNo}}</span>
  <span><b>TYPE</b>単独契約（基本契約なし）</span>
</div>

<div class="parties">
  <div>
    <div class="plabel">LICENSOR ／ 許諾者（甲）</div>
    <div class="pname">{{licensorName}}</div>
    <div>{{licensorAddress}}</div>
    {{#if licensorRep}}<div>{{licensorRep}}</div>{{/if}}
    {{#if licensorInvoiceNo}}<div>登録番号 {{licensorInvoiceNo}}</div>{{/if}}
  </div>
  <div>
    <div class="plabel">LICENSEE ／ 被許諾者（乙）</div>
    <div class="pname">{{licenseeName}}</div>
    <div>{{licenseeAddress}}</div>
    {{#if licenseeRep}}<div>{{licenseeRep}}</div>{{/if}}
    {{#if licenseeInvoiceNo}}<div>登録番号 {{licenseeInvoiceNo}}</div>{{/if}}
  </div>
</div>

<p class="lead">{{licensorName}}（以下「甲」という。）と{{licenseeName}}（以下「乙」という。）は、甲が権利を有する著作物を用いた出版物の出版について、以下のとおり契約（以下「本契約」という。）を締結する。本契約は、第1章の要目、第2章の契約条項{{#if noAnnex}}および第3章の特約事項{{else}}、第3章の特約事項および別紙「対象著作物明細」{{/if}}からなる。</p>

<h2><span class="no">第1章</span>要目<span class="en">KEY TERMS</span></h2>
<p class="note">一覧の1行が対象出版物1点。{{#if noAnnex}}対象著作物は「対象著作物・利用範囲」欄により特定する（第4条第1項）。{{else}}各対象出版物に用いる著作物は、別紙「対象著作物明細」（第4条により改訂したものを含む。）に定める。{{/if}}「紙」「電子」欄は媒体ごとの料率と独占・非独占の別を示し、「—」はその媒体の許諾が無いことを示す（第3条）。</p>
<table class="list">
  <tr><th style="width:6mm">No.</th><th style="width:34mm">対象出版物名</th><th style="width:38mm">対象著作物・利用範囲</th><th style="width:26mm">著作権表示</th><th>第三者権利</th><th style="width:19mm">紙</th><th style="width:19mm">電子</th></tr>
  {{#each titles}}
  <tr>
    <td>{{no}}</td><td><b>{{#if edition}}{{edition}}{{else}}{{title}}{{/if}}</b></td><td>{{#if edition}}{{title}}{{else}}{{#if ../noAnnex}}同左（全部）{{/if}}{{/if}}</td><td>{{copyright}}</td><td>{{thirdParty}}</td><td class="med">{{printRate}}{{#if hasPrint}}<span>{{printExclusivity}}</span>{{/if}}</td><td class="med">{{digitalRate}}{{#if hasDigital}}<span>{{digitalExclusivity}}</span>{{/if}}</td>
  </tr>
  <tr class="subrow"><td></td><td colspan="6">許諾期間 {{#if hasTerm}}{{term}}{{else}}—{{/if}}{{#if noteBrief}} ／ 備考 {{noteBrief}}{{else}}{{#if note}} ／ 備考 {{note}}{{/if}}{{/if}}</td></tr>
  {{/each}}
  {{#unless titles.length}}<tr><td></td><td colspan="6">（対象出版物がありません。条件明細を選んでください）</td></tr>{{/unless}}
</table>
<table class="kv" style="margin-top:2mm">
  <tr><td class="k">対象著作物明細</td><td>{{#if noAnnex}}なし（要目の一覧により特定。第4条第1項）{{else}}別紙のとおり。改訂案の送信時期：{{listTiming}}（第4条第2項）{{/if}}</td></tr>
  <tr><td class="k">許諾地域・言語</td><td>{{region}} ／ {{language}}</td></tr>
  <tr><td class="k">算定方式</td><td>紙：税抜定価 × 印税対象部数（発行部数）× 料率 ／ 電子：乙の受領額（税抜）× 料率（第14条。一覧の備考欄または特約事項に別の定めがあるものを除く）</td></tr>
  <tr><td class="k">支払時期</td><td>紙：{{#if v5PrintPayText}}{{v5PrintPayText}}{{else}}刷ごとに、当該刷の刊行日（増刷は発行日）を含む月の翌月末日までに支払う。{{/if}}<br>電子：{{#if v5DigitalPayText}}{{v5DigitalPayText}}{{else}}1月〜3月、4月〜6月、7月〜9月および10月〜12月を集計期間とし、配信事業者から受領した報告に基づき、当該集計期間の翌四半期の末日までに支払う。{{/if}}（第15条）</td></tr>
  <tr><td class="k">更新</td><td>一覧の許諾期間に更新しない旨の記載がある対象出版物を除き、期間満了の3か月前までに書面による終了の通知がないときは、同一条件で{{renewPeriod}}ごとに更新（第23条）</td></tr>
  <tr><td class="k">校正・承認の対象</td><td>{{supervision}}（第9条）</td></tr>
  <tr><td class="k">第三者権利の処理</td><td>{{#if thirdPartyByLicensee}}乙が行う（第16条第4項A）{{else}}甲が行う（第16条第4項B）{{/if}}{{#unless noAnnex}}。別紙の備考欄に著作物ごとの定めがあるものは、その定めによる{{/unless}}</td></tr>
  <tr><td class="k">税務</td><td>消費税：外税 ／ 源泉徴収：{{#if withholding}}あり{{else}}なし{{/if}} ／ 適格請求書発行事業者：{{#if licensorInvoiceNo}}登録（{{licensorInvoiceNo}}）{{else}}未登録{{/if}}</td></tr>
  <tr><td class="k">振込先</td><td>{{#if hasBank}}{{BANK_INFO}} ／ {{/if}}振込手数料：乙負担</td></tr>
  <tr><td class="k">通知先</td><td>甲：{{licensorContact}}<br>乙：{{licenseeContact}}</td></tr>
  <tr><td class="k">準拠法・管轄</td><td>日本法 ／ 東京地方裁判所（第一審専属）</td></tr>
</table>

<h2><span class="no">第2章</span>契約条項<span class="en">TERMS AND CONDITIONS</span></h2>
<div class="art">

<h3>第1条（目的）</h3>
<p>本契約は、甲が乙に対し、本著作物の全部または一部を用いた対象出版物の企画、制作、出版、配信、販売その他これらに付随する利用を許諾するにあたり、その条件および甲乙間の権利義務を定める。</p>
<p>2 甲に対する執筆、翻訳、イラストの制作、監修その他の業務の委託は、本契約に別段の定めがある場合を除き本契約の対象外とし、乙が別途発行する発注書または別途締結する業務委託契約による。当該業務の委託に適用される法令に取引条件の明示、支払期日その他の定めがあるときは、その法令に従う。</p>

<h3>第2条（定義）</h3>
<p>本契約において、次の各号の用語の意義は、当該各号に定めるところによる。</p>
<p class="indent">(1)「本著作物」　要目の一覧または別紙「対象著作物明細」において特定された文章、漫画、イラスト、写真、図表その他の著作物</p>
<p class="indent">(2)「対象出版物」　本著作物の全部または一部を用いて制作される出版物であって、要目の一覧に記載されたもの</p>
<p class="indent">(3)「許諾媒体」　紙媒体、電子書籍その他要目の一覧において利用を許諾された媒体（一覧の「紙」「電子」欄が「—」の媒体を含まない。）</p>
<p class="indent">(4)「改訂明細」　第4条により改訂され、甲乙間で合意された対象著作物明細</p>
<p class="indent">(5)「営業日」　土曜日、日曜日、国民の祝日および12月29日から翌年1月3日までの日を除く日</p>

<h3>第3条（利用許諾）</h3>
<p>甲は乙に対し、要目に定める地域・言語・期間において、本著作物を対象出版物として、許諾媒体により複製し、頒布し、公衆送信し（電子書籍の配信をいう。）、その他対象出版物の制作・販売に必要な方法で利用することを許諾する。本条の許諾は、許諾媒体および要目または特約事項に定める利用形態に限り、それ以外の媒体または利用形態には及ばない。</p>
<p>2 独占・非独占の別は、要目の一覧の「紙」「電子」欄による。独占とある媒体について、甲は、当該対象出版物の許諾期間中、要目に定める地域・言語において、本著作物を同一の媒体による出版物（本著作物の一部が対象出版物に収録される場合は、対象出版物と同一または類似の構成でこれと競合する出版物）として自ら出版または配信せず、第三者にこれを許諾しない。ただし、要目または特約事項において甲に留保した利用、および対象出版物と競合しない方法による甲の利用（個々の著作物の展示、商品化、自己の作品紹介への掲載等）を妨げない。独占は、第6項により出版権を設定する場合を除き、独占的利用許諾とする。</p>
<p>3 乙は、印刷、製造、流通、配信その他対象出版物の制作・販売に必要な範囲で第三者に委託し、または再許諾できる。乙は、再許諾先に本契約と同等の義務を課し、その行為について甲に対し責任を負う。</p>
<p>4 第1項の許諾には、対象出版物の広告宣伝・販売促進のための書影および本著作物の一部の利用を含み、その対価は無償とする。</p>
<p>5 翻訳版の出版・配信、映像化、商品化、原画展その他の二次的な利用は、要目または特約事項に許諾の定めがある場合を除き本契約の対象外とし、別途の合意による。著作権法第27条および第28条の権利は、甲または正当な権利者に留保される。</p>
<p>6 要目の一覧の備考欄または特約事項に「出版権設定」とある対象出版物について、甲は乙に対し、独占とある許諾媒体の範囲で、紙媒体につき著作権法第80条第1項第1号の、電子書籍につき同項第2号の出版権を設定する（設定する媒体について特約事項に定めがあるときは、その定めによる。）。この場合、次の各号による。</p>
<p class="indent">(1) 出版権の存続期間は、当該対象出版物の許諾期間とする。</p>
<p class="indent">(2) 同法第81条の出版の時期および継続して出版する義務は、同条ただし書の別段の定めとして、第11条および第12条による。</p>
<p class="indent">(3) 乙は、紙媒体について改めて複製しようとするときは、その都度あらかじめ著作者に通知する（同法第82条第2項）。甲が著作者でないときは、乙は甲に通知し、甲がこれを著作者に伝える。</p>
<p class="indent">(4) 甲は、乙が同法第80条第3項により第三者に複製または公衆送信を許諾することを承諾する。</p>
<p class="indent">(5) 同法第80条第2項に定める全集その他の編集物への収録は、同項の定めによる。</p>
<p class="indent">(6) 甲は出版権の設定の登録に協力し、出版権が消滅したときは乙が抹消の登録に協力する。</p>

<h3>第4条（対象著作物の特定および変更）</h3>
<p>本契約の対象となる著作物は、別紙「対象著作物明細」（別紙を付さないときは、要目の一覧の「対象著作物・利用範囲」欄）に記載されたものに限る。別紙を付さない場合でも、甲乙は、本条により対象著作物明細を作成し、以後これによることができる。</p>
<p>2 甲または乙は、本著作物の追加、削除、差替えその他対象著作物明細の変更を希望するときは、相手方に変更の内容を提示する。乙は、変更の内容を反映し、改訂番号および日付を付した対象著作物明細の改訂案を、要目に定める時期その他適切な時期に、PDFその他の電磁的記録により（電子メールに添付して送信する方法を含む。）甲に送信する。</p>
<p>3 改訂案は、甲が書面または電磁的方法（電子メールを含む。）により承認した時に、改訂明細として効力を生じ、本契約の内容となる。甲が改訂案の受領（要目の通知先の電子メールアドレスへの到達を含む。）後10営業日以内に異議を申し出ないときは、当該期間の満了の時に甲が承認したものとみなす。改訂明細は、署名または記名押印を要しない。</p>
<p>4 前項にかかわらず、次の各号による。</p>
<p class="indent">(1) 許諾料、許諾期間、独占・非独占の別、許諾地域・言語その他要目に定める許諾条件は、対象著作物明細の改訂によっては変更されず、その変更は甲乙の明示の合意（書面または電磁的記録による。）による。</p>
<p class="indent">(2) 甲以外の者が権利を有する著作物を追加したときは、乙は、第16条第4項により必要な許諾が取得されるまで、当該著作物の利用を開始しない。</p>
<p>5 誤記の訂正、管理番号の付与その他許諾の範囲および甲乙の権利義務に影響しない変更は、乙から甲への通知により効力を生じる。</p>
<p>6 本契約締結時の別紙および本条により合意された対象著作物明細が複数あるときは、日付が最も新しいものを最終の合意とし、それ以前のものに代わる。日付が同一のものが複数あるときは、改訂番号が最も大きいものによる。</p>
<p>7 許諾料は対象出版物ごとに第14条により算定し、本著作物の数の増減によって変動しない。ただし、要目の一覧の備考欄または特約事項に収録点数に応じた定めがあるときは、その定めによる。</p>
<p>8 改訂明細により削除された著作物について、乙は、当該改訂明細が効力を生じた日以後、新たな複製（増刷を含む。）をせず、電子書籍については、効力を生じた日から60日以内に当該著作物を除いた版に差し替える。ただし、同日までに製造した在庫（製造に着手したものを含む。）の販売、および同日までに電子書籍を購入した者に対する再ダウンロードその他の利用の維持を妨げない。削除が第三者の権利の侵害または権利処理の不備によるときは、本項ただし書によらず、第25条第3項による。</p>
<p>9 各当事者は、送信し、または受領した改訂案および改訂明細を保管する。乙は、別紙の改訂履歴に、各改訂明細の日付、改訂番号および合意の記録（承認の日または第3項によるみなし承認の日）を記載する。</p>

<h3>第5条（権利の帰属）</h3>
<p>本著作物に係る著作権その他の権利は、甲または正当な権利者に留保され、本契約による利用許諾によって乙に移転しない。</p>
<p>2 対象出版物の制作に際して乙が独自に制作し、または適法に権利を取得した編集著作物、装丁、デザイン、組版データ、販売促進用の素材その他の制作物に係る権利は、乙または当該制作物の正当な権利者に帰属する。本契約の終了後に甲が本著作物を自ら利用し、または第三者に利用させる場合でも、これらの制作物の利用には乙の許諾を要する。</p>
<p>3 前項は、本著作物に係る甲または第三者の権利に影響せず、乙による本著作物の利用は、本契約に定める許諾の範囲に従う。</p>
<p>4 対象出版物の制作に伴い新たに作成される翻訳その他の二次的著作物の権利の帰属および利用の条件は、要目、特約事項または別途の契約に定める。</p>

<h3>第6条（著作者人格権の尊重）</h3>
<p>乙は、本著作物の著作者の著作者人格権を尊重し、著作者の意思と本著作物の趣旨に配慮する。乙は、要目または甲の希望に従い著作者の氏名（筆名を含む。）を表示し、著作者の名誉または声望を害する方法で本著作物を利用しない。</p>
<p>2 誤字脱字の訂正、表記の統一、トリミング、レイアウト・判型・色調の調整その他対象出版物の制作に通常必要な範囲の修正は、本著作物の趣旨を損なわない範囲で行うことができる。これを超えて本著作物の内容を実質的に変更するときは、乙は甲の事前の承諾を得る。</p>
<p>3 甲は、自らが著作者である本著作物について、乙が前2項に従って行う利用および修正に対し、著作者人格権を行使しない。</p>
<p>4 甲以外に本著作物の著作者があるときは、甲は、第16条第4項により甲が権利の処理を行う著作物について、乙が第1項および第2項に従って行う利用および修正に対する当該著作者の同意を得る。それ以外の著作物については、甲は本条の内容を当該著作者に伝え、その意向を乙に取り次ぐ。</p>

<h3>第7条（生成AIの利用）</h3>
<p>甲は乙に対し、本著作物（甲が第三者に制作させた部分を含む。）が生成AI（指示に応じて文章、画像その他の表現を自動的に生成する人工知能技術をいう。）により生成された表現（生成AIによる翻訳および文章の書換えを含む。）を含まないことを表明し、保証する。ただし、特約事項にその範囲と方法を明記したものを除く。誤字脱字の確認、文字の読取り、索引の作成、資料の検索、表現を生成しない画像処理その他、表現そのものを生成しない補助的な利用は、生成AIの利用に当たらない。</p>
<p>2 甲が前項に違反したときは、乙は、差替えもしくは修正の請求、当該対象出版物に係る許諾の解除、および損害（回収、廃棄、再制作の費用を含む。）の賠償の請求ができる。ただし、当該対象出版物の刊行前であって、第三者の権利の侵害その他第三者との紛争が生じていない場合において、甲が自ら違反を発見して申告し、相当の期間内に差替えまたは修正を完了したときは、甲の責任はそのために乙に生じた費用に限る（甲に故意があるときを除く。）。</p>
<p>3 乙は、甲の書面による事前の承諾なく、本著作物を生成AIその他のAIシステムの学習用データとして利用し、または第三者に提供しない。乙は、公表前の本著作物を外部の生成AIサービスに入力するときは、入力した情報が当該サービスの学習に利用されず、かつ秘密が保持されるものに限る。乙は、再許諾先および委託先にも同等の制限を課す。</p>

<h3>第8条（企画および制作）</h3>
<p>乙は、要目および第9条に従い、自己の責任と費用で対象出版物を企画・制作し、仕様、構成、デザイン、収録順その他の制作内容を決定する。</p>

<h3>第9条（校正および承認）</h3>
<p>乙は、要目に定める校正・承認の対象を甲に提示する。甲は、受領後10営業日以内に回答し、合理的な理由なく承認を拒まない。</p>
<p>2 前項の期間内に回答がないときは、承認したものとみなす。</p>
<p>3 書名、著作者名、著作権表示その他の表示の確認は、前2項による。専門的な内容の検証、修正の指示その他の監修の業務を乙が甲に依頼するときは、第1条第2項による。</p>

<h3>第10条（素材の提供および管理）</h3>
<p>甲は、原稿、画像データ、翻訳の底本その他の素材を、甲乙が別に定める期日および方法により乙に提供する。原画その他の有体物を乙に貸与するときは、乙は善良な管理者の注意をもって保管し、使用後速やかに甲に返却する。乙の責めに帰すべき事由により滅失または毀損したときは、乙は甲と協議のうえ相当の補償をする。</p>
<p>2 乙は、提供を受けた電子データを、対象出版物の制作、販売および改訂ならびに本契約の履行の記録のために保管することができる。乙は、本契約の終了後、甲の求めがあるときは、第25条による販売および購入者の利用の維持に必要なもの、ならびに法令上または紛争への対応上保存を要するものを除き、当該データを消去する。</p>

<h3>第11条（出版および販売）</h3>
<p>乙は、対象出版物の価格、発行部数、仕様、販路、販売方法および時期を自らの裁量で決定する。ただし、本著作物の価値または甲の名誉・信用を著しく損なう態様では販売しない。</p>
<p>2 乙は、発売前に、発売予定日、予定部数および販売地域の概要を甲に通知する。</p>
<p>3 許諾地域内で販売した対象出版物が越境EC等により許諾地域外に流通しても、乙が意図的に助長したものでない限り、許諾地域の違反とはしない。</p>

<h3>第12条（未刊行および販売終了）</h3>
<p>乙が、要目の一覧の備考欄または特約事項に定める刊行期限（定めがないときは、当該対象出版物の許諾期間の開始日と、甲が刊行に必要な素材をすべて乙に提供した日のいずれか遅い日から2年を経過する日）までに対象出版物を刊行しないときは、甲は、60日以上の期間を定めて書面で刊行を催告することができる。その期間内に刊行されず、刊行時期の変更について甲乙の合意も成立しないときは、甲は、当該対象出版物に係る許諾を終了できる。ただし、遅延が甲の責めに帰すべき事由または第22条の不可抗力によるときは、この限りでない。</p>
<p>2 許諾媒体ごとに、対象出版物を読者が通常の方法で購入できる状態（在庫の販売、受注による製造または配信による。）が実質的に失われ、乙に重版または再配信の予定がない状態が12か月続いたときは、甲は、乙に継続の意思を書面で確認できる。</p>
<p>3 乙が前項の確認の受領後45日以内に継続の意思を通知せず、または通知後6か月以内に重版、再配信等に着手しないときは、甲は、当該媒体に限り許諾を終了できる。</p>
<p>4 本条による許諾の終了は、他の許諾媒体および他の対象出版物に係る許諾に影響しない。</p>

<h3>第13条（重版、改訂版および新版）</h3>
<p>増刷および重版、誤植・誤記の訂正、組版・装丁・判型・色調の変更その他の軽微な修正、ならびに第4条による対象著作物明細の改訂は、本契約による。</p>
<p>2 仮題から正式な書名への変更、ISBNその他の書誌情報の確定および変更は、乙から甲への通知により行い、要目の一覧の記載は当該通知により改められたものとする。</p>
<p>3 内容を実質的に変更する増補または改訂、合本版、文庫版、新装版、続刊その他の新たな版は、甲の承諾を得て、要目の一覧への追加の合意または新たな契約による。許諾媒体以外の媒体による出版は、新たな許諾の合意を要する。</p>
<p>4 甲が前項の新たな版を第三者から出版しようとするときは、乙に優先交渉の機会を与える。</p>

<h3>第14条（許諾料）</h3>
<p>紙媒体の許諾料は、乙または再許諾先が発行する対象出版物の税抜定価に印税対象部数と要目の一覧の「紙」欄の料率を乗じた額とする。印税対象部数は発行部数（刷部数。受注による製造はその製造部数）とし、見本・献本・販促のための無償頒布分および製造時の破損分を除く。除いた部数は第15条の明細に記載し、要目の一覧の備考欄または特約事項にその上限の定めがあるときは、これによる。許諾料の支払後に生じた破損または返品によっては、支払済みの許諾料を減額しない。初版部数その他の個別の取り決めは、要目の一覧の備考欄による。</p>
<p>2 電子書籍の許諾料は、乙が配信事業者から当該対象出版物の電子書籍配信の対価として現実に受領した額（税抜）に、要目の一覧の「電子」欄の料率を乗じた額とする。乙が自ら読者に配信するときは、乙が読者から現実に受領した額（税抜）を受領した額とする。定額の読み放題その他対象出版物ごとの対価が定まらない配信およびセット販売については、配信事業者による算定または配分の額（これがないときは、乙が定価の比その他合理的な方法により按分した額）による。試し読みその他販売促進のための無償の配信には、許諾料は発生しない。</p>
<p>3 前2項にかかわらず、要目の一覧の備考欄または特約事項に、対象出版物または許諾媒体ごとに別の算定方式（実売部数、売上額、部数あたりの単価、固定額、収録点数あたりの単価、無償その他）の定めがあるときは、その定めによる。</p>
<p>4 要目の一覧の備考欄または特約事項に最低保証料、前払金または段階料率の定めがあるときは、その定めによる。前払金は、別段の定めがない限り、当該対象出版物について以後発生する許諾料に充当し、甲は返還を要しない。</p>
<p>5 乙は、紙媒体出版物の貸与および図書館等による電子書籍の貸出について、管理団体を通じて許諾し、使用料を受領することができる。甲への配分は、特約事項に定めがないときは、乙が受領した使用料に当該対象出版物の紙・電子の料率を乗じた額とする。</p>

<h3>第15条（支払、報告および監査）</h3>
<p>乙は、許諾料を要目に定める時期に支払う。配信事業者の報告の遅れ、読者への返金その他により集計期間の経過後に判明した増減は、判明した日の属する集計期間の許諾料で精算する。前条第3項の算定方式による許諾料の集計期間および支払期日は、その定めにより、定めがないときは電子書籍の例による。</p>
<p>2 乙は、支払の際、対象出版物ごとの刷部数・定価・ダウンロード数・受領額その他の算定根拠を記載した明細を甲に提出し、要目の振込先へ振り込んで支払う。支払うべき許諾料がない集計期間については、甲の求めがある場合を除き、明細の提出を省略できる。消費税は外税とし、要目に源泉徴収ありとあるときは法令に基づき源泉徴収を行う。甲は適格請求書発行事業者の登録状況とその変更を乙に通知する。</p>
<p>3 甲は、明細に疑義があるときは受領後12か月以内に申し出ることができ、乙は算定の根拠資料を合理的な範囲で開示する。甲は、年1回を限度として、30日前までの書面による通知のうえ、乙の通常の営業時間内に、通知日から遡って2年以内の期間について、自らまたは守秘義務を負う専門家により乙の帳簿その他の関係書類を監査できる。監査の費用は甲の負担とし、5%以上の過少支払が判明したときは合理的な監査費用を乙の負担とする。過少支払は乙が速やかに支払い、過払いは以後の支払と相殺し、または甲が返還する。</p>

<h3>第16条（表明保証および権利処理）</h3>
<p>甲は乙に対し、(1)本著作物について本契約の許諾に必要な権利を有し、または権利者から必要な権限を得ていること、(2)要目または別紙に開示したものを除き、乙の利用に第三者の追加の許諾や対価の支払を要しないこと、(3)本著作物が第三者の権利を侵害せず、法令・公序良俗に反しないことを表明し、保証する。</p>
<p>2 甲が前項に違反し第三者との紛争が生じたときは、甲は自己の責任と費用で解決し、乙の損害（合理的な弁護士費用を含む。）を賠償する。</p>
<p>3 乙が追加した素材、乙が行った改変（甲が提供した本著作物に既に存在した権利の瑕疵によるものを除く。）または乙が定めた仕様に起因する紛争は、乙が自己の責任と費用で解決する。紛争の原因が甲乙の双方にあるときは、それぞれの原因の程度に応じて負担する。</p>
<p>4 要目の一覧の「第三者権利」欄または別紙の「権利者」欄に甲以外の者が記載された権利の処理は、要目の定めにより次のとおりとする。ただし、別紙の備考欄に著作物ごとの定め（処理を行う当事者、処理済みである旨、追加の許諾を要しない旨または処理が未了である旨）があるときは、当該著作物についてはその定めによる。乙は、処理が未了の著作物を、処理が完了するまで利用しない。</p>
<p class="indent">A（乙が処理する場合）　乙が自らその権利者の許諾を取得し、甲はこれに協力する（権利者の連絡先その他甲の知る情報の提供を含む。）。甲は当該権利者に対する対価の支払について責任を負わず、第1項の保証は、乙が処理する当該権利には及ばない。ただし、甲は、当該著作物について甲の知る第三者の権利を要目または別紙に開示したことを保証する。</p>
<p class="indent">B（甲が処理する場合）　甲が当該権利者の許諾を取得し、当該権利者に対する対価の支払について乙に責任が及ばないことを保証する。</p>
<p>5 対象出版物について第三者から請求を受けた当事者は、速やかに相手方に通知する。責任を負う当事者がその防御と解決を主導し、相手方は合理的な範囲で協力する。責任を負う当事者は、相手方の事前の承諾なく、相手方の責任を認める内容の和解をしない。</p>

<h3>第17条（著作者名および著作権の表示）</h3>
<p>乙は、対象出版物（電子書籍を含む。）の奥付その他甲乙が合意した位置に、要目の一覧の「著作権表示」欄の表示を行う。著作者名の表示は第6条第1項による。著作物ごとの表示が必要な場合は、別紙の備考欄による。</p>

<h3>第18条（第三者による侵害への対応）</h3>
<p>本著作物または対象出版物に対する第三者の侵害を知ったときは、甲乙は相互に通知し協力して対処する。乙は、海賊版等の緊急の侵害について、甲に事後報告のうえ削除申請等の初動対応を行うことができる。</p>
<p>2 乙が削除申請、警告その他の対応を行うために必要なときは、甲は、権利を有することの証明、委任状の交付その他合理的な協力をする。訴訟その他の法的措置をとるときは、その主体および費用の負担を甲乙協議して定める。出版権を設定した対象出版物については、乙は出版権者として自ら差止めその他の請求をすることができる。</p>

<h3>第19条（秘密保持）</h3>
<p>各当事者は、本契約の有効期間中および終了後3年間、本契約に関して知り得た相手方の非公知の情報を、相手方の事前の承諾なく第三者に開示せず、本契約の目的以外に使用しない。ただし、乙が対象出版物の制作・販売・宣伝および再許諾に必要な範囲で使用する場合、委託先、弁護士、税理士等に必要な範囲で開示する場合、および法令等により開示を求められた場合を除く。</p>
<p>2 開示の時に既に公知であった情報、開示後に受領者の責めによらず公知となった情報、開示の時に受領者が既に保有していた情報、受領者が独自に開発した情報、および第三者から秘密保持義務を負わずに適法に取得した情報は、前項の情報に含まない。</p>

<h3>第20条（個人情報の取扱い）</h3>
<p>各当事者は、本契約に関して取得した相手方の個人情報を、個人情報の保護に関する法律その他の関係法令に従って適切に取り扱い、本契約の履行に必要な範囲でのみ利用する。乙は、甲が個人である場合、甲の氏名、筆名、住所、連絡先および口座情報を、本契約の締結・履行、対価の支払、税務手続、著作者名および著作権の表示ならびに本契約に関する連絡のために利用する。</p>
<p>2 乙は、甲の個人番号を、行政手続における特定の個人を識別するための番号の利用等に関する法律に従い、支払調書の作成その他法令に基づく個人番号関係事務のためにのみ取り扱う。</p>

<h3>第21条（譲渡禁止および承継）</h3>
<p>甲は、許諾期間中、乙の事前の書面承諾なく本著作物の著作権を譲渡し、または担保に供しない。各当事者は、相手方の承諾なく本契約上の地位・権利義務を第三者に譲渡しない。</p>
<p>2 合併、会社分割、相続等により権利義務が承継されたときは、承継人が本契約に拘束される。甲（甲の死亡その他甲自ら通知できないときは、その相続人その他の承継人）は、組織変更、甲の死亡その他権利者の変更を、知った日から速やかに乙に書面で通知する。乙は、承継人から権利の承継を証する資料の提出を受けるまで許諾料の支払を留保することができ、その間の遅延について責任を負わない。</p>

<h3>第22条（不可抗力）</h3>
<p>天災地変、戦争、感染症、通信障害、法令の改廃その他の不可抗力による履行遅滞・不能について、当事者は責任を負わない。ただし、金銭債務はこの限りでない。</p>
<p>2 不可抗力により履行が妨げられた当事者は、速やかに相手方に通知し、その影響を軽減するよう努める。不可抗力による履行の遅滞または不能が6か月を超えて続くときは、各当事者は、相手方に書面で通知して、本契約のうち影響を受ける対象出版物に関する部分を解除できる。</p>

<h3>第23条（契約期間および許諾期間）</h3>
<p>本契約の有効期間は、締結日から、要目の一覧に定める各対象出版物の許諾期間（次項により更新された期間を含む。）のうち最も遅く満了するものの満了日までとする。</p>
<p>2 各対象出版物の許諾期間および更新の有無は、要目の一覧による。一覧に更新しない旨の記載がある対象出版物を除き、許諾期間は、期間満了の3か月前までにいずれの当事者からも書面による終了の申入れがないときは、同一の条件で要目に定める期間ごとに更新され、以後も同様とする。</p>
<p>3 乙は、本契約の締結日以後、許諾期間の開始前であっても、対象出版物の制作、校正、予約の受付および広告宣伝を行うことができる。</p>

<h3>第24条（解除）</h3>
<p>各当事者は、相手方が本契約に違反し、15営業日以上の期間を定めた書面の是正要求に応じないときは、本契約の全部または当該違反に係る対象出版物に関する部分を解除できる。</p>
<p>2 相手方に、(1)破産・民事再生等の申立て、(2)差押え・不渡り等の信用悪化、(3)第26条の違反、(4)本契約の重大な違反であって是正することができないもののいずれかがあるときは、催告なく直ちに本契約の全部または一部を解除できる。</p>
<p>3 本著作物が第三者の権利を侵害することが判明し、相当の期間内に解消される見込みがないときは、乙は、催告なく、本契約のうち当該著作物を用いた対象出版物に関する部分を解除できる。</p>

<h3>第25条（契約終了後の措置）</h3>
<p>本契約または対象出版物に係る許諾が、期間満了（更新の拒絶によるものを含む。）、第12条第3項による終了または甲乙の合意により終了したときは、乙は次のとおり取り扱うことができる。</p>
<p class="indent">(1) 紙媒体　終了日に製造済みの在庫（終了日に製造に着手していたものを含む。）を、終了日から12か月間販売できる。乙は、終了日から30日以内に在庫数を甲に報告し、販売期間の満了後に最終の報告を行う。販売期間の満了後に残る在庫の処分は、甲から買取りの申出がある場合に協議するほか、乙が定める。</p>
<p class="indent">(2) 電子書籍　終了日以後の新規の販売および配信を停止する。終了日までの購入者に対する再ダウンロードその他の利用の維持は継続できる。</p>
<p class="indent">(3) 広告宣伝　第1号の販売に必要な範囲で、書影その他の広告宣伝を継続できる。</p>
<p class="indent">(4) 再許諾先　終了を再許諾先に通知し、前各号と同じ取扱いを求める。</p>
<p>2 前項の販売に係る許諾料は、本契約に定める算定方式による。ただし、既に許諾料の算定の対象となった部数について、重ねて許諾料を支払うことを要しない。終了前に生じた支払・報告義務は、終了後も存続する。</p>
<p>3 解除による終了、権利の瑕疵または第三者の権利侵害による終了のときは、在庫の販売および提供の継続の可否と期間を甲乙協議して定める。ただし、甲の責めに帰すべき事由により乙が解除したときは、乙は第1項の取扱いができる。いずれの場合も、第三者の権利を侵害する利用その他法令上許されない利用は、継続することができない。</p>
<p>4 第12条第1項により許諾が終了したときは、乙は当該対象出版物を刊行せず、甲から提供を受けた素材を第10条により返却し、または消去する。</p>

<h3>第26条（反社会的勢力の排除）</h3>
<p>各当事者は、自らならびにその役員および実質的に経営に関与する者が、暴力団、暴力団員、暴力団員でなくなった時から5年を経過しない者、暴力団準構成員、暴力団関係企業、総会屋等、社会運動等標ぼうゴロ、特殊知能暴力集団その他これらに準ずる者（以下「反社会的勢力」という。）に該当せず、反社会的勢力と社会的に非難されるべき関係を有しないこと、ならびに自らまたは第三者を利用して暴力的な要求行為、法的な責任を超えた不当な要求行為その他これらに準ずる行為を行わないことを、現在および将来にわたり表明し、確約する。</p>
<p>2 各当事者は、相手方が前項に違反したときは、何らの催告を要せず直ちに本契約を解除でき、解除によって相手方に生じた損害を賠償する責任を負わない。この場合でも、乙が解除したときは、法令に反しない限り、第25条第1項の取扱いを妨げない。</p>

<h3>第27条（損害賠償）</h3>
<p>当事者の一方が本契約に違反して相手方に損害を与えたときは、相手方に現実に生じた通常かつ直接の損害を賠償する。ただし、第7条、第16条、第19条、第20条もしくは第26条の違反により、または故意もしくは重大な過失により相手方に損害を与えたときは、当該違反と相当因果関係のある一切の損害（逸失利益および合理的な弁護士費用を含む。）を賠償する。</p>
<p>2 第7条第2項ただし書および第16条第2項から第4項までに責任の範囲または負担について別段の定めがあるときは、その定めが前項に優先する。</p>

<h3>第28条（従前の合意および優先関係）</h3>
<p>本著作物の対象出版物への利用に関する甲乙間の本契約締結前の合意の扱いは、対象となる契約その他の合意を特定して、特約事項に、(1)本契約をもって完全な合意とする、(2)従前の合意を本契約に切り替える、(3)従前の合意を維持し本契約を追加する、のいずれかを定める。</p>
<p>2 特約事項に前項の定めがないときは、書面または電磁的記録による従前の合意は存続し、本契約と抵触する部分は本契約が優先する。書面または電磁的記録によらない従前の合意は、本契約の締結をもって効力を失う。いずれの場合も、既に発生した債権債務は影響を受けない。</p>
<p>3 本契約を構成する文書の定めが抵触するときは、特約事項、要目、契約条項、対象著作物明細の順に優先する。対象著作物明細は、本著作物の特定、利用範囲、権利者、著作物ごとの権利処理および表示に関する事項についてのみ効力を有する。</p>

<h3>第29条（準拠法および合意管轄）</h3>
<p>本契約は日本法に準拠し、本契約に関する紛争は東京地方裁判所を第一審の専属的合意管轄裁判所とする。</p>

<h3>第30条（通知および協議）</h3>
<p>本契約に基づく通知は、要目に記載の通知先に対し、書面または電子メールで行う。各当事者は、通知先を変更したときは速やかに相手方に通知する。この通知を怠ったときは、従前の通知先に宛てた通知は、通常到達すべき時に到達したものとみなす。電子メールが送信の不能により届かなかったことを知った当事者は、書面その他の方法により改めて通知する。</p>
<p>2 本契約に定めのない事項は、当事者が誠実に協議して解決する。</p>

<h3>第31条（存続）</h3>
<p>本契約の終了後も、第5条、第6条、第7条第2項・第3項、第14条から第16条まで、第19条（同条に定める期間に限る。）、第20条、第25条、第26条第2項、第27条から第29条までおよび本条は、なお効力を有する。</p>
</div>

<h2><span class="no">第3章</span>特約事項<span class="en">SPECIAL TERMS</span></h2>
<ol class="tok">
  {{#each specialItems}}<li>{{this}}</li>{{/each}}
  <li>本契約は電子署名により締結し、電磁的記録をもって原本とする。</li>
</ol>

<div class="sign">
  <div>
    <div class="plabel">LICENSOR ／ 許諾者（甲）</div>
    <table>
      <tr><td class="k">署名日</td><td></td></tr>
      <tr><td class="k">記名</td><td>{{licensorName}}{{#if licensorRep}}<br>{{licensorRep}}{{/if}}<span class="seal">印</span></td></tr>
      <tr><td class="k">署名／押印</td><td></td></tr>
    </table>
  </div>
  <div>
    <div class="plabel">LICENSEE ／ 被許諾者（乙）</div>
    <table>
      <tr><td class="k">署名日</td><td></td></tr>
      <tr><td class="k">記名</td><td>{{licenseeName}}{{#if licenseeRep}}<br>{{licenseeRep}}{{/if}}<span class="seal">印</span></td></tr>
      <tr><td class="k">署名／押印</td><td></td></tr>
    </table>
  </div>
</div>
{{/unless}}

<!-- ===== 別紙：対象著作物明細（明細の単体出力時はこのページのみ出力。別紙なし（noAnnex）なら契約書には付けない） ===== -->
{{#unless hideAnnex}}
<section{{#unless listOnly}} class="annex"{{/unless}}>
  <div class="runhead">ARC-LICENSE / STANDALONE / ANNEX</div>
  <div class="annex-head">
    <h1>別紙　対象著作物明細</h1>
    <div class="rev"><b>AGREEMENT NO.</b>{{docNo}}<b>REV.</b>{{listRev}}<b>日付</b>{{listDate}}</div>
  </div>
  <p class="note">本別紙は {{docNo}}（以下「本契約」という。）の別紙であり、本契約第4条により改訂する。合意された明細が複数あるときは、日付が最も新しいもの（日付が同一のときは改訂番号が最も大きいもの）を最終の合意とする。本別紙は本著作物の特定、利用範囲、権利者、著作物ごとの権利処理および表示を定め、許諾料、許諾期間その他の許諾条件を変更しない（本契約第28条第3項）。「権利者」欄に甲以外の者が記載された著作物の権利処理は、本契約第16条第4項による。</p>
  {{#if listPending}}
  <p class="pending">対象著作物は、甲乙別途協議のうえ、本契約第4条による改訂明細により定める。</p>
  {{else}}
  <table class="list">
    <tr><th style="width:9mm">No.</th><th style="width:12mm">書目</th><th>対象著作物</th><th>初出（媒体・番号・発行年）</th><th>権利者</th><th style="width:22mm">利用範囲</th><th>備考（権利処理・表示）</th></tr>
    {{#each listWorks}}
    <tr><td>{{no}}</td><td>{{bookNo}}</td><td>{{title}}</td><td>{{firstPub}}</td><td>{{holder}}</td><td>{{form}}</td><td>{{note}}</td></tr>
    {{/each}}
  </table>
  <p class="note" style="margin-top:2mm">対象著作物数：{{listCount}}点（書目欄の数字は要目の一覧のNo.を示す）</p>
  {{/if}}

  <h2 style="margin-top:6mm">改訂履歴<span class="en">REVISION HISTORY</span></h2>
  <table class="list">
    <tr><th style="width:14mm">Rev.</th><th style="width:26mm">日付</th><th>改訂内容</th><th style="width:52mm">合意の記録（送信者→受領者・合意日）</th></tr>
    {{#each listHistory}}
    <tr><td>{{rev}}</td><td>{{date}}</td><td>{{note}}</td><td>{{exchange}}</td></tr>
    {{/each}}
  </table>
  <div class="foot">{{docNo}} 別紙 対象著作物明細 Rev.{{listRev}}</div>
</section>
{{/unless}}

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
  SELECT category INTO base_category FROM v3.document_templates WHERE template_key = 'pub_license_terms_v3_annex';

  SELECT t.id, v.html_source INTO tpl_id, cur
    FROM v3.document_templates t
    LEFT JOIN v3.document_template_versions v ON v.id = t.current_version_id
   WHERE t.template_key = 'pub_collected_license';
  IF tpl_id IS NULL THEN
    INSERT INTO v3.document_templates (template_key, label, category, number_prefix, is_active)
    VALUES ('pub_collected_license', '著作物利用許諾契約書（出版用・独立版）', base_category, 'PUBL', true)
    RETURNING id INTO tpl_id;
  ELSE
    UPDATE v3.document_templates SET number_prefix = COALESCE(number_prefix, 'PUBL'), is_active = true WHERE id = tpl_id;
  END IF;
  IF cur IS NOT DISTINCT FROM html THEN
    RAISE NOTICE '283: 著作物利用許諾契約書（出版用・独立版）は登録済み（本文も同じ）。何もしません';
    RETURN;
  END IF;
  SELECT COALESCE(max(version_no), 0) + 1 INTO next_no
    FROM v3.document_template_versions WHERE template_id = tpl_id;
  INSERT INTO v3.document_template_versions (template_id, version_no, html_source, variables, comment, created_by)
  VALUES (tpl_id, next_no, html, vars, '283: 著作物利用許諾契約書（出版用・独立版）', 'sql:283')
  RETURNING id INTO new_id;
  UPDATE v3.document_templates SET current_version_id = new_id WHERE id = tpl_id;
  RAISE NOTICE '283: 著作物利用許諾契約書（出版用・独立版）を版 % として登録しました（版id %）', next_no, new_id;
END
$do$;

COMMIT;

-- 確認
SELECT t.template_key AS キー, t.label AS 名前, t.number_prefix AS 採番, t.is_active AS 有効,
       v.version_no AS 版, length(v.html_source) AS 本文の長さ,
       (strpos(v.html_source, '<!-- pub_collected_license r4 -->') > 0) AS 目印
  FROM v3.document_templates t
  LEFT JOIN v3.document_template_versions v ON v.id = t.current_version_id
 WHERE t.template_key = 'pub_collected_license';

-- =====================================================================
-- 283 個別利用許諾条件書V5・出版 対象著作物明細方式（pub_collected_terms_v5）r4
--
--   出版の契約書の見直し（2026-12。法務レビューの指摘の反映。法務部の確認前は配備の一覧に入れない）。
--   本文が違えば新しい版として入る。決定済みの文書は中身を凍らせてあるので、過去の PDF は変わらない。
--   戻すときは、ひとつ前の版へ current_version_id を向け直す。
--   ・別紙の名前を「対象著作物明細」に。改訂は 乙が送信 → 甲の承認（10 営業日で承認とみなす）。
--   ・独占の内容、出版権（第1号・第2号、著作者への通知）、著作物ごとの権利処理、書名変更は通知で足りる、を足した。
--
--   本文は infra/v3/templates/pub_collected_terms_v5.html（このファイルは infra/v3/tools/make-template-sql.mjs が組み立てる）。
--   何度流しても同じ（未登録なら登録、登録済みで本文が同じなら何もしない、本文が違えば新しい版）。
--
--   実行: Cloud SQL Studio にそのまま貼る／ローカルは
--         docker compose run --rm ops sql /v3/283_pub_contracts_review.sql
--   止めるとき: UPDATE v3.document_templates SET is_active = false WHERE template_key = 'pub_collected_terms_v5';
-- =====================================================================

BEGIN;

DO $do$
DECLARE
  html constant text := $tpl$<!-- pub_collected_terms_v5 r4 -->
<!--
  個別利用許諾条件書V5・出版（収録作品リスト方式。pub_collected_terms_v5）。画集・アンソロジーなど、1 冊に多数の著作物を収録する出版物用。
  著作物利用許諾基本契約書V5（license_master_v5）の個別条件書。本番へは infra/v3/267 が運ぶ（infra/v3/tools/make-template-sql.mjs で本文から作る）。
  条文は法務部の引継ぎ資料（pub-collected-works ARC-PUBT-L）のまま。差し込みは pubTermsPatch＋collectedPatch（documents/pub-collected.ts）の値。
  末尾の別紙「収録作品リスト」は、listOnly のときだけ単体で出る（改訂リストの送付用。documents/pub-collected-store.ts）。
-->
<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="utf-8">
<title>{{docNo}} 個別利用許諾条件書（出版・対象著作物明細方式）</title>
<style>
  @page { size: A4; margin: 14mm 14mm 16mm 14mm; }
  * { box-sizing: border-box; }
  body { font-family: "Noto Sans CJK JP", "Noto Sans JP", sans-serif; font-size: 8.6pt; line-height: 1.55; color: #222; margin: 0; }
  .runhead { text-align: right; font-size: 6.5pt; letter-spacing: .08em; color: #888; margin-bottom: 4mm; }
  h1 { font-size: 20pt; margin: 0; letter-spacing: .04em; }
  .sub { font-size: 8pt; letter-spacing: .12em; color: #666; margin: 1mm 0 3mm; }
  .meta { display: flex; justify-content: space-between; border-top: 1.4px solid #222; border-bottom: 1px solid #bbb; padding: 1.5mm 0; font-size: 8pt; margin-bottom: 3mm; }
  .meta b { font-size: 6.5pt; letter-spacing: .1em; color: #666; margin-right: 3mm; font-weight: 500; }
  .parties { display: flex; gap: 6mm; margin-bottom: 3mm; }
  .parties > div { flex: 1; }
  .plabel { font-size: 6.5pt; letter-spacing: .1em; color: #666; border-bottom: 1px solid #bbb; margin-bottom: 1mm; }
  .pname { font-weight: 700; }
  p.lead { margin: 2mm 0 3mm; }
  h2 { font-size: 10pt; margin: 5mm 0 1.5mm; padding-bottom: 1mm; border-bottom: 1px solid #222; break-after: avoid; }
  h2 .no { margin-right: 2.5mm; }
  h2 .en { font-size: 6.5pt; letter-spacing: .12em; color: #777; font-weight: 400; margin-left: 2mm; }
  table { width: 100%; border-collapse: collapse; }
  table.kv td { border-bottom: 1px solid #ddd; padding: 1.2mm 1.5mm; vertical-align: top; }
  table.kv td.k { width: 24mm; background: #f2f2f2; font-weight: 700; white-space: nowrap; }
  table.list { font-size: 8pt; }
  table.list th { background: #f2f2f2; font-weight: 700; text-align: left; padding: 1.2mm 1.5mm; border-bottom: 1px solid #999; }
  table.list td { padding: 1.2mm 1.5mm; border-bottom: 1px solid #ddd; vertical-align: top; }
  table.list tr.subrow td { border-bottom: 1px solid #bbb; color: #444; font-size: 7.6pt; padding-top: 0; }
  tr, td { break-inside: avoid; }
  .note { font-size: 7.6pt; color: #444; }
  ol.tok { margin: 0; padding-left: 4.5mm; }
  /* 署名欄：クラウドサイン入力用に12pt・広い行間 */
  .sign { display: flex; gap: 6mm; margin-top: 6mm; break-inside: avoid; }
  .sign > div { flex: 1; }
  .sign table td { font-size: 12pt; line-height: 2.2; padding: 1.5mm 2mm; border-bottom: 1px solid #ccc; vertical-align: middle; }
  .sign table td.k { width: 26mm; font-size: 9pt; color: #555; }
  .seal { float: right; width: 15mm; height: 15mm; border: 1px solid #bbb; border-radius: 50%; text-align: center; line-height: 15mm; font-size: 8pt; color: #aaa; }
  .foot { text-align: right; font-size: 6.5pt; color: #888; margin-top: 4mm; }
  .annex { break-before: page; }
  .annex-head { display: flex; justify-content: space-between; align-items: baseline; border-bottom: 1.4px solid #222; padding-bottom: 1.5mm; margin-bottom: 2mm; }
  .annex-head h1 { font-size: 15pt; }
  .annex-head h1 .alt { font-size: 10pt; font-weight: 400; letter-spacing: 0; white-space: nowrap; }
  .annex-head h1, .annex-head .rev { white-space: nowrap; }
  .rev { font-size: 9pt; }
  .rev b { font-size: 6.5pt; letter-spacing: .1em; color: #666; font-weight: 500; margin: 0 1.5mm 0 4mm; }
  .pending { border: 0.3mm solid #999; padding: 4mm; margin: 3mm 0; font-size: 10pt; }
</style>
</head>
<body>

{{#unless listOnly}}
<div class="runhead">ARC-LICENSE / INDIVIDUAL TERMS / PUBLISHING / COLLECTED WORKS</div>
<h1>個別利用許諾条件書</h1>
<div class="sub">INDIVIDUAL LICENSE TERMS ／ 出版・対象著作物明細方式</div>
<div class="meta">
  <span><b>ISSUED</b>{{formatDateDot signDate}}</span>
  <span><b>NO.</b>{{docNo}}</span>
  <span>{{#if agreementNo}}<b>MASTER</b>{{agreementNo}}{{/if}}</span>
</div>

<div class="parties">
  <div>
    <div class="plabel">LICENSOR ／ 許諾者（甲）</div>
    <div class="pname">{{licensorName}}</div>
    <div>{{licensorAddress}}</div>
    {{#if licensorRep}}<div>{{licensorRep}}</div>{{/if}}
    {{#if licensorInvoiceNo}}<div>登録番号 {{licensorInvoiceNo}}</div>{{/if}}
  </div>
  <div>
    <div class="plabel">LICENSEE ／ 被許諾者（乙）</div>
    <div class="pname">{{licenseeName}}</div>
    <div>{{licenseeAddress}}</div>
    {{#if licenseeRep}}<div>{{licenseeRep}}</div>{{/if}}
    {{#if licenseeInvoiceNo}}<div>登録番号 {{licenseeInvoiceNo}}</div>{{/if}}
  </div>
</div>

<p class="lead">甲と乙は、両者間の著作物利用許諾基本契約書{{#if agreementNo}}（{{agreementNo}}）{{/if}}（以下「基本契約」という。）に基づき、以下のとおり個別の利用許諾条件を定める。本条件書（別紙を含む。）は基本契約と一体をなし、本条件書に定めのない事項は基本契約による。</p>

<h2><span class="no">01</span>対象出版物<span class="en">LICENSED PUBLICATIONS</span></h2>
<p class="note">一覧の1行が対象出版物1点。各対象出版物に用いる著作物は、別紙「対象著作物明細（収録作品リスト）」（第02条により改訂したものを含む。）に定める。紙・電子の料率と独占区分は、それぞれの媒体について甲乙間で合意した条件を示す（電子の料率の算定の基礎は第05条による）。「—」はその媒体の許諾が無いことを示す。許諾期間は対象出版物ごとに同じNo.の下の行に示す（第04条）。</p>
<table class="list">
  <tr><th style="width:6mm">No.</th><th style="width:32mm">対象出版物名</th><th style="width:42mm">対象著作物・利用範囲</th><th style="width:26mm">著作権表示</th><th>第三者権利</th><th style="width:17mm">紙<br>料率／独占</th><th style="width:17mm">電子<br>料率／独占</th></tr>
  {{#each titles}}
  <tr>
    <td>{{no}}</td><td><b>{{#if edition}}{{edition}}{{else}}{{title}}{{/if}}</b></td><td>{{#if edition}}{{title}}{{/if}}</td><td>{{copyright}}</td><td>{{thirdParty}}</td><td>{{printRate}}{{#if hasPrint}}／{{printExclusivity}}{{/if}}</td><td>{{digitalRate}}{{#if hasDigital}}／{{digitalExclusivity}}{{/if}}</td>
  </tr>
  <tr class="subrow"><td></td><td colspan="6">許諾期間 {{#if hasTerm}}{{term}}{{else}}—{{/if}}{{#if noteBrief}} ／ 備考 {{noteBrief}}{{else}}{{#if note}} ／ 備考 {{note}}{{/if}}{{/if}}</td></tr>
  {{/each}}
  {{#unless titles.length}}<tr><td></td><td colspan="6">（対象出版物がありません。条件明細を選んでください）</td></tr>{{/unless}}
</table>

<h2><span class="no">02</span>対象著作物明細<span class="en">LICENSED WORKS SCHEDULE</span></h2>
<table class="kv">
  <tr><td class="k">対象著作物</td><td>本条件書の対象著作物（基本契約第2条第1号の「本著作物」をいう。）は、別紙「対象著作物明細（収録作品リスト）」（以下「対象著作物明細」という。）に記載された著作物（対象出版物に収録する作品をいう。）とする。別紙に記載のない著作物の利用は、基本契約第3条第4項により許諾されない。</td></tr>
  <tr><td class="k">明細の改訂</td><td>甲または乙は、対象著作物の追加、削除、差替えその他対象著作物明細の変更を希望するときは、相手方に変更の内容を提示する。乙は、変更の内容を反映し、改訂番号および日付を付した対象著作物明細の改訂案を、{{listTiming}}その他適切な時期に、PDFその他の電磁的記録により（電子メールに添付して送信する方法を含む。）甲に送信する。</td></tr>
  <tr><td class="k">合意の成立</td><td>改訂案は、甲が書面または電磁的方法（電子メールを含む。）により承認した時に、改訂後の対象著作物明細（以下「改訂明細」という。）として効力を生じ、基本契約第3条第4項の書面による合意があったものとする。甲が改訂案の受領（第12条の通知先の電子メールアドレスへの到達を含む。）後10営業日以内に異議を申し出ないときは、当該期間の満了の時に甲が承認したものとみなす。改訂明細は、本条件書の署名欄への署名または記名押印を要しない。</td></tr>
  <tr><td class="k">改訂の限界</td><td>許諾料、許諾期間、独占・非独占の別、許諾地域・言語その他第01条および第03条から第06条までに定める許諾条件は、対象著作物明細の改訂によっては変更されず、その変更は甲乙の明示の合意（書面または電磁的記録による。）による。甲以外の者が権利を有する著作物を追加したときは、乙は、第07条により必要な許諾が取得されるまで、当該著作物の利用を開始しない。誤記の訂正、管理番号の付与その他許諾の範囲および甲乙の権利義務に影響しない変更は、乙から甲への通知により効力を生じる。</td></tr>
  <tr><td class="k">最終の合意</td><td>本条件書締結時の別紙および本条により合意された対象著作物明細が複数あるときは、日付が最も新しいものを最終の合意とし、それ以前のものに代わる。日付が同一のものが複数あるときは、改訂番号が最も大きいものによる。</td></tr>
  <tr><td class="k">許諾料との関係</td><td>許諾料は対象出版物ごとに第05条により算定し、対象著作物の数の増減によって変動しない。ただし、第01条の一覧の備考欄または第11条（特約事項）に収録点数に応じた定めがあるときは、その定めによる。</td></tr>
  <tr><td class="k">削除した著作物</td><td>改訂明細により削除された著作物について、乙は、当該改訂明細が効力を生じた日以後、新たな複製（増刷を含む。）をせず、電子書籍については、効力を生じた日から60日以内に当該著作物を除いた版に差し替える。ただし、同日までに製造した在庫（製造に着手したものを含む。）の販売、および同日までに電子書籍を購入した者に対する再ダウンロードその他の利用の維持を妨げない。削除が第三者の権利の侵害または権利処理の不備によるときは、本行ただし書によらず、基本契約第24条第3項による。</td></tr>
  <tr><td class="k">明細の管理</td><td>各当事者は、送信し、または受領した改訂案および改訂明細を保管する。乙は、別紙の改訂履歴に、各改訂明細の日付、改訂番号および合意の記録（承認の日またはみなし承認の日）を記載する。本条において「営業日」とは、土曜日、日曜日、国民の祝日および12月29日から翌年1月3日までの日を除く日をいう。</td></tr>
  <tr><td class="k">新たな出版物</td><td>続刊、増補版、新装版その他の新たな対象出版物は、本条によらず、第08条（改訂版・新版）により新たな条件書または第01条の一覧への追加の合意による。</td></tr>
</table>

<h2><span class="no">03</span>許諾内容<span class="en">LICENSE SCOPE</span></h2>
<table class="kv">
  <tr><td class="k">紙媒体出版</td><td>対象出版物の複製・頒布（乙の子会社その他の出版社に再許諾して行わせることを含む）。独占・非独占の別は第01条の一覧の「紙」欄による。</td></tr>
  <tr><td class="k">電子書籍配信</td><td>主要電子書店における配信（DRM付き。電子書籍の配信事業者に再許諾して行わせることを含む）。独占・非独占の別は第01条の一覧の「電子」欄による。「電子」欄が「—」の対象出版物は対象外とする。</td></tr>
  <tr><td class="k">再許諾</td><td>紙媒体出版・電子書籍配信の再許諾は、本条件書の許諾の範囲（地域・言語・媒体）内で行い、甲の個別の事前承諾を要しない。乙は、再許諾先を甲に通知し、再許諾先の行為について甲に対し責任を負う。</td></tr>
  <tr><td class="k">販促・広告利用</td><td>対象出版物の販売促進に必要な範囲での書影・対象著作物の一部の利用。</td></tr>
  <tr><td class="k">二次利用</td><td>翻訳版の出版・配信、映像化・商品化、原画展その他の二次利用は本条件書の対象外とし、別途合意による。</td></tr>
</table>

<h2><span class="no">04</span>許諾期間・地域・言語<span class="en">TERM / TERRITORY / LANGUAGE</span></h2>
<table class="kv">
  <tr><td class="k">許諾期間</td><td>対象出版物ごとに第01条の一覧の「許諾期間」の行による。</td></tr>
  <tr><td class="k">更新</td><td>第01条の一覧の許諾期間に更新しない旨の記載がある対象出版物を除き、期間満了の3か月前までにいずれの当事者からも書面による終了の通知がない場合、同一条件で{{renewPeriod}}ごとに自動更新する。</td></tr>
  <tr><td class="k">地域</td><td>{{region}}</td></tr>
  <tr><td class="k">言語</td><td>{{language}}</td></tr>
</table>

<h2><span class="no">05</span>許諾料<span class="en">ROYALTY</span></h2>
<table class="kv">
  <tr><td class="k">紙媒体出版</td><td>乙又は再許諾先が発行する対象出版物の税抜定価 × 印税対象部数 × 料率（第01条の一覧の「紙」欄）。印税対象部数は刷部数とし、見本・献本・破損分を除く。初版部数その他の個別の取り決めは一覧の備考欄による。</td></tr>
  <tr><td class="k">電子書籍配信</td><td>乙が再許諾先その他の配信事業者から受領した金額（税抜）× 料率（第01条の一覧の「電子」欄）。「受領した金額」とは、再許諾先その他の配信事業者から当該対象出版物の電子書籍配信の対価として乙が現実に受領した額をいい、消費税相当額を含まない。</td></tr>
</table>

<h2><span class="no">06</span>支払時期・方法<span class="en">PAYMENT</span></h2>
<table class="kv">
  <tr><td class="k">紙媒体出版</td><td>{{#if v5PrintPayText}}{{v5PrintPayText}}{{else}}刷ごとに、当該刷の刊行日（増刷は発行日）を含む月の翌月末日までに支払う。{{/if}}</td></tr>
  <tr><td class="k">電子書籍配信</td><td>{{#if v5DigitalPayText}}{{v5DigitalPayText}}{{else}}毎年1月1日〜3月31日、4月1日〜6月30日、7月1日〜9月30日及び10月1日〜12月31日を集計期間とし、乙は、各集計期間について再許諾先（配信事業者）から受領した報告に基づき、当該集計期間の翌四半期の末日までに支払う。{{/if}}</td></tr>
  <tr><td class="k">消費税・源泉</td><td>上記金額は税抜とし、消費税（{{taxRate}}%）を別途加算する。{{#if withholding}}乙は法令に基づき所得税及び復興特別所得税を源泉徴収し、その残額を支払う。{{else}}源泉徴収は行わない。{{/if}}</td></tr>
  <tr><td class="k">報告</td><td>乙は支払の際、対象出版物ごとの刷部数・定価・ダウンロード数・配信価格（受領した金額を基準とするものはその額）を記載した明細を甲に提出する。</td></tr>
  <tr><td class="k">振込先</td><td>{{#if hasBank}}{{BANK_INFO}} {{/if}}振込手数料は乙の負担とする。</td></tr>
</table>

<h2><span class="no">07</span>権利処理・著作権表示<span class="en">RIGHTS / CREDIT</span></h2>
<table class="kv">
  {{#if thirdPartyByLicensee}}
  <tr><td class="k">第三者の権利</td><td>第01条の一覧の「第三者権利」欄または別紙の「権利者」欄に甲以外の者が記載された権利については、乙が自らその権利者の許諾を取得し、甲はこれに協力する（権利者の連絡先その他甲の知る情報の提供を含む。）。甲は、当該権利者に対する対価の支払について責任を負わない。</td></tr>
  <tr><td class="k">表明保証の範囲</td><td>基本契約第15条第1項の保証は、前行により乙が処理する権利には及ばない。ただし、甲は、当該著作物について甲の知る第三者の権利を第01条の一覧または別紙に開示したことを保証する。</td></tr>
  {{else}}
  <tr><td class="k">第三者の権利</td><td>第01条の一覧の「第三者権利」欄または別紙の「権利者」欄に甲以外の者が記載された権利について、当該第三者の権利処理は甲が行い、甲は当該第三者に対する対価の支払について乙に責任が及ばないことを保証する。甲は、当該著作物の著作者から、乙が基本契約第7条に従って行う利用および修正についての同意を得る。</td></tr>
  {{/if}}
  <tr><td class="k">著作物ごとの定め</td><td>別紙の備考欄に著作物ごとの定め（処理を行う当事者、処理済みである旨、追加の許諾を要しない旨または処理が未了である旨）があるときは、当該著作物についてはその定めによる。乙は、処理が未了の著作物を、処理が完了するまで利用しない。</td></tr>
  <tr><td class="k">著作権表示</td><td>乙は対象出版物の奥付その他甲乙が合意した位置に、一覧の「著作権表示」欄の表示を行う。著作物ごとの表示が必要な場合は別紙の備考欄による。</td></tr>
</table>

<h2><span class="no">08</span>出版に関する定め<span class="en">PUBLISHING TERMS</span></h2>
<p class="note">本条は、基本契約第3条第5項に定める事業別条項（出版）とし、変更するときは第11条（特約事項）に定める。</p>
<table class="kv">
  <tr><td class="k">権利の形・独占</td><td>第01条の一覧の「紙」欄が非独占の対象出版物は非独占の利用許諾、独占の対象出版物は独占的利用許諾とする。ただし、同一覧の備考欄または第11条（特約事項）に「出版権設定」とある対象出版物は、甲は乙に、紙媒体につき著作権法第80条第1項第1号の出版権を設定する（電子書籍が独占で、電子書籍にも設定する旨の記載があるときは、あわせて同項第2号の出版権を設定する。）。独占とある媒体について、甲は、許諾期間中、許諾地域・言語において、対象著作物を同一の媒体による出版物（対象著作物の一部を対象出版物に収録する場合は、対象出版物と同一または類似の構成でこれと競合する出版物）として自ら出版または配信せず、第三者にこれを許諾しない。ただし、第11条（特約事項）で甲に留保した利用、および対象出版物と競合しない方法による甲の利用を妨げない。</td></tr>
  <tr><td class="k">出版権の内容</td><td>出版権を設定した対象出版物について、出版権の存続期間は当該対象出版物の許諾期間とする。著作権法第81条の出版の時期および継続出版の義務は、同条ただし書の別段の定めとして、基本契約第10条（販売）および第11条（販売終了）による。乙は、紙媒体について改めて複製しようとするときは、その都度あらかじめ著作者に通知する（同法第82条第2項。甲が著作者でないときは、乙は甲に通知し、甲がこれを著作者に伝える。）。同法第80条第2項に定める全集その他の編集物への収録は、同項の定めによる。甲は、乙が同法第80条第3項により第三者に複製または公衆送信を許諾することを承諾する。甲は出版権の設定の登録に協力し、出版権が消滅したときは乙が抹消の登録に協力する。</td></tr>
  <tr><td class="k">電子書籍・貸与</td><td>電子書籍は、第01条の一覧の「電子」欄に独占と明示した対象出版物を除き非独占の利用許諾とし、乙は適切な技術的保護手段を施す。乙は、紙媒体出版物の貸与および図書館等による電子書籍の貸出について、管理団体を通じて許諾し、使用料を受領することができる。甲への配分は第11条（特約事項）に定め、定めがないときは乙が受領した使用料に当該対象出版物の紙・電子の料率を乗じた額とする。</td></tr>
  <tr><td class="k">素材の提供・返却</td><td>甲は、対象著作物の原稿、画像データその他の素材を、甲乙が別に定める期日および方法により乙に提供する。原画その他の有体物を乙に貸与するときは、乙は善良な管理者の注意をもって保管し、使用後速やかに甲に返却する。</td></tr>
  <tr><td class="k">改訂版・新版</td><td>増刷、誤植・誤記の訂正、組版・装丁・判型・色調の変更その他の軽微な修正、および第02条による対象著作物明細の改訂は本条件書による。仮題から正式な書名への変更およびISBNその他の書誌情報の確定・変更は、乙から甲への通知による。内容の実質的な変更、増補、改訂版、合本版、文庫版、新装版その他の新たな版は、甲の承諾を得て、新たな条件書による。甲が改訂版等を第三者から出版しようとするときは、乙に優先交渉の機会を与える。</td></tr>
</table>

<h2><span class="no">09</span>校正・承認<span class="en">PROOFS AND APPROVAL</span></h2>
<table class="kv">
  <tr><td class="k">校正・承認の対象</td><td>基本契約第9条第3項の監修（校正および承認）の対象は、{{supervision}}とする。専門的な内容の検証その他の監修の業務を乙が甲に依頼するときは、基本契約第12条の発注書による。</td></tr>
</table>

<h2><span class="no">10</span>旧合意との関係<span class="en">PRIOR AGREEMENTS</span></h2>
<p>対象著作物に関する甲乙間の従前の合意（覚書・電子メールその他形式を問わない）の扱いは、基本契約第27条により第11条（特約事項）に定める。定めのない従前の合意は存続し、本条件書と抵触する部分は本条件書が優先する。本条件書と基本契約が矛盾する場合は本条件書が優先する。</p>

<h2><span class="no">11</span>特約事項<span class="en">SPECIAL TERMS</span></h2>
<ol class="tok">
  {{#each specialItems}}<li>{{this}}</li>{{/each}}
  <li>本条件書は電子署名により締結し、電磁的記録をもって原本とする。</li>
</ol>

<h2><span class="no">12</span>通知先<span class="en">NOTICES</span></h2>
<table class="kv">
  <tr><td class="k">甲</td><td>{{licensorContact}}</td></tr>
  <tr><td class="k">乙</td><td>{{licenseeContact}}</td></tr>
</table>

{{#if showSignature}}
<div class="sign">
  <div>
    <div class="plabel">LICENSOR ／ 許諾者（甲）</div>
    <table>
      <tr><td class="k">署名日</td><td></td></tr>
      <tr><td class="k">記名</td><td>{{licensorName}}{{#if licensorRep}}<br>{{licensorRep}}{{/if}}<span class="seal">印</span></td></tr>
      <tr><td class="k">署名／押印</td><td></td></tr>
    </table>
  </div>
  <div>
    <div class="plabel">LICENSEE ／ 被許諾者（乙）</div>
    <table>
      <tr><td class="k">署名日</td><td></td></tr>
      <tr><td class="k">記名</td><td>{{licenseeName}}{{#if licenseeRep}}<br>{{licenseeRep}}{{/if}}<span class="seal">印</span></td></tr>
      <tr><td class="k">署名／押印</td><td></td></tr>
    </table>
  </div>
</div>
{{/if}}
{{/unless}}

<!-- ===== 別紙：対象著作物明細（明細の単体出力時はこのページのみ出力） ===== -->
<section{{#unless listOnly}} class="annex"{{/unless}}>
  <div class="runhead">ARC-LICENSE / INDIVIDUAL TERMS / ANNEX</div>
  <div class="annex-head">
    <h1>別紙　対象著作物明細<span class="alt">（収録作品リスト）</span></h1>
    <div class="rev"><b>TERMS NO.</b>{{docNo}}<b>REV.</b>{{listRev}}<b>日付</b>{{listDate}}</div>
  </div>
  <p class="note">本別紙は {{docNo}}（以下「本条件書」という。）の別紙であり、本条件書第02条により改訂する。合意された明細が複数あるときは、日付が最も新しいもの（日付が同一のときは改訂番号が最も大きいもの）を最終の合意とする。本別紙は対象著作物の特定、利用範囲、権利者、著作物ごとの権利処理および表示を定め、許諾料、許諾期間その他の許諾条件を変更しない。「権利者」欄に甲以外の者が記載された著作物の権利処理は、本条件書第07条による。</p>
  {{#if listPending}}
  <p class="pending">対象著作物は、甲乙別途協議のうえ、本条件書第02条による改訂明細により定める。</p>
  {{else}}
  <table class="list">
    <tr><th style="width:9mm">No.</th><th style="width:12mm">書目</th><th>対象著作物</th><th>初出（媒体・番号・発行年）</th><th>権利者</th><th style="width:22mm">利用範囲</th><th>備考（権利処理・表示）</th></tr>
    {{#each listWorks}}
    <tr><td>{{no}}</td><td>{{bookNo}}</td><td>{{title}}</td><td>{{firstPub}}</td><td>{{holder}}</td><td>{{form}}</td><td>{{note}}</td></tr>
    {{/each}}
  </table>
  <p class="note" style="margin-top:2mm">対象著作物数：{{listCount}}点（書目欄の数字は第01条の一覧のNo.を示す）</p>
  {{/if}}

  <h2 style="margin-top:6mm">改訂履歴<span class="en">REVISION HISTORY</span></h2>
  <table class="list">
    <tr><th style="width:14mm">Rev.</th><th style="width:26mm">日付</th><th>改訂内容</th><th style="width:52mm">合意の記録（送信者→受領者・合意日）</th></tr>
    {{#each listHistory}}
    <tr><td>{{rev}}</td><td>{{date}}</td><td>{{note}}</td><td>{{exchange}}</td></tr>
    {{/each}}
  </table>
  <div class="foot">{{docNo}} 別紙 対象著作物明細（収録作品リスト） Rev.{{listRev}}</div>
</section>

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
  SELECT category INTO base_category FROM v3.document_templates WHERE template_key = 'pub_license_terms_v3_annex';

  SELECT t.id, v.html_source INTO tpl_id, cur
    FROM v3.document_templates t
    LEFT JOIN v3.document_template_versions v ON v.id = t.current_version_id
   WHERE t.template_key = 'pub_collected_terms_v5';
  IF tpl_id IS NULL THEN
    INSERT INTO v3.document_templates (template_key, label, category, number_prefix, is_active)
    VALUES ('pub_collected_terms_v5', '個別利用許諾条件書V5（出版・対象著作物明細方式）', base_category, 'PUBT', true)
    RETURNING id INTO tpl_id;
  ELSE
    UPDATE v3.document_templates SET number_prefix = COALESCE(number_prefix, 'PUBT'), is_active = true WHERE id = tpl_id;
  END IF;
  IF cur IS NOT DISTINCT FROM html THEN
    RAISE NOTICE '283: 個別利用許諾条件書V5（出版・対象著作物明細方式）は登録済み（本文も同じ）。何もしません';
    RETURN;
  END IF;
  SELECT COALESCE(max(version_no), 0) + 1 INTO next_no
    FROM v3.document_template_versions WHERE template_id = tpl_id;
  INSERT INTO v3.document_template_versions (template_id, version_no, html_source, variables, comment, created_by)
  VALUES (tpl_id, next_no, html, vars, '283: 個別利用許諾条件書V5（出版・対象著作物明細方式）', 'sql:283')
  RETURNING id INTO new_id;
  UPDATE v3.document_templates SET current_version_id = new_id WHERE id = tpl_id;
  RAISE NOTICE '283: 個別利用許諾条件書V5（出版・対象著作物明細方式）を版 % として登録しました（版id %）', next_no, new_id;
END
$do$;

COMMIT;

-- 確認
SELECT t.template_key AS キー, t.label AS 名前, t.number_prefix AS 採番, t.is_active AS 有効,
       v.version_no AS 版, length(v.html_source) AS 本文の長さ,
       (strpos(v.html_source, '<!-- pub_collected_terms_v5 r4 -->') > 0) AS 目印
  FROM v3.document_templates t
  LEFT JOIN v3.document_template_versions v ON v.id = t.current_version_id
 WHERE t.template_key = 'pub_collected_terms_v5';

-- =====================================================================
-- 283 個別利用許諾条件書V5・出版 一覧形式（pub_license_terms_v5）r13
--
--   出版の契約書の見直し（2026-12。法務レビューの指摘の反映。法務部の確認前は配備の一覧に入れない）。
--   本文が違えば新しい版として入る。決定済みの文書は中身を凍らせてあるので、過去の PDF は変わらない。
--   戻すときは、ひとつ前の版へ current_version_id を向け直す。
--   ・07 出版に関する定め：独占の内容、出版権（第1号・第2号、著作者への通知、全集等）、書名変更・書誌情報は通知で足りる。
--
--   本文は infra/v3/templates/pub_license_terms_v5.html（このファイルは infra/v3/tools/make-template-sql.mjs が組み立てる）。
--   何度流しても同じ（未登録なら登録、登録済みで本文が同じなら何もしない、本文が違えば新しい版）。
--
--   実行: Cloud SQL Studio にそのまま貼る／ローカルは
--         docker compose run --rm ops sql /v3/283_pub_contracts_review.sql
--   止めるとき: UPDATE v3.document_templates SET is_active = false WHERE template_key = 'pub_license_terms_v5';
-- =====================================================================

BEGIN;

DO $do$
DECLARE
  html constant text := $tpl$<!-- pub_license_terms_v5 r13 -->
<!-- pub_v5_pay_terms -->
<!--
  個別利用許諾条件書V5・出版（pub_license_terms_v5）。少数作品用（一覧を01に載せる。別紙なし）。著作物利用許諾基本契約書V5（license_master_v5）の個別条件書。
  本番へは infra/v3/212 が運ぶ（infra/v3/tools/make-template-sql.mjs で本文から作る）。
  体裁は individual_license_terms_v5 と同じ（head・CSS を共有）。差し込みは pubTermsPatch の値（pub_license_terms_v3 と同じ名前）。
  07 が事業別条項（出版。基本契約V5 第3条第5項）。
-->
<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="utf-8">
<title>個別利用許諾条件書 {{docNo}}</title>
<style>
  @page {
    size: A4 portrait;
    margin: 12mm 14mm 11mm;
    @top-right {
      content: "ARC-LICENSE / INDIVIDUAL TERMS / PUBLISHING";
      font: 6pt "Aptos", "Yu Gothic", "Noto Sans CJK JP", "IPAGothic", sans-serif; color: #888;
      vertical-align: bottom; padding-bottom: 3mm;
    }
    @bottom-right {
      content: "{{docNo}}　個別利用許諾条件書（出版）";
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

  /* 許諾料の欄。取引モデルごとのカードを横に並べる。 */
  .cards { display: flex; gap: 2mm; margin: 1mm 0 2mm; break-inside: avoid; }
  .card { flex: 1; border-top: 1px solid #555; border-bottom: .5px solid #d0d0d0; padding: 1mm 1.5mm; }
  .card .en { display: block; color: #1c1c1c; font-weight: bold; letter-spacing: .06em; }
  .card .name { font-weight: bold; }
  .card .rate { margin-top: .6mm; }
  .card .rate b { font-size: 10pt; margin-left: .6em; }
  .card .f { color: #555; }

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
  /* 通知先は 12pt 固定の枠（1行。長い連絡先ははみ出さず切る）。 */
  .notice td { padding-top: 0; padding-bottom: 0; vertical-align: middle; }
  .notice .fix { height: 12pt; line-height: 12pt; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
  /* 通知先と署名欄は割らない（署名欄だけが次のページに送られないように）。 */
  .tail { break-inside: avoid; page-break-inside: avoid; }

  .annex { break-before: page; page-break-before: always; }
  /* 別紙の見出しは3つとも同じ形（本文の 01〜04 と同じ組み方で、少し大きく）。 */
  .annex h2 { font-size: 10pt; margin: 0 0 1.5mm; }
  .annex h2 .no { font-size: 8pt; }
  .annex .part + .part { margin-top: 6mm; }
  .lead { color: #555; }
  .grid th .l2 { display: block; font-weight: normal; font-size: 6.5pt; white-space: nowrap; }
</style>
</head>
<body>

<h1>個別利用許諾条件書</h1>
<p class="title-en">INDIVIDUAL LICENSE TERMS ／ 出版</p>

<table class="meta">
  <tr>
    <td><span class="k">ISSUED</span><b>{{formatDateDot signDate}}</b></td>
    <td><span class="k">NO.</span><b>{{docNo}}</b></td>
    <td>{{#if agreementNo}}<span class="k">MASTER</span><b>{{agreementNo}}</b>{{/if}}</td>
  </tr>
</table>

<table class="parties">
  <tr>
    <td class="party">
      <span class="k">LICENSOR / 許諾者（甲）</span>
      <div class="name">{{licensorName}}</div>
      <div>{{licensorAddress}}</div>
      {{#if licensorRep}}<div>{{licensorRep}}</div>{{/if}}
      {{#if licensorInvoiceNo}}<div>登録番号 {{licensorInvoiceNo}}</div>{{/if}}
    </td>
    <td class="party">
      <span class="k">LICENSEE / 被許諾者（乙）</span>
      <div class="name">{{licenseeName}}</div>
      <div>{{licenseeAddress}}</div>
      {{#if licenseeRep}}<div>{{licenseeRep}}</div>{{/if}}
      {{#if licenseeInvoiceNo}}<div>登録番号 {{licenseeInvoiceNo}}</div>{{/if}}
    </td>
  </tr>
</table>

<p>甲と乙は、両者間の{{agreementTitle}}{{#if agreementNo}}（{{agreementNo}}）{{/if}}（以下「基本契約」という。）に基づき、以下のとおり個別の利用許諾条件を定める。本条件書に定めのない事項は基本契約による。</p>
{{#if payeeTerms}}<p>本条件書は、甲が対象著作物の共同著作者（権利者の一人）として有する取り分に係る許諾条件を定める。第1条の一覧の「料率」は甲に帰属する料率（対象著作物全体の料率に甲の取り分を乗じたもの）であり、括弧内は対象著作物全体の料率、甲の取り分は同一覧の「共同著作」欄に記載のとおりとする。甲に支払う許諾料は、甲に帰属する料率により算定する。</p>{{/if}}

<h2><span class="no">01</span>対象著作物<span class="en">LICENSED WORKS</span></h2>
<p class="lead">一覧の1行が作品1点（備考がある作品は同じNo.の下に続ける）。紙・電子の料率と独占区分は、それぞれの媒体について甲乙間で合意した条件を示す（電子の料率の算定の基礎は第4条による）。「—」はその媒体の許諾が無いことを示す。許諾期間は作品ごとに同じNo.の下の行に示し、「更新 n 回」は許諾開始日（刊行日）から本条件書の締結日までに自動更新した回数を示す（第3条）。自動更新しない作品は「更新なし」、更新を止めた作品は「以後更新しない」と付す。</p>
<table class="grid">
  <thead>
    <tr>
      <th class="c" style="width:7mm">No.</th>
      <th>原著作物名／対象出版物名</th>
      <th style="width:30mm">著作権表示</th>
      <th style="width:26mm">共同著作・第三者権利</th>
      <th class="c" style="width:20mm">紙<span class="l2">料率／独占区分</span></th>
      <th class="c" style="width:20mm">電子<span class="l2">料率／独占区分</span></th>
    </tr>
  </thead>
  {{#each titles}}
  <tbody>
    <tr{{#if hasNoteRow}} class="has-sub"{{/if}}>
      <td class="c">{{no}}</td>
      <td><b>{{title}}</b>{{#if edition}}<span class="role">{{edition}}</span>{{/if}}</td>
      <td>{{copyright}}</td>
      <td>{{thirdParty}}</td>
      <td class="c">{{printRate}}{{#if hasPrint}}／{{printExclusivity}}{{/if}}</td>
      <td class="c">{{digitalRate}}{{#if digitalBasisTag}}<span class="l2">{{digitalBasisTag}}</span>{{/if}}{{#if hasDigital}}／{{digitalExclusivity}}{{/if}}</td>
    </tr>
    {{#if hasNoteRow}}
    <tr>
      <td class="sub"></td>
      <td class="sub" colspan="5">{{#if hasTerm}}許諾期間　{{term}}{{/if}}{{#if hasShares}}　／　共同著作　{{coAuthors}}{{#if payeeShare}}（{{payeeShare}}）{{/if}}{{/if}}{{#if noteBrief}}　／　備考　{{noteBrief}}{{else}}{{#if note}}　／　備考　{{note}}{{/if}}{{/if}}</td>
    </tr>
    {{/if}}
  </tbody>
  {{/each}}
  {{#unless titles.length}}
  <tbody><tr><td></td><td colspan="5">（対象著作物がありません。条件明細を選んでください）</td></tr></tbody>
  {{/unless}}
</table>

<h2><span class="no">02</span>許諾内容<span class="en">LICENSE SCOPE</span></h2>
<table class="kv">
  <tr><td class="k">紙媒体出版</td><td>対象出版物の複製・頒布（乙の子会社その他の出版社に再許諾して行わせることを含む）。独占・非独占の別は第1条の一覧の「紙」欄による。</td></tr>
  <tr><td class="k">電子書籍配信</td><td>主要電子書店における配信（DRM付き。電子書籍の配信事業者に再許諾して行わせることを含む）。独占・非独占の別は第1条の一覧の「電子」欄による。「電子」欄が「—」の作品は対象外とする。</td></tr>
  <tr><td class="k">再許諾</td><td>紙媒体出版・電子書籍配信の再許諾は、本条件書の許諾の範囲（地域・言語・媒体）内で行い、甲の個別の事前承諾を要しない。乙は、再許諾先を甲に通知し、再許諾先の行為について甲に対し責任を負う。</td></tr>
  {{#if v5Translation}}<tr><td class="k">翻訳版</td><td>対象著作物の翻訳（二次的著作物の作成）ならびに翻訳版の出版および配信を、第三者（以下「翻訳版の再許諾先」という。）に再許諾すること。本行は、基本契約第5条第1項の個別条件書の定めとする。対象となる作品、地域、言語および独占・非独占の別は、第1条の一覧の各欄および備考欄による。再許諾の条件は、当該作品の許諾地域、許諾言語および許諾期間の範囲内とする。{{#if v5TransConsentMixed}}再許諾先ごとの甲の承諾の要否は、第1条の一覧の備考欄による。{{else}}{{#if v5TransConsentRequired}}乙は、翻訳版の再許諾にあたり、再許諾先ごとに、再許諾先、地域、言語および期間を示して、甲の事前の書面（電子メールを含む。）による承諾を得る。{{else}}翻訳版の再許諾について、再許諾先ごとの甲の承諾は要しない。乙は、再許諾契約を締結したときは、再許諾先、地域、言語および期間を遅滞なく甲に通知する。{{/if}}{{/if}}</td></tr>{{/if}}
  <tr><td class="k">販促・広告利用</td><td>対象出版物の販売促進に必要な範囲での書影・抜粋の利用。</td></tr>
  <tr><td class="k">二次利用</td><td>{{#if v5Translation}}映像化、商品化その他の二次利用（上記「翻訳版」を除く。）は本条件書の対象外とし、甲乙の別途合意による。翻訳版に係る著作権法第27条および第28条の権利は甲に留保され、乙は上記「翻訳版」の範囲に限り、その利用を第三者に再許諾することができる。{{else}}{{#if translationDerivative}}翻訳（二次的著作物の作成）及び翻訳物の出版・配信、映像化・商品化その他の二次利用は、いずれも本条件書の対象外とし、甲乙の別途合意による。翻訳権その他著作権法第27条・第28条に定める権利は甲に留保され、本条件書による許諾には含まれない。{{else}}翻訳版の出版・配信、映像化・商品化その他の二次利用は本条件書の対象外とし、別途合意による。{{/if}}{{/if}}</td></tr>
</table>

<h2><span class="no">03</span>許諾期間・地域・言語<span class="en">TERM / TERRITORY / LANGUAGE</span></h2>
<table class="kv">
  <tr><td class="k">許諾期間</td><td>{{#if hasWorkTerms}}対象著作物ごとに第1条の一覧の「許諾期間」の行による（自動更新した回数は同行のとおり）。{{else}}{{formatDate termStart}}{{#if termEnd}} 〜 {{formatDate termEnd}}{{else}} から（期間の定めなし）{{/if}}{{/if}}</td></tr>
  {{#if termEnd}}
  <tr><td class="k">更新</td><td>{{#if autoRenew}}期間満了の{{noticeBefore}}前までにいずれの当事者からも書面による終了の通知がない場合、同一条件で{{renewPeriod}}ごとに自動更新する。{{else}}自動更新しない。延長は甲乙協議のうえ書面で定める。{{/if}}</td></tr>
  {{/if}}
  <tr><td class="k">地域</td><td>{{region}}</td></tr>
  <tr><td class="k">言語</td><td>{{language}}</td></tr>
</table>

<h2><span class="no">04</span>許諾料<span class="en">ROYALTY</span></h2>
<table class="kv">
  <tr><td class="k">紙媒体出版</td><td>乙又は再許諾先が発行する対象出版物の税抜定価 × 印税対象部数 × 料率（第1条の一覧の「紙」欄）。印税対象部数は刷部数とし、見本・献本・破損分を除く。増刷時に刷部数の一部を印税対象部数から除く定め（非加算）のある作品は、一覧の備考欄の率による。初版部数その他の個別の取り決めは一覧の備考欄による。</td></tr>
  <tr><td class="k">電子書籍配信</td><td>{{#if digitalReceiptBasis}}乙が再許諾先その他の配信事業者から受領した金額（税抜）× 料率（第1条の一覧の「電子」欄）。「受領した金額」とは、再許諾先その他の配信事業者から当該作品の電子書籍配信の対価として乙が現実に受領した額をいい、消費税相当額を含まない。{{else}}{{#if digitalBasisMixed}}第1条の一覧の「電子」欄に「受領額」とある作品は乙が再許諾先その他の配信事業者から受領した金額（税抜）× 料率（第1条の一覧の「電子」欄）、「配信価格」とある作品は乙又は再許諾先による配信の配信価格（税抜）× ダウンロード数 × 料率（第1条の一覧の「電子」欄）とする。「受領した金額」とは、再許諾先その他の配信事業者から当該作品の電子書籍配信の対価として乙が現実に受領した額をいい、消費税相当額を含まない。{{else}}乙又は再許諾先による配信の配信価格（税抜）× ダウンロード数 × 料率（第1条の一覧の「電子」欄）。{{/if}}{{/if}}「電子」欄が「—」の作品には電子書籍配信の許諾料は発生しない。</td></tr>
  {{#if v5Translation}}<tr><td class="k">翻訳版</td><td>乙が翻訳版の再許諾先から翻訳版の出版・配信の対価として現実に受領した金額（前払金、最低保証料および印税を含む。）× 料率（第1条の一覧の「紙」「電子」欄に「翻訳版」として記載した率。同欄に自社で出版・配信する分の料率を記載した作品は、備考欄の率）。受領した金額は、再許諾先の所在国で源泉徴収された税額、海外送金に係る手数料および消費税相当額を控除した後の、乙の実受領額とする。外貨で受領したときは、乙の口座への着金額（円）による。</td></tr>{{/if}}
</table>

<h2><span class="no">05</span>支払時期・方法<span class="en">PAYMENT</span></h2>
<table class="kv">
  <tr><td class="k">紙媒体出版</td><td>{{#if hasPrintMedia}}{{#if v5PrintPayText}}{{v5PrintPayText}}{{else}}刷ごとに、当該刷の刊行日（増刷は発行日）を含む月の翌月末日までに支払う。{{/if}}{{else}}—{{/if}}</td></tr>
  <tr><td class="k">電子書籍配信</td><td>{{#if hasDigitalMedia}}{{#if v5DigitalPayText}}{{v5DigitalPayText}}{{else}}毎年1月1日〜3月31日、4月1日〜6月30日、7月1日〜9月30日及び10月1日〜12月31日を集計期間とし、乙は、各集計期間について再許諾先（配信事業者）から受領した報告に基づき、当該集計期間の翌四半期の末日までに支払う。{{/if}}{{else}}—{{/if}}</td></tr>
  {{#if v5Translation}}<tr><td class="k">翻訳版</td><td>乙が翻訳版の再許諾先から対価を受領した日を含む月の{{payTranslation}}までに支払う。</td></tr>{{/if}}
  <tr><td class="k">消費税・源泉</td><td>上記金額は税抜とし、消費税（{{taxRate}}%）を別途加算する。{{#if withholding}}乙は法令に基づき所得税及び復興特別所得税を源泉徴収し、その残額を支払う。{{else}}甲が法人であるため源泉徴収は行わない。{{/if}}</td></tr>
  <tr><td class="k">報告</td><td>乙は支払の際、作品ごとの刷部数・定価・ダウンロード数・配信価格（受領した金額を基準とする作品はその額）を記載した明細を甲に提出する。再許諾先が行うものは、再許諾先ごとに、受領した報告の対象期間を併記する。{{#if v5Translation}}翻訳版については、再許諾先から受領した報告の対象期間、部数（ダウンロード数）および受領額を明細に記載する。{{/if}}</td></tr>
  <tr><td class="k">振込先</td><td>{{#if hasBank}}{{BANK_INFO}}　{{/if}}振込手数料は乙の負担とする。</td></tr>
</table>

<h2><span class="no">06</span>権利処理・著作権表示<span class="en">RIGHTS / CREDIT</span></h2>
<table class="kv">
  <tr><td class="k">第三者の知的財産</td><td>一覧の「共同著作・第三者権利」欄に記載のある作品について、当該第三者の権利処理は甲が行い、甲は当該第三者に対する対価の支払について乙に責任が及ばないことを保証する。</td></tr>
  <tr><td class="k">著作権表示</td><td>乙は対象出版物の奥付その他甲乙が合意した位置に、一覧の「著作権表示」欄の表示を行う。表示位置に個別の指定がある場合は備考欄による。{{#if v5Translation}}乙は、翻訳版の再許諾先に、翻訳版において、原著作物の題号、原著作者名および一覧の「著作権表示」欄の表示を、翻訳物であることが分かる形で行わせる。{{else}}{{#if translationDerivative}}別途合意により翻訳物を出版するときは、原著作物の題号及び原著作者名を、翻訳物であることが分かる形で表示する。{{/if}}{{/if}}</td></tr>
</table>

<h2><span class="no">07</span>出版に関する定め<span class="en">PUBLISHING TERMS</span></h2>
<p>本条は、基本契約第3条第5項に定める事業別条項（出版）とし、変更するときは第9条（特約事項）に定める。</p>
<table class="kv">
  <tr><td class="k">権利の形・独占</td><td>第1条の一覧の「紙」欄が非独占の作品は非独占の利用許諾、独占の作品は独占的利用許諾とする。ただし、同一覧の備考欄または第9条（特約事項）に「出版権設定」とある作品は、甲は乙に、紙媒体につき著作権法第80条第1項第1号の出版権を設定する（電子書籍が独占で、電子書籍にも設定する旨の記載があるときは、あわせて同項第2号の出版権を設定する。）。独占とある媒体について、甲は、許諾期間中、許諾地域・言語において、対象著作物を同一の媒体による出版物（対象著作物の一部を対象出版物に収録する場合は、対象出版物と同一または類似の構成でこれと競合する出版物）として自ら出版または配信せず、第三者にこれを許諾しない。ただし、第9条（特約事項）で甲に留保した利用、および対象出版物と競合しない方法による甲の利用を妨げない。</td></tr>
  <tr><td class="k">出版権の内容</td><td>出版権を設定した作品について、出版権の存続期間は当該作品の許諾期間とする。著作権法第81条の出版の時期および継続出版の義務は、同条ただし書の別段の定めとして、基本契約第10条（販売）および第11条（販売終了）による。乙は、紙媒体について改めて複製しようとするときは、その都度あらかじめ著作者に通知する（同法第82条第2項。甲が著作者でないときは、乙は甲に通知し、甲がこれを著作者に伝える。）。同法第80条第2項に定める全集その他の編集物への収録は、同項の定めによる。甲は、乙が同法第80条第3項により第三者に複製または公衆送信を許諾することを承諾する。甲は出版権の設定の登録に協力し、出版権が消滅したときは乙が抹消の登録に協力する。</td></tr>
  <tr><td class="k">電子書籍・貸与</td><td>電子書籍は、第1条の一覧の「電子」欄に独占と明示した作品を除き非独占の利用許諾とし、乙は適切な技術的保護手段を施す。乙は、紙媒体出版物の貸与および図書館等による電子書籍の貸出について、管理団体を通じて許諾し、使用料を受領することができる。甲への配分は第9条（特約事項）に定め、定めがないときは乙が受領した使用料に当該作品の紙・電子の料率を乗じた額とする。</td></tr>
  <tr><td class="k">原稿の引渡し・校正</td><td>原稿を新たに引き渡す作品について、甲は、甲乙が別に定める期日までに完全な原稿（乙が出版に適すると合理的に認めたものをいう。）を乙に引き渡す。校正は甲乙が協力して行い、甲は乙に校正を委ねることができる。</td></tr>
  <tr><td class="k">改訂版・新版</td><td>増刷、誤植・誤記の訂正、組版・装丁・判型の変更その他の軽微な修正は本条件書による。仮題から正式な書名への変更およびISBNその他の書誌情報の確定・変更は、乙から甲への通知による。本文の実質的な変更、増補、改訂版、合本版、文庫版、新装版その他の新たな版は、甲の承諾を得て、新たな条件書による。甲が改訂版等を第三者から出版しようとするときは、乙に優先交渉の機会を与える。</td></tr>
</table>

<h2><span class="no">08</span>旧合意との関係<span class="en">PRIOR AGREEMENTS</span></h2>
<p>対象著作物に関する甲乙間の従前の合意（覚書・電子メールその他形式を問わない）の扱いは、基本契約第27条により第9条（特約事項）に定める。定めのない従前の合意は存続し、本条件書と抵触する部分は本条件書が優先する。本条件書と基本契約が矛盾する場合は本条件書が優先する。</p>

<h2><span class="no">09</span>特約事項<span class="en">SPECIAL TERMS</span></h2>
{{#if specialNotes}}<p>{{specialNotes}}</p>{{else}}<p>なし</p>{{/if}}

<div class="tail">
<h2><span class="no">10</span>通知先<span class="en">NOTICES</span></h2>
<table class="kv notice">
  <tr><td class="k"><div class="fix">甲</div></td><td><div class="fix">{{licensorContact}}</div></td></tr>
  <tr><td class="k"><div class="fix">乙</div></td><td><div class="fix">{{licenseeContact}}</div></td></tr>
</table>

{{#if showSignature}}
<!-- 署名欄（署名・押印のどちらでもよい）。記名（名称・代表者）は自動で刷る。署名日の枠と「署名／押印」の場所は空のまま。 -->
<table class="sign">
  <tr>
    <td>
      <span class="who">LICENSOR / 許諾者（甲）</span>
      <div class="field"><span class="lbl">署名日</span><span class="box"></span></div>
      <div class="field seal-row"><span class="lbl">記名<br>署名／押印</span><span class="box sign-box"><span class="pname"><b>{{licensorName}}</b>{{#if licensorRep}}<br>{{licensorRep}}{{/if}}</span><span class="stamp">印</span></span></div>
    </td>
    <td>
      <span class="who">LICENSEE / 被許諾者（乙）</span>
      <div class="field"><span class="lbl">署名日</span><span class="box"></span></div>
      <div class="field seal-row"><span class="lbl">記名<br>署名／押印</span><span class="box sign-box"><span class="pname"><b>{{licenseeName}}</b>{{#if licenseeRep}}<br>{{licenseeRep}}{{/if}}</span><span class="stamp">印</span></span></div>
    </td>
  </tr>
</table>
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
  SELECT category INTO base_category FROM v3.document_templates WHERE template_key = 'pub_license_terms_v3';

  SELECT t.id, v.html_source INTO tpl_id, cur
    FROM v3.document_templates t
    LEFT JOIN v3.document_template_versions v ON v.id = t.current_version_id
   WHERE t.template_key = 'pub_license_terms_v5';
  IF tpl_id IS NULL THEN
    INSERT INTO v3.document_templates (template_key, label, category, number_prefix, is_active)
    VALUES ('pub_license_terms_v5', '個別利用許諾条件書V5（出版・一覧形式）', base_category, 'PUBT', true)
    RETURNING id INTO tpl_id;
  ELSE
    UPDATE v3.document_templates SET number_prefix = COALESCE(number_prefix, 'PUBT'), is_active = true WHERE id = tpl_id;
  END IF;
  IF cur IS NOT DISTINCT FROM html THEN
    RAISE NOTICE '283: 個別利用許諾条件書V5（出版・一覧形式）は登録済み（本文も同じ）。何もしません';
    RETURN;
  END IF;
  SELECT COALESCE(max(version_no), 0) + 1 INTO next_no
    FROM v3.document_template_versions WHERE template_id = tpl_id;
  INSERT INTO v3.document_template_versions (template_id, version_no, html_source, variables, comment, created_by)
  VALUES (tpl_id, next_no, html, vars, '283: 個別利用許諾条件書V5（出版・一覧形式）', 'sql:283')
  RETURNING id INTO new_id;
  UPDATE v3.document_templates SET current_version_id = new_id WHERE id = tpl_id;
  RAISE NOTICE '283: 個別利用許諾条件書V5（出版・一覧形式）を版 % として登録しました（版id %）', next_no, new_id;
END
$do$;

COMMIT;

-- 確認
SELECT t.template_key AS キー, t.label AS 名前, t.number_prefix AS 採番, t.is_active AS 有効,
       v.version_no AS 版, length(v.html_source) AS 本文の長さ,
       (strpos(v.html_source, '<!-- pub_license_terms_v5 r13 -->') > 0) AS 目印
  FROM v3.document_templates t
  LEFT JOIN v3.document_template_versions v ON v.id = t.current_version_id
 WHERE t.template_key = 'pub_license_terms_v5';

-- =====================================================================
-- 283 個別利用許諾条件書V5・出版 別紙形式（pub_license_terms_v5_annex）r13
--
--   出版の契約書の見直し（2026-12。法務レビューの指摘の反映。法務部の確認前は配備の一覧に入れない）。
--   本文が違えば新しい版として入る。決定済みの文書は中身を凍らせてあるので、過去の PDF は変わらない。
--   戻すときは、ひとつ前の版へ current_version_id を向け直す。
--   ・07 出版に関する定め：一覧形式 r13 と同じ。
--
--   本文は infra/v3/templates/pub_license_terms_v5_annex.html（このファイルは infra/v3/tools/make-template-sql.mjs が組み立てる）。
--   何度流しても同じ（未登録なら登録、登録済みで本文が同じなら何もしない、本文が違えば新しい版）。
--
--   実行: Cloud SQL Studio にそのまま貼る／ローカルは
--         docker compose run --rm ops sql /v3/283_pub_contracts_review.sql
--   止めるとき: UPDATE v3.document_templates SET is_active = false WHERE template_key = 'pub_license_terms_v5_annex';
-- =====================================================================

BEGIN;

DO $do$
DECLARE
  html constant text := $tpl$<!-- pub_license_terms_v5_annex r13 -->
<!-- pub_v5_pay_terms -->
<!--
  個別利用許諾条件書V5・出版（pub_license_terms_v5_annex）。多数作品用（一覧を別紙1に載せる。特約事項は本文の09）。著作物利用許諾基本契約書V5（license_master_v5）の個別条件書。
  本番へは infra/v3/212 が運ぶ（infra/v3/tools/make-template-sql.mjs で本文から作る）。
  体裁は individual_license_terms_v5 と同じ（head・CSS を共有）。差し込みは pubTermsPatch の値（pub_license_terms_v3 と同じ名前）。
  07 が事業別条項（出版。基本契約V5 第3条第5項）。
-->
<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="utf-8">
<title>個別利用許諾条件書 {{docNo}}</title>
<style>
  @page {
    size: A4 portrait;
    margin: 12mm 14mm 11mm;
    @top-right {
      content: "ARC-LICENSE / INDIVIDUAL TERMS / PUBLISHING";
      font: 6pt "Aptos", "Yu Gothic", "Noto Sans CJK JP", "IPAGothic", sans-serif; color: #888;
      vertical-align: bottom; padding-bottom: 3mm;
    }
    @bottom-right {
      content: "{{docNo}}　個別利用許諾条件書（出版）";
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

  /* 許諾料の欄。取引モデルごとのカードを横に並べる。 */
  .cards { display: flex; gap: 2mm; margin: 1mm 0 2mm; break-inside: avoid; }
  .card { flex: 1; border-top: 1px solid #555; border-bottom: .5px solid #d0d0d0; padding: 1mm 1.5mm; }
  .card .en { display: block; color: #1c1c1c; font-weight: bold; letter-spacing: .06em; }
  .card .name { font-weight: bold; }
  .card .rate { margin-top: .6mm; }
  .card .rate b { font-size: 10pt; margin-left: .6em; }
  .card .f { color: #555; }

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
  /* 通知先は 12pt 固定の枠（1行。長い連絡先ははみ出さず切る）。 */
  .notice td { padding-top: 0; padding-bottom: 0; vertical-align: middle; }
  .notice .fix { height: 12pt; line-height: 12pt; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
  /* 通知先と署名欄は割らない（署名欄だけが次のページに送られないように）。 */
  .tail { break-inside: avoid; page-break-inside: avoid; }

  .annex { break-before: page; page-break-before: always; }
  /* 別紙の見出しは3つとも同じ形（本文の 01〜04 と同じ組み方で、少し大きく）。 */
  .annex h2 { font-size: 10pt; margin: 0 0 1.5mm; }
  .annex h2 .no { font-size: 8pt; }
  .annex .part + .part { margin-top: 6mm; }
  .lead { color: #555; }
  .grid th .l2 { display: block; font-weight: normal; font-size: 6.5pt; white-space: nowrap; }
</style>
</head>
<body>

<h1>個別利用許諾条件書</h1>
<p class="title-en">INDIVIDUAL LICENSE TERMS ／ 出版</p>

<table class="meta">
  <tr>
    <td><span class="k">ISSUED</span><b>{{formatDateDot signDate}}</b></td>
    <td><span class="k">NO.</span><b>{{docNo}}</b></td>
    <td>{{#if agreementNo}}<span class="k">MASTER</span><b>{{agreementNo}}</b>{{/if}}</td>
  </tr>
</table>

<table class="parties">
  <tr>
    <td class="party">
      <span class="k">LICENSOR / 許諾者（甲）</span>
      <div class="name">{{licensorName}}</div>
      <div>{{licensorAddress}}</div>
      {{#if licensorRep}}<div>{{licensorRep}}</div>{{/if}}
      {{#if licensorInvoiceNo}}<div>登録番号 {{licensorInvoiceNo}}</div>{{/if}}
    </td>
    <td class="party">
      <span class="k">LICENSEE / 被許諾者（乙）</span>
      <div class="name">{{licenseeName}}</div>
      <div>{{licenseeAddress}}</div>
      {{#if licenseeRep}}<div>{{licenseeRep}}</div>{{/if}}
      {{#if licenseeInvoiceNo}}<div>登録番号 {{licenseeInvoiceNo}}</div>{{/if}}
    </td>
  </tr>
</table>

<p>甲と乙は、両者間の{{agreementTitle}}{{#if agreementNo}}（{{agreementNo}}）{{/if}}（以下「基本契約」という。）に基づき、以下のとおり個別の利用許諾条件を定める。本条件書に定めのない事項は基本契約による。</p>
{{#if payeeTerms}}<p>本条件書は、甲が対象著作物の共同著作者（権利者の一人）として有する取り分に係る許諾条件を定める。別紙1の一覧の「料率」は甲に帰属する料率（対象著作物全体の料率に甲の取り分を乗じたもの）であり、括弧内は対象著作物全体の料率、甲の取り分は同一覧の「共同著作」欄に記載のとおりとする。甲に支払う許諾料は、甲に帰属する料率により算定する。</p>{{/if}}

<h2><span class="no">01</span>対象著作物<span class="en">LICENSED WORKS</span></h2>
<p>本条件書の対象著作物および対象出版物は、末尾の<b>別紙1「対象著作物一覧」</b>（全 {{titleCount}} 点）のとおりとする。紙媒体出版・電子書籍配信の料率および独占・非独占の別は、作品ごとに別紙1の各欄による。</p>

<h2><span class="no">02</span>許諾内容<span class="en">LICENSE SCOPE</span></h2>
<table class="kv">
  <tr><td class="k">紙媒体出版</td><td>対象出版物の複製・頒布（乙の子会社その他の出版社に再許諾して行わせることを含む）。独占・非独占の別は別紙1の一覧の「紙」欄による。</td></tr>
  <tr><td class="k">電子書籍配信</td><td>主要電子書店における配信（DRM付き。電子書籍の配信事業者に再許諾して行わせることを含む）。独占・非独占の別は別紙1の一覧の「電子」欄による。「電子」欄が「—」の作品は対象外とする。</td></tr>
  <tr><td class="k">再許諾</td><td>紙媒体出版・電子書籍配信の再許諾は、本条件書の許諾の範囲（地域・言語・媒体）内で行い、甲の個別の事前承諾を要しない。乙は、再許諾先を甲に通知し、再許諾先の行為について甲に対し責任を負う。</td></tr>
  {{#if v5Translation}}<tr><td class="k">翻訳版</td><td>対象著作物の翻訳（二次的著作物の作成）ならびに翻訳版の出版および配信を、第三者（以下「翻訳版の再許諾先」という。）に再許諾すること。本行は、基本契約第5条第1項の個別条件書の定めとする。対象となる作品、地域、言語および独占・非独占の別は、別紙1の一覧の各欄および備考欄による。再許諾の条件は、当該作品の許諾地域、許諾言語および許諾期間の範囲内とする。{{#if v5TransConsentMixed}}再許諾先ごとの甲の承諾の要否は、別紙1の一覧の備考欄による。{{else}}{{#if v5TransConsentRequired}}乙は、翻訳版の再許諾にあたり、再許諾先ごとに、再許諾先、地域、言語および期間を示して、甲の事前の書面（電子メールを含む。）による承諾を得る。{{else}}翻訳版の再許諾について、再許諾先ごとの甲の承諾は要しない。乙は、再許諾契約を締結したときは、再許諾先、地域、言語および期間を遅滞なく甲に通知する。{{/if}}{{/if}}</td></tr>{{/if}}
  <tr><td class="k">販促・広告利用</td><td>対象出版物の販売促進に必要な範囲での書影・抜粋の利用。</td></tr>
  <tr><td class="k">二次利用</td><td>{{#if v5Translation}}映像化、商品化その他の二次利用（上記「翻訳版」を除く。）は本条件書の対象外とし、甲乙の別途合意による。翻訳版に係る著作権法第27条および第28条の権利は甲に留保され、乙は上記「翻訳版」の範囲に限り、その利用を第三者に再許諾することができる。{{else}}{{#if translationDerivative}}翻訳（二次的著作物の作成）及び翻訳物の出版・配信、映像化・商品化その他の二次利用は、いずれも本条件書の対象外とし、甲乙の別途合意による。翻訳権その他著作権法第27条・第28条に定める権利は甲に留保され、本条件書による許諾には含まれない。{{else}}翻訳版の出版・配信、映像化・商品化その他の二次利用は本条件書の対象外とし、別途合意による。{{/if}}{{/if}}</td></tr>
</table>

<h2><span class="no">03</span>許諾期間・地域・言語<span class="en">TERM / TERRITORY / LANGUAGE</span></h2>
<table class="kv">
  <tr><td class="k">許諾期間</td><td>{{#if hasWorkTerms}}対象著作物ごとに別紙1の一覧の「許諾期間」の行による（自動更新した回数は同行のとおり）。{{else}}{{formatDate termStart}}{{#if termEnd}} 〜 {{formatDate termEnd}}{{else}} から（期間の定めなし）{{/if}}{{/if}}</td></tr>
  {{#if termEnd}}
  <tr><td class="k">更新</td><td>{{#if autoRenew}}期間満了の{{noticeBefore}}前までにいずれの当事者からも書面による終了の通知がない場合、同一条件で{{renewPeriod}}ごとに自動更新する。{{else}}自動更新しない。延長は甲乙協議のうえ書面で定める。{{/if}}</td></tr>
  {{/if}}
  <tr><td class="k">地域</td><td>{{region}}</td></tr>
  <tr><td class="k">言語</td><td>{{language}}</td></tr>
</table>

<h2><span class="no">04</span>許諾料<span class="en">ROYALTY</span></h2>
<table class="kv">
  <tr><td class="k">紙媒体出版</td><td>乙又は再許諾先が発行する対象出版物の税抜定価 × 印税対象部数 × 料率（別紙1の一覧の「紙」欄）。印税対象部数は刷部数とし、見本・献本・破損分を除く。増刷時に刷部数の一部を印税対象部数から除く定め（非加算）のある作品は、一覧の備考欄の率による。初版部数その他の個別の取り決めは一覧の備考欄による。</td></tr>
  <tr><td class="k">電子書籍配信</td><td>{{#if digitalReceiptBasis}}乙が再許諾先その他の配信事業者から受領した金額（税抜）× 料率（別紙1の一覧の「電子」欄）。「受領した金額」とは、再許諾先その他の配信事業者から当該作品の電子書籍配信の対価として乙が現実に受領した額をいい、消費税相当額を含まない。{{else}}{{#if digitalBasisMixed}}別紙1の一覧の「電子」欄に「受領額」とある作品は乙が再許諾先その他の配信事業者から受領した金額（税抜）× 料率（別紙1の一覧の「電子」欄）、「配信価格」とある作品は乙又は再許諾先による配信の配信価格（税抜）× ダウンロード数 × 料率（別紙1の一覧の「電子」欄）とする。「受領した金額」とは、再許諾先その他の配信事業者から当該作品の電子書籍配信の対価として乙が現実に受領した額をいい、消費税相当額を含まない。{{else}}乙又は再許諾先による配信の配信価格（税抜）× ダウンロード数 × 料率（別紙1の一覧の「電子」欄）。{{/if}}{{/if}}「電子」欄が「—」の作品には電子書籍配信の許諾料は発生しない。</td></tr>
  {{#if v5Translation}}<tr><td class="k">翻訳版</td><td>乙が翻訳版の再許諾先から翻訳版の出版・配信の対価として現実に受領した金額（前払金、最低保証料および印税を含む。）× 料率（別紙1の一覧の「紙」「電子」欄に「翻訳版」として記載した率。同欄に自社で出版・配信する分の料率を記載した作品は、備考欄の率）。受領した金額は、再許諾先の所在国で源泉徴収された税額、海外送金に係る手数料および消費税相当額を控除した後の、乙の実受領額とする。外貨で受領したときは、乙の口座への着金額（円）による。</td></tr>{{/if}}
</table>

<h2><span class="no">05</span>支払時期・方法<span class="en">PAYMENT</span></h2>
<table class="kv">
  <tr><td class="k">紙媒体出版</td><td>{{#if hasPrintMedia}}{{#if v5PrintPayText}}{{v5PrintPayText}}{{else}}刷ごとに、当該刷の刊行日（増刷は発行日）を含む月の翌月末日までに支払う。{{/if}}{{else}}—{{/if}}</td></tr>
  <tr><td class="k">電子書籍配信</td><td>{{#if hasDigitalMedia}}{{#if v5DigitalPayText}}{{v5DigitalPayText}}{{else}}毎年1月1日〜3月31日、4月1日〜6月30日、7月1日〜9月30日及び10月1日〜12月31日を集計期間とし、乙は、各集計期間について再許諾先（配信事業者）から受領した報告に基づき、当該集計期間の翌四半期の末日までに支払う。{{/if}}{{else}}—{{/if}}</td></tr>
  {{#if v5Translation}}<tr><td class="k">翻訳版</td><td>乙が翻訳版の再許諾先から対価を受領した日を含む月の{{payTranslation}}までに支払う。</td></tr>{{/if}}
  <tr><td class="k">消費税・源泉</td><td>上記金額は税抜とし、消費税（{{taxRate}}%）を別途加算する。{{#if withholding}}乙は法令に基づき所得税及び復興特別所得税を源泉徴収し、その残額を支払う。{{else}}甲が法人であるため源泉徴収は行わない。{{/if}}</td></tr>
  <tr><td class="k">報告</td><td>乙は支払の際、作品ごとの刷部数・定価・ダウンロード数・配信価格（受領した金額を基準とする作品はその額）を記載した明細を甲に提出する。再許諾先が行うものは、再許諾先ごとに、受領した報告の対象期間を併記する。{{#if v5Translation}}翻訳版については、再許諾先から受領した報告の対象期間、部数（ダウンロード数）および受領額を明細に記載する。{{/if}}</td></tr>
  <tr><td class="k">振込先</td><td>{{#if hasBank}}{{BANK_INFO}}　{{/if}}振込手数料は乙の負担とする。</td></tr>
</table>

<h2><span class="no">06</span>権利処理・著作権表示<span class="en">RIGHTS / CREDIT</span></h2>
<table class="kv">
  <tr><td class="k">第三者の知的財産</td><td>一覧の「共同著作・第三者権利」欄に記載のある作品について、当該第三者の権利処理は甲が行い、甲は当該第三者に対する対価の支払について乙に責任が及ばないことを保証する。</td></tr>
  <tr><td class="k">著作権表示</td><td>乙は対象出版物の奥付その他甲乙が合意した位置に、一覧の「著作権表示」欄の表示を行う。表示位置に個別の指定がある場合は備考欄による。{{#if v5Translation}}乙は、翻訳版の再許諾先に、翻訳版において、原著作物の題号、原著作者名および一覧の「著作権表示」欄の表示を、翻訳物であることが分かる形で行わせる。{{else}}{{#if translationDerivative}}別途合意により翻訳物を出版するときは、原著作物の題号及び原著作者名を、翻訳物であることが分かる形で表示する。{{/if}}{{/if}}</td></tr>
</table>

<h2><span class="no">07</span>出版に関する定め<span class="en">PUBLISHING TERMS</span></h2>
<p>本条は、基本契約第3条第5項に定める事業別条項（出版）とし、変更するときは第9条（特約事項）に定める。</p>
<table class="kv">
  <tr><td class="k">権利の形・独占</td><td>別紙1の一覧の「紙」欄が非独占の作品は非独占の利用許諾、独占の作品は独占的利用許諾とする。ただし、同一覧の備考欄または第9条（特約事項）に「出版権設定」とある作品は、甲は乙に、紙媒体につき著作権法第80条第1項第1号の出版権を設定する（電子書籍が独占で、電子書籍にも設定する旨の記載があるときは、あわせて同項第2号の出版権を設定する。）。独占とある媒体について、甲は、許諾期間中、許諾地域・言語において、対象著作物を同一の媒体による出版物（対象著作物の一部を対象出版物に収録する場合は、対象出版物と同一または類似の構成でこれと競合する出版物）として自ら出版または配信せず、第三者にこれを許諾しない。ただし、第9条（特約事項）で甲に留保した利用、および対象出版物と競合しない方法による甲の利用を妨げない。</td></tr>
  <tr><td class="k">出版権の内容</td><td>出版権を設定した作品について、出版権の存続期間は当該作品の許諾期間とする。著作権法第81条の出版の時期および継続出版の義務は、同条ただし書の別段の定めとして、基本契約第10条（販売）および第11条（販売終了）による。乙は、紙媒体について改めて複製しようとするときは、その都度あらかじめ著作者に通知する（同法第82条第2項。甲が著作者でないときは、乙は甲に通知し、甲がこれを著作者に伝える。）。同法第80条第2項に定める全集その他の編集物への収録は、同項の定めによる。甲は、乙が同法第80条第3項により第三者に複製または公衆送信を許諾することを承諾する。甲は出版権の設定の登録に協力し、出版権が消滅したときは乙が抹消の登録に協力する。</td></tr>
  <tr><td class="k">電子書籍・貸与</td><td>電子書籍は、別紙1の一覧の「電子」欄に独占と明示した作品を除き非独占の利用許諾とし、乙は適切な技術的保護手段を施す。乙は、紙媒体出版物の貸与および図書館等による電子書籍の貸出について、管理団体を通じて許諾し、使用料を受領することができる。甲への配分は第9条（特約事項）に定め、定めがないときは乙が受領した使用料に当該作品の紙・電子の料率を乗じた額とする。</td></tr>
  <tr><td class="k">原稿の引渡し・校正</td><td>原稿を新たに引き渡す作品について、甲は、甲乙が別に定める期日までに完全な原稿（乙が出版に適すると合理的に認めたものをいう。）を乙に引き渡す。校正は甲乙が協力して行い、甲は乙に校正を委ねることができる。</td></tr>
  <tr><td class="k">改訂版・新版</td><td>増刷、誤植・誤記の訂正、組版・装丁・判型の変更その他の軽微な修正は本条件書による。仮題から正式な書名への変更およびISBNその他の書誌情報の確定・変更は、乙から甲への通知による。本文の実質的な変更、増補、改訂版、合本版、文庫版、新装版その他の新たな版は、甲の承諾を得て、新たな条件書による。甲が改訂版等を第三者から出版しようとするときは、乙に優先交渉の機会を与える。</td></tr>
</table>

<h2><span class="no">08</span>旧合意との関係<span class="en">PRIOR AGREEMENTS</span></h2>
<p>対象著作物に関する甲乙間の従前の合意（覚書・電子メールその他形式を問わない）の扱いは、基本契約第27条により第9条（特約事項）に定める。定めのない従前の合意は存続し、本条件書と抵触する部分は本条件書が優先する。本条件書と基本契約が矛盾する場合は本条件書が優先する。</p>

<h2><span class="no">09</span>特約事項<span class="en">SPECIAL TERMS</span></h2>
{{#if specialNotes}}<p>{{specialNotes}}</p>{{else}}<p>なし</p>{{/if}}

<div class="tail">
<h2><span class="no">10</span>通知先<span class="en">NOTICES</span></h2>
<table class="kv notice">
  <tr><td class="k"><div class="fix">甲</div></td><td><div class="fix">{{licensorContact}}</div></td></tr>
  <tr><td class="k"><div class="fix">乙</div></td><td><div class="fix">{{licenseeContact}}</div></td></tr>
</table>

{{#if showSignature}}
<!-- 署名欄（署名・押印のどちらでもよい）。記名（名称・代表者）は自動で刷る。署名日の枠と「署名／押印」の場所は空のまま。 -->
<table class="sign">
  <tr>
    <td>
      <span class="who">LICENSOR / 許諾者（甲）</span>
      <div class="field"><span class="lbl">署名日</span><span class="box"></span></div>
      <div class="field seal-row"><span class="lbl">記名<br>署名／押印</span><span class="box sign-box"><span class="pname"><b>{{licensorName}}</b>{{#if licensorRep}}<br>{{licensorRep}}{{/if}}</span><span class="stamp">印</span></span></div>
    </td>
    <td>
      <span class="who">LICENSEE / 被許諾者（乙）</span>
      <div class="field"><span class="lbl">署名日</span><span class="box"></span></div>
      <div class="field seal-row"><span class="lbl">記名<br>署名／押印</span><span class="box sign-box"><span class="pname"><b>{{licenseeName}}</b>{{#if licenseeRep}}<br>{{licenseeRep}}{{/if}}</span><span class="stamp">印</span></span></div>
    </td>
  </tr>
</table>
{{/if}}
</div>

<!-- 別紙（対象著作物一覧だけ）。本文（署名欄まで）の後ろに改ページして付ける。 -->
<div class="annex">
<div class="part">
<h2><span class="no">別紙1</span>対象著作物一覧<span class="en">LICENSED WORKS REGISTER</span></h2>
<p class="lead">一覧の1行が作品1点（備考がある作品は同じNo.の下に続ける）。紙・電子の料率と独占区分は、それぞれの媒体について甲乙間で合意した条件を示す（電子の料率の算定の基礎は第4条による）。「—」はその媒体の許諾が無いことを示す。許諾期間は作品ごとに同じNo.の下の行に示し、「更新 n 回」は許諾開始日（刊行日）から本条件書の締結日までに自動更新した回数を示す（第3条）。自動更新しない作品は「更新なし」、更新を止めた作品は「以後更新しない」と付す。</p>
<table class="grid">
  <thead>
    <tr>
      <th class="c" style="width:7mm">No.</th>
      <th>原著作物名／対象出版物名</th>
      <th style="width:30mm">著作権表示</th>
      <th style="width:26mm">共同著作・第三者権利</th>
      <th class="c" style="width:20mm">紙<span class="l2">料率／独占区分</span></th>
      <th class="c" style="width:20mm">電子<span class="l2">料率／独占区分</span></th>
    </tr>
  </thead>
  {{#each titles}}
  <tbody>
    <tr{{#if hasNoteRow}} class="has-sub"{{/if}}>
      <td class="c">{{no}}</td>
      <td><b>{{title}}</b>{{#if edition}}<span class="role">{{edition}}</span>{{/if}}</td>
      <td>{{copyright}}</td>
      <td>{{thirdParty}}</td>
      <td class="c">{{printRate}}{{#if hasPrint}}／{{printExclusivity}}{{/if}}</td>
      <td class="c">{{digitalRate}}{{#if digitalBasisTag}}<span class="l2">{{digitalBasisTag}}</span>{{/if}}{{#if hasDigital}}／{{digitalExclusivity}}{{/if}}</td>
    </tr>
    {{#if hasNoteRow}}
    <tr>
      <td class="sub"></td>
      <td class="sub" colspan="5">{{#if hasTerm}}許諾期間　{{term}}{{/if}}{{#if hasShares}}　／　共同著作　{{coAuthors}}{{#if payeeShare}}（{{payeeShare}}）{{/if}}{{/if}}{{#if noteBrief}}　／　備考　{{noteBrief}}{{else}}{{#if note}}　／　備考　{{note}}{{/if}}{{/if}}</td>
    </tr>
    {{/if}}
  </tbody>
  {{/each}}
  {{#unless titles.length}}
  <tbody><tr><td></td><td colspan="5">（対象著作物がありません。条件明細を選んでください）</td></tr></tbody>
  {{/unless}}
</table>
</div>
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
  SELECT category INTO base_category FROM v3.document_templates WHERE template_key = 'pub_license_terms_v3_annex';

  SELECT t.id, v.html_source INTO tpl_id, cur
    FROM v3.document_templates t
    LEFT JOIN v3.document_template_versions v ON v.id = t.current_version_id
   WHERE t.template_key = 'pub_license_terms_v5_annex';
  IF tpl_id IS NULL THEN
    INSERT INTO v3.document_templates (template_key, label, category, number_prefix, is_active)
    VALUES ('pub_license_terms_v5_annex', '個別利用許諾条件書V5（出版・別紙形式）', base_category, 'PUBT', true)
    RETURNING id INTO tpl_id;
  ELSE
    UPDATE v3.document_templates SET number_prefix = COALESCE(number_prefix, 'PUBT'), is_active = true WHERE id = tpl_id;
  END IF;
  IF cur IS NOT DISTINCT FROM html THEN
    RAISE NOTICE '283: 個別利用許諾条件書V5（出版・別紙形式）は登録済み（本文も同じ）。何もしません';
    RETURN;
  END IF;
  SELECT COALESCE(max(version_no), 0) + 1 INTO next_no
    FROM v3.document_template_versions WHERE template_id = tpl_id;
  INSERT INTO v3.document_template_versions (template_id, version_no, html_source, variables, comment, created_by)
  VALUES (tpl_id, next_no, html, vars, '283: 個別利用許諾条件書V5（出版・別紙形式）', 'sql:283')
  RETURNING id INTO new_id;
  UPDATE v3.document_templates SET current_version_id = new_id WHERE id = tpl_id;
  RAISE NOTICE '283: 個別利用許諾条件書V5（出版・別紙形式）を版 % として登録しました（版id %）', next_no, new_id;
END
$do$;

COMMIT;

-- 確認
SELECT t.template_key AS キー, t.label AS 名前, t.number_prefix AS 採番, t.is_active AS 有効,
       v.version_no AS 版, length(v.html_source) AS 本文の長さ,
       (strpos(v.html_source, '<!-- pub_license_terms_v5_annex r13 -->') > 0) AS 目印
  FROM v3.document_templates t
  LEFT JOIN v3.document_template_versions v ON v.id = t.current_version_id
 WHERE t.template_key = 'pub_license_terms_v5_annex';

-- =====================================================================
-- 283 著作物利用許諾基本契約書V5（license_master_v5）r7
--
--   出版の契約書の見直し（2026-12。法務レビューの指摘の反映。法務部の確認前は配備の一覧に入れない）。
--   本文が違えば新しい版として入る。決定済みの文書は中身を凍らせてあるので、過去の PDF は変わらない。
--   戻すときは、ひとつ前の版へ current_version_id を向け直す。
--   ・条の番号は変えない。第7条（人格権：本条の範囲の不行使・甲が処理する著作者の同意）、第8条（公表前の著作物の外部 AI への入力）、
--     第15条（改変の責任の切り分け）、第17条（侵害対応への協力）、第19条（個人番号）、第20条（承継人の通知・支払の留保）、
--     第21条（不可抗力の通知・長期化）、第22条（是正できない重大な違反）、第24条・第25条（終了後：重ねて払わない・権利侵害のときは続けない）、
--     第29条（通知先の変更）。
--
--   本文は infra/v3/templates/license_master_v5.html（このファイルは infra/v3/tools/make-template-sql.mjs が組み立てる）。
--   何度流しても同じ（未登録なら登録、登録済みで本文が同じなら何もしない、本文が違えば新しい版）。
--
--   実行: Cloud SQL Studio にそのまま貼る／ローカルは
--         docker compose run --rm ops sql /v3/283_pub_contracts_review.sql
--   止めるとき: UPDATE v3.document_templates SET is_active = false WHERE template_key = 'license_master_v5';
-- =====================================================================

BEGIN;

DO $do$
DECLARE
  html constant text := $tpl$<!-- license_master_v5 r7 -->
<!--
  著作物利用許諾基本契約書V5（license_master_v5）。出版・ボードゲーム共通の基本契約。本番へは infra/v3/212 が運ぶ
  （infra/v3/tools/make-template-sql.mjs で本文から作る。直すときはここを直して SQL を作り直す）。
  事業別条項（出版・ボードゲーム）は基本契約に置かず、個別利用許諾条件書V5 に置く（第3条第5項）。
  差し込みは licenseMasterV5Patch（apps/legalbridge-v3/src/server/documents/license-master-v5.ts）の値。
  ページ番号・書類番号は @page の余白ボックスで出す（描画器は Chromium の既定のヘッダー・フッターを切っている）。
-->
<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="utf-8">
<title>著作物利用許諾基本契約書 {{docNo}}</title>
<style>
  @page {
    size: A4 portrait;
    margin: 13mm 14mm 16mm;
    @bottom-left {
      content: "著作物利用許諾基本契約書　{{docNo}}";
      font: 6.5pt "Noto Sans CJK JP", "Yu Gothic", sans-serif; color: #777; vertical-align: top; padding-top: 3mm;
    }
    @bottom-right {
      content: counter(page) " / " counter(pages);
      font: 6.5pt "Noto Sans CJK JP", "Yu Gothic", sans-serif; color: #777; vertical-align: top; padding-top: 3mm;
    }
  }
  * { box-sizing: border-box; }
  body { font-family: "Noto Sans CJK JP", "Noto Sans JP", "Hiragino Sans", sans-serif; font-size: 8.6pt; line-height: 1.52; color: #222; margin: 0; }
  /* 題名は中央、締結日・書類番号は右上。 */
  .head { margin-bottom: 4px; }
  h1 { font-size: 17pt; margin: 2px 0 8px; letter-spacing: .08em; text-align: center; }
  .meta { font-size: 8pt; color: #555; text-align: right; line-height: 1.5; }
  .meta b { font-family: monospace; font-weight: 600; color: #333; }
  .sub { font-size: 10.5pt; font-weight: 700; margin: 6px 0 8px; }
  .box { background: #f3f3f3; padding: 8px 10px; margin-bottom: 12px; }
  .box .grid { display: grid; grid-template-columns: 50% 50%; row-gap: 1px; font-size: 8.4pt; }
  .box .lbl { font-weight: 700; color: #444; }
  .box .pre { margin-top: 6px; padding-top: 6px; border-top: 1px solid #ddd; color: #555; font-size: 8pt; }
  h2 { break-after: avoid; font-size: 10.5pt; border-left: 4px solid #222; padding-left: 7px; margin: 14px 0 6px; }
  h3 { font-size: 9pt; background: #eee; padding: 2px 6px; margin: 10px 0 4px; }
  .kv { display: grid; grid-template-columns: 25% 75%; row-gap: 3px; margin: 0 0 4px 6px; }
  .kv .k { color: #555; }
  /* 条は項の境目でページを分けてよい（条ごと送ると長い条の前に大きな空白が出る）。項の途中・見出しの直後では分けない。 */
  .art { margin: 0 0 3px; text-align: justify; orphans: 3; widows: 3; }
  .art b { font-weight: 700; }
  .art .p { display: block; padding-left: 1.1em; text-indent: -1.1em; break-inside: avoid; }
  .chap { break-after: avoid; font-weight: 700; color: #555; font-size: 8.2pt; margin: 8px 0 2px; }
  .end { text-align: right; color: #555; margin-top: 4px; }
  .sig { break-inside: avoid; display: grid; grid-template-columns: 1fr 1fr; border: 1px solid #ccc; margin-top: 6px; }
  .sig > div { padding: 8px 10px; position: relative; }
  .sig > div + div { border-left: 1px solid #ccc; }
  .sig .t { font-weight: 700; margin-bottom: 4px; }
  .sig .f { font-size: 7.4pt; color: #666; margin-top: 4px; }
  .sig .v { border-bottom: 1px solid #555; width: 66%; min-height: 16px; }
  .sig .seal { position: absolute; right: 12px; top: 34px; width: 60px; height: 60px; border: 1px solid #ccc; font-size: 7.4pt; color: #777; display: flex; align-items: center; justify-content: center; text-align: center; }
  .special { white-space: pre-wrap; }
  .note { break-after: avoid; font-size: 7.6pt; color: #666; }
</style>
</head>
<body>

<div class="head">
  <div class="meta">締結日：{{formatDateCompact signDate}}<br>書類番号：<b>{{docNo}}</b></div>
  <h1>著作物利用許諾基本契約書</h1>
</div>

<div class="box">
  <div class="grid">
    <div class="lbl">当事者</div><div></div>
    <div>許諾者（甲）：{{licensorName}}</div><div>被許諾者（乙）：{{licenseeName}}</div>
  </div>
  <div class="pre">{{licensorName}}（以下「甲」という。）と{{licenseeName}}（以下「乙」という。）は、甲が権利を有する著作物の利用許諾に関する基本的な条件について、本書のとおり契約（以下「本契約」という。）を締結する。</div>
</div>

<h2>1. 基本条件</h2>
<div class="kv">
  <div class="k">個別条件書</div><div>個別利用許諾条件書は本契約と一体をなし、矛盾するときは個別条件書が優先する（第3条）。</div>
  <div class="k">業務委託</div><div>乙が発行する発注書による（第12条）</div>
  <div class="k">有効期間</div><div>締結日から{{termYears}}年間。満了3か月前までに書面で申入れがなければ{{termYears}}年ごとに自動更新。個別条件書の許諾期間は、締結時の残存期間が2年以上なら本契約の満了日まで、2年未満なら満了日からさらに{{termYears}}年（第23条）</div>
  <div class="k">支払先</div><div>{{#if hasBank}}{{BANK_INFO}} ／ {{/if}}振込手数料：乙負担</div>
  <div class="k">税務</div><div>消費税：外税 ／ 源泉徴収：{{#if withholding}}あり{{else}}なし{{/if}} ／ 適格請求書発行事業者：{{#if licensorInvoiceNo}}登録済（{{licensorInvoiceNo}}）{{else}}未登録{{/if}}</div>
  <div class="k">通知先</div><div>甲：{{licensorContact}}<br>乙：{{licenseeContact}}</div>
  <div class="k">準拠法・管轄</div><div>日本法 ／ 東京地方裁判所（第一審専属）</div>
</div>

<h2>2. 契約条項</h2>

<div class="chap">第1章　総則</div>
<p class="art"><b>第1条（目的・適用）</b>　本契約は、甲が乙に対し、甲が権利を有する著作物の利用を許諾するにあたっての基本条件と、乙が甲に委託する業務の基本条件を定める。利用許諾に関する定めは第3条の個別条件書が締結された著作物に、委託業務に関する定めは第12条の発注書が発行された業務に適用する。乙は、個別条件書の締結前でも、発注書により委託業務を発注できる。</p>
<p class="art"><b>第2条（定義）</b>　本契約において、(1)「本著作物」とは個別条件書の対象著作物欄に記載された著作物（原稿、イラスト、ルール、キャラクター、設定その他の構成要素を含む。）を、(2)「本製品」とは乙が本著作物を利用して制作する出版物、電子書籍、ボードゲーム製品その他個別条件書に定める製品を、(3)「個別条件書」とは第3条に基づき締結される個別利用許諾条件書（追加・変更の合意書を含む。）をいう。</p>
<p class="art"><b>第3条（個別条件書）</b>　甲および乙は、本著作物ごとに個別条件書を締結し、対象著作物、利用類型、独占・非独占の別、許諾地域・言語・期間、対価の算定方式と支払時期、監修、著作権表示、生成AIの利用の有無（利用するときはその範囲と方法）その他の個別条件を定める。
<span class="p">2　条件が未確定でも開発等を先行させる必要があるときは、個別条件書に「暫定許諾」と明記し、確定の期限（定めがないときは暫定許諾の開始日から6か月）と暫定の対価（料率等）を定めて、許諾を開始できる。暫定許諾で乙が行えるのは、個別条件書に定めがない限り、試作、監修のための提出および発売前の告知に限る。量産、予約の受付、販売および再許諾は、個別条件書にその旨と範囲を定めたときに限り行える。期限までに確定した条件は、暫定許諾の開始日に遡って適用する。</span>
<span class="p">3　前項の期限までに条件が確定しないときは、暫定許諾は期限の到来をもって終了する。この場合、乙は新たな製造、配信および再許諾を中止し、前項により量産が認められていたときに限り、終了までに製造した本製品を終了日から6か月間（個別条件書に別段の定めがあるときはその期間）販売できる。乙は、終了日現在の在庫数と終了までの製造数・販売数を甲に報告し、これらの対価は暫定の対価により精算する。</span>
<span class="p">4　個別条件書に記載のない利用は許諾されない。新たな利用は、追加の個別条件書その他の書面による合意を要する。</span>
<span class="p">5　個別条件書には、利用類型（出版、ボードゲーム等）に応じて乙所定の事業別条項を定める。事業別条項は個別条件書と一体をなし、これを変更するときは個別条件書の特約事項に定める。特約事項で本契約または事業別条項を変更するときは、変更する条項とその内容を特定して記載する。</span></p>

<div class="chap">第2章　許諾</div>
<p class="art"><b>第4条（利用許諾）</b>　甲は乙に対し、個別条件書に定める範囲で、本著作物を複製、翻案、公衆送信、頒布その他本製品の制作・販売に必要な方法で利用することを許諾する。独占・非独占の別が個別条件書にないときは非独占とする。
<span class="p">2　前項の許諾には、本製品の広告宣伝・販売促進のための本著作物の一部利用（表紙、イラスト、画像等）を含み、その対価は無償とする。</span></p>
<p class="art"><b>第5条（再許諾・委託）</b>　乙は、印刷・製造・流通・配信その他本製品の制作・販売に必要な範囲で第三者に委託し、または再許諾できる。これ以外の再許諾（海外版、商品化等）は、個別条件書に定めがある場合または甲の事前の書面承諾を得た場合に限る。
<span class="p">2　乙は、再許諾先に本契約と同等の義務を課し、その行為について甲に対し責任を負う。</span></p>
<p class="art"><b>第6条（成果物の帰属）</b>　乙または乙の委託先が本製品のために創作した部分（編集、装丁、組版データ、翻訳、ルール改変、デザイン等）の権利は乙に帰属する。乙は、委託先との契約により、当該部分の著作権の譲渡または必要な利用許諾を確保し、その著作者の著作者人格権の取扱いを取り決める。ただし、本著作物に係る甲の権利（著作権法第28条の権利を含む。）を制限しない。</p>
<p class="art"><b>第7条（著作者人格権の尊重）</b>　乙は、本著作物の著作者の著作者人格権を尊重し、本製品の制作・販売にあたって、著作者の意思と本著作物の趣旨に配慮する。
<span class="p">2　乙は、本製品に、個別条件書の定めまたは甲の希望に従い、著作者の氏名（筆名を含む。）を表示する。著作者が表示を望まないときは、その意向に従う。</span>
<span class="p">3　乙は、本著作物の内容を実質的に変更するときは、第9条第2項により甲の事前の承諾を得る。誤字脱字の訂正、表記の統一、レイアウト・判型・色調の調整その他本製品の制作に通常必要な範囲の修正は、本著作物の趣旨を損なわない範囲で行い、甲から求めがあるときはその内容を説明する。</span>
<span class="p">4　乙は、著作者の名誉または声望を害する方法で本著作物を利用しない。</span>
<span class="p">5　甲以外に本著作物の著作者（共同著作者、甲の委託先その他実際に創作した者）があるときは、甲は、本条の内容をその者に伝え、その者の意向を乙に取り次ぐ。個別条件書により甲が第三者の権利の処理を行う本著作物については、甲は、乙が本条に従って行う利用および修正に対する当該著作者の同意を得る。甲は、自らが著作者である本著作物について、乙が本条に従って行う利用および修正に対し、著作者人格権を行使しない。</span></p>
<p class="art"><b>第8条（生成AIの取扱い）</b>　本条において「生成AI」とは、指示に応じて文章、画像、音声その他の表現を自動的に生成する人工知能技術をいう。
<span class="p">2　甲は乙に対し、本著作物（甲が第三者に制作させた部分を含む。）が、生成AIにより生成された表現を含まず、甲または正当な権利者の創作によるものであることを表明し、保証する。ただし、個別条件書に生成AIの利用範囲と方法を明記して乙が承諾したものは除く。</span>
<span class="p">3　誤字脱字の確認、資料の検索、表現を生成しない画像処理その他、本著作物の表現そのものを生成しない補助的な利用は、前項の生成AIの利用に当たらない。</span>
<span class="p">4　甲は、個別条件書の締結後に本著作物を加筆、修正、追加制作する場合も、乙の書面による事前の承諾なく生成AIを利用しない。</span>
<span class="p">5　甲は、乙から合理的な求めがあったときは、制作過程を示す資料（下書き、ラフ、レイヤー付きデータ、制作記録等）を提示するなど、第2項の確認に協力する。</span>
<span class="p">6　甲が第2項または第4項に違反したときは、乙は、当該本著作物について、差替えまたは修正の請求、当該個別条件書の解除および損害（本製品の回収、廃棄、再制作の費用を含む。）の賠償の請求ができる。</span>
<span class="p">7　前項にかかわらず、甲が、乙からの指摘または第三者からの申立てを受ける前に自ら違反を発見して乙に書面で申告し、乙の求めに応じて相当の期間内に差替えまたは修正を完了したときは、甲の賠償責任は、差替えまたは修正のために乙に生じた費用（再制作、再校正、データ差替え等の費用）に限られる。ただし、甲に故意があるときは、この限りでない。</span>
<span class="p">8　乙は、甲の書面による事前の承諾なく、本著作物を生成AIその他のAIシステムの学習用データとして利用し、または第三者に提供しない。乙は、公表前の本著作物を外部の生成AIサービスに入力するときは、入力した情報が当該サービスの学習に利用されず、かつ秘密が保持されるものに限る。乙は、再許諾先および委託先にも同等の制限を課す。</span></p>

<div class="chap">第3章　制作・販売・業務委託</div>
<p class="art"><b>第9条（制作・監修）</b>　乙は、自己の責任と費用で本製品を企画・制作し、仕様、構成、デザインその他の制作内容を決定する。
<span class="p">2　乙が本著作物の内容（題号、名称、キャラクターの設定、ルールの根幹を含む。）を実質的に変更するときは、甲の事前の承諾を得る。編集上または制作上必要な軽微な修正は、この限りでない。</span>
<span class="p">3　個別条件書で甲の監修を定めたときは、乙は、監修の対象（校正刷り、表紙、試作サンプル、パッケージ、広告物等）を甲に提示する。甲は、受領後10営業日以内に回答し、合理的な理由なく承認を拒まない。期間内に回答がないときは、承認したものとみなす。</span></p>
<p class="art"><b>第10条（販売）</b>　乙は、本製品の価格、発行部数・製造数量、仕様、販路、販売方法および時期を自らの裁量で決定し、印刷、製造、流通その他の業務を第三者に委託できる。ただし、本著作物の価値または甲の名誉・信用を著しく損なう態様では販売しない。
<span class="p">2　乙は、発売前に、発売予定日、予定部数・数量および販売地域の概要を甲に通知する。</span>
<span class="p">3　許諾地域内で販売した本製品が越境EC等により許諾地域外に流通しても、乙が意図的に助長したものでない限り、許諾地域の違反とはしない。</span></p>
<p class="art"><b>第11条（販売終了）</b>　利用類型（紙書籍、電子書籍、ボードゲーム製品、デジタル版等）ごとに、販売可能な在庫または配信が実質的に失われ、乙に重版、再製造または再配信の予定がない状態が12か月続いたときは、甲は、乙に継続の意思を書面で確認できる。
<span class="p">2　乙が前項の確認の受領後45日以内に継続の意思を通知せず、または通知後6か月以内に重版、再製造、再配信等に着手しないときは、甲は、当該利用類型に限り許諾を終了できる。他の利用類型および本契約の効力には影響しない。</span></p>

<p class="art"><b>第12条（業務の委託）</b>　乙は、甲に対し、本製品に関する執筆、加筆・修正、イラスト・デザインの制作、監修、翻訳、イベントへの出演その他の業務（以下「委託業務」という。）を委託することができる。
<span class="p">2　委託業務の内容、納期、報酬の額、支払期日その他の条件は、乙が発行する発注書（電子メールその他の電磁的方法によるものを含む。）に定める。発注書は本契約に基づく個別契約とし、発注書に定めのない事項は本契約による。成果物の利用を報酬に含めるときは、含まれる利用の範囲（本製品、媒体、版または刷）を発注書に記載する。発注書だけで成果物の利用許諾を完結させるときは、対象、媒体、地域、期間その他の利用の範囲を発注書に明記する。</span>
<span class="p">3　委託業務に特定受託事業者に係る取引の適正化等に関する法律（以下「フリーランス法」という。）または製造委託等に係る中小受託事業者に対する代金の支払の遅延等の防止に関する法律（以下「取適法」という。）が適用されるときは、乙はこれらを遵守し、発注書をもって取引条件の明示とする。報酬は、成果物の受領日（成果物の無い監修・出演等の役務は、その役務の提供を終えた日）から60日以内のできる限り短い期間内で発注書に定める期日までに支払う。</span>
<span class="p">4　乙は、甲の責めに帰すべき事由がないのに、成果物の受領を拒み、報酬を減額し、または成果物を返品しない。乙が報酬の支払を遅延したときは、支払期日の翌日から支払日まで、フリーランス法または取適法が適用される取引では年14.6%、その他の取引では年3%の割合による遅延損害金を支払う。</span>
<span class="p">5　委託業務により甲が新たに創作した成果物の著作権は、発注書に譲渡の定めがない限り甲に留保され、成果物は本著作物として乙に利用が許諾される。発注書に譲渡の定めがあるときは、成果物の著作権（著作権法第27条および第28条の権利を含む。）は報酬の支払時に乙に移転し、その対価は報酬に含まれる。甲が従前から有していた権利は甲に留保される。</span>
<span class="p">6　前項により甲に著作権が留保される成果物の利用の対価は、次の各号のとおりとする。</span>
<span class="p">(1)　個別条件書または発注書に利用許諾の条件（利用許諾料の算定方式等）の定めがないとき　委託業務の報酬に、発注書に定める本製品への利用に係る利用許諾料を含む。</span>
<span class="p">(2)　利用許諾の条件の定めがあり、その適用の開始を特定の版、刷、製造回その他の時点（例：第2版以降）と定めたとき　適用の開始前の利用（例：初版）に係る利用許諾料は委託業務の報酬に含まれ、適用の開始以後の利用については、個別条件書に定める利用許諾料のみを支払う。</span>
<span class="p">(3)　利用許諾の条件の定めがあり、適用の開始の定めがないとき　委託業務の報酬とは別に、当初から個別条件書に定める利用許諾料を支払う。</span>
<span class="p">7　前項の「版」および「刷」は発注書または個別条件書の記載による。初版の増刷（第2刷以降）の利用許諾料が報酬に含まれるかは発注書に定め、定めがないときは、報酬に含まれるのは初版第1刷の利用に係るものに限る。</span>
<span class="p">8　乙は、委託業務に関し、甲に対するハラスメントの防止に必要な措置を講じ、甲からの相談に適切に対応する。</span>
<span class="p">9　委託業務に関するハラスメントその他不当な取扱いの相談窓口は、次のとおりとする。KADOKAWAグループホットライン（WEBフォーム：https://koueki-tsuhou.com/slmfze8pka9s/　電話：0120-996-206　平日8:30〜19:00／土曜8:30〜17:00）</span>
<span class="p">10　乙は、甲が前項の相談を行ったことを理由として、甲に不利益な取扱いをしない。</span></p>

<div class="chap">第4章　対価</div>
<p class="art"><b>第13条（対価）</b>　乙は甲に対し、個別条件書に定める算定方式（印税方式、製造数量方式、売上方式、一括払い（買取）方式、再許諾収入の分配その他）により算定した対価を支払う。献本、見本、販促のための無償頒布分は対価の対象としない。</p>
<p class="art"><b>第14条（支払・報告・監査）</b>　乙は、個別条件書に定める時期に、算定根拠（数量、単価、料率）を記載した明細を甲に提出のうえ、基本条件記載の口座へ振り込んで支払う。消費税は外税とし、法令に基づき源泉徴収を行う。甲は適格請求書発行事業者の登録状況とその変更を乙に通知する。
<span class="p">2　甲は、明細に疑義があるときは受領後12か月以内に申し出ることができ、乙は算定の根拠資料を合理的な範囲で開示する。</span>
<span class="p">3　甲は、対価の計算を確認するため、年1回を限度として、30日前までに書面で通知したうえで、乙の通常の営業時間内に、乙の帳簿その他の関係書類を監査することができる。監査は、甲自らまたは甲が指定する公認会計士、税理士その他守秘義務を負う専門家が行い、対象は監査の通知日から遡って2年以内の期間とする。</span>
<span class="p">4　監査の費用は甲の負担とする。ただし、監査の結果、対象期間の支払額に5%以上の過少支払が判明したときは、合理的な監査費用は乙の負担とする。</span>
<span class="p">5　監査の結果、過少支払が判明したときは、乙は不足額を速やかに支払う。過払いが判明したときは、以後の支払と相殺し、または甲が返還する。監査で知り得た乙の情報は、第18条の秘密情報として扱う。</span></p>

<div class="chap">第5章　権利の保証と保全</div>
<p class="art"><b>第15条（表明保証）</b>　甲は乙に対し、(1)本著作物について許諾に必要な権利を有し、または権利者から必要な権限を得ていること、(2)個別条件書に開示したものを除き、乙の利用に第三者の追加許諾や対価の支払を要しないこと、(3)本著作物が第三者の権利を侵害せず、法令・公序良俗に反しないことを表明し保証する。第三者の原作・素材を含むときは、原許諾の概要を個別条件書に記載する。
<span class="p">2　甲が前項に違反し第三者との紛争が生じたときは、甲は自己の責任と費用で解決し、乙の損害（合理的な弁護士費用を含む。）を賠償する。</span>
<span class="p">3　乙が本製品のために追加した素材、乙が行った改変（甲が提供した本著作物に既に存在した権利の瑕疵によるものを除く。）または乙が定めた製品の仕様に起因して第三者との紛争が生じたときは、乙が自己の責任と費用で解決する。紛争の原因が甲乙の双方にあるときは、それぞれの原因の程度に応じて負担する。</span>
<span class="p">4　本製品について第三者から請求を受けた当事者は、速やかに相手方に通知する。前2項により責任を負う当事者がその防御と解決を主導し、相手方は合理的な範囲で協力する。責任を負う当事者は、相手方の事前の承諾なく、相手方の責任を認める内容の和解をしない。紛争の解決のために素材の差替え、販売の停止または本製品の回収を要するときは、その費用は紛争の原因を生じた当事者が負担する。</span></p>
<p class="art"><b>第16条（著作権表示）</b>　乙は、本製品の適切な位置に、個別条件書に定める著作権表示（©表示、権利者名、発行年等）を行う。</p>
<p class="art"><b>第17条（侵害への対応）</b>　本著作物に対する第三者の侵害を知ったときは、甲乙は相互に通知し協力して対処する。乙は、海賊版等の緊急の侵害について、甲に事後報告のうえ削除申請等の初動対応を行うことができる。乙が削除申請、警告その他の対応を行うために必要なときは、甲は、権利を有することの証明、委任状の交付その他合理的な協力をする。訴訟その他の法的措置をとるときは、その主体および費用の負担を甲乙協議して定める。</p>

<div class="chap">第6章　一般条項</div>
<p class="art"><b>第18条（秘密保持）</b>　各当事者は、本契約の有効期間中および終了後3年間、本契約に関して知り得た相手方の非公知の情報を、相手方の事前の承諾なく第三者に開示しない。ただし、乙が本製品の制作・販売・宣伝および再許諾に必要な範囲で使用する場合、ならびに委託先、弁護士、税理士等に必要な範囲で開示する場合を除く。公知情報、既保有情報、独自開発情報、第三者から適法に取得した情報、法令等により開示を求められた情報は秘密情報に含まない。</p>
<p class="art"><b>第19条（個人情報の保護）</b>　各当事者は、本契約に関して取得した相手方または第三者の個人情報（個人情報の保護に関する法律に定める個人情報をいう。以下同じ。）を、同法その他の関係法令および個人情報保護委員会のガイドラインに従って適切に取り扱う。
<span class="p">2　各当事者は、個人情報を本契約の履行に必要な範囲でのみ利用し、法令に基づく場合を除き、相手方の事前の承諾なく第三者に提供しない。ただし、本契約の履行のために委託先に取り扱わせる場合は、本条と同等の義務を課し、委託先を適切に監督するときに限り、この限りでない。</span>
<span class="p">3　乙は、甲が個人である場合、甲の氏名、筆名、住所、連絡先、口座情報および個人番号その他の個人情報を、本契約の締結・履行、対価の支払、支払調書の作成その他の税務手続、著作権表示ならびに本契約に関する連絡のために利用する。個人番号は、行政手続における特定の個人を識別するための番号の利用等に関する法律に従い、支払調書の作成その他法令に基づく個人番号関係事務のためにのみ取り扱う。</span>
<span class="p">4　乙が本製品の販売、配信、イベントその他の事業活動を通じて取得した購入者等の個人情報は、乙が自らの責任とプライバシーポリシーに従って取り扱い、乙は甲にこれを提供する義務を負わない。</span>
<span class="p">5　各当事者は、個人情報の漏えい、滅失、毀損および不正アクセスを防止するため、組織的、人的、物理的および技術的な安全管理措置を講じる。</span>
<span class="p">6　個人情報の漏えい等の事故が発生し、またはそのおそれがあるときは、当該当事者は直ちに相手方に通知し、原因の調査、被害の拡大防止および再発防止のために必要な措置を講じるとともに、法令に基づく個人情報保護委員会への報告および本人への通知について相互に協力する。</span>
<span class="p">7　各当事者は、本契約の終了時または相手方の求めがあったときは、相手方から受領した個人情報を、相手方の指示に従い返還し、または復元できない方法で消去する。ただし、法令により保存が義務付けられたものは、この限りでない。</span></p>
<p class="art"><b>第20条（譲渡禁止・承継）</b>　甲は、許諾期間中、乙の事前の書面承諾なく本著作物の著作権を譲渡し、または担保に供しない。各当事者は、相手方の承諾なく本契約上の地位・権利義務を第三者に譲渡しない。
<span class="p">2　合併、会社分割、相続等により権利義務が承継されたときは、承継人が本契約に拘束される。甲（甲の死亡その他甲自ら通知できないときは、その相続人その他の承継人）は、組織変更、代表者の変更、甲の死亡その他権利者の変更を、知った日から1か月以内に乙に書面で通知する。乙は、承継人から権利の承継を証する資料の提出を受けるまで対価の支払を留保することができ、その間の遅延について責任を負わない。</span></p>
<p class="art"><b>第21条（不可抗力）</b>　天災地変、戦争、感染症、通信障害、法令の改廃その他の不可抗力による履行遅滞・不能について、当事者は責任を負わない。ただし、金銭債務はこの限りでない。不可抗力により履行が妨げられた当事者は、速やかに相手方に通知し、その影響を軽減するよう努める。不可抗力による履行の遅滞または不能が6か月を超えて続くときは、各当事者は、相手方に書面で通知して、影響を受ける個別条件書を解除できる。</p>
<p class="art"><b>第22条（解除）</b>　各当事者は、相手方が本契約または個別条件書に違反し、15営業日以上の期間を定めた書面の是正要求に応じないときは、本契約または当該個別条件書を解除できる。
<span class="p">2　相手方に、(1)破産・民事再生等の申立て、(2)差押え・不渡り等の信用悪化、(3)第25条違反、(4)本契約または個別条件書の重大な違反であって是正することができないもののいずれかがあるときは、催告なく直ちに解除できる。</span></p>
<p class="art"><b>第23条（有効期間）</b>　本契約の有効期間は、締結日から{{termYears}}年間とする。期間満了の3か月前までにいずれの当事者からも書面による終了の申入れがないときは、本契約は同一の条件でさらに{{termYears}}年間更新され、以後も同様とする。
<span class="p">2　個別条件書の許諾期間は、個別条件書に別段の定めがない限り、個別条件書に定める許諾開始日（定めがないときは締結日）から、次の各号に定める日までとする。</span>
<span class="p">(1)　個別条件書の締結日において本契約の残存期間が2年以上あるとき　本契約の期間満了日</span>
<span class="p">(2)　個別条件書の締結日において本契約の残存期間が2年未満であるとき　本契約の期間満了日から{{termYears}}年を経過する日</span>
<span class="p">3　本契約が前項の期間中に第1項により更新されたときは、その時点で有効な個別条件書の許諾期間は、更新後の本契約の期間満了日と前項により定まる日のいずれか遅い日まで延長される。ただし、個別条件書に許諾期間の更新の方法（自動更新の有無、更新の単位、終了の通知期限等）を定めたときは、本項および前項によらず、その定めによる。</span>
<span class="p">4　本契約が期間満了（第1項の終了の申入れによるものを含む。）により終了したときでも、その時点で有効な個別条件書は、その許諾期間の満了まで存続し、その間は本契約の各条項が当該個別条件書に適用される。</span>
<span class="p">5　本契約が第22条または第25条により解除されたときは、解除した当事者が別段の意思を表示しない限り、すべての個別条件書も同時に終了する。個別条件書だけが解除されたときは、本契約および他の個別条件書の効力に影響しない。</span></p>
<p class="art"><b>第24条（終了後の措置）</b>　本契約または個別条件書が期間満了（更新の拒絶によるものを含む。）により終了したときは、乙は次のとおり取り扱うことができる。
<span class="p">(1)　紙媒体・製品　終了日に製造済みの在庫（終了日に製造に着手していたものを含む。）を、終了日から12か月間（個別条件書に別段の定めがあるときはその期間）販売できる。乙は、終了日から30日以内に在庫数を甲に報告し、販売の期間の満了後に最終の報告を行う。</span>
<span class="p">(2)　電子書籍・デジタル版　終了日以後の新規の販売および配信は停止する。終了日までの購入者に対する再ダウンロード、更新データの提供その他購入者の利用の維持は継続できる。</span>
<span class="p">(3)　再許諾先　乙は、終了を再許諾先に通知し、前2号と同じ取扱いを求める。</span>
<span class="p">2　前項の販売・提供に係る対価は個別条件書に従う。ただし、既に対価の算定の対象となった数量について、重ねて対価を支払うことを要しない。終了前に生じた支払・報告義務は終了後も存続する。</span>
<span class="p">3　解除による終了、権利の瑕疵、第三者の権利侵害または製品の安全上の問題による終了のときは、在庫の販売および提供の継続の可否と期間を甲乙協議して定める。ただし、甲の責めに帰すべき事由により乙が解除したときは、乙は第1項の取扱いができる。いずれの場合も、第三者の権利を侵害する利用その他法令上許されない利用は、継続することができない。</span></p>
<p class="art"><b>第25条（反社会的勢力の排除）</b>　各当事者は、自らならびにその役員（取締役、執行役、業務を執行する社員その他これらに準ずる者をいう。）および実質的に経営に関与する者が、現在および将来にわたり、次の各号のいずれにも該当しないことを表明し、確約する。
<span class="p">(1)　暴力団、暴力団員、暴力団員でなくなった時から5年を経過しない者、暴力団準構成員、暴力団関係企業、総会屋等、社会運動等標ぼうゴロ、特殊知能暴力集団その他これらに準ずる者（以下「反社会的勢力」という。）であること</span>
<span class="p">(2)　反社会的勢力が経営を支配し、または経営に実質的に関与していると認められる関係を有すること</span>
<span class="p">(3)　自己もしくは第三者の不正の利益を図り、または第三者に損害を加える目的をもって反社会的勢力を利用していると認められる関係を有すること</span>
<span class="p">(4)　反社会的勢力に対して資金等を提供し、または便宜を供与するなどの関与をしていると認められる関係を有すること</span>
<span class="p">(5)　その他反社会的勢力と社会的に非難されるべき関係を有すること</span>
<span class="p">2　各当事者は、自らまたは第三者を利用して、相手方に対し、暴力的な要求行為、法的な責任を超えた不当な要求行為、取引に関して脅迫的な言動をし、もしくは暴力を用いる行為、風説を流布し、偽計もしくは威力を用いて相手方の信用を毀損し、もしくは業務を妨害する行為、その他これらに準ずる行為を行わないことを確約する。</span>
<span class="p">3　各当事者は、再許諾先、委託先その他本契約の履行に関与する第三者が反社会的勢力に該当しないよう努め、該当することが判明したときは、当該第三者との契約の解除その他必要な措置を講じる。</span>
<span class="p">4　各当事者は、相手方が前3項のいずれかに違反したときは、何らの催告を要せず、直ちに本契約および個別条件書の全部または一部を解除できる。</span>
<span class="p">5　前項により解除した当事者は、解除によって相手方に生じた損害を賠償する責任を負わない。解除された当事者は、解除した当事者に生じた損害を賠償する。</span>
<span class="p">6　第4項により乙が解除した場合でも、法令に反しない限り、第24条（終了後の措置）に基づく在庫の販売および提供の継続を妨げない。</span></p>
<p class="art"><b>第26条（損害賠償）</b>　当事者の一方が本契約（個別条件書および発注書を含む。）に違反して相手方に損害を与えたときは、相手方に現実に生じた通常かつ直接の損害（以下「実損害」という。）を賠償する。
<span class="p">2　前項にかかわらず、第15条（表明保証）、第18条（秘密保持）、第19条（個人情報の保護）もしくは第25条（反社会的勢力の排除）の違反により、または故意もしくは重大な過失により相手方に損害を与えたときは、実損害に限らず、当該違反と相当因果関係のある一切の損害（逸失利益および合理的な弁護士費用を含む。）を賠償する。</span>
<span class="p">3　前2項の賠償額に上限は設けない。</span></p>
<p class="art"><b>第27条（従前の合意）</b>　本契約の締結前の合意（書面、電子メール、口頭を問わない。）の扱いは、個別条件書に定めるところによる。定めがないときは従前の合意は存続し、本契約・個別条件書と抵触する部分は本契約・個別条件書が優先する。既に発生した債権債務は影響を受けない。</p>
<p class="art"><b>第28条（準拠法・管轄）</b>　本契約は日本法に準拠し、本契約に関する紛争は東京地方裁判所を第一審の専属的合意管轄裁判所とする。</p>
<p class="art"><b>第29条（通知・協議）</b>　本契約に基づく通知は、基本条件または個別条件書に記載の通知先に対し、書面または電子メールで行う。各当事者は、通知先を変更したときは速やかに相手方に通知し、これを怠ったときは、従前の通知先に宛てた通知は通常到達すべき時に到達したものとみなす。本契約に定めのない事項は、当事者が誠実に協議して解決する。</p>
<p class="art"><b>第30条（存続）</b>　本契約の終了後も、第6条から第8条まで、第12条から第15条まで、第18条、第19条、第23条、第24条、第25条第5項、第26条、第28条および本条は、なお効力を有する。</p>
<p class="end">（以下余白）</p>

<h2>3. 特約事項</h2>
{{#if specialTerms}}<p class="art">本契約の条項に加え、次の特約事項を適用する。特約事項と本契約の条項が抵触するときは、特約事項が優先する。</p>
<p class="art special">{{specialTerms}}</p>{{else}}<p class="art">なし</p>{{/if}}

<h2>4. 署名</h2>
<p class="note">甲および乙は、本契約の成立を証するため、本書の電磁的記録を作成し、各自電子署名を施して保管する。書面により締結する場合は本書2通を作成し、記名押印のうえ各1通を保有する。</p>
<div class="sig">
  <div><div class="t">許諾者（甲）</div>
    <div class="f">住所</div><div class="v">{{licensorAddress}}</div>
    <div class="f">{{#if licensorIsCorp}}会社名{{else}}氏名{{/if}}</div><div class="v">{{licensorName}}</div>
    <div class="f">代表者名</div><div class="v">{{#if licensorIsCorp}}{{licensorRep}}{{else}}（個人のため省略）{{/if}}</div>
    <div class="seal">署名<br>／押印</div></div>
  <div><div class="t">被許諾者（乙）</div>
    <div class="f">住所</div><div class="v">{{licenseeAddress}}</div>
    <div class="f">会社名</div><div class="v">{{licenseeName}}</div>
    <div class="f">代表者名</div><div class="v">{{licenseeRep}}</div>
    <div class="seal">署名<br>／押印</div></div>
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
  SELECT category INTO base_category FROM v3.document_templates WHERE template_key = 'license_master';

  SELECT t.id, v.html_source INTO tpl_id, cur
    FROM v3.document_templates t
    LEFT JOIN v3.document_template_versions v ON v.id = t.current_version_id
   WHERE t.template_key = 'license_master_v5';
  IF tpl_id IS NULL THEN
    INSERT INTO v3.document_templates (template_key, label, category, number_prefix, is_active)
    VALUES ('license_master_v5', '著作物利用許諾基本契約書V5', base_category, 'LIC', true)
    RETURNING id INTO tpl_id;
  ELSE
    UPDATE v3.document_templates SET number_prefix = COALESCE(number_prefix, 'LIC'), is_active = true WHERE id = tpl_id;
  END IF;
  IF cur IS NOT DISTINCT FROM html THEN
    RAISE NOTICE '283: 著作物利用許諾基本契約書V5は登録済み（本文も同じ）。何もしません';
    RETURN;
  END IF;
  SELECT COALESCE(max(version_no), 0) + 1 INTO next_no
    FROM v3.document_template_versions WHERE template_id = tpl_id;
  INSERT INTO v3.document_template_versions (template_id, version_no, html_source, variables, comment, created_by)
  VALUES (tpl_id, next_no, html, vars, '283: 著作物利用許諾基本契約書V5', 'sql:283')
  RETURNING id INTO new_id;
  UPDATE v3.document_templates SET current_version_id = new_id WHERE id = tpl_id;
  RAISE NOTICE '283: 著作物利用許諾基本契約書V5を版 % として登録しました（版id %）', next_no, new_id;
END
$do$;

COMMIT;

-- 確認
SELECT t.template_key AS キー, t.label AS 名前, t.number_prefix AS 採番, t.is_active AS 有効,
       v.version_no AS 版, length(v.html_source) AS 本文の長さ,
       (strpos(v.html_source, '<!-- license_master_v5 r7 -->') > 0) AS 目印
  FROM v3.document_templates t
  LEFT JOIN v3.document_template_versions v ON v.id = t.current_version_id
 WHERE t.template_key = 'license_master_v5';
