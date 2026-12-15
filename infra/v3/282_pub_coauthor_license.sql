-- =====================================================================
-- 282 出版許諾契約書 共著用・基本契約なしの 1 通（pub_coauthor_license）の登録
--
--   共著の作品しか無い人と、基本契約を結ばずに 1 通で済ませるための契約書（server/documents/coauthor-license.ts）。
--   ・要目と契約条項（第1条〜第30条。第4条が共著）だけで、別紙は無い。共著者 1 人に 1 通。
--   ・書目は出版の条件書V5 と同じく条件明細から組み、料率は甲（共著者）の取り分で「2%（全体 10%）」の形で出る。
--   ・採番は独立版と同じ PUBL（ARC-PUBL-年-連番）。項目はコードが持つ（variables は空）。
--   ・叩き台。法務部の確認の前に本番で使うときは、止めるとき の SQL で選べないようにしておく。
--
--   本文は infra/v3/templates/pub_coauthor_license.html（このファイルは infra/v3/tools/make-template-sql.mjs が組み立てる）。
--   何度流しても同じ（未登録なら登録、登録済みで本文が同じなら何もしない、本文が違えば新しい版）。
--
--   実行: Cloud SQL Studio にそのまま貼る／ローカルは
--         docker compose run --rm ops sql /v3/282_pub_coauthor_license.sql
--   止めるとき: UPDATE v3.document_templates SET is_active = false WHERE template_key = 'pub_coauthor_license';
-- =====================================================================

BEGIN;

DO $do$
DECLARE
  html constant text := $tpl$<!-- pub_coauthor_license r1 -->
<!--
  出版許諾契約書（共著用・基本契約なしの 1 通。pub_coauthor_license）。叩き台（2026-12。法務部の確認前）。
  画集の独立版（pub_collected_license）の要目・契約条項をもとに、付属の作品一覧と第4条（作品一覧の改訂）を外し、
  第4条を「共著」に差し替えた（ほかの条の番号は独立版と同じ）。1 人の共著者宛てに 1 通。
  本番へは infra/v3/282 が運ぶ（infra/v3/tools/make-template-sql.mjs で本文から作る）。
  差し込みは pubTermsPatch＋coauthorPatch（documents/coauthor-license.ts）の値。
-->
<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="utf-8">
<title>{{docNo}} 出版許諾契約書（共著用）</title>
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
  .art h3 { font-size: 9pt; margin: 3mm 0 .8mm; break-after: avoid; }
  .art p { margin: 0 0 .8mm; text-align: justify; }
  .art p.indent { padding-left: 4mm; }
</style>
</head>
<body>

<div class="runhead">ARC-LICENSE / STANDALONE / PUBLISHING / CO-AUTHORED WORKS</div>
<h1>出版許諾契約書</h1>
<div class="sub">PUBLISHING LICENSE AGREEMENT ／ 共著用（独立版）</div>
<div class="meta">
  <span><b>ISSUED</b>{{formatDateDot signDate}}</span>
  <span><b>NO.</b>{{docNo}}</span>
  <span><b>TYPE</b>単独契約（基本契約なし）・共著</span>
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

<p class="lead">{{licensorName}}（以下「甲」という。）と{{licenseeName}}（以下「乙」という。）は、甲が他の共著者と共同で創作した著作物の出版について、以下のとおり契約（以下「本契約」という。）を締結する。本契約は、第1章の要目および第2章の契約条項からなる。</p>

<h2><span class="no">第1章</span>要目<span class="en">KEY TERMS</span></h2>
<p class="note">一覧の1行が対象出版物1点。「紙」「電子」欄の料率は甲の取り分に応じた率で、括弧内は対象出版物全体の料率（第13条）。「—」はその媒体の許諾が無いことを示す。</p>
<table class="list">
  <tr><th style="width:6mm">No.</th><th>対象出版物名</th><th style="width:52mm">共著者（取り分）</th><th style="width:27mm">紙<br>甲の料率／独占</th><th style="width:27mm">電子<br>甲の料率／独占</th></tr>
  {{#each titles}}
  <tr>
    <td>{{no}}</td><td><b>{{#if edition}}{{edition}}{{else}}{{title}}{{/if}}</b>{{#if edition}}<br><span class="note">{{title}}</span>{{/if}}</td><td>{{#if coAuthors}}{{coAuthors}}{{else}}—（甲の単独）{{/if}}</td><td>{{printRate}}{{#if hasPrint}}／{{printExclusivity}}{{/if}}</td><td>{{digitalRate}}{{#if hasDigital}}／{{digitalExclusivity}}{{/if}}</td>
  </tr>
  {{#if hasSub}}<tr class="subrow"><td></td><td colspan="4">{{subText}}</td></tr>{{/if}}
  {{/each}}
  {{#unless titles.length}}<tr><td></td><td colspan="4">（対象出版物がありません。条件明細を選んでください）</td></tr>{{/unless}}
</table>
<table class="kv" style="margin-top:2mm">
  {{#if termAll}}<tr><td class="k">許諾期間</td><td>{{termAll}}（一覧の全対象出版物）</td></tr>{{/if}}
  {{#if copyrightAll}}<tr><td class="k">著作権表示</td><td>{{copyrightAll}}（第16条）</td></tr>{{/if}}
  <tr><td class="k">許諾地域・言語</td><td>{{region}} ／ {{language}}</td></tr>
  <tr><td class="k">自動更新</td><td>期間満了の3か月前までに書面による終了の通知がないときは、同一条件で{{renewPeriod}}ごとに更新（第23条）</td></tr>
  <tr><td class="k">監修の対象</td><td>{{supervision}}（第8条）</td></tr>
  {{#if hasThirdParty}}<tr><td class="k">第三者権利の処理</td><td>{{#if thirdPartyByLicensee}}乙が行う（第15条第3項A）{{else}}甲が行う（第15条第3項B）{{/if}}</td></tr>{{/if}}
  <tr><td class="k">税務</td><td>消費税：外税 ／ 源泉徴収：{{#if withholding}}あり{{else}}なし{{/if}} ／ 適格請求書発行事業者：{{#if licensorInvoiceNo}}登録（{{licensorInvoiceNo}}）{{else}}未登録{{/if}}</td></tr>
  <tr><td class="k">振込先</td><td>{{#if hasBank}}{{BANK_INFO}} ／ {{/if}}振込手数料：乙負担</td></tr>
  <tr><td class="k">通知先</td><td>甲：{{licensorContact}}<br>乙：{{licenseeContact}}</td></tr>
  <tr><td class="k">準拠法・管轄</td><td>日本法 ／ 東京地方裁判所（第一審専属）</td></tr>
</table>

<h2><span class="no">第2章</span>契約条項<span class="en">TERMS AND CONDITIONS</span></h2>
<div class="art">

<h3>第1条（目的）</h3>
<p>本契約は、甲が乙に対し、本著作物を対象出版物として出版し、電子書籍として配信することを許諾するにあたっての条件を定める。</p>
<p>2 甲に対する執筆、イラストの制作、監修その他の業務の委託は本契約の対象外とし、乙が別途発行する発注書による。</p>

<h3>第2条（定義）</h3>
<p>本契約において、(1)「本著作物」とは要目の一覧に記載された対象出版物に収録される著作物のうち甲が創作に関与したもの（甲の単独の著作部分を含む。）を、(2)「対象出版物」とは要目の一覧に記載された出版物（紙媒体および電子書籍）を、(3)「他の共著者」とは要目の一覧の「共著者」欄に記載された甲以外の者をいう。</p>

<h3>第3条（利用許諾）</h3>
<p>甲は乙に対し、要目に定める地域・言語・期間において、本著作物を対象出版物として複製し、頒布し、公衆送信し（電子書籍の配信をいう。）、その他対象出版物の制作・販売に必要な方法で利用することを許諾する。独占・非独占の別は要目の一覧の「紙」「電子」欄により、紙媒体の独占は独占的利用許諾とする。</p>
<p>2 乙は、印刷、製造、流通、配信その他対象出版物の制作・販売に必要な範囲で第三者に委託し、または再許諾できる。乙は、再許諾先に本契約と同等の義務を課し、その行為について甲に対し責任を負う。</p>
<p>3 第1項の許諾には、対象出版物の広告宣伝・販売促進のための書影および本著作物の一部の利用を含み、その対価は無償とする。</p>
<p>4 翻訳版の出版・配信、映像化、商品化、原画展その他の二次利用は本契約の対象外とし、別途の合意による。</p>
<p>5 要目の一覧の備考欄または特約事項に「出版権設定」とある対象出版物は、甲は乙に著作権法第80条第1項第1号の出版権を設定する。この場合、出版権の存続期間は当該対象出版物の許諾期間とし、同法第81条の出版の時期および継続出版の義務は、同条ただし書の別段の定めとして第10条および第11条による。乙は改めて複製しようとするときはその都度あらかじめ甲に通知し（同法第82条第2項）、甲は乙が同法第80条第3項により第三者に複製または公衆送信を許諾することを承諾する。甲は出版権の設定の登録に協力し、出版権が消滅したときは乙が抹消の登録に協力する。</p>

<h3>第4条（共著）</h3>
<p>甲および乙は、本著作物が甲と他の共著者が共同して創作したもの（各人の寄与を分離して個別に利用することができないもののほか、各人の著作部分を結合したものを含む。）であることを確認する。</p>
<p>2 乙は、他の共著者とも、同じ対象出版物について許諾の契約を締結する。甲は、乙が他の共著者から許諾を受けて本著作物を利用することに同意し、本著作物の著作権が甲と他の共著者の共有に属する部分については、本契約による許諾を著作権法第65条第2項の合意として行う。甲は、他の共著者が乙に許諾することを正当な理由なく妨げない。</p>
<p>3 甲の許諾料は、第13条により対象出版物全体について算定した額に、要目の一覧の「共著者」欄に記載した甲の取り分を乗じた額とし、乙は甲に直接支払う。他の共著者の取り分は乙が各共著者に支払い、甲は他の共著者の取り分について乙に請求しない。</p>
<p>4 取り分の変更は、甲、他の共著者および乙の全員の書面（電子メールを含む。）による合意による。乙は、変更後の取り分を記載した要目の一覧を甲に送付する。</p>
<p>5 乙が他の共著者と許諾の契約を締結できないとき、または他の共著者との契約が終了したときは、甲および乙は、当該対象出版物の出版の継続について誠実に協議する。</p>

<h3>第5条（著作者人格権の尊重）</h3>
<p>乙は、本著作物の著作者の著作者人格権を尊重し、著作者の意思と本著作物の趣旨に配慮する。乙は、要目または甲の希望に従い著作者の氏名（筆名を含む。）を表示し、著作者の名誉または声望を害する方法で本著作物を利用しない。</p>
<p>2 誤字脱字の訂正、表記の統一、トリミング、レイアウト・判型・色調の調整その他対象出版物の制作に通常必要な範囲の修正は、本著作物の趣旨を損なわない範囲で行うことができる。これを超えて本著作物の内容を実質的に変更するときは、乙は甲の事前の承諾を得る。</p>
<p>3 甲以外に本著作物の著作者があるときは、甲は本条の内容をその者に伝え、その者の意向を乙に取り次ぐ。</p>

<h3>第6条（生成AI）</h3>
<p>甲は乙に対し、本著作物（甲が第三者に制作させた部分を含む。）が生成AI（指示に応じて文章、画像その他の表現を自動的に生成する人工知能技術をいう。）により生成された表現を含まないことを表明し、保証する。ただし、特約事項にその範囲と方法を明記したものを除き、表現を生成しない補助的な利用（誤字の確認、表現を生成しない画像処理等）は生成AIの利用に当たらない。</p>
<p>2 甲が前項に違反したときは、乙は、差替えもしくは修正の請求、当該対象出版物に係る許諾の解除、および損害（回収、廃棄、再制作の費用を含む。）の賠償の請求ができる。ただし、甲が自ら違反を発見して申告し、相当の期間内に差替えまたは修正を完了したときは、甲の責任はそのために乙に生じた費用に限る（甲に故意があるときを除く。）。</p>
<p>3 乙は、甲の書面による事前の承諾なく、本著作物を生成AIその他のAIシステムの学習用データとして利用し、または第三者に提供しない。乙は、再許諾先にも同等の制限を課す。</p>

<h3>第7条（制作）</h3>
<p>乙は、自己の責任と費用で対象出版物を企画・制作し、仕様、構成、デザイン、収録順その他の制作内容を決定する。</p>

<h3>第8条（監修）</h3>
<p>乙は、要目に定める監修の対象を甲に提示する。甲は、受領後10営業日以内に回答し、合理的な理由なく承認を拒まない。</p>
<p>2 前項の期間内に回答がないときは、承認したものとみなす。</p>

<h3>第9条（素材の提供・返却）</h3>
<p>甲は、原稿、画像データその他の素材を、甲乙が別に定める期日および方法により乙に提供する。原画その他の有体物を乙に貸与するときは、乙は善良な管理者の注意をもって保管し、使用後速やかに甲に返却する。乙の責めに帰すべき事由により滅失または毀損したときは、乙は甲と協議のうえ相当の補償をする。</p>

<h3>第10条（販売）</h3>
<p>乙は、対象出版物の価格、発行部数、仕様、販路、販売方法および時期を自らの裁量で決定する。ただし、本著作物の価値または甲の名誉・信用を著しく損なう態様では販売しない。</p>
<p>2 乙は、発売前に、発売予定日、予定部数および販売地域の概要を甲に通知する。</p>
<p>3 許諾地域内で販売した対象出版物が越境EC等により許諾地域外に流通しても、乙が意図的に助長したものでない限り、許諾地域の違反とはしない。</p>

<h3>第11条（販売終了）</h3>
<p>紙媒体または電子書籍ごとに、販売可能な在庫または配信が実質的に失われ、乙に重版または再配信の予定がない状態が12か月続いたときは、甲は、乙に継続の意思を書面で確認できる。</p>
<p>2 乙が前項の確認の受領後45日以内に継続の意思を通知せず、または通知後6か月以内に重版、再配信等に着手しないときは、甲は、当該媒体に限り許諾を終了できる。</p>

<h3>第12条（改訂版・新版）</h3>
<p>誤植・誤記の訂正、組版・装丁・判型・色調の変更その他の軽微な修正は本契約による。書名の変更、増補、改訂版、新装版、続刊その他の新たな版は、甲の承諾を得て、要目の一覧への追加の合意または新たな契約による。甲が改訂版等を第三者から出版しようとするときは、乙に優先交渉の機会を与える。</p>

<h3>第13条（許諾料）</h3>
<p>紙媒体の許諾料は、乙または再許諾先が発行する対象出版物の税抜定価に印税対象部数と要目の一覧の「紙」欄の甲の料率を乗じた額とする。甲の料率は、対象出版物全体の料率に第4条第3項の甲の取り分を乗じた率とする。印税対象部数は刷部数とし、見本・献本・販促のための無償頒布分・破損分を除く。初版部数その他の個別の取り決めは要目の一覧の備考欄による。</p>
<p>2 電子書籍の許諾料は、乙が配信事業者から当該対象出版物の電子書籍配信の対価として現実に受領した額（税抜）に、要目の一覧の「電子」欄の甲の料率を乗じた額とする。</p>
<p>3 乙は、紙媒体出版物の貸与および図書館等による電子書籍の貸出について、管理団体を通じて許諾し、使用料を受領することができる。甲への配分は、特約事項に定めがないときは、乙が受領した使用料に当該対象出版物の紙・電子の甲の料率を乗じた額とする。</p>

<h3>第14条（支払・報告・監査）</h3>
<p>乙は、紙媒体の許諾料を、刷ごとに当該刷の刊行日（増刷は発行日）を含む月の翌月末日までに支払う。電子書籍の許諾料は、1月〜3月、4月〜6月、7月〜9月および10月〜12月を集計期間とし、配信事業者から受領した報告に基づき、当該集計期間の翌四半期の末日までに支払う。</p>
<p>2 乙は、支払の際、対象出版物ごとの刷部数・定価・ダウンロード数・受領額その他の算定根拠を記載した明細を甲に提出し、要目の振込先へ振り込んで支払う。消費税は外税とし、要目に源泉徴収ありとあるときは法令に基づき源泉徴収を行う。甲は適格請求書発行事業者の登録状況とその変更を乙に通知する。</p>
<p>3 甲は、明細に疑義があるときは受領後12か月以内に申し出ることができ、乙は算定の根拠資料を合理的な範囲で開示する。甲は、年1回を限度として、30日前までの書面による通知のうえ、乙の通常の営業時間内に、通知日から遡って2年以内の期間について、自らまたは守秘義務を負う専門家により乙の帳簿その他の関係書類を監査できる。監査の費用は甲の負担とし、5%以上の過少支払が判明したときは合理的な監査費用を乙の負担とする。過少支払は乙が速やかに支払い、過払いは以後の支払と相殺し、または甲が返還する。</p>

<h3>第15条（表明保証・権利処理）</h3>
<p>甲は乙に対し、(1)本著作物について本契約の許諾に必要な甲の権利（他の共著者と共有する著作権の甲の持分を含む。）を有し、または権利者から必要な権限を得ていること、(2)要目に開示したものおよび他の共著者の許諾を除き、乙の利用に第三者の追加の許諾や対価の支払を要しないこと、(3)本著作物が第三者の権利を侵害せず、法令・公序良俗に反しないことを表明し、保証する。</p>
<p>2 甲が前項に違反し第三者との紛争が生じたときは、甲は自己の責任と費用で解決し、乙の損害（合理的な弁護士費用を含む。）を賠償する。乙が追加した素材、乙が行った改変または乙が定めた仕様に起因する紛争は、乙が自己の責任と費用で解決する。</p>
<p>3 要目の一覧の備考の「第三者権利」に甲および他の共著者以外の者が記載された権利の処理は、要目の定めにより次のとおりとする。</p>
<p class="indent">A（乙が処理する場合） 乙が自らその権利者の許諾を取得し、甲はこれに協力する。甲は当該権利者に対する対価の支払について責任を負わず、第1項は甲が本著作物について有する権利の範囲に限り適用する。<br>B（甲が処理する場合） 甲が当該権利者の許諾を取得し、当該権利者に対する対価の支払について乙に責任が及ばないことを保証する。</p>
<p>4 対象出版物について第三者から請求を受けた当事者は、速やかに相手方に通知する。責任を負う当事者がその防御と解決を主導し、相手方は合理的な範囲で協力する。</p>

<h3>第16条（著作権表示）</h3>
<p>乙は、対象出版物の奥付その他甲乙が合意した位置に、要目の「著作権表示」の表示を行う。共著者の氏名（筆名を含む。）の表示の順序その他の表記は、甲、他の共著者および乙の協議による。</p>

<h3>第17条（侵害への対応）</h3>
<p>本著作物または対象出版物に対する第三者の侵害を知ったときは、甲乙は相互に通知し協力して対処する。乙は、海賊版等の緊急の侵害について、甲に事後報告のうえ削除申請等の初動対応を行うことができる。</p>

<h3>第18条（秘密保持）</h3>
<p>各当事者は、本契約の有効期間中および終了後3年間、本契約に関して知り得た相手方の非公知の情報を、相手方の事前の承諾なく第三者に開示しない。ただし、乙が対象出版物の制作・販売・宣伝および再許諾に必要な範囲で使用する場合、委託先、弁護士、税理士等に必要な範囲で開示する場合、および法令等により開示を求められた場合を除く。</p>

<h3>第19条（個人情報の保護）</h3>
<p>各当事者は、本契約に関して取得した相手方の個人情報を、個人情報の保護に関する法律その他の関係法令に従って適切に取り扱い、本契約の履行に必要な範囲でのみ利用する。乙は、甲が個人である場合、甲の氏名、筆名、住所、連絡先、口座情報および個人番号を、本契約の締結・履行、対価の支払、税務手続、著作権表示および本契約に関する連絡のために利用し、個人番号は税務手続のためにのみ取り扱う。</p>

<h3>第20条（譲渡禁止・承継）</h3>
<p>甲は、許諾期間中、乙の事前の書面承諾なく本著作物の著作権を譲渡し、または担保に供しない。各当事者は、相手方の承諾なく本契約上の地位・権利義務を第三者に譲渡しない。</p>
<p>2 合併、会社分割、相続等により権利義務が承継されたときは、承継人が本契約に拘束される。甲は、組織変更、甲の死亡その他権利者の変更を、知った日から1か月以内に乙に書面で通知する。</p>

<h3>第21条（不可抗力）</h3>
<p>天災地変、戦争、感染症、通信障害、法令の改廃その他の不可抗力による履行遅滞・不能について、当事者は責任を負わない。ただし、金銭債務はこの限りでない。</p>

<h3>第22条（解除）</h3>
<p>各当事者は、相手方が本契約に違反し、15営業日以上の期間を定めた書面の是正要求に応じないときは、本契約の全部または当該違反に係る対象出版物に関する部分を解除できる。</p>
<p>2 相手方に、(1)破産・民事再生等の申立て、(2)差押え・不渡り等の信用悪化、(3)第25条の違反のいずれかがあるときは、催告なく直ちに本契約を解除できる。</p>

<h3>第23条（有効期間）</h3>
<p>本契約の有効期間は、締結日から、要目の一覧に定める各対象出版物の許諾期間のうち最も遅く満了するものの満了日までとする。</p>
<p>2 各対象出版物の許諾期間は、期間満了の3か月前までにいずれの当事者からも書面による終了の申入れがないときは、同一の条件で要目に定める期間ごとに更新され、以後も同様とする。</p>

<h3>第24条（終了後の措置）</h3>
<p>本契約または対象出版物に係る許諾が期間満了（更新の拒絶によるものを含む。）により終了したときは、乙は、(1)紙媒体について、終了日に製造済みの在庫を終了日から12か月間販売でき、終了日から30日以内に在庫数を甲に報告し、販売期間の満了後に最終の報告を行う。(2)電子書籍について、新規の販売および配信を停止し、終了日までの購入者の利用の維持は継続できる。(3)再許諾先に終了を通知し、前2号と同じ取扱いを求める。</p>
<p>2 解除による終了、権利の瑕疵または第三者の権利侵害による終了のときは、在庫の販売および提供の継続の可否と期間を甲乙協議して定める。ただし、甲の責めに帰すべき事由により乙が解除したときは、乙は前項の取扱いができる。前項の販売に係る許諾料は本契約に従い、終了前に生じた支払・報告義務は終了後も存続する。</p>

<h3>第25条（反社会的勢力の排除）</h3>
<p>各当事者は、自らならびにその役員および実質的に経営に関与する者が、暴力団、暴力団員、暴力団員でなくなった時から5年を経過しない者、暴力団準構成員、暴力団関係企業、総会屋等、社会運動等標ぼうゴロ、特殊知能暴力集団その他これらに準ずる者（以下「反社会的勢力」という。）に該当せず、反社会的勢力と社会的に非難されるべき関係を有しないこと、ならびに自らまたは第三者を利用して暴力的な要求行為、法的な責任を超えた不当な要求行為その他これらに準ずる行為を行わないことを、現在および将来にわたり表明し、確約する。</p>
<p>2 各当事者は、相手方が前項に違反したときは、何らの催告を要せず直ちに本契約を解除でき、解除によって相手方に生じた損害を賠償する責任を負わない。この場合でも、乙が解除したときは第24条第1項の取扱いを妨げない。</p>

<h3>第26条（損害賠償）</h3>
<p>当事者の一方が本契約に違反して相手方に損害を与えたときは、相手方に現実に生じた通常かつ直接の損害を賠償する。ただし、第6条、第15条、第18条、第19条もしくは第25条の違反により、または故意もしくは重大な過失により相手方に損害を与えたときは、当該違反と相当因果関係のある一切の損害（逸失利益および合理的な弁護士費用を含む。）を賠償する。</p>

<h3>第27条（従前の合意）</h3>
<p>本著作物に関する甲乙間の本契約締結前の合意（書面、電子メール、口頭を問わない。）の扱いは特約事項に定める。定めがないときは従前の合意は存続し、本契約と抵触する部分は本契約が優先する。既に発生した債権債務は影響を受けない。</p>

<h3>第28条（準拠法・管轄）</h3>
<p>本契約は日本法に準拠し、本契約に関する紛争は東京地方裁判所を第一審の専属的合意管轄裁判所とする。</p>

<h3>第29条（通知・協議）</h3>
<p>本契約に基づく通知は、要目に記載の通知先に対し、書面または電子メールで行う。本契約に定めのない事項は、当事者が誠実に協議して解決する。</p>

<h3>第30条（存続）</h3>
<p>本契約の終了後も、第4条第3項、第5条、第6条第2項・第3項、第13条から第15条まで、第18条、第19条、第24条、第25条第2項、第26条、第28条および本条は、なお効力を有する。</p>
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
   WHERE t.template_key = 'pub_coauthor_license';
  IF tpl_id IS NULL THEN
    INSERT INTO v3.document_templates (template_key, label, category, number_prefix, is_active)
    VALUES ('pub_coauthor_license', '出版許諾契約書（共著用）', base_category, 'PUBL', true)
    RETURNING id INTO tpl_id;
  ELSE
    UPDATE v3.document_templates SET number_prefix = COALESCE(number_prefix, 'PUBL'), is_active = true WHERE id = tpl_id;
  END IF;
  IF cur IS NOT DISTINCT FROM html THEN
    RAISE NOTICE '282: 出版許諾契約書（共著用）は登録済み（本文も同じ）。何もしません';
    RETURN;
  END IF;
  SELECT COALESCE(max(version_no), 0) + 1 INTO next_no
    FROM v3.document_template_versions WHERE template_id = tpl_id;
  INSERT INTO v3.document_template_versions (template_id, version_no, html_source, variables, comment, created_by)
  VALUES (tpl_id, next_no, html, vars, '282: 出版許諾契約書（共著用）', 'sql:282')
  RETURNING id INTO new_id;
  UPDATE v3.document_templates SET current_version_id = new_id WHERE id = tpl_id;
  RAISE NOTICE '282: 出版許諾契約書（共著用）を版 % として登録しました（版id %）', next_no, new_id;
END
$do$;

COMMIT;

-- 確認
SELECT t.template_key AS キー, t.label AS 名前, t.number_prefix AS 採番, t.is_active AS 有効,
       v.version_no AS 版, length(v.html_source) AS 本文の長さ,
       (strpos(v.html_source, '<!-- pub_coauthor_license r1 -->') > 0) AS 目印
  FROM v3.document_templates t
  LEFT JOIN v3.document_template_versions v ON v.id = t.current_version_id
 WHERE t.template_key = 'pub_coauthor_license';
