/**
 * 発注書作成ツール：発注書の PDF を作る。
 * 組み方は PoHtml.gs（発注台帳アプリの発注書と同じ HTML・CSS・約款）。ここでは HTML を PDF にして出力フォルダに置くだけ。
 * Google ドキュメントは作らない（直すときは訂正・再発行で次の版を出す）。
 */

/** 返り値：{ docUrl: ''（作らない）, pdfUrl, pdfId } */
function renderOrder_(po) {
  var s = getSettings_();
  var folder = DriveApp.getFolderById(po.title.outputFolderId || s.outputFolderId);
  var fileName = po.number + '_発注書_' + vendorDisplayName_(po.vendor) + (po.rev > 1 ? '_第' + po.rev + '版' : '');
  var html = renderOrderHtml_(po);
  var pdfBlob = Utilities.newBlob(html, MimeType.HTML, fileName + '.html').getAs(MimeType.PDF).setName(fileName + '.pdf');
  var pdf = folder.createFile(pdfBlob);
  return { docUrl: '', docId: '', pdfUrl: pdf.getUrl(), pdfId: pdf.getId() };
}

/** 管理者の確認用：見本の発注書を 1 通、PDF にして出力フォルダに置く（台帳には書かない）。 */
function renderSample_() {
  var s = getSettings_();
  var po = {
    number: (s.numberPrefix || 'ARC-POX') + '-見本', rev: 1, issueDate: todayYmd_(),
    title: { name: '見本', defaults: { specialTerms: '' }, outputFolderId: '' },
    vendor: { key: 'S', name: '見本 太郎', kind: '個人', address: '東京都（見本）', email: 'sample@example.com', withholding: true, bank: '見本銀行 本店　普通 0000000　名義: ミホン タロウ' },
    artists: ['見本 太郎'], subject: '見本 イラスト制作（見本）', specialTerms: '', reason: '', staffEmail: Session.getActiveUser().getEmail(),
    lines: [{ itemNo: 'S-001', itemName: '見本のカード', artist: '見本 太郎', amount: 50000, rough: todayYmd_(), due: todayYmd_(), payDue: todayYmd_(),
      spec: [{ label: 'イラスト指定', value: '見本の指定です。' }] }],
    totals: Lib.totals([{ amount: 50000 }], { taxRate: Number(s.taxRate), withholding: true })
  };
  return renderOrder_(po);
}
