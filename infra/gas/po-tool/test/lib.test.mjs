// Lib.gs・Config.gs を GAS の外で確かめる：node --test infra/gas/po-tool/test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.dirname(fileURLToPath(import.meta.url));
// 同じ realm で読む（別の context だと配列・オブジェクトの比較が合わない）
for (const f of ['Lib.gs', 'Config.gs']) vm.runInThisContext(fs.readFileSync(path.join(dir, '..', f), 'utf8'), { filename: f });
const ctx = globalThis;
const Lib = ctx.Lib;
const title = (code) => JSON.parse(JSON.stringify(ctx.DEFAULT_TITLES.find((t) => t.code === code)));

// 進行表の形（NARUTO_2026年10月分_進行用.xlsx の抜き書き。見出しのない列が 2 つ、年のない日付、合計の行）
const naruto = [
  ['NARUTO_10月進行用'],
  ['カードNo.', 'カード名', '色', 'レアリティ', 'サポート名', '特徴', '画角', 'アニメ大区分（想定時期）', 'シーン想定', 'イラスト指定', '作家名', 'ヨミ', '原稿料', '管理費込み', 'ラフ', '完成', '使用用途', 'ラフ希望', '完成希望', '備考', 'AL〆', 'B〆', '', ''],
  ['NT01-006', 'うずまきナルト', '赤', '', '', '木ノ葉隠れの里/第七班/人柱力', 'A4・タテ長350dpi〜', '風影奪還の章', '', '影分身を出そうと印を結んでいるナルトを格好良くお願いします。', '安達洋介', 'ｱﾀﾞﾁﾖｳｽｹ', '¥130,000', '¥150,000', '9月16日', '10月7日', 'NT01', '9月18日', '10月5日', '', '10月31日', '11月20日', '※株式会社スタジオエンカウント', ''],
  ['NT01-094', '猿飛ヒルゼン', '緑', '', '', '木ノ葉隠れの里/五影', 'A4・タテ長350dpi〜', '木ノ葉崩し編', '', '忍び装束のヒルゼンを渋格好良くお願いします。', '金田榮路', 'ｶﾈﾀﾞｴｲｼﾞ', '¥70,000', '¥90,000', '9月28日', '10月25日', 'NT01', '9月18日', '10月5日', '', '10月31日', '11月20日', '', ''],
  ['NT01-014', 'エビス', '赤', '', 'ハレンチはこの私が許しませんぞーーーーー!!', '木ノ葉隠れの里', 'A4・タテ長350dpi〜', '木ノ葉崩し編', '【単行本】巻ノ十', '自来也に向かって行っているエビス', 'かんくろう', 'ｶﾝｸﾛｳ', '¥60,000', '¥80,000', '9月15日', '9月24日', 'NT01', '9月18日', '10月5日', '', '9月30日', '11月20日', '', ''],
  ['NT01-023', 'テウチ', '赤', '', '', '木ノ葉隠れの里', 'A4・タテ長350dpi〜', 'サバイバル演習編', '', 'ラーメンを差し出すテウチ', 'かんくろう', 'ｶﾝｸﾛｳ', '¥60,000', '¥80,000', '9月15日', '9月24日', 'NT01', '9月18日', '10月5日', '', '9月30日', '11月20日', '', ''],
  ['', '', '', '', '', '', '', '', '', '', '', '', '¥4,050,000', '¥4,880,000', '', '', '', '', '', '', '11/20振込', '11/15振込', '', '']
];

// BS（列の名前の揺れ：ﾖﾐ・管理費込・「 ラフ 」・画格、完成が空、B〆 の年の誤り、ラフ＞完成）
const bs = [
  ['RBS05用_12月分進行用'],
  ['カードNo.', 'カード名', '色', 'レアリティ', 'カード種類', '画格', '系統', 'スピリットデザイン・造形', 'イラスト指定', '背景', '作家名', 'ﾖﾐ', '原稿料', '管理費込', ' ラフ ', ' 完成 ', '使用用途', 'ラフ希望', '完成希望', 'フレーバーテキスト', 'AL〆', 'B〆', ''],
  ['Poseidon083A', '勇硬の彩化ランシュラン（仮）', '白', 'X', 'スピリット', 'A4・タテ長・350dpi', '鉱人', '銀色の鎧を纏ったユニコーン', '嘶いているところ', '岩場と青空', 'ダイエクスト', 'ﾀﾞｲｴｸｽﾄ', '¥100,000', '¥120,000', '12/2/2026', '11/30/2026', 'RBS05', '11/13/2026', '12/7/2026', '', '11/30/2026', '12/20/2026', ''],
  ['RBS05-CP', '超時空重力炉', '白', '', 'ネクサス', 'A4・タテ長・350dpi', '', 'パラレルイラスト', 'J をお願いします', '超時空重力炉', '匈歌ハトリ', 'ｷｮｳｶﾊﾄﾘ', '¥80,000', '¥90,000', '11/23/2026', '', '27RBS01-CP用', '11/27/2026', '12/11/2026', '', '12/31/2026', '1/20/2026', ''],
  ['Poseidon044A', '魔女帝ディアマリス', '紫', 'X', 'スピリット', 'A4・タテ長・350dpi', '幻妖', '進行中のものと同じデザイン', '立ちポーズ', '城のシルエット', '虫麻呂', 'ﾑｼﾏﾛ', '¥330,000', '¥350,000', '11/4/2026', '12/7/2026', 'RBS05', '11/13/2026', '11/30/2026', '', '12/31/2026', '12/20/2026', '※請求書扱い・株式会社Mimimarte'],
  ['Poseidon059', 'チェルノ＝ガレイロ', '緑', 'M', 'スピリット', 'A4・タテ長・350dpi', '古蛟', '黒色に汚染された存在', '大口', '水中', '藤原 ひさし', 'ﾌｼﾞﾜﾗﾋｻｼ', '¥60,000', '¥80,000', '11/11/2026', '11/30/2026', 'RBS05', '11/13/2026', '11/30/2026', '', '11/30/2026', '12/20/2026', '']
];

const vendors = [
  { key: 'V001', name: '安達洋介', kind: '個人', aliases: [] },
  { key: 'V002', name: '金田榮路', kind: '個人', aliases: [] },
  { key: 'V003', name: 'かんくろう', kind: '個人', aliases: [] },
  { key: 'C001', name: '株式会社スタジオエンカウント', kind: '法人', aliases: ['スタジオエンカウント'] },
  { key: 'C002', name: '株式会社Mimimarte', kind: '法人', aliases: ['Mimimarte'] },
  { key: 'V004', name: '藤原ひさし', kind: '個人', aliases: [] },
  { key: 'V005', name: 'ダイエクスト', kind: '個人', aliases: [] }
];

test('名前をそろえる：半角カナ・空白・込み', () => {
  assert.equal(Lib.norm('ﾖﾐ'), Lib.norm('ヨミ'));
  assert.equal(Lib.norm(' ラフ '), Lib.norm('ラフ'));
  assert.equal(Lib.norm('管理費込'), Lib.norm('管理費込み'));
  assert.equal(Lib.norm('カードＮｏ．'), Lib.norm('カードNo.'));
});

test('日付：年のない日付は進行表の月に近い年を補う・明記の年が離れていれば知らせる', () => {
  const base = { y: 2026, m: 10 };
  assert.deepEqual(Lib.parseDate('9月16日', base), { ymd: '2026-09-16', inferred: true, far: false });
  assert.equal(Lib.parseDate('1月20日', { y: 2026, m: 12 }).ymd, '2027-01-20');
  assert.equal(Lib.parseDate('8/24/2026', base).ymd, '2026-08-24');
  assert.equal(Lib.parseDate('2026/11/27', base).ymd, '2026-11-27');
  assert.equal(Lib.parseDate(new Date(2026, 10, 30), base).ymd, '2026-11-30');
  assert.equal(Lib.parseDate('1/20/2026', { y: 2026, m: 12 }).far, true);
  assert.equal(Lib.parseDate('', base), null);
  assert.ok(Lib.parseDate('2/30/2026', base).error);
  assert.deepEqual(Lib.inferPeriod('NARUTO_2026年10月分_進行用.xlsx'), { y: 2026, m: 10 });
});

test('金額', () => {
  assert.equal(Lib.amount('¥130,000'), 130000);
  assert.equal(Lib.amount(70000), 70000);
  assert.equal(Lib.amount('¥0'), 0);
  assert.equal(Lib.amount('別途'), null);
});

test('NARUTO：見出しを探し、列を名前で当て、見出しのない列を注記として拾う', () => {
  const r = Lib.readSheet(naruto, title('NARUTO'), { period: { y: 2026, m: 10 }, payRule: { monthOffset: 1, payDay: 20 } });
  assert.deepEqual(r.problems, []);
  assert.equal(r.headerRow, 1);
  assert.equal(r.rows.length, 4);
  assert.deepEqual(r.footer, ['¥4,050,000　¥4,880,000　11/20振込　11/15振込']);
  const naruto1 = r.rows[0];
  assert.equal(naruto1.amount, 130000);
  assert.equal(naruto1.due, '2026-10-07');
  assert.equal(naruto1.rough, '2026-09-16');
  assert.equal(naruto1.closing, '2026-10-31');
  assert.equal(naruto1.payDue, '2026-11-20');           // AL〆 の翌月 20 日
  assert.deepEqual(naruto1.notes, ['※株式会社スタジオエンカウント']);
  assert.deepEqual(naruto1.spec.map((s) => s.label), ['色', '特徴', '画角', '想定時期', 'イラスト指定', '使用用途']);
  assert.deepEqual(naruto1.errors, []);
});

test('列の並びが変わっても同じに読める', () => {
  const swapped = naruto.map((row, i) => {
    if (i === 0) return row;
    const r = row.slice();
    [r[10], r[12]] = [r[12], r[10]];   // 作家名と原稿料を入れ替える
    return r;
  });
  const a = Lib.readSheet(naruto, title('NARUTO'), { period: { y: 2026, m: 10 } });
  const b = Lib.readSheet(swapped, title('NARUTO'), { period: { y: 2026, m: 10 } });
  assert.deepEqual(b.rows.map((l) => [l.artist, l.amount]), a.rows.map((l) => [l.artist, l.amount]));
});

test('必要な列が無ければ止める・新しい列は知らせる', () => {
  const noDue = naruto.map((row, i) => (i === 1 ? row.map((c) => (c === '完成' ? '完成日' : c)) : row));
  const r = Lib.readSheet(noDue, title('NARUTO'), { period: { y: 2026, m: 10 } });
  assert.equal(r.problems.length, 1);
  assert.match(r.problems[0], /納期/);
  assert.ok(r.notices.some((n) => n.includes('完成日')));
});

test('BS：名前の揺れを読み、空の納期・ラフ＞完成を行ごとに出す。B〆（紙に出さない）の年の誤りでは止めない', () => {
  const r = Lib.readSheet(bs, title('BS'), { period: { y: 2026, m: 12 }, payRule: { monthOffset: 1, payDay: 20 } });
  assert.deepEqual(r.problems, []);
  const [ranshu, cp, mushi, fuji] = r.rows;
  assert.ok(ranshu.warnings.some((w) => w.includes('ラフの期日')));
  assert.equal(ranshu.payDue, '2026-12-20');
  assert.ok(cp.errors.some((e) => e.includes('納期')));
  assert.equal(mushi.payDue, '2027-01-20');
  assert.ok(!mushi.warnings.some((w) => w.includes('締め日')));
  assert.equal(fuji.artist, '藤原 ひさし');
  assert.ok(r.rows.every((l) => !l.spec.some((s) => s.label === 'フレーバーテキスト')));
});

test('発注先に当てる：注記の会社名で会社宛て、作家名は空白を無視、取引先に無い作家は止める', () => {
  const n = Lib.readSheet(naruto, title('NARUTO'), { period: { y: 2026, m: 10 } });
  const g = Lib.groupByVendor(n.rows, vendors);
  assert.deepEqual(g.unresolved, []);
  assert.deepEqual(g.groups.map((x) => [x.vendor.name, x.lines.length]), [['株式会社スタジオエンカウント', 1], ['金田榮路', 1], ['かんくろう', 2]]);
  assert.equal(g.groups[0].lines[0].viaCompany, true);
  assert.deepEqual(g.groups[0].artists, ['安達洋介']);

  const b = Lib.readSheet(bs, title('BS'), { period: { y: 2026, m: 12 } });
  const gb = Lib.groupByVendor(b.rows, vendors);
  assert.deepEqual(gb.groups.map((x) => x.vendor.name).sort(), ['ダイエクスト', '株式会社Mimimarte', '藤原ひさし'].sort());
  assert.equal(gb.unresolved.length, 1);                  // 匈歌ハトリ（未登録）
  assert.match(gb.unresolved[0].error, /取引先にありません/);
});

test('支払期日が 60 日を超えれば止める', () => {
  const rows = [naruto[0], naruto[1], naruto[3].map((c, i) => (i === 20 ? '12月31日' : c))];   // 納期 10/25、締め 12/31 → 1/20
  const r = Lib.readSheet(rows, title('NARUTO'), { period: { y: 2026, m: 10 }, payRule: { monthOffset: 1, payDay: 20 } });
  assert.ok(r.rows[0].errors.some((e) => e.includes('60 日')));
});

test('報酬 0 円の行は外す（理由を出す）', () => {
  const rows = [naruto[0], naruto[1], naruto[4].map((c, i) => (i === 12 ? '¥0' : i === 22 ? '※原稿料支払い済' : c))];
  const r = Lib.readSheet(rows, title('NARUTO'), { period: { y: 2026, m: 10 } });
  assert.match(r.rows[0].excluded, /0 円.*支払い済/);
  assert.equal(Lib.groupByVendor(r.rows, vendors).groups.length, 0);
});

test('金額：消費税と源泉徴収', () => {
  assert.deepEqual(Lib.totals([{ amount: 60000 }, { amount: 60000 }], { withholding: true }), { subtotal: 120000, tax: 12000, total: 132000, withholding: 12252, net: 119748 });
  assert.equal(Lib.totals([{ amount: 1500000 }], { withholding: true }).withholding, 102100 + Math.floor(500000 * 0.2042));
});

test('訂正：前の版との差・同じ品目が 2 行あれば並び順で当てる・同意が要る訂正', () => {
  const mk = (o) => Object.assign({ itemNo: 'NT01-014', itemName: 'エビス', artist: 'かんくろう', amount: 60000, rough: '2026-09-15', due: '2026-09-24', payDue: '2026-10-20', spec: [{ label: 'イラスト指定', value: 'A' }] }, o);
  const before = Lib.assignKeys([mk({}), mk({ itemNo: 'NT01-023', itemName: 'テウチ' }), mk({ itemNo: 'OP20-030', itemName: 'ペコムズ' }), mk({ itemNo: 'OP20-030', itemName: 'ペコムズ', amount: 70000 })]);
  const after = Lib.assignKeys([mk({ amount: 50000 }), mk({ itemNo: 'OP20-030', itemName: 'ペコムズ' }), mk({ itemNo: 'OP20-030', itemName: 'ペコムズ', amount: 70000, spec: [{ label: 'イラスト指定', value: 'B' }] }), mk({ itemNo: 'NT01-999', itemName: '新規' })]);
  const d = Lib.diffLines(before, after);
  assert.equal(d.same, false);
  assert.deepEqual(d.added.map((l) => l.itemName), ['新規']);
  assert.deepEqual(d.removed.map((l) => l.itemName), ['テウチ']);
  assert.deepEqual(d.changed.map((c) => c.label), ['報酬', '仕様・イラスト指定']);
  assert.equal(d.consent.length, 3);   // 報酬を下げる・報酬を変えずに仕様を変える・取りやめ
  assert.equal(Lib.diffLines(before, before).same, true);
});

test('作家本人への発注は、空白の違う作家名を 1 人にそろえる', () => {
  const b = Lib.readSheet(bs, title('BS'), { period: { y: 2026, m: 12 } });
  const lines = b.rows.concat([Object.assign({}, b.rows[3], { artist: '藤原ひさし', itemName: '別の品目', rowNumber: 99, key: undefined })]);
  const g = Lib.groupByVendor(lines, vendors).groups.find((x) => x.vendor.name === '藤原ひさし');
  assert.deepEqual(g.artists, ['藤原ひさし']);
  assert.ok(g.lines.every((l) => l.artist === '藤原ひさし'));
});

test('進行表の鍵：タイトル＋月＋シート名（ファイルによらない）', () => {
  assert.equal(Lib.progressKey('OP', { y: 2026, m: 9 }, 'OP_09月進行用'), 'OP|2026-09|op_09月進行用');
});

test('年のない月だけのとき今日に近い年で読む', () => {
  const now = new Date(2026, 11, 14);
  assert.deepEqual({ ...Lib.inferMonth(now, 'NARUTO_10月進行用') }, { y: 2026, m: 10 });
  assert.deepEqual({ ...Lib.inferMonth(now, 'OP_02月進行用') }, { y: 2027, m: 2 });
  assert.deepEqual({ ...Lib.inferMonth(new Date(2027, 0, 10), 'BS_12月分') }, { y: 2026, m: 12 });
  assert.equal(Lib.inferMonth(now, '9月16日締め', 'naruto.xlsx'), null);
});
