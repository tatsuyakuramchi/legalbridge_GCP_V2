-- =====================================================================
-- 257 単独ボードゲーム契約V1（boardgame_license_v1）の登録
--
--   基本契約なしで、この 1 通で契約が完結するボードゲームの利用許諾契約書。
--   個別利用許諾条件書V5（ボードゲーム）の本文（条件）に、署名欄と約款（全10条）を付けたもの。
--   考え方と決定事項は docs/boardgame-license-draft.md。
--
--   ・新しいキーとして足す。既存のひな形（individual_license_terms_v3/v4/v5・license_master_v5）と、その版の文書には触れない。
--   ・基本契約がある相手先は従来の条件書を使う（この契約書で基本契約が選ばれていると警告を出す。発行は止めない）。
--   ・監修・承諾付きの再許諾・みなし承認の定めは置かない。署名欄は常に出す。見本は約款で各版4個に固定。
--   ・項目（入力欄）はコードが持つ（documents/license-terms.ts の BOARDGAME_STANDALONE_V1_VARIABLES）。variables は空。
--   ・採番はボードゲームの条件書と同じ ILT。決定すると単体契約が立つ（agreements/auto.ts）。
--   ・アプリ側は boardgame_license_v1 を扱う版が先に出ていること（出ていないと入力欄が空で出る）。
--
--   本文は infra/v3/templates/boardgame_license_v1.html（このファイルは infra/v3/tools/make-template-sql.mjs が組み立てる）。
--   何度流しても同じ（未登録なら登録、登録済みで本文が同じなら何もしない、本文が違えば新しい版）。
--
--   実行: Cloud SQL Studio にそのまま貼る／ローカルは
--         docker compose run --rm ops sql /v3/257_boardgame_license_v1.sql
--   止めるとき: UPDATE v3.document_templates SET is_active = false WHERE template_key = 'boardgame_license_v1';
-- =====================================================================

BEGIN;

DO $do$
DECLARE
  html constant text := $tpl$<!-- boardgame_license_v1 r1 -->
<!--
  単独ボードゲーム契約V1（boardgame_license_v1）。基本契約なしで、この 1 通で契約が完結する。
  本番へは infra/v3/257 が運ぶ（infra/v3/tools/make-template-sql.mjs で本文から作る）。
  個別利用許諾条件書V5（ボードゲーム）の体裁・差し込み（licenseTermsPatch）を使い、
    ・前文・許諾期間を基本契約に頼らない形にし、税・振込先・クレジットの行を足した
    ・監修、承諾付きの再許諾、原許諾の承認（みなし承認の除外）の定めを置かない
    ・署名欄は常に出す（署名で成立する）
    ・署名欄の後ろに約款（全10条）を付ける。見本は約款で各版4個に固定
  考え方と決定事項は docs/boardgame-license-draft.md。
-->
<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="utf-8">
<title>ボードゲーム利用許諾契約書 {{contractNo}}</title>
<style>
  @page {
    size: A4 portrait;
    margin: 12mm 14mm 11mm;
    @top-right {
      content: "ARC-LICENSE / BOARD GAME LICENSE AGREEMENT";
      font: 6pt "Aptos", "Yu Gothic", "Noto Sans CJK JP", "IPAGothic", sans-serif; color: #888;
      vertical-align: bottom; padding-bottom: 3mm;
    }
    @bottom-right {
      content: "{{contractNo}}　ボードゲーム利用許諾契約書";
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

  /* 約款。署名欄の後ろに改ページして付ける（発注書の約款と同じ置き方）。 */
  .terms { break-before: page; page-break-before: always; }
  .terms h2 { font-size: 10pt; margin: 0 0 1.5mm; }
  .terms .lead { margin-bottom: 2mm; }
  .terms h4 { font-size: 7pt; margin: 2mm 0 .6mm; break-after: avoid; page-break-after: avoid; }
  .terms ol { margin: 0 0 1mm; padding-left: 4.5mm; }
  .terms li { margin: 0 0 .4mm; }
</style>
</head>
<body>

<h1>ボードゲーム利用許諾契約書</h1>
<p class="title-en">BOARD GAME LICENSE AGREEMENT</p>

<table class="meta">
  <tr>
    <td><span class="k">ISSUED</span><b>{{formatDateDot issueDate}}</b></td>
    <td><span class="k">NO.</span><b>{{contractNo}}</b></td>
    <td>{{#if workId}}<span class="k">WORK ID</span><b>{{workId}}</b>{{/if}}</td>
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

<p>許諾者と被許諾者は、本契約書の本文（第1条から第5条まで）、末尾の著作物利用許諾約款（以下「約款」という。）および別紙により、次のとおり著作物の利用許諾契約（以下「本契約」という。）を締結する。本契約書の本文に定めのない事項は約款による。</p>

<h2><span class="no">01</span>対象著作物<span class="en">LICENSED WORKS</span></h2>
<p>許諾の対象となる著作物、構成要素、権利元、取引モデル別料率及び根拠文書は、別紙2「対象著作物一覧」に定める。別紙2の「適用料率」を第2条の許諾料計算に用いる。</p>

<h2><span class="no">02</span>許諾条件<span class="en">LICENSE TERMS</span></h2>
<table class="kv">
  <tr><td class="k">対象製品</td><td>「{{productName}}」（以下「対象製品」という。）</td></tr>
  <tr><td class="k">利用の範囲</td><td>被許諾者は、第1条に定める対象著作物を対象製品に利用し、対象製品を企画、開発、製造及び販売（販売店その他の第三者を通じた販売を含む。）し、並びに対象製品の広告、宣伝その他販売促進のために必要な範囲で対象著作物を利用することができる。これら以外の利用については、許諾者及び被許諾者が別途書面により合意するものとする。</td></tr>
  <tr><td class="k">許諾期間</td><td>{{#if termText}}{{termText}}{{else}}本許諾の開始日は{{formatDate startDate}}とし、期間の定めはないものとする。{{/if}}</td></tr>
  {{#if (eq sublicenseMode "covered")}}<tr><td class="k">再許諾</td><td>被許諾者は、本契約に定める範囲内で、第三者に対して対象著作物の利用を再許諾することができる。再許諾先ごとに料率その他の条件を定めるときは、別紙3「再許諾先一覧」に記載する。</td></tr>{{/if}}
  {{#if (eq sublicenseMode "none")}}<tr><td class="k">再許諾</td><td>被許諾者は、第三者に対して対象著作物の利用を再許諾することができない。</td></tr>{{/if}}
  <tr><td class="k">クレジット</td><td>{{#if creditAuthor}}著作者名：{{creditAuthor}}{{else}}著作者名：表示しない{{/if}}{{#if copyrightNotice}}　／　著作権表示：{{copyrightNotice}}{{/if}}（約款第3条第3項）</td></tr>
  <tr><td class="k">特約事項</td><td>{{#if specialExtras.length}}本契約に関する個別の追加条件、例外その他の特約事項は、別紙1「特約事項」に定める。別紙1は本契約の一部を構成し、本契約書の本文および約款に優先して適用される。{{else}}なし{{/if}}</td></tr>
</table>

<p style="margin-top:2mm">各取引モデルにおける独占性、許諾地域及び許諾言語は、次のとおりとする。</p>
<h3>取引モデル別の許諾範囲 <span class="en">/ LICENSE SCOPE BY MODEL</span></h3>
<table class="grid">
  <thead><tr><th>取引モデル</th><th>独占性</th><th>許諾地域</th><th>許諾言語</th></tr></thead>
  <tbody>
  {{#each conds}}
    <tr><td>{{condName}}</td><td>{{condExclusivity}}</td><td>{{condRegion}}</td><td>{{condLang}}</td></tr>
  {{/each}}
  </tbody>
</table>

<h3>許諾料 <span class="en">/ ROYALTY</span></h3>
<p>被許諾者が許諾者に支払う許諾料は、各取引モデルに応じ、以下の算定基礎及び適用料率により算定する。構成要素ごとの料率及びその内訳は別紙2に定める。</p>
<div class="cards">
  {{#each conds}}
  <div class="card">
    {{#if condNameEn}}<span class="en">{{condNameEn}}</span>{{/if}}
    <div class="name">{{condName}}</div>
    <div class="rate">適用料率<b>{{appliedRate}}</b></div>
    <div class="f">{{condFormulaRated}}</div>
    {{#if hasGuarantee}}<div class="f">{{#if (gt ag 0)}}前払保証金 {{ag}} {{currency}}　{{/if}}{{#if (gt mg 0)}}最低保証 {{mg}} {{currency}}{{/if}}</div>{{/if}}
  </div>
  {{/each}}
</div>
<table class="kv">
  <tr><td class="k">算定基準日</td><td>許諾料の算定に用いる数量の基準日は、{{#each calcBaseRows}}{{edition}}については{{trigger}}{{#if note}}（{{note}}）{{/if}}{{#unless @last}}、{{/unless}}{{/each}}とする。</td></tr>
  <tr><td class="k">報告・支払</td><td>{{reportSentence}}</td></tr>
</table>
<table class="kv">
  <tr><td class="k">税・振込先</td><td>許諾料は税抜とし、消費税を別途加算する。{{#if withholding}}被許諾者は、法令に基づき所得税及び復興特別所得税を源泉徴収し、その残額を支払う。{{/if}}{{#if hasBank}}振込先：{{BANK_INFO}}。{{/if}}振込手数料は被許諾者の負担とする。{{#if licensorInvoiceNo}}許諾者の適格請求書発行事業者の登録番号：{{licensorInvoiceNo}}。{{/if}}</td></tr>
</table>

<h2><span class="no">03</span>再許諾<span class="en">SUBLICENSE</span></h2>
<p>被許諾者は、再許諾するときは、約款第2条第4項に従い、再許諾先に本契約と同等の義務を課す。再許諾先ごとに料率その他の条件を定めるときは、別紙3「再許諾先一覧」に記載する。</p>

<h2><span class="no">04</span>ボードゲームに関する定め<span class="en">BOARD GAME TERMS</span></h2>
<p>本条を変更するときは、別紙1「特約事項」に定める。</p>
<table class="kv">
  <tr><td class="k">ボードゲーム化の範囲</td><td>第2条の利用には、本契約の範囲で、対象著作物をゲームのルール、カード、ボード、駒その他の構成要素に翻案し、被許諾者のゲームデザインと組み合わせることを含む。デジタル版（アプリ、PC、ブラウザ等）の提供は、別紙1に定めがある場合に限る。</td></tr>
  <tr><td class="k">素材・表示</td><td>許諾者は、許諾者及び被許諾者が別に定める期日及び形式（ファイル名・版、解像度、レイヤー構成等）で、別紙2の構成要素ごとに素材データを被許諾者に引き渡す。被許諾者は、印刷・製造に必要な範囲で、トリミング、色調整、配置の変更を行うことができる。商標・ロゴは、許諾者が示す表示の指針に従って使用する。</td></tr>
  <tr><td class="k">製品の安全</td><td>被許諾者は、自ら製造・販売する対象製品の安全性及び表示について責任を負い、事故を知ったときは許諾者に通知する。許諾者が製品の仕様を指定する場合、又は再許諾先が製造・輸入する場合の、製品の安全・表示・事故の通知・回収の判断者と費用の負担は、別紙1に定める。</td></tr>
  <tr><td class="k">拡張・新版</td><td>拡張セット、新版、続編、他言語版その他の派生製品は、原則として新たな契約による。ただし、再許諾を認めた他言語版、対象製品の再版、仕様の軽微な変更及び構成要素の差替えは、本契約による。許諾者が対象著作物を用いたボードゲーム製品を第三者に許諾しようとするときは、被許諾者に優先交渉の機会を与える。</td></tr>
</table>

<div class="tail">
<h2><span class="no">05</span>通知先<span class="en">NOTICES</span></h2>
<table class="kv notice">
  <tr><td class="k"><div class="fix">許諾者</div></td><td><div class="fix">{{licensorContact}}</div></td></tr>
  <tr><td class="k"><div class="fix">被許諾者</div></td><td><div class="fix">{{licenseeContact}}</div></td></tr>
</table>

<p style="margin-top:3mm">本契約の成立を証するため、本書の電磁的記録を作成し、許諾者および被許諾者が署名（電子契約サービスによる署名を含む。）のうえ、各自保管する。</p>
<!-- 署名欄（署名・押印のどちらでもよい）。常に出す（本契約は署名で成立する。約款第1条第1項）。 -->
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

<!-- 約款。署名欄の後ろに改ページして付ける。 -->
<div class="terms">
<h2><span class="no">約款</span>著作物利用許諾約款（ボードゲーム用）<span class="en">STANDARD TERMS</span></h2>
<p class="lead">本約款は、許諾者が、本契約書により、被許諾者に著作物の利用を許諾する取引（本契約）に適用する。本契約書の本文および別紙と本約款が異なるときは、本契約書の本文および別紙による。本約款において「本製品」は本契約書第2条の対象製品を、「対象著作物」は本契約書別紙2の構成要素をいう。</p>

<h4>第1条（契約の成立・変更）</h4>
<ol>
  <li>本契約は、許諾者と被許諾者が本契約書に署名（電子契約サービスによる署名を含む。）した時に成立する。</li>
  <li>本契約書の追加または変更は、書面（電子メールを含む。）による合意で行う。</li>
  <li>本契約の締結前の当事者間の合意は、別紙1に定めがなければ存続し、本契約と抵触する部分は本契約が優先する。</li>
</ol>

<h4>第2条（利用許諾の範囲）</h4>
<ol>
  <li>本契約書に記載のない利用は許諾されない。</li>
  <li>本契約書第2条の利用には、本製品の広告宣伝のために対象著作物の一部を無償で利用することを含む。</li>
  <li>被許諾者は、製造、流通、販売その他本製品の制作・販売に必要な範囲で第三者に委託できる。</li>
  <li>被許諾者は、再許諾するときは、再許諾先に本契約と同等の義務を課し、再許諾先の行為について許諾者に責任を負う。</li>
</ol>

<h4>第3条（制作・表示・見本）</h4>
<ol>
  <li>本製品の題号、仕様、デザイン、構成、価格、製造数量、販売方法および時期は被許諾者が決める。</li>
  <li>被許諾者は、著作者の名誉または声望を害する方法で対象著作物を利用しない。</li>
  <li>被許諾者は、本契約書に定める著作者名を本製品の箱およびルールブックに、著作権表示を本製品の適切な位置に表示する。著作者が表示を望まないときは、その意向に従う。</li>
  <li>被許諾者は、本製品の各版について4個の見本を許諾者に無償で提供する。</li>
</ol>

<h4>第4条（権利の帰属）</h4>
<p>被許諾者または被許諾者の委託先が本製品のために創作した部分（イラスト、グラフィックデザイン、ルールブックの編集、コンポーネントの造形等）の権利は被許諾者に帰属する。対象著作物の権利は許諾者に留保される。</p>

<h4>第5条（許諾料・監査）</h4>
<ol>
  <li>見本、献本および販促のための無償頒布分は、許諾料の対象としない。前払金は、その後の許諾料に充当し、返還を要しない。</li>
  <li>許諾者は、年1回、30日前までに通知して、自らまたは守秘義務を負う専門家により、直近2年分の被許諾者の関係帳簿を確認できる。費用は許諾者が負担する。ただし、過少支払が5%以上あったときは、被許諾者が合理的な費用を負担する。過不足は速やかに精算する。</li>
</ol>

<h4>第6条（保証・生成AI）</h4>
<ol>
  <li>許諾者は、対象著作物について許諾に必要な権利を有し、第三者の権利を侵害しないことを保証する。第三者の原作・素材を含むときは、その権利元と根拠を別紙2に記載する。</li>
  <li>許諾者は、対象著作物が生成AI（指示に応じて表現を自動生成するAI技術）により生成された表現を含まないことを保証する。本契約書で利用を認めたもの、および表現を生成しない補助的な利用は除く。被許諾者は、対象著作物をAIの学習に利用せず、再許諾先にも同じ制限を課す。</li>
  <li>本製品または対象著作物について第三者から請求を受けたときは、受けた当事者は速やかに相手方に通知する。対象著作物に起因する請求は、許諾者がその費用と責任で解決する。</li>
  <li>第三者による対象著作物の侵害（海賊版を含む。）を知ったときは、当事者は相互に通知し協力する。被許諾者は、自らの判断で削除申請その他の初動対応を行い、許諾者に事後報告できる。</li>
</ol>

<h4>第7条（期間・終了）</h4>
<ol>
  <li>許諾期間と更新は本契約書による。</li>
  <li>当事者は、相手方が本契約に違反したときは是正について協議し、協議のうえ是正されないときは、本契約の全部または当該取引モデルについて解除できる。</li>
  <li>本製品の発売または販売の継続が見込めなくなったときは、当事者は、当該取引モデルの許諾の終了について協議する。</li>
</ol>

<h4>第8条（終了後の在庫）</h4>
<ol>
  <li>許諾が期間満了、前条第3項の合意その他の事由により終了したときも、被許諾者は、終了時に製造済みの在庫がなくなるまで本製品を販売できる。これにも許諾料を支払う。</li>
  <li>デジタル版を許諾していたときは、新規の販売は終了時に止め、既購入者への提供と更新は続けられる。</li>
</ol>

<h4>第9条（反社会的勢力の排除）</h4>
<ol>
  <li>当事者は、自ら（役員および実質的支配者を含む。）が暴力団、暴力団員その他の反社会的勢力に該当せず、これと関係を持たないこと、および相手方に暴力的な要求や不当な要求をしないことを表明し、保証する。</li>
  <li>相手方が前項に反したときは、催告なく本契約を解除でき、解除により相手方に生じた損害を賠償しない。</li>
</ol>

<h4>第10条（雑則）</h4>
<ol>
  <li>当事者は、本契約に関して知った相手方の非公知の情報を、本契約の履行以外に使用せず、第三者に開示しない。</li>
  <li>被許諾者は、許諾者の個人情報（個人番号を含む。）を、本契約の履行、支払および税務手続のために法令に従い利用する。</li>
  <li>当事者は、相手方の承諾なく本契約上の地位を譲渡しない。許諾者は、許諾期間中、被許諾者の承諾なく対象著作物の著作権を譲渡しない。</li>
  <li>通知は、本契約書の通知先に書面または電子メールで行う。</li>
  <li>本契約は日本法に準拠し、東京地方裁判所を第一審の専属的合意管轄裁判所とする。本約款に定めのない事項は、当事者が誠実に協議して定める。第4条から第6条まで、第8条、本条第1項から第3項および第5項は、本契約の終了後も効力を有する。</li>
</ol>
<p style="text-align:right; margin-top:2mm">以上</p>
</div>

<!-- 別紙。約款の後ろに改ページして付ける。 -->
<div class="annex">
<div class="part">
<h2><span class="no">別紙1</span>特約事項<span class="en">SPECIAL TERMS</span></h2>
{{#if specialExtras.length}}
<p class="lead">本契約書の本文および約款に定める条件に加え、次の特約事項を適用する。</p>
{{#each specialExtras}}<p>{{#if seId}}({{seId}}) {{/if}}{{seText}}</p>{{/each}}
{{else}}
<p>なし</p>
{{/if}}
</div>

<div class="part">
<h2><span class="no">別紙2</span>対象著作物一覧<span class="en">LICENSED WORKS REGISTER</span></h2>
<p class="lead">一覧の1行が構成要素1点。コアロジックは許諾の対象そのもの、サブコンポーネントは追加の許諾料が発生する要素を示す。料率は取引モデルごとの合意料率を示し、「—」は当該モデルで料率がないことを示す。</p>
<table class="grid">
  <thead>
    <tr>
      <th class="c" style="width:7mm">No.</th>
      <th>構成要素</th>
      {{#if showHolder}}<th style="width:30mm">権利元</th>{{/if}}
      {{#each conds}}<th class="c" style="width:22mm">{{condHead1}}{{#if condHead2}}<span class="l2">{{condHead2}}</span>{{/if}}</th>{{/each}}
    </tr>
  </thead>
  <tbody>
  {{#each lcs}}
    <tr class="has-sub">
      <td class="c">{{index1 @index}}</td>
      <td><b>{{lcName}}</b><span class="role">{{lcRole}}</span></td>
      {{#if ../showHolder}}<td>{{lcHolder}}</td>{{/if}}
      {{#each dealRates}}<td class="c">{{this}}</td>{{/each}}
    </tr>
    <tr>
      <td class="sub"></td>
      <td class="sub" colspan="{{add (add ../conds.length 1) (or ../showHolder 0)}}">{{#if lcNote}}{{lcNote}}<br>{{/if}}根拠文書　{{lcSourceDoc}}</td>
    </tr>
  {{/each}}
  </tbody>
  {{#if conds.length}}
  <tfoot>
    <tr>
      <td></td>
      <td{{#if showHolder}} colspan="2"{{/if}}>適用料率</td>
      {{#each conds}}<td class="c">{{appliedRate}}</td>{{/each}}
    </tr>
  </tfoot>
  {{/if}}
</table>
</div>

<div class="part">
<h2><span class="no">別紙3</span>再許諾先一覧<span class="en">SUBLICENSE REGISTER</span></h2>
<p class="lead">再許諾先ごとに料率その他の条件を定めるときに記載する。一覧の1行が再許諾1件。料率は、当該再許諾について被許諾者が許諾者に支払う許諾料の料率を示す。</p>
<table class="grid">
  <thead>
    <tr><th class="c" style="width:7mm">No.</th><th>再許諾先</th><th>取引モデル</th><th>地域 / 言語</th><th class="c" style="width:14mm">料率</th><th class="c" style="width:20mm">開始日</th></tr>
  </thead>
  <tbody>
  {{#each sublicensees}}
    <tr><td class="c">{{index1 @index}}</td><td>{{slPartner}}</td><td>{{slCond}}</td><td>{{slRegion}} / {{slLang}}</td>
      <td class="c">{{#if slRate}}{{slRate}}%{{/if}}</td><td class="c">{{formatDateDot slDate}}</td></tr>
    {{#if slNote}}<tr class="memo"><td></td><td>備考</td><td colspan="4">{{slNote}}</td></tr>{{/if}}
  {{/each}}
  {{#unless sublicensees.length}}
    <tr><td></td><td colspan="5">（記載なし）</td></tr>
  {{/unless}}
  </tbody>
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
  SELECT category INTO base_category FROM v3.document_templates WHERE template_key = 'individual_license_terms_v4';

  SELECT t.id, v.html_source INTO tpl_id, cur
    FROM v3.document_templates t
    LEFT JOIN v3.document_template_versions v ON v.id = t.current_version_id
   WHERE t.template_key = 'boardgame_license_v1';
  IF tpl_id IS NULL THEN
    INSERT INTO v3.document_templates (template_key, label, category, number_prefix, is_active)
    VALUES ('boardgame_license_v1', '単独ボードゲーム契約V1', base_category, 'ILT', true)
    RETURNING id INTO tpl_id;
  ELSE
    UPDATE v3.document_templates SET number_prefix = COALESCE(number_prefix, 'ILT'), is_active = true WHERE id = tpl_id;
  END IF;
  IF cur IS NOT DISTINCT FROM html THEN
    RAISE NOTICE '257: 単独ボードゲーム契約V1は登録済み（本文も同じ）。何もしません';
    RETURN;
  END IF;
  SELECT COALESCE(max(version_no), 0) + 1 INTO next_no
    FROM v3.document_template_versions WHERE template_id = tpl_id;
  INSERT INTO v3.document_template_versions (template_id, version_no, html_source, variables, comment, created_by)
  VALUES (tpl_id, next_no, html, vars, '257: 単独ボードゲーム契約V1', 'sql:257')
  RETURNING id INTO new_id;
  UPDATE v3.document_templates SET current_version_id = new_id WHERE id = tpl_id;
  RAISE NOTICE '257: 単独ボードゲーム契約V1を版 % として登録しました（版id %）', next_no, new_id;
END
$do$;

COMMIT;

-- 確認
SELECT t.template_key AS キー, t.label AS 名前, t.number_prefix AS 採番, t.is_active AS 有効,
       v.version_no AS 版, length(v.html_source) AS 本文の長さ,
       (strpos(v.html_source, '<!-- boardgame_license_v1 r1 -->') > 0) AS 目印
  FROM v3.document_templates t
  LEFT JOIN v3.document_template_versions v ON v.id = t.current_version_id
 WHERE t.template_key = 'boardgame_license_v1';
