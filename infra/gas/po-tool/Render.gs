/**
 * 発注書作成ツール：発注書の Google ドキュメントと PDF を組む。
 * 1 ページ目：当事者 → 件名 →（訂正版）訂正の旨 → 明細の表 → 金額 → 取引の条件 → 承諾欄
 * 2 ページ目以降：仕様書（明細の行ごとに、タイトル設定の仕様の列）→ 特約 → 約款（設定の約款ドキュメントを写す）
 * 取適法・フリーランス法の明示事項（給付の内容・報酬の額・支払期日・受領の期日と場所・検査の期日・発注日・当事者）を 1 ページ目に出す。
 */

function yen_(n) { return '¥' + String(Math.round(n || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, ','); }
function jdate_(ymd) {
  if (!ymd) return '—';
  var p = String(ymd).split('-');
  return Number(p[0]) + '年' + Number(p[1]) + '月' + Number(p[2]) + '日';
}

/**
 * po：{ number, rev, issueDate(ymd), title(cfg), vendor, artists, lines, totals, subject, specialTerms, reason, prevIssueDate }
 * 返り値：{ docUrl, pdfUrl, docId, pdfId }
 */
function renderOrder_(po) {
  var s = getSettings_();
  var folder = DriveApp.getFolderById(po.title.outputFolderId || s.outputFolderId);
  var vname = vendorDisplayName_(po.vendor);
  var fileName = po.number + '_発注書_' + vname + (po.rev > 1 ? '_第' + po.rev + '版' : '');
  var doc = DocumentApp.create(fileName);
  var file = DriveApp.getFileById(doc.getId());
  file.moveTo(folder);

  var body = doc.getBody();
  body.setMarginTop(42).setMarginBottom(42).setMarginLeft(48).setMarginRight(48);
  var base = {}; base[DocumentApp.Attribute.FONT_FAMILY] = 'Noto Sans JP'; base[DocumentApp.Attribute.FONT_SIZE] = 9.5;
  body.setAttributes(base);

  function para(t, opt) {
    var p = body.appendParagraph(t || '');
    opt = opt || {};
    if (opt.size) p.setFontSize(opt.size);
    if (opt.bold) p.setBold(true);
    if (opt.align) p.setAlignment(opt.align);
    if (opt.heading) p.setHeading(opt.heading);
    p.setSpacingAfter(opt.after === undefined ? 2 : opt.after);
    return p;
  }
  function table(rows, opt) {
    var t = body.appendTable(rows);
    t.setBorderWidth(0.5).setBorderColor('#888888');
    opt = opt || {};
    for (var r = 0; r < t.getNumRows(); r++) {
      for (var c = 0; c < t.getRow(r).getNumCells(); c++) {
        var cell = t.getCell(r, c);
        cell.setPaddingTop(2).setPaddingBottom(2).setPaddingLeft(4).setPaddingRight(4);
        cell.editAsText().setFontSize(opt.size || 9);
        if ((opt.headRow && r === 0) || (opt.headCol && c === 0)) { cell.setBackgroundColor('#eeeeee'); cell.editAsText().setBold(true); }
        if (opt.right && opt.right.indexOf(c) >= 0 && r > 0) cell.getChild(0).asParagraph().setAlignment(DocumentApp.HorizontalAlignment.RIGHT);
      }
    }
    if (opt.widths) opt.widths.forEach(function (w, i) { if (w) t.setColumnWidth(i, w); });
    return t;
  }

  // ── 1 ページ目 ──
  body.getChild(0).asParagraph().setText('発注書' + (po.rev > 1 ? '（訂正版・第' + po.rev + '版）' : ''))
    .setAlignment(DocumentApp.HorizontalAlignment.CENTER).setFontSize(16).setBold(true);
  para('発注番号：' + po.number + (po.rev > 1 ? '（第' + po.rev + '版）' : '') + '　　発注日：' + jdate_(po.issueDate), { align: DocumentApp.HorizontalAlignment.RIGHT });

  var v = po.vendor;
  var vendorLines = [vname + (v.kind === '法人' ? '　御中' : '　様'), v.address || '', (v.contact ? '担当：' + v.contact + '　' : '') + (v.email || ''), v.invoiceNo ? '登録番号 ' + v.invoiceNo : ''].filter(String).join('\n');
  var meLines = [s.companyName, s.companyAddress, s.companyRep, '担当：' + (s.companyDept ? s.companyDept + '　' : '') + (po.staffEmail || '')].filter(String).join('\n');
  table([['発注先（受注者）', '発注者'], [vendorLines, meLines]], { headRow: true });
  if (v.kind === '法人' && po.artists.length) para('制作を担当する作家：' + po.artists.join('、'));

  para('件名：' + po.subject, { bold: true, size: 11, after: 4 });
  if (po.rev > 1) {
    para('本書は、' + jdate_(po.prevIssueDate) + '付け発注書（発注番号 ' + po.number + ' 第' + (po.rev - 1) + '版）を訂正し、これに代わるものです。訂正の理由：' + po.reason, { size: 9 });
  }

  // 明細（給付の内容・報酬・受領の期日）
  var rows = [['No.', '番号', '品目', '報酬（税抜）', 'ラフの期日', '納期', '支払期日']];
  po.lines.forEach(function (l, i) {
    rows.push([String(i + 1), l.itemNo || '—', l.itemName + (v.kind === '法人' && po.artists.length > 1 ? '（' + l.artist + '）' : ''), yen_(l.amount), l.rough ? jdate_(l.rough) : '—', jdate_(l.due), jdate_(l.payDue)]);
  });
  para('発注の内容（仕様は次ページの仕様書のとおり）', { bold: true, after: 2 });
  table(rows, { headRow: true, right: [3], widths: [22, 70, 147, 65, 65, 65, 65], size: 8.5 });

  var t = po.totals, money = [['報酬（税抜）', yen_(t.subtotal)], ['消費税（' + Math.round(Number(s.taxRate) * 100) + '%）', yen_(t.tax)], ['合計', yen_(t.total)]];
  if (t.withholding) { money.push(['源泉徴収税額', '−' + yen_(t.withholding)]); money.push(['差引のお支払額', yen_(t.net)]); }
  table(money, { headCol: true, right: [1], widths: [120, 100] });

  var d = po.title.defaults;
  var terms = [
    ['業務の内容', d.workType],
    ['納品の場所・方法', d.delivery],
    ['受領', '各品目の成果物を納品した日に受領します（納期に発注者の管理下にあるものは、その日に受領）'],
    ['検査', d.inspection],
    ['支払', '各品目の支払期日（明細のとおり。受領の日から 60 日以内）までに、受注者の指定口座へ振込（振込手数料は発注者負担）' + (v.bank ? '\n振込先：' + v.bank : '')],
    ['権利の帰属', d.rights],
    ['適用される法令', v.kind === '個人' ? '特定受託事業者に係る取引の適正化等に関する法律（フリーランス法）' : '製造委託等に係る中小受託事業者に対する代金の支払の遅延等の防止に関する法律（取適法）の対象となる場合は同法']
  ];
  para('取引の条件', { bold: true, after: 2 });
  table(terms, { headCol: true, widths: [90, 400] });

  para('');
  table([['受注者', '署名日', '署名'], [vname, '', '']], { headRow: true, widths: [200, 100, 190] }).getRow(1).setMinimumHeight(36);
  para(s.contractText, { size: 8.5 });

  // ── 2 ページ目：仕様書 ──
  body.appendPageBreak();
  para('仕様書（発注番号 ' + po.number + (po.rev > 1 ? ' 第' + po.rev + '版' : '') + '）', { bold: true, size: 12, after: 6 });
  po.lines.forEach(function (l, i) {
    para((i + 1) + '．' + (l.itemNo ? l.itemNo + '　' : '') + l.itemName + (po.artists.length > 1 || v.kind === '法人' ? '（作家：' + l.artist + '）' : ''), { bold: true, after: 2 });
    var srows = l.spec.length ? l.spec.map(function (x) { return [x.label, x.value]; }) : [['仕様', '—']];
    table(srows, { headCol: true, widths: [90, 400] });
  });

  var special = [d.specialTerms, po.specialTerms].filter(String).join('\n');
  if (special) { para(''); para('特約', { bold: true }); para(special); }

  // ── 約款 ──
  if (s.termsDocId) {
    body.appendPageBreak();
    appendDocBody_(body, s.termsDocId);
  }

  doc.saveAndClose();
  var pdf = folder.createFile(file.getAs(MimeType.PDF)).setName(fileName + '.pdf');
  return { docUrl: doc.getUrl(), docId: doc.getId(), pdfUrl: pdf.getUrl(), pdfId: pdf.getId() };
}

/** 別のドキュメントの本文を末尾に写す（約款）。 */
function appendDocBody_(body, docId) {
  var src;
  try { src = DocumentApp.openById(docId).getBody(); } catch (e) { throw new Error('約款のドキュメントを開けません。設定の「約款のドキュメント」を確かめてください'); }
  for (var i = 0; i < src.getNumChildren(); i++) {
    var el = src.getChild(i).copy(), type = el.getType();
    if (type === DocumentApp.ElementType.PARAGRAPH) body.appendParagraph(el.asParagraph());
    else if (type === DocumentApp.ElementType.TABLE) body.appendTable(el.asTable());
    else if (type === DocumentApp.ElementType.LIST_ITEM) body.appendListItem(el.asListItem());
  }
}
