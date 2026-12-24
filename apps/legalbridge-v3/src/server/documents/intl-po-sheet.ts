/**
 * 海外向け（英文）の発注書を発注台帳から出すときの紙の組み立て（orders.intl。ひな形は intl_purchase_order の r7）。
 *
 * 国内の r7（po-sheet.ts の po7）にあたるもの。海外版のひな形は明細を表（No・品目・数量・単価・金額）で描くので、
 * 明細の形はそのままにして、台帳が持つもの（未定の事項・確定や変更の印・原則と違う受領や検査・補充と変更の書面）を
 * 品目の下の行と 1 ページ目に足す。値は ipo として差す。台帳を通さない海外発注書（一括作成・文書作成の画面）には ipo が無く、
 * これまでどおりに出る。
 *
 * 台帳の値は国内と同じ形（契約形態は 請負／準委任、権利の帰属は 発注者／受注者、日付は 2027-01-31）で来る。
 * ここで英語の書き方にする。自由に書く欄（仕様・理由・特約など）は書いたとおりに出す。
 */
import { LINE_FIELDS, LINE_LABEL_EN, ORDER_LABEL_EN, dateEn, displayTextEn, lineText, type LineKey } from "../orders/ledger.js";

type Row = Record<string, any>;
const str = (v: unknown): string => (v === null || v === undefined ? "" : String(v).trim());
const num = (v: unknown): number => { const n = Number(v); return Number.isFinite(n) ? n : 0; };

const MARK_EN: Record<string, string> = { conf: "Now fixed", ext: "Date extended", chg: "Changed" };
/** 明細の表に欄が無いもの（値があれば品目の下に出す）。 */
const EXTRA: LineKey[] = ["recv", "place", "insp", "pay", "hand"];

const PAY_FALLBACK_EN = "within sixty (60) days after receipt of the deliverables or completion of the services";

/**
 * 定期払いの行の「Payment date」。支払日（billing_day）が無い行に、台帳の支払期日 → 条件明細の支払条件 → 約款の定め
 * （受領から 60 日以内）の順で文を入れる。発注台帳から出す行は予定の回から組まないので billing_day を持たず、
 * 紙に「Payment date: not set」と出ていた（2026-12-24）。支払日の入っている行はそのまま。
 */
export function withRecurringPayText(items: Row[], termsByCondition: Map<number, string>): Row[] {
  return items.map((row) => {
    if (str(row.calc_method) !== "SUBSCRIPTION" || str(row.billing_day)) return row;
    const rule = str(row.payment_rule);
    const text = rule || str(termsByCondition.get(Number(row.condition_id)));
    // 見出しが Payment date なので、頭の「Payment」「Payment is due」は重ねない。
    const phrase = text.replace(/^payment\s+(?:is\s+)?(?:due\s+)?(?=(?:by|within|on|upon|in|at|no later)\b)/i, "");
    return { ...row, billing_day: phrase || PAY_FALLBACK_EN, ...(rule ? { pay_in_line: true } : {}) };
  });
}

export interface IntlSheetRow {
  label: string; value: string;
  open: { reason: string; due: string } | null;
  mark: string; mark_label: string; old: string;
}

export interface IntlPoSheetOptions {
  currency: string;
  /** 補充・変更の書面（orders/ledger.ts の revisionPaper を英文で組んだもの）。 */
  revision?: Row | null;
  /** 発注全体の欄（全体の校了予定・別紙仕様書）。 */
  overall?: Array<{ key: string; value?: string; open?: { reason: string; due: string } | null }>;
  supersedes?: { documentNo: string | null; issuedOn: string | null } | null;
  /** 連絡の方法（件名に発注番号、CC）。null なら書かない。 */
  mailRule?: { cc: string } | null;
  inspectionRule?: string; receiptPlace?: string; aiPolicy?: string; revisionCount?: string;
  noticeNote?: string; noticeContacts?: Row[];
}

export function buildIntlPoSheet(allItems: Row[], opts: IntlPoSheetOptions) {
  const currency = str(opts.currency) || "JPY";
  const revision = opts.revision && typeof opts.revision === "object" ? opts.revision : null;
  // 変更の書面と、分けて出す補充の書面（only_affected）は、明細を affected の品目だけにする（国内の r7 と同じ）。
  const affected = (revision?.kind === "change" || revision?.only_affected) && Array.isArray(revision.affected)
    ? (revision.affected as unknown[]).map(Number) : null;

  const openOf = (row: Row, key: LineKey) => {
    const o = row.open?.[key];
    return o && str(o.reason) && str(o.due) ? { reason: str(o.reason), due: dateEn(o.due) } : null;
  };
  const built = allItems.map((row, i) => {
    const no = str(row.line_no) || String(i + 1);
    const rows: IntlSheetRow[] = [];
    const opens: Array<{ label: string; reason: string; due: string }> = [];
    for (const def of LINE_FIELDS) {
      const label = LINE_LABEL_EN[def.key];
      const open = openOf(row, def.key);
      const m = row.marks?.[def.key];
      const mark = m?.mark === "conf" || m?.mark === "ext" || m?.mark === "chg" ? String(m.mark) : "";
      // 延長の印の「前」は前の予定期日、ほかは前の値。
      const old = mark ? (mark === "ext" ? dateEn(m.old) : displayTextEn(def.key, str(m.old), currency)) : "";
      const value = open ? "" : displayTextEn(def.key, lineText(row, def.key), currency);
      if (open) opens.push({ label, ...open });
      // 支払期日を「Payment date」に出した定期払いの行では、同じ文を品目の下に重ねない（変更の印があれば出す）。
      if (def.key === "pay" && row.pay_in_line && !open && !mark) continue;
      if (open || mark || (EXTRA.includes(def.key) && value)) {
        rows.push({ label, value, open, mark, mark_label: mark ? MARK_EN[mark] : "", old });
      }
    }
    const isOpen = (key: LineKey) => Boolean(openOf(row, key));
    const amountOpen = isOpen("qty") || isOpen("price");
    return {
      conditionId: Number(row.condition_id), no, opens, amountOpen,
      row: {
        ...row, line_no: no, ledger_rows: rows,
        qty_open: isOpen("qty"), price_open: isOpen("price"), due_open: isOpen("due"), amount_open: amountOpen,
        // 仕様が未定・確定や変更の印つきのときは、品目の下の行で出す（条件から来た仕様をそのまま並べない）。
        spec_in_ledger: isOpen("spec") || Boolean(row.marks?.spec),
        // 支払日が条件にも台帳（支払期日）にも無い定額の品目：空欄で出さず、約款の定め（受領から 60 日以内）を書く。
        pay_fallback: !String(row.payment_date ?? "").trim() && !String((row as Record<string, unknown>).payment_rule ?? "").trim()
          && !["SUBSCRIPTION", "ROYALTY"].includes(String(row.calc_method ?? ""))
      } as Row
    };
  });

  const overall = (opts.overall ?? []).map((o) => ({
    label: ORDER_LABEL_EN[o.key] ?? o.key, value: str(o.value),
    open: o.open && str(o.open.reason) && str(o.open.due) ? { reason: str(o.open.reason), due: dateEn(o.open.due) } : null
  })).filter((o) => o.value || o.open);

  // 未定の事項の一覧（理由と予定期日が同じものを 1 行に）。発注全体の欄を先に。
  const groups = new Map<string, { items: string[]; reason: string; due: string }>();
  const push = (item: string, reason: string, due: string) => {
    const k = `${reason}|${due}`;
    if (!groups.has(k)) groups.set(k, { items: [], reason, due });
    groups.get(k)!.items.push(item);
  };
  for (const o of overall) if (o.open) push(`Order as a whole — ${o.label}`, o.open.reason, o.open.due);
  for (const b of built) for (const o of b.opens) push(`No.${b.no} — ${o.label}`, o.reason, o.due);
  const openCount = built.reduce((n, b) => n + b.opens.length, 0) + overall.filter((o) => o.open).length;

  // 確定している品目の額（数量・単価が未定の品目を除く）。補充・変更の書面でも発注全体で数える。
  const subtotal = built.filter((b) => !b.amountOpen).reduce((sum, b) => sum + num(b.row.amount_ex_tax ?? b.row.amount), 0);

  const count = str(opts.revisionCount);
  const general = [
    { label: "Inspection", value: str(opts.inspectionRule) },
    { label: "Place of delivery", value: str(opts.receiptPlace) },
    { label: "Generative AI", value: str(opts.aiPolicy) },
    { label: "Revisions", value: count ? (/^\d+$/.test(count)
        ? `Up to ${count} round${count === "1" ? "" : "s"} of minor revisions per item after the specifications are fixed are included in the fee.`
        : count) : "" }
  ].filter((r) => r.value);

  const noticeContacts = (opts.noticeContacts ?? [])
    .map((r) => ({ label: str(r.label ?? r.role) || "Notice recipient", name: str(r.name), contact: str(r.contact ?? r.email) }))
    .filter((r) => r.name || r.contact);

  const base = revision ? `Purchase Order No. ${str(revision.base_no)}${str(revision.base_date) ? ` dated ${dateEn(revision.base_date)}` : ""}` : "";
  const statement = revision?.kind === "supplement"
    ? `This notice supplements ${base} by specifying matters that were left to be determined, and forms an integral part of that Purchase Order. Matters not stated in this notice remain as stated in that Purchase Order (as supplemented or amended to date).`
    : revision?.kind === "change"
      ? `This document amends ${base} as stated below, and forms an integral part of that Purchase Order. Matters not stated in this document remain as stated in that Purchase Order (as supplemented or amended to date).`
      : openCount > 0
        ? "This is an initial Purchase Order. The matters marked “To be determined” cannot be fixed at the time of this order for the reasons stated. The Purchaser will specify each of them by a supplementary notice no later than the date stated, and each such notice will form an integral part of this Purchase Order."
        : "";
  const sup = opts.supersedes && str(opts.supersedes.documentNo)
    ? `This Purchase Order restates and supersedes Purchase Order No. ${str(opts.supersedes.documentNo)}${opts.supersedes.issuedOn ? ` dated ${dateEn(opts.supersedes.issuedOn)}` : ""}.`
    : "";

  return {
    items: built.filter((b) => !affected || affected.includes(b.conditionId)).map((b) => b.row),
    kind_label: revision?.kind === "supplement" ? "SUPPLEMENT" : revision?.kind === "change" ? "AMENDMENT" : openCount > 0 ? "PROVISIONAL" : "",
    revision,
    revision_no: revision ? num(revision.revision_no) : 0,
    is_supplement: revision?.kind === "supplement",
    is_change: revision?.kind === "change",
    statement,
    supersedes_text: revision ? "" : sup,
    overall,
    general,
    open_summary: [...groups.values()].map((g) => ({ items: g.items.join("; "), reason: g.reason, due: g.due })),
    has_open: openCount > 0,
    open_count: openCount,
    subtotal,
    has_amount_open: built.some((b) => b.amountOpen),
    notice_note: str(opts.noticeNote),
    notice_contacts: noticeContacts,
    mail_rule: opts.mailRule
      ? `For submissions, confirmation of specifications and final approval, please state the PO No. in the subject line of your e-mail${str(opts.mailRule.cc) ? ` and copy (CC) ${str(opts.mailRule.cc)}` : ""}. The Purchaser uses these e-mails to keep its records.`
      : ""
  };
}
