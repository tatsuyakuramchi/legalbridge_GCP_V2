/**
 * 商品売買基本契約書 作成ツール（Webアプリ）
 * 入力フォーム → 雛形をコピーして差し込み → Googleドキュメント＋PDFを保存 → 台帳に記録
 */

function doGet() {
  const t = HtmlService.createTemplateFromFile('Index');
  return t.evaluate()
    .setTitle('商品売買基本契約書 作成ツール')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

/** フォームの組み立てに使う設定と既定値 */
function getFormConfig() {
  const props = PropertiesService.getScriptProperties();
  const defaults = {};
  Object.keys(FIELDS).forEach(k => {
    const f = FIELDS[k];
    if (f.prop) { const v = props.getProperty(f.prop) || ''; defaults[k] = (/^（/.test(v) || v === 'T0000000000000') ? '' : v; }
    if (f.user) defaults[k] = Session.getActiveUser().getEmail() || '';
  });
  let routes = [];
  try { routes = getRoutes(); } catch (e) {}
  return { versions: VERSIONS, choices: CHOICES, fields: FIELDS, defaults: defaults, routes: routes, directory: directory_(),
           isAdmin: isAdmin_(), csEnabled: !!PropertiesService.getScriptProperties().getProperty('CS_CLIENT_ID') };
}

/**
 * 相手方の選択肢（LegalBridge が書き出す一覧の「取引先」。Directory.gs）。
 * 出すのは契約書の頭書きと通知先に要るものだけ（振込先は一覧に無いので、今までどおり入力する）。
 * LB_DIRECTORY_ID が未設定・一覧を開けないときは、手入力だけで使える（note に理由）。
 */
function directory_() {
  if (!PropertiesService.getScriptProperties().getProperty('LB_DIRECTORY_ID')) return { on: false, parties: [], note: '' };
  try {
    return { on: true, note: lbDirectoryStaleNote_(36), parties: lbParties_().map(p => ({
      id: String(p['取引先ID']), name: p['名称'], kind: p['区分'], address: p['住所'],
      rep: [p['代表者の肩書'], p['代表者']].filter(Boolean).join('　'), email: p['メール'],
      contact: [p['担当者の部署'], p['担当者']].filter(Boolean).join('　'), invoice: p['インボイス登録番号'] })) };
  } catch (e) {
    return { on: false, parties: [], note: '取引先の一覧を読めません（' + e.message + '）。相手方は手で入力してください。' };
  }
}

/** 一覧から選んだ取引先ID が一覧にあるか確かめる（画面を開いたあとに統合・削除された取引先を台帳に残さない）。空は手入力。 */
function checkParty_(input) {
  input.party_id = String(input.party_id || '').trim();
  if (input.party_id) lbParty_(input.party_id);
}

/** 契約書を作成する（フォームから呼ばれる） */
function generateContract(input) {
  const ver = VERSIONS[input.version];
  if (!ver) throw new Error('契約書の種類を選んでください。');
  const errors = validate_(input);
  if (errors.length) throw new Error('入力を確認してください：\n・' + errors.join('\n・'));
  checkParty_(input);

  const { tpl, folder } = tplAndFolder_(input.version);

  // 書類番号の採番から台帳への記録までを排他にする
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const docNo = nextDocNo_(ver.prefix);
    const values = buildValues_(input, docNo);
    const name = `${docNo}_商品売買基本契約書（${ver.variant}）_${input.cp_name}`;

    const copy = tpl.makeCopy(name, folder);
    try {
      const doc = DocumentApp.openById(copy.getId());
      fill_(doc, input, values);
      doc.saveAndClose();
    } catch (e) {
      copy.setTrashed(true);   // 途中まで作ったファイルは残さない
      throw e;
    }

    const pdf = folder.createFile(copy.getAs(MimeType.PDF)).setName(name + '.pdf');

    ledger_().appendRow(ledgerRow_(input, ver, {
      _doc_no: docNo, _variant: ver.variant, _created: new Date(), _user: Session.getActiveUser().getEmail(),
      _status: '作成済', _doc_url: copy.getUrl(), _pdf_url: pdf.getUrl(), _json: JSON.stringify(input), _rev: 1,
    }));
    return { docNo: docNo, docUrl: copy.getUrl(), pdfUrl: pdf.getUrl(), name: name, version: input.version };
  } finally {
    lock.releaseLock();
  }
}

/** 雛形と出力フォルダを返す。開けない（削除・ゴミ箱・ID違い）ときは自動で用意し直す */
function tplAndFolder_(k) {
  const props = PropertiesService.getScriptProperties(), kind = tplKind_(k);
  let folder = openOrNull_(() => DriveApp.getFolderById(props.getProperty('OUTPUT_FOLDER_ID')));
  let tpl = openOrNull_(() => DriveApp.getFileById(props.getProperty(kind.tpl)));
  if (!folder || !tpl) {
    const base = ensureBase_();
    folder = base.folder;
    if (!tpl) {
      registerTemplate_(k, createBundled_(k, base), base);
      tpl = DriveApp.getFileById(props.getProperty(kind.tpl));
    }
  }
  return { tpl: tpl, folder: folder };
}

/** 入力チェック（表示している版の項目だけ） */
function validate_(input) {
  const v = input.version, errs = [];
  Object.keys(FIELDS).forEach(k => {
    const f = FIELDS[k];
    if (f.v.indexOf(v) < 0) return;
    const val = String(input[k] || '').trim();
    const need = f.req || (f.reqIf && Number(input[f.reqIf[0]]) === f.reqIf[1]);
    if (need && !val) errs.push(f.label);
    if (val && f.num && !/^[0-9０-９,，.]+$/.test(val)) errs.push(f.label + '（数字で入力）');
  });
  Object.keys(CHOICES).forEach(k => {
    if (CHOICES[k].v.indexOf(v) >= 0 && (input[k] === undefined || input[k] === '')) errs.push(CHOICES[k].label + '（選択）');
  });
  return errs;
}

/** 差し込む文字列を作る */
function buildValues_(input, docNo) {
  const v = input.version, out = { doc_no: docNo };
  Object.keys(FIELDS).forEach(k => {
    const f = FIELDS[k];
    if (f.v.indexOf(v) < 0) return;
    let val = String(input[k] || '').trim();
    if (f.num) val = val.replace(/[０-９]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xFEE0)).replace(/[,，]/g, '');
    if (f.num && val) val = Number(val).toLocaleString('ja-JP');
    if (f.num && !val) val = BLANK_NUM;
    out[k] = val;
  });
  out.contract_date = input.contract_date
    ? Utilities.formatDate(new Date(input.contract_date + 'T00:00:00+09:00'), 'Asia/Tokyo', 'yyyy年M月d日')
    : BLANK_DATE;
  out.cp_cc = out.cp_cc || 'なし';
  if (v === 'buy') out.cp_invoice = out.cp_invoice ? `登録済（${out.cp_invoice}）` : '未登録';
  if (Number(input.sell_off_period) !== 1) out.sell_off_months = BLANK_NUM;
  if (v === 'credit' && Number(input.security_deposit) !== 1) out.security_deposit_amount = BLANK_NUM;
  return out;
}

/** 雛形に差し込む */
function fill_(doc, input, values) {
  const parts = [doc.getBody(), doc.getHeader(), doc.getFooter()].filter(Boolean);
  // 選択肢：{{cb:変数:番号}} → ☑／☐
  Object.keys(CHOICES).forEach(k => {
    const c = CHOICES[k];
    if (c.v.indexOf(input.version) < 0) return;
    const n = c.options[input.version].length, sel = Number(input[k]);
    for (let i = 0; i < n; i++) parts.forEach(p => replaceAll_(p, `{{cb:${k}:${i}}}`, i === sel ? '☑' : '☐'));
  });
  // 特約事項（複数行は段落に分ける）
  fillTokki_(doc.getBody(), String(input.tokki || '').trim());
  // その他の項目
  Object.keys(values).forEach(k => parts.forEach(p => replaceAll_(p, `{{${k}}}`, values[k])));
  // 取り残しの確認
  const left = doc.getBody().findText('\\{\\{[a-z_:0-9]+\\}\\}');
  if (left) throw new Error('差し込めなかった項目があります：' + left.getElement().asText().getText());
}

/** 文字どおりに置き換える（書式は置換前の1文字目に合わせる） */
function replaceAll_(container, token, value) {
  const pattern = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  let r = container.findText(pattern);
  while (r) {
    const text = r.getElement().asText(), s = r.getStartOffset(), e = r.getEndOffsetInclusive();
    const attrs = text.getAttributes(s);
    text.deleteText(s, e);
    if (value) {
      text.insertText(s, value);
      text.setAttributes(s, s + value.length - 1, attrs);
    }
    r = container.findText(pattern);
  }
}

function fillTokki_(body, tokki) {
  const r = body.findText('\\{\\{tokki\\}\\}');
  if (!r) return;
  const para = r.getElement().getParent().asParagraph();
  const lines = tokki ? tokki.split(/\r?\n/) : ['なし'];
  para.setText(lines[0]);
  let idx = body.getChildIndex(para);
  for (let i = 1; i < lines.length; i++) {
    const p = para.copy().setText(lines[i]);
    body.insertParagraph(++idx, p);
  }
}

/** 台帳の1行を作る（列は LEDGER_COLS の順） */
function ledgerRow_(input, ver, extra) {
  const v = input.version;
  return LEDGER_COLS.map(([k]) => {
    if (k in extra) return extra[k];
    if (k === '_party_id') return String(input.party_id || '');
    if (k.charAt(0) === '_') return '';
    const c = CHOICES[k], f = FIELDS[k];
    if (c) return c.v.indexOf(v) >= 0 ? c.options[v][Number(input[k])] : NA;
    if (!f || f.v.indexOf(v) < 0) return NA;
    const val = String(input[k] || '').trim();
    if (k === 'contract_date') return val ? new Date(val + 'T00:00:00+09:00') : '（空欄）';
    if (k === 'sell_off_months' && Number(input.sell_off_period) !== 1) return NA;
    if (k === 'security_deposit_amount' && Number(input.security_deposit) !== 1) return NA;
    if (k === 'free_shipping_threshold' && Number(input.delivery_cost) !== 2) return NA;
    if (k === 'cp_invoice') return val || '未登録';
    if (k === 'cp_cc' || k === 'tokki') return val || 'なし';
    if (f.num && val) {
      const n = Number(val.replace(/[０-９]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0)).replace(/[,，]/g, ''));
      return isNaN(n) ? val : n;
    }
    return val;
  });
}

/** 書類番号：ARC-PUR-2026-0001 形式。種類ごと・年ごとに連番 */
function nextDocNo_(prefix) {
  const year = Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy');
  const head = `${prefix}-${year}-`;
  const sh = ledger_();
  const last = sh.getLastRow();
  let max = 0;
  if (last >= 2) {
    sh.getRange(2, 1, last - 1, 1).getValues().forEach(([no]) => {
      if (String(no).indexOf(head) === 0) max = Math.max(max, Number(String(no).slice(head.length)) || 0);
    });
  }
  return head + String(max + 1).padStart(4, '0');
}

function ledger_() {
  const id = PropertiesService.getScriptProperties().getProperty('LEDGER_ID');
  if (!id) throw new Error('台帳が設定されていません。管理者が設定画面で「初期設定を実行」してください。');
  const ss = openOrNull_(() => SpreadsheetApp.openById(id));
  if (!ss) throw new Error(`台帳（ID：${id}）を開けません。ドライブのゴミ箱にあれば復元してください。`);
  const sh = ss.getSheets()[0];
  if (sh.getLastColumn() < LEDGER_COLS.length) formatLedger_(sh);   // ツール更新で列が増えたとき、見出しを足す
  return sh;
}
