/**
 * 書面を作る。ひな形（Google ドキュメント）を写し、{{見出しの名前}} を台帳の値に置き換えて PDF にする。
 *   {{書類番号}} {{相手方の名称}} … 台帳の見出しそのまま
 *   {{相手方の住所}} {{相手方の代表者}} {{インボイス登録番号}} … 一覧の取引先から
 *   {{自社の名称}} {{自社の住所}} {{自社の代表者}} {{自社の担当}} … スクリプトのプロパティ COMPANY_NAME・COMPANY_ADDRESS・COMPANY_REP・COMPANY_CONTACT
 *   {{対象の契約の件名}} {{いまの満了日}} {{基本契約の表示}} … 一覧の契約（対象の契約番号）から
 *   {{対象の条件の名称}} {{追加する相手先の料率の表示}} … 一覧の条件（対象の条件番号）から
 *   {{○○の表示}} … 空のときの決まり文句を入れたもの（下の values）
 *   {{敬称}} … 法人は「御中」、個人は「様」
 *   表の行に {{条件:料率（%）}} の形で書くと、その行を条件の数だけ繰り返す（fillConditionRows_）
 *   {{条件一覧}} … 条件の行を 1 行ずつの文にしたもの。{{条件N:料率（%）}}（N は 1 から）でも書ける
 *   {{今日}} … 作成日
 * ひな形の元は gas/license/templates/*.html（Google ドキュメントに変換して使う。docs/v3-license-ledger.md）。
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
    values['敬称'] = p['区分'] === '個人' ? '様' : '御中';
  }
  values['今日'] = Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy年M月d日');
  values['敬称'] = values['敬称'] || '御中';
  values['自社の名称'] = prop_('COMPANY_NAME', true); values['自社の住所'] = prop_('COMPANY_ADDRESS'); values['自社の代表者'] = prop_('COMPANY_REP');
  values['自社の担当'] = prop_('COMPANY_CONTACT') || f.record['作成者'];
  var targetNo = f.record['対象の契約番号'];
  if (targetNo) {
    var t = lbAgreement(targetNo);
    values['対象の契約の件名'] = t['件名']; values['いまの満了日'] = t['満了日'] || '定めなし';
    values['基本契約の表示'] = '両者間の' + t['件名'] + '（契約番号　' + targetNo + '。以下「基本契約」という。）';
  } else {
    values['基本契約の表示'] = '【基本契約なし：法務が条項を補うこと】';
  }
  var base = f.record['対象の条件番号'] ? lbConditions().filter(function (c) { return c['条件番号'] === f.record['対象の条件番号']; })[0] : null;
  values['対象の条件の名称'] = base ? base['名称'] : '';
  var pRate = f.record['追加する相手先の料率（%）'];
  values['追加する相手先の料率の表示'] = pRate !== '' && pRate != null ? pRate + '%' : (base && base['料率（%）'] !== '' ? base['料率（%）'] + '%（本条件書の条件のとおり）' : '本条件書の条件のとおり');
  values['追加の開始日の表示'] = f.record['追加の開始日'] || '未定（決まり次第お知らせします）';
  values['販売名義の表示'] = f.record['販売名義'] || f.record['追加する相手先の名称'];
  values['新しい終了日の表示'] = f.record['新しい終了日'] || '変更なし';
  values['在庫販売期間の表示'] = f.record['在庫販売期間（か月）'] !== '' && Number(f.record['在庫販売期間（か月）']) > 0 ? f.record['在庫販売期間（か月）'] + 'か月' : 'なし';
  values['清算の内容の表示'] = f.record['清算の内容'] || '原契約の定めによる。';
  var conds = conditionsOf_(docNo);
  fillConditionRows_(body, conds);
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

/**
 * 表の行に {{条件:見出し}} があれば、その行を条件の数だけ繰り返して値を入れる。条件が無ければ行を消す。
 */
function fillConditionRows_(body, conds) {
  var tables = body.getTables();
  for (var ti = 0; ti < tables.length; ti++) {
    var table = tables[ti];
    for (var ri = table.getNumRows() - 1; ri >= 0; ri--) {
      var row = table.getRow(ri);
      if (row.getText().indexOf('{{条件:') < 0) continue;
      for (var ci = 0; ci < conds.length; ci++) {
        var copy = table.insertTableRow(ri + ci, row.copy());
        Object.keys(conds[ci]).forEach(function (k) {
          copy.replaceText('\\{\\{条件:' + k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\}\\}', String(conds[ci][k] === '' || conds[ci][k] == null ? '' : conds[ci][k]));
        });
        copy.replaceText('\\{\\{条件:[^}]*\\}\\}', '');
      }
      table.removeRow(ri + conds.length);
    }
  }
}

/** PDF URL から Drive のファイル ID を取り出す。 */
function fileIdOf_(url) {
  var m = /[-\w]{25,}/.exec(String(url || ''));
  if (!m) throw new Error('PDF がまだありません。先に書面を作ってください');
  return m[0];
}
