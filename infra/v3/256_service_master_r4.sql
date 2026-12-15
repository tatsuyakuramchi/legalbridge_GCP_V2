-- =====================================================================
-- 256 業務委託基本契約書（service_master）r4：有効期間・自動更新・終了の申入れ期限を基本条件の項目で決める
--
--   r4（255 の r3 を置き換える。255 のファイルは r3 のまま残す）
--   ・有効期間を基本条件の項目で決める：契約期間（1・2・3・5年）、自動更新（1・2・3年／自動更新しない）、
--     終了の申入れ期限（1・2・3・6か月前）。基本条件の「有効期間」にその値が出て、第16条はそれを指す。
--
--   r3（253 の r2 を置き換えた版）
--   ・約款では簡素にしていた条を、基本契約として十分な形にした：
--     第10条 秘密保持（定義・除外・開示できる相手・公的機関の命令・返還と消去・終了後5年）
--     第11条 個人情報の保護（委託個人情報の目的外利用・第三者提供・外国への提供と保存の禁止、安全管理措置、
--            報告と調査、再委託先の監督、事故時の通知と協力、返還・消去、受注者が個人のときの利用目的と個人番号）
--     第14条 反社会的勢力の排除（該当しない者の範囲・不当要求の禁止・関与する第三者・無催告解除・損害賠償）
--     第19条 準拠法・合意管轄（東京地方裁判所または東京簡易裁判所の専属的合意管轄）
--     あわせて 第15条（賠償の上限から秘密保持・個人情報・反社の違反を外す）、第18条 通知・協議、第20条 存続 を置いた。
--   ・第1条〜第9条の番号は約款第2版と同じ（発注書の「約款第3条」が同じ条を指す）。第10条以降は約款と番号が違う。
--
--   業務委託基本契約書を作り直す（同じキー service_master の新しい版）。
--
--   ・体裁は著作物利用許諾基本契約書V5（license_master_v5）と同じ：右上に締結日・書類番号、当事者と前文のグレーの囲み、
--     「1. 基本条件／2. 契約条項／3. 特約事項／4. 署名」、署名欄は 2 列（署名／押印の枠）、下の余白に書類名・番号・ページ。
--   ・条文は業務委託基本契約約款（スポット契約用）第2版（terms_spot_2026_r2・全15条）を基本契約の形に直したもの。
--     第1条〜第15条の番号と見出しは約款と同じ（発注書の「約款第3条」などが同じ条を指す）。
--     個別契約は発注書への受注者の署名で成立（第1条）、第16条 有効期間（締結日から1年、満了の1か月前までに申入れがなければ1年ごとに自動更新）、第17条 従前の取引 を足した。
--   ・項目（入力欄）はコードが持つ（documents/service-master.ts の SERVICE_MASTER_VARIABLES）。この版の variables は空。
--     項目を持つ旧版で作った文書（決定済み）は旧版の本文と項目のまま。下書きはプレビューの時点でこの版を使う。
--   ・アプリ側は service-master.ts を含む版が先に出ていること（出ていないと、この版の入力欄が空で出る）。
--   戻すとき: UPDATE v3.document_templates d SET current_version_id = v.id FROM v3.document_template_versions v
--              WHERE d.template_key = 'service_master' AND v.template_id = d.id AND v.version_no = （前の版番号）;
--
--   本文は infra/v3/templates/service_master.html（このファイルは infra/v3/tools/make-template-sql.mjs が組み立てる）。
--   何度流しても同じ（未登録なら登録、登録済みで本文が同じなら何もしない、本文が違えば新しい版）。
--
--   実行: Cloud SQL Studio にそのまま貼る／ローカルは
--         docker compose run --rm ops sql /v3/256_service_master_r4.sql
--   止めるとき: UPDATE v3.document_templates SET is_active = false WHERE template_key = 'service_master';
-- =====================================================================

BEGIN;

DO $do$
DECLARE
  html constant text := $tpl$<!-- service_master r5 -->
<!--
  業務委託基本契約書（service_master）r3。本番へは infra/v3/255 が運ぶ（r2 は 253）
  （infra/v3/tools/make-template-sql.mjs で本文から作る。直すときはここを直して SQL を作り直す）。
  体裁は著作物利用許諾基本契約書V5（license_master_v5）にそろえる。条文は業務委託基本契約約款（スポット契約用）第2版
  （terms_spot_2026_r2）を基本契約の形に直したもの。第1条〜第9条の番号と見出しは約款と同じ（発注書の「約款第3条」などが
  どちらでも同じ条を指すように）。r3 で、約款では簡素にしている秘密保持（第10条）・個人情報の保護（第11条）・
  反社会的勢力の排除（第14条）・準拠法と合意管轄（第19条）を基本契約として十分な形にした。
  差し込みは serviceMasterPatch（apps/legalbridge-v3/src/server/documents/service-master.ts）の値。
  ページ番号・書類番号は @page の余白ボックスで出す（描画器は Chromium の既定のヘッダー・フッターを切っている）。
-->
<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="utf-8">
<title>業務委託基本契約書 {{docNo}}</title>
<style>
  @page {
    size: A4 portrait;
    margin: 13mm 14mm 16mm;
    @bottom-left {
      content: "業務委託基本契約書　{{docNo}}";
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
  .box { background: #f3f3f3; padding: 8px 10px; margin-bottom: 12px; }
  .box .grid { display: grid; grid-template-columns: 50% 50%; row-gap: 1px; font-size: 8.4pt; }
  .box .lbl { font-weight: 700; color: #444; }
  .box .pre { margin-top: 6px; padding-top: 6px; border-top: 1px solid #ddd; color: #555; font-size: 8pt; }
  h2 { break-after: avoid; font-size: 10.5pt; border-left: 4px solid #222; padding-left: 7px; margin: 14px 0 6px; }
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
  /* 相談窓口（第13条第2項）：前文の囲みと同じグレーのカード。途中でページを分けない。 */
  .desk { break-inside: avoid; background: #f3f3f3; padding: 6px 10px; margin: 3px 0 6px 1.1em; font-size: 8.2pt; }
  .desk-t { font-weight: 700; color: #444; margin-bottom: 2px; }
  .desk-g { display: grid; grid-template-columns: 4.5em 1fr; row-gap: 1px; }
  .desk-g .k { color: #555; }
  .special { white-space: pre-wrap; }
  .note { break-after: avoid; font-size: 7.6pt; color: #666; }
</style>
</head>
<body>

<div class="head">
  <div class="meta">締結日：{{formatDateCompact signDate}}<br>書類番号：<b>{{docNo}}</b></div>
  <h1>業務委託基本契約書</h1>
</div>

<div class="box">
  <div class="grid">
    <div class="lbl">当事者</div><div></div>
    <div>発注者：{{clientName}}</div><div>受注者：{{vendorName}}</div>
  </div>
  <div class="pre">{{clientName}}（以下「発注者」という。）と{{vendorName}}（以下「受注者」という。）は、発注者が受注者に委託する業務の基本的な条件について、本書のとおり契約（以下「本契約」という。）を締結する。</div>
</div>

<h2>1. 基本条件</h2>
<div class="kv">
  <div class="k">個別契約</div><div>発注者が業務ごとに交付する発注書に、受注者が署名した時に成立する。発注書等が本契約と異なるときは、発注書等による（第1条）</div>
  <div class="k">有効期間</div><div>締結日から{{termYears}}年間。{{#if autoRenew}}満了の{{noticeMonths}}か月前までにいずれからも書面で終了の申入れがなければ、同一の条件で{{renewYears}}年ごとに自動更新{{else}}自動更新はせず、期間満了により終了{{/if}}（第16条）</div>
  <div class="k">支払</div><div>受領日から60日以内で発注書等に定める支払期日に振込（第6条）</div>
  <div class="k">支払先</div><div>{{#if hasBank}}{{BANK_INFO}} ／ {{else}}受注者の指定する口座 ／ {{/if}}振込手数料：発注者負担</div>
  <div class="k">税務</div><div>消費税：外税 ／ 源泉徴収：{{#if withholding}}あり{{else}}なし{{/if}} ／ 適格請求書発行事業者：{{#if vendorInvoiceNo}}登録済（{{vendorInvoiceNo}}）{{else}}未登録{{/if}}</div>
  <div class="k">通知先</div><div>発注者：{{clientContact}}<br>受注者：{{vendorContact}}</div>
  <div class="k">準拠法・管轄</div><div>日本法 ／ 東京地方裁判所または東京簡易裁判所（第一審の専属的合意管轄。第19条）</div>
</div>

<h2>2. 契約条項</h2>

<div class="chap">第1章　個別契約と業務の遂行</div>
<p class="art"><b>第1条（個別契約の成立と明示）</b>　発注者は、業務ごとに発注書を交付して受注者に業務を委託し、個別の業務委託契約（以下「個別契約」という。）は、受注者が発注書に署名（電子契約サービスによる署名を含む。）した時に成立する。発注者が署名の前に発注を撤回するとき、および署名の前に発注者の求めにより受注者が業務を行ったときは、発注者は、受注者がそれまでに要した費用を負担する。
<span class="p">2　本契約は、本契約の有効期間中に成立したすべての個別契約に適用する。発注書、仕様書その他発注者が書面（電磁的方法を含む。以下同じ。）で明示したもの（以下「発注書等」という。）と本契約が異なるときは、発注書等による。発注書等で本契約の条項を変更するときは、変更する条項とその内容を特定して記載する。</span>
<span class="p">3　発注書等に内容を定められない事項があるときは、発注者は、その理由と定める予定日を発注書等に記載し、定まった後直ちに補充の書面で明示する。</span></p>
<p class="art"><b>第2条（契約形態と業務の遂行）</b>　業務の契約形態（請負または準委任）は、発注書等に業務ごとに定める。定めがないときは、成果物の納品を目的とする業務は請負、それ以外の業務は準委任とする。
<span class="p">2　請負の業務では、受注者は成果物を完成させて納品し、報酬は成果物の受領に対して支払う。準委任の業務では、受注者は善良な管理者の注意をもって業務を行い、成果物の完成の義務を負わず、報酬は業務の提供（発注書等で成果に対して支払うと定めたときは、その成果の受領）に対して支払う。</span>
<span class="p">3　受注者は、独立した事業者として発注書等に従って業務を行い、発注者の指揮命令を受けない。業務の内容についての発注者の指示（仕様の確定、修正の求め等）は、発注書等に記載の発注者の担当者が行い、担当者以外の者（発注者が業務を委託した第三者を含む。）の指示は、担当者が了承したものに限り発注者の指示とする。</span></p>
<p class="art"><b>第3条（修正と変更）</b>　報酬には、確定した仕様の範囲で行う軽微な修正を含む。受注者の責めに帰すべき事由による修正は、受注者の負担とする。
<span class="p">2　発注者の都合による仕様の変更、提出物の作り直し、発注書等にない品目・案の追加（以下「変更等」という。）は、前項の修正に含まない。発注者は、変更等を求めるときはその旨を明らかにし、費用の額と納期の変更を受注者と協議して定め、書面で明示する。協議が調う前に受注者が行った作業の費用も、発注者が負担する。</span>
<span class="p">3　受注者は、報酬および変更等について協議を求めることができ、発注者はこれに応じる。</span></p>
<p class="art"><b>第4条（納品、受領および検査）</b>　受注者は、発注書等に定める期日、場所および方法で成果物を納品し、または役務を提供する。
<span class="p">2　発注者は、納品された日に成果物を受領する。ただし、発注書等で内容の確認のための提出と定めたものは、発注者の担当者が確認を終えて通知した日に受領し、通知がなくても納期に発注者の管理下にあるものは、納期に受領したものとする。役務は、提供を終えた日に受領する。</span>
<span class="p">3　発注者は、受領後、発注書等に定める期間（定めがなければ10営業日）内に検査し、結果を通知する。期間内に通知しないときは、検査に合格したものとみなす。成果物の所有権と危険は、検査の合格時に発注者に移る。</span></p>
<p class="art"><b>第5条（契約不適合）</b>　請負の業務の成果物が個別契約の内容に適合しないとき（以下「不適合」という。）は、発注者は、相当の期間を定めて、受注者の費用で修補、代替物の引渡しまたは不足分の引渡し（以下「追完」という。）を請求できる。受注者は、発注者に不相当な負担を課さないときは、請求と異なる方法で追完できる。
<span class="p">2　期間内に追完がないとき、追完が不能なとき、または受注者が追完を拒んだときは、発注者は、不適合の程度に応じた報酬の減額もしくは損害賠償を請求し、または当該個別契約を解除できる（不適合が軽微なときの解除を除く。）。</span>
<span class="p">3　発注者の指示または指定素材による不適合は、受注者が不適当であることを知りながら告げなかったときを除き、受注者は責任を負わない。この場合の修正は、第3条第2項の変更等とする。</span>
<span class="p">4　前各項は、発注者が検査の合格後6か月以内に不適合を通知した場合に限る（受注者が不適合を知り、または重大な過失により知らなかったときを除く。）。</span>
<span class="p">5　準委任の業務で受注者が第2条第2項の注意を怠ったときは、発注者は損害賠償を請求できる。</span></p>
<p class="art"><b>第6条（報酬の支払）</b>　発注者は、発注書等に定める報酬（消費税等を除く。）を、受領日から60日以内で発注書等に定める支払期日に、受注者の指定する口座へ振り込んで支払う。振込手数料は発注者の負担とする。手形その他、支払期日に代金の全額を現金で得ることが困難な方法では支払わない。
<span class="p">2　発注者は、法令に従い源泉徴収税額を控除できる。</span>
<span class="p">3　発注者が支払を遅延したときは、受領日から60日を経過した日から支払の日まで、年14.6％の遅延利息を支払う。</span></p>

<div class="chap">第2章　権利と情報</div>
<p class="art"><b>第7条（知的財産権）</b>　成果物の著作権（著作権法第27条および第28条の権利を含む。）その他の知的財産権は、発注書等に利用許諾型と定めたときを除き、報酬の支払と同時に受注者から発注者に移転し、その対価は報酬に含む。
<span class="p">2　利用許諾型のときは、権利は受注者に留保し、受注者は発注書等に定める範囲で発注者に利用を許諾する。</span>
<span class="p">3　受注者は、従前から有する権利または第三者の権利を成果物に含めるときは事前に発注者に通知し、その扱いを協議する。成果物を実績として公開するときは、事前に発注者の承諾を得て、発注者が指定する日以降に行う。</span>
<span class="p">4　発注者は、成果物の著作者の著作者人格権を尊重し、著作者の意思と成果物の趣旨に配慮する。発注者は、発注書等の定めまたは受注者の希望に従い著作者の氏名（筆名を含む。）を表示し、著作者の名誉または声望を害する方法で成果物を利用しない。</span>
<span class="p">5　誤字脱字の訂正、表記の統一、サイズ・レイアウト・色調の調整、トリミングその他成果物の利用に通常必要な範囲の修正は、成果物の趣旨を損なわない範囲で行うことができる。これを超えて成果物の内容を実質的に変更するときは、発注者は受注者の事前の承諾を得る。</span>
<span class="p">6　受注者以外に成果物の著作者（受注者の従業者、再委託先その他実際に創作した者）があるときは、受注者は、発注者が前2項に従って行う利用および修正に対する当該著作者の同意を得る。</span></p>
<p class="art"><b>第8条（権利の保証）</b>　受注者は、成果物が第三者の権利を侵害しないこと、および第三者の素材（画像、フォント、音源、生成AIの出力等）を含むときは発注書等に定める利用に必要な権利処理を済ませたことを保証する。これに反して紛争が生じたときは、受注者が自己の費用と責任で解決し、発注者の損害（合理的な弁護士費用を含む。）を賠償する。
<span class="p">2　発注者が提供または指定した素材（以下「指定素材」という。）は、発注者が必要な権利を有することを保証し、受注者は業務に必要な範囲で無償で使用できる。指定素材に起因する紛争は、発注者が自己の費用と責任で解決する。ただし、受注者が指示を超えて改変または使用したことによるものを除く。</span></p>
<p class="art"><b>第9条（生成AI）</b>　受注者は、成果物に生成AIの出力を含めるときは、発注書等に定めがある場合を除き、事前に発注者の承諾を得て、納品の際に用いたサービスと該当する箇所を通知する。承諾なく含めた成果物は、個別契約の内容に適合しないものとする。
<span class="p">2　受注者は、発注者の秘密情報、個人情報および指定素材を生成AIに入力しない。ただし、入力した情報が学習等に利用されない設定または契約のもとで、発注者の承諾を得たときを除く。</span>
<span class="p">3　発注者は、受注者と別に合意して対価を定めた場合に限り、成果物を生成AIの学習に用い、または受注者の作風を模倣させる目的で生成AIに入力する。</span></p>
<p class="art"><b>第10条（秘密保持）</b>　本契約において「秘密情報」とは、本契約または個別契約に関して、一方の当事者（以下「開示者」という。）が相手方（以下「受領者」という。）に開示し、または受領者が知り得た開示者の技術上、営業上その他の一切の情報（発注書等、指定素材、未発表の製品・企画の情報、成果物の内容を含む。）をいう。ただし、次の各号のいずれかに該当する情報を除く。
<span class="p">(1)　開示を受けた時に既に公知であった情報、または開示の後に受領者の責めによらず公知となった情報</span>
<span class="p">(2)　開示を受けた時に既に受領者が正当に保有していた情報</span>
<span class="p">(3)　正当な権限を有する第三者から秘密保持義務を負わずに適法に取得した情報</span>
<span class="p">(4)　秘密情報によらず受領者が独自に開発した情報</span>
<span class="p">2　受領者は、秘密情報を善良な管理者の注意をもって管理し、本契約および個別契約の履行の目的以外に使用せず、開示者の事前の書面による承諾なく第三者に開示しない。ただし、受領者は、その役員および従業員、第12条により承諾を得た再委託先、ならびに弁護士、税理士その他法令上の守秘義務を負う専門家に対し、目的の遂行に必要な範囲で開示できる。この場合、受領者は、開示を受ける者に本条と同等の義務を負わせ、その者の違反について責任を負う。</span>
<span class="p">3　受領者は、法令または裁判所、行政庁その他の公的機関の命令により秘密情報の開示を求められたときは、必要な範囲で開示できる。この場合、受領者は、法令上可能な限り事前に開示者に通知する。</span>
<span class="p">4　受領者は、本契約もしくは個別契約が終了したとき、または開示者の求めがあったときは、開示者の指示に従い、秘密情報（その複製物を含む。）を返還し、または復元できない方法で消去もしくは廃棄する。開示者の求めがあるときは、その旨を書面で報告する。</span>
<span class="p">5　本条は、本契約の有効期間中および本契約の終了後5年間効力を有する。</span></p>
<p class="art"><b>第11条（個人情報の保護）</b>　本契約において「個人情報」とは、個人情報の保護に関する法律（以下「個人情報保護法」という。）に定める個人情報をいう。各当事者は、本契約または個別契約に関して取得した相手方または第三者の個人情報を、個人情報保護法その他の関係法令および個人情報保護委員会のガイドラインに従って適切に取り扱う。
<span class="p">2　受注者は、発注者から提供され、または業務の遂行のために取得した個人情報（以下「委託個人情報」という。）を、業務の遂行に必要な範囲でのみ利用し、発注者の事前の書面による承諾なく、複製、加工、第三者への提供（再委託先への提供を含む。）、および外国にある第三者への提供または外国のサーバーへの保存をしない。</span>
<span class="p">3　受注者は、委託個人情報の漏えい、滅失、毀損および不正アクセスを防止するため、組織的、人的、物理的および技術的な安全管理措置を講じ、委託個人情報を取り扱う者を業務に必要な者に限る。発注者は、必要に応じて、受注者に対し、委託個人情報の取扱状況について報告を求め、または合理的な範囲で調査を行うことができ、受注者はこれに協力する。</span>
<span class="p">4　受注者が発注者の承諾を得て委託個人情報の取扱いを再委託するときは、再委託先に本条と同等の義務を負わせ、再委託先を適切に監督し、再委託先の行為について責任を負う。</span>
<span class="p">5　個人情報の漏えい、滅失、毀損その他の事故が発生し、またはそのおそれがあるときは、当該当事者は直ちに相手方に通知し、原因の調査、被害の拡大防止および再発防止のために必要な措置を講じるとともに、法令に基づく個人情報保護委員会への報告および本人への通知について相互に協力する。受注者の責めに帰すべき事由による事故により発注者に生じた損害（本人への対応および調査に要した合理的な費用を含む。）は、受注者が賠償する。</span>
<span class="p">6　受注者は、業務が終了したとき、または発注者の求めがあったときは、委託個人情報（その複製物を含む。）を、発注者の指示に従い返還し、または復元できない方法で消去し、その旨を書面で報告する。ただし、法令により保存が義務付けられたものは、この限りでない。</span>
<span class="p">7　発注者は、受注者が個人である場合、受注者の氏名、住所、連絡先、口座情報および個人番号その他の個人情報を、本契約および個別契約の締結・履行、報酬の支払、支払調書の作成その他の税務手続ならびに本契約に関する連絡のために利用する。個人番号は、行政手続における特定の個人を識別するための番号の利用等に関する法律に従い、税務手続のためにのみ取り扱う。</span></p>

<div class="chap">第3章　一般条項</div>
<p class="art"><b>第12条（再委託と譲渡）</b>　受注者は、発注者の事前の承諾なく、業務の全部または主要な部分を再委託しない。承諾を得たときも、再委託先に本契約および個別契約と同等の義務を負わせ、その行為について責任を負う。
<span class="p">2　当事者は、相手方の事前の書面による承諾なく、本契約または個別契約上の地位または権利義務を譲渡し、または担保に供しない。</span></p>
<p class="art"><b>第13条（法令の遵守と受注者への配慮）</b>　発注者は、個別契約が製造委託等に係る中小受託事業者に対する代金の支払の遅延等の防止に関する法律または特定受託事業者に係る取引の適正化等に関する法律の対象となるときは、これらの法律が定める義務を守り、禁止される行為をしない。
<span class="p">2　発注者は、受注者が業務に関してハラスメントを受けないよう相談に応じる体制を整え、受注者から育児または介護との両立についての申出があったときは必要な配慮をする。相談窓口は次のとおりとする。</span></p>
<div class="desk">
  <div class="desk-t">相談窓口（第13条第2項）</div>
  <div class="desk-g">
    <div class="k">窓口</div><div>ＫＡＤＯＫＡＷＡグループホットライン</div>
    <div class="k">Web</div><div>https://koueki-tsuhou.com/sLMfZe8Pka9s/</div>
    <div class="k">メール</div><div>kadokawa_group_hotline@dmsig.jp.nec.com</div>
    <div class="k">電話</div><div>0120-996-206（平日 8:30〜19:00・土曜 8:30〜17:00）</div>
  </div>
</div>
<p class="art"><b>第14条（反社会的勢力の排除）</b>　各当事者は、自らならびにその役員（取締役、執行役、業務を執行する社員その他これらに準ずる者をいう。）および実質的に経営に関与する者が、現在および将来にわたり、次の各号のいずれにも該当しないことを表明し、確約する。
<span class="p">(1)　暴力団、暴力団員、暴力団員でなくなった時から5年を経過しない者、暴力団準構成員、暴力団関係企業、総会屋等、社会運動等標ぼうゴロ、特殊知能暴力集団その他これらに準ずる者（以下「反社会的勢力」という。）であること</span>
<span class="p">(2)　反社会的勢力が経営を支配し、または経営に実質的に関与していると認められる関係を有すること</span>
<span class="p">(3)　自己もしくは第三者の不正の利益を図り、または第三者に損害を加える目的をもって反社会的勢力を利用していると認められる関係を有すること</span>
<span class="p">(4)　反社会的勢力に対して資金等を提供し、または便宜を供与するなどの関与をしていると認められる関係を有すること</span>
<span class="p">(5)　その他反社会的勢力と社会的に非難されるべき関係を有すること</span>
<span class="p">2　各当事者は、自らまたは第三者を利用して、相手方に対し、暴力的な要求行為、法的な責任を超えた不当な要求行為、取引に関して脅迫的な言動をし、もしくは暴力を用いる行為、風説を流布し、偽計もしくは威力を用いて相手方の信用を毀損し、もしくは業務を妨害する行為、その他これらに準ずる行為を行わないことを確約する。</span>
<span class="p">3　受注者は、再委託先その他業務の遂行に関与する第三者が反社会的勢力に該当しないよう努め、該当することが判明したときは、当該第三者との契約の解除その他必要な措置を講じる。</span>
<span class="p">4　各当事者は、相手方が前3項のいずれかに違反したときは、何らの催告を要せず、直ちに本契約および個別契約の全部または一部を解除できる。</span>
<span class="p">5　前項により解除した当事者は、解除によって相手方に生じた損害を賠償する責任を負わない。解除された当事者は、解除した当事者に生じた損害を賠償する。</span></p>
<p class="art"><b>第15条（解除、中途解約および損害賠償）</b>　当事者は、相手方が本契約または個別契約に違反し、相当の期間を定めて催告しても是正しないときは、当該個別契約（違反が本契約の全体に関わるときは本契約および個別契約）を解除できる。
<span class="p">2　発注者は、書面で通知して個別契約を中途で解約できる。この場合、発注者は、履行された部分の報酬と、受注者が解約までに要した費用を支払う。個別契約が継続的業務委託として特定受託事業者に係る取引の適正化等に関する法律の対象となるときは、同法の定めに従い30日前までに予告し、求めがあれば理由を開示する。</span>
<span class="p">3　本契約または個別契約に関する損害賠償は、故意または重大な過失による場合、ならびに第10条、第11条または前条に違反した場合を除き、当該個別契約の報酬額を上限とする。</span></p>

<div class="chap">第4章　期間・その他</div>
<p class="art"><b>第16条（有効期間）</b>　本契約の有効期間、自動更新の有無、更新後の期間および更新を拒むときの終了の申入れの期限は、基本条件の「有効期間」に定めるとおりとする。終了の申入れは書面で行う。
<span class="p">2　本契約が終了したときでも、終了の時に履行を終えていない個別契約には、その履行が終わるまで本契約が適用される。</span></p>
<p class="art"><b>第17条（従前の取引）</b>　本契約の締結前に交付された発注書による取引で、締結の時に履行を終えていないものは、当事者が別に合意しない限り、その発注書と、その発注書に適用されていた約款その他の定めによる。</p>
<p class="art"><b>第18条（通知・協議）</b>　本契約または個別契約に基づく通知は、基本条件または発注書等に記載の連絡先に、書面または電子メールで行う。連絡先を変更するときは、相手方に通知する。
<span class="p">2　本契約に定めのない事項および本契約の解釈に疑義が生じた事項は、当事者が誠実に協議して定める。</span></p>
<p class="art"><b>第19条（準拠法・合意管轄）</b>　本契約および個別契約の成立、効力、解釈および履行は、日本法に準拠する。
<span class="p">2　本契約または個別契約に起因し、または関連して生じた一切の紛争については、訴額に応じ、東京地方裁判所または東京簡易裁判所を第一審の専属的合意管轄裁判所とする。</span></p>
<p class="art"><b>第20条（存続）</b>　本契約または個別契約の終了後も、第5条、第7条から第11条まで、第14条第5項、第15条第3項、第16条第2項、第18条、第19条および本条は、なお効力を有する。ただし、第10条の存続期間は同条第5項による。</p>
<p class="end">（以下余白）</p>

<h2>3. 特約事項</h2>
{{#if specialTerms}}<p class="art">本契約の条項に加え、次の特約事項を適用する。特約事項と本契約の条項が抵触するときは、特約事項が優先する。</p>
<p class="art special">{{specialTerms}}</p>{{else}}<p class="art">なし</p>{{/if}}

<h2>4. 署名</h2>
<p class="note">発注者および受注者は、本契約の成立を証するため、本書の電磁的記録を作成し、各自電子署名を施して保管する。書面により締結する場合は本書2通を作成し、記名押印のうえ各1通を保有する。</p>
<div class="sig">
  <div><div class="t">発注者</div>
    <div class="f">住所</div><div class="v">{{clientAddress}}</div>
    <div class="f">会社名</div><div class="v">{{clientName}}</div>
    <div class="f">代表者名</div><div class="v">{{clientRep}}</div>
    <div class="seal">署名<br>／押印</div></div>
  <div><div class="t">受注者</div>
    <div class="f">住所</div><div class="v">{{vendorAddress}}</div>
    <div class="f">{{#if vendorIsCorp}}会社名{{else}}氏名{{/if}}</div><div class="v">{{vendorName}}</div>
    <div class="f">代表者名</div><div class="v">{{#if vendorIsCorp}}{{vendorRep}}{{else}}（個人のため省略）{{/if}}</div>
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
   WHERE t.template_key = 'service_master';
  IF tpl_id IS NULL THEN
    INSERT INTO v3.document_templates (template_key, label, category, number_prefix, is_active)
    VALUES ('service_master', '業務委託基本契約書', base_category, 'SVC', true)
    RETURNING id INTO tpl_id;
  ELSE
    UPDATE v3.document_templates SET number_prefix = COALESCE(number_prefix, 'SVC'), is_active = true WHERE id = tpl_id;
  END IF;
  IF cur IS NOT DISTINCT FROM html THEN
    RAISE NOTICE '256: 業務委託基本契約書は登録済み（本文も同じ）。何もしません';
    RETURN;
  END IF;
  SELECT COALESCE(max(version_no), 0) + 1 INTO next_no
    FROM v3.document_template_versions WHERE template_id = tpl_id;
  INSERT INTO v3.document_template_versions (template_id, version_no, html_source, variables, comment, created_by)
  VALUES (tpl_id, next_no, html, vars, '256: 業務委託基本契約書', 'sql:256')
  RETURNING id INTO new_id;
  UPDATE v3.document_templates SET current_version_id = new_id WHERE id = tpl_id;
  RAISE NOTICE '256: 業務委託基本契約書を版 % として登録しました（版id %）', next_no, new_id;
END
$do$;

COMMIT;

-- 確認
SELECT t.template_key AS キー, t.label AS 名前, t.number_prefix AS 採番, t.is_active AS 有効,
       v.version_no AS 版, length(v.html_source) AS 本文の長さ,
       (strpos(v.html_source, '<!-- service_master r5 -->') > 0) AS 目印
  FROM v3.document_templates t
  LEFT JOIN v3.document_template_versions v ON v.id = t.current_version_id
 WHERE t.template_key = 'service_master';
