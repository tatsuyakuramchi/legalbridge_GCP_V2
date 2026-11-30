/**
 * 発注書 r7 の紙の組み立て（docs/v3-outsourcing-orders.md §6.1）。
 *
 * 明細は「品目 × 欄」をそのまま描く。欄の並びは中小受託取引適正化法 4 条の明示事項の順に固定し、
 * どの品目にも同じ欄を出す。値が無い欄は、理由と予定日があれば「未定」として出す（暫定版）。
 *
 *   ・全品目で同じ値の欄（契約形態・受領の場所）は、明細の上の「共通の条件」に 1 回だけ出す。権利の帰属は品目のカードに出す。
 *   ・受領・検査・支払期日は、1 ページ目の帯の原則どおりなら明細に出さない。行に別の定めがあるときだけ出す。
 *   ・未定の欄は、理由と予定日が同じものごとに 1 行へ集めた要約を明細の下に出す（正本は明細）。
 *
 * 台帳（v3.orders）ができるまでは、明細の行（manual.items / 条件から組んだ行）が持つ値から組む。
 * 行に `open`（欄名 → { reason, due, hint }）と `marks`（欄名 → { mark, old }）があればそれを使う。
 * テンプレートは計算しない。ここで作った po7 をそのまま差す。
 */

type Row = Record<string, any>;

export type SheetMark = "conf" | "ext" | "chg";

export interface SheetOpen { reason: string; due: string; hint?: string }

export interface SheetField {
  key: FieldKey;
  label: string;
  value: string;
  open: SheetOpen | null;
  mark: SheetMark | null;
  mark_label: string;
  old: string;
}

export interface SheetLine {
  no: string;
  name: string;
  amount: string;
  amount_open: boolean;
  /** 明細の 1 行に 2 欄ずつ並べる（表で組むため）。仕様は含めない。 */
  rows: Array<{ left: SheetField; right: SheetField | null }>;
  /** 仕様（複数行）。明細の幅いっぱいの 1 行で出す。出すものが無ければ null。 */
  spec: SheetField | null;
}

export interface PoSheet {
  lines: SheetLine[];
  common: Array<{ label: string; value: string }>;
  open_summary: Array<{ items: string; reason: string; due: string }>;
  has_open: boolean;
  open_count: number;
  kind_label: string;
  pay_day: string;
  inspection_rule: string;
  ai_policy: string;
  applicable_law: string;
  /** 通知特約（明細ページの「定まっていない欄」の下のカード）。 */
  notice_note: string;
  notice_contacts: Array<{ label: string; name: string; contact: string }>;
  has_notice_terms: boolean;
  subtotal: string;
  subtotal_label: string;
}

export type FieldKey =
  | "form" | "spec" | "qty" | "unit" | "due" | "recv" | "place" | "insp" | "pay" | "rights" | "hand";

/**
 * 欄の並び。契約形態 → 権利の帰属 → 単価 → 数量 → 納期（または役務提供期間）→（原則と違う受領・検査・支払期日、
 * 受領の場所、発注者が渡すもの）→ 仕様。仕様は複数行になるので最後に置き、明細の幅いっぱいの 1 行で出す。
 */
export const SHEET_FIELDS: Array<{ key: FieldKey; label: string }> = [
  { key: "form", label: "契約形態" },
  { key: "rights", label: "権利の帰属" },
  { key: "unit", label: "単価" },
  { key: "qty", label: "数量" },
  { key: "due", label: "納期" },
  { key: "recv", label: "受領" },
  { key: "place", label: "受領の場所" },
  { key: "insp", label: "検査" },
  { key: "pay", label: "支払期日" },
  { key: "hand", label: "発注者が渡すもの" },
  { key: "spec", label: "仕様" }
];

/**
 * 共通の条件に寄せてよい欄。品目そのものを表す欄（仕様・数量・単価・納期・渡すもの）と、品目によって変わる
 * 権利の帰属は寄せない（全品目で同じでも品目のカードに出す）。
 */
const COMMONABLE: FieldKey[] = ["form", "place"];
/** 1 ページ目の帯の原則に従う欄。行に別の定めがあるときだけ明細に出す。 */
const PRINCIPLE: FieldKey[] = ["recv", "insp", "pay"];

export const DEFAULT_RECEIPT_PLACE = "発注者が指定する場所（電子データは発注者が指定する共有フォルダへの格納）";
export const DEFAULT_INSPECTION_RULE = "受領日から10営業日以内に検査し、結果を通知（約款第4条）";
export const DEFAULT_AI_POLICY = "成果物に生成AIの出力を含めるときは、事前に発注者の承諾が必要（約款第9条）";
export const LAW_TORITEKI = "中小受託取引適正化法";
export const LAW_FREELANCE = "特定受託事業者に係る取引の適正化等に関する法律（フリーランス法）";

const MARK_LABEL: Record<SheetMark, string> = { conf: "確定", ext: "延長", chg: "変更" };

const str = (v: unknown) => (v === null || v === undefined ? "" : String(v)).trim();

const yen = (v: unknown) => {
  const n = Number(v);
  return Number.isFinite(n) ? `¥ ${new Intl.NumberFormat("ja-JP").format(Math.floor(n))}` : "";
};

/** 2026-10-25 → 2026年10月25日。日付でなければそのまま。 */
export function dateJa(v: unknown): string {
  const s = str(v);
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${Number(m[1])}年${Number(m[2])}月${Number(m[3])}日` : s;
}

/** 契約形態。行に無ければ約款第2条第1項の既定（成果物の納品が目的なら請負、それ以外は準委任）。 */
export function contractFormLabel(row: Row): string {
  const text = str(row.payment_terms);
  if (text) return text;
  return str(row.delivery_kind) === "SERVICE" ? "準委任" : "請負";
}

const isUkeoi = (form: string) => /請負|売買/.test(form);

function rightsOf(row: Row): string {
  const o = str(row.deliverable_ownership);
  if (o === "受注者" || o === "contractor") return "受注者に留保（利用許諾型。条件は「利用許諾条件」のとおり）";
  return "発注者に移転（譲渡型。対価は報酬に含む）";
}

function dueOf(row: Row): { label: string; value: string } {
  if (str(row.period_text)) return { label: str(row.period_label) || "役務提供期間", value: str(row.period_text) };
  const form = contractFormLabel(row);
  return { label: isUkeoi(form) ? "納期" : "役務提供日", value: dateJa(row.delivery_date) };
}

function qtyOf(row: Row): string {
  const q = str(row.quantity ?? row.qty);
  if (!q) return "";
  return `${q}${str(row.unit) ? ` ${str(row.unit)}` : ""}`;
}

function unitOf(row: Row): string {
  const price = row.unit_price ?? row.unitPrice;
  if (str(row.calc_method) === "ROYALTY" && !(Number(row.amount_ex_tax ?? row.amount) > 0)) return "—";
  return price === null || price === undefined || price === "" ? "" : yen(price);
}

function amountOf(row: Row, qtyOpen: boolean): { text: string; open: boolean } {
  if (qtyOpen) return { text: "単価で算定", open: true };
  const amount = Number(row.amount_ex_tax ?? row.amount);
  if (str(row.calc_method) === "ROYALTY" && !(amount > 0)) {
    const own = str(row.deliverable_ownership);
    return { text: own === "受注者" || own === "contractor" ? "利用許諾料による" : "インセンティブ報酬による", open: false };
  }
  return { text: yen(Number.isFinite(amount) ? amount : 0), open: false };
}

function openOf(row: Row, key: FieldKey): SheetOpen | null {
  const o = row.open?.[key];
  if (!o) return null;
  const reason = str(o.reason);
  const due = str(o.due);
  if (!reason || !due) return null;
  return { reason, due: dateJa(due), ...(str(o.hint) ? { hint: str(o.hint) } : {}) };
}

function markOf(row: Row, key: FieldKey): { mark: SheetMark | null; old: string } {
  const m = row.marks?.[key];
  const mark = m?.mark === "conf" || m?.mark === "ext" || m?.mark === "chg" ? m.mark as SheetMark : null;
  return { mark, old: str(m?.old) };
}

/** 行の欄の値（原則どおりの欄は空を返す。行に別の定めがあればその値）。 */
function rawValue(row: Row, key: FieldKey, place: string): string {
  switch (key) {
    case "form": return contractFormLabel(row);
    case "spec": return str(row.spec);
    case "qty": return qtyOf(row);
    case "unit": return unitOf(row);
    case "due": return dueOf(row).value;
    case "recv": return str(row.receipt_rule);
    case "place": return str(row.receipt_place) || place;
    case "insp": return str(row.inspection_rule);
    case "pay": return str(row.payment_rule);
    case "rights": return rightsOf(row);
    case "hand": return str(row.handoff);
  }
}

export interface PoSheetOptions {
  payDay: string;
  receiptPlace?: string;
  inspectionRule?: string;
  aiPolicy?: string;
  applicableLaw?: string;
  /** 通知特約の文（外部ディレクターの扱い、連絡の CC など）。 */
  noticeNote?: string;
  /** 通知先の追加（役割・氏名・連絡先）。 */
  noticeContacts?: Row[];
  /** 明示の種別（補充・変更）。空なら未定の欄の有無で 暫定版／通常 を決める。 */
  kind?: string;
}

export function buildPoSheet(items: Row[], opts: PoSheetOptions): PoSheet {
  const place = str(opts.receiptPlace) || DEFAULT_RECEIPT_PLACE;
  // 品目ごとに、欄の並びどおりの値・未定・印を組む。
  const built = items.map((row, i) => {
    const fields = SHEET_FIELDS.map(({ key, label }) => {
      const open = openOf(row, key);
      const { mark, old } = markOf(row, key);
      const lab = key === "due" ? dueOf(row).label : label;
      const value = open ? "" : rawValue(row, key, place);
      return { key, label: lab, value, open, mark, mark_label: mark ? MARK_LABEL[mark] : "", old } as SheetField;
    });
    return { row, i, fields };
  });

  // 共通の条件：全品目で同じ値・未定でない・印が無い欄。品目が 2 つ以上のときだけ寄せる。
  const common = items.length > 1 ? COMMONABLE.filter((key) => {
    const vals = built.map((b) => b.fields.find((f) => f.key === key)!);
    return vals.every((f) => f.value && !f.open && !f.mark) && new Set(vals.map((f) => f.value)).size === 1;
  }) : [];

  const lines: SheetLine[] = built.map(({ row, i, fields }) => {
    const shown = fields.filter((f) => {
      if (common.includes(f.key)) return false;
      if (f.open || f.mark) return true;
      if (PRINCIPLE.includes(f.key)) return f.value !== "";
      return f.value !== "";
    });
    const spec = shown.find((f) => f.key === "spec") ?? null;
    const paired = shown.filter((f) => f.key !== "spec");
    const pairs: SheetLine["rows"] = [];
    for (let k = 0; k < paired.length; k += 2) pairs.push({ left: paired[k], right: paired[k + 1] ?? null });
    const qtyOpen = fields.some((f) => f.key === "qty" && f.open);
    const amount = amountOf(row, qtyOpen);
    return {
      no: `No.${str(row.line_no) || i + 1}`,
      name: str(row.item_name ?? row.name),
      amount: amount.text,
      amount_open: amount.open,
      rows: pairs,
      spec
    };
  });

  // 未定の欄の要約（理由と予定日が同じものを 1 行に）。
  const groups = new Map<string, { items: string[]; reason: string; due: string }>();
  built.forEach(({ row, i, fields }) => {
    for (const f of fields) {
      if (!f.open) continue;
      const k = `${f.open.reason}|${f.open.due}`;
      if (!groups.has(k)) groups.set(k, { items: [], reason: f.open.reason, due: f.open.due });
      groups.get(k)!.items.push(`No.${str(row.line_no) || i + 1} の${f.label}`);
    }
  });
  const openSummary = [...groups.values()].map((g) => ({ items: g.items.join("、"), reason: g.reason, due: g.due }));
  const openCount = built.reduce((n, b) => n + b.fields.filter((f) => f.open).length, 0);

  const fixedTotal = items.reduce((sum, row, i) => {
    if (built[i].fields.some((f) => f.key === "qty" && f.open)) return sum;
    const amount = Number(row.amount_ex_tax ?? row.amount);
    return sum + (Number.isFinite(amount) ? amount : 0);
  }, 0);

  const kind = str(opts.kind);
  const noticeContacts = (opts.noticeContacts ?? [])
    .map((r) => ({ label: str(r.label ?? r.role) || "通知先", name: str(r.name), contact: str(r.contact ?? r.email) }))
    .filter((r) => r.name || r.contact);
  return {
    lines,
    common: common.map((key) => ({
      label: SHEET_FIELDS.find((f) => f.key === key)!.label,
      value: built[0].fields.find((f) => f.key === key)!.value
    })),
    open_summary: openSummary,
    has_open: openCount > 0,
    open_count: openCount,
    kind_label: kind || (openCount > 0 ? "暫定版" : ""),
    pay_day: str(opts.payDay) || "末日",
    inspection_rule: str(opts.inspectionRule) || DEFAULT_INSPECTION_RULE,
    ai_policy: str(opts.aiPolicy) || DEFAULT_AI_POLICY,
    applicable_law: str(opts.applicableLaw),
    notice_note: str(opts.noticeNote),
    notice_contacts: noticeContacts,
    has_notice_terms: Boolean(str(opts.noticeNote) || noticeContacts.length),
    subtotal: yen(fixedTotal),
    subtotal_label: openCount > 0 ? "確定額 小計（税抜）" : "小計（税抜）"
  };
}

/**
 * 支払日の既定（docs/v3-outsourcing-orders.md §3）。個人は翌月20日、法人は翌月末日。
 * 発注ごとに PAYMENT_DAY で上書きできる。規則は設定（payment_day_rule）で変えられる。
 */
export function defaultPayDay(
  counterpartyKind: unknown, rule: { individual?: string; corporation?: string } = {}
): string {
  return str(counterpartyKind) === "individual" ? (str(rule.individual) || "20日") : (str(rule.corporation) || "末日");
}
