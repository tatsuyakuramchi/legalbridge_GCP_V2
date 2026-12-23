/**
 * 標準の範囲の判定と、法務の承認。
 * 範囲は LegalBridge の設定（ライセンス契約の台帳 › 標準の範囲）。一覧の「書き出し情報」から読む。
 * 範囲内 … 起票者がそのまま送信できる。範囲外 … 「承認待ち」にし、承認できる人（APPROVERS）が承認すると送信できる。
 */

function standard_() {
  var info = lbInfo_();
  var n = function (k, d) { var v = Number(info[k]); return info[k] === undefined || info[k] === '' || isNaN(v) ? d : v; };
  var b = function (k, d) { return info[k] === undefined || info[k] === '' ? d : info[k] === 'はい'; };
  return {
    rateMin: n('ライセンス：料率の下限（%）', 3), rateMax: n('ライセンス：料率の上限（%）', 10),
    mgMax: n('ライセンス：最低保証の上限（円）', 0), agMax: n('ライセンス：前払保証の上限（円）', 500000),
    termMaxYears: n('ライセンス：期間の上限（年）', 5), allowExclusive: b('ライセンス：独占を範囲内にする', false),
    reviewTermination: b('ライセンス：解除合意は法務が確認', true), reviewAmendment: b('ライセンス：条件変更は法務が確認', true)
  };
}

function num_(v) { var n = Number(String(v === undefined || v === null ? '' : v).replace(/[,，円%\s]/g, '')); return String(v || '') === '' || isNaN(n) ? null : n; }
function years_(from, to) {
  if (!from || !to) return null;
  return (new Date(to).getTime() - new Date(from).getTime()) / (365.25 * 86400000);
}

/** 「作品ID」のこの文字は、新しい作品（一覧に無い作品を、フォームで名前を入れて起票した行）。LegalBridge の取り込みも同じ文字で読む。 */
var NEW_WORK = '新規';
function workKey_(s) { return String(s === null || s === undefined ? '' : s).normalize('NFKC').replace(/\s+/g, '').toLowerCase(); }
/**
 * 新しい作品の行を整える（起票のとき）。
 *   同じ名前の作品が一覧にあれば、その作品ID に替える（二重に登録しない）。
 *   無ければ「新規」のまま残し、似た名前の作品を _newWork に付ける（判定で法務の確認に回し、理由に出す）。
 * 作品そのものは、締結済になったときに LegalBridge が登録する（このツールは作らない）。
 */
function resolveNewWorks_(conditions) {
  var works = null;
  conditions.forEach(function (c, i) {
    if (String(c['作品ID']) !== NEW_WORK) return;
    var title = String(c['作品'] || '').trim();
    if (!title) throw new Error('条件 ' + (i + 1) + ' 行目：新しい作品の名前を入れてください');
    works = works || lbWorks_();
    var key = workKey_(title);
    var same = works.filter(function (w) { return workKey_(w['作品名']) === key; });
    if (same.length === 1) { c['作品ID'] = same[0]['作品ID']; c['作品'] = same[0]['作品名']; return; }
    if (same.length > 1) throw new Error('条件 ' + (i + 1) + ' 行目：「' + title + '」という作品が一覧に ' + same.length + ' 件あります。検索から選んでください');
    var near = works.filter(function (w) { var k = workKey_(w['作品名']); return k.length >= 2 && (k.indexOf(key) >= 0 || key.indexOf(k) >= 0); })
      .slice(0, 5).map(function (w) { return w['作品名']; });
    c['作品'] = title;
    c._newWork = { title: title, near: near };
  });
}

/** 判定。{ inRange, reasons }。reasons は範囲外の理由（法務が見る）。 */
function judge_(kind, record, conditions) {
  var st = standard_();
  var reasons = [];
  if (kind.key === 'TERMINATE' && st.reviewTermination) reasons.push('解除合意は法務が確認する');
  // 変更合意書（AMEND）は、期間の延長・条件の変更・相手先の追加をまとめられる。法務の確認が要るのは条件（料率など）を変えるとき。
  var partner = /^(SUB|OEM)_/.test(kind.key) || (kind.key === 'AMEND' && Boolean(record['対象の条件番号']));
  if (kind.key === 'AMEND' && st.reviewAmendment && conditions.length) reasons.push('条件を変える合意は法務が確認する');
  if (kind.key === 'DECLINE') reasons.push('更新しない通知は法務が確認する');
  if (kind.key === 'TERMS' || kind.key === 'AMEND') {
    conditions.forEach(function (c, i) {
      var at = '条件 ' + (i + 1) + ' 行目：';
      if (c._newWork) reasons.push(at + '新しい作品「' + c._newWork.title + '」を登録する（作品の台帳に同じ作品が無いか確かめる' +
        (c._newWork.near.length ? '。似た名前：' + c._newWork.near.join('、') : '') + '）');
      var rate = num_(c['料率（%）']), mg = num_(c['最低保証（円）']), ag = num_(c['前払保証（円）']);
      if (rate !== null && (rate < st.rateMin || rate > st.rateMax)) reasons.push(at + '料率 ' + rate + '% が範囲（' + st.rateMin + '〜' + st.rateMax + '%）の外');
      if (mg !== null && mg > st.mgMax) reasons.push(at + '最低保証 ' + mg + ' 円が上限（' + st.mgMax + ' 円）を超える');
      if (ag !== null && ag > st.agMax) reasons.push(at + '前払保証 ' + ag + ' 円が上限（' + st.agMax + ' 円）を超える');
      if (c['独占'] === '独占' && !st.allowExclusive) reasons.push(at + '独占');
      if (kind.key === 'TERMS' && c['算定方式'] !== '売上×料率') reasons.push(at + '算定方式が「' + c['算定方式'] + '」（売上×料率 以外）');
    });
  }
  if (kind.key === 'TERMS') {
    var y = years_(record['開始日'], record['終了日']);
    if (y === null) reasons.push('許諾期間が入っていない');
    else if (y > st.termMaxYears + 0.01) reasons.push('許諾期間が ' + Math.round(y * 10) / 10 + ' 年（上限 ' + st.termMaxYears + ' 年）');
    if (!record['対象の契約番号']) reasons.push('基本契約がない（単体の契約になる）');
  }
  if (kind.key === 'AMEND' && record['新しい終了日']) {
    var target = lbAgreement_(record['対象の契約番号']);
    var ext = years_(target['満了日'], record['新しい終了日']);
    if (ext !== null && ext > st.termMaxYears + 0.01) reasons.push('延長が ' + Math.round(ext * 10) / 10 + ' 年（上限 ' + st.termMaxYears + ' 年）');
  }
  if (partner) {
    var base = record['対象の条件番号'] ? lbConditions_().filter(function (c) { return c['条件番号'] === record['対象の条件番号']; })[0] : null;
    if (!base) reasons.push('対象の条件が選ばれていない');
    else {
      var needConsent = base['事前承諾'].indexOf('不要') < 0;
      // 起票者が変更合意書か通知書かを選ぶ。承諾が要る条件を通知書にしたときは、必ず法務の承認を通す（LegalBridge はこの判定を見て取り込む）。
      if (needConsent && /_NOTICE$/.test(kind.key)) reasons.push('事前の承諾が要る条件に、通知書で相手先を足す（通知でよいか法務が確かめる）');
      if (base['利用区分'].indexOf('OEM') < 0 && base['再許諾'] === '不可') throw new Error('この条件は再許諾できません');
      var r = num_(record['追加する相手先の料率（%）']);
      if (r !== null && r !== num_(base['料率（%）'])) reasons.push('相手先の料率 ' + r + '% が、いまの条件（' + base['料率（%）'] + '%）と違う');
    }
  }
  return { inRange: reasons.length === 0, reasons: reasons };
}

function approvers_() {
  prop_('APPROVERS', true);
  return lbList_('APPROVERS');
}
function assertApprover_() {
  if (approvers_().indexOf(me_()) < 0) throw new Error('承認できるのは法務（APPROVERS）だけです');
}

/** 承認（法務）：承認待ち → 作成済。起票者に知らせる。 */
function approveDoc(docNo) {
  assertApprover_();
  var f = findDoc_(docNo);
  if (f.record['状態'] !== STATUS.REVIEW) throw new Error(docNo + ' は「' + f.record['状態'] + '」です（承認待ちではありません）');
  updateDoc_(docNo, { '状態': STATUS.CREATED, '承認ルート': '承認 ' + me_() + ' ' + now_(), 'メモ（差戻し理由など）': '' });
  MailApp.sendEmail(f.record['作成者'], '【ライセンス契約】' + docNo + ' が承認されました',
    docNo + '（' + f.record['種類'] + '／' + f.record['相手方の名称'] + '）が承認されました。起票の画面の「自分の起票」から送信してください。\n' + lbWebUrl_());
}

/** 差戻し（法務）：承認待ち → 差戻し。理由を台帳に残し、起票者に知らせる。 */
function rejectDoc(docNo, reason) {
  assertApprover_();
  if (!reason) throw new Error('差戻しの理由を書いてください');
  var f = findDoc_(docNo);
  if (f.record['状態'] !== STATUS.REVIEW) throw new Error(docNo + ' は「' + f.record['状態'] + '」です（承認待ちではありません）');
  updateDoc_(docNo, { '状態': STATUS.REJECTED, 'メモ（差戻し理由など）': reason, '承認ルート': '差戻し ' + me_() + ' ' + now_() });
  MailApp.sendEmail(f.record['作成者'], '【ライセンス契約】' + docNo + ' が差し戻されました', '理由：' + reason + '\n\n直すときは、起票の画面の「自分の起票」で取り消してから、起票し直してください。\n' + lbWebUrl_());
}
