// 発行と訂正の流れ（Store・Import・Issue・Code）を、GAS の部品を模したもので通す。
// 文書の組み立て（Render.gs の DocumentApp）は差し替えて、渡された中身だけを記録する。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

function makeGas() {
  let seq = 0;
  const books = {};
  const files = {};
  function makeSheet(name) {
    const sh = {
      _name: name, _id: ++seq, _v: [],
      getName: () => sh._name, setName: (n) => { sh._name = n; return sh; }, getSheetId: () => sh._id,
      getLastRow: () => sh._v.length,
      getLastColumn: () => sh._v.reduce((m, r) => Math.max(m, r.length), 0),
      setFrozenRows: () => sh,
      appendRow: (row) => { sh._v.push(row.slice()); return sh; },
      getDataRange: () => ({ getValues: () => sh._v.map((r) => { const w = sh.getLastColumn(); return Array.from({ length: w }, (_, i) => (r[i] === undefined ? '' : r[i])); }) }),
      getParent: () => sh._book,
      getRange: (r, c, nr = 1, nc = 1) => ({
        getRow: () => r, getColumn: () => c, getNumRows: () => nr, getNumColumns: () => nc, getSheet: () => sh,
        setBackground: () => {}, setFontWeight: () => {},
        setValue: (v) => { while (sh._v.length < r) sh._v.push([]); sh._v[r - 1][c - 1] = v; },
        getValues: () => Array.from({ length: nr }, (_, i) => Array.from({ length: nc }, (_, j) => { const v = (sh._v[r - 1 + i] || [])[c - 1 + j]; return v === undefined ? '' : v; })),
        getValue: () => { const v = (sh._v[r - 1] || [])[c - 1]; return v === undefined ? '' : v; },
        setValues: (vals) => { vals.forEach((row, i) => { const R = r - 1 + i; while (sh._v.length <= R) sh._v.push([]); row.forEach((v, j) => { sh._v[R][c - 1 + j] = v; }); }); return { setFontWeight: () => {} }; }
      })
    };
    return sh;
  }
  function makeBook(name, id) {
    const b = { _id: id || 'book' + String(++seq).padStart(24, '0'), _name: name, _sheets: [makeSheet('シート1')] };
    Object.assign(b, {
      getId: () => b._id, getUrl: () => 'https://docs.google.com/spreadsheets/d/' + b._id,
      getSheets: () => b._sheets, getSheetByName: (n) => b._sheets.find((s) => s._name === n) || null,
      insertSheet: (n) => { const s = makeSheet(n); s._book = b; b._sheets.push(s); return s; },
      deleteSheet: (s) => { b._sheets = b._sheets.filter((x) => x !== s); }
    });
    b._sheets.forEach((s) => { s._book = b; });
    books[b._id] = b;
    files[b._id] = { name, mime: 'application/vnd.google-apps.spreadsheet' };
    return b;
  }
  const props = {};
  const mails = [];
  const g = {
    PropertiesService: { getScriptProperties: () => ({ getProperties: () => ({ ...props }), getProperty: (k) => (k in props ? props[k] : null), setProperty: (k, v) => { props[k] = v; }, deleteProperty: (k) => { delete props[k]; } }) },
    Session: { getActiveUser: () => ({ getEmail: () => g._me }), getEffectiveUser: () => ({ getEmail: () => 'owner@arclight.co.jp' }) },
    SpreadsheetApp: { openById: (id) => { if (!books[id]) throw new Error('no'); return books[id]; }, create: (n) => makeBook(n) },
    MimeType: { GOOGLE_SHEETS: 'application/vnd.google-apps.spreadsheet', PDF: 'application/pdf' },
    DriveApp: {
      getFileById: (id) => { if (!files[id]) throw new Error('no'); return { getMimeType: () => files[id].mime, getName: () => files[id].name, moveTo: (f) => { g._outside.delete(id); g._moved.push([id, f.getId()]); }, setTrashed: () => { files[id].trashed = true; },
        addEditors: (who) => { files[id].editors = who; }, getBlob: () => ({ name: files[id].name }) }; },
      getFolderById: (id) => ({
        getId: () => id, getUrl: () => 'folder:' + id, getName: () => 'folder ' + id, createFolder: (n) => g.DriveApp.getFolderById('f' + (++seq)),
        getFoldersByName: () => ({ hasNext: () => false }), getFiles: () => ({ hasNext: () => false }), getFolders: () => ({ hasNext: () => false }),
        createFile: (blob) => { const fid = 'up' + String(++seq).padStart(24, '0'); files[fid] = { name: blob.name, mime: blob.mime, bytes: blob.bytes }; return { getId: () => fid, getName: () => blob.name }; }
      }),
      getRootFolder: () => ({ createFolder: () => ({ getId: () => 'out' + (++seq) }) })
    },
    ScriptApp: {
      getProjectTriggers: () => g._triggers.map((t) => ({ getHandlerFunction: () => t.fn, getTriggerSourceId: () => t.src || null })),
      newTrigger: (fn) => { const t = { fn }; const b = { forSpreadsheet: (id) => { t.src = id; return b; }, onEdit: () => b, timeBased: () => b, everyMinutes: (m) => { t.every = m; return b; }, create: () => { g._triggers.push(t); } }; return b; }
    },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock: () => {} }) },
    Utilities: {
      base64Decode: (b64) => Buffer.from(b64, 'base64').toString('utf8'),
      newBlob: (bytes, mime, name) => ({ bytes, mime, name }),
      formatDate: (d, tz, f) => {
        const p = (n) => String(n).padStart(2, '0');
        return f.replace('yyyy', d.getFullYear()).replace('MM', p(d.getMonth() + 1)).replace('dd', p(d.getDate())).replace('HH', p(d.getHours())).replace('mm', p(d.getMinutes()));
      }
    },
    MailApp: { sendEmail: (m) => mails.push(m) },
    // アップロード：Excel の中身のかわりに、値（JSON）を base64 にして渡す。Drive.Files.copy（Google スプレッドシートへの変換）でそれを表にする
    // 法務共有の共有ドライブにあるか：_outside に入れた ID だけ外とみなす
    Drive: { Files: { get: (id) => ({ id, driveId: g._outside.has(id) ? '0Aother' : '0AAI52PM4CuD_Uk9PVA', trashed: false }), copy: (meta, id) => { const sheets = JSON.parse(files[id].bytes); const b = makeBook(meta.name); b._sheets = Object.entries(sheets).map(([n, v]) => { const s = b.insertSheet(n); s._v = v; return s; }); b._sheets = b._sheets.filter((s) => s._v.length); return { id: b._id }; } } },
    _outside: new Set(), _moved: [], _props: props, _triggers: [],
    _me: 'staff@arclight.co.jp', _books: books, _files: files, _mails: mails, _makeBook: makeBook, _rendered: []
  };
  return g;
}

function load(gas) {
  const ctx = vm.createContext(gas);
  for (const f of ['Lib.gs', 'Config.gs', 'Store.gs', 'Import.gs', 'PoHtml.gs', 'Render.gs', 'Issue.gs', 'Manage.gs', 'Code.gs']) vm.runInContext(fs.readFileSync(path.join(dir, f), 'utf8'), ctx, { filename: f });
  // 文書の組み立ては差し替える（DocumentApp は模さない）
  // PDF のかわりに、ID だけのファイルを置く（メールに添えるときに読む）
  vm.runInContext(`renderOrder_ = function (po) {
    _rendered.push(JSON.parse(JSON.stringify(po)));
    var id = 'pdf' + ('0000000000000000000000' + _rendered.length).slice(-22);
    _files[id] = { name: po.number + '-' + po.rev + (po.draft ? '-draft' : ''), mime: 'application/pdf' };
    return { docUrl: '', pdfUrl: 'https://drive.google.com/file/d/' + id + '/view', pdfId: id };
  };`, ctx);
  return ctx;
}

const J = (x) => JSON.parse(JSON.stringify(x));

const header = ['カードNo.', 'カード名', '色', 'レアリティ', 'サポート名', '特徴', '画角', 'アニメ大区分（想定時期）', 'シーン想定', 'イラスト指定', '作家名', 'ヨミ', '原稿料', '管理費込み', 'ラフ', '完成', '使用用途', 'ラフ希望', '完成希望', '備考', 'AL〆', 'B〆', ''];
const row = (no, name, artist, fee, rough, due, al, note = '') => [no, name, '赤', '', '', '木ノ葉', 'A4', '中忍試験編', '', name + 'をお願いします', artist, '', fee, '', rough, due, 'NT01', '', '', '', al, '11月20日', note];

function setupWithProgress(g, ctx, rows) {
  g._me = 'owner@arclight.co.jp';
  ctx.apiSetup();
  ctx.apiSaveSettings({ users: 'staff@arclight.co.jp', legalEmail: 'legal@arclight.co.jp', companyName: '株式会社アークライト' });
  const vend = ctx.sheet_('取引先', ctx.CONFIG.VENDORS_HEADER);
  [['V001', 'かんくろう', '個人', '', 'する'], ['V002', '藤原ひさし', '個人', '', 'する'], ['C001', '株式会社スタジオエンカウント', '法人', 'スタジオエンカウント', 'しない'], ['V003', '安達洋介', '個人', '', 'する']]
    .forEach(([k, n, kind, al, wh]) => ctx.writeObject_(vend, { '取引先コード': k, '名称（紙に書く名前）': n, '区分（個人／法人）': kind, '別名（進行表での書き方。読点区切り）': al, '源泉徴収（する／しない）': wh, 'メール': 'x@example.com', '住所': '東京都' }, null));
  const prog = g._makeBook('NARUTO_2026年10月分_進行用');
  prog._sheets[0]._name = 'NARUTO_10月進行用';
  prog._sheets[0]._v = [['NARUTO_10月進行用'], header.slice(), ...rows, ['', '', '', '', '', '', '', '', '', '', '', '', '¥300,000', '', '', '', '', '', '', '', '11/20振込', '', '']];
  g._me = 'staff@arclight.co.jp';
  return 'https://docs.google.com/spreadsheets/d/' + prog._id + '/edit#gid=' + prog._sheets[0]._id;
}

test('進行表を読んで作家ごとに発行し、直した進行表を読み直して第 2 版を出す', () => {
  const g = makeGas(), ctx = load(g);
  const url = setupWithProgress(g, ctx, [
    row('NT01-014', 'エビス', 'かんくろう', '¥60,000', '9月15日', '9月24日', '9月30日'),
    row('NT01-023', 'テウチ', 'かんくろう', '¥60,000', '9月15日', '9月24日', '9月30日'),
    row('NT01-006', 'うずまきナルト', '安達洋介', '¥130,000', '9月16日', '10月7日', '10月31日', '※株式会社スタジオエンカウント'),
    row('NT01-005', '犬塚キバ', '藤原 ひさし', '¥60,000', '9月18日', '9月30日', '9月30日')
  ]);

  const pv = J(ctx.apiPreview(url, 'NARUTO', ''));
  assert.deepEqual(pv.problems, []);
  assert.deepEqual(pv.orders.map((o) => [o.vendorName, o.lines.length, o.totals.subtotal]), [['かんくろう', 2, 120000], ['株式会社スタジオエンカウント', 1, 130000], ['藤原ひさし', 1, 60000]]);
  assert.equal(pv.orders[0].totals.withholding, 12252);
  assert.equal(pv.orders[1].totals.withholding, 0);

  const res = J(ctx.apiIssueFromProgress(url, 'NARUTO', pv.sheetName, pv.orders.map((o) => ({ vendorKey: o.vendorKey }))));
  assert.deepEqual(res.skipped, []);
  assert.deepEqual(res.done.map((d) => [d.number, d.rev]), [['ARC-POX-2026-0001', 1], ['ARC-POX-2026-0002', 1], ['ARC-POX-2026-0003', 1]]);
  assert.equal(g._mails.length, 3);
  assert.equal(g._mails[0].to, 'legal@arclight.co.jp');
  assert.equal(g._rendered[0].subject, 'NARUTO カードゲーム イラスト制作（2026年10月分）');
  assert.equal(g._rendered[1].artists[0], '安達洋介');

  // 同じ進行表を読み直すと、発行済み・変わりなし
  const again = J(ctx.apiPreview(url, 'NARUTO', ''));
  assert.ok(again.orders.every((o) => o.existing && o.diff.same));
  const none = J(ctx.apiIssueFromProgress(url, 'NARUTO', again.sheetName, [{ vendorKey: 'V001' }]));
  assert.match(none.skipped[0].reason, /変わりがありません/);

  // 進行表を直す：エビスの報酬を下げ、テウチを取りやめ、新しい行を足す
  const sh = g._books[url.split('/d/')[1].split('/')[0]]._sheets[0];
  sh._v[2][12] = '¥50,000';
  sh._v.splice(3, 1);
  sh._v.splice(5, 0, row('NT01-099', '新規', 'かんくろう', '¥70,000', '9月20日', '9月28日', '9月30日'));
  const pv2 = J(ctx.apiPreview(url, 'NARUTO', ''));
  const kan = pv2.orders.find((o) => o.vendorKey === 'V001');
  assert.equal(kan.diff.same, false);
  assert.equal(kan.diff.consent.length, 2);   // 報酬を下げる・取りやめ

  // 理由がない・同意がない → 発行しない
  let r = J(ctx.apiIssueFromProgress(url, 'NARUTO', pv2.sheetName, [{ vendorKey: 'V001' }]));
  assert.match(r.skipped[0].reason, /理由/);
  r = J(ctx.apiIssueFromProgress(url, 'NARUTO', pv2.sheetName, [{ vendorKey: 'V001', reason: '先方と協議のうえ' }]));
  assert.match(r.skipped[0].reason, /同意/);
  r = J(ctx.apiIssueFromProgress(url, 'NARUTO', pv2.sheetName, [{ vendorKey: 'V001', reason: '先方と協議のうえ', consent: true }]));
  assert.deepEqual(r.done.map((d) => [d.number, d.rev]), [['ARC-POX-2026-0001', 2]]);

  // 台帳は最新の版に書き換わり、明細は版ごとに残り、修正履歴に理由と差が残る
  const ord = J(ctx.loadOrder_('ARC-POX-2026-0001'));
  assert.equal(ord.rev, 2);
  assert.deepEqual(ord.lines.map((l) => [l.itemName, l.amount]), [['エビス', 50000], ['新規', 70000]]);
  assert.equal(ctx.linesOf_('ARC-POX-2026-0001', 1).length, 2);
  const hist = ctx.readObjects_(ctx.sheet_('修正履歴', ctx.CONFIG.HISTORY_HEADER));
  assert.equal(hist.length, 1);
  assert.match(hist[0]['変わった項目'], /取りやめ：NT01-023 テウチ/);
  assert.match(hist[0]['変わった項目'], /報酬：¥60,000 → ¥50,000/);
  assert.match(hist[0]['受注者の同意'], /^得た/);
  assert.equal(g._files[ctx.idFromUrl_(hist[0]['前の版のPDF'])].name, 'ARC-POX-2026-0001-1');
  assert.equal(g._rendered.at(-1).rev, 2);
  assert.match(g._rendered.at(-1).reason, /協議/);

  // 発注書の HTML（発注台帳アプリの発注書 r6 と同じ組み方）
  const terms = fs.readFileSync(path.join(dir, 'Terms.html'), 'utf8');
  const html = (po) => ctx.renderOrderHtml_(po, { style: '<style></style>', terms });
  const first = html(g._rendered[0]);
  const order = ['■ 発注概要', '■ 支払情報', '■ 受領確認（承諾）', '発注書　別紙（明細）', '■ 業務明細', '■ 通知先', 'class="lb-standard-terms"'].map((t) => first.indexOf(t));
  assert.ok(order.every((i, k) => i > 0 && (k === 0 || order[k - 1] < i)), '節の並び ' + order);
  assert.match(first, /<div class="vendor-name">かんくろう　様<\/div>/);
  assert.match(first, /確定額 小計（税抜）<\/th><td><strong class="total-amount">¥ 120,000<\/strong>/);
  assert.match(first, /<th>源泉徴収<\/th><td>対象<\/td>/);
  assert.match(first, /納期：2026年9月24日　／　支払日：2026年10月20日/);
  assert.match(first, /ラフの期日：2026年9月15日/);
  assert.match(first, /発注書番号 ARC-POX-2026-0001/);   // 約款の頭
  assert.doesNotMatch(first, /%%ORDER_NO%%|\{\{/);
  assert.doesNotMatch(first, /訂正し、これに代わる/);
  const corp = html(g._rendered[1]);
  assert.match(corp, /株式会社スタジオエンカウント　御中/);
  assert.match(corp, /制作を担当する作家：安達洋介/);
  assert.match(corp, /<th>源泉徴収<\/th><td>対象外<\/td>/);
  const rev2 = html(g._rendered.at(-1));
  assert.match(rev2, /書類番号: ARC-POX-2026-0001（第2版）/);
  assert.match(rev2, /を訂正し、これに代わるものです（訂正の理由は次ページ）。/);
  assert.match(rev2, /■ 訂正<\/p>[\s\S]*訂正の理由：先方と協議のうえ/);
  assert.ok(rev2.indexOf('■ 訂正</p>') > rev2.indexOf('class="page-break"'), '訂正の理由は 2 ページ目');
  // 文字は HTML として逃がす
  assert.match(html({ ...g._rendered[0], subject: '<b>件名</b>' }), /件名: <strong>&lt;b&gt;件名&lt;\/b&gt;<\/strong>/);
});

test('入力フォームで作り、フォームで直す・使える人でなければ断る', () => {
  const g = makeGas(), ctx = load(g);
  setupWithProgress(g, ctx, []);
  const first = J(ctx.apiIssueFromForm({
    titleCode: 'OP', vendorKey: 'V002', lines: [{ itemNo: 'OP20-024', itemName: 'イヌアラシ三銃士', amount: '60000', rough: '2026-09-07', due: '2026-09-11', closing: '', spec: { 'イラスト指定': 'スーロン化', '画角': 'A4' } }]
  }));
  assert.equal(first.number, 'ARC-POX-2026-0001');
  const rendered = J(g._rendered[0]);
  assert.equal(rendered.lines[0].payDue, '2026-10-20');   // 締め日が空 → 納期の月の翌月 20 日
  assert.deepEqual(rendered.lines[0].spec.map((s) => s.label), ['画角', 'イラスト指定']);   // タイトル設定の順

  assert.throws(() => ctx.apiIssueFromForm({ titleCode: 'OP', vendorKey: 'V002', lines: [{ itemName: 'x', amount: '1000' }] }), /納期を入れてください/);

  const loaded = J(ctx.apiLoadOrder('ARC-POX-2026-0001'));
  loaded.lines[0].due = '2026-09-18';
  const rev = J(ctx.apiIssueFromForm({ titleCode: 'OP', vendorKey: 'V002', revisionOf: loaded.number, reason: '納期の延長', lines: loaded.lines }));
  assert.deepEqual([rev.number, rev.rev], ['ARC-POX-2026-0001', 2]);
  assert.throws(() => ctx.apiIssueFromForm({ titleCode: 'OP', vendorKey: 'V002', revisionOf: loaded.number, reason: 'x', lines: loaded.lines }), /変わりがありません/);
  assert.throws(() => ctx.apiIssueFromForm({ titleCode: 'OP', vendorKey: 'V001', revisionOf: loaded.number, reason: 'x', lines: loaded.lines }), /発注先は変えられません/);

  g._me = 'someone@arclight.co.jp';
  assert.throws(() => ctx.apiPreview('x', 'OP', ''), /使えません/);
  assert.throws(() => ctx.apiSaveTitle({}), /使えません/);   // ① ゲームの仕様の列は、使える人なら直せる（管理者でなくてもよい）
});

test('取引先にない作家は発行しない・タイトル設定の列の対応で読み方が変わる', () => {
  const g = makeGas(), ctx = load(g);
  const url = setupWithProgress(g, ctx, [row('NT01-001', 'テスト', '未登録の作家', '¥60,000', '9月15日', '9月24日', '9月30日')]);
  const pv = J(ctx.apiPreview(url, 'NARUTO', ''));
  assert.equal(pv.orders.length, 0);
  assert.match(pv.unresolved[0].error, /取引先にありません/);

  // 「完成」の見出しを「完成日」に変えると止まる → タイトル設定に別名を足すと読める
  const sh = g._books[url.split('/d/')[1].split('/')[0]]._sheets[0];
  sh._v[1][15] = '完成日';
  assert.match(J(ctx.apiPreview(url, 'NARUTO', '')).problems[0], /納期/);
  g._me = 'owner@arclight.co.jp';
  const t = J(ctx.apiGetTitle('NARUTO'));
  t.columns.roles.due.push('完成日');
  ctx.apiSaveTitle(t);
  assert.deepEqual(J(ctx.apiPreview(url, 'NARUTO', '')).problems, []);
});


test('Excel のアップロード：保存して読み込み、直した Excel をもう一度アップロードすると前の発注に当たって第 2 版になる', () => {
  const g = makeGas(), ctx = load(g);
  setupWithProgress(g, ctx, []);
  const sheetOf = (rows) => ({ 'カードリスト（関係ないシート）': [['ワンピースカードゲーム：カードリスト'], ['カードNo.', 'カード名', 'AL作家名']], 'NARUTO_10月進行用': [['NARUTO_10月進行用'], header, ...rows] });
  const b64 = (o) => Buffer.from(JSON.stringify(o), 'utf8').toString('base64');

  assert.throws(() => ctx.apiUploadSource('進行表.pdf', b64({})), /Excel/);
  const up = J(ctx.apiUploadSource('NARUTO_2026年10月分_進行用.xlsx', b64(sheetOf([row('NT01-014', 'エビス', 'かんくろう', '¥60,000', '9月15日', '9月24日', '9月30日')]))));
  assert.match(up.savedAs, /^\d{8}-\d{4}_NARUTO_2026年10月分_進行用\.xlsx$/);

  const pv = J(ctx.apiPreview(up.url, 'NARUTO', ''));
  assert.equal(pv.sheetName, 'NARUTO_10月進行用');          // 関係ないシートは選ばない
  assert.equal(pv.progressKey, 'NARUTO|2026-10|naruto_10月進行用');
  const r1 = J(ctx.apiIssueFromProgress(up.url, 'NARUTO', pv.sheetName, [{ vendorKey: 'V001' }]));
  assert.equal(r1.done[0].number, 'ARC-POX-2026-0001');
  assert.ok(Object.values(g._files).filter((f) => f.name.startsWith('[読み込み用]')).every((f) => f.trashed));   // 変換した写しは消す

  // 直した Excel（別のファイル）をアップロード → 同じタイトル・月・シート・発注先の発注に当たる
  const up2 = J(ctx.apiUploadSource('NARUTO_2026年10月分_進行用（修正）.xlsx', b64(sheetOf([row('NT01-014', 'エビス', 'かんくろう', '¥70,000', '9月15日', '9月24日', '9月30日')]))));
  const pv2 = J(ctx.apiPreview(up2.url, 'NARUTO', ''));
  assert.equal(pv2.orders[0].existing.number, 'ARC-POX-2026-0001');
  const r2 = J(ctx.apiIssueFromProgress(up2.url, 'NARUTO', pv2.sheetName, [{ vendorKey: 'V001', reason: '報酬の増額' }]));
  assert.deepEqual(r2.done.map((d) => [d.number, d.rev]), [['ARC-POX-2026-0001', 2]]);

  // 訂正のタブからも：発注番号で読み込み、直した Excel で比べる
  const up3 = J(ctx.apiUploadSource('NARUTO_2026年10月分_進行用.xlsx', b64(sheetOf([row('NT01-014', 'エビス', 'かんくろう', '¥70,000', '9月15日', '9月28日', '9月30日')]))));
  const rv = J(ctx.apiPreviewRevision('ARC-POX-2026-0001', up3.url, ''));
  assert.deepEqual(rv.orders[0].diff.changed.map((c) => c.label), ['納期']);
  const r3 = J(ctx.apiIssueRevisionFromProgress('ARC-POX-2026-0001', up3.url, '', '納期の延長', false));
  assert.equal(r3.rev, 3);
});

test('保存先は法務共有に固定：設定では変えられず、外にある台帳は初期設定で移す', () => {
  const g = makeGas(), ctx = load(g);
  g._me = 'owner@arclight.co.jp';
  // 前の版でマイドライブに作った台帳と出力フォルダ
  const old = g._makeBook('業務委託発注書_発注番号台帳');
  g._props.ledgerId = old._id; g._props.outputFolderId = 'oldout'; g._props.tmpFolderId = 'oldtmp';
  g._outside.add(old._id); g._outside.add('oldout'); g._outside.add('oldtmp');
  let b = J(ctx.apiBootstrap());
  assert.equal(b.ready, false); assert.equal(b.notLegal, true);
  assert.throws(() => ctx.ledgerBook_(), /法務共有/);

  const r = J(ctx.apiSetup());
  assert.ok(r.moved.includes('台帳'));
  assert.equal(r.settings.ledgerId, old._id, '台帳は作り直さず移す（発注番号を続ける）');
  assert.notEqual(r.settings.outputFolderId, 'oldout');
  assert.ok(g._moved.some(([id, to]) => id === old._id && to === r.settings.outputFolderId));
  assert.ok(!('tmpFolderId' in g._props), '法務共有の外の読み込み用フォルダは使わない');
  b = J(ctx.apiBootstrap());
  assert.equal(b.ready, true);

  // 設定の「保存」では保存先を変えられない
  ctx.apiSaveSettings({ ledgerId: 'https://docs.google.com/spreadsheets/d/xxxxxxxxxxxxxxxxxxxxxxxx/edit', outputFolderId: 'elsewhere', companyName: 'A' });
  const s = J(ctx.getSettings_());
  assert.equal(s.ledgerId, old._id); assert.equal(s.outputFolderId, r.settings.outputFolderId); assert.equal(s.companyName, 'A');

  // タイトルの出力フォルダも法務共有の中だけ
  g._outside.add('mydrivefolder000000000000');
  const t = J(ctx.listTitles_(true)[0]); delete t._row;
  t.outputFolderId = 'https://drive.google.com/drive/folders/mydrivefolder000000000000';
  assert.throws(() => ctx.saveTitle_(t, 'owner@arclight.co.jp'), /法務共有/);
  assert.throws(() => ctx.outputFolder_({ name: 'X', outputFolderId: 'mydrivefolder000000000000' }), /法務共有/);
  t.outputFolderId = 'https://drive.google.com/drive/folders/legalsubfolder00000000000';
  ctx.saveTitle_(t, 'owner@arclight.co.jp');
  assert.equal(J(ctx.listTitles_(true)).find((x) => x.code === t.code).outputFolderId, 'legalsubfolder00000000000');
});

test('手順 ③〜⑦：管理台帳を作って第 1 版を発行・メールで送り、管理台帳の変更から訂正版を準備して送り、納品検収で業務完了', () => {
  const g = makeGas(), ctx = load(g);
  const url = setupWithProgress(g, ctx, [
    row('NT01-014', 'エビス', 'かんくろう', '¥60,000', '9月15日', '9月24日', '9月30日'),
    row('NT01-023', 'テウチ', 'かんくろう', '¥60,000', '9月15日', '9月24日', '9月30日'),
    row('NT01-005', '犬塚キバ', '藤原 ひさし', '¥60,000', '9月18日', '9月30日', '9月30日')
  ]);
  ctx.MANAGE.QUIET_MS = 0;
  const pv = J(ctx.apiPreview(url, 'NARUTO', ''));
  assert.equal(pv.manageSheet, '');

  // ③ かんくろうだけ発行する（藤原ひさしは選ばない → 管理台帳で「準備完了（新規）」になり ⑥ で出せる）
  const c = J(ctx.apiCreateManage(url, 'NARUTO', pv.sheetName, [{ vendorKey: 'V001' }]));
  assert.deepEqual(c.done.map((d) => [d.number, d.rev]), [['ARC-POX-2026-0001', 1]]);
  const bookId = g._props['manageBook:NARUTO'];
  const book = g._books[bookId], sh = book.getSheetByName('NARUTO_10月進行用');
  assert.ok(sh, '管理台帳にシートができる');
  assert.deepEqual(book._sheets.map((x) => x._name), ['NARUTO_10月進行用'], '空の「シート1」は消す');
  assert.match(sh._v[0][0], /^管理台帳：NARUTO.*2026年10月分（元のシート：NARUTO_10月進行用 ／/);
  const H = sh._v[2], C = (name) => H.indexOf(name);
  assert.ok(C('■発注番号') > 0 && C('■納品検収完了日') > C('■準備'));
  assert.equal(sh._v[3][C('■発注番号')], 'ARC-POX-2026-0001');
  assert.equal(sh._v[3][C('■状態')], '発行済・未送付');
  assert.match(sh._v[5][C('■準備')], /^準備完了（新規）/);
  assert.equal(g._files[bookId].editors.join(), 'staff@arclight.co.jp', '使える人が管理台帳を編集できる');
  assert.deepEqual(g._triggers.map((t) => [t.fn, t.src || '', t.every || 0]), [['onManageEdit', bookId, 0], ['manageTick', '', 5]]);
  // 同じ月の Excel をもう一度読むと、③ はできない
  assert.equal(J(ctx.apiPreview(url, 'NARUTO', '')).manageSheet, 'NARUTO_10月進行用');
  assert.throws(() => ctx.apiCreateManage(url, 'NARUTO', pv.sheetName, [{ vendorKey: 'V001' }]), /もうあります/);

  // ④ 未送付を送る：取引先のメールへ PDF を添えて
  let st = J(ctx.apiManageStatus());
  assert.deepEqual(st.unsent.map((o) => o.number), ['ARC-POX-2026-0001']);
  assert.deepEqual(st.ready.map((r) => r.vendor), ['藤原ひさし']);
  g._mails.length = 0;
  const s4 = J(ctx.apiSendIssued(['ARC-POX-2026-0001']));
  assert.deepEqual(s4.skipped, []);
  assert.equal(g._mails.length, 1);
  assert.equal(g._mails[0].to, 'x@example.com');
  assert.equal(g._mails[0].replyTo, 'staff@arclight.co.jp');
  assert.match(g._mails[0].subject, /^【発注書】NARUTO.*（ARC-POX-2026-0001）$/);
  assert.match(g._mails[0].body, /かんくろう 様[\s\S]*発注番号 ARC-POX-2026-0001/);
  assert.equal(g._mails[0].attachments[0].name, 'ARC-POX-2026-0001-1');
  assert.equal(J(ctx.apiManageStatus()).unsent.length, 0);
  assert.equal(sh._v[3][C('■状態')], '発行済・送付済');
  assert.throws(() => { const r = ctx.sendIssued_(['ARC-POX-2026-0001'], 'staff@arclight.co.jp'); if (r.skipped.length) throw new Error(r.skipped[0].reason); }, /もう送って/);

  // ⑤ 管理台帳を直す（エビスの報酬を上げる）→ 確認中 → 理由がないので要対応 → 理由を書くと準備完了・下書き
  const edit = (r, name, v) => { sh._v[r][typeof name === 'number' ? name : C(name)] = v; ctx.onManageEdit({ range: sh.getRange(r + 1, (typeof name === 'number' ? name : C(name)) + 1) }); };
  edit(3, 12, '¥70,000');
  assert.equal(sh._v[3][C('■準備')], '変更あり（確認中）');
  ctx.manageTick();
  assert.match(sh._v[3][C('■準備')], /^要対応：■変更の理由/);
  assert.match(sh._v[3][C('■変わった項目')], /報酬：¥60,000 → ¥70,000/);
  edit(3, '■変更の理由', '作業量の増加');
  ctx.manageTick();
  assert.equal(sh._v[3][C('■準備')], '準備完了（第2版。⑥ で送れます）');
  assert.equal(sh._v[4][C('■準備')], '準備完了（第2版。⑥ で送れます）', '同じ発注の行はみな同じ');
  st = J(ctx.apiManageStatus());
  const ready = st.ready.find((r) => r.number === 'ARC-POX-2026-0001');
  assert.equal(ready.nextRev, 2);
  assert.ok(g._rendered.at(-1).draft && g._rendered.at(-1).rev === 2, '下書きの PDF を作る');
  assert.equal(st.unsent.length, 0);

  // 報酬を下げる変更は受注者の同意が要る
  edit(4, 12, '¥50,000');
  ctx.manageTick();
  assert.match(sh._v[3][C('■準備')], /^要対応：受注者の同意/);
  edit(4, '■受注者の同意', '済');
  ctx.manageTick();
  assert.match(sh._v[3][C('■準備')], /^準備完了/);

  // ⑥ 準備完了を送る：第 2 版を発行してメール。新規（藤原ひさし）は第 1 版を発行してメール
  g._mails.length = 0;
  const keys = J(ctx.apiManageStatus()).ready.map((r) => r.key);
  const s6 = J(ctx.apiSendPrepared(keys));
  assert.deepEqual(s6.skipped, []);
  assert.deepEqual(s6.done.map((d) => [d.number, d.rev]).sort(), [['ARC-POX-2026-0001', 2], ['ARC-POX-2026-0002', 1]]);
  const vendorMails = g._mails.filter((m) => m.attachments);
  assert.equal(vendorMails.length, 2);
  const rev2 = vendorMails.find((m) => /訂正（第2版）/.test(m.subject));
  assert.match(rev2.body, /訂正の理由：作業量の増加/);
  assert.match(rev2.body, /報酬：¥60,000 → ¥70,000/);
  assert.equal(sh._v[3][C('■版')], 2);
  assert.equal(sh._v[3][C('■準備')], '');
  assert.equal(sh._v[5][C('■発注番号')], 'ARC-POX-2026-0002');
  assert.equal(J(ctx.apiManageStatus()).ready.length, 0);
  const hist = ctx.readObjects_(ctx.sheet_('修正履歴', ctx.CONFIG.HISTORY_HEADER));
  assert.equal(hist[0]['理由'], '作業量の増加');
  assert.match(hist[0]['受注者の同意'], /^得た/);
  assert.ok(Object.values(g._files).filter((f) => /-draft$/.test(f.name)).every((f) => f.trashed), '送ったら下書きは消す');

  // ⑦ 納品検収完了日を全品目に入れると業務完了。1 つ消すと発行済に戻る
  edit(3, '■納品検収完了日', '2026/10/10');
  ctx.manageTick();
  assert.equal(ctx.findOrder_('ARC-POX-2026-0001')['状態'], '発行済');
  edit(4, '■納品検収完了日', '2026/10/12');
  ctx.manageTick();
  assert.equal(ctx.findOrder_('ARC-POX-2026-0001')['状態'], '業務完了');
  assert.equal(ctx.findOrder_('ARC-POX-2026-0001')['業務完了日'], '2026-10-12');
  assert.equal(sh._v[3][C('■状態')], '業務完了');
  st = J(ctx.apiManageStatus());
  assert.deepEqual(st.done.map((o) => o.number), ['ARC-POX-2026-0001']);
  // 業務完了の発注を直しても訂正しない
  edit(3, 12, '¥80,000');
  ctx.manageTick();
  assert.match(sh._v[3][C('■準備')], /^要対応：業務完了/);
  edit(3, 12, '¥70,000');
  edit(4, '■納品検収完了日', '');
  ctx.manageTick();
  assert.equal(ctx.findOrder_('ARC-POX-2026-0001')['状態'], '発行済');

  // テストの送り先：そこにだけ送り、送ったことにはしない
  g._me = 'owner@arclight.co.jp';
  ctx.apiSaveSettings({ mailTestTo: 'me@arclight.co.jp' });
  g._me = 'staff@arclight.co.jp';
  g._mails.length = 0;
  const L2 = ctx.findOrder_('ARC-POX-2026-0002');
  ctx.writeObject_(ctx.sheet_('台帳', ctx.CONFIG.LEDGER_HEADER), { '送付した版': '' }, L2._row);
  ctx.apiSendIssued(['ARC-POX-2026-0002']);
  assert.equal(g._mails[0].to, 'me@arclight.co.jp');
  assert.match(g._mails[0].subject, /^【テスト】/);
  assert.equal(J(ctx.apiManageStatus()).unsent.length, 1);
});
