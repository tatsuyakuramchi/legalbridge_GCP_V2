import { asIsoDate, asNumber, cellValue, readWorkbook, sheetByName, type Sheet, type Workbook } from "../core/xlsx.js";

/**
 * 月次業務報告書兼フィー精算書（Excel）の読み取り（A-073）。
 *
 * 受注者が毎月出す Excel から、役務提供完了通知書に要るものだけを拾う：
 *   対象月・提出日・実績時間・超過時間（月次報告書）、案件別の実績（案件別発注管理）、経費明細。
 * 基本枠・基本報酬・基準単価は Excel の設定値だが、正は条件明細（発注書）なので読み込まず、
 * 食い違いを警告するためだけに見る。
 *
 * 置き場は決まったセル（A4 対象月・F4 提出日・B7 基本枠・D7 実績時間・H7 超過時間・B8 基本報酬・D9 基準単価）。
 * 行や列が少しずれても読めるよう、見出しの文字（「対象月」「実績時間」…）の右隣の値も探す。
 */
export interface ReportMatter { code: string | null; name: string; category: string | null; hours: number | null; outcome: string | null }
/** 業務実績明細の 1 行（月次報告書のシートの「実施日・業務区分・案件名・実施内容・稼働時間」）。 */
export interface ReportEntry { date: string | null; category: string | null; theme: string | null; content: string | null; hours: number; outcome: string | null }
/** 業務区分ごとの集計（稼働時間の合計と件数）。 */
export interface ReportCategoryTotal { category: string; hours: number; count: number }
export interface ReportExpense { date: string | null; category: string | null; description: string; amount: number }
export interface MonthlyReport {
  sheetNames: string[];
  /** 対象月。"2026-11"。 */
  targetMonth: string | null;
  submittedOn: string | null;
  actualHours: number | null;
  overtimeHours: number | null;
  /** Excel 側の設定値（条件明細と突き合わせるだけ）。 */
  baseHours: number | null;
  baseFee: number | null;
  unitRate: number | null;
  matters: ReportMatter[];
  /** 業務実績明細（日ごとの行）と、業務区分ごとの集計。明細の無い様式なら空。 */
  entries: ReportEntry[];
  byCategory: ReportCategoryTotal[];
  /** Excel の精算の欄（追加報酬・経費合計・請求総額）。突き合わせ用。 */
  extraFee: number | null;
  expenseTotal: number | null;
  billTotal: number | null;
  expenses: ReportExpense[];
}

/** 見出しの照合用（全角半角をそろえる）。値そのものは raw で読む（相手の表記を変えない）。 */
const text = (v: unknown) => String(v ?? "").normalize("NFKC").trim();
const raw = (v: unknown) => String(v ?? "").trim();
const colOf = (ref: string) => ref.replace(/\d+/g, "");
const rowOf = (ref: string) => Number(ref.replace(/[A-Z]+/g, ""));
const colIndex = (col: string) => [...col].reduce((n, ch) => n * 26 + (ch.charCodeAt(0) - 64), 0);
const colName = (i: number) => { let s = ""; while (i > 0) { const r = (i - 1) % 26; s = String.fromCharCode(65 + r) + s; i = Math.floor((i - 1) / 26); } return s; };

/** 見出しの文字を含むセルの右隣（同じ行で次に値のあるセル）。 */
function rightOfLabel(sheet: Sheet | null, label: string, maxRow = 80): string | number | boolean | null {
  if (!sheet) return null;
  for (const [ref, cell] of sheet.cells) {
    if (rowOf(ref) > maxRow || cell.t !== "s") continue;
    if (!text(cell.v).replace(/\s/g, "").includes(label)) continue;
    const row = rowOf(ref);
    const start = colIndex(colOf(ref));
    for (let c = start + 1; c <= start + 6; c++) {
      const v = sheet.cells.get(`${colName(c)}${row}`)?.v;
      if (v !== null && v !== undefined && text(v) !== "") return v;
    }
  }
  return null;
}

/** 決まったセルを先に見て、空か読めなければ見出しから探す。 */
function pick(sheet: Sheet | null, ref: string, label: string, read: (v: string | number | boolean | null) => string | number | null) {
  const fixed = read(cellValue(sheet, ref));
  if (fixed !== null) return fixed;
  return read(rightOfLabel(sheet, label));
}

/** 見出し行（複数の語を含む行）を探し、列名 → 列 の表にする。 */
function headerMap(sheet: Sheet | null, must: string[], from = 1, to = 200): { row: number; cols: Map<string, string> } | null {
  if (!sheet) return null;
  const byRow = new Map<number, Array<{ col: string; v: string }>>();
  for (const [ref, cell] of sheet.cells) {
    const r = rowOf(ref);
    if (r < from || r > to || cell.t !== "s") continue;
    byRow.set(r, [...(byRow.get(r) ?? []), { col: colOf(ref), v: text(cell.v).replace(/\s/g, "") }]);
  }
  for (const [row, cells] of [...byRow.entries()].sort(([a], [b]) => a - b)) {
    if (!must.every((m) => cells.some((c) => c.v.includes(m)))) continue;
    const cols = new Map<string, string>();
    for (const c of cells) if (c.v) cols.set(c.v, c.col);
    return { row, cols };
  }
  return null;
}
const colFor = (cols: Map<string, string>, ...names: string[]): string | null => {
  for (const n of names) for (const [k, col] of cols) if (k.includes(n)) return col;
  return null;
};

function readMatters(sheet: Sheet | null): ReportMatter[] {
  if (!sheet) return [];
  // 見出し行は「案件ID」か「実績時間」を含む行（題の「…案件別実績明細」の行を見出しと取り違えない）。
  const head = headerMap(sheet, ["案件ID"]) ?? headerMap(sheet, ["案件", "実績時間"]) ?? headerMap(sheet, ["案件"]);
  const cols = head?.cols ?? new Map<string, string>();
  const cCode = colFor(cols, "案件ID", "案件番号", "案件コード", "ID") ?? "B";
  const cName = colFor(cols, "案件名", "件名", "業務名", "案件") ?? "C";
  const cCat = colFor(cols, "業務区分", "区分", "種別");
  const cHours = colFor(cols, "実績時間", "時間", "工数") ?? "E";
  const cOut = colFor(cols, "成果", "内容", "備考", "対応") ?? "I";
  const out: ReportMatter[] = [];
  const start = (head?.row ?? 3) + 1;
  for (let r = start; r <= start + 200; r++) {
    const code = raw(cellValue(sheet, `${cCode}${r}`));
    const name = raw(cellValue(sheet, `${cName}${r}`));
    const hours = asNumber(cellValue(sheet, `${cHours}${r}`));
    if (!code && !name) continue;
    if (/^(合計|小計|計)$/.test(code) || /^(合計|小計|計)$/.test(name)) continue;
    out.push({ code: code || null, name: name || code, category: cCat ? raw(cellValue(sheet, `${cCat}${r}`)) || null : null,
               hours, outcome: raw(cellValue(sheet, `${cOut}${r}`)) || null });
  }
  return out.filter((m) => m.hours !== null || m.outcome);
}

function readExpenses(sheet: Sheet | null, from = 20): ReportExpense[] {
  if (!sheet) return [];
  // 経費明細の見出し（日付・金額）。本文の上のほうの「実績時間」の表と混ざらないよう 20 行目以降から探す。
  const head = headerMap(sheet, ["日付", "金額"], from);
  const cols = head?.cols ?? new Map<string, string>();
  const cDate = colFor(cols, "日付") ?? "B";
  const cCat = colFor(cols, "区分", "種別", "費目") ?? "D";
  const cDesc = colFor(cols, "内容", "摘要", "説明") ?? "E";
  const cAmt = colFor(cols, "金額") ?? "G";
  const out: ReportExpense[] = [];
  const start = head ? head.row + 1 : 50;
  const end = head ? head.row + (from === 1 ? 300 : 40) : 64;
  for (let r = start; r <= end; r++) {
    const amount = asNumber(cellValue(sheet, `${cAmt}${r}`));
    const desc = raw(cellValue(sheet, `${cDesc}${r}`));
    const cat = raw(cellValue(sheet, `${cCat}${r}`));
    if (/合計|小計/.test(desc) || /合計|小計/.test(cat)) continue;
    if (amount === null || amount === 0 || (!desc && !cat)) continue;
    out.push({ date: asIsoDate(cellValue(sheet, `${cDate}${r}`)), category: cat || null, description: desc || cat, amount: Math.round(amount) });
  }
  return out;
}

/** 業務区分の表記ゆれをそろえる（「（5）その他関連業務」と「その他関連業務」は同じ区分）。 */
const categoryKey = (v: string) => v.normalize("NFKC").replace(/^\s*[(（]?\d+[)）.．、]?\s*/, "").trim();

/** 業務実績明細（月次報告書のシート）。見出しは「実施日」「稼働時間」。稼働時間の入った行だけ。 */
function readEntries(sheet: Sheet | null): ReportEntry[] {
  const head = headerMap(sheet, ["実施日", "稼働時間"]);
  if (!sheet || !head) return [];
  const c = (...names: string[]) => colFor(head.cols, ...names);
  const cDate = c("実施日"), cCat = c("業務区分"), cTheme = c("案件名", "テーマ"), cBody = c("実施内容"), cHours = c("稼働時間"), cOut = c("成果", "進捗");
  const out: ReportEntry[] = [];
  for (let r = head.row + 1; r <= head.row + 200; r++) {
    const first = text(cellValue(sheet, `A${r}`));
    if (/経費明細|合計/.test(first)) break;
    const hours = cHours ? asNumber(cellValue(sheet, `${cHours}${r}`)) : null;
    if (hours === null || hours <= 0) continue;
    const get = (col: string | null) => (col ? raw(cellValue(sheet, `${col}${r}`)) || null : null);
    out.push({ date: cDate ? asIsoDate(cellValue(sheet, `${cDate}${r}`)) : null, category: get(cCat), theme: get(cTheme),
               content: get(cBody), hours, outcome: get(cOut) });
  }
  return out;
}

export function categoryTotals(entries: ReportEntry[]): ReportCategoryTotal[] {
  const by = new Map<string, ReportCategoryTotal>();
  for (const e of entries) {
    const key = categoryKey(e.category ?? "") || "（区分なし）";
    const t = by.get(key) ?? { category: key, hours: 0, count: 0 };
    t.hours = Math.round((t.hours + e.hours) * 100) / 100; t.count += 1;
    by.set(key, t);
  }
  return [...by.values()];
}

export function parseMonthlyReport(buf: Buffer): MonthlyReport {
  const wb: Workbook = readWorkbook(buf);
  const main = sheetByName(wb, "月次報告書") ?? wb.sheets[0] ?? null;
  const matters = sheetByName(wb, "案件別発注管理") ?? sheetByName(wb, "案件別実績明細") ?? null;
  const asMonth = (v: string | number | boolean | null) => { const d = asIsoDate(v); return d ? d.slice(0, 7) : null; };
  const num = (v: string | number | boolean | null) => asNumber(v);
  const monthRaw = pick(main, "A4", "対象月", (v) => asMonth(v));
  const entries = readEntries(main);
  const entrySum = entries.length ? Math.round(entries.reduce((a, e) => a + e.hours, 0) * 100) / 100 : null;
  const label = (name: string) => asNumber(rightOfLabel(main, name, 20));
  // 見出しから読めた値が先（様式によって置き場のセルが違う）。無ければ決まったセル、それも無ければ明細の合計。
  const actual = label("実績時間") ?? (pick(main, "D7", "実績時間", num) as number | null) ?? entrySum;
  const matterRows = readMatters(matters);
  return {
    sheetNames: wb.sheets.map((s) => s.name),
    targetMonth: monthRaw === null ? null : String(monthRaw),
    submittedOn: (pick(main, "F4", "提出日", (v) => asIsoDate(v)) as string | null),
    actualHours: actual,
    overtimeHours: label("超過時間") ?? (pick(main, "H7", "超過時間", num) as number | null),
    baseHours: label("基本枠(h)") ?? (pick(main, "B7", "基本枠", num) as number | null),
    baseFee: label("基本報酬") ?? (pick(main, "B8", "基本報酬", num) as number | null),
    unitRate: label("基準単価") ?? (pick(main, "D9", "基準単価", num) as number | null),
    // 業務実績明細のある様式では、案件別の表は時間の入った行だけ（発注内容の説明だけの行は実績ではない）。
    matters: entries.length ? matterRows.filter((m) => m.hours !== null && m.hours > 0) : matterRows,
    entries,
    byCategory: categoryTotals(entries),
    extraFee: label("追加報酬"),
    expenseTotal: label("経費合計"),
    billTotal: label("請求総額"),
    // 経費明細のシートがあればそこから（見出しは上のほう）。無ければ月次報告書のシートの下の表。
    expenses: (() => { const own = readExpenses(sheetByName(wb, "経費明細"), 1); return own.length ? own : readExpenses(main); })()
  };
}

/** 条件明細（正）と Excel の設定値の食い違い。Excel の値は使わない。 */
export function reportWarnings(
  report: MonthlyReport,
  condition: { hoursIncluded: number | null; flatAmount: number | null; overageUnitAmount: number | null; timeSettlement: boolean },
  round: { serviceFrom: string | null; serviceTo: string | null } | null = null
): string[] {
  const out: string[] = [];
  const yen = (n: number) => n.toLocaleString("ja-JP");
  if (!condition.timeSettlement) out.push("この条件は時間精算ではありません。実績時間は記録しますが金額には使いません");
  if (report.actualHours === null) out.push("実績時間が読めませんでした（月次報告書の D7 か「実績時間」の右）");
  if (report.baseHours !== null && condition.hoursIncluded !== null && report.baseHours !== condition.hoursIncluded) {
    out.push(`Excel の基本枠 ${report.baseHours} h は条件明細の包括枠 ${condition.hoursIncluded} h と違います（条件明細の値で計算します）`);
  }
  if (report.baseFee !== null && condition.flatAmount !== null && Math.round(report.baseFee) !== condition.flatAmount) {
    out.push(`Excel の基本報酬 ${yen(Math.round(report.baseFee))} 円は条件明細の月額 ${yen(condition.flatAmount)} 円と違います（条件明細の値で計算します）`);
  }
  if (report.unitRate !== null && condition.overageUnitAmount !== null && Math.round(report.unitRate) !== condition.overageUnitAmount) {
    out.push(`Excel の基準単価 ${yen(Math.round(report.unitRate))} 円は条件明細の超過単価 ${yen(condition.overageUnitAmount)} 円と違います（条件明細の値で計算します）`);
  }
  if (report.actualHours !== null && report.overtimeHours !== null && condition.hoursIncluded !== null) {
    const expected = Math.max(0, report.actualHours - condition.hoursIncluded);
    if (Math.abs(expected - report.overtimeHours) > 0.01) {
      out.push(`Excel の超過時間 ${report.overtimeHours} h は 実績 − 包括枠 ＝ ${expected} h と合いません（実績時間から計算します）`);
    }
  }
  if (round?.serviceFrom && report.targetMonth && report.targetMonth !== round.serviceFrom.slice(0, 7)) {
    out.push(`Excel の対象月 ${report.targetMonth} はこの回（${round.serviceFrom.slice(0, 7)}）と違います`);
  }
  const entrySum = report.entries.reduce((a, e) => a + e.hours, 0);
  if (report.entries.length && report.actualHours !== null && Math.abs(entrySum - report.actualHours) > 0.01) {
    out.push(`業務実績明細の稼働時間の合計 ${entrySum} h が実績時間 ${report.actualHours} h と合いません`);
  }
  const expenseSum = report.expenses.reduce((a, e) => a + e.amount, 0);
  if (report.expenseTotal !== null && Math.round(report.expenseTotal) !== expenseSum) {
    out.push(`経費明細の合計 ${yen(expenseSum)} 円が Excel の経費合計 ${yen(Math.round(report.expenseTotal))} 円と合いません`);
  }
  const sum = report.matters.reduce((a, m) => a + (m.hours ?? 0), 0);
  if (report.matters.length && report.actualHours !== null && Math.abs(sum - report.actualHours) > 0.01) {
    out.push(`案件別の時間の合計 ${sum} h が実績時間 ${report.actualHours} h と合いません`);
  }
  return out;
}

/** 通知書の「業務内容」の行に写す文（案件 ID 件名 時間 を 1 行ずつ）。 */
export function matterLinesText(report: MonthlyReport): string {
  // 案件別の実績が無い様式は、業務実績明細を業務区分ごとに集計した行（区分 時間 件数）。
  if (!report.matters.length && report.byCategory.length) {
    return report.byCategory.map((c) => `${c.category} ${c.hours} h（${c.count} 件）`).join("\n");
  }
  return report.matters
    .map((m) => [m.code, m.name !== m.code ? m.name : null, m.hours !== null ? `${m.hours} h` : null].filter(Boolean).join(" "))
    .join("\n");
}
