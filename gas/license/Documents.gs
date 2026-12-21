/**
 * 書面を作る。ひな形（Google ドキュメント）を写し、{{見出しの名前}} を台帳の値に置き換えて PDF にする。
 *   {{書類番号}} {{相手方の名称}} … 台帳の見出しそのまま
 *   {{相手方の住所}} {{相手方の代表者}} {{インボイス登録番号}} … 一覧の取引先から
 *   {{条件一覧}} … 条件の行を 1 行ずつの文にしたもの（表にしたいときは、ひな形に表を置き {{条件N:料率（%）}} の形で書く。N は 1 から）
 *   {{今日}} … 作成日
 */
function buildDocument_(docNo) {
  var f = findDoc_(docNo);
  var kind = kindByLabel_(f.record['種類']);
  var templateId = prop_('TEMPLATE_' + kind.key, true);
  var folder = DriveApp.getFolderById(prop_('OUTPUT_FOLDER_ID', true));
  var name = docNo + '_' + f.record['種類'] + '_' + f.record['相手方の名称'];
  var copy = DriveApp.getFileById(templateId).makeCopy(name, folder);
  var doc = DocumentApp.openById(copy.getId());
  var body = doc.getBody();
  var values = {};
  Object.keys(f.record).forEach(function (k) { values[k] = f.record[k]; });
  if (f.record['取引先ID']) {
    var p = lbParty(f.record['取引先ID']);
    values['相手方の住所'] = p['住所']; values['相手方の代表者'] = [p['代表者の肩書'], p['代表者']].filter(String).join('　');
    values['インボイス登録番号'] = p['インボイス登録番号']; values['相手方の担当者'] = p['担当者'];
  }
  values['今日'] = Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy年M月d日');
  var conds = conditionsOf_(docNo);
  values['条件一覧'] = conds.map(function (c, i) {
    return (i + 1) + '. ' + [c['作品'], c['利用区分'], c['独占'], c['算定方式'], c['料率（%）'] && ('料率 ' + c['料率（%）'] + '%'),
      c['最低保証（円）'] && ('最低保証 ' + c['最低保証（円）'] + ' 円'), c['前払保証（円）'] && ('前払保証 ' + c['前払保証（円）'] + ' 円'),
      c['地域'] && ('地域 ' + c['地域']), c['言語'] && ('言語 ' + c['言語']), c['適用開始日'] && (c['適用開始日'] + ' から')].filter(String).join('／');
  }).join('\n');
  conds.forEach(function (c, i) { Object.keys(c).forEach(function (k) { values['条件' + (i + 1) + ':' + k] = c[k]; }); });
  Object.keys(values).forEach(function (k) {
    body.replaceText('\\{\\{' + k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\}\\}', String(values[k] || ''));
  });
  // 使わなかった差し込み（条件の行が足りない分など）は空にする。
  body.replaceText('\\{\\{[^}]*\\}\\}', '');
  doc.saveAndClose();
  var pdf = folder.createFile(copy.getAs('application/pdf').setName(name + '.pdf'));
  updateDoc_(docNo, { 'GoogleドキュメントURL': copy.getUrl(), 'PDF URL': pdf.getUrl() });
  return { docId: copy.getId(), pdfId: pdf.getId(), name: name };
}

/** PDF URL から Drive のファイル ID を取り出す。 */
function fileIdOf_(url) {
  var m = /[-\w]{25,}/.exec(String(url || ''));
  if (!m) throw new Error('PDF がまだありません。先に書面を作ってください');
  return m[0];
}
