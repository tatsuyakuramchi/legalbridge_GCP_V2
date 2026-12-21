/**
 * クラウドサイン（Web API）への送信と、状態の取り込み。
 * 送信：書類を作る → 宛先（相手方）を足す → PDF を付ける → 送信する。
 * 状態：毎朝（syncCloudSign を時間主導のトリガーで 7 時台に）送信済の行を見て、締結済・却下を台帳に戻す。
 * 状態の番号は、0 下書き／1 先方確認中／2 締結済／3 取消・却下 として読む。
 */
var CLOUDSIGN_API = 'https://api.cloudsign.jp';

function csToken_() {
  var res = UrlFetchApp.fetch(CLOUDSIGN_API + '/token?client_id=' + encodeURIComponent(prop_('CLOUDSIGN_CLIENT_ID', true)), { muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) throw new Error('クラウドサインに入れません（' + res.getResponseCode() + '）。CLOUDSIGN_CLIENT_ID を確かめてください');
  return JSON.parse(res.getContentText()).access_token;
}
function cs_(token, method, path, payload) {
  var res = UrlFetchApp.fetch(CLOUDSIGN_API + path, { method: method, headers: { Authorization: 'Bearer ' + token }, payload: payload, muteHttpExceptions: true });
  var code = res.getResponseCode();
  if (code < 200 || code >= 300) throw new Error('クラウドサインの呼び出しに失敗しました（' + method + ' ' + path + ' → ' + code + ' ' + res.getContentText().slice(0, 200) + '）');
  return res.getContentText() ? JSON.parse(res.getContentText()) : {};
}

/** 送信（起票した本人か法務）。範囲内か、承認済みの行だけ。通知書はメールで送って「通知済」にする。 */
function sendDoc(docNo) {
  lbAssertRequester_();
  var lock = lbLock_();
  try {
    var f = findDoc_(docNo);
    var rec = f.record;
    lbAssertOwner_(rec['作成者'], docNo);
    if (rec['状態'] !== STATUS.CREATED) throw new Error(docNo + ' は「' + rec['状態'] + '」です。送れるのは「作成済」（範囲内か、承認済み）だけです');
    if (!rec['相手方のメール']) throw new Error('相手方のメールがありません。LegalBridge の取引先に署名者のメールを登録して、一覧を書き出し直してください');
    var kind = kindByLabel_(rec['種類']);
    var pdf = DriveApp.getFileById(fileIdOf_(rec['PDF URL']));
    var title = docNo + ' ' + rec['種類'] + '（' + rec['相手方の名称'] + '）';
    if (!kind.sign) {
      MailApp.sendEmail({ to: rec['相手方のメール'], cc: prop_('NOTICE_CC'), subject: '【' + rec['種類'] + '】' + (rec['件名'] || title),
        name: prop_('NOTICE_FROM_NAME') || undefined, attachments: [pdf.getBlob()],
        body: rec['相手方の名称'] + ' 御中\n\n' + rec['種類'] + '（' + docNo + '）をお送りします。添付の PDF をご確認ください。\n' });
      updateDoc_(docNo, { '状態': STATUS.NOTIFIED, '締結日': Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy/MM/dd'), '送信依頼日時': now_(), '送信依頼者': me_() });
      return STATUS.NOTIFIED;
    }
    updateDoc_(docNo, { '状態': STATUS.REQUESTED, '送信依頼日時': now_(), '送信依頼者': me_() });
    var token = csToken_();
    var made = cs_(token, 'post', '/documents', { title: title, note: 'LegalBridge ' + docNo });
    cs_(token, 'post', '/documents/' + made.id + '/participants', { email: rec['相手方のメール'], name: rec['相手方の名称'] });
    cs_(token, 'post', '/documents/' + made.id + '/files', { name: pdf.getName(), uploadfile: pdf.getBlob() });
    cs_(token, 'post', '/documents/' + made.id, {});
    updateDoc_(docNo, { '状態': STATUS.SENT, 'クラウドサイン書類ID': made.id });
    return STATUS.SENT;
  } finally { lock.releaseLock(); }
}

/** 毎朝：送信済の行の状態をクラウドサインから取り、締結済・却下を台帳に戻す。締結済の PDF を Drive に置く。 */
function syncCloudSign() {
  var sh = sheet_(SHEET_LEDGER, LEDGER_COLS);
  var head = header_(sh);
  var rows = sh.getDataRange().getDisplayValues().slice(1);
  var token = null;
  rows.forEach(function (r) {
    var docNo = r[head.indexOf('書類番号')], id = r[head.indexOf('クラウドサイン書類ID')];
    if (!docNo || !id || r[head.indexOf('状態')] !== STATUS.SENT) return;
    try {
      token = token || csToken_();
      var d = cs_(token, 'get', '/documents/' + id);
      if (d.status === 2) {
        var patch = { '状態': STATUS.EXECUTED, '締結日': Utilities.formatDate(new Date(d.last_processed_at || Date.now()), 'Asia/Tokyo', 'yyyy/MM/dd') };
        var file = (d.files || [])[0];
        if (file) {
          var res = UrlFetchApp.fetch(CLOUDSIGN_API + '/documents/' + id + '/files/' + file.id, { headers: { Authorization: 'Bearer ' + token }, muteHttpExceptions: true });
          if (res.getResponseCode() === 200) {
            var signed = DriveApp.getFolderById(prop_('OUTPUT_FOLDER_ID', true)).createFile(res.getBlob().setName(docNo + '_締結済.pdf'));
            patch['PDF URL'] = signed.getUrl();
          }
        }
        updateDoc_(docNo, patch);
      } else if (d.status === 3) {
        updateDoc_(docNo, { '状態': STATUS.DECLINED, 'メモ（差戻し理由など）': 'クラウドサインで取消・却下' });
      }
    } catch (e) {
      updateDoc_(docNo, { 'メモ（差戻し理由など）': '状態を取れません：' + e.message });
    }
  });
}

/** 最初に 1 回：毎朝 7 時台に syncCloudSign を動かす（LegalBridge は 8 時台に台帳を読む）。 */
function installDailyTrigger() {
  assertApprover_();
  ScriptApp.getProjectTriggers().filter(function (t) { return t.getHandlerFunction() === 'syncCloudSign'; }).forEach(function (t) { ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('syncCloudSign').timeBased().atHour(7).everyDays(1).inTimezone('Asia/Tokyo').create();
}
