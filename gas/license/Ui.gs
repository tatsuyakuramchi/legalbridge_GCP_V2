/**
 * メニュー（法務）と、起票の画面（事業部。ウェブアプリ）の受け口。
 * 画面から呼べるのは getFormData・createDoc・myDocs・sendDoc・cancelDoc・docPdf（と法務の approveDoc・rejectDoc）。
 * どれも先頭で、開いた人が起票できる人か・その書類の持ち主かを確かめる（gas/shared/WebApp.gs）。
 */

/** 起票の画面（ウェブアプリ）。導入は「自分として実行」「組織内の全員」。 */
function doGet() {
  try { lbAssertRequester_(); }
  catch (e) {
    return HtmlService.createHtmlOutput('<p style="font-family:sans-serif;margin:24px">' + escapeHtml_(e.message) + '</p>').setTitle('ライセンス契約の起票');
  }
  return HtmlService.createHtmlOutputFromFile('Form').setTitle('ライセンス契約の起票').addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

function onOpen() {
  SpreadsheetApp.getUi().createMenu('ライセンス契約')
    .addItem('新しく起票する', 'showForm')
    .addSeparator()
    .addItem('選んだ行を送信する', 'menuSend')
    .addItem('選んだ行の書面を作り直す', 'menuRebuild')
    .addItem('選んだ行を取り消す', 'menuCancel')
    .addSeparator()
    .addItem('（法務）選んだ行を承認する', 'menuApprove')
    .addItem('（法務）選んだ行を差し戻す', 'menuReject')
    .addSeparator()
    .addItem('クラウドサインの状態をいま取り込む', 'syncCloudSign')
    .addItem('（最初に 1 回）シートを用意する', 'setupSheets')
    .addItem('（最初に 1 回）毎朝の取り込みを入れる', 'installDailyTrigger')
    .addToUi();
}

function showForm() {
  SpreadsheetApp.getUi().showModalDialog(HtmlService.createHtmlOutputFromFile('Form').setWidth(920).setHeight(680), 'ライセンス契約の起票');
}

/** 起票の画面が最初に読む。選択肢は LegalBridge の一覧から。 */
function getFormData() {
  var me = lbAssertRequester_();
  // 事業が空の古い契約も出す（ライセンスの条件が載っていれば、一覧が license として書き出す）。業務委託・売買・その他は出さない。
  var license = function (a) { return a['事業'] === 'license' || a['事業'] === 'hybrid' || a['事業'] === ''; };
  return {
    me: me, staff: lbIsStaff_(me),
    kinds: KINDS.map(function (k) { return { key: k.key, label: k.label, sign: k.sign }; }),
    parties: lbParties_().map(function (p) { return { id: p['取引先ID'], name: p['名称'], email: p['メール'], masters: p['有効な基本契約'] }; }),
    agreements: lbAgreements_().filter(license).map(function (a) {
      return { no: a['契約番号'], title: a['件名'], partyId: a['取引先ID'], party: a['取引先'], kind: a['種別'], end: a['満了日'], status: a['状態'], autoRenew: a['自動更新'] };
    }),
    // 基本契約の欄に出すもの：締結済の基本契約は、事業を問わず出す（業務委託の基本契約の下でライセンスの条件書を結ぶことがある）。
    masters: lbAgreements_().filter(function (a) { return a['種別'] === '基本契約' && a['状態'] === '締結済'; }).map(function (a) {
      return { no: a['契約番号'], title: a['件名'], partyId: a['取引先ID'], domain: a['事業'], end: a['満了日'], autoRenew: a['自動更新'] };
    }),
    conditions: lbConditions_().map(function (c) {
      return { no: c['条件番号'], agreementNo: c['契約番号'], partyId: c['取引先ID'], work: c['作品'], name: c['名称'], rate: c['料率（%）'],
               usage: c['利用区分'], sublicensable: c['再許諾'], consent: c['事前承諾'] };
    }),
    works: lbWorks_().map(function (w) { return { id: w['作品ID'], title: w['作品名'] }; }),
    standard: standard_(), stale: lbDirectoryStaleNote_(36)
  };
}

function selectedDocNo_() {
  var sh = SpreadsheetApp.getActiveSheet();
  if (sh.getName() !== SHEET_LEDGER) throw new Error('シート「台帳」で行を選んでください');
  var row = sh.getActiveCell().getRow();
  var docNo = sh.getRange(row, header_(sh).indexOf('書類番号') + 1).getDisplayValue();
  if (row < 2 || !docNo) throw new Error('書類番号のある行を選んでください');
  return docNo;
}
function tell_(fn) {
  var ui = SpreadsheetApp.getUi();
  try { var msg = fn(); if (msg) ui.alert(msg); } catch (e) { ui.alert(e.message); }
}
function menuSend() { tell_(function () { var d = selectedDocNo_(); return d + ' を「' + sendDoc(d) + '」にしました'; }); }
function menuRebuild() {
  tell_(function () {
    var d = selectedDocNo_();
    var st = findDoc_(d).record['状態'];
    if ([STATUS.CREATED, STATUS.REVIEW, STATUS.REJECTED].indexOf(st) < 0) throw new Error('送信したあとの書面は作り直せません（' + st + '）');
    buildDocument_(d);
    return d + ' の書面を作り直しました';
  });
}
function menuCancel() { tell_(function () { var d = selectedDocNo_(); cancelDoc(d); return d + ' を取り消しました'; }); }

/** 取消（起票した本人か法務）。送信する前だけ。 */
function cancelDoc(docNo) {
  lbAssertRequester_();
  var lock = lbLock_();
  try {
    var rec = findDoc_(docNo).record;
    var me = lbAssertOwner_(rec['作成者'], docNo);
    if ([STATUS.CREATED, STATUS.REVIEW, STATUS.REJECTED].indexOf(rec['状態']) < 0) throw new Error('送信したあとは取り消せません（' + rec['状態'] + '）。法務に依頼してください');
    updateDoc_(docNo, { '状態': STATUS.CANCELED, 'メモ（差戻し理由など）': '取消 ' + me + ' ' + now_() });
    return STATUS.CANCELED;
  } finally { lock.releaseLock(); }
}

/** 自分の起票の一覧（新しい順）。法務が all=true で開くと全員の分。台帳の中身のうち、画面に要る列だけ返す。 */
function myDocs(all) {
  var me = lbAssertRequester_();
  var everyone = all && lbIsStaff_(me);
  var sh = sheet_(SHEET_LEDGER, LEDGER_COLS);
  var head = header_(sh);
  var at = function (h) { return head.indexOf(h); };
  return sh.getDataRange().getDisplayValues().slice(1)
    .filter(function (r) { return r[at('書類番号')] && (everyone || String(r[at('作成者')]).toLowerCase() === me); })
    .map(function (r) {
      var kind = KINDS.filter(function (k) { return k.label === r[at('種類')]; })[0];
      return { docNo: r[at('書類番号')], kind: r[at('種類')], sign: kind ? kind.sign : true, created: r[at('作成日時')], creator: r[at('作成者')],
               party: r[at('相手方の名称')], title: r[at('件名')], targetNo: r[at('対象の契約番号')], status: r[at('状態')],
               reasons: r[at('判定の理由')], note: r[at('メモ（差戻し理由など）')], hasPdf: !!r[at('PDF URL')] };
    }).reverse().slice(0, 200);
}

/** 書面の PDF（起票した本人か法務）。フォルダを共有しないので、中身を画面に渡す。 */
function docPdf(docNo) {
  lbAssertRequester_();
  var rec = findDoc_(docNo).record;
  lbAssertOwner_(rec['作成者'], docNo);
  if (!rec['PDF URL']) throw new Error(docNo + ' の書面がまだありません');
  return lbFileForBrowser_(fileIdOf_(rec['PDF URL']));
}
function menuApprove() { tell_(function () { var d = selectedDocNo_(); approveDoc(d); return d + ' を承認しました'; }); }
function menuReject() {
  tell_(function () {
    var d = selectedDocNo_();
    var res = SpreadsheetApp.getUi().prompt('差戻しの理由', SpreadsheetApp.getUi().ButtonSet.OK_CANCEL);
    if (res.getSelectedButton() !== SpreadsheetApp.getUi().Button.OK) return '';
    rejectDoc(d, res.getResponseText());
    return d + ' を差し戻しました';
  });
}

/**
 * 事業部が選ぶ「やりたいこと」（5 つ）から、書面の種類（KINDS）を決める。画面（Form.html の kind()）と同じ規則。
 *   NEW     … 個別条件書
 *   EXTEND  … 変更合意書（期間の延長。自動更新の契約は「期間の更新」の章になる）
 *   AMEND   … 変更合意書（条件の変更）
 *   END     … 満了で終える（endMode=DECLINE。自動更新の契約だけ）は不更新通知、途中で終える は解除合意
 *   PARTNER … 選んだ条件の事前承諾が「要」なら変更合意書（署名で承諾）、「不要」なら通知書（再許諾／OEM は条件の利用区分）
 * 期間を延ばす・条件を変える・再許諾先の追加 は同時に選べる（input.also）。いくつ選んでも 1 通の変更合意書（AMEND）で、選んだ項目が章になる。
 * 両者が署名するので、再許諾先・OEM先の追加はその署名で承諾を受ける（通知書・承諾書は作らない）。
 * input.kind（KINDS の key）が直に来たら、それを使う。
 */
function actionsOf_(input) {
  var out = [input.purpose];
  if (['EXTEND', 'AMEND', 'PARTNER'].indexOf(input.purpose) >= 0) {
    (input.also || []).forEach(function (a) { if (['EXTEND', 'AMEND', 'PARTNER'].indexOf(a) >= 0 && out.indexOf(a) < 0) out.push(a); });
  }
  return out;
}
function resolveKind_(input) {
  if (input.kind) return kindByKey_(input.kind);
  var p = input.purpose;
  var acts = actionsOf_(input);
  if (acts.length > 1 || p === 'EXTEND') return kindByKey_('AMEND');
  if (p === 'NEW') return kindByKey_('TERMS');
  if (p === 'AMEND') return kindByKey_('AMEND');
  var target = input.targetNo ? lbAgreement_(input.targetNo) : null;
  if (!target) throw new Error('対象の契約を選んでください');
  var auto = target['自動更新'] === 'あり';
  if (p === 'END') {
    if (input.endMode !== 'DECLINE') return kindByKey_('TERMINATE');
    if (!auto) throw new Error('この契約は自動更新ではないので、満了日で終わります（不更新の通知は要りません）');
    return kindByKey_('DECLINE');
  }
  if (p === 'PARTNER') {
    var no = (input.fields || {})['対象の条件番号'];
    var base = lbConditions_().filter(function (c) { return c['条件番号'] === no && c['契約番号'] === input.targetNo; })[0];
    if (!base) throw new Error('対象の条件を選んでください（この契約に、再許諾／OEM の条件がありません）');
    // 起票者が選ぶ（input.partnerDoc：AMEND＝変更合意書／NOTICE＝通知書）。選んでいなければ、事前承諾が要る条件は変更合意書、通知でよい条件は通知書。
    var doc = input.partnerDoc === 'AMEND' || input.partnerDoc === 'NOTICE' ? input.partnerDoc : (base['事前承諾'].indexOf('不要') < 0 ? 'AMEND' : 'NOTICE');
    if (doc === 'AMEND') return kindByKey_('AMEND');
    return kindByKey_((base['利用区分'].indexOf('OEM') >= 0 ? 'OEM' : 'SUB') + '_NOTICE');
  }
  throw new Error('やりたいことが読めません（' + p + '）');
}

/**
 * 起票（画面から）。採番 → 台帳と条件の行を書く → 範囲を判定 → 書面を作る。
 * input = { purpose, also: [同時に行うこと], endMode, partyId, targetNo, fields: { 見出し: 値 }, conditions: [{ 見出し: 値 }] }
 */
function createDoc(input) {
  var me = lbAssertRequester_();
  var kind = resolveKind_(input);
  var fields = input.fields || {};
  var conditions = input.conditions || [];
  var lock = lbLock_();
  var docNo;
  try {
    var target = input.targetNo ? lbAgreement_(input.targetNo) : null;
    if (kind.key !== 'TERMS' && !target) throw new Error('対象の契約を選んでください');
    var party = lbParty_(kind.key === 'TERMS' ? input.partyId : target['取引先ID']);
    if (kind.key === 'TERMS' && target && String(target['取引先ID']) !== String(party['取引先ID'])) throw new Error('基本契約の相手先が違います');
    if (kind.key === 'TERMS' && !conditions.length) throw new Error('条件を 1 行以上入れてください');
    var acts = input.purpose ? actionsOf_(input) : [];
    if (acts.indexOf('EXTEND') >= 0 && !fields['新しい終了日']) throw new Error('新しい終了日を入れてください');
    if (acts.indexOf('AMEND') >= 0 && !conditions.length) throw new Error('変える条件を 1 行以上入れてください');
    if (acts.indexOf('PARTNER') >= 0 && !fields['対象の条件番号']) throw new Error('対象の条件を選んでください（この契約に、再許諾／OEM の条件がありません）');
    if (acts.indexOf('PARTNER') >= 0 && !fields['追加する相手先の取引先ID'] && !fields['追加する相手先の名称']) throw new Error('追加する相手先を入れてください');
    var record = { '種類': kind.label, '作成日時': now_(), '作成者': me, '取引先ID': party['取引先ID'], '相手方の名称': party['名称'],
                   '相手方のメール': party['メール'], '対象の契約番号': input.targetNo || '', '向き': 'IN' };
    Object.keys(fields).forEach(function (k) { if (LEDGER_COLS.indexOf(k) >= 0) record[k] = fields[k]; });
    if (record['追加する相手先の取引先ID']) {
      var partner = lbParty_(record['追加する相手先の取引先ID']);
      record['追加する相手先の名称'] = record['追加する相手先の名称'] || partner['名称'];
      record['追加する相手先の住所'] = record['追加する相手先の住所'] || partner['住所'];
    }
    if (/^(SUB|OEM)_/.test(kind.key)) record['取引モデル'] = kind.key.indexOf('OEM') === 0 ? '自社製造・他社販売（OEM）' : '再許諾';
    else if (record['対象の条件番号']) {
      // 変更合意書の中で相手先を足すとき：再許諾か OEM かは、選んだ条件の利用区分。
      var baseCond = lbConditions_().filter(function (c) { return c['条件番号'] === record['対象の条件番号'] && c['契約番号'] === input.targetNo; })[0];
      if (!baseCond) throw new Error('対象の条件 ' + record['対象の条件番号'] + ' が、この契約にありません');
      record['取引モデル'] = baseCond['利用区分'].indexOf('OEM') >= 0 ? '自社製造・他社販売（OEM）' : '再許諾';
    }
    if (kind.key === 'TERMS') resolveNewWorks_(conditions);
    var verdict = judge_(kind, record, conditions);
    docNo = nextDocNo_(kind.prefix);
    record['書類番号'] = docNo;
    record['範囲の判定'] = verdict.inRange ? '範囲内' : '範囲外';
    record['判定の理由'] = verdict.reasons.join('\n');
    record['状態'] = verdict.inRange ? STATUS.CREATED : STATUS.REVIEW;
    record['入力内容（JSON）'] = JSON.stringify(input);
    appendRow_(sheet_(SHEET_LEDGER, LEDGER_COLS), record);
    var csh = sheet_(SHEET_CONDITIONS, CONDITION_COLS);
    conditions.forEach(function (c, i) {
      var line = { '書類番号': docNo, '行': i + 1 };
      Object.keys(c).forEach(function (k) { if (CONDITION_COLS.indexOf(k) >= 0) line[k] = c[k]; });
      appendRow_(csh, line);
    });
    SpreadsheetApp.flush();
  } finally { lock.releaseLock(); }
  buildDocument_(docNo);
  var rec = findDoc_(docNo).record;
  if (rec['状態'] === STATUS.REVIEW) {
    MailApp.sendEmail(approvers_().join(','), '【ライセンス契約】承認のお願い ' + docNo,
      docNo + '（' + rec['種類'] + '／' + rec['相手方の名称'] + '）が標準の範囲の外です。\n\n' + rec['判定の理由'] + '\n\n書面：' + rec['PDF URL'] +
      '\n台帳：' + lbSpreadsheet_().getUrl());
  }
  // 起票した人に控えを送る（台帳も書面のフォルダも見られないので、PDF を付ける）。送れなくても起票は済んでいる。
  try {
    MailApp.sendEmail({ to: me, subject: '【ライセンス契約】起票しました ' + docNo,
      body: docNo + '（' + rec['種類'] + '／' + rec['相手方の名称'] + '）を起票しました。状態：' + rec['状態'] +
        (rec['状態'] === STATUS.REVIEW ? '\n法務の承認を待っています。理由：\n' + rec['判定の理由'] : '\n内容を確かめて、起票の画面の「自分の起票」から送信してください。') +
        '\n\n' + lbWebUrl_(),
      attachments: rec['PDF URL'] ? [DriveApp.getFileById(fileIdOf_(rec['PDF URL'])).getBlob()] : [] });
  } catch (e) { console.warn('控えのメールを送れません：' + e.message); }
  return { docNo: docNo, status: rec['状態'], reasons: rec['判定の理由'], sign: kind.sign };
}
