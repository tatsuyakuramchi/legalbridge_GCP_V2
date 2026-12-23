/**
 * 書面を作る。ひな形（このプロジェクトの HTML ファイル templates/<種類のキー>.html）の {{見出しの名前}} を
 * 台帳の値に置き換え、HTML からそのまま PDF にする（Google ドキュメントは経由しない）。
 *   {{書類番号}} {{相手方の名称}} … 台帳の見出しそのまま
 *   {{相手方の住所}} {{相手方の代表者}} {{インボイス登録番号}} … 一覧の取引先から
 *   {{自社の名称}} {{自社の住所}} {{自社の代表者}} {{自社の担当}} … スクリプトのプロパティ COMPANY_NAME・COMPANY_ADDRESS・COMPANY_REP・COMPANY_CONTACT
 *   {{対象の契約の件名}} {{いまの満了日}} {{基本契約の表示}} … 一覧の契約（対象の契約番号）から
 *   {{対象の条件の名称}} {{追加する相手先の料率の表示}} … 一覧の条件（対象の条件番号）から
 *   {{○○の表示}} … 空のときの決まり文句を入れたもの（下の values）
 *   {{敬称}} … 法人は「御中」、個人は「様」
 *   表の行（<tr>）に {{条件:料率（%）}} の形で書くと、その行を条件の数だけ繰り返す
 *   {{条件一覧}} … 条件の行を 1 行ずつの文にしたもの。{{条件N:料率（%）}}（N は 1 から）でも書ける
 *   {{今日}} … 作成日
 *   {{#if 見出し}} … {{/if}} … 値が空でないときだけ出す（入れ子にできる）。変更合意書の項目の出し分けに使う
 *     {{期間の延長あり}} {{期間の更新あり}} {{条件の変更あり}} {{相手先の追加あり}} … 変更合意書にその項目があるとき「1」
 *   {{連番}} … 出てきた順に 01, 02, …（{{#if}} で消えた見出しは数えない）
 * 値は HTML として安全な形にして入れる（< > & を文字として出す。改行は <br>）。
 * ひな形のデザインは、アプリのひな形（infra/v3/templates）に寄せてある。変換（HTML → PDF）は Google の変換で、
 * flex・@page などは効かないので、ひな形は表（table）で組む。
 * 出来た PDF を手で直したいときは、直した PDF を Drive に置き、台帳の「PDF URL」をその URL に書き換えてから送信する。
 */
function buildDocument_(docNo) {
  var f = findDoc_(docNo);
  var kind = kindByLabel_(f.record['種類']);
  var folder = DriveApp.getFolderById(prop_('OUTPUT_FOLDER_ID', true));
  var name = docNo + '_' + f.record['種類'] + '_' + f.record['相手方の名称'];
  var values = {};
  Object.keys(f.record).forEach(function (k) { values[k] = f.record[k]; });
  if (f.record['取引先ID']) {
    var p = lbParty_(f.record['取引先ID']);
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
    var t = lbAgreement_(targetNo);
    values['対象の契約の件名'] = t['件名']; values['いまの満了日'] = t['満了日'] || '定めなし';
    values['基本契約の表示'] = '両者間の' + t['件名'] + '（契約番号　' + targetNo + '。以下「基本契約」という。）';
  } else {
    values['基本契約の表示'] = '【基本契約なし：法務が条項を補うこと】';
  }
  var base = f.record['対象の条件番号'] ? lbConditions_().filter(function (c) { return c['条件番号'] === f.record['対象の条件番号']; })[0] : null;
  values['対象の条件の名称'] = base ? base['名称'] : '';
  var pRate = f.record['追加する相手先の料率（%）'];
  // 入力が無いときの書き方。「本条件書」は変更合意書では指すものが無いので、どの書面でも通じる「対象の条件」で書く。
  values['追加する相手先の料率の表示'] = pRate !== '' && pRate != null ? pRate + '%'
    : (base && base['料率（%）'] !== '' ? base['料率（%）'] + '%（対象の条件のとおり）' : '対象の条件に定める料率のとおり');
  // 開始日が未定のとき：合意書は条項の書き方、通知書（当社からのお知らせ）は案内の書き方。
  values['追加の開始日の表示'] = f.record['追加の開始日'] || (kind.key === 'AMEND' ? '別途定める日' : '未定（決まり次第お知らせします）');
  values['販売名義の表示'] = f.record['販売名義'] || f.record['追加する相手先の名称'];
  values['新しい終了日の表示'] = f.record['新しい終了日'] || '変更なし';
  values['在庫販売期間の表示'] = f.record['在庫販売期間（か月）'] !== '' && Number(f.record['在庫販売期間（か月）']) > 0 ? f.record['在庫販売期間（か月）'] + 'か月' : 'なし';
  values['清算の内容の表示'] = f.record['清算の内容'] || '原契約の定めによる。';
  var conds = conditionsOf_(docNo);
  // 表に出す形：算定の基礎（入っていなければ算定方式）と、料率または定額。
  conds.forEach(function (c) {
    c['算定の基礎'] = c['計算の基礎'] || c['算定方式'];
    c['料率・額'] = c['料率（%）'] !== '' && c['料率（%）'] !== undefined ? c['料率（%）'] + '%'
      : c['定額（円）'] ? Number(String(c['定額（円）']).replace(/[,，]/g, '')).toLocaleString('ja-JP') + '円' : c['単価（円）'] ? '単価 ' + c['単価（円）'] + '円' : '';
  });
  // 期間の章は 2 通り：自動更新でない契約は「期間の延長」、自動更新の契約は「期間の更新」（終了日を決め直す確認）。
  var autoRenew = Boolean(targetNo) && lbAgreement_(targetNo)['自動更新'] === 'あり';
  values['期間の延長あり'] = f.record['新しい終了日'] && !autoRenew ? '1' : '';
  values['期間の更新あり'] = f.record['新しい終了日'] && autoRenew ? '1' : '';
  values['条件の変更あり'] = conds.length ? '1' : '';
  values['相手先の追加あり'] = f.record['追加する相手先の名称'] ? '1' : '';
  values['追加の区分'] = String(f.record['取引モデル']).indexOf('OEM') >= 0 ? '販売者（他社販売（OEM））' : '再許諾先';
  values['追加先の一覧'] = String(f.record['取引モデル']).indexOf('OEM') >= 0 ? '販売者の一覧（別紙に定めがあるときは当該別紙）' : '再許諾先の一覧（別紙3があるときは別紙3）';
  var terms = termsWords_(conds);
  values['報告の表示'] = terms.report; values['支払条件の表示'] = terms.pay;
  values['条件一覧'] = conds.map(function (c, i) {
    return (i + 1) + '. ' + [c['作品'], c['利用区分'], c['独占'], c['算定方式'], c['料率（%）'] && ('料率 ' + c['料率（%）'] + '%'),
      c['最低保証（円）'] && ('最低保証 ' + c['最低保証（円）'] + ' 円'), c['前払保証（円）'] && ('前払保証 ' + c['前払保証（円）'] + ' 円'),
      c['地域'] && ('地域 ' + c['地域']), c['言語'] && ('言語 ' + c['言語']), c['適用開始日'] && (c['適用開始日'] + ' から')].filter(String).join('／');
  }).join('\n');
  conds.forEach(function (c, i) { Object.keys(c).forEach(function (k) { values['条件' + (i + 1) + ':' + k] = c[k]; }); });
  var template = HtmlService.createHtmlOutputFromFile('templates/' + kind.key).getContent();
  var html = fillTemplate_(template, values, conds);
  var pdf = folder.createFile(Utilities.newBlob('', 'text/html', name + '.html').setDataFromString(html, 'UTF-8').getAs('application/pdf').setName(name + '.pdf'));
  // 作り直したときは、前の PDF をゴミ箱へ（送信前だけ作り直せる）。
  var old = f.record['PDF URL'];
  if (old) { try { DriveApp.getFileById(fileIdOf_(old)).setTrashed(true); } catch (e) { /* 手で置き換えた・消した PDF は触らない */ } }
  updateDoc_(docNo, { 'GoogleドキュメントURL': '', 'PDF URL': pdf.getUrl() });
  return { pdfId: pdf.getId(), name: name };
}

/** 値を HTML に入れられる形にする。 */
function escapeHtml_(v) {
  return String(v === null || v === undefined ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/\r?\n/g, '<br>');
}

/**
 * ひな形の HTML に値を入れる（GAS の機能を使わない。ひな形と一緒に手元で確かめられる）。
 *   0. {{#if 見出し}}…{{/if}} を、値が空なら消す
 *   1. {{条件:見出し}} のある <tr> を、条件の数だけ繰り返す（条件が無ければ行を消す）
 *   2. {{見出し}} を値に置き換える
 *   3. 残った {{…}} は空にする
 */
/**
 * 個別条件書の「報告・支払」に入れる言葉。報告の周期と支払条件は条件の行（作品ごと）にあるので、
 * 全部同じなら 1 つの言い方に、作品で違えば作品ごとに並べる。入っていなければ空（基本契約の定めだけになる）。
 */
function termsWords_(conds) {
  var CYCLE = { '四半期': '四半期ごと', '半期': '半期ごと', '年': '1年ごと', '月': '毎月' };
  var cycleOf = function (v) { return !v ? '' : /製造|印刷|増刷/.test(v) ? '対象製品の製造又は印刷のたび' : (CYCLE[v] || v); };
  var perWork = function (col, word) {
    var seen = {}, out = [];
    (conds || []).forEach(function (c) {
      var v = word(String(c[col] || '').trim()); if (!v) return;
      var k = c['作品'] + '\n' + v; if (seen[k]) return; seen[k] = true; out.push({ work: c['作品'], v: v });
    });
    var same = out.every(function (x) { return x.v === out[0].v; });
    return { list: out, same: same };
  };
  var r = perWork('報告の周期', cycleOf), p = perWork('支払条件', function (v) { return v; });
  var each = function (x) { return x.list.map(function (o) { return o.work + '：' + o.v; }).join('、'); };
  return {
    report: !r.list.length ? '' : r.same ? r.list[0].v + 'に、' : '対象著作物ごとに次の周期で（' + each(r) + '）、',
    pay: !p.list.length ? '' : p.same ? '支払条件は、' + p.list[0].v + 'とする。' : '支払条件は、対象著作物ごとに次のとおりとする（' + each(p) + '）。'
  };
}

function fillTemplate_(template, values, conds) {
  // 入れ子に対応する：中に {{#if}} を含まない（いちばん内側の）ものから順に片付ける。
  // 外側から当てると、外側の {{#if}} が内側の {{/if}} で閉じてしまい、章の後ろ半分が残る。
  var html = template, before, IF = /\{\{#if ([^}]*)\}\}((?:(?!\{\{#if )[\s\S])*?)\{\{\/if\}\}/g;
  do {
    before = html;
    html = html.replace(IF, function (_, k, inner) { var v = values[k]; return v === undefined || v === null || v === '' ? '' : inner; });
  } while (html !== before);
  html = html.replace(/<tr\b[^>]*>[\s\S]*?<\/tr>/g, function (row) {
    if (row.indexOf('{{条件:') < 0) return row;
    return (conds || []).map(function (c) {
      return row.replace(/\{\{条件:([^}]*)\}\}/g, function (_, k) { return escapeHtml_(c[k]); });
    }).join('\n');
  });
  var n = 0;
  html = html.replace(/\{\{連番\}\}/g, function () { n += 1; return (n < 10 ? '0' : '') + n; });
  html = html.replace(/\{\{([^}]*)\}\}/g, function (_, k) { return escapeHtml_(values[k]); });
  return html;
}

/** PDF URL から Drive のファイル ID を取り出す。 */
function fileIdOf_(url) {
  var m = /[-\w]{25,}/.exec(String(url || ''));
  if (!m) throw new Error('PDF がまだありません。先に書面を作ってください');
  return m[0];
}
