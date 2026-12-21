/**
 * クラウドサイン連携：下書き作成 → 法務へ送信依頼 → 状態の同期
 *
 * スクリプトプロパティ
 *   CS_CLIENT_ID   … クラウドサインWeb APIのクライアントID（法務のアカウントで発行）
 *   CS_ENV         … sandbox または production（既定 sandbox）
 *   CS_LEGAL_EMAIL … 送信依頼の宛先（既定 legal@arclight.co.jp）
 *   CS_DRAFT_URL   … 下書きを開くURLの型（任意。{id} を書類IDに置き換える）
 *   ADMIN_EMAILS   … 承認ルート設定画面を使える人（カンマ区切り）
 *
 * 送信は法務がクラウドサインの画面で行う（入力枠の配置・承認ルートの設定もそこで行う）。
 * APIでの送信（PUT /documents/{id}）はこのツールでは行わない。
 */

const CS_BASE = { sandbox: 'https://api-sandbox.cloudsign.jp', production: 'https://api.cloudsign.jp' };
// クラウドサインの書類の状態（GET /documents/{id} の status）。サンドボックスで値を確認してから本番に切り替える。
const CS_STATUS = { 0: '送信依頼中', 1: '送信済', 2: '締結済', 3: '取消・却下' };
const ROUTE_SHEET = '承認ルート';
const ROUTE_HEADER = ['ルートID', 'ルート名', '対象', '既定', '承認者（順に）', '備考', '更新日時', '更新者'];
const STATUS_LIST = ['作成済', '送信依頼中', '送信済', '締結済', '差戻し', '取消', '取消・却下'];

function csProps_() {
  const p = PropertiesService.getScriptProperties();
  const env = p.getProperty('CS_ENV') || 'sandbox';
  const clientId = p.getProperty('CS_CLIENT_ID');
  if (!clientId) throw new Error('クラウドサインのクライアントID（CS_CLIENT_ID）が設定されていません。');
  return { base: CS_BASE[env] || CS_BASE.sandbox, env: env, clientId: clientId,
           legal: p.getProperty('CS_LEGAL_EMAIL') || 'legal@arclight.co.jp', draftUrl: p.getProperty('CS_DRAFT_URL') || '' };
}

/** アクセストークン（1時間有効。55分キャッシュして使い回す） */
function csToken_(cs) {
  const cache = CacheService.getScriptCache(), key = 'cs_token_' + cs.env;
  const hit = cache.get(key);
  if (hit) return hit;
  const res = UrlFetchApp.fetch(cs.base + '/token', { method: 'post', payload: { client_id: cs.clientId }, muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) throw new Error('クラウドサインの認証に失敗しました（' + res.getResponseCode() + '）：' + res.getContentText());
  const token = JSON.parse(res.getContentText()).access_token;
  cache.put(key, token, 55 * 60);
  return token;
}

function csFetch_(cs, method, path, payload) {
  const opt = { method: method, headers: { Authorization: 'Bearer ' + csToken_(cs) }, muteHttpExceptions: true };
  if (payload) opt.payload = payload;   // 文字列の値は form、Blob を含むと multipart で送られる
  const res = UrlFetchApp.fetch(cs.base + path, opt);
  const code = res.getResponseCode(), body = res.getContentText();
  if (code === 403 && body.indexOf('webapi_option_required') >= 0) throw new Error('クラウドサインの契約でWeb API（APIオプション）が有効になっていません。');
  if (code >= 300) throw new Error(`クラウドサインAPIの呼び出しに失敗しました（${method.toUpperCase()} ${path}：${code}）：${body}`);
  return body ? JSON.parse(body) : {};
}

/** 件名：売買基本契約_取引先名様_文書番号 */
function csTitle_(cpName, docNo) {
  return `売買基本契約_${cpName}様_${docNo}`;
}

/** フォームの「送信依頼」から呼ばれる */
function requestCloudSign(req) {
  const docNo = String(req.docNo || '').trim();
  if (!docNo) throw new Error('書類番号を入力してください。');
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const L = ledgerFind_(docNo);
    if (!L) throw new Error(`書類番号 ${docNo} が台帳に見つかりません。`);
    const status = L.get('_status');
    if (['送信依頼中', '送信済', '締結済'].indexOf(status) >= 0) throw new Error(`${docNo} は既に「${status}」です。二重に依頼できません。`);
    if (status === '取消') throw new Error(`${docNo} は取消済みです。`);
    const input = JSON.parse(L.get('_json') || '{}');
    const route = getRoutes().filter(r => r.id === req.routeId)[0];
    if (!route) throw new Error('承認ルートを選んでください。');

    const r = createDraftAndNotify_(docNo, L, input, route, req.message, null);
    return r;
  } finally {
    lock.releaseLock();
  }
}

/**
 * クラウドサインに下書きを作り、法務へ依頼メールを送り、台帳を「送信依頼中」にする。
 * replaceOldId があれば「差し替え」として知らせる（古い下書きの削除を依頼）。
 */
function createDraftAndNotify_(docNo, L, input, route, message, replaceOldId) {
  const cs = csProps_();
  const title = csTitle_(input.cp_name, docNo);
  const doc = csFetch_(cs, 'post', '/documents', { title: title });
  const pdf = DriveApp.getFileById(fileIdFromUrl_(L.get('_pdf_url'))).getBlob().setName(title + '.pdf');
  csFetch_(cs, 'post', `/documents/${doc.id}/files`, { name: title + '.pdf', uploadfile: pdf });
  csFetch_(cs, 'post', `/documents/${doc.id}/participants`,
    { email: input.cp_email, name: input.cp_contact || input.cp_rep, organization: input.cp_name });

  const requester = Session.getActiveUser().getEmail();
  const changes = diffFromDefault_(input);
  const link = cs.draftUrl ? cs.draftUrl.replace('{id}', doc.id) : '（クラウドサインの下書き一覧で件名を検索）';
  const rev = Number(L.get('_rev')) || 1;
  const body = [
    replaceOldId
      ? `修正版（第${rev}版）でクラウドサインの下書きを作り直しました。古い下書き（書類ID：${replaceOldId}）は削除してください。内容を確認し、入力枠と承認ルートを設定して送信してください。`
      : 'クラウドサインの下書きを作成しました。内容を確認し、入力枠と承認ルートを設定して送信してください。', '',
    `件名　　　：${title}`,
    `書類番号　：${docNo}（${L.get('_variant')}・第${rev}版）`,
    `相手方　　：${input.cp_name}`,
    `宛先　　　：${input.cp_contact || ''} <${input.cp_email}>`,
    `依頼者　　：${requester}`,
    `承認ルート：${route.name}`,
    `　承認者　：${(route.approvers || []).join(' → ') || '（ルート設定を確認）'}`, '',
    '■ 標準から変えた取引条件', changes.length ? changes.map(c => '・' + c).join('\n') : '・なし（すべて標準条件）', '',
    '■ 特約事項', String(input.tokki || '').trim() || 'なし', '',
    '■ 依頼者からのメッセージ', String(message || '').trim() || 'なし', '',
    `クラウドサイン書類ID：${doc.id}（${cs.env === 'production' ? '本番' : 'サンドボックス'}）`,
    `下書き：${link}`,
    `PDF：${L.get('_pdf_url')}`,
    `Googleドキュメント：${L.get('_doc_url')}`, '',
    '差し戻すときは、台帳の「状態」を「差戻し」にし、「メモ」に理由を書いてください。依頼者にメールが届きます。',
  ].join('\n');
  MailApp.sendEmail({ to: cs.legal, cc: requester, subject: `【クラウドサイン送信依頼${replaceOldId ? '・差し替え' : ''}】${title}`, body: body, name: '商品売買基本契約書 作成ツール' });
  L.set({ _status: '送信依頼中', _route: route.name, _cs_id: doc.id, _cs_requested: new Date(), _cs_requester: requester });
  return { title: title, csId: doc.id, legal: cs.legal };
}

/** 修正版を作ったとき、送信依頼中の下書きを新しい版で作り直す */
function replaceCloudSignDraft_(docNo, message) {
  const L = ledgerFind_(docNo);
  const input = JSON.parse(L.get('_json') || '{}');
  const name = String(L.get('_route') || '');
  const route = getRoutes().filter(r => r.name === name)[0] || { name: name, approvers: [] };
  const oldId = L.get('_cs_id');
  createDraftAndNotify_(docNo, L, input, route, message, oldId || '（不明）');
  return { oldId: oldId };
}

/** 標準（既定値）から変えた取引条件を、法務が確認しやすい形で並べる */
function diffFromDefault_(input) {
  const v = input.version, out = [];
  Object.keys(CHOICES).forEach(k => {
    const c = CHOICES[k];
    if (c.v.indexOf(v) < 0) return;
    const def = (c.def && c.def[v]) || 0, sel = Number(input[k]);
    if (sel !== def) out.push(`${c.label}：${c.options[v][sel]}（標準：${c.options[v][def]}）`);
  });
  Object.keys(FIELDS).forEach(k => {
    const f = FIELDS[k];
    if (f.v.indexOf(v) < 0 || !f.num || !(f.def && f.def[v])) return;
    const val = String(input[k] || '').trim();
    if (val && val.replace(/[,，]/g, '') !== String(f.def[v])) out.push(`${f.label}：${val}（標準：${f.def[v]}）`);
  });
  return out;
}

/** 毎日の同期：送信依頼中・送信済の書類の状態をクラウドサインから取り込む */
function syncCloudSign() {
  if (!PropertiesService.getScriptProperties().getProperty('CS_CLIENT_ID')) return;   // 未設定なら何もしない
  const cs = csProps_();
  const sh = ledger_(), last = sh.getLastRow();
  if (last < 2) return;
  const col = ledgerCol_();
  const rows = sh.getRange(2, 1, last - 1, LEDGER_COLS.length).getValues();
  rows.forEach((r, i) => {
    const st = r[col._status - 1], id = r[col._cs_id - 1];
    if (!id || ['送信依頼中', '送信済'].indexOf(st) < 0) return;
    try {
      const d = csFetch_(cs, 'get', `/documents/${id}`);
      const next = CS_STATUS[d.status];
      if (next && next !== st) sh.getRange(i + 2, col._status).setValue(next);
    } catch (e) {
      sh.getRange(i + 2, col._memo).setValue(`同期エラー（${Utilities.formatDate(new Date(), 'Asia/Tokyo', 'M/d')}）：${e.message}`.slice(0, 300));
    }
  });
}

/** 台帳の「状態」を「差戻し」にしたら、依頼者へメール（インストール型の編集トリガーから呼ばれる） */
function onLedgerEdit(e) {
  const col = ledgerCol_();
  if (!e || !e.range || e.range.getColumn() !== col._status || e.range.getRow() < 2) return;
  if (String(e.value) !== '差戻し') return;
  const sh = e.range.getSheet(), row = e.range.getRow();
  const get = (k) => sh.getRange(row, col[k]).getValue();
  const to = get('_cs_requester') || get('_user');
  if (!to) return;
  MailApp.sendEmail({ to: to, subject: `【差戻し】${csTitle_(get('cp_name'), get('_doc_no'))}`, name: '商品売買基本契約書 作成ツール',
    body: [`法務から差し戻されました。内容を直して、作成し直したうえで改めて送信依頼してください。`, '',
      `書類番号：${get('_doc_no')}`, `相手方：${get('cp_name')}`, `理由：${get('_memo') || '（台帳のメモ欄を確認してください）'}`, '',
      `PDF：${get('_pdf_url')}`].join('\n') });
}

/* ---------- 承認ルート ---------- */

function routeSheet_() {
  const ss = SpreadsheetApp.openById(PropertiesService.getScriptProperties().getProperty('LEDGER_ID'));
  let sh = ss.getSheetByName(ROUTE_SHEET);
  if (!sh) {
    sh = ss.insertSheet(ROUTE_SHEET);
    sh.getRange(1, 1, 1, ROUTE_HEADER.length).setValues([ROUTE_HEADER]).setFontWeight('bold').setBackground('#f2f2f2');
    sh.setFrozenRows(1);
  }
  return sh;
}

/** 承認ルートの一覧（フォームと設定画面で使う） */
function getRoutes() {
  const sh = routeSheet_(), last = sh.getLastRow();
  if (last < 2) return [];
  return sh.getRange(2, 1, last - 1, ROUTE_HEADER.length).getValues().filter(r => r[0]).map(r => ({
    id: String(r[0]), name: String(r[1]), target: String(r[2] || 'all').split(',').filter(Boolean),
    isDefault: r[3] === true || r[3] === '○', approvers: String(r[4] || '').split('\n').map(s => s.trim()).filter(Boolean), note: String(r[5] || ''),
  }));
}

function isAdmin_() {
  const me = (Session.getActiveUser().getEmail() || '').toLowerCase();
  if (!me) return false;
  if (me === (Session.getEffectiveUser().getEmail() || '').toLowerCase()) return true;   // デプロイした人は常に管理者
  const list = (PropertiesService.getScriptProperties().getProperty('ADMIN_EMAILS') || '').toLowerCase().split(',').map(s => s.trim());
  return list.indexOf(me) >= 0;
}

/** 承認ルートを保存（追加・更新）。管理者のみ */
function saveRoute(r) {
  if (!isAdmin_()) throw new Error('承認ルートを編集する権限がありません。');
  if (!String(r.name || '').trim()) throw new Error('ルート名を入力してください。');
  const approvers = String(r.approvers || '').split('\n').map(s => s.trim()).filter(Boolean);
  if (!approvers.length) throw new Error('承認者を1人以上入力してください。');
  const sh = routeSheet_(), all = getRoutes();
  const id = r.id || ('R' + Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyMMddHHmmss'));
  const target = (r.target && r.target.length ? r.target : ['all']).join(',');
  // 既定にしたら、同じ対象の他のルートの既定を外す
  if (r.isDefault) all.forEach((x, i) => {
    if (x.id !== id && x.isDefault && x.target.some(t => target.split(',').indexOf(t) >= 0 || t === 'all' || target === 'all'))
      sh.getRange(i + 2, 4).setValue('');
  });
  const row = [id, String(r.name).trim(), target, r.isDefault ? '○' : '', approvers.join('\n'), String(r.note || ''), new Date(), Session.getActiveUser().getEmail()];
  const idx = all.findIndex(x => x.id === id);
  if (idx >= 0) sh.getRange(idx + 2, 1, 1, row.length).setValues([row]);
  else sh.appendRow(row);
  return getRoutes();
}

function deleteRoute(id) {
  if (!isAdmin_()) throw new Error('承認ルートを編集する権限がありません。');
  const idx = getRoutes().findIndex(x => x.id === id);
  if (idx >= 0) routeSheet_().deleteRow(idx + 2);
  return getRoutes();
}

/* ---------- 台帳の補助 ---------- */

function ledgerCol_() {
  const c = {};
  LEDGER_COLS.forEach(([k], i) => c[k] = i + 1);
  return c;
}

/** 書類番号で台帳の行を探す。get(key) と set({key: value}) を返す */
function ledgerFind_(docNo) {
  const sh = ledger_(), last = sh.getLastRow();
  if (last < 2) return null;
  const col = ledgerCol_();
  const ids = sh.getRange(2, col._doc_no, last - 1, 1).getValues().map(r => String(r[0]));
  const i = ids.indexOf(docNo);
  if (i < 0) return null;
  const row = i + 2;
  const vals = sh.getRange(row, 1, 1, LEDGER_COLS.length).getValues()[0];
  return {
    get: (k) => vals[col[k] - 1],
    set: (obj) => Object.keys(obj).forEach(k => sh.getRange(row, col[k]).setValue(obj[k])),
    setRow: (values) => sh.getRange(row, 1, 1, values.length).setValues([values]),
  };
}

function fileIdFromUrl_(url) {
  const m = String(url).match(/[-\w]{25,}/);
  if (!m) throw new Error('PDFのファイルIDを読み取れません：' + url);
  return m[0];
}
