-- =====================================================================
-- 265 ライセンス契約書（海外翻訳出版。intl_license_master）r1 の登録
--
--   当社＝ライセンサー、海外の出版社＝ライセンシー（OUT）の翻訳出版の基本契約。英文正本＋和文参考訳を 1 通に持ち、
--   「出力する言語」で英文のみ／和文のみにもできる。ARC-LIC-2026-9002（v23）を下敷きに、取引に固有の値を項目に出した汎用版：
--   ・言語・国・通貨・印税率・最低保証部数・期間・源泉税率・仲裁機関・振込先は入力項目（国を選ぶと通貨・仲裁機関・源泉税率の既定が入る）
--   ・電子版／販売促進ツール／クラウドファンディング／既存契約の承継（第16条・別表1）はオン・オフ。許諾料の号の記号と項番号は詰める
--   ・項目はコード（apps/legalbridge-v3/src/server/documents/intl-license.ts）が持つ。この SQL は本文だけを運ぶ
--   ・発行すると基本契約（agreements, kind=master, OUT）と条件（v3.intl_license_terms）を記録する（266 の表）
--
--   本文は infra/v3/templates/intl_license_master.html（このファイルは infra/v3/tools/make-template-sql.mjs が組み立てる）。
--   何度流しても同じ（未登録なら登録、登録済みで本文が同じなら何もしない、本文が違えば新しい版）。
--
--   実行: Cloud SQL Studio にそのまま貼る／ローカルは
--         docker compose run --rm ops sql /v3/265_intl_license_templates.sql
--   止めるとき: UPDATE v3.document_templates SET is_active = false WHERE template_key = 'intl_license_master';
-- =====================================================================

BEGIN;

DO $do$
DECLARE
  html constant text := $tpl$<!-- intl_license_master r2 -->
<!--
  ライセンス契約書（海外翻訳出版。intl_license_master）r1。当社＝ライセンサー、海外の出版社＝ライセンシー（OUT）。
  ARC-LIC-2026-9002（v23）を下敷きに、取引に固有の値を項目に出した汎用版。英文正本と和文参考訳を 1 通に持ち、
  「出力する言語」で出し分ける（showEn / showJa）。差し込みは intlLicensePatch（apps/legalbridge-v3/src/server/documents/intl-license.ts）。
  オプション（電子版・販売促進ツール・クラウドファンディング）で条項を出し分け、許諾料の号の記号
  （fee.* / item.*）・存続条項・みなし承認の対象外の一覧・第12条の項番号はパッチが詰めて渡す。
  本番へは infra/v3/265 が運ぶ（infra/v3/tools/make-template-sql.mjs で本文から作る）。
-->
<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>License Agreement {{docNo}}</title>
<style>
  @page {
    size: A4 portrait;
    margin: 13mm 14mm 16mm;
    @bottom-left {
      content: "License Agreement {{docNo}}";
      font: 6.5pt Arial, "Noto Sans CJK JP", sans-serif; color: #777; vertical-align: top; padding-top: 3mm;
    }
    @bottom-right {
      content: counter(page) " / " counter(pages);
      font: 6.5pt Arial, "Noto Sans CJK JP", sans-serif; color: #777; vertical-align: top; padding-top: 3mm;
    }
  }
  * { box-sizing: border-box; }
  body { font-family: Arial, Helvetica, "Noto Sans CJK JP", "Noto Sans JP", sans-serif; font-size: 8.6pt; line-height: 1.5; color: #222; margin: 0; }
  .ja { font-family: "Noto Sans CJK JP", "Noto Sans JP", "Hiragino Sans", sans-serif; }
  .ja-start { break-before: page; page-break-before: always; }
  .meta { font-size: 8pt; color: #555; text-align: right; line-height: 1.5; }
  .meta b { font-family: monospace; font-weight: 600; color: #333; }
  h1 { font-size: 17pt; margin: 2px 0 2px; letter-spacing: .06em; text-align: center; }
  .sub { text-align: center; font-size: 9.5pt; color: #444; margin-bottom: 8px; }
  .lead { font-size: 7.8pt; color: #555; text-align: center; margin-bottom: 8px; }
  .box { background: #f3f3f3; padding: 8px 10px; margin-bottom: 12px; }
  .box .grid { display: grid; grid-template-columns: 50% 50%; row-gap: 1px; font-size: 8.4pt; }
  .box .lbl { font-weight: 700; color: #444; }
  .box .pre { margin-top: 6px; padding-top: 6px; border-top: 1px solid #ddd; color: #444; font-size: 8pt; text-align: justify; }
  h2 { break-after: avoid; font-size: 10.5pt; border-left: 4px solid #222; padding-left: 7px; margin: 14px 0 6px; }
  .kv { display: grid; grid-template-columns: 27% 73%; row-gap: 4px; margin: 0 0 4px 6px; }
  .kv .k { color: #555; font-weight: 700; }
  .kv .v { white-space: pre-line; }
  .chap { break-after: avoid; font-weight: 700; color: #555; font-size: 8.4pt; margin: 9px 0 2px; }
  .art { margin: 0 0 3px; text-align: justify; orphans: 3; widows: 3; }
  .art b { font-weight: 700; }
  .art .p { display: block; padding-left: 1.5em; text-indent: -1.5em; break-inside: avoid; margin-top: 2px; }
  .art .i { display: block; padding-left: 3.4em; text-indent: -1.9em; break-inside: avoid; margin-top: 1px; }
  .special { white-space: pre-wrap; }
  .sig { break-inside: avoid; display: grid; grid-template-columns: 1fr 1fr; border: 1px solid #ccc; margin-top: 6px; }
  .sig > div { padding: 8px 10px; position: relative; min-height: 46mm; }
  .sig > div + div { border-left: 1px solid #ccc; }
  .sig .t { font-weight: 700; margin-bottom: 4px; }
  .sig .f { font-size: 7.2pt; color: #666; margin-top: 4px; }
  .sig .v { width: 62%; white-space: pre-line; }
  .sig .seal { position: absolute; right: 12px; top: 30px; width: 64px; height: 64px; border: 1px solid #ccc; font-size: 7pt; color: #777; display: flex; align-items: center; justify-content: center; text-align: center; }
  .sched { break-before: page; page-break-before: always; }
  .sched-hd { font-size: 7.4pt; color: #777; text-align: right; letter-spacing: .04em; }
  table.t { width: 100%; border-collapse: collapse; font-size: 7.8pt; margin: 4px 0 6px; }
  table.t th, table.t td { border: 1px solid #bbb; padding: 3px 5px; vertical-align: top; text-align: left; }
  table.t th { background: #f0f0f0; font-weight: 700; }
  .note { font-size: 7.4pt; color: #555; white-space: pre-line; }
</style>
</head>
<body>

{{#if showEn}}
<section class="en">
<div class="meta">Date of Execution: {{#if signDateEn}}{{signDateEn}}{{else}}[●]{{/if}}<br>Document No.: <b>{{docNo}}</b></div>
<h1>LICENSE AGREEMENT</h1>
<div class="sub">{{langEn}}-Language Editions of {{categoryEn}}</div>

<div class="box">
  <div class="grid">
    <div class="lbl">Parties</div><div></div>
    <div>Licensor: {{lorNameEn}}</div><div>Licensee: {{leeNameEn}}</div>
  </div>
  <div class="pre">{{lorNameEn}}, a company incorporated under the laws of Japan ("Licensor"), and {{leeIntroEn}} ("Licensee") (each a "Party" and together the "Parties"), enter into this License Agreement (this "Agreement") on the terms below. Section 1 (Key Terms) forms part of this Agreement; in case of any inconsistency, Section 2 (Terms and Conditions) prevails.</div>
</div>

<h2>1. Key Terms</h2>
<div class="kv">
  <div class="k">Licensed Works</div><div class="v">Japanese-language publications added one by one by Work Addenda; no publication is licensed until its Work Addendum is executed (Articles 1 and 15)</div>
  <div class="k">License</div><div class="v">{{keyLicenseEn}}</div>
  <div class="k">Territory</div><div class="v">{{territoryEn}} (unless otherwise specified in a Work Addendum)</div>
  <div class="k">Translation Rights</div><div class="v">The {{langEn}}-language translation and Licensee's production data remain with Licensee; Licensor uses them after the license ends only with Licensee's consent and on agreed terms, including consideration (Article 5)</div>
  <div class="k">License Term</div><div class="v">{{termYearsWords}} years from the Addition Date of each Licensed Work; {{renewEn}} (Article 11)</div>
  <div class="k">License Fees</div><div class="v">{{feesKeyEn}}</div>
  {{#if crowdfunding}}<div class="k">Crowdfunding</div><div class="v">Prior written approval of each campaign; fulfillment, refund and record obligations; corrective action, suspension and termination (Articles 7.4, 8.2 to 8.5 and 12.6)</div>{{/if}}
  
  <div class="k">Reports and Payment</div><div class="v">{{reportCycleEn}} reports by {{reportDeadlineEn}}; payment within {{payDaysWords}} days after the report (Articles 6 and 7)</div>
  <div class="k">Payment Account</div><div class="v">{{#if bankEn}}{{bankEn}}{{else}}[●]{{/if}}
Paid in {{payCode}}{{#if convert}}, converted from {{currencyCode}} at the published rate on the last day of each Reporting Period (for the first print fee, the invoice date){{/if}}. All remittance and intermediary bank charges are borne by Licensee (Article 6.3)</div>
  <div class="k">Taxes</div><div class="v">{{#if withholdingZero}}No withholding tax, subject to the tax treaty between Japan and {{countryEn}} (Article 6.4){{else}}Withholding tax of {{countryEn}} only at the treaty rate (currently {{#if withholdingPct}}{{withholdingPct}}{{else}}[●]{{/if}}); official receipt within sixty (60) days (Article 6.4){{/if}}</div>
  <div class="k">Notices</div><div class="v">Licensor: {{#if lorContactEn}}{{lorContactEn}}{{else}}[●]{{/if}}{{#if lorCopyReports}}
  Reports and payment statements: with a copy to {{lorCopyReports}}{{/if}}{{#if lorCopyLegal}}
  Amendments and addition of works: with a copy to {{lorCopyLegal}}{{/if}}
Licensee: {{#if leeContact}}{{leeContact}}{{else}}[●]{{/if}}</div>
  <div class="k">Governing Law / Disputes</div><div class="v">Laws of Japan / {{#if disputeCross}}Arbitration in English before a sole arbitrator: {{arbShortEn}} if commenced by Licensor; JCAA (Tokyo) if commenced by Licensee{{/if}}{{#if disputeJcaa}}Arbitration in English before a sole arbitrator: JCAA (Tokyo){{/if}}{{#if disputeCourt}}Exclusive jurisdiction of the Tokyo District Court{{/if}}{{#if localCourt}}; Licensor may also sue for unpaid amounts in the courts of {{countryEn}}{{/if}} (Article 14)</div>
  <div class="k">Compliance / Data</div><div class="v">Anti-bribery, anti-social forces and sanctions (Article 17); APPI (Japan) and the data protection laws of {{countryEn}}, independent controllers (Article 18)</div>
  <div class="k">Assignment</div><div class="v">Prohibited without consent; Licensor may assign to affiliates (Article 19)</div>
  <div class="k">Language</div><div class="v">The English text prevails (Article 21.2)</div>
</div>

<h2>2. Terms and Conditions</h2>
<div class="chap">Chapter 1 General</div>
<p class="art"><b>Article 1 (Definitions)</b> In this Agreement, "Licensed Work" means each Japanese-language publication added under this Agreement by a Work Addendum, including all text, illustrations, graphics, layout and other elements contained in it.
<span class="p">2&nbsp;&nbsp;"Licensed Language" means {{langEn}}, unless otherwise specified for a particular Licensed Work in the relevant Work Addendum.</span>
<span class="p">3&nbsp;&nbsp;"Localized Edition" means the edition of a Licensed Work translated into the Licensed Language and produced by or for Licensee under this Agreement, in {{#if digital}}print or electronic form (as an e-book, including in PDF or any other electronic format){{else}}print form{{/if}}.</span>
<span class="p">4&nbsp;&nbsp;"Territory" means the territory specified in the relevant Work Addendum.</span>
<span class="p">5&nbsp;&nbsp;{{#if promo}}"Promotional Goods" means promotional materials and ancillary goods (such as posters, bookmarks and similar items) that relate to a Localized Edition.{{else}}[Reserved.]{{/if}}</span>
<span class="p">6&nbsp;&nbsp;"Retail Price" means, for each Localized Edition, the higher of (a) the retail price specified in the relevant Work Addendum and (b) the retail list price actually set by Licensee, in each case exclusive of value-added tax. Royalties are calculated on the Retail Price regardless of any discount, bundle or promotional price.</span>
<span class="p">7&nbsp;&nbsp;"Addition Date" means, for each Licensed Work, the date of the Work Addendum by which it is added (its ISSUED date).</span>
<span class="p">8&nbsp;&nbsp;"Effective Date" means the Date of Execution stated at the top of this Agreement.</span>
<span class="p">9&nbsp;&nbsp;"Work Addendum" means an addendum substantially in the form of Exhibit A, executed by both Parties. "Rights Holders" means the authors and other rights holders of the Licensed Works.</span>
<span class="p">10&nbsp;"Reporting Period" means {{reportPeriodEn}}.</span>
<span class="p">11&nbsp;A reference to "Article X.Y" means paragraph Y of Article X, and a reference to "Article X.Y(z)" means item (z) of that paragraph.</span></p>

<div class="chap">Chapter 2 License</div>
<p class="art"><b>Article 2 (Grant of License)</b> Subject to the terms of this Agreement, Licensor grants to Licensee, for each Licensed Work and during its License Term (Article 11), {{#if exclusive}}an exclusive (as to the Licensed Language){{else}}a non-exclusive{{/if}}, non-transferable license, without the right to sublicense, to translate the Licensed Work into the Licensed Language and to produce, publish and sell the Localized Edition in {{#if digital}}print and electronic form (as an e-book, including in PDF or any other electronic format){{else}}print form{{/if}} in the Territory{{#if promo}}, and, subject to Licensor's express approval under Article 3, to produce and sell Promotional Goods in the Territory{{/if}}.
<span class="p">2&nbsp;&nbsp;All rights not expressly granted to Licensee are reserved to Licensor and the Rights Holders, including rights in languages other than the Licensed Language,{{#unless digital}} electronic editions,{{/unless}} audiobooks and other audio adaptations, serialization or distribution of excerpts in periodicals or online, digital and video games, audio-visual works, merchandise{{#if promo}} other than approved Promotional Goods{{/if}}, and the use of the Licensed Works for the training of artificial intelligence.</span>
<span class="p">3&nbsp;&nbsp;Licensee may engage translators, designers, printers and other subcontractors to perform its obligations, provided that Licensee remains fully responsible for their acts and omissions and binds them to obligations no less protective of Licensor than those in this Agreement (including Article 5).</span>
<span class="p">4&nbsp;&nbsp;The license for each Licensed Work is a separate license. Expiry or termination of the license for one Licensed Work does not affect the license for any other Licensed Work, unless this Agreement as a whole is terminated.</span>
<span class="p">5&nbsp;&nbsp;The license under this Article 2 is a contractual license.{{#if exclusive}} "Exclusive" means only that Licensor shall not grant any third party a license to publish the Licensed Work in the Licensed Language in the Territory during its License Term.{{/if}} This Agreement does not create any publication right or other exclusive right that may be registered or asserted against third parties under the copyright, publishing or other laws of {{countryEn}}, and Licensee shall not establish or register any such right without a separate written agreement for the Licensed Work concerned.</span>{{#if territoryLimited}}
<span class="p">6&nbsp;&nbsp;Licensee shall not actively sell, market or distribute the Localized Edition outside the Territory, including by advertising or promotion directed at customers outside the Territory, by appointing distributors, agents or retailers outside the Territory, or by exporting or supplying copies to any person whom Licensee knows or has reason to believe will resell them outside the Territory. For electronic editions, Licensee shall limit the distribution territory to the Territory on each distribution platform that allows such a limit. However, sales made in response to unsolicited orders from customers outside the Territory through online stores operated by or for Licensee for customers in the Territory, or through a distribution platform that does not allow such a limit (passive sales), are not a breach of this paragraph, provided that Licensee does not actively promote those sales and reports them under Article 7.</span>{{/if}}</p>

<p class="art"><b>Article 3 (Localization and Approval)</b> Licensee may edit or adapt the content and expressions of a Licensed Work only to the extent necessary (a) to produce a natural translation in the Licensed Language and (b) to comply with the laws of the Territory. Any other change requires Licensor's prior written approval.
<span class="p">2&nbsp;&nbsp;Before printing or publishing each Localized Edition{{#if promo}} (and before producing any Promotional Goods){{/if}}, Licensee shall submit to Licensor a prototype (in digital or physical form) together with a written summary of all changes from the Japanese original.</span>
<span class="p">3&nbsp;&nbsp;Licensee shall not print, publish or sell any Localized Edition{{#if promo}} or Promotional Goods{{/if}} until Licensor has approved the submission in writing (e-mail being sufficient). Licensor shall use reasonable efforts to respond within thirty (30) days after receipt, and Licensee acknowledges that Licensor may need to consult the Rights Holders. If Licensor does not respond within that period, Licensee may send a written reminder; if Licensor does not respond within fifteen (15) days after receipt of the reminder, the submission is deemed approved. Deemed approval does not apply to {{exceptionsEn}}.</span>
<span class="p">4&nbsp;&nbsp;If, after approval, a modification becomes necessary to comply with the publication laws or regulations of the Territory (including any content rating, age classification or governmental review requirement), Licensee shall immediately notify Licensor in writing of the required modification, and Articles 3.2 and 3.3 shall apply to it.</span>
<span class="p">5&nbsp;&nbsp;Licensee is solely responsible for ensuring that each Localized Edition{{#if promo}}, the Promotional Goods{{/if}} and their sale comply with the laws of the Territory, and shall indemnify Licensor and the Rights Holders against any loss, damage or claim arising from any breach of this Article 3.</span>
<span class="p">6&nbsp;&nbsp;Upon publication of each Localized Edition, Licensee shall send Licensor {{freeCopiesWords}} copies free of charge.</span>
<span class="p">7&nbsp;&nbsp;If Licensee uses in a Localized Edition{{#if promo}} or Promotional Goods{{/if}} any illustration, translation, font, image or other material not supplied by Licensor ("Licensee Materials"), Licensee shall obtain all rights necessary for that use, shall notify Licensor in writing of any Licensee Materials (such as licensed fonts) that cannot be so licensed, and shall indemnify Licensor and the Rights Holders against any third-party claim concerning Licensee Materials.</span></p>

<p class="art"><b>Article 4 (Delivery of Materials)</b> Promptly after receipt of the First Print Fee for a Licensed Work, Licensor shall deliver to Licensee, by post, courier or electronic transfer at Licensor's cost, {{materialsEn}}, in each case to the extent available to Licensor.
<span class="p">2&nbsp;&nbsp;Licensee shall use the materials solely for the Localized Edition and, upon expiry or termination of the relevant license, shall return or destroy them at Licensor's instruction.</span>
<span class="p">3&nbsp;&nbsp;Licensee shall keep confidential the materials delivered under Article 4.1 and any unpublished manuscript, data or information of Licensor or the Rights Holders, disclose them only to its subcontractors and distribution platforms to the minimum extent necessary and under confidentiality obligations no less protective than this Article 4.3, and notify Licensor immediately of any unauthorized disclosure, leak or loss.</span></p>

<p class="art"><b>Article 5 (Rights in the Localized Edition)</b> Licensee shall perform the translation and localization at its own cost in consideration of the license granted under this Agreement, and no separate fee is payable by Licensor for that work.
<span class="p">2&nbsp;&nbsp;The copyright and all other rights in each Licensed Work, including its text, illustrations, graphics, layout and design, remain with Licensor and the Rights Holders. The copyright in the {{langEn}}-language translation of each Licensed Work, and the rights lawfully held by Licensee in the translation, editing and layout data created by or for Licensee (together, the "Licensee Rights"), remain with Licensee. The Licensee Rights do not include any right in the Licensed Work or in any element of it reproduced in the Localized Edition.</span>
<span class="p">3&nbsp;&nbsp;Licensee may exercise the Licensee Rights only within the scope of the license under this Agreement. After the expiry or termination of the license for a Licensed Work, Licensee shall not publish, distribute or otherwise exploit the Localized Edition or its translation in any form, except under Article 11.3 or a new license from Licensor.</span>
<span class="p">4&nbsp;&nbsp;Licensor shall not use, or permit any third party to use, the {{langEn}}-language translation or Licensee's production data without Licensee's consent, except for reviewing and approving the Localized Edition, keeping records, and introducing the Licensed Work and the Localized Edition (including by showing the cover and short excerpts) during the License Term.</span>
<span class="p">5&nbsp;&nbsp;If Licensor wishes to use, or to have a third party use, the {{langEn}}-language translation or Licensee's production data after the expiry or termination of the license for a Licensed Work, the Parties shall consult in good faith, and Licensee shall grant a license or assign the relevant rights on the terms agreed, including the consideration.</span>
<span class="p">6&nbsp;&nbsp;Licensee shall obtain from each translator, designer and other contributor to the Localized Edition the rights necessary to publish the Localized Edition under this Agreement and to grant a license or assignment under Article 5.5, and the consent of each such contributor to the use and modification of the Localized Edition under this Agreement. Licensee shall respect the moral rights of the authors of the Licensed Work and of each such contributor. Licensee shall provide a list of the contributors on request, and shall indemnify Licensor, the Rights Holders and their licensees against any claim by a contributor concerning the Localized Edition.</span>
<span class="p">7&nbsp;&nbsp;If Licensee registers copyright in any jurisdiction that has a copyright registration system, the registration shall be limited to the {{langEn}}-language translation and shall identify the Licensed Work as the original work. Licensee shall not register any right that restricts the rights of Licensor or the Rights Holders in the Licensed Work.</span></p>

<div class="chap">Chapter 3 License Fees and Reports</div>
<p class="art"><b>Article 6 (License Fees)</b> Licensee shall pay to Licensor the following license fees:
<span class="i">(a)&nbsp;Fee A (print): for each Licensed Work, (i) a fixed fee equal to Retail Price × Print Royalty Rate × Minimum Guarantee Copies, as set out in the relevant Work Addendum (the "First Print Fee"), payable in advance within {{firstFeeDaysWords}} days after the later of the Addition Date and the date on which both Parties complete the execution of the relevant Work Addendum; and (ii) a royalty equal to Retail Price × Print Royalty Rate × the number of copies of the print Localized Edition sold in excess of the Minimum Guarantee Copies, counted cumulatively from the first sale and regardless of whether those copies are from the first print run or any reprint. The First Print Fee is non-refundable and is not adjusted by the number of copies actually printed or sold.</span>
{{#if digital}}<span class="i">({{item.digital}})&nbsp;Fee {{fee.digital}} (electronic): Retail Price × Electronic Royalty Rate × the number of electronic copies sold.</span>{{/if}}
{{#if promo}}<span class="i">({{item.promo}})&nbsp;Fee {{fee.promo}} (Promotional Goods): for the initial production run, retail price of the Promotional Goods × {{promoInitial}} × the quantity produced; and for any additional production, retail price × {{promoAdditional}} × the quantity sold. Promotional Goods distributed free of charge or included in a set are valued at the retail price of the same or comparable goods, or at such value as Licensor approves. Fee {{fee.promo}} is calculated quarterly and paid within one (1) month after the end of each calendar quarter.</span>{{/if}}
{{#if crowdfunding}}<span class="i">({{item.cfContrib}})&nbsp;Fee {{fee.cfContrib}} (crowdfunding contributions): if Licensee raises funds for a Localized Edition by crowdfunding, {{cfRateWords}} of all funds contributed for purposes other than the purchase of Localized Editions{{#if promo}} or Promotional Goods{{/if}}, payable within one (1) month after the end of the campaign, in addition to Fees A to {{basicLast}}.</span>
<span class="i">({{item.cfNoPub}})&nbsp;Fee {{fee.cfNoPub}} (crowdfunding without publication): if Licensee runs a crowdfunding campaign within {{cfWindowWords}} year{{#if (gt cfWindowYears 1)}}s{{/if}} after the Addition Date and does not publish the Localized Edition within {{cfPublishWords}} months after the end of the campaign, {{cfRateWords}} of all funds raised in the campaign, less any Fee {{fee.cfContrib}} already paid for the same campaign, payable within one (1) month after the end of the month in which that period expires. Fee {{fee.cfNoPub}} does not limit Licensor's other rights and remedies.</span>{{/if}}
<span class="p">2&nbsp;&nbsp;{{#if digital}}Fees A and {{fee.digital}} are{{else}}Fee A (other than the First Print Fee) is{{/if}} calculated for each Reporting Period and paid within {{payDaysWords}} days after submission of the report under Article 7.1, and in any event no later than {{payDaysWords}} days after the report deadline.</span>
<span class="p">3&nbsp;&nbsp;Retail Prices and all amounts payable under this Agreement shall be calculated and reported in {{currencyEn}}, and shall be paid in {{payEn}} by bank transfer to the account set out in the Key Terms.{{#if convert}} Each amount due shall be converted from {{currencyCode}} into {{payCode}} at {{fxSourceEn}}{{#if crossViaJpy}} (calculated as a cross rate through Japanese Yen){{/if}} on the following date (or, if no such rate is published on that date, on the immediately preceding date on which it is published): (a) for fees reported under Article 7, the last day of the Reporting Period concerned; and (b) for any other amount, including the first print fee under Article 6.1(a), the date of Licensor's invoice. The {{payCode}} amount so determined, rounded to the nearest minor unit of {{payCode}}, is the amount payable, and no adjustment shall be made for any change in exchange rates after that date. Any withholding tax permitted under Article 6.4 shall be deducted from that {{payCode}} amount. All costs of conversion shall be borne by Licensee.{{/if}} All remittance and intermediary bank charges shall be borne by Licensee.</span>
{{#if withholdingZero}}<span class="p">4&nbsp;&nbsp;The license fees under this Agreement are exempt from withholding tax in {{countryEn}} under the income tax treaty in force between Japan and {{countryEn}}. Licensor shall provide a certificate of residence or other documents reasonably required to apply that exemption, and Licensee shall complete any procedure required to apply it before making the payment and shall make all payments without deduction. Any tax withheld due to Licensee's failure to follow the required procedures shall be borne by Licensee. Licensee shall notify Licensor in writing of the documents required to apply the exemption at least thirty (30) days before the first payment; any tax withheld because Licensor failed to provide those documents before the payment date shall be borne by Licensor, and Licensee shall cooperate in any claim for its refund. All amounts payable under this Agreement are exclusive of value-added tax, goods and services tax and any other indirect tax. Any such tax imposed in {{countryEn}} on those amounts (including under a reverse-charge mechanism) shall be borne by Licensee in addition to those amounts and shall not be deducted from them.</span>{{else}}<span class="p">4&nbsp;&nbsp;Licensee may deduct withholding tax of {{countryEn}} from payments only at the rate applicable under the income tax treaty in force between Japan and {{countryEn}} (currently {{withholdingWords}}, including any surtax or local tax imposed on it). Licensor shall provide a certificate of residence or other documents reasonably required to apply that rate, and Licensee shall complete any procedure required to apply that rate before making the payment. Licensee shall deliver to Licensor an official receipt or certificate of the tax withheld within sixty (60) days after each payment. Any tax withheld in excess of the treaty rate due to Licensee's failure to follow the required procedures shall be borne by Licensee. Licensee shall notify Licensor in writing of the documents required to apply the treaty rate at least thirty (30) days before the first payment; any tax withheld in excess of the treaty rate because Licensor failed to provide those documents before the payment date shall be borne by Licensor, and Licensee shall cooperate in any claim for its refund.{{#if hasOtherFees}} Before the first payment of {{otherFeesEn}}, the Parties shall consult in good faith on their tax treatment, and Licensee shall withhold tax on them only to the extent required by the laws of {{countryEn}}.{{/if}} All amounts payable under this Agreement are exclusive of value-added tax, goods and services tax and any other indirect tax. Any such tax imposed in {{countryEn}} on those amounts (including under a reverse-charge mechanism) shall be borne by Licensee in addition to those amounts and shall not be deducted from them.</span>{{/if}}
<span class="p">5&nbsp;&nbsp;Any amount not paid when due bears late interest at {{interestWords}} per annum from the due date until the date of actual payment.</span>
{{#if crowdfunding}}<span class="p">6&nbsp;&nbsp;For the purpose of Fee {{fee.cfContrib}}, the portion of a pledge attributable to the purchase of Localized Editions{{#if promo}} or Promotional Goods{{/if}} is their Retail Price{{#if promo}} (or the value under Article 6.1({{item.promo}})){{/if}}, and any amount exceeding that portion is a contribution subject to Fee {{fee.cfContrib}}.</span>{{/if}}</p>

<p class="art"><b>Article 7 (Reports, Records and Audit)</b> Within {{reportDeadlineWords}} month{{#if (gt reportDeadlineMonths 1)}}s{{/if}} after the end of each Reporting Period (that is, by {{reportDeadlineEn}}), whether or not any sales were made, Licensee shall submit to Licensor a written report for each Licensed Work showing: the number of copies printed, sold, returned, given away and held in inventory;{{#if digital}} electronic copies sold;{{/if}} the Retail Price;{{#if promo}} production and sales of Promotional Goods;{{/if}}{{#if crowdfunding}} funds raised by crowdfunding;{{/if}} the number of copies printed in each print run; the cumulative number of copies of the print Localized Edition sold and the number of those copies in excess of the Minimum Guarantee Copies under Article 6.1(a); and the calculation of the fees due{{#if convert}}, together with the exchange rate applied under Article 6.3 and the resulting fees due in {{payCode}}{{/if}}.
<span class="p">2&nbsp;&nbsp;Licensee shall keep complete and accurate books, records and original supporting documents relating to the report for at least three (3) years after the end of the Reporting Period concerned.</span>
<span class="p">3&nbsp;&nbsp;Licensor, or an accounting firm or other independent professional appointed by Licensor, may inspect and audit those books and records on fourteen (14) days' prior written notice during normal business hours, no more than once in any calendar year (except {{#if crowdfunding}}for an audit under Article 7.4 or {{/if}}for a follow-up audit after an audit that reveals an underpayment). Audit costs are borne by Licensor, unless the audit reveals an underpayment of more than {{auditWords}} for any period, in which case Licensee shall bear them. Licensee shall promptly pay any underpayment with interest under Article 6.5.</span>
{{#if crowdfunding}}<span class="p">4&nbsp;&nbsp;Licensee shall maintain complete and accurate records for each campaign under Article 8.3. Upon Licensor's written request, Licensee shall obtain and provide, by the reasonable deadline specified in the request, copies or system exports of (a) paid order records, (b) carrier records showing actual acceptance of each shipment, (c) delivery, non-delivery and return records, and (d) payment processor or platform records showing the date, amount and status of each refund. Licensee shall secure access to the relevant records held by its platform, fulfillment provider, carrier and payment processor, and the records shall enable order-by-order reconciliation using a consistent audit reference. Records may be provided in the form in which the platform or service provider keeps them in the ordinary course of business, and Licensee need not create records that do not exist, provided that it explains how the records provided show the matters in items (a) to (d). Licensee shall retain the records for at least three (3) years after final resolution of the orders, refunds and complaints for the campaign, subject to Article 18 and applicable law. Licensor may request production of records separately from an inspection under Article 7.3 and, if it has reasonable grounds to suspect a material delay, non-delivery or inaccurate fulfillment reporting, may conduct an audit on reasonable notice shorter than the period in Article 7.3. Licensee shall redact backers' direct identifiers from records provided to Licensor wherever practicable.</span>{{/if}}</p>

<div class="chap">Chapter 4 Publication</div>
{{#if crowdfunding}}
<p class="art"><b>Article 8 (Publication Obligations)</b> If Licensee does not run a crowdfunding campaign for a Licensed Work within {{cfWindowWords}} year{{#if (gt cfWindowYears 1)}}s{{/if}} after its Addition Date, Licensee shall publish the print Localized Edition within {{publishYearsWords}} years after the Addition Date.
<span class="p">2&nbsp;&nbsp;If Licensee runs a crowdfunding campaign within that period, Licensee shall publish the print Localized Edition and dispatch all paid rewards to backers within {{cfPublishWords}} months after the end of the campaign, or by any earlier deadline approved under Article 8.3. Any extension or relaunch of a campaign requires Licensor's prior written approval.</span>
<span class="p">3&nbsp;&nbsp;Before launching any crowdfunding campaign for a Localized Edition, Licensee shall obtain Licensor's express written approval of the campaign page and display materials, the campaign period, the Licensed Work concerned, the rewards, the shipment deadlines, and the cancellation, delay and refund terms. Licensor shall respond to a request for such approval within fifteen (15) business days in Japan after receiving all of those materials, and shall not unreasonably withhold or delay its approval. Once Licensor has approved a campaign, Licensee may submit a later campaign by identifying only its differences from the approved campaign. Material changes to those matters require Licensor's prior written approval, subject to any action required by applicable law (including the consumer protection and e-commerce laws of {{countryEn}}). Licensee shall identify itself on the campaign page as the party responsible for fulfillment, customer support and refunds. As an obligation owed to Licensor under this Agreement, Licensee shall dispatch all paid rewards by the approved deadlines using a verifiable shipping method, take reasonable steps to resolve failed deliveries, and issue refunds when required by applicable law or the campaign terms. Licensee remains responsible for these obligations when using a platform, carrier or other service provider, and bears all costs of notices, refunds and inquiries arising from any cancellation or delay.</span>
<span class="p">4&nbsp;&nbsp;Licensee shall notify Licensor promptly, and in any event within two (2) business days in {{countryEn}}, after becoming aware of any actual or reasonably anticipated material delay, material failure to deliver, or fulfillment-related complaint made directly to Licensor or a Rights Holder. Licensee shall promptly provide the number of affected orders, the cause and current status, and its proposed schedule for shipment, re-shipment or refund, and shall respond to affected backers and provide progress updates to Licensor until the matter is resolved.</span>
<span class="p">5&nbsp;&nbsp;If Licensor has reasonable grounds to believe that Licensee has breached Article 7.4, 8.3 or 8.4, it may issue a written corrective action notice specifying the measures required and reasonable deadlines for completion, including providing missing records, dispatching or re-shipping outstanding orders, submitting evidence of shipment, communicating with affected backers and processing refunds. A refund may be directed where required by applicable law or the campaign terms, or where fulfillment is no longer reasonably practicable and a refund is consistent with applicable law and the backer's rights. Licensee shall implement the required measures at its own cost, provide evidence of completion, and take any action required by applicable law within the statutory deadline. As between the Parties, Licensee remains solely responsible for fulfillment, refunds and customer communications.</span>
{{else}}
<p class="art"><b>Article 8 (Publication Obligations)</b> Licensee shall publish the print Localized Edition of each Licensed Work within {{publishYearsWords}} years after its Addition Date.
{{/if}}{{#if digital}}<span class="p">{{p8Digital}}&nbsp;&nbsp;Licensee shall make the electronic Localized Edition of each Licensed Work available for sale in the Territory within six (6) months after the publication of its print Localized Edition.</span>{{/if}}
<span class="p">{{p8Oop}}&nbsp;&nbsp;If, after publication, neither the print{{#if digital}} nor the electronic{{/if}} Localized Edition of a Licensed Work is available for purchase in the Territory through ordinary trade channels for twelve (12) consecutive months, Licensor may notify Licensee in writing. If Licensee does not make {{#if digital}}either edition{{else}}it{{/if}} available for purchase again within six (6) months after that notice, Licensor may terminate the license for that Licensed Work by written notice, and Article 12.4 shall apply.</span></p>

<p class="art"><b>Article 9 (Credits and Copyright Notices)</b> Each Localized Edition shall display the copyright notice set out in the relevant Work Addendum, and such author and publisher credits as Licensor reasonably requests.
<span class="p">2&nbsp;&nbsp;Licensee shall not use Licensor's trade names, trademarks or logos except as approved by Licensor for the Localized Edition.</span>{{#if digital}}
<span class="p">3&nbsp;&nbsp;For the electronic Localized Edition, Licensee shall also display the original title, the author(s) and Licensor as the original publisher on the product page and in the metadata on each distribution platform, to the extent the platform allows.</span>{{/if}}</p>

<div class="chap">Chapter 5 Term, Termination and Liability</div>
<p class="art"><b>Article 10 (Upstream Rights and Limitation of Liability)</b> If Licensor's rights in a Licensed Work from the Rights Holders terminate or become restricted, Licensor may, by written notice, terminate or restrict the license for that Licensed Work. In that case, (a) Licensee may sell its existing inventory of the print Localized Edition for {{sellOffWords}} months after the notice, but only to the extent Licensor confirms in writing that such sale is permitted under its rights from the Rights Holders, and (b) if the Localized Edition has not yet been published, Licensor shall refund the First Print Fee paid for that Licensed Work. This Article 10.1 states Licensee's sole remedy for such termination or restriction.
<span class="p">2&nbsp;&nbsp;Neither Party is liable for indirect, consequential or special damages or loss of profits. Licensor's total liability under this Agreement in respect of any Licensed Work shall not exceed the total amount received by Licensor from Licensee for that Licensed Work in the twelve (12) months preceding the event giving rise to the claim. This Article 10.2 does not limit Licensee's payment obligations, Licensee's indemnity under Article 3.5, liability for use of a Licensed Work outside the scope of the license, either Party's liability for breach of Article 4.3, {{#if territoryLimited}}2.6, {{/if}}17 or 18, or liability arising from the wilful misconduct or gross negligence of either Party.</span></p>

<p class="art"><b>Article 11 (Term)</b> This Agreement takes effect on the Effective Date and remains in force until the later of (a) the {{termOrdEn}} anniversary of the Effective Date and (b) the end of the last License Term of any Licensed Work (including the sell-off period under Article 11.3). This Agreement has no retroactive effect.
<span class="p">2&nbsp;&nbsp;The license for each Licensed Work runs for {{termYearsWords}} years from its Addition Date (the "License Term"){{#if renewal}}, and is automatically renewed for successive {{renewYearsText}} periods unless either Party gives the other written notice of non-renewal at least {{noticeMonthsWords}} months before the end of the then-current License Term{{/if}}.</span>
<span class="p">3&nbsp;&nbsp;Upon expiry of the License Term of a Licensed Work, {{#if digital}}(a) Licensee shall immediately cease all new sales and distribution of the electronic Localized Edition, and re-downloads by prior purchasers may continue only to the extent Licensor approves in writing, subject to the rights of the Rights Holders and the terms of the platforms concerned; and (b) {{/if}}Licensee may continue to sell its existing inventory of the approved print Localized Edition{{#if promo}} and related Promotional Goods{{/if}} for {{sellOffWords}} months, subject to Articles 6 and 7, but may not reprint or produce additional quantities. After that period, Licensee shall cease all sales.</span>
<span class="p">4&nbsp;&nbsp;Within thirty (30) days after the expiry or termination of the license for a Licensed Work for any reason, Licensee shall (a) return or destroy the materials under Article 4.2, and (b) submit a written report confirming that all sales and distribution have ceased (other than as permitted under Article 11.3) and that the materials have been returned or destroyed.</span></p>

<p class="art"><b>Article 12 (Termination)</b> If a Party fails to perform any obligation under this Agreement for reasons attributable to it and does not remedy the failure within thirty (30) days after written notice from the other Party, the other Party may terminate this Agreement as a whole or the license for the affected Licensed Work.
<span class="p">2&nbsp;&nbsp;Either Party may terminate this Agreement immediately by written notice if the other Party:</span>
<span class="i">(a)&nbsp;becomes subject to a provisional attachment, attachment, compulsory execution or auction;</span>
<span class="i">(b)&nbsp;becomes subject to, or files a petition for, bankruptcy, rehabilitation, reorganization, liquidation or similar proceedings;</span>
<span class="i">(c)&nbsp;becomes unable to pay its debts as they fall due or suspends payments (including by dishonoring a bill or check);</span>
<span class="i">(d)&nbsp;becomes subject to a disposition for delinquent taxes or public charges;</span>
<span class="i">(e)&nbsp;has its business license revoked or suspended by a supervisory authority; or</span>
<span class="i">(f)&nbsp;otherwise suffers a material deterioration of its credit such that performance of this Agreement is reasonably likely to become difficult.</span>
<span class="p">3&nbsp;&nbsp;Without limiting Article 12.1, if Licensee fails to pay any amount when due and does not pay it within thirty (30) days after written notice, or fails to publish a Localized Edition within the period required by Article 8, Licensor may terminate this Agreement as a whole or the license for the affected Licensed Work by written notice. Licensor is not liable for any loss suffered by Licensee or any third party as a result of such termination.</span>
<span class="p">4&nbsp;&nbsp;Upon termination: (a) all rights granted for the terminated Licensed Works revert to Licensor and Licensee shall immediately cease all production and sale, and Article 11.3 does not apply where Licensor terminates for Licensee's breach; (b) all amounts accrued become immediately due; (c) the First Print Fee is not refundable except under Article 10.1; and (d) Article 11.4 applies. Subject to the rights of the Rights Holders and applicable law, Licensor may expressly authorize in writing the limited production, shipment or use of licensed materials necessary to fulfill orders paid for before termination, on the conditions stated in that authorization.</span>
<span class="p">5&nbsp;&nbsp;Termination does not affect any right to claim damages. {{survivalEn}} survive expiry or termination.{{#if crowdfunding}} Articles 7.4 and 8.3 to 8.5 survive to the extent necessary to complete outstanding fulfillment, refunds and complaint handling and to perform the related record retention and audit obligations, and Licensee shall continue to process required refunds and respond to affected backers after termination.{{/if}}</span>
{{#if crowdfunding}}<span class="p">6&nbsp;&nbsp;Suspension and termination for fulfillment breach:</span>
<span class="i">(a)&nbsp;If Licensor has reasonable grounds to believe that continued solicitation or acceptance of new orders would cause further material non-fulfillment or materially harm the reputation or goodwill of Licensor, a Rights Holder or the affected Licensed Work, Licensor may, by written notice, direct Licensee to suspend new solicitations, acceptance of new orders and related promotional use for the affected Licensed Work to the extent reasonably necessary. Licensee shall continue to carry out the required corrective measures and customer communications.</span>
<span class="i">(b)&nbsp;For a material breach of Article 7.4, 8.3, 8.4 or 8.5, including a material failure to provide the required records, Licensor may terminate the license for the affected Licensed Work by written notice if Licensee fails to cure the breach within the period specified in the corrective action notice, which applies in place of the cure period in Article 12.1.</span>
<span class="i">(c)&nbsp;Licensor may terminate the license for the affected Licensed Work with immediate effect by written notice if Licensee clearly refuses to fulfill outstanding orders or make required refunds, intentionally falsifies material fulfillment or refund records, or commits an irremediable material breach of Article 7.4, 8.3, 8.4 or 8.5 that causes objectively demonstrable, serious harm to the reputation or goodwill of Licensor, a Rights Holder or the affected Licensed Work.</span>
<span class="i">(d)&nbsp;In the circumstances described in item (b) or (c), Licensor may terminate this Agreement as a whole if the nature, extent or recurrence of the breach makes continued performance of the Agreement as a whole unreasonable.</span>{{/if}}
<span class="p">{{p12Suspend}}&nbsp;&nbsp;Licensor may, by written notice and without waiting for any cure period, direct Licensee to suspend the {{#if crowdfunding}}solicitation, {{/if}}sale and distribution of an affected Licensed Work if (a) a Rights Holder requests the suspension, (b) Licensor has reasonable grounds to believe that an unauthorized disclosure or material leak under Article 4.3 has occurred, or (c) Licensor has reasonable grounds to believe that the Localized Edition infringes the rights of a third party or applicable law. Licensee shall comply immediately. Licensor shall lift the suspension in writing once the cause is resolved; if the cause under item (a) is not resolved within ninety (90) days, either Party may terminate the license for that Licensed Work by written notice, and Article 10.1 applies.</span></p>

<p class="art"><b>Article 13 (Damages)</b> Subject to Article 10, a Party that breaches this Agreement shall compensate the other Party for damages caused by the breach, including reasonable attorneys' fees and other costs incurred in pursuing the claim.</p>

<div class="chap">Chapter 6 Governing Law and Dispute Resolution</div>
<p class="art"><b>Article 14 (Governing Law and Dispute Resolution)</b> This Agreement is governed by and construed in accordance with the laws of Japan.
<span class="p">2&nbsp;&nbsp;The Parties shall first seek to resolve any dispute arising out of or in connection with this Agreement by amicable negotiation. If the dispute is not resolved within thirty (30) days after a Party gives written notice of the dispute, either Party may {{#if disputeCourt}}bring it before the court under Article 14.3{{else}}refer it to arbitration under Article 14.3{{/if}}.</span>
{{#if disputeCourt}}
<span class="p">3&nbsp;&nbsp;The Tokyo District Court shall have exclusive jurisdiction of first instance over any dispute arising out of or in connection with this Agreement.</span>
<span class="p">4&nbsp;&nbsp;Nothing in this Article 14 prevents either Party from seeking injunctive or other interim relief from any court of competent jurisdiction.</span>
<span class="p">5&nbsp;&nbsp;During any dispute, negotiation or proceedings, the Parties shall continue to perform their obligations under this Agreement other than those in dispute.</span>
{{else}}
{{#if disputeCross}}<span class="p">3&nbsp;&nbsp;Any dispute arising out of or in connection with this Agreement shall be finally settled by arbitration as follows:</span>
<span class="i">(a)&nbsp;if the arbitration is commenced by Licensor, it shall be administered by {{arbEn}}, with the seat of arbitration in {{arbSeatEn}};</span>
<span class="i">(b)&nbsp;if the arbitration is commenced by Licensee, it shall be administered by the Japan Commercial Arbitration Association under its Commercial Arbitration Rules, with the seat of arbitration in Tokyo, Japan; and</span>
<span class="i">(c)&nbsp;if both Parties commence arbitration concerning the same or related disputes, the arbitration first commenced (determined by the date on which the institution receives the request for arbitration) shall proceed, the other shall be withdrawn, and all claims and counterclaims shall be brought in the arbitration first commenced.</span>{{/if}}
{{#if disputeJcaa}}<span class="p">3&nbsp;&nbsp;Any dispute arising out of or in connection with this Agreement shall be finally settled by arbitration administered by the Japan Commercial Arbitration Association under its Commercial Arbitration Rules, with the seat of arbitration in Tokyo, Japan.</span>{{/if}}
<span class="p">4&nbsp;&nbsp;The arbitral tribunal shall consist of a sole arbitrator. The arbitration shall be conducted in English. Expedited procedures under the applicable rules shall apply to the extent available, and hearings may be held by video conference.</span>
<span class="p">5&nbsp;&nbsp;The arbitral award is final and binding on both Parties, and judgment on the award may be entered in any court having jurisdiction.</span>
<span class="p">6&nbsp;&nbsp;The arbitral tribunal may allocate the costs of the arbitration, including the Parties' reasonable attorneys' fees, as it considers appropriate.</span>
<span class="p">7&nbsp;&nbsp;Nothing in this Article 14 prevents either Party from seeking injunctive or other interim relief from any court of competent jurisdiction.</span>
<span class="p">8&nbsp;&nbsp;During any dispute, negotiation or arbitration, the Parties shall continue to perform their obligations under this Agreement other than those in dispute.</span>{{#if localCourt}}
<span class="p">9&nbsp;&nbsp;Notwithstanding Article 14.3, for any claim for payment of amounts due to Licensor under this Agreement (including license fees, interest and costs of collection), Licensor may, at its sole option, bring proceedings in the competent courts of {{countryEn}} at the place where Licensee has its principal place of business{{#if leeIndividual}} or residence{{/if}}, instead of commencing arbitration. Licensee irrevocably submits to the jurisdiction of those courts for that purpose and shall not object to those proceedings on the basis of the arbitration agreement in Article 14.3 or on the ground of inconvenient forum. Any other dispute, including any counterclaim by Licensee other than a defence of payment or set-off, remains subject to Article 14.3.</span>{{/if}}
{{/if}}</p>

<div class="chap">Chapter 7 Addition of Licensed Works and Prior Dealings</div>
<p class="art"><b>Article 15 (Addition of Licensed Works)</b> No publication is a Licensed Work as of the Effective Date. Any publication becomes a Licensed Work only when the Parties execute a Work Addendum for it, and all terms of this Agreement apply to it from its Addition Date. No license is granted under this Agreement for any publication until then.
<span class="p">2&nbsp;&nbsp;A Work Addendum is required for each publication to be licensed, including any supplement or other publication of the same series as a Licensed Work. The Parties shall decide the publications to be added, and the timing of each addition, by consultation in light of Licensee's publication plans. A Work Addendum may cover one or more publications, in which case each publication is a separate Licensed Work.</span>
<span class="p">3&nbsp;&nbsp;Licensor is not obliged to add any publication. Each addition is subject to Licensor's confirmation of the rights of the Rights Holders.</span>
<span class="p">4&nbsp;&nbsp;Special terms set out in a Work Addendum apply only to the Licensed Work concerned and prevail over this Agreement to the extent of any inconsistency.</span>
<span class="p">5&nbsp;&nbsp;Any offer sheet, list of titles or other document exchanged between the Parties before or after the Effective Date is for reference only and does not oblige either Party to execute a Work Addendum.</span>
<span class="p">6&nbsp;&nbsp;Each Work Addendum shall be executed by electronic signature through an electronic contract service designated or approved by Licensor. A Work Addendum may be executed by exchange of signed PDF copies only if Licensor approves that method in writing for the Work Addendum concerned.</span></p>

<p class="art"><b>Article 16 (Prior Dealings)</b> Any offer sheets, draft agreements and other documents and communications exchanged between the Parties before the Effective Date concerning {{langEn}}-language editions of publications of Licensor{{#if priorDealingsEn}}, {{priorDealingsEn}},{{/if}} are superseded by this Agreement. None of those documents or communications formed a license or any other agreement concerning those publications, and those documents have no effect.
<span class="p">2&nbsp;&nbsp;Neither Party has any claim against the other for damages arising from the delay in, or failure of, the execution of an agreement concerning those publications before the Effective Date. This Article 16.2 does not waive any right concerning (a) any activity in breach of Article 16.3 or (b) any third-party claim.</span>
<span class="p">3&nbsp;&nbsp;Licensee represents and warrants that, before the Effective Date, it has not published, sold, distributed or offered{{#if crowdfunding}} (including by crowdfunding){{/if}} any Localized Edition{{#if promo}} or Promotional Goods{{/if}}, or otherwise used any publication of Licensor in the Licensed Language. Licensor reserves all rights concerning any such activity. Any translation or other localization work performed before the Effective Date is subject to Articles 3 and 5.</span>
</p>

<div class="chap">Chapter 8 Compliance, Assignment and General Provisions</div>
<p class="art"><b>Article 17 (Compliance)</b> Each Party shall comply with all laws and regulations applicable to its performance of this Agreement, including anti-bribery and anti-corruption laws, export control and economic sanctions laws, and the copyright, publication and consumer protection laws of the Territory.
<span class="p">2&nbsp;&nbsp;Neither Party shall, directly or indirectly, offer, promise, give, request or accept any bribe, kickback or other improper advantage to or from any public official or other person in connection with this Agreement.</span>
<span class="p">3&nbsp;&nbsp;Each Party represents and warrants that neither it nor any of its officers, directors or substantial shareholders is, or is controlled by, an organized crime group, a member or associate of such a group, or any other anti-social force, and that it will not make any violent, fraudulent or otherwise unreasonable demand on the other Party, either directly or through a third party.</span>
<span class="p">4&nbsp;&nbsp;Each Party represents and warrants that it is not, and is not owned or controlled by, a person subject to economic sanctions imposed by {{sanctionsEn}}. Licensee shall not sell or supply any Localized Edition{{#if promo}} or Promotional Goods{{/if}} to any such person or in breach of such sanctions. If Licensee becomes aware that any of its customers, distributors, platforms, subcontractors or other business partners involved in the performance of this Agreement has become subject to such sanctions, Licensee shall immediately cease dealings with that person in connection with this Agreement and notify Licensor in writing.</span>
<span class="p">5&nbsp;&nbsp;If a Party breaches this Article 17, the other Party may terminate this Agreement immediately by written notice without any liability, and the breaching Party shall indemnify the other Party against any loss arising from the breach.</span></p>

<p class="art"><b>Article 18 (Data Protection)</b> Each Party shall comply with all data protection laws applicable to it, including the Act on the Protection of Personal Information of Japan and {{countryDataLawEn}}, in handling any personal information obtained in connection with this Agreement (including contact details of the other Party's personnel and information concerning authors, translators and other contributors).
<span class="p">2&nbsp;&nbsp;Each Party handles personal information as an independent controller and is responsible for its own handling. Personal information of Licensee's customers,{{#if crowdfunding}} crowdfunding backers{{/if}} and other purchasers is handled by Licensee under its own responsibility, and Licensee shall not provide it to Licensor. Reports under Article 7 shall contain only aggregated data and no personal information. Where an audit under Article 7.3{{#if crowdfunding}} or 7.4{{/if}} requires access to unredacted personal information, the records shall in principle be inspected in {{countryEn}} by an independent auditor appointed by Licensor, and only anonymized results shall be shared with Licensor, unless the requirements under applicable law for overseas transfer (including access from outside {{countryEn}}) are satisfied.</span>
<span class="p">3&nbsp;&nbsp;Each Party shall use personal information received from the other Party only for the purpose of performing this Agreement, shall take appropriate technical and organizational security measures to protect it, and shall make any notifications and obtain any consents required by applicable law for its cross-border transfer.</span>
<span class="p">4&nbsp;&nbsp;If a Party becomes aware of any leak, loss or unauthorized access affecting personal information received from the other Party, it shall notify the other Party without undue delay (and, where practicable, within seventy-two (72) hours), take appropriate remedial measures and cooperate with the other Party in any notification to authorities or data subjects required by law.</span>
<span class="p">5&nbsp;&nbsp;Upon expiry or termination of this Agreement, each Party shall delete or return the personal information received from the other Party, unless its retention is required by law.</span></p>

<p class="art"><b>Article 19 (Prohibition of Assignment)</b> Neither Party shall assign, transfer, pledge or otherwise dispose of this Agreement, its position under this Agreement, or any of its rights or obligations under this Agreement, in whole or in part, without the prior written consent of the other Party.
<span class="p">2&nbsp;&nbsp;Notwithstanding Article 19.1, Licensor may assign this Agreement to any of its affiliates or to a successor to the business concerning the Licensed Works upon written notice to Licensee.</span>
<span class="p">3&nbsp;&nbsp;Licensee shall notify Licensor in advance in writing of any merger, company split, transfer of its publishing business, transfer of a majority of its shares or voting rights, or other change of the person controlling Licensee. In such case, Licensor may terminate this Agreement by written notice within sixty (60) days after receipt of the notice or after becoming aware of the event.{{#if leeIndividual}} As Licensee is an individual, this Agreement and Licensee's position under it do not pass to Licensee's heirs or to any transferee of its business without Licensor's prior written consent, and Licensor may terminate this Agreement by written notice upon Licensee's death or incapacity.{{/if}}</span>
<span class="p">4&nbsp;&nbsp;Any assignment or other disposal in breach of this Article 19 is void.</span></p>

<p class="art"><b>Article 20 (Entire Agreement)</b> This Agreement, including the Key Terms,{{#if hasSpecial}} the Special Terms,{{/if}} Exhibit A and any Work Addenda, constitutes the entire agreement between the Parties on its subject matter, and supersedes all prior offer sheets, drafts, agreements, representations and understandings, whether written or oral, on that subject matter.
<span class="p">2&nbsp;&nbsp;Each Party acknowledges that it has not relied on any statement, representation or promise not expressly set out in this Agreement.</span>
<span class="p">3&nbsp;&nbsp;In case of any inconsistency, the special terms of a Work Addendum (as to the Licensed Work concerned),{{#if hasSpecial}} the Special Terms,{{/if}} Section 2 (Terms and Conditions), the other terms of the Work Addendum and the Key Terms prevail in that order.</span></p>

<p class="art"><b>Article 21 (General Provisions)</b> Notices. Notices under this Agreement shall be in writing and sent by e-mail, courier or registered mail to the contacts set out in the Key Terms (or as updated by notice).{{#if lorCopyReports}} Each report under Article 7.1 and each payment statement shall be sent to Licensor's contact with a copy to {{lorCopyReports}}{{#if lorCopyLegal}}, and{{else}}.{{/if}}{{/if}}{{#if lorCopyLegal}}{{#unless lorCopyReports}} Each{{else}} each{{/unless}} proposal or notice concerning an amendment of this Agreement or the addition of a Licensed Work (including a draft Work Addendum) shall be sent to Licensor's contact with a copy to {{lorCopyLegal}}.{{/if}}{{#if lorCopyReports}} A failure to send a copy does not affect the validity of the notice, but the sender shall send the copy promptly upon request.{{else}}{{#if lorCopyLegal}} A failure to send a copy does not affect the validity of the notice, but the sender shall send the copy promptly upon request.{{/if}}{{/if}} Each Party shall respond in good faith to the other Party's written communications within fifteen (15) days where practicable.
<span class="p">2&nbsp;&nbsp;Language. This Agreement is executed in English. The English text prevails, and any translation is for reference only.</span>
<span class="p">3&nbsp;&nbsp;Amendment. This Agreement may be amended only in writing signed by both Parties. Electronic signatures are valid for that purpose.</span>
<span class="p">4&nbsp;&nbsp;Severability; Waiver. If any provision is held invalid, the remaining provisions remain in force. No failure or delay in exercising any right operates as a waiver of it.</span>
<span class="p">5&nbsp;&nbsp;Relationship of the Parties. Nothing in this Agreement creates a partnership, joint venture or agency between the Parties.</span>
<span class="p">6&nbsp;&nbsp;Counterparts; Electronic Execution. This Agreement may be executed electronically (including through an electronic contract service) or in counterparts, each of which is an original and together form one instrument.</span>
<span class="p">7&nbsp;&nbsp;Force Majeure. Neither Party is liable for any delay or failure to perform its obligations under this Agreement, other than obligations to pay money, to the extent caused by events beyond its reasonable control, including natural disasters, war, terrorism, riots, epidemics, governmental actions, and the suspension or failure of distribution platforms or carriers not attributable to that Party (each a "Force Majeure Event"), provided that the affected Party promptly notifies the other Party in writing and uses reasonable efforts to mitigate its effects. The time for performance (including the periods in Article 8) is extended by the duration of the Force Majeure Event. If a Force Majeure Event continues for more than ninety (90) days, either Party may terminate the license for each affected Licensed Work by written notice, and Article 12.4 applies.</span></p>

{{#if hasSpecial}}
<h2>3. Special Terms</h2>
<div class="special">{{#if specialEn}}{{specialEn}}{{else}}{{specialJa}}{{/if}}</div>
{{/if}}

<h2>{{#if hasSpecial}}4{{else}}3{{/if}}. Execution</h2>
<p class="art">In witness whereof, the Parties have executed this Agreement by creating an electronic record of it, to which each Party applies its electronic signature and retains. If this Agreement is executed in paper form, two originals shall be made, signed or sealed by both Parties, and each Party shall retain one.</p>
<div class="sig">
  <div>
    <div class="t">Licensor</div>
    <div class="f">Address</div><div class="v">{{lorAddrEn}}</div>
    <div class="f">Company</div><div class="v">{{lorNameEn}}</div>
    <div class="f">Representative</div><div class="v">{{lorRepEn}}</div>
    <div class="seal">Signature<br>/ Seal</div>
  </div>
  <div>
    <div class="t">Licensee</div>
    <div class="f">Address</div><div class="v">{{leeAddr}}</div>
    {{#if leeIndividual}}{{#if leeTrade}}<div class="f">Trade Name</div><div class="v">{{leeTrade}}</div>{{/if}}
    <div class="f">Name (Sole Proprietor)</div><div class="v">{{leeName}}</div>
    {{else}}<div class="f">Company</div><div class="v">{{leeName}}</div>
    <div class="f">Representative</div><div class="v">{{leeRep}}</div>{{/if}}
    <div class="seal">Signature<br>/ Seal</div>
  </div>
</div>


</section>
{{/if}}

{{#if showJa}}
<section class="ja{{#if showEn}} ja-start{{/if}}">
<div class="meta">締結日：{{#if signDateJa}}{{signDateJa}}{{else}}[●]{{/if}}<br>書面番号：<b>{{docNo}}</b></div>
<h1>ライセンス契約書{{#if showEn}}（参考訳）{{/if}}</h1>
<div class="sub">{{categoryJa}}の{{langJa}}版に関する契約</div>
{{#if showEn}}<div class="lead">本書は英文契約書（正文）の参考訳です。英文と本書の間に相違がある場合は、英文が優先します（第 21 条第 2 項）。</div>{{/if}}

<div class="box">
  <div class="grid">
    <div class="lbl">当事者</div><div></div>
    <div>ライセンサー：{{lorNameJa}}</div><div>ライセンシー：{{leeNameJa}}</div>
  </div>
  <div class="pre">日本法に基づき設立された{{lorNameJa}}（以下「ライセンサー」という。）と、{{leeIntroJa}}（以下「ライセンシー」といい、ライセンサーと併せて「両当事者」、個別に「当事者」という。）は、以下のとおりライセンス契約（以下「本契約」という。）を締結する。第 1 部（基本条件）は本契約の一部を構成し、第 2 部（契約条項）と齟齬がある場合は第 2 部が優先する。</div>
</div>

<h2>1. 基本条件</h2>
<div class="kv">
  <div class="k">許諾作品</div><div class="v">本契約に基づき作品追加覚書により順次追加される日本語出版物。出版物は、作品追加覚書を締結するまで許諾されない（第 1 条・第 15 条）</div>
  <div class="k">許諾内容</div><div class="v">{{keyLicenseJa}}</div>
  <div class="k">許諾地域</div><div class="v">{{territoryJa}}（作品追加覚書に別段の定めがある場合はその定めによる）</div>
  <div class="k">翻訳の権利</div><div class="v">{{langJa}}翻訳文及びライセンシーの制作データの権利はライセンシーに留保。許諾終了後のライセンサーによる利用は、ライセンシーの同意と、対価を含む合意した条件による（第 5 条）</div>
  <div class="k">許諾期間</div><div class="v">各許諾作品の追加日から {{termYears}} 年間。{{renewJa}}（第 11 条）</div>
  <div class="k">許諾料</div><div class="v">{{feesKeyJa}}</div>
  {{#if crowdfunding}}<div class="k">クラウドファンディング</div><div class="v">募集ごとの事前書面承認、発送・返金・記録の義務、是正指示・停止・解除（第 7 条第 4 項、第 8 条第 2 項〜第 5 項、第 12 条第 6 項）</div>{{/if}}
  
  <div class="k">報告・支払</div><div class="v">{{reportCycleJa}}報告（{{reportDeadlineJa}}まで）。報告後 {{payDays}} 日以内に支払（第 6 条・第 7 条）</div>
  <div class="k">振込先</div><div class="v">{{#if bankJa}}{{bankJa}}{{else}}[●]{{/if}}
{{payCode}} で支払{{#if convert}}（{{currencyCode}} から、報告期間の末日（初刷定額は請求日）の公表レートで換算）{{/if}}。送金手数料及び中継銀行手数料はライセンシー負担（第 6 条第 3 項）</div>
  <div class="k">税金</div><div class="v">{{#if withholdingZero}}日本と{{countryJa}}との間の租税条約により源泉税なし（第 6 条第 4 項）{{else}}{{countryJa}}の源泉税は租税条約上の税率（現行 {{#if withholdingPct}}{{withholdingPct}}{{else}}[●]{{/if}}）に限り控除可。各支払後 60 日以内に納税証明を交付（第 6 条第 4 項）{{/if}}</div>
  <div class="k">通知先</div><div class="v">ライセンサー：{{#if lorContactJa}}{{lorContactJa}}{{else}}[●]{{/if}}{{#if lorCopyReports}}
  報告書・支払明細の送付：{{lorCopyReports}} に写し{{/if}}{{#if lorCopyLegal}}
  契約の変更・作品追加に関する連絡：{{lorCopyLegal}} に写し{{/if}}
ライセンシー：{{#if leeContact}}{{leeContact}}{{else}}[●]{{/if}}</div>
  <div class="k">準拠法・紛争解決</div><div class="v">日本法 ／ {{#if disputeCross}}英語・単独仲裁人による仲裁。ライセンサーが申し立てる場合は {{arbShortJa}}、ライセンシーが申し立てる場合は JCAA（東京）{{/if}}{{#if disputeJcaa}}英語・単独仲裁人による仲裁。JCAA（東京）{{/if}}{{#if disputeCourt}}東京地方裁判所の専属的合意管轄{{/if}}{{#if localCourt}}。未払金の請求はライセンサーの選択で{{countryJa}}の裁判所にも提起可{{/if}}（第 14 条）</div>
  <div class="k">コンプライアンス・個人情報</div><div class="v">贈収賄防止・反社会的勢力排除・経済制裁（第 17 条）／日本の個人情報保護法及び{{countryDataLawJa}}、各自が独立した管理者（第 18 条）</div>
  <div class="k">譲渡</div><div class="v">同意なき譲渡は禁止。ライセンサーは関連会社へ譲渡可（第 19 条）</div>
  <div class="k">言語</div><div class="v">英文が優先（第 21 条第 2 項）</div>
</div>

<h2>2. 契約条項</h2>
<div class="chap">第 1 章　総則</div>
<p class="art"><b>第 1 条（定義）</b> 本契約において「許諾作品」とは、本契約に基づき作品追加覚書により追加された日本語出版物をいい、そこに含まれる本文、イラスト、図版、レイアウトその他一切の要素を含む。
<span class="p">2&nbsp;&nbsp;「許諾言語」とは、該当する作品追加覚書で特定の許諾作品について別段の定めがない限り、{{langJa}}をいう。</span>
<span class="p">3&nbsp;&nbsp;「ローカライズ版」とは、本契約に基づきライセンシーにより又はライセンシーのために制作された、許諾作品の許諾言語への翻訳版（{{#if digital}}紙版及び電子版（PDF その他の電子的形式による電子書籍を含む。）{{else}}紙版{{/if}}）をいう。</span>
<span class="p">4&nbsp;&nbsp;「許諾地域」とは、該当する作品追加覚書に定める地域をいう。</span>
<span class="p">5&nbsp;&nbsp;{{#if promo}}「販売促進ツール」とは、ローカライズ版に関連する販促物及び付随商品（ポスター、栞その他これらに類するものを含む。）をいう。{{else}}［欠番］{{/if}}</span>
<span class="p">6&nbsp;&nbsp;「販売定価」とは、各ローカライズ版について、(a)該当する作品追加覚書に定める販売価格と、(b)ライセンシーが実際に設定した小売定価のうち、いずれか高い方（いずれも付加価値税抜）をいう。許諾料は、値引き、セット販売又は販促価格にかかわらず、販売定価に基づき計算する。</span>
<span class="p">7&nbsp;&nbsp;「追加日」とは、各許諾作品について、当該許諾作品を追加する作品追加覚書の日付（発行日）をいい。</span>
<span class="p">8&nbsp;&nbsp;「効力発生日」とは、本契約冒頭に記載する締結日をいう。</span>
<span class="p">9&nbsp;&nbsp;「作品追加覚書」とは、別紙 A の書式に実質的に従い両当事者が締結する覚書をいう。「権利者」とは、許諾作品の著者その他の権利者をいう。</span>
<span class="p">10&nbsp;「報告期間」とは、{{reportPeriodJa}}をいう。</span>
<span class="p">11&nbsp;英文において「Article X.Y」とは第 X 条第 Y 項を、「Article X.Y(z)」とは同項(z)号をいう（本書では「第 X 条第 Y 項」と表記する。）。</span></p>

<div class="chap">第 2 章　許諾</div>
<p class="art"><b>第 2 条（許諾）</b> ライセンサーは、本契約の条件に従い、ライセンシーに対し、各許諾作品について、その許諾期間（第 11 条）中、許諾地域において、許諾作品を許諾言語に翻訳し、ローカライズ版を{{#if digital}}紙版及び電子版（PDF その他の電子的形式による電子書籍を含む。）{{else}}紙版{{/if}}で制作、出版及び販売すること{{#if promo}}、並びに第 3 条に基づくライセンサーの明示の承認を条件として販売促進ツールを制作及び販売すること{{/if}}について、{{#if exclusive}}許諾言語に関して独占的で{{else}}非独占的で{{/if}}、譲渡不能かつ再許諾権のない利用を許諾する。
<span class="p">2&nbsp;&nbsp;ライセンシーに明示的に許諾されていない一切の権利（許諾言語以外の言語、{{#unless digital}}電子版、{{/unless}}オーディオブックその他の音声化、雑誌又はウェブ上での連載又は抜粋の配信、デジタルゲーム・ビデオゲーム、映像作品、{{#if promo}}承認された販売促進ツール以外の{{/if}}商品、並びに人工知能の学習のための許諾作品の利用に関する権利を含む。）は、ライセンサー及び権利者に留保される。</span>
<span class="p">3&nbsp;&nbsp;ライセンシーは、その義務の履行のために翻訳者、デザイナー、印刷会社その他の委託先を起用することができる。ただし、ライセンシーは当該委託先の作為・不作為について全責任を負い、本契約（第 5 条を含む。）と同等以上にライセンサーを保護する義務を当該委託先に課すものとする。</span>
<span class="p">4&nbsp;&nbsp;各許諾作品の許諾は個別の許諾とする。本契約全体が終了する場合を除き、一の許諾作品の許諾の満了又は終了は、他の許諾作品の許諾に影響しない。</span>
<span class="p">5&nbsp;&nbsp;本条に基づく許諾は契約上の利用許諾である。{{#if exclusive}}「独占」とは、ライセンサーが許諾期間中、許諾地域において許諾言語による許諾作品の出版を第三者に許諾しないことのみを意味する。{{/if}}本契約は、{{countryJa}}の著作権法、出版関連法令その他の法令上、登録し又は第三者に対抗し得る出版権その他の排他的な権利を設定するものではなく、ライセンシーは、当該許諾作品について別途書面で合意しない限り、これらの権利を設定又は登録してはならない。</span>{{#if territoryLimited}}
<span class="p">6&nbsp;&nbsp;ライセンシーは、許諾地域外の顧客に向けた広告又は販売促進、許諾地域外の販売代理店、代理人若しくは小売店の起用、又は許諾地域外で再販売されることを知り若しくは知り得べき者への輸出若しくは供給その他の方法により、許諾地域外でローカライズ版を積極的に販売、宣伝又は頒布してはならない。電子版については、ライセンシーは、配信地域を制限できる各配信プラットフォームにおいて、配信地域を許諾地域に制限する。ただし、ライセンシーが許諾地域の顧客向けに自ら又は第三者を通じて運営するオンラインストア、又は配信地域を制限できない配信プラットフォームを通じて、許諾地域外の顧客からの求めによらない注文に応じて行う販売（消極的販売）は、ライセンシーが当該販売を積極的に促進せず、かつ第 7 条により報告する限り、本項の違反とならない。</span>{{/if}}</p>

<p class="art"><b>第 3 条（ローカライズ及び承認）</b> ライセンシーは、(a)許諾言語で自然な翻訳とするため、及び(b)許諾地域の法令に適合させるために必要な範囲に限り、許諾作品の内容及び表現を編集又は改変することができる。それ以外の変更には、ライセンサーの事前の書面による承認を要する。
<span class="p">2&nbsp;&nbsp;ライセンシーは、各ローカライズ版の印刷又は出版の前{{#if promo}}（及び販売促進ツールの制作の前）{{/if}}に、試作品（データ又は現物）を、日本語原典からの全変更点を記載した書面とともにライセンサーに提出しなければならない。</span>
<span class="p">3&nbsp;&nbsp;ライセンシーは、ライセンサーが提出物を書面（電子メールを含む。）で承認するまで、ローカライズ版{{#if promo}}又は販売促進ツール{{/if}}を印刷、出版又は販売してはならない。ライセンサーは、受領後 30 日以内に回答するよう合理的な努力をするものとし、ライセンシーは、ライセンサーが権利者と協議する必要があり得ることを了承する。ライセンサーが当該期間内に回答しない場合、ライセンシーは書面で催告することができ、ライセンサーが催告の受領後 15 日以内に回答しないときは、当該提出物は承認されたものとみなす。ただし、{{exceptionsJa}}。</span>
<span class="p">4&nbsp;&nbsp;承認後に、許諾地域の出版関連法令（コンテンツのレーティング、年齢区分又は当局の審査に関する要件を含む。）に適合させるための修正が必要となった場合、ライセンシーは直ちに必要な修正を書面でライセンサーに通知するものとし、当該修正には第 3 条第 2 項及び第 3 項を適用する。</span>
<span class="p">5&nbsp;&nbsp;ライセンシーは、各ローカライズ版{{#if promo}}、販売促進ツール{{/if}}及びそれらの販売が許諾地域の法令に適合することについて単独で責任を負い、本条の違反から生じる損失、損害又は請求からライセンサー及び権利者を補償する。</span>
<span class="p">6&nbsp;&nbsp;ライセンシーは、各ローカライズ版の出版時に、{{freeCopies}} 部を無償でライセンサーに送付する。</span>
<span class="p">7&nbsp;&nbsp;ライセンシーがローカライズ版{{#if promo}}又は販売促進ツール{{/if}}に、ライセンサーが提供していないイラスト、翻訳、フォント、画像その他の素材（以下「ライセンシー素材」という。）を使用する場合、ライセンシーは、当該使用に必要な一切の権利を取得し、そのように許諾を受けられないライセンシー素材（ライセンス契約に基づくフォント等）があるときはその旨を書面でライセンサーに通知し、ライセンシー素材に関する第三者の請求からライセンサー及び権利者を補償する。</span></p>

<p class="art"><b>第 4 条（素材の提供）</b> ライセンサーは、許諾作品の初刷定額の受領後速やかに、{{materialsJa}}を、いずれもライセンサーが保有する範囲で、ライセンサーの費用負担により郵便、宅配便又は電子的な送信によりライセンシーに提供する。
<span class="p">2&nbsp;&nbsp;ライセンシーは、当該素材をローカライズ版のためにのみ使用し、該当する許諾の満了又は終了時に、ライセンサーの指示に従い返還又は廃棄する。</span>
<span class="p">3&nbsp;&nbsp;ライセンシーは、第 4 条第 1 項に基づき提供された素材並びにライセンサー又は権利者の未公表の原稿、データ又は情報を秘密として保持し、委託先及び配信プラットフォームに対し、必要最小限の範囲で、かつ本項と同等以上の秘密保持義務を課した上でのみ開示し、無断開示、漏えい又は紛失があったときは直ちにライセンサーに通知する。</span></p>

<p class="art"><b>第 5 条（ローカライズ版の権利）</b> ライセンシーは、本契約に基づく許諾の対価として、自らの費用で翻訳及びローカライズ作業を行うものとし、ライセンサーは当該作業について別途の報酬を支払わない。
<span class="p">2&nbsp;&nbsp;各許諾作品（本文、イラスト、図版、レイアウト及びデザインを含む。）の著作権その他一切の権利は、引き続きライセンサー及び権利者に帰属する。各許諾作品の{{langJa}}翻訳文の著作権、並びにライセンシーが自ら又は委託により作成した翻訳、編集及び組版データについてライセンシーが適法に保有する権利（以下併せて「ライセンシー権利」という。）は、ライセンシーに留保される。ライセンシー権利には、許諾作品及びローカライズ版に再製された許諾作品の要素に関する権利は含まれない。</span>
<span class="p">3&nbsp;&nbsp;ライセンシーは、本契約に基づく許諾の範囲内でのみライセンシー権利を行使することができる。許諾作品の許諾の満了又は終了後、ライセンシーは、第 11 条第 3 項による場合又はライセンサーから新たな許諾を受けた場合を除き、ローカライズ版及びその翻訳文をいかなる形態でも出版、頒布その他利用してはならない。</span>
<span class="p">4&nbsp;&nbsp;ライセンサーは、ライセンシーの同意なく、{{langJa}}翻訳文又はライセンシーの制作データを自ら使用し、又は第三者に使用させてはならない。ただし、ローカライズ版の確認及び承認、記録の保管、並びに許諾期間中における許諾作品及びローカライズ版の紹介（表紙及び短い抜粋の表示を含む。）のための使用はこの限りでない。</span>
<span class="p">5&nbsp;&nbsp;ライセンサーが、許諾作品の許諾の満了又は終了後に、{{langJa}}翻訳文又はライセンシーの制作データを自ら使用し、又は第三者に使用させることを希望する場合、両当事者は誠実に協議し、ライセンシーは、対価を含む合意した条件で、当該権利の利用許諾又は譲渡を行う。</span>
<span class="p">6&nbsp;&nbsp;ライセンシーは、ローカライズ版の各翻訳者、デザイナーその他の制作者から、本契約に基づきローカライズ版を出版するため及び第 5 条第 5 項の利用許諾又は譲渡を行うために必要な権利を取得し、かつ、本契約に基づくローカライズ版の利用及び修正について当該制作者の同意を取得する。ライセンシーは、許諾作品の著作者及び当該制作者の著作者人格権を尊重する。ライセンシーは、求めに応じて制作者の一覧を提供し、ローカライズ版に関する制作者からの請求について、ライセンサー、権利者及びそのライセンシーを補償する。</span>
<span class="p">7&nbsp;&nbsp;ライセンシーが著作権の登録制度を有する国又は地域において著作権を登録する場合、その登録は{{langJa}}翻訳文に限るものとし、許諾作品を原著作物として表示する。ライセンシーは、許諾作品に関するライセンサー又は権利者の権利を制限する権利を登録してはならない。</span></p>

<div class="chap">第 3 章　許諾料及び報告</div>
<p class="art"><b>第 6 条（許諾料）</b> ライセンシーは、ライセンサーに対し、次の許諾料を支払う。
<span class="i">(a)&nbsp;許諾料 A（紙版）：各許諾作品について、(i)該当する作品追加覚書に定める「販売定価×紙版印税率×最低保証部数」で計算される定額（以下「初刷定額」という。）を追加日と両当事者による該当する作品追加覚書の締結が完了した日のいずれか遅い日から {{firstFeeDays}} 日以内に前払いし、(ii)ローカライズ版紙版の累計販売部数（最初の販売から通算し、初刷か増刷かを問わない。）のうち最低保証部数を超える部分について、「販売定価×紙版印税率×当該超過部数」で計算される許諾料を支払う。初刷定額は返還されず、実際の印刷部数又は販売部数による調整を行わない。</span>
{{#if digital}}<span class="i">({{item.digital}})&nbsp;許諾料 {{fee.digital}}（電子版）：販売定価×電子版印税率×電子版の販売部数。</span>{{/if}}
{{#if promo}}<span class="i">({{item.promo}})&nbsp;許諾料 {{fee.promo}}（販売促進ツール）：初回生産分は「販売促進ツールの販売定価×{{promoInitial}}×生産数」、追加生産分は「販売定価×{{promoAdditional}}×販売数」。無償配布又はセットに含まれる販売促進ツールは、同一若しくは類似商品の販売定価又はライセンサーが承認した評価額で評価する。許諾料 {{fee.promo}} は四半期ごとに計算し、各四半期末日から 1 か月以内に支払う。</span>{{/if}}
{{#if crowdfunding}}<span class="i">({{item.cfContrib}})&nbsp;許諾料 {{fee.cfContrib}}（クラウドファンディング拠出金）：ライセンシーがローカライズ版のためにクラウドファンディングで資金を募る場合、許諾料 A〜{{basicLast}} に加えて、ローカライズ版{{#if promo}}又は販売促進ツール{{/if}}の購入以外の目的で拠出された資金の {{cfRate}} を、募集終了後 1 か月以内に支払う。</span>
<span class="i">({{item.cfNoPub}})&nbsp;許諾料 {{fee.cfNoPub}}（クラウドファンディング後の未刊行）：ライセンシーが追加日から {{cfWindowYears}} 年以内にクラウドファンディング募集を行い、募集終了後 {{cfPublishMonths}} か月以内にローカライズ版を出版しなかった場合、当該募集で集めた資金総額の {{cfRate}} から同一募集について支払済みの許諾料 {{fee.cfContrib}} を控除した額を、当該期間が満了する月の末日から 1 か月以内に支払う。許諾料 {{fee.cfNoPub}} は、ライセンサーのその他の権利及び救済を制限しない。</span>{{/if}}
<span class="p">2&nbsp;&nbsp;{{#if digital}}許諾料 A 及び {{fee.digital}}{{else}}許諾料 A（初刷定額を除く。）{{/if}}は報告期間ごとに計算し、第 7 条第 1 項の報告書の提出後 {{payDays}} 日以内に、遅くとも報告期限から {{payDays}} 日以内に支払う。</span>
<span class="p">3&nbsp;&nbsp;販売定価及び本契約に基づく支払額は、{{currencyJa}}で算定及び報告し、基本条件に記載する口座への銀行振込により{{payJa}}で支払う。{{#if convert}}支払額は、次の日（当該日に公表がないときは、その直前の公表日）における{{fxSourceJa}}{{#if crossViaJpy}}（日本円を介したクロスレートにより算出する。）{{/if}}により、{{currencyCode}}から{{payCode}}に換算する。(a)第 7 条により報告する許諾料については、当該報告期間の末日。(b)第 6 条第 1 項(a)の初刷定額その他の金額については、ライセンサーの請求書の日付。これにより換算した{{payCode}}の金額（{{payCode}}の最小単位未満は四捨五入する。）を支払額として確定し、その後の為替の変動による調整は行わない。第 4 項により源泉税を控除するときは、当該{{payCode}}の金額から控除する。換算に係る費用はすべてライセンシーが負担する。{{/if}}送金手数料及び中継銀行手数料はすべてライセンシーが負担する。</span>
{{#if withholdingZero}}<span class="p">4&nbsp;&nbsp;本契約に基づく許諾料は、日本国と{{countryJa}}との間の租税条約により{{countryJa}}の源泉税が免除される。ライセンサーは、当該免除の適用に合理的に必要な居住者証明書その他の書類を提供し、ライセンシーは、支払前に当該免除の適用に必要な手続を完了し、源泉税を控除することなく支払う。ライセンシーが必要な手続を怠ったことにより源泉徴収された税額は、ライセンシーの負担とする。ライセンシーは、最初の支払の 30 日前までに、免除の適用に必要な書類を書面でライセンサーに通知する。ライセンサーが支払日までに当該書類を提供しなかったことにより源泉徴収された税額はライセンサーの負担とし、ライセンシーはその還付請求に協力する。本契約に基づく支払額は、付加価値税、物品サービス税その他の間接税を含まない。{{countryJa}}においてこれらの支払額に課される間接税（リバースチャージ方式によるものを含む。）は、支払額とは別にライセンシーが負担し、支払額から控除してはならない。</span>{{else}}<span class="p">4&nbsp;&nbsp;ライセンシーは、日本国と{{countryJa}}との間の租税条約上の税率（現行 {{#if withholdingPct}}{{withholdingPct}}{{else}}[●]{{/if}}。付加税及び地方税を含む。）に限り、{{countryJa}}の源泉税を控除することができる。ライセンサーは、当該税率の適用に合理的に必要な居住者証明書その他の書類を提供し、ライセンシーは、支払前に当該税率の適用に必要な手続を完了する。ライセンシーは、各支払後 60 日以内に、源泉徴収税額の公式な納税証明書又は証明書をライセンサーに交付する。ライセンシーが必要な手続を怠ったことにより条約上の税率を超えて源泉徴収された税額は、ライセンシーの負担とする。ライセンシーは、最初の支払の 30 日前までに、条約上の税率の適用に必要な書類を書面でライセンサーに通知する。ライセンサーが支払日までに当該書類を提供しなかったことにより条約上の税率を超えて源泉徴収された税額はライセンサーの負担とし、ライセンシーはその還付請求に協力する。{{#if hasOtherFees}}両当事者は、{{otherFeesJa}}の最初の支払の前に、その税務上の取扱いについて誠実に協議し、ライセンシーは、{{countryJa}}の法令上必要な範囲に限り、これらについて源泉徴収を行う。{{/if}}本契約に基づく支払額は、付加価値税、物品サービス税その他の間接税を含まない。{{countryJa}}においてこれらの支払額に課される間接税（リバースチャージ方式によるものを含む。）は、支払額とは別にライセンシーが負担し、支払額から控除してはならない。</span>{{/if}}
<span class="p">5&nbsp;&nbsp;支払期日に支払われなかった金額には、支払期日から実際の支払日まで年 {{interestPct}} の遅延損害金を付す。</span>
{{#if crowdfunding}}<span class="p">6&nbsp;&nbsp;許諾料 {{fee.cfContrib}} の適用上、支援金のうちローカライズ版{{#if promo}}又は販売促進ツール{{/if}}の購入に充てられる部分はその販売定価{{#if promo}}（又は第 6 条第 1 項({{item.promo}})の評価額）{{/if}}とし、これを超える部分は許諾料 {{fee.cfContrib}} の対象となる拠出金とする。</span>{{/if}}</p>

<p class="art"><b>第 7 条（報告、記録及び監査）</b> ライセンシーは、各報告期間の末日から {{reportDeadlineMonths}} か月以内（{{reportDeadlineJa}}まで）に、販売の有無にかかわらず、各許諾作品について、印刷部数、販売部数、返品部数、無償配布部数及び在庫部数、{{#if digital}}電子版の販売部数、{{/if}}販売定価、{{#if promo}}販売促進ツールの生産数及び販売数、{{/if}}{{#if crowdfunding}}クラウドファンディングによる調達額、{{/if}}各刷の印刷部数、ローカライズ版紙版の累計販売部数及びそのうち第 6 条第 1 項(a)の最低保証部数を超える部数、並びに許諾料の計算{{#if convert}}（第 6 条第 3 項により適用した為替レート及び{{payCode}}による許諾料の額を含む。）{{/if}}を記載した書面の報告書をライセンサーに提出する。
<span class="p">2&nbsp;&nbsp;ライセンシーは、報告書に関する完全かつ正確な帳簿、記録及び根拠資料の原本を、該当する報告期間の末日から少なくとも 3 年間保存する。</span>
<span class="p">3&nbsp;&nbsp;ライセンサー又はライセンサーが指定する会計事務所その他の独立した専門家は、14 日前の書面による通知により、通常の営業時間内に、暦年ごとに 1 回を限度として（{{#if crowdfunding}}第 7 条第 4 項による監査及び{{/if}}過少払いが判明した監査の後の追加の監査を除く。）当該帳簿及び記録を閲覧及び監査することができる。監査費用はライセンサーが負担する。ただし、監査によりいずれかの期間について {{auditPct}} を超える過少払いが判明した場合は、ライセンシーが負担する。ライセンシーは、過少払い額を第 6 条第 5 項の遅延損害金とともに速やかに支払う。</span>
{{#if crowdfunding}}<span class="p">4&nbsp;&nbsp;ライセンシーは、第 8 条第 3 項の各募集について完全かつ正確な記録を保持する。ライセンシーは、ライセンサーの書面による求めに応じ、求めに記載された合理的な期限までに、(a)決済済み注文記録、(b)各発送について運送会社による実際の引受けを示す記録、(c)配達、不配達及び返送の記録、並びに(d)各返金の日付、金額及び状態を示す決済代行会社又はプラットフォームの記録の写し又はシステム出力を取得し、提供する。ライセンシーは、プラットフォーム、物流委託先、運送会社及び決済代行会社が保有する関連記録へのアクセスを確保し、記録は共通の監査用 ID により注文単位で突合できるものでなければならない。記録は、プラットフォーム又はサービス提供者が通常の業務において保持している形式で提供すれば足り、ライセンシーは存在しない記録を新たに作成する必要はない。ただし、提供する記録により(a)から(d)までの事項がどのように示されるかを説明するものとする。ライセンシーは、当該募集に係る注文、返金及び苦情が最終的に解決した後少なくとも 3 年間、第 18 条及び適用法令に従い記録を保存する。ライセンサーは、第 7 条第 3 項の閲覧とは別に記録の提出を求めることができ、重大な遅延、不配達又は不正確な履行報告を疑う合理的な理由があるときは、第 7 条第 3 項の期間より短い合理的な通知により監査を行うことができる。ライセンシーは、実務上可能な限り、ライセンサーに提供する記録から支援者の直接識別子をマスキングする。</span>{{/if}}</p>

<div class="chap">第 4 章　出版</div>
{{#if crowdfunding}}
<p class="art"><b>第 8 条（出版義務）</b> ライセンシーは、許諾作品について追加日から {{cfWindowYears}} 年以内にクラウドファンディング募集を行わない場合、追加日から {{publishYears}} 年以内にローカライズ版紙版を出版しなければならない。
<span class="p">2&nbsp;&nbsp;ライセンシーが当該期間内にクラウドファンディング募集を行う場合、募集終了後 {{cfPublishMonths}} か月以内（又は第 8 条第 3 項に基づき承認されたそれより早い期限まで）に、ローカライズ版紙版を出版し、決済済みのリターンをすべて支援者に発送しなければならない。募集の延長又は再募集には、ライセンサーの事前の書面による承認を要する。</span>
<span class="p">3&nbsp;&nbsp;ライセンシーは、ローカライズ版のクラウドファンディング募集を開始する前に、募集ページ及び表示素材、募集期間、対象となる許諾作品、リターン、発送期限並びに中止、遅延及び返金の条件について、ライセンサーの明示の書面による承認を得なければならない。ライセンサーは、これらの資料をすべて受領してから日本の 15 営業日以内に承認の申請に回答するものとし、不合理に承認を拒絶し又は遅延させてはならない。ライセンサーが一度承認した募集がある場合、ライセンシーは、以後の募集について、承認済みの募集との相違点のみを示して申請することができる。これらの事項の重要な変更には、適用法令（{{countryJa}}の消費者保護法令及び電子商取引法令を含む。）上必要な対応を除き、ライセンサーの事前の書面による承認を要する。ライセンシーは、募集ページにおいて、自らが履行、顧客対応及び返金の責任者であることを表示する。ライセンシーは、本契約に基づくライセンサーに対する義務として、決済済みのリターンを承認された期限までに追跡可能な方法で発送し、不配達の解消に合理的な措置を講じ、適用法令又は募集条件上必要な場合は返金を行う。ライセンシーは、プラットフォーム、運送会社その他のサービス提供者を利用する場合もこれらの義務を負い、中止又は遅延に伴う告知、返金及び問い合わせ対応の費用をすべて負担する。</span>
<span class="p">4&nbsp;&nbsp;ライセンシーは、重大な遅延若しくは重大な不配達（いずれも合理的に予見されるものを含む。）、又はライセンサー若しくは権利者に直接寄せられた履行関連の苦情を知った後、速やかに、遅くとも{{countryJa}}の 2 営業日以内にライセンサーに通知しなければならない。ライセンシーは、影響を受ける注文数、原因及び現状並びに発送、再発送又は返金の予定を速やかに提供し、問題が解決するまで、影響を受ける支援者に対応し、ライセンサーに進捗を報告する。</span>
<span class="p">5&nbsp;&nbsp;ライセンサーは、ライセンシーが第 7 条第 4 項、第 8 条第 3 項又は第 4 項に違反したと信じる合理的な理由がある場合、必要な措置及び合理的な完了期限を記載した書面による是正通知を発することができる。必要な措置には、不足記録の提出、未発送注文の発送又は再発送、発送証憑の提出、影響を受ける支援者への連絡及び返金処理を含む。返金は、適用法令若しくは募集条件上必要な場合、又は履行が合理的に不可能となり返金が適用法令及び支援者の権利に合致する場合に指示することができる。ライセンシーは、自己の費用で必要な措置を実施し、完了の証憑を提出し、適用法令上必要な対応は法定期限内に行う。両当事者間においては、履行、返金及び顧客対応の責任はライセンシーのみが負う。</span>
{{else}}
<p class="art"><b>第 8 条（出版義務）</b> ライセンシーは、各許諾作品について、追加日から {{publishYears}} 年以内にローカライズ版紙版を出版しなければならない。
{{/if}}{{#if digital}}<span class="p">{{p8Digital}}&nbsp;&nbsp;ライセンシーは、各許諾作品のローカライズ版紙版の出版後 6 か月以内に、許諾地域においてローカライズ版電子版の販売を開始しなければならない。</span>{{/if}}
<span class="p">{{p8Oop}}&nbsp;&nbsp;出版後に、許諾作品のローカライズ版紙版{{#if digital}}及び電子版のいずれも{{/if}}が許諾地域において通常の流通経路で 12 か月間継続して購入できない状態となった場合、ライセンサーは書面でライセンシーに通知することができる。ライセンシーが当該通知後 6 か月以内に{{#if digital}}いずれかの版を{{/if}}再び購入可能な状態にしないときは、ライセンサーは書面による通知により当該許諾作品の許諾を解除することができ、この場合には第 12 条第 4 項を適用する。</span></p>

<p class="art"><b>第 9 条（クレジット及び著作権表示）</b> 各ローカライズ版には、該当する作品追加覚書に定める著作権表示、及びライセンサーが合理的に求める著者及び出版社のクレジットを表示する。
<span class="p">2&nbsp;&nbsp;ライセンシーは、ローカライズ版についてライセンサーが承認した場合を除き、ライセンサーの商号、商標又はロゴを使用してはならない。</span>{{#if digital}}
<span class="p">3&nbsp;&nbsp;電子版については、ライセンシーは、各配信プラットフォームの商品ページ及びメタデータにも、当該プラットフォームが許す範囲で、原題、著者及び原出版社としてのライセンサーを表示する。</span>{{/if}}</p>

<div class="chap">第 5 章　期間、終了及び責任</div>
<p class="art"><b>第 10 条（上流の権利及び責任の制限）</b> 権利者からライセンサーに付与された許諾作品に関する権利が終了し又は制限された場合、ライセンサーは書面による通知により、当該許諾作品の許諾を終了し又は制限することができる。この場合、(a)ライセンシーは、ライセンサーが権利者からの権利に基づき許容されることを書面で確認した範囲に限り、通知後 {{sellOffMonths}} か月間、ローカライズ版紙版の在庫を販売することができ、(b)ローカライズ版が未出版のときは、ライセンサーは当該許諾作品について支払われた初刷定額を返還する。本項は、当該終了又は制限に関するライセンシーの唯一の救済を定める。
<span class="p">2&nbsp;&nbsp;いずれの当事者も、間接損害、結果損害、特別損害又は逸失利益について責任を負わない。いずれかの許諾作品に関する本契約上のライセンサーの責任総額は、請求原因となる事由に先立つ 12 か月間に当該許諾作品についてライセンサーがライセンシーから受領した金額の総額を上限とする。本項は、ライセンシーの支払義務、第 3 条第 5 項に基づくライセンシーの補償義務、許諾範囲外の許諾作品の使用に関する責任、第 4 条第 3 項、{{#if territoryLimited}}第 2 条第 6 項、{{/if}}第 17 条若しくは第 18 条の違反に関するいずれかの当事者の責任、又はいずれかの当事者の故意若しくは重過失による責任を制限しない。</span></p>

<p class="art"><b>第 11 条（期間）</b> 本契約は効力発生日に発効し、(a)効力発生日から {{termYears}} 年を経過する日と、(b)いずれかの許諾作品の最後の許諾期間（第 11 条第 3 項の在庫販売期間を含む。）が終了する日のうち、いずれか遅い日まで有効とする。本契約は、遡及効を有しない。
<span class="p">2&nbsp;&nbsp;各許諾作品の許諾は、追加日から {{termYears}} 年間（以下「許諾期間」という。）とし{{#if renewal}}、いずれかの当事者が当該許諾期間満了の {{noticeMonths}} か月前までに相手方に不更新を書面で通知しない限り、{{renewYears}} 年ごとに自動更新される{{else}}、自動更新しない{{/if}}。</span>
<span class="p">3&nbsp;&nbsp;許諾作品の許諾期間が満了したときは、{{#if digital}}(a)ライセンシーは、ローカライズ版電子版の新規販売及び配信を直ちに停止し、既購入者による再ダウンロードは、権利者の権利及び該当プラットフォームの規約に従い、ライセンサーが書面で承認した範囲に限り継続できるものとし、(b){{/if}}ライセンシーは、第 6 条及び第 7 条に従い、承認済みのローカライズ版紙版{{#if promo}}及び関連する販売促進ツール{{/if}}の在庫を {{sellOffMonths}} か月間販売することができるが、増刷又は追加生産はできない。当該期間の経過後、ライセンシーはすべての販売を停止する。</span>
<span class="p">4&nbsp;&nbsp;ライセンシーは、理由のいかんを問わず許諾作品の許諾が満了又は終了した後 30 日以内に、(a)第 4 条第 2 項の素材を返還又は廃棄し、(b)すべての販売及び配信の停止（第 11 条第 3 項で認められるものを除く。）並びに素材の返還又は廃棄の完了を確認する書面の報告書を提出する。</span></p>

<p class="art"><b>第 12 条（解除）</b> いずれかの当事者が自らの責めに帰すべき事由により本契約上の義務を履行せず、相手方からの書面による通知後 30 日以内に是正しない場合、相手方は本契約全体又は該当する許諾作品の許諾を解除することができる。
<span class="p">2&nbsp;&nbsp;いずれの当事者も、相手方が次の各号のいずれかに該当した場合、書面による通知により直ちに本契約を解除することができる。</span>
<span class="i">(a)&nbsp;仮差押え、差押え、強制執行又は競売の申立てを受けたとき</span>
<span class="i">(b)&nbsp;破産、再生、更生、清算又はこれらに類する手続の申立てを受け、又は自ら申し立てたとき</span>
<span class="i">(c)&nbsp;支払不能若しくは支払停止となったとき（手形・小切手の不渡りを含む。）</span>
<span class="i">(d)&nbsp;公租公課の滞納処分を受けたとき</span>
<span class="i">(e)&nbsp;監督官庁から営業許可の取消し又は停止を受けたとき</span>
<span class="i">(f)&nbsp;その他信用状態が著しく悪化し、本契約の履行が困難となるおそれが合理的に認められるとき</span>
<span class="p">3&nbsp;&nbsp;第 12 条第 1 項にかかわらず、ライセンシーが支払期日に支払わず書面による通知後 30 日以内に支払わない場合、又は第 8 条の期間内にローカライズ版を出版しない場合、ライセンサーは書面による通知により本契約全体又は該当する許諾作品の許諾を解除することができる。ライセンサーは、当該解除によりライセンシー又は第三者が被った損失について責任を負わない。</span>
<span class="p">4&nbsp;&nbsp;解除の場合、(a)解除された許諾作品について許諾された一切の権利はライセンサーに復帰し、ライセンシーは直ちにすべての制作及び販売を停止し（ライセンシーの違反を理由にライセンサーが解除した場合、第 11 条第 3 項は適用しない。）、(b)発生済みの金額はすべて直ちに支払期限が到来し、(c)初刷定額は第 10 条第 1 項の場合を除き返還されず、(d)第 11 条第 4 項を適用する。ライセンサーは、権利者の権利及び適用法令に従い、解除前に決済された注文の履行に必要な限定的な制作、発送又は許諾素材の使用を、条件を付して書面で明示的に認めることができる。</span>
<span class="p">5&nbsp;&nbsp;解除は損害賠償請求権に影響しない。{{survivalJa}}は、本契約の満了又は終了後も存続する。{{#if crowdfunding}}第 7 条第 4 項及び第 8 条第 3 項から第 5 項までは、未了の履行、返金及び苦情対応の完了並びに関連する記録保存及び監査義務の履行に必要な範囲で存続し、ライセンシーは解除後も必要な返金処理及び影響を受ける支援者への対応を継続する。{{/if}}</span>
{{#if crowdfunding}}<span class="p">6&nbsp;&nbsp;履行違反を理由とする停止及び解除</span>
<span class="i">(a)&nbsp;ライセンサーは、新規の募集又は注文受付の継続がさらなる重大な不履行を生じさせ、又はライセンサー、権利者若しくは対象許諾作品の信用若しくはのれんを著しく害すると信じる合理的な理由がある場合、書面による通知により、合理的に必要な範囲で、対象許諾作品の新規募集、新規注文受付及び関連する販促利用の停止をライセンシーに指示することができる。ライセンシーは、必要な是正措置及び顧客対応を継続する。</span>
<span class="i">(b)&nbsp;第 7 条第 4 項、第 8 条第 3 項、第 4 項又は第 5 項の重大な違反（必要な記録の提出の重大な懈怠を含む。）について、ライセンシーが是正通知に記載された期間内に是正しない場合、ライセンサーは書面による通知により対象許諾作品の許諾を解除することができる。この場合、第 12 条第 1 項の是正期間に代えて当該期間を適用する。</span>
<span class="i">(c)&nbsp;ライセンシーが未了の注文の履行若しくは必要な返金を明確に拒絶した場合、重要な履行若しくは返金の記録を故意に改ざんした場合、又は第 7 条第 4 項、第 8 条第 3 項、第 4 項若しくは第 5 項について是正不能な重大な違反をし、ライセンサー、権利者若しくは対象許諾作品の信用若しくはのれんに客観的に証明可能な重大な損害を生じさせた場合、ライセンサーは書面による通知により直ちに対象許諾作品の許諾を解除することができる。</span>
<span class="i">(d)&nbsp;(b)又は(c)の場合において、違反の性質、程度又は反復により本契約全体の継続が不合理となるときは、ライセンサーは本契約全体を解除することができる。</span>{{/if}}
<span class="p">{{p12Suspend}}&nbsp;&nbsp;ライセンサーは、(a)権利者から停止の要請があった場合、(b)第 4 条第 3 項の無断開示若しくは重大な漏えいが生じたと信じる合理的な理由がある場合、又は(c)ローカライズ版が第三者の権利若しくは適用法令を侵害すると信じる合理的な理由がある場合、是正期間を待たずに、書面による通知により、対象許諾作品の{{#if crowdfunding}}募集、{{/if}}販売及び配信の停止をライセンシーに指示することができる。ライセンシーは直ちにこれに従う。ライセンサーは、原因が解消したときは書面により停止を解除する。(a)の原因が 90 日以内に解消しない場合、いずれの当事者も書面による通知により当該許諾作品の許諾を解除することができ、この場合第 10 条第 1 項を適用する。</span></p>

<p class="art"><b>第 13 条（損害賠償）</b> 第 10 条に従い、本契約に違反した当事者は、当該違反により相手方に生じた損害（請求のために要した合理的な弁護士費用その他の費用を含む。）を賠償する。</p>

<div class="chap">第 6 章　準拠法及び紛争解決</div>
<p class="art"><b>第 14 条（準拠法及び紛争解決）</b> 本契約は日本法に準拠し、同法に従って解釈される。
<span class="p">2&nbsp;&nbsp;両当事者は、本契約に起因又は関連する紛争について、まず友好的な協議による解決に努める。一方当事者が紛争を書面で通知した後 30 日以内に解決しない場合、いずれの当事者も第 14 条第 3 項に従い{{#if disputeCourt}}裁判所に提起{{else}}仲裁に付託{{/if}}することができる。</span>
{{#if disputeCourt}}
<span class="p">3&nbsp;&nbsp;本契約に起因又は関連する一切の紛争については、東京地方裁判所を第一審の専属的合意管轄裁判所とする。</span>
<span class="p">4&nbsp;&nbsp;本条は、いずれの当事者が管轄権を有する裁判所に差止めその他の保全措置を申し立てることも妨げない。</span>
<span class="p">5&nbsp;&nbsp;紛争、協議又は訴訟の間も、両当事者は、紛争の対象となっていない本契約上の義務を引き続き履行する。</span>
{{else}}
{{#if disputeCross}}<span class="p">3&nbsp;&nbsp;本契約に起因又は関連する一切の紛争は、次のとおり仲裁により最終的に解決する。</span>
<span class="i">(a)&nbsp;ライセンサーが仲裁を申し立てる場合、{{arbJa}}、仲裁地は{{arbSeatJa}}とする。</span>
<span class="i">(b)&nbsp;ライセンシーが仲裁を申し立てる場合、一般社団法人日本商事仲裁協会がその商事仲裁規則に従い管理し、仲裁地は日本国東京とする。</span>
<span class="i">(c)&nbsp;両当事者が同一又は関連する紛争について仲裁を申し立てた場合、先に申し立てられた仲裁（仲裁機関が申立書を受領した日により判断する。）を進行し、他方は取り下げ、すべての請求及び反対請求は先に申し立てられた仲裁において行う。</span>{{/if}}
{{#if disputeJcaa}}<span class="p">3&nbsp;&nbsp;本契約に起因又は関連する一切の紛争は、一般社団法人日本商事仲裁協会がその商事仲裁規則に従い管理する仲裁により最終的に解決し、仲裁地は日本国東京とする。</span>{{/if}}
<span class="p">4&nbsp;&nbsp;仲裁廷は単独の仲裁人で構成する。仲裁は英語で行う。適用される規則上の迅速手続を可能な範囲で適用し、審問はビデオ会議により行うことができる。</span>
<span class="p">5&nbsp;&nbsp;仲裁判断は終局的なものとして両当事者を拘束し、仲裁判断に基づく判決は管轄権を有するいずれの裁判所においても求めることができる。</span>
<span class="p">6&nbsp;&nbsp;仲裁廷は、仲裁費用（両当事者の合理的な弁護士費用を含む。）を適切と考える方法で負担させることができる。</span>
<span class="p">7&nbsp;&nbsp;本条は、いずれの当事者が管轄権を有する裁判所に差止めその他の保全措置を申し立てることも妨げない。</span>
<span class="p">8&nbsp;&nbsp;紛争、協議又は仲裁の間も、両当事者は、紛争の対象となっていない本契約上の義務を引き続き履行する。</span>{{#if localCourt}}
<span class="p">9&nbsp;&nbsp;第 14 条第 3 項にかかわらず、ライセンサーは、本契約に基づきライセンサーに支払われるべき金銭（許諾料、遅延損害金及び回収費用を含む。）の支払を求める請求については、その単独の選択により、仲裁を申し立てることに代えて、ライセンシーの主たる事業所{{#if leeIndividual}}又は住所{{/if}}の所在地を管轄する{{countryJa}}の裁判所に訴えを提起することができる。ライセンシーは、当該目的のために当該裁判所の管轄に取消不能の形で服し、第 14 条第 3 項の仲裁合意又は不便宜法廷を理由として当該訴訟に異議を述べない。その他の紛争（弁済又は相殺の抗弁を除くライセンシーの反訴を含む。）は、引き続き第 14 条第 3 項による。</span>{{/if}}
{{/if}}</p>

<div class="chap">第 7 章　許諾作品の追加及び締結前の経緯</div>
<p class="art"><b>第 15 条（許諾作品の追加）</b> 効力発生日の時点では、いずれの出版物も許諾作品ではない。出版物は、両当事者がその作品追加覚書を締結したときに限り許諾作品となり、その追加日から本契約のすべての条項が適用される。それまでは、いかなる出版物についても本契約に基づく許諾は付与されない。
<span class="p">2&nbsp;&nbsp;作品追加覚書は、許諾作品と同じシリーズのサプリメントその他の出版物を含め、許諾を受けようとする出版物ごとに必要とする。追加する出版物及びその時期は、ライセンシーの出版計画を踏まえ、両当事者の協議により決定する。一の作品追加覚書で複数の出版物を追加することができ、この場合、各出版物はそれぞれ別個の許諾作品とする。</span>
<span class="p">3&nbsp;&nbsp;ライセンサーは、いかなる出版物も追加する義務を負わない。各追加は、ライセンサーによる権利者の権利の確認を条件とする。</span>
<span class="p">4&nbsp;&nbsp;作品追加覚書に定める特約は、対象の許諾作品にのみ適用され、齟齬がある範囲で本契約に優先する。</span>
<span class="p">5&nbsp;&nbsp;効力発生日の前後を問わず両当事者間で交換されたオファーシート、作品リストその他の書類は参考にとどまり、いずれの当事者にも作品追加覚書を締結する義務を生じさせない。</span>
<span class="p">6&nbsp;&nbsp;作品追加覚書は、ライセンサーが指定又は承認する電子契約サービスを用いた電子署名により締結する。署名済み PDF の交換による締結は、ライセンサーが当該作品追加覚書について書面で認めた場合に限り、することができる。</span></p>

<p class="art"><b>第 16 条（締結前の経緯）</b> 効力発生日前に両当事者間で交換された、ライセンサーの出版物の{{langJa}}版に関するオファーシート、契約書案その他の書類及び連絡{{#if priorDealingsJa}}（{{priorDealingsJa}}）{{/if}}は、本契約に置き換えられる。これらの書類又は連絡のいずれによっても当該出版物に関する許諾その他の合意は成立しておらず、これらの書類は効力を有しない。
<span class="p">2&nbsp;&nbsp;いずれの当事者も、効力発生日前の当該出版物に関する契約締結の遅延又は不成立から生じる損害について、相手方に対し何らの請求権も有しない。本項は、(a)第 16 条第 3 項に違反する行為又は(b)第三者の請求に関する権利を放棄するものではない。</span>
<span class="p">3&nbsp;&nbsp;ライセンシーは、効力発生日前に、ローカライズ版{{#if promo}}若しくは販売促進ツール{{/if}}を出版、販売、配布若しくは募集{{#if crowdfunding}}（クラウドファンディングを含む。）{{/if}}し、又はその他ライセンサーの出版物を許諾言語で使用していないことを表明し、保証する。ライセンサーは、かかる行為に関する一切の権利を留保する。効力発生日前に行われた翻訳その他のローカライズ作業には、第 3 条及び第 5 条を適用する。</span>
</p>

<div class="chap">第 8 章　コンプライアンス、譲渡及び一般条項</div>
<p class="art"><b>第 17 条（コンプライアンス）</b> 各当事者は、本契約の履行に適用される一切の法令（贈収賄・腐敗防止法令、輸出管理及び経済制裁法令並びに許諾地域の著作権、出版及び消費者保護に関する法令を含む。）を遵守する。
<span class="p">2&nbsp;&nbsp;いずれの当事者も、本契約に関して、直接又は間接に、公務員その他の者に対し、賄賂、リベートその他の不正な利益を申し出、約束し、供与し、要求し又は受領してはならない。</span>
<span class="p">3&nbsp;&nbsp;各当事者は、自ら並びにその役員、取締役及び主要株主が、暴力団、その構成員若しくは関係者その他の反社会的勢力ではなく、これらに支配されていないこと、並びに自ら又は第三者を利用して、相手方に対し暴力的、詐欺的その他不当な要求を行わないことを表明し、保証する。</span>
<span class="p">4&nbsp;&nbsp;各当事者は、自らが{{sanctionsJa}}が課す経済制裁の対象者ではなく、それらの者に所有又は支配されていないことを表明し、保証する。ライセンシーは、当該制裁の対象者に対し、又は当該制裁に違反して、ローカライズ版{{#if promo}}又は販売促進ツール{{/if}}を販売又は供給してはならない。ライセンシーは、本契約の履行に関与する顧客、販売代理店、プラットフォーム、委託先その他の取引先が当該制裁の対象者となったことを知ったときは、直ちに本契約に関する当該者との取引を停止し、書面でライセンサーに通知する。</span>
<span class="p">5&nbsp;&nbsp;いずれかの当事者が本条に違反した場合、相手方は、何らの責任を負うことなく書面による通知により直ちに本契約を解除することができ、違反した当事者は当該違反から生じる損失について相手方を補償する。</span></p>

<p class="art"><b>第 18 条（個人情報の保護）</b> 各当事者は、本契約に関して取得した個人情報（相手方の担当者の連絡先並びに著者、翻訳者その他の制作者に関する情報を含む。）の取扱いにおいて、日本国の個人情報の保護に関する法律及び{{countryDataLawJa}}を含め、自らに適用される個人情報保護法令を遵守する。
<span class="p">2&nbsp;&nbsp;各当事者は、独立した管理者として個人情報を取り扱い、自らの取扱いについて責任を負う。ライセンシーの顧客、{{#if crowdfunding}}クラウドファンディング支援者{{/if}}その他の購入者の個人情報は、ライセンシーが自己の責任で取り扱い、ライセンシーはこれをライセンサーに提供しない。第 7 条に基づく報告は集計データのみとし、個人情報を含まないものとする。第 7 条第 3 項{{#if crowdfunding}}又は第 4 項{{/if}}の監査においてマスキングされていない個人情報の確認が必要な場合は、原則として、ライセンサーが指定する独立した監査人が{{countryJa}}内で記録を確認し、匿名化された結果のみをライセンサーに共有する。ただし、適用法令上の国外移転（{{countryJa}}外からの閲覧を含む。）の要件を満たす場合はこの限りでない。</span>
<span class="p">3&nbsp;&nbsp;各当事者は、相手方から受領した個人情報を本契約の履行の目的にのみ使用し、適切な技術的及び組織的安全管理措置を講じ、国外移転について適用法令上必要な通知及び同意の取得を行う。</span>
<span class="p">4&nbsp;&nbsp;各当事者は、相手方から受領した個人情報の漏えい、滅失又は不正アクセスを知ったときは、遅滞なく（実務上可能な場合は 72 時間以内に）相手方に通知し、適切な是正措置を講じ、法令上必要な当局又は本人への通知に協力する。</span>
<span class="p">5&nbsp;&nbsp;本契約の満了又は終了時、各当事者は、法令上保存が必要な場合を除き、相手方から受領した個人情報を削除又は返還する。</span></p>

<p class="art"><b>第 19 条（譲渡禁止）</b> いずれの当事者も、相手方の事前の書面による同意なく、本契約、本契約上の地位又は本契約上の権利若しくは義務の全部又は一部を譲渡、移転、担保設定その他の処分をしてはならない。
<span class="p">2&nbsp;&nbsp;第 19 条第 1 項にかかわらず、ライセンサーは、ライセンシーへの書面による通知により、本契約をその関連会社又は許諾作品に関する事業の承継者に譲渡することができる。</span>
<span class="p">3&nbsp;&nbsp;ライセンシーは、合併、会社分割、出版事業の譲渡、株式若しくは議決権の過半数の移転その他ライセンシーを支配する者の変更がある場合、事前に書面でライセンサーに通知する。この場合、ライセンサーは、当該通知の受領後又は当該事由を知った後 60 日以内に、書面による通知により本契約を解除することができる。{{#if leeIndividual}}ライセンシーは個人であるため、本契約及び本契約上の地位は、ライセンサーの事前の書面による同意なく、ライセンシーの相続人又は事業の譲受人に承継されず、ライセンサーは、ライセンシーの死亡又は事業継続が困難となる事由の発生により、書面による通知で本契約を解除することができる。{{/if}}</span>
<span class="p">4&nbsp;&nbsp;本条に違反する譲渡その他の処分は無効とする。</span></p>

<p class="art"><b>第 20 条（完全合意）</b> 本契約（基本条件、{{#if hasSpecial}}特約、{{/if}}別紙 A 及び作品追加覚書を含む。）は、その対象事項に関する両当事者間の完全な合意を構成し、書面か口頭かを問わず、当該事項に関する従前のオファーシート、契約書案、合意、表明及び了解に優先する。
<span class="p">2&nbsp;&nbsp;各当事者は、本契約に明示されていない陳述、表明又は約束に依拠していないことを確認する。</span>
<span class="p">3&nbsp;&nbsp;齟齬がある場合、作品追加覚書の特約（対象の許諾作品に関するもの）、{{#if hasSpecial}}特約、{{/if}}第 2 部（契約条項）、作品追加覚書のその他の定め及び基本条件の順に優先する。</span></p>

<p class="art"><b>第 21 条（一般条項）</b> 通知：本契約に基づく通知は書面で行い、基本条件に記載する連絡先（通知により変更された場合は変更後の連絡先）に、電子メール、宅配便又は書留郵便で送付する。{{#if lorCopyReports}}第 7 条第 1 項の報告書及び支払明細はライセンサーの連絡先に送付し、{{lorCopyReports}} に写しを送付する。{{/if}}{{#if lorCopyLegal}}本契約の変更又は許諾作品の追加に関する提案又は通知（作品追加覚書の案を含む。）はライセンサーの連絡先に送付し、{{lorCopyLegal}} に写しを送付する。{{/if}}{{#if lorCopyReports}}写しの送付漏れは通知の効力に影響しないが、送付者は求めに応じ速やかに写しを送付する。{{else}}{{#if lorCopyLegal}}写しの送付漏れは通知の効力に影響しないが、送付者は求めに応じ速やかに写しを送付する。{{/if}}{{/if}}各当事者は、実務上可能な限り、相手方の書面による連絡に 15 日以内に誠実に回答する。
<span class="p">2&nbsp;&nbsp;言語：本契約は英語で締結する。英文が優先し、翻訳は参考にとどまる。</span>
<span class="p">3&nbsp;&nbsp;変更：本契約は、両当事者が署名した書面によってのみ変更することができる。電子署名もこれに含まれる。</span>
<span class="p">4&nbsp;&nbsp;可分性・権利不放棄：いずれかの規定が無効とされた場合でも、他の規定は引き続き有効とする。権利の不行使又は行使の遅延は、当該権利の放棄とはならない。</span>
<span class="p">5&nbsp;&nbsp;当事者の関係：本契約は、両当事者間にパートナーシップ、合弁又は代理の関係を創設するものではない。</span>
<span class="p">6&nbsp;&nbsp;副本・電子締結：本契約は、電子的に（電子契約サービスによる場合を含む。）又は副本により締結することができ、各副本は原本とし、全体で一の文書を構成する。</span>
<span class="p">7&nbsp;&nbsp;不可抗力：いずれの当事者も、天災、戦争、テロ、暴動、疫病、政府の措置、自らの責めに帰すべき事由によらない配信プラットフォーム又は運送業者の停止若しくは障害その他自らの合理的な支配を超える事由（以下「不可抗力事由」という。）による本契約上の義務（金銭の支払義務を除く。）の履行遅滞又は不履行について責任を負わない。ただし、影響を受ける当事者は、速やかに書面で相手方に通知し、その影響を軽減するよう合理的な努力をする。履行期限（第 8 条の期間を含む。）は、不可抗力事由の継続期間だけ延長する。不可抗力事由が 90 日を超えて継続する場合、いずれの当事者も、書面による通知により、影響を受ける各許諾作品の許諾を解除することができ、この場合には第 12 条第 4 項を適用する。</span></p>

{{#if hasSpecial}}
<h2>3. 特約</h2>
<div class="special">{{#if specialJa}}{{specialJa}}{{else}}{{specialEn}}{{/if}}</div>
{{/if}}

<h2>{{#if hasSpecial}}4{{else}}3{{/if}}. 署名</h2>
<p class="art">本契約の成立を証するため、両当事者は本契約の電磁的記録を作成し、各自電子署名の上、これを保管する。書面で締結する場合は本書 2 通を作成し、両当事者記名押印の上、各 1 通を保有する。</p>
<div class="sig">
  <div>
    <div class="t">ライセンサー</div>
    <div class="f">住所</div><div class="v">{{lorAddrJa}}</div>
    <div class="f">会社名</div><div class="v">{{lorNameJa}}</div>
    <div class="f">代表者</div><div class="v">{{lorRepJa}}</div>
    <div class="seal">署名<br>／押印</div>
  </div>
  <div>
    <div class="t">ライセンシー</div>
    <div class="f">住所</div><div class="v">{{leeAddr}}</div>
    {{#if leeIndividual}}<div class="f">屋号・氏名</div><div class="v">{{leeNameJa}}</div>
    {{else}}<div class="f">会社名</div><div class="v">{{leeName}}</div>
    <div class="f">代表者</div><div class="v">{{leeRep}}</div>{{/if}}
    <div class="seal">署名<br>／押印</div>
  </div>
</div>


</section>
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
  SELECT category INTO base_category FROM v3.document_templates WHERE template_key = 'license_master';

  SELECT t.id, v.html_source INTO tpl_id, cur
    FROM v3.document_templates t
    LEFT JOIN v3.document_template_versions v ON v.id = t.current_version_id
   WHERE t.template_key = 'intl_license_master';
  IF tpl_id IS NULL THEN
    INSERT INTO v3.document_templates (template_key, label, category, number_prefix, is_active)
    VALUES ('intl_license_master', 'ライセンス契約書（海外翻訳出版）', base_category, 'LIC', true)
    RETURNING id INTO tpl_id;
  ELSE
    UPDATE v3.document_templates SET number_prefix = COALESCE(number_prefix, 'LIC'), is_active = true WHERE id = tpl_id;
  END IF;
  IF cur IS NOT DISTINCT FROM html THEN
    RAISE NOTICE '265: ライセンス契約書（海外翻訳出版）は登録済み（本文も同じ）。何もしません';
    RETURN;
  END IF;
  SELECT COALESCE(max(version_no), 0) + 1 INTO next_no
    FROM v3.document_template_versions WHERE template_id = tpl_id;
  INSERT INTO v3.document_template_versions (template_id, version_no, html_source, variables, comment, created_by)
  VALUES (tpl_id, next_no, html, vars, '265: ライセンス契約書（海外翻訳出版）', 'sql:265')
  RETURNING id INTO new_id;
  UPDATE v3.document_templates SET current_version_id = new_id WHERE id = tpl_id;
  RAISE NOTICE '265: ライセンス契約書（海外翻訳出版）を版 % として登録しました（版id %）', next_no, new_id;
END
$do$;

COMMIT;

-- 確認
SELECT t.template_key AS キー, t.label AS 名前, t.number_prefix AS 採番, t.is_active AS 有効,
       v.version_no AS 版, length(v.html_source) AS 本文の長さ,
       (strpos(v.html_source, '<!-- intl_license_master r2 -->') > 0) AS 目印
  FROM v3.document_templates t
  LEFT JOIN v3.document_template_versions v ON v.id = t.current_version_id
 WHERE t.template_key = 'intl_license_master';

-- =====================================================================
-- 265 作品追加覚書（海外翻訳出版。intl_license_addendum）r1 の登録
--
--   ライセンス契約書（intl_license_master）の別紙 A。1 通で 1 つ以上の作品を許諾作品に追加する（行＝作品）。
--   ・初刷定額＝販売定価×紙版印税率×最低保証部数。言語・地域・期間・印税率・通貨の既定は基本契約の記録から入る
--   ・発行すると作品ごとに OUT の条件（紙・電子）を作り、v3.intl_license_works に記録する（請求書の品目の種になる）
--   ・採番は LWA（ARC-LWA-年-連番）
--
--   本文は infra/v3/templates/intl_license_addendum.html（このファイルは infra/v3/tools/make-template-sql.mjs が組み立てる）。
--   何度流しても同じ（未登録なら登録、登録済みで本文が同じなら何もしない、本文が違えば新しい版）。
--
--   実行: Cloud SQL Studio にそのまま貼る／ローカルは
--         docker compose run --rm ops sql /v3/265_intl_license_templates.sql
--   止めるとき: UPDATE v3.document_templates SET is_active = false WHERE template_key = 'intl_license_addendum';
-- =====================================================================

BEGIN;

DO $do$
DECLARE
  html constant text := $tpl$<!-- intl_license_addendum r1 -->
<!--
  作品追加覚書（海外翻訳出版。intl_license_addendum）r1。ライセンス契約（intl_license_master）の別紙 A の書式。
  1 通で 1 つ以上の作品を追加する（行＝作品）。英文正本と和文参考訳を持ち、「出力する言語」で出し分ける。
  差し込みは intlLicensePatch（apps/legalbridge-v3/src/server/documents/intl-license.ts）。本番へは infra/v3/265 が運ぶ。
-->
<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Work Addendum {{docNo}}</title>
<style>
  @page {
    size: A4 portrait;
    margin: 13mm 14mm 16mm;
    @bottom-left {
      content: "Work Addendum {{docNo}}";
      font: 6.5pt Arial, "Noto Sans CJK JP", sans-serif; color: #777; vertical-align: top; padding-top: 3mm;
    }
    @bottom-right {
      content: counter(page) " / " counter(pages);
      font: 6.5pt Arial, "Noto Sans CJK JP", sans-serif; color: #777; vertical-align: top; padding-top: 3mm;
    }
  }
  * { box-sizing: border-box; }
  body { font-family: Arial, Helvetica, "Noto Sans CJK JP", "Noto Sans JP", sans-serif; font-size: 8.6pt; line-height: 1.5; color: #222; margin: 0; }
  .ja { font-family: "Noto Sans CJK JP", "Noto Sans JP", "Hiragino Sans", sans-serif; }
  .ja-start { break-before: page; page-break-before: always; }
  .meta { font-size: 8pt; color: #555; text-align: right; line-height: 1.5; }
  .meta b { font-family: monospace; font-weight: 600; color: #333; }
  h1 { font-size: 17pt; margin: 2px 0 2px; letter-spacing: .06em; text-align: center; }
  .sub { text-align: center; font-size: 9.5pt; color: #444; margin-bottom: 8px; }
  .lead { font-size: 7.8pt; color: #555; text-align: center; margin-bottom: 8px; }
  .box { background: #f3f3f3; padding: 8px 10px; margin-bottom: 12px; }
  .box .grid { display: grid; grid-template-columns: 50% 50%; row-gap: 1px; font-size: 8.4pt; }
  .box .lbl { font-weight: 700; color: #444; }
  .box .pre { margin-top: 6px; padding-top: 6px; border-top: 1px solid #ddd; color: #444; font-size: 8pt; text-align: justify; }
  h2 { break-after: avoid; font-size: 10.5pt; border-left: 4px solid #222; padding-left: 7px; margin: 14px 0 6px; }
  .kv { display: grid; grid-template-columns: 27% 73%; row-gap: 4px; margin: 0 0 4px 6px; }
  .kv .k { color: #555; font-weight: 700; }
  .kv .v { white-space: pre-line; }
  .chap { break-after: avoid; font-weight: 700; color: #555; font-size: 8.4pt; margin: 9px 0 2px; }
  .art { margin: 0 0 3px; text-align: justify; orphans: 3; widows: 3; }
  .art b { font-weight: 700; }
  .art .p { display: block; padding-left: 1.5em; text-indent: -1.5em; break-inside: avoid; margin-top: 2px; }
  .art .i { display: block; padding-left: 3.4em; text-indent: -1.9em; break-inside: avoid; margin-top: 1px; }
  .special { white-space: pre-wrap; }
  .sig { break-inside: avoid; display: grid; grid-template-columns: 1fr 1fr; border: 1px solid #ccc; margin-top: 6px; }
  .sig > div { padding: 8px 10px; position: relative; min-height: 46mm; }
  .sig > div + div { border-left: 1px solid #ccc; }
  .sig .t { font-weight: 700; margin-bottom: 4px; }
  .sig .f { font-size: 7.2pt; color: #666; margin-top: 4px; }
  .sig .v { width: 62%; white-space: pre-line; }
  .sig .seal { position: absolute; right: 12px; top: 30px; width: 64px; height: 64px; border: 1px solid #ccc; font-size: 7pt; color: #777; display: flex; align-items: center; justify-content: center; text-align: center; }
  .sched { break-before: page; page-break-before: always; }
  .sched-hd { font-size: 7.4pt; color: #777; text-align: right; letter-spacing: .04em; }
  table.t { width: 100%; border-collapse: collapse; font-size: 7.8pt; margin: 4px 0 6px; }
  table.t th, table.t td { border: 1px solid #bbb; padding: 3px 5px; vertical-align: top; text-align: left; }
  table.t th { background: #f0f0f0; font-weight: 700; }
  .note { font-size: 7.4pt; color: #555; white-space: pre-line; }
</style>
</head>
<body>

{{#if showEn}}
<section class="en">
<div class="sched-hd">LICENSE AGREEMENT {{masterNo}} / EXHIBIT A / WORK ADDENDUM</div>
<h1>WORK ADDENDUM</h1>
<div class="sub">{{langEn}}-Language Edition{{#if multiple}}s{{/if}}</div>
<div class="meta">Date of Issue: {{#if issueDateEn}}{{issueDateEn}}{{else}}[●]{{/if}}<br>No.: <b>{{docNo}}</b><br>License Agreement: <b>{{masterNo}}</b>{{#if masterDateEn}} dated {{masterDateEn}}{{/if}}</div>

<div class="box">
  <div class="grid">
    <div class="lbl">Licensor</div><div class="lbl">Licensee</div>
    <div>{{lorNameEn}}</div><div>{{leeNameEn}}</div>
    <div class="note">{{lorAddrEn}}<br>{{lorRepEn}}</div><div class="note">{{leeAddr}}{{#if leeIndividual}}<br>Sole proprietor{{#if leeRegNo}} / Registration No. {{leeRegNo}}{{/if}}{{else}}{{#if leeRep}}<br>{{leeRep}}{{/if}}{{/if}}</div>
  </div>
  <div class="pre">Licensor and Licensee hereby add the following publication{{#if multiple}}s{{/if}} as Licensed Work{{#if multiple}}s{{/if}} under the License Agreement between the Parties ({{masterNo}}, the "Agreement"), as of the Date of Issue above (the "Addition Date"). Matters not set out in this Work Addendum are governed by the Agreement, and capitalized terms have the meanings given in the Agreement.{{#if multiple}} Each publication listed below is a separate Licensed Work (Article 15.2).{{/if}}</div>
</div>

<h2>01 Licensed Work{{#if multiple}}s{{/if}}</h2>
{{#each works}}
<div class="kv">
  <div class="k">{{#if ../multiple}}{{no}}. {{/if}}Original Title</div><div class="v">{{title}}</div>
  <div class="k">Authors / Creators</div><div class="v">{{authors}}</div>
  <div class="k">Copyright Notice</div><div class="v">{{copyright}}</div>
</div>
{{/each}}

<h2>02 License Scope</h2>
<div class="kv">
  <div class="k">Licensed Language</div><div class="v">{{langEn}}</div>
  <div class="k">Territory</div><div class="v">{{territoryEn}}</div>
  <div class="k">License Term</div><div class="v">{{termEn}}</div>
</div>

<h2>03 License Fees</h2>
<table class="t">
  <tr><th>Licensed Work</th><th>Royalty Rate</th><th>Retail Price</th><th>Minimum Guarantee Copies</th><th>First Print Fee</th></tr>
  {{#each works}}<tr><td>{{title}}</td><td>Print (Fee A): {{printRate}}{{#if ../digital}}<br>Electronic (Fee B): {{#if digital}}{{digitalRate}}{{else}}not licensed{{/if}}{{/if}}</td><td>Print: {{printPrice}}{{#if ../digital}}{{#if digital}}<br>Electronic: {{digitalPrice}}{{/if}}{{/if}}</td><td>{{mgCopies}}</td><td>{{firstPrintFee}}</td></tr>{{#if noteEn}}<tr><td colspan="5" class="note">{{noteEn}}</td></tr>{{/if}}{{/each}}
</table>
<div class="note">First Print Fee = Retail Price × Print Royalty Rate × Minimum Guarantee Copies. It is a fixed, non-refundable fee payable in advance within {{firstFeeDaysWords}} days after the later of the Addition Date and the date on which both Parties complete the execution of the relevant Work Addendum, and a royalty is payable on the cumulative number of print copies sold in excess of the Minimum Guarantee Copies (Article 6.1(a)). Licensor shall issue an invoice substantially in the form of Exhibit A-1 upon execution of this Work Addendum.{{#if printOnly}} For any Licensed Work marked "not licensed" for the electronic edition, only the print Localized Edition is licensed, notwithstanding Article 2.1 of the License Agreement, and Fee B does not apply.{{/if}}</div>

<h2>04 Special Terms</h2>
<div class="special">{{specialEn}}</div>

<h2>05 Execution</h2>
<p class="art">In witness whereof, the Parties have executed this Work Addendum {{#if pdfExchange}}by exchange of signed PDF copies, as approved by Licensor under Article 15.6 of the License Agreement, and each Party retains the signed copies{{else}}by electronic signature through an electronic contract service under Article 15.6 of the License Agreement, and each Party retains its electronic record{{/if}}.</p>
<div class="sig">
  <div>
    <div class="t">Licensor</div>
    <div class="f">Address</div><div class="v">{{lorAddrEn}}</div>
    <div class="f">Company</div><div class="v">{{lorNameEn}}</div>
    <div class="f">Representative</div><div class="v">{{lorRepEn}}</div>
    <div class="seal">Signature<br>/ Seal</div>
  </div>
  <div>
    <div class="t">Licensee</div>
    <div class="f">Address</div><div class="v">{{leeAddr}}</div>
    {{#if leeIndividual}}{{#if leeTrade}}<div class="f">Trade Name</div><div class="v">{{leeTrade}}</div>{{/if}}
    <div class="f">Name (Sole Proprietor)</div><div class="v">{{leeName}}</div>
    {{else}}<div class="f">Company</div><div class="v">{{leeName}}</div>
    <div class="f">Representative</div><div class="v">{{leeRep}}</div>{{/if}}
    <div class="seal">Signature<br>/ Seal</div>
  </div>
</div>
</section>
{{/if}}

{{#if showJa}}
<section class="ja{{#if showEn}} ja-start{{/if}}">
<div class="sched-hd">ライセンス契約 {{masterNo}} ／ 別紙 A ／ 作品追加覚書</div>
<h1>作品追加覚書{{#if showEn}}（参考訳）{{/if}}</h1>
<div class="sub">{{langJa}}版</div>
<div class="meta">発行日：{{#if issueDateJa}}{{issueDateJa}}{{else}}[●]{{/if}}<br>番号：<b>{{docNo}}</b><br>基本契約：<b>{{masterNo}}</b>{{#if masterDateJa}}（{{masterDateJa}}締結）{{/if}}</div>
{{#if showEn}}<div class="lead">本書は英文（正文）の参考訳です。相違がある場合は英文が優先します。</div>{{/if}}

<div class="box">
  <div class="grid">
    <div class="lbl">ライセンサー</div><div class="lbl">ライセンシー</div>
    <div>{{lorNameJa}}</div><div>{{leeNameJa}}</div>
    <div class="note">{{lorAddrJa}}<br>{{lorRepJa}}</div><div class="note">{{leeAddr}}{{#if leeIndividual}}<br>個人事業者{{#if leeRegNo}}／登録番号 {{leeRegNo}}{{/if}}{{else}}{{#if leeRep}}<br>{{leeRep}}{{/if}}{{/if}}</div>
  </div>
  <div class="pre">ライセンサー及びライセンシーは、両当事者間のライセンス契約（{{masterNo}}）（以下「本契約」という。）に基づき、上記発行日（以下「追加日」という。）付で、次の出版物を許諾作品として追加する。本覚書に定めのない事項は本契約に従い、用語は本契約の定義による。{{#if multiple}}次に掲げる各出版物は、それぞれ別個の許諾作品とする（第 15 条第 2 項）。{{/if}}</div>
</div>

<h2>01 許諾作品</h2>
{{#each works}}
<div class="kv">
  <div class="k">{{#if ../multiple}}{{no}}. {{/if}}原題</div><div class="v">{{title}}</div>
  <div class="k">著者・制作者</div><div class="v">{{authors}}</div>
  <div class="k">著作権表示</div><div class="v">{{copyright}}</div>
</div>
{{/each}}

<h2>02 許諾範囲</h2>
<div class="kv">
  <div class="k">許諾言語</div><div class="v">{{langJa}}</div>
  <div class="k">許諾地域</div><div class="v">{{territoryJa}}</div>
  <div class="k">許諾期間</div><div class="v">{{termJa}}</div>
</div>

<h2>03 許諾料</h2>
<table class="t">
  <tr><th>許諾作品</th><th>印税率</th><th>販売定価</th><th>最低保証部数</th><th>初刷定額</th></tr>
  {{#each works}}<tr><td>{{title}}</td><td>紙版（許諾料 A）：{{printRate}}{{#if ../digital}}<br>電子版（許諾料 B）：{{#if digital}}{{digitalRate}}{{else}}許諾しない{{/if}}{{/if}}</td><td>紙版：{{printPrice}}{{#if ../digital}}{{#if digital}}<br>電子版：{{digitalPrice}}{{/if}}{{/if}}</td><td>{{mgCopies}} 部</td><td>{{firstPrintFee}}</td></tr>{{#if noteJa}}<tr><td colspan="5" class="note">{{noteJa}}</td></tr>{{/if}}{{/each}}
</table>
<div class="note">初刷定額＝販売定価×紙版印税率×最低保証部数。返還しない定額とし、追加日と両当事者による該当する作品追加覚書の締結が完了した日のいずれか遅い日から {{firstFeeDays}} 日以内に前払い。紙版の累計販売部数のうち最低保証部数を超える部数には印税を支払う（第 6 条第 1 項(a)）。ライセンサーは、本覚書の締結時に別紙 A-1 の書式による請求書を発行する。{{#if printOnly}}電子版を「許諾しない」とした許諾作品については、本契約第 2 条第 1 項にかかわらず、ローカライズ版紙版のみを許諾し、許諾料 B は適用しない。{{/if}}</div>

<h2>04 特約</h2>
<div class="special">{{specialJa}}</div>

<h2>05 署名</h2>
<p class="art">本覚書の成立を証するため、{{#if pdfExchange}}両当事者は、ライセンス契約第 15 条第 6 項に基づきライセンサーが認めたところにより署名済み PDF を交換して本覚書を締結し、各自これを保管する{{else}}両当事者は、ライセンス契約第 15 条第 6 項に基づき電子契約サービスを用いた電子署名により本覚書を締結し、各自その電磁的記録を保管する{{/if}}。</p>
<div class="sig">
  <div>
    <div class="t">ライセンサー</div>
    <div class="f">住所</div><div class="v">{{lorAddrJa}}</div>
    <div class="f">会社名</div><div class="v">{{lorNameJa}}</div>
    <div class="f">代表者</div><div class="v">{{lorRepJa}}</div>
    <div class="seal">署名<br>／押印</div>
  </div>
  <div>
    <div class="t">ライセンシー</div>
    <div class="f">住所</div><div class="v">{{leeAddr}}</div>
    {{#if leeIndividual}}<div class="f">屋号・氏名</div><div class="v">{{leeNameJa}}</div>
    {{else}}<div class="f">会社名</div><div class="v">{{leeName}}</div>
    <div class="f">代表者</div><div class="v">{{leeRep}}</div>{{/if}}
    <div class="seal">署名<br>／押印</div>
  </div>
</div>
</section>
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
  SELECT category INTO base_category FROM v3.document_templates WHERE template_key = 'pub_license_terms_v3';

  SELECT t.id, v.html_source INTO tpl_id, cur
    FROM v3.document_templates t
    LEFT JOIN v3.document_template_versions v ON v.id = t.current_version_id
   WHERE t.template_key = 'intl_license_addendum';
  IF tpl_id IS NULL THEN
    INSERT INTO v3.document_templates (template_key, label, category, number_prefix, is_active)
    VALUES ('intl_license_addendum', '作品追加覚書（海外翻訳出版）', base_category, 'LWA', true)
    RETURNING id INTO tpl_id;
  ELSE
    UPDATE v3.document_templates SET number_prefix = COALESCE(number_prefix, 'LWA'), is_active = true WHERE id = tpl_id;
  END IF;
  IF cur IS NOT DISTINCT FROM html THEN
    RAISE NOTICE '265: 作品追加覚書（海外翻訳出版）は登録済み（本文も同じ）。何もしません';
    RETURN;
  END IF;
  SELECT COALESCE(max(version_no), 0) + 1 INTO next_no
    FROM v3.document_template_versions WHERE template_id = tpl_id;
  INSERT INTO v3.document_template_versions (template_id, version_no, html_source, variables, comment, created_by)
  VALUES (tpl_id, next_no, html, vars, '265: 作品追加覚書（海外翻訳出版）', 'sql:265')
  RETURNING id INTO new_id;
  UPDATE v3.document_templates SET current_version_id = new_id WHERE id = tpl_id;
  RAISE NOTICE '265: 作品追加覚書（海外翻訳出版）を版 % として登録しました（版id %）', next_no, new_id;
END
$do$;

COMMIT;

-- 確認
SELECT t.template_key AS キー, t.label AS 名前, t.number_prefix AS 採番, t.is_active AS 有効,
       v.version_no AS 版, length(v.html_source) AS 本文の長さ,
       (strpos(v.html_source, '<!-- intl_license_addendum r1 -->') > 0) AS 目印
  FROM v3.document_templates t
  LEFT JOIN v3.document_template_versions v ON v.id = t.current_version_id
 WHERE t.template_key = 'intl_license_addendum';

-- =====================================================================
-- 265 請求書（海外翻訳出版・初刷定額。intl_license_invoice）r1 の登録
--
--   ライセンス契約書（intl_license_master）の別紙 A-1。作品追加覚書の初刷定額を請求する（英文＋和文）。
--   ・品目は作品追加覚書の作品（v3.intl_license_works）から種を入れ、手で直せる。源泉税は控除後の振込額を注記する
--   ・採番は LIV（ARC-LIV-年-連番）
--
--   本文は infra/v3/templates/intl_license_invoice.html（このファイルは infra/v3/tools/make-template-sql.mjs が組み立てる）。
--   何度流しても同じ（未登録なら登録、登録済みで本文が同じなら何もしない、本文が違えば新しい版）。
--
--   実行: Cloud SQL Studio にそのまま貼る／ローカルは
--         docker compose run --rm ops sql /v3/265_intl_license_templates.sql
--   止めるとき: UPDATE v3.document_templates SET is_active = false WHERE template_key = 'intl_license_invoice';
-- =====================================================================

BEGIN;

DO $do$
DECLARE
  html constant text := $tpl$<!-- intl_license_invoice r1 -->
<!--
  請求書（海外翻訳出版の初刷定額。intl_license_invoice）r1。ライセンス契約（intl_license_master）の別紙 A-1 の書式。
  見た目は別紙 A-1 の書式（v23）にそろえる（黒帯の表題・ロゴ・請求元／請求先の枠・黒見出しの品目表と空き行・振込先の並び）。
  品目は作品追加覚書の作品（台帳 v3.intl_license_works）から種を入れ、手で直せる。源泉税は控除後の振込額を注記する。
  英文と和文を持ち、「出力する言語」で出し分ける。差し込みは intlLicensePatch。本番へは infra/v3/265 が運ぶ。
-->
<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Invoice {{docNo}}</title>
<style>
  @page {
    size: A4 portrait;
    margin: 12mm 15mm 14mm;
    @top-right {
      content: "{{#if masterNo}}LICENSE AGREEMENT {{masterNo}} / {{/if}}EXHIBIT A-1 / INVOICE";
      font: 6.5pt "Noto Sans JP", "Noto Sans CJK JP", sans-serif; color: #777; vertical-align: bottom; padding-bottom: 2mm;
    }
    @bottom-right {
      content: "{{#if masterNo}}{{masterNo}}  {{/if}}Exhibit A-1  Invoice {{docNo}}";
      font: 6.5pt "Noto Sans JP", "Noto Sans CJK JP", sans-serif; color: #777; vertical-align: top; padding-top: 3mm;
    }
  }
  * { box-sizing: border-box; }
  body { font-family: "Noto Sans JP", "Noto Sans CJK JP", Arial, sans-serif; font-size: 8.6pt; line-height: 1.55; color: #111; margin: 0;
         -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .ja-start { break-before: page; page-break-before: always; }
  .no { text-align: right; font-size: 8.6pt; margin: 0 12% 3px 0; }
  .no span { margin-left: 1.2em; }
  .title { background: #000; color: #fff; text-align: center; font-size: 17pt; font-weight: 400; letter-spacing: .03em; padding: 3px 0 4px; }
  .head { display: grid; grid-template-columns: 1fr 41%; gap: 10px; margin-top: 6px; align-items: start; }
  .logo img { height: 62px; margin: 14px 0 0 10px; }
  .date { display: grid; grid-template-columns: 1fr 1fr; text-align: center; font-weight: 700; margin: 8px 0 12px; }
  .date span + span { font-weight: 400; }
  table.terms { width: 100%; border-collapse: collapse; table-layout: fixed; text-align: center; font-size: 8.2pt; }
  table.terms col.m { width: 36%; }
  table.terms th { background: #000; color: #fff; font-weight: 700; padding: 3px 4px; border: 1px solid #000; text-align: center; }
  table.terms td { border: 1px solid #000; padding: 5px 4px; white-space: nowrap; }
  .parties { display: grid; grid-template-columns: 37% 63%; margin: 22px 0 14px; font-size: 8.2pt; align-items: stretch; }
  .from { border: 1.5px solid #000; padding: 9px 7px; white-space: pre-line; line-height: 1.75; }
  .from b { font-size: 9pt; }
  .billed { display: grid; grid-template-columns: auto 1fr; margin-left: 14px; }
  .billed .lbl { padding: 3px 4px 0 0; white-space: nowrap; }
  .billed .box { border: 1.5px solid #000; padding: 3px 7px 8px; white-space: pre-line; line-height: 1.75; min-height: 100%; }
  .billed .box b { font-size: 9.6pt; }
  .billed .attn { font-weight: 700; text-decoration: underline; }
  .subject { margin: 6px 0 2px; font-size: 8.4pt; }
  .subject .k { margin-right: 1em; }
  table.items { width: 100%; border-collapse: collapse; font-size: 8.4pt; }
  table.items th { background: #000; color: #fff; font-weight: 400; padding: 4px 6px; text-align: center; }
  table.items th:first-child { text-align: left; }
  table.items td { border: 1px solid #000; padding: 5px 6px; height: 2.45em; }
  table.items col.q { width: 10%; } table.items col.u { width: 17%; } table.items col.a { width: 18%; }
  table.items td.c { text-align: center; } table.items td.r { text-align: right; white-space: nowrap; }
  table.items tr.total td { border: 2.5px solid #000; font-weight: 700; font-size: 9.2pt; height: 2.9em; }
  table.items tr.total td.lbl { text-align: center; }
  .tax { font-size: 7.4pt; color: #444; margin-top: 3px; }
  .remit { font-weight: 700; font-size: 9pt; margin: 10px 0 6px; }
  .fx { font-size: 8pt; margin: 6px 0 0; }
  .staff { margin: 0 0 12px; }
  .staff u { text-underline-offset: 2px; }
  .bank-h { font-weight: 700; margin: 6px 0 2px; }
  .bank { white-space: pre-line; line-height: 1.75; }
  .fine { font-size: 7.2pt; color: #666; margin-top: 10px; line-height: 1.6; white-space: pre-line; }
</style>
</head>
<body>

{{#if showEn}}
<section class="en">
<div class="no">Invoice No.<span>{{docNo}}</span></div>
<div class="title">INVOICE</div>
<div class="head">
  <div class="logo"><img alt="" src="data:image/png;base64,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"></div>
  <div>
    <div class="date"><span>Date</span><span>{{#if issueEn}}{{issueEn}}{{else}}[●]{{/if}}</span></div>
    <table class="terms"><colgroup><col class="m"><col></colgroup><tr><th>Terms</th><th>Due Date</th></tr>
      <tr><td>Wire Transfer</td><td>{{#if dueEn}}{{dueEn}}{{else}}[●]{{/if}} (JST)</td></tr></table>
  </div>
</div>
<div class="parties">
  <div class="from"><b>{{lorNameEn}}</b>
{{lorAddrEn}}{{#if lorPhone}}

Phone: {{lorPhone}}{{/if}}{{#if lorCorpNo}}
Corporate Registration Number: {{lorCorpNo}}{{/if}}</div>
  <div class="billed"><div class="lbl">Billed to:</div><div class="box"><b>{{leeNameEn}}</b>
{{leeAddr}}{{#if billToAttn}}
<span class="attn">{{billToAttn}}{{#if billToSole}} (sole proprietor){{/if}}</span>{{/if}}{{#if billToEmail}}
E-mail: {{billToEmail}}{{/if}}{{#if leeRegNo}}
Business registration no.: {{leeRegNo}}{{/if}}</div></div>
</div>
<div class="subject"><span class="k">Product Title</span>{{subjectEn}}</div>
<table class="items">
  <colgroup><col><col class="q"><col class="u"><col class="a"></colgroup>
  <tr><th>Description of Item</th><th>Quantity</th><th>Unit Price({{currencyCode}})</th><th>Sub Total({{currencyCode}})</th></tr>
  {{#each items}}<tr><td>{{descriptionEn}}</td><td class="c">{{quantity}}</td><td class="r">{{unitPrice}}</td><td class="r">{{amount}}</td></tr>{{/each}}
  {{#each blankRows}}<tr><td></td><td></td><td></td><td></td></tr>{{/each}}
  <tr class="total"><td class="lbl">TOTAL</td><td></td><td></td><td class="r">{{total}}</td></tr>
</table>
<div class="tax">Japanese consumption tax: exempt (export transaction under Article 7 of the Consumption Tax Act of Japan).</div>
{{#if fxFixed}}<div class="fx">Converted into {{payCode}} at 1 {{currencyCode}} = {{fxRate}} {{payCode}} ({{fxSourceEn}} on {{fxDateEn}}, Article 6.3): {{totalPay}}.</div>{{/if}}
{{#if withholding}}<div class="remit">*Please remit {{#if fxFixed}}{{netPay}}, after deducting the {{withholdingPay}}{{else}}{{netAmount}}, after deducting the {{withholdingAmount}}{{/if}} in withholding tax ({{withholdingPct}}), and send us the official tax receipt within sixty (60) days (Article 6.4).</div>{{else}}<div class="remit">*Please remit {{#if fxFixed}}{{totalPay}}{{else}}{{total}}{{/if}} without deduction.</div>{{/if}}
{{#if staffNameEn}}<div class="staff"><u>{{staffNameEn}}</u>{{#if staffOrgEn}}, {{staffOrgEn}}{{/if}}</div>{{else}}{{#if staffEn}}<div class="staff">{{staffEn}}</div>{{/if}}{{/if}}
<div class="bank-h">Bank Account:</div>
<div class="bank">{{#if bankEn}}{{bankEn}}{{else}}[●]{{/if}}
Currency of remittance: {{payEn}}{{#if convert}}{{#unless fxFixed}} (please convert the {{currencyCode}} amount above into {{payCode}} at {{fxSourceEn}}{{#if crossViaJpy}} (cross rate through Japanese Yen){{/if}} on the invoice date ({{issueEn}}), and state that rate and the {{payCode}} amount in your remittance advice; conversion costs are borne by the payer){{/unless}}{{/if}} (Article 6.3)</div>
<div class="fine">Quantity = Minimum Guarantee Copies; Unit Price = Retail Price × Print Royalty Rate, as set out in the Work Addendum. One line per Licensed Work.
All remittance and intermediary bank charges are borne by the payer (Article 6.3). Any amount not paid by the due date bears late payment interest at {{interestPct}} per annum from the due date until the date of actual payment (Article 6.5).{{#if remarksEn}}
{{remarksEn}}{{/if}}</div>
</section>
{{/if}}

{{#if showJa}}
<section class="ja{{#if showEn}} ja-start{{/if}}">
<div class="no">請求書番号<span>{{docNo}}</span></div>
<div class="title">請求書（INVOICE）{{#if showEn}}<span style="font-size:8.5pt"> 参考訳</span>{{/if}}</div>
<div class="head">
  <div class="logo"><img alt="" src="data:image/png;base64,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"></div>
  <div>
    <div class="date"><span>発行日</span><span>{{#if issueJa}}{{issueJa}}{{else}}[●]{{/if}}</span></div>
    <table class="terms"><colgroup><col class="m"><col></colgroup><tr><th>支払方法</th><th>支払期限</th></tr>
      <tr><td>銀行振込</td><td>{{#if dueJa}}{{dueJa}}{{else}}[●]{{/if}}（日本時間）</td></tr></table>
  </div>
</div>
<div class="parties">
  <div class="from"><b>{{lorNameJa}}</b>
{{lorAddrJa}}{{#if lorPhone}}

電話：{{lorPhone}}{{/if}}{{#if lorCorpNo}}
法人番号：{{lorCorpNo}}{{/if}}</div>
  <div class="billed"><div class="lbl">請求先：</div><div class="box"><b>{{leeNameJa}}</b>
{{leeAddr}}{{#if billToAttn}}
<span class="attn">{{billToAttn}} 様</span>{{/if}}{{#if billToEmail}}
E-mail：{{billToEmail}}{{/if}}{{#if leeRegNo}}
事業者登録番号：{{leeRegNo}}{{/if}}</div></div>
</div>
<div class="subject"><span class="k">件名</span>{{subjectJa}}</div>
<table class="items">
  <colgroup><col><col class="q"><col class="u"><col class="a"></colgroup>
  <tr><th>品目</th><th>数量</th><th>単価（{{currencyCode}}）</th><th>小計（{{currencyCode}}）</th></tr>
  {{#each items}}<tr><td>{{descriptionJa}}</td><td class="c">{{quantity}}</td><td class="r">{{unitPrice}}</td><td class="r">{{amount}}</td></tr>{{/each}}
  {{#each blankRows}}<tr><td></td><td></td><td></td><td></td></tr>{{/each}}
  <tr class="total"><td class="lbl">合計</td><td></td><td></td><td class="r">{{total}}</td></tr>
</table>
<div class="tax">消費税：免税（消費税法第 7 条の輸出取引等）</div>
{{#if fxFixed}}<div class="fx">{{fxDateJa}}の{{fxSourceJa}}（1 {{currencyCode}} = {{fxRate}} {{payCode}}）による{{payCode}}換算額：{{totalPay}}（第 6 条第 3 項）</div>{{/if}}
{{#if withholding}}<div class="remit">※源泉税（{{withholdingPct}}）{{#if fxFixed}}{{withholdingPay}} を控除した {{netPay}}{{else}}{{withholdingAmount}} を控除した {{netAmount}}{{/if}} をお振込みください。納税証明は支払後 60 日以内にお送りください（第 6 条第 4 項）。</div>{{else}}<div class="remit">※ {{#if fxFixed}}{{totalPay}}{{else}}{{total}}{{/if}} を控除なくお振込みください。</div>{{/if}}
{{#if staffNameJa}}<div class="staff"><u>{{staffNameJa}}</u>{{#if staffOrgJa}}（{{staffOrgJa}}）{{/if}}</div>{{else}}{{#if staffJa}}<div class="staff">{{staffJa}}</div>{{/if}}{{/if}}
<div class="bank-h">振込先：</div>
<div class="bank">{{#if bankJa}}{{bankJa}}{{else}}[●]{{/if}}
送金通貨：{{payJa}}{{#if convert}}{{#unless fxFixed}}（上記の {{currencyCode}} 建ての金額を、請求日（{{issueJa}}）の{{fxSourceJa}}{{#if crossViaJpy}}（日本円を介したクロスレート）{{/if}}で {{payCode}} に換算してお振込みください。適用レートと換算後の金額を送金通知にご記載ください。換算費用は支払者の負担です）{{/unless}}{{/if}}（第 6 条第 3 項）</div>
<div class="fine">数量＝最低保証部数、単価＝販売定価×紙版印税率（作品追加覚書の記載による）。許諾作品ごとに 1 行を記載する。送金手数料及び中継銀行手数料は支払者の負担とする（第 6 条第 3 項）。支払期限までにお支払いのない金額には、支払期限から実際の支払日まで年 {{interestPct}} の遅延損害金が発生します（第 6 条第 5 項）。{{#if remarksJa}}
{{remarksJa}}{{/if}}</div>
</section>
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
  SELECT category INTO base_category FROM v3.document_templates WHERE template_key = 'royalty_statement';

  SELECT t.id, v.html_source INTO tpl_id, cur
    FROM v3.document_templates t
    LEFT JOIN v3.document_template_versions v ON v.id = t.current_version_id
   WHERE t.template_key = 'intl_license_invoice';
  IF tpl_id IS NULL THEN
    INSERT INTO v3.document_templates (template_key, label, category, number_prefix, is_active)
    VALUES ('intl_license_invoice', '請求書（海外翻訳出版・初刷定額）', base_category, 'LIV', true)
    RETURNING id INTO tpl_id;
  ELSE
    UPDATE v3.document_templates SET number_prefix = COALESCE(number_prefix, 'LIV'), is_active = true WHERE id = tpl_id;
  END IF;
  IF cur IS NOT DISTINCT FROM html THEN
    RAISE NOTICE '265: 請求書（海外翻訳出版・初刷定額）は登録済み（本文も同じ）。何もしません';
    RETURN;
  END IF;
  SELECT COALESCE(max(version_no), 0) + 1 INTO next_no
    FROM v3.document_template_versions WHERE template_id = tpl_id;
  INSERT INTO v3.document_template_versions (template_id, version_no, html_source, variables, comment, created_by)
  VALUES (tpl_id, next_no, html, vars, '265: 請求書（海外翻訳出版・初刷定額）', 'sql:265')
  RETURNING id INTO new_id;
  UPDATE v3.document_templates SET current_version_id = new_id WHERE id = tpl_id;
  RAISE NOTICE '265: 請求書（海外翻訳出版・初刷定額）を版 % として登録しました（版id %）', next_no, new_id;
END
$do$;

COMMIT;

-- 確認
SELECT t.template_key AS キー, t.label AS 名前, t.number_prefix AS 採番, t.is_active AS 有効,
       v.version_no AS 版, length(v.html_source) AS 本文の長さ,
       (strpos(v.html_source, '<!-- intl_license_invoice r1 -->') > 0) AS 目印
  FROM v3.document_templates t
  LEFT JOIN v3.document_template_versions v ON v.id = t.current_version_id
 WHERE t.template_key = 'intl_license_invoice';
