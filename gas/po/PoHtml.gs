/**
 * 発注書の HTML を組む（発注台帳アプリの発注書 r6「po-v3-2026-10r6」と同じ組み方・同じ CSS・同じ約款）。
 *   元：infra/v3/templates/purchase_order_v3_body.html（ひな形）・purchase_order_v3_css.txt・terms_spot_2026_r2.html
 *   CSS と約款は tools/sync-po-template.mjs が PoStyle.html・Terms.html に写す。本文の組み方はこのファイルで写している。
 *   アプリのひな形を直したら、ここも合わせて直す。
 *
 * 1 ページ目：発注書（発注日・書類番号）→ 発注先・発注者 →（訂正版）訂正の旨 → ■ 発注概要 → ■ 支払情報 → ■ 受領確認（承諾）
 * * 2 ページ目：発注書 別紙（明細）→ ■ 業務明細（品目ごとに契約種別・帰属・支払方法・納期・支払日・仕様）→（訂正版）■ 訂正 → ■ 特約 → ■ 通知先
 * 末尾：業務委託基本契約約款（スポット契約用・第2版）
 *
 * Drive も Document も使わない純粋な関数（モックとテストからも呼ぶ）。部品の読み込みだけ include_ を使う。
 */

function esc_(s) {
  return String(s === null || s === undefined ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; });
}
function yen_(n) { return '¥' + String(Math.round(n || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, ','); }
function yenSp_(n) { return '¥ ' + String(Math.round(n || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, ','); }
function jdate_(ymd) {
  if (!ymd) return '—';
  var p = String(ymd).split('-');
  return Number(p[0]) + '年' + Number(p[1]) + '月' + Number(p[2]) + '日';
}
/** 全行で同じなら その日、違えば「明細のとおり」。 */
function sameOr_(lines, key) {
  var v = lines.map(function (l) { return l[key] || ''; });
  return v.every(function (x) { return x && x === v[0]; }) ? jdate_(v[0]) : '明細のとおり';
}

/**
 * po：{ number, rev, issueDate(ymd), title(cfg), vendor, artists, lines, totals, subject, specialTerms, reason, prevIssueDate, staffEmail }
 * parts：{ style, terms }（省くと PoStyle・Terms のファイルを読む）
 */
function renderOrderHtml_(po, parts) {
  parts = parts || { style: include_('PoStyle'), terms: include_('Terms') };
  var s = getSettings_(), v = po.vendor, e = esc_, corp = v.kind === '法人';
  var vname = vendorDisplayName_(v), docNo = po.number + (po.rev > 1 ? '（第' + po.rev + '版）' : '');
  var special = [po.title.defaults && po.title.defaults.specialTerms, po.specialTerms].filter(function (x) { return x && String(x).trim(); }).join('\n');
  var h = [];

  // ===== ヘッダ =====
  h.push('<div class="doc-head"><h1 class="doc-title">発注書' + (po.rev > 1 ? '<span style="font-size:11pt; letter-spacing:0;">（訂正版）</span>' : '') + '</h1>',
    '<div class="doc-sub">発注日: ' + jdate_(po.issueDate) + '　／　書類番号: ' + e(docNo) + '</div></div><hr class="rule">');

  // ===== 宛先 ＋ 発注者 =====
  h.push('<table class="party"><tr><td style="width:50%; padding-right:12px;">',
    '<div class="vlabel">発注先（受注者）</div>',
    '<div class="vendor-name">' + e(vname) + (corp ? '　御中' : '　様') + '</div>',
    v.address ? '<div class="muted">' + e(v.address) + '</div>' : '',
    v.invoiceNo ? '<div class="muted" style="margin-top:2px;">登録番号: ' + e(v.invoiceNo) + '</div>' : '',
    po.rev > 1
      ? '<div style="margin-top:10px; font-size:9pt;">本書は、' + jdate_(po.prevIssueDate) + '付け発注書（書類番号 ' + e(po.number) + (po.rev > 2 ? ' 第' + (po.rev - 1) + '版' : '') + '）を訂正し、これに代わるものです（訂正の理由は次ページ）。</div>'
      : '<div style="margin-top:10px; font-size:9pt;">下記内容にて発注いたします。ご確認をお願いいたします。</div>',
    '<div style="margin-top:8px; font-size:10pt;">件名: <strong>' + e(po.subject) + '</strong></div>',
    '</td><td style="width:50%; padding-left:12px; border-left:1px solid #cfcfcf;">',
    '<div class="vlabel">発注者</div>',
    '<div style="font-weight:900; font-size:12pt; margin-bottom:4px;">' + e(s.companyName) + '</div>',
    '<div style="white-space:pre-wrap;">' + e(s.companyAddress) + '</div>',
    s.companyRep ? '<div style="margin-top:2px;">' + e(s.companyRep) + '</div>' : '',
    '<div style="margin-top:8px; padding-top:6px; border-top:1px solid #cfcfcf; font-size:9pt;">',
    s.companyDept ? '<strong>部署:</strong> ' + e(s.companyDept) + '<br>' : '',
    '<strong>担当:</strong> ' + e(s.staffName || po.staffEmail || '') + '<br>',
    s.staffPhone ? 'TEL: ' + e(s.staffPhone) + '<br>' : '',
    po.staffEmail ? 'E-mail: ' + e(po.staffEmail) : '',
    '</div></td></tr></table>');

  // （訂正版の旨は宛先の欄に 1 文。1 ページ目の高さを変えず、承諾欄を 1 ページ目に収める。理由は 2 ページ目）

  // ===== 発注概要 =====
  h.push('<p class="section-mark">■ 発注概要</p><table class="summary compact">',
    '<tr><th>確定額 小計（税抜）</th><td><strong class="total-amount">' + yenSp_(po.totals.subtotal) + '</strong>',
    '<span class="amount-note">　※ 消費税等は別途お支払いします' + (po.totals.withholding ? '（源泉徴収税額を差し引きます）' : '') + '。</span></td></tr>',
    '<tr><th>明細</th><td>業務 ' + po.lines.length + ' 件（次ページ）</td></tr>',
    '<tr><th>契約種別</th><td>請負</td></tr>',
    '<tr><th>納期</th><td>' + sameOr_(po.lines, 'due') + '</td></tr>',
    '<tr><th>成果物の帰属先</th><td>発注者</td></tr>',
    '<tr><th>基本契約</th><td>なし（別紙の標準約款による）</td></tr>',
    '<tr><th>特約</th><td>' + (special ? 'あり（次ページ）' : 'なし') + '</td></tr>',
    '</table>');

  // ===== 支払情報 =====
  h.push('<p class="section-mark">■ 支払情報</p><table class="summary compact">',
    '<tr><th>支払条件</th><td>明細のとおり</td></tr>',
    '<tr><th>支払期日</th><td>' + sameOr_(po.lines, 'payDue') + '</td></tr>',
    v.bank ? '<tr><th>振込先</th><td><span style="white-space:pre-wrap;">' + e(v.bank) + '</span><div class="amount-note">※ 振込手数料: 発注者負担</div></td></tr>' : '',
    '<tr><th>登録番号（受注者）</th><td>' + (v.invoiceNo ? e(v.invoiceNo) : '—') + '</td></tr>',
    '<tr><th>源泉徴収</th><td>' + (v.withholding ? '対象' : '対象外') + '</td></tr>',
    '</table>');

  // ===== 受領確認（承諾） =====
  h.push('<p class="section-mark">■ 受領確認（承諾）</p>',
    '<p class="accept-note">本発注書の内容を確認のうえ、下記に承諾日と署名を記入してご返送ください。　本発注書には別紙「業務委託基本契約約款（スポット契約用・2026年改正法対応版）」が適用され、受注者は本発注書を承諾することにより当該約款にも同意したものとみなします。</p>',
    '<table class="sign2 sign-accept" cellspacing="0" cellpadding="0"><tr><th style="width:40%;">受注者</th><th>承諾日・署名</th></tr><tr>',
    '<td style="height:26mm;"><p class="who">' + e(vname) + '</p>' + (v.address ? '<p class="muted">' + e(v.address) + '</p>' : '') +
      (corp && v.contact ? '<p class="muted" style="margin-top:6px;">担当: ' + e(v.contact) + '</p>' : '') + '</td>',
    '<td style="height:26mm;"><table class="sign-lines" cellspacing="0" cellpadding="0">',
    '<tr><td class="lbl">承諾日</td><td class="ul date"></td><td class="pad"></td></tr>',
    '<tr><td class="lbl">署名</td><td class="ul name" colspan="2"></td></tr></table>',
    '<p class="muted" style="margin-top:3px; font-size:8pt;">' + (corp ? '受注者の権限ある代表者または担当者が署名' : '受注者本人が署名') + '</p></td></tr></table>',
    '<p class="foot-note">※ 業務明細' + (special ? '・特約' : '') + '・通知先は次ページ。基本契約がないため、標準約款を別紙として末尾に添付。</p>');

  // ===== 2 ページ目：明細 =====
  h.push('<p class="page-break" style="page-break-before:always; margin:0; height:0;"></p>',
    '<table class="sheet-title" cellspacing="0" cellpadding="0"><tr><td class="t">発注書　別紙（明細）</td>',
    '<td class="doc-sub" style="text-align:right;">書類番号: ' + e(docNo) + '　／　件名: ' + e(po.subject) + '</td></tr></table>',
    '<p class="section-mark first">■ 業務明細</p><table class="items"><thead><tr>',
    '<th style="width:5%;">No</th><th class="l" style="width:47%;">品目名・成果物</th><th class="center" style="width:10%;">数量</th>',
    '<th class="right" style="width:18%;">単価</th><th class="right" style="width:20%;">金額（税抜）</th></tr></thead><tbody>');
  po.lines.forEach(function (l, i) {
    var spec = (l.spec || []).filter(function (x) { return x.value !== '' && x.value !== null && x.value !== undefined; })
      .map(function (x) { return x.label + '：' + x.value; });
    if (l.rough) spec.push('ラフの期日：' + jdate_(l.rough));
    if (corp) spec.unshift('制作を担当する作家：' + l.artist);
    h.push('<tr class="item-main"><td class="center">' + (i + 1) + '</td>',
      '<td class="l"><strong style="font-size:10pt;">' + e((l.itemNo ? l.itemNo + ' ' : '') + l.itemName) + '</strong></td>',
      '<td class="right">1 点</td><td class="right">' + yenSp_(l.amount) + '</td><td class="right"><strong>' + yenSp_(l.amount) + '</strong></td></tr>',
      '<tr class="item-detail"><td></td><td colspan="4">',
      '契約種別：請負　／　成果物の帰属先：発注者（譲渡型）　／　支払方法：固定額　／　納期：' + jdate_(l.due) + '　／　支払日：' + jdate_(l.payDue),
      spec.length ? '<ul><li style="white-space:pre-line;">' + e(spec.join('\n')) + '</li></ul>' : '',
      '</td></tr>');
  });
  h.push('<tr><td colspan="4" class="right"><strong>確定額 小計（税抜）</strong></td><td class="right"><strong>' + yenSp_(po.totals.subtotal) + '</strong></td></tr></tbody></table>');

  // ===== 訂正（このツールの訂正。同じ書類番号で版を上げる） =====
  if (po.rev > 1) h.push('<p class="section-mark">■ 訂正</p><table class="box" cellspacing="0" cellpadding="0"><tr><td>本書は、' + jdate_(po.prevIssueDate) + '付け発注書（書類番号 ' + e(po.number) +
    (po.rev > 2 ? ' 第' + (po.rev - 1) + '版' : '') + '）を訂正し、これに代わるものです。<br>訂正の理由：' + e(po.reason) + '</td></tr></table>');

  // ===== 特約 =====
  if (special) h.push('<p class="section-mark">■ 特約</p><table class="box" cellspacing="0" cellpadding="0"><tr><td style="white-space:pre-wrap;">' + e(special) + '</td></tr></table>');

  // ===== 通知先 =====
  var vendorContact = (corp && v.contact ? '担当：' + v.contact : vname) + (v.email ? '　／　E-mail：' + v.email : '');
  var meContact = '担当：' + (s.staffName || po.staffEmail || s.companyName) + (s.staffPhone ? '　／　TEL：' + s.staffPhone : '') + (po.staffEmail ? '　／　E-mail：' + po.staffEmail : '');
  h.push('<p class="section-mark">■ 通知先</p><table class="summary compact">',
    '<tr><th>発注先（受注者）</th><td>' + e(vendorContact) + '</td></tr>',
    '<tr><th>発注元（当社）</th><td>' + e(meContact) + '</td></tr></table>',
    '<p style="font-size:9pt; color:#555;">本発注に関する通知その他の連絡は、上記の通知先に対して行うものとします。基本契約がある場合は、その通知条項に従います。</p>');

  // ===== 約款 =====
  h.push(String(parts.terms).split('%%ORDER_NO%%').join(e(po.number)));

  return '<!DOCTYPE html><html lang="ja"><head><meta charset="UTF-8"><title>' + e(po.number) + '</title>' + parts.style +
    '</head><body data-layout="po-v3-2026-10r6">' +
    (po.draft ? '<div style="border:2px solid #b42318;color:#b42318;padding:4px 8px;margin-bottom:6px;font-weight:700;text-align:center">下書き（まだ送っていません。⑥ で送ると、この内容で発行します。発注日はそのときの日付になります）</div>' : '') +
    h.join('\n') + '</body></html>';
}
