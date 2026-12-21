/**
 * 修正版（第2版以降）と変更覚書
 *   修正版   … 送信前（作成済・送信依頼中・差戻し）の契約書を直す。書類番号はそのまま、版を重ねる
 *   変更覚書 … 送信後（送信済・締結済）の契約書の条件を変える。書類番号に -M1, -M2 … を付ける
 * どちらも台帳の「修正履歴」シートに1件1行で記録する。
 */

/** 書類番号から、修正版・変更覚書の作成に必要な情報を返す（画面の「読み込み」） */
function getRevisionSource(docNo) {
  docNo = String(docNo || '').trim();
  const L = ledgerFind_(docNo);
  if (!L) throw new Error(`書類番号 ${docNo} が台帳に見つかりません。`);
  const status = String(L.get('_status') || '');
  const input = JSON.parse(L.get('_json') || '{}');
  return {
    docNo: docNo, status: status, variant: L.get('_variant'), version: input.version, input: input,
    rev: Number(L.get('_rev')) || 1, cpName: input.cp_name, pdfUrl: L.get('_pdf_url'), docUrl: L.get('_doc_url'),
    memos: String(L.get('_memos') || ''), parties: memoParties_(input),
    canRevise: REVISABLE.indexOf(status) >= 0, canMemo: MEMO_ALLOWED.indexOf(status) >= 0,
  };
}

/** 変更覚書の当事者（原契約の入力と当社情報から自動で組み立てる）。買主版は甲＝当社、売主版は乙＝当社 */
function memoParties_(input) {
  const cp = { name: input.cp_name || '', address: input.cp_address || '', rep: input.cp_rep || '' }, arc = arcParty_();
  return input.version === 'buy' ? { kou: arc, otsu: cp, arcSide: 'kou' } : { kou: cp, otsu: arc, arcSide: 'otsu' };
}

/** 修正版を作る */
function reviseContract(docNo, input, reason) {
  docNo = String(docNo || '').trim();
  reason = String(reason || '').trim();
  if (!reason) throw new Error('修正理由を入力してください。');
  const ver = VERSIONS[input.version];
  const errors = validate_(input);
  if (errors.length) throw new Error('入力を確認してください：\n・' + errors.join('\n・'));
  checkParty_(input);
  const { tpl, folder } = tplAndFolder_(input.version);

  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  let result, wasRequested = false, L;
  try {
    L = ledgerFind_(docNo);
    if (!L) throw new Error(`書類番号 ${docNo} が台帳に見つかりません。`);
    const status = String(L.get('_status') || '');
    if (REVISABLE.indexOf(status) < 0) throw new Error(`${docNo} は「${status}」のため修正版は作れません。送信後の変更は「変更覚書」で行ってください。`);
    const old = JSON.parse(L.get('_json') || '{}');
    if (old.version !== input.version) throw new Error('修正版では契約書の種類を変えられません。種類を変えるときは新しく作成してください。');
    const rev = (Number(L.get('_rev')) || 1) + 1;
    const me = Session.getActiveUser().getEmail();

    const name = `${docNo}_商品売買基本契約書（${ver.variant}）_${input.cp_name}_第${rev}版`;
    const copy = tpl.makeCopy(name, folder);
    try {
      const doc = DocumentApp.openById(copy.getId());
      fill_(doc, input, buildValues_(input, docNo));
      doc.saveAndClose();
    } catch (e) { copy.setTrashed(true); throw e; }
    const pdf = folder.createFile(copy.getAs(MimeType.PDF)).setName(name + '.pdf');

    // 台帳：内容を最新の版に更新（作成日時・作成者・クラウドサイン関係の記録は残す）
    const keep = ['_doc_no', '_variant', '_created', '_user', '_route', '_cs_id', '_cs_requested', '_cs_requester', '_memo', '_memos'];
    const extra = {};
    keep.forEach(k => extra[k] = L.get(k));
    Object.assign(extra, {
      _status: status === '差戻し' ? '作成済' : status, _doc_url: copy.getUrl(), _pdf_url: pdf.getUrl(), _json: JSON.stringify(input),
      _rev: rev, _rev_at: new Date(), _rev_by: me,
    });
    L.setRow(ledgerRow_(input, ver, extra));

    const changes = diffInputs_(old, input);
    historySheet_().appendRow([docNo, '修正版', `第${rev}版`, new Date(), me, reason, changes.join('\n') || '（取引条件の変更なし）',
      L.get('_pdf_url'), pdf.getUrl(), copy.getUrl()]);
    wasRequested = status === '送信依頼中';
    result = { docNo: docNo, rev: rev, name: name, docUrl: copy.getUrl(), pdfUrl: pdf.getUrl(), changes: changes, version: input.version };
  } finally {
    lock.releaseLock();
  }

  // 送信依頼中なら、クラウドサインの下書きを差し替えて法務に知らせる（失敗しても修正版は残す）
  if (wasRequested) {
    try {
      const r = replaceCloudSignDraft_(docNo, `第${result.rev}版に差し替え（理由：${reason}）`);
      result.note = `送信依頼中だったため、クラウドサインの下書きを第${result.rev}版に差し替え、法務に連絡しました（古い下書き：${r.oldId}）。`;
    } catch (e) {
      result.note = `修正版は作成しましたが、クラウドサインの下書きの差し替えに失敗しました：${e.message}　「クラウドサイン送信を依頼」から依頼し直してください。`;
      ledgerFind_(docNo).set({ _status: '作成済' });
    }
  }
  return result;
}

/** 前の入力と新しい入力の違いを「項目：前 → 後」で並べる */
function diffInputs_(oldIn, newIn) {
  const v = newIn.version, out = [];
  const show = (x) => (x === undefined || x === null || String(x).trim() === '') ? '（空欄）' : String(x).trim();
  Object.keys(CHOICES).forEach(k => {
    const c = CHOICES[k];
    if (c.v.indexOf(v) < 0 || String(oldIn[k]) === String(newIn[k])) return;
    out.push(`${c.label}：${c.options[v][Number(oldIn[k])] || show(oldIn[k])} → ${c.options[v][Number(newIn[k])]}`);
  });
  Object.keys(FIELDS).forEach(k => {
    const f = FIELDS[k];
    if (f.v.indexOf(v) < 0 || show(oldIn[k]) === show(newIn[k])) return;
    out.push(`${f.label}：${show(oldIn[k])} → ${show(newIn[k])}`);
  });
  return out;
}

/** 変更覚書を作る。req = { docNo, memoDate, effectiveDate, applyScope(0|1), changes:[{item,before,after}], reason } */
function createMemo(req) {
  const docNo = String(req.docNo || '').trim();
  const changes = (req.changes || []).map(c => ({ item: String(c.item || '').trim(), before: String(c.before || '').trim(), after: String(c.after || '').trim() }))
    .filter(c => c.item || c.before || c.after);
  if (!changes.length) throw new Error('変更内容を1行以上入力してください。');
  if (changes.some(c => !c.item || !c.after)) throw new Error('変更内容の各行に「項目」と「変更後」を入力してください。');
  if (!req.effectiveDate) throw new Error('変更の効力発生日を入力してください。');
  const reason = String(req.reason || '').trim();
  const { tpl, folder } = tplAndFolder_('memo');

  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const L = ledgerFind_(docNo);
    if (!L) throw new Error(`書類番号 ${docNo} が台帳に見つかりません。`);
    const status = String(L.get('_status') || '');
    if (MEMO_ALLOWED.indexOf(status) < 0) throw new Error(`${docNo} は「${status}」です。変更覚書は送信済・締結済の契約書に作ります。送信前なら「修正版」で直してください。`);
    const input = JSON.parse(L.get('_json') || '{}');
    const memos = String(L.get('_memos') || '').split(',').map(x => x.trim()).filter(Boolean);
    const memoNo = `${docNo}-M${memos.length + 1}`;
    const fmt = (d) => d ? Utilities.formatDate(new Date(d + 'T00:00:00+09:00'), 'Asia/Tokyo', 'yyyy年M月d日') : BLANK_DATE;
    const origDate = L.get('contract_date');
    // 当事者：自動で組み立てた値を、画面で書き換えた値で上書きする（商号変更・移転・代表者交代など）
    const auto = memoParties_(input), given = req.parties || {}, partyChanges = [];
    const P = { kou: '甲（買主）', otsu: '乙（売主）' }, F = { name: '名称', address: '住所', rep: '代表者' };
    const pick = (side) => {
      const o = {};
      Object.keys(F).forEach(f => {
        const a = String(auto[side][f] || '').trim();
        const g = given[side] && given[side][f] !== undefined ? String(given[side][f]).trim() : a;
        if (!g) throw new Error(`${P[side]}の${F[f]}を入力してください。`);
        if (g !== a) partyChanges.push(`当事者 ${P[side]}・${F[f]}：${a || '（空欄）'} → ${g}`);
        o[f] = g;
      });
      return o;
    };
    const kou = pick('kou'), otsu = pick('otsu');
    const values = {
      memo_no: memoNo, memo_date: fmt(req.memoDate), doc_no: docNo, orig_variant: L.get('_variant'),
      orig_date: origDate instanceof Date ? Utilities.formatDate(origDate, 'Asia/Tokyo', 'yyyy年M月d日') : '　　　　年　　月　　日',
      effective_date: fmt(req.effectiveDate),
      kou_name: kou.name, kou_address: kou.address, kou_rep: kou.rep, otsu_name: otsu.name, otsu_address: otsu.address, otsu_rep: otsu.rep,
    };

    const name = `${memoNo}_商品売買基本契約書_変更覚書_${input.cp_name}`;
    const copy = tpl.makeCopy(name, folder);
    try {
      const doc = DocumentApp.openById(copy.getId());
      fillChangeRows_(doc.getBody(), changes);
      const parts = [doc.getBody(), doc.getHeader(), doc.getFooter()].filter(Boolean);
      [0, 1].forEach(i => parts.forEach(p => replaceAll_(p, `{{cb:apply_scope:${i}}}`, i === Number(req.applyScope || 0) ? '☑' : '☐')));
      Object.keys(values).forEach(k => parts.forEach(p => replaceAll_(p, `{{${k}}}`, values[k])));
      const left = doc.getBody().findText('\\{\\{[a-z_:0-9]+\\}\\}');
      if (left) throw new Error('差し込めなかった項目があります：' + left.getElement().asText().getText());
      doc.saveAndClose();
    } catch (e) { copy.setTrashed(true); throw e; }
    const pdf = folder.createFile(copy.getAs(MimeType.PDF)).setName(name + '.pdf');

    memos.push(memoNo);
    L.set({ _memos: memos.join(', ') });
    const me = Session.getActiveUser().getEmail();
    historySheet_().appendRow([docNo, '変更覚書', memoNo, new Date(), me, reason,
      changes.map(c => `${c.item}：${c.before || '（記載なし）'} → ${c.after}`).concat(partyChanges).join('\n') + `\n効力発生日：${values.effective_date}`,
      L.get('_pdf_url'), pdf.getUrl(), copy.getUrl()]);
    return { memoNo: memoNo, name: name, docUrl: copy.getUrl(), pdfUrl: pdf.getUrl(), partyChanges: partyChanges };
  } finally {
    lock.releaseLock();
  }
}

/** 変更内容の表：{{chg_item}} のある行を、変更の行数だけ複製して差し込む */
function fillChangeRows_(body, changes) {
  const r = body.findText('\\{\\{chg_item\\}\\}');
  if (!r) throw new Error('変更覚書の雛形に変更内容の行（{{chg_item}}）が見つかりません。');
  let el = r.getElement();
  while (el.getType() !== DocumentApp.ElementType.TABLE_ROW) el = el.getParent();
  const row = el.asTableRow(), table = row.getParentTable(), idx = table.getChildIndex(row);
  changes.forEach((c, i) => {
    const nr = table.insertTableRow(idx + i, row.copy());
    replaceAll_(nr, '{{chg_item}}', c.item);
    replaceAll_(nr, '{{chg_before}}', c.before || '（記載なし）');
    replaceAll_(nr, '{{chg_after}}', c.after);
  });
  table.removeRow(idx + changes.length);
}
