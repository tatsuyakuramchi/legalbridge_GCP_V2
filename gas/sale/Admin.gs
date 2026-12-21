/**
 * 管理者用の設定画面（Index.html の「設定」タブ）から呼ばれる処理
 *   ・クラウドサイン・当社情報・管理者の設定
 *   ・テンプレート（雛形）の設置・入れ替え・アップロード
 *   ・初期設定（setup）の実行
 * 承認ルートの保存・削除は CloudSign.gs の saveRoute / deleteRoute。
 */

const SETTING_KEYS = [
  ['CS_CLIENT_ID', 'クラウドサインのクライアントID', 'secret'],
  ['CS_ENV', 'クラウドサインの環境', 'env'],
  ['CS_LEGAL_EMAIL', '送信依頼の宛先（法務）', 'email'],
  ['CS_DRAFT_URL', '下書きを開くURLの型（{id}＝書類ID）', 'text'],
  ['ARC_BANK', '当社の振込先（売主版の既定値）', 'bank'],
  ['ARC_INVOICE_NO', '当社の登録番号（T＋13桁）', 'invoice'],
  ['ARC_NAME', '当社の名称（変更覚書の当事者）', 'party'],
  ['ARC_ADDRESS', '当社の住所（変更覚書の当事者）', 'party'],
  ['ARC_REP', '当社の代表者（役職・氏名）', 'party'],
  ['OUTPUT_FOLDER_ID', '出力先フォルダ（URLまたはID）', 'folder'],
  ['ADMIN_EMAILS', '管理者（カンマ区切り）', 'admins'],
];
const BANK_PARTS = ['金融機関名', '支店名', '種別', '口座番号', '口座名義'];
// 以前の版が入れていた仮の値は「未設定」として扱う
const isPlaceholder_ = (v) => !v || /^（/.test(v) || v === 'T0000000000000';

function requireAdmin_() {
  if (!isAdmin_()) throw new Error('この操作は管理者だけが行えます。');
}

/** 設定画面の表示内容 */
function getAdminSettings() {
  requireAdmin_();
  const p = PropertiesService.getScriptProperties();
  const val = (k) => p.getProperty(k) || '';
  const settings = SETTING_KEYS.map(([k, label, type]) => {
    let v = val(k);
    if (isPlaceholder_(v)) v = '';
    const x = { key: k, label: label, type: type, value: type === 'secret' ? '' : v };
    if (type === 'secret') x.masked = v ? '設定済み（…' + v.slice(-4) + '）' : '未設定';
    if (type === 'bank') { try { x.parts = JSON.parse(val('ARC_BANK_PARTS') || '[]'); } catch (e) { x.parts = []; } if (!x.parts.length && v) x.parts = [v]; x.labels = BANK_PARTS; }
    if (type === 'folder' && v) {
      try {
        const f = DriveApp.getFolderById(v);
        x.name = f.getName() + (f.getOwner() ? '（マイドライブ）' : '（共有ドライブ）');
        x.url = f.getUrl();
      } catch (e) { x.name = '（開けません）'; }
    }
    if (type === 'admins') x.owner = Session.getEffectiveUser().getEmail();
    if (type === 'party') x.def = ARC_PARTY[{ ARC_NAME: 'name', ARC_ADDRESS: 'address', ARC_REP: 'rep' }[k]];
    return x;
  });
  const url = (id, kind) => { try { return id ? (kind === 'folder' ? DriveApp.getFolderById(id).getUrl() : DriveApp.getFileById(id).getUrl()) : ''; } catch (e) { return ''; } };
  const templates = tplKeys_().map(k => {
    const id = val(tplKind_(k).tpl);
    let updated = '';
    try { if (id) updated = Utilities.formatDate(DriveApp.getFileById(id).getLastUpdated(), 'Asia/Tokyo', 'yyyy/MM/dd HH:mm'); } catch (e) {}
    return { key: k, variant: tplKind_(k).variant, id: id, url: url(id), updated: updated };
  });
  let srcFolderUrl = '';
  try {
    const f = DriveApp.getFolderById(val('OUTPUT_FOLDER_ID')).getFoldersByName(SRC_FOLDER_NAME);
    if (f.hasNext()) srcFolderUrl = f.next().getUrl();
  } catch (e) {}
  return {
    settings: settings, templates: templates,
    folderUrl: url(val('OUTPUT_FOLDER_ID'), 'folder'), ledgerUrl: url(val('LEDGER_ID')), srcFolderUrl: srcFolderUrl,
    triggers: ScriptApp.getProjectTriggers().map(t => t.getHandlerFunction()),
    me: Session.getActiveUser().getEmail(),
  };
}

/** 設定を保存。クライアントIDは空欄なら変更しない */
function saveAdminSettings(obj) {
  requireAdmin_();
  const p = PropertiesService.getScriptProperties();
  const me = (Session.getActiveUser().getEmail() || '').toLowerCase();
  const own = (Session.getEffectiveUser().getEmail() || '').toLowerCase();
  const moveNotes = [];
  SETTING_KEYS.forEach(([k, label, type]) => {
    if (!(k in obj)) return;
    let v = type === 'bank' ? '' : String(obj[k] || '').trim();
    if (type === 'secret' && !v) return;
    if (type === 'env' && ['sandbox', 'production'].indexOf(v) < 0) throw new Error('環境は sandbox か production を選んでください。');
    if (type === 'email' && v && !/^[^@\s]+@[^@\s]+$/.test(v)) throw new Error(label + 'をメールアドレスで入力してください。');
    if (type === 'invoice' && v && !/^T\d{13}$/.test(v)) throw new Error('登録番号は「T＋13桁の数字」で入力してください。');
    if (type === 'bank') {
      const parts = (obj[k] || []).map(x => String(x || '').trim());
      if (parts.some(Boolean) && parts.filter(Boolean).length < BANK_PARTS.length) throw new Error('当社の振込先は5項目すべて入力してください（' + BANK_PARTS.join('・') + '）。');
      v = parts.filter(Boolean).join(' ');
      if (v) p.setProperty('ARC_BANK_PARTS', JSON.stringify(parts)); else p.deleteProperty('ARC_BANK_PARTS');
    }
    if (type === 'folder') {
      if (!v) return;   // 空欄なら変更しない
      const m = v.match(/[-\w]{25,}/);
      if (!m) throw new Error('出力先フォルダのURLまたはIDを確認してください。');
      let dest;
      try { dest = DriveApp.getFolderById(m[0]); dest.getName(); }
      catch (e) { throw new Error('出力先フォルダを開けません。デプロイした人（' + Session.getEffectiveUser().getEmail() + '）がそのフォルダ（共有ドライブならそのドライブ）のメンバーになっているか確認してください。'); }
      v = m[0];
      const old = p.getProperty('OUTPUT_FOLDER_ID');
      if (old !== v && obj.MOVE_EXISTING) moveNotes.push.apply(moveNotes, moveExisting_(old, dest));
    }
    if (type === 'admins') {
      v = v.split(/[,\s、]+/).map(x => x.trim()).filter(Boolean).join(',');
      if (me !== own && v.toLowerCase().split(',').indexOf(me) < 0) throw new Error('自分を管理者から外すことはできません（外すと設定画面に入れなくなります）。');
    }
    if (v) p.setProperty(k, v); else p.deleteProperty(k);
  });
  CacheService.getScriptCache().removeAll(['cs_token_sandbox', 'cs_token_production']);
  const res = getAdminSettings();
  res.notes = moveNotes;
  return res;
}

/**
 * 保存先を変えたとき、これまでの雛形（雛形・雛形_差し替え用の中身）と台帳を新しいフォルダへ移す。
 * 作成済みの契約書ファイルは元のフォルダに残す。移せなかったものは理由を返す。
 */
function moveExisting_(oldId, dest) {
  const notes = [], p = PropertiesService.getScriptProperties();
  const oldFolder = openOrNull_(() => DriveApp.getFolderById(oldId));
  const sub = (name) => dest.getFoldersByName(name).hasNext() ? dest.getFoldersByName(name).next() : dest.createFolder(name);
  if (oldFolder) {
    [SRC_FOLDER_NAME, TPL_FOLDER_NAME].forEach(name => {
      const it = oldFolder.getFoldersByName(name);
      if (!it.hasNext()) return;
      const from = it.next(), to = sub(name), files = from.getFiles();
      let n = 0, ng = 0;
      while (files.hasNext()) { const f = files.next(); try { f.moveTo(to); n++; } catch (e) { ng++; } }
      notes.push(`${name}：${n}件を移動` + (ng ? `（${ng}件は権限がなく移動できません）` : ''));
    });
  }
  const ledger = openOrNull_(() => DriveApp.getFileById(p.getProperty('LEDGER_ID')));
  if (ledger) {
    try { ledger.moveTo(dest); notes.push('台帳を移動しました（URLは変わりません）'); }
    catch (e) { notes.push('台帳は移動できませんでした（共有ドライブの「コンテンツ管理者」以上の権限が必要です）。ドライブで手動で移動してください'); }
  }
  return notes;
}

/** 画面の入力内容を保存してから接続テスト（保存前にテストしても入力した値で確かめる） */
function saveAndTestCloudSign(obj) {
  const settings = saveAdminSettings(obj);
  return { settings: settings, message: testCloudSign() };
}

/** クラウドサインの接続テスト（トークンを取れるか） */
function testCloudSign() {
  requireAdmin_();
  CacheService.getScriptCache().removeAll(['cs_token_sandbox', 'cs_token_production']);
  const cs = csProps_();
  csToken_(cs);
  return `接続できました（${cs.env === 'production' ? '本番' : 'サンドボックス'}）。`;
}

/** 初期設定を画面から実行 */
function adminRunSetup() {
  requireAdmin_();
  return setup();
}

/**
 * テンプレートの設置・入れ替え
 *   mode = 'bundled' … ツールに同梱の雛形（最新版）で3本とも設置し直す
 *   mode = 'folder'  … 「雛形_差し替え用」フォルダのWordで入れ替える
 */
function adminInstallTemplates(mode) {
  requireAdmin_();
  const base = ensureBase_(), msgs = [];
  tplKeys_().forEach(k => {
    const src = mode === 'bundled' ? createBundled_(k, base) : findSource_(k, base, false);
    if (!src) { msgs.push(`見つかりません：${tplKind_(k).variant}`); return; }
    const n = registerTemplate_(k, src, base);
    msgs.push(`${tplKind_(k).variant}：設置しました（差し込み記号 ${n} か所）`);
  });
  return { log: msgs.join('\n'), settings: getAdminSettings() };
}

/** 1つの版の雛形をWordのアップロードで入れ替える（b64＝ファイルの中身） */
function uploadTemplate(k, b64, fileName) {
  requireAdmin_();
  const ver = tplKind_(k);
  if (!ver) throw new Error('雛形の種類を選んでください。');
  if (!/\.docx$/i.test(fileName || '')) throw new Error('Word（.docx）ファイルを選んでください。');
  const base = ensureBase_();
  const src = base.srcFolder.createFile(Utilities.newBlob(Utilities.base64Decode(b64), MimeType.MICROSOFT_WORD, ver.docxName));
  let n;
  try { n = registerTemplate_(k, src, base); }
  catch (e) { src.setTrashed(true); throw e; }   // 雛形でなければ、アップロードしたWordも残さない
  // 登録できたら、差し替え用フォルダの同じ版の古いWordはゴミ箱へ（どれが最新か迷わないように）
  const it = base.srcFolder.searchFiles(`title contains '${ver.key}' and trashed = false`);
  while (it.hasNext()) { const f = it.next(); if (f.getId() !== src.getId()) f.setTrashed(true); }
  return { log: `${ver.variant}：アップロードしたWordで入れ替えました（差し込み記号 ${n} か所）`, settings: getAdminSettings() };
}
