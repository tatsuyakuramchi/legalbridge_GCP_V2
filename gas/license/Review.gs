/**
 * 標準の範囲の判定と、法務の承認。
 * 範囲は LegalBridge の設定（ライセンス契約の台帳 › 標準の範囲）。一覧の「書き出し情報」から読む。
 * 範囲内 … 起票者がそのまま送信できる。範囲外 … 「承認待ち」にし、承認できる人（APPROVERS）が承認すると送信できる。
 */

function standard_() {
  var info = lbInfo();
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
  if (kind.key === 'EXTEND' || kind.key === 'RENEW' || (kind.key === 'AMEND' && record['新しい終了日'])) {
    var target = lbAgreement(record['対象の契約番号']);
    var ext = years_(target['満了日'], record['新しい終了日']);
    if (ext !== null && ext > st.termMaxYears + 0.01) reasons.push('延長が ' + Math.round(ext * 10) / 10 + ' 年（上限 ' + st.termMaxYears + ' 年）');
  }
  if (partner) {
    var base = record['対象の条件番号'] ? lbConditions().filter(function (c) { return c['条件番号'] === record['対象の条件番号']; })[0] : null;
    if (!base) reasons.push('対象の条件が選ばれていない');
    else {
      var needConsent = base['事前承諾'].indexOf('不要') < 0;
      // 契約のひな形で決まる：承諾が要る条件は承諾書だけ、通知でよい条件は通知書（承諾書でもよい）。
      if (needConsent && /_NOTICE$/.test(kind.key)) throw new Error('この条件は事前の承諾が要ります。通知書ではなく承諾書で起票してください');
      if (base['利用区分'].indexOf('OEM') < 0 && base['再許諾'] === '不可') throw new Error('この条件は再許諾できません');
      var r = num_(record['追加する相手先の料率（%）']);
      if (r !== null && r !== num_(base['料率（%）'])) reasons.push('相手先の料率 ' + r + '% が、いまの条件（' + base['料率（%）'] + '%）と違う');
    }
  }
  return { inRange: reasons.length === 0, reasons: reasons };
}

function approvers_() {
  return prop_('APPROVERS', true).split(/[,\s]+/).filter(String).map(function (s) { return s.toLowerCase(); });
}
function assertApprover_() {
  if (approvers_().indexOf(me_().toLowerCase()) < 0) throw new Error('承認できるのは法務（APPROVERS）だけです');
}

/** 承認（法務）：承認待ち → 作成済。起票者に知らせる。 */
function approveDoc(docNo) {
  assertApprover_();
  var f = findDoc_(docNo);
  if (f.record['状態'] !== STATUS.REVIEW) throw new Error(docNo + ' は「' + f.record['状態'] + '」です（承認待ちではありません）');
  updateDoc_(docNo, { '状態': STATUS.CREATED, '承認ルート': '承認 ' + me_() + ' ' + now_(), 'メモ（差戻し理由など）': '' });
  MailApp.sendEmail(f.record['作成者'], '【ライセンス契約】' + docNo + ' が承認されました',
    docNo + '（' + f.record['種類'] + '／' + f.record['相手方の名称'] + '）が承認されました。台帳のメニューから送信してください。');
}

/** 差戻し（法務）：承認待ち → 差戻し。理由を台帳に残し、起票者に知らせる。 */
function rejectDoc(docNo, reason) {
  assertApprover_();
  if (!reason) throw new Error('差戻しの理由を書いてください');
  var f = findDoc_(docNo);
  if (f.record['状態'] !== STATUS.REVIEW) throw new Error(docNo + ' は「' + f.record['状態'] + '」です（承認待ちではありません）');
  updateDoc_(docNo, { '状態': STATUS.REJECTED, 'メモ（差戻し理由など）': reason, '承認ルート': '差戻し ' + me_() + ' ' + now_() });
  MailApp.sendEmail(f.record['作成者'], '【ライセンス契約】' + docNo + ' が差し戻されました', '理由：' + reason);
}
