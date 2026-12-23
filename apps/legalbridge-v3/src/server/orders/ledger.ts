/**
 * 発注台帳の欄の決まりごと（docs/v3-outsourcing-orders.md §3・§6）。DB に触らない。
 *
 *   ・欄の目録：発注全体の欄（テンプレートの変数）と、明細の行の欄（r7 の明細の欄と同じキー）
 *   ・明細の行の組み立て：条件から組んだ行（種）に、台帳の欄（値・未定）を重ねる
 *   ・発行を止める欄（空欄にできない欄が空、未定に理由・予定日がない、仕様が決まっている発注に未定）
 *   ・写しと判定：前回の版の写しと台帳のいまを比べ、暫定版／発注書／補充／変更 と、欄の印を決める
 */

export type FieldClass = "required" | "fixed" | "deferrable" | "optional";
export type FieldState = "set" | "open" | "blank";

/** 明細の行の欄。キーは r7 の明細（documents/po-sheet.ts の FieldKey）と同じ。 */
export type LineKey = "form" | "rights" | "price" | "qty" | "due" | "recv" | "place" | "insp" | "pay" | "hand" | "spec";

export interface LineFieldDef {
  key: LineKey;
  label: string;
  cls: FieldClass;
  /** 値の形。画面の入力欄の種類にも使う。 */
  input: "choice" | "number" | "qty" | "date_or_text" | "text" | "longtext";
  choices?: string[];
  /** 行（明細の種）のどの名前に入れるか。 */
  rowKey: string;
}

/** 並びは r7 の明細と同じ：契約形態 → 権利の帰属 → 対価 → 数量 → 納期 →（原則と違う受領・検査・支払、受領の場所、渡すもの）→ 仕様。 */
export const LINE_FIELDS: LineFieldDef[] = [
  { key: "form", label: "契約形態", cls: "required", input: "choice", choices: ["請負", "準委任"], rowKey: "payment_terms" },
  { key: "rights", label: "権利の帰属", cls: "required", input: "choice", choices: ["発注者", "受注者"], rowKey: "deliverable_ownership" },
  { key: "price", label: "単価", cls: "deferrable", input: "number", rowKey: "unit_price" },
  { key: "qty", label: "数量", cls: "deferrable", input: "qty", rowKey: "quantity" },
  { key: "due", label: "納期（役務提供期間）", cls: "deferrable", input: "date_or_text", rowKey: "delivery_date" },
  { key: "recv", label: "受領（原則と違うとき）", cls: "optional", input: "text", rowKey: "receipt_rule" },
  { key: "place", label: "受領の場所（原則と違うとき）", cls: "optional", input: "text", rowKey: "receipt_place" },
  { key: "insp", label: "検査（原則と違うとき）", cls: "optional", input: "text", rowKey: "inspection_rule" },
  { key: "pay", label: "支払期日（原則と違うとき）", cls: "optional", input: "text", rowKey: "payment_rule" },
  { key: "hand", label: "発注者が渡すもの", cls: "deferrable", input: "longtext", rowKey: "handoff" },
  { key: "spec", label: "仕様", cls: "deferrable", input: "longtext", rowKey: "spec" }
];

export interface OrderFieldDef {
  key: string;
  label: string;
  cls: FieldClass;
  input: "text" | "longtext" | "contacts" | "date";
  /** 担当者・通知先の欄（変えると補充。受注者の承諾を要しない通知。§3）。 */
  notice?: boolean;
  /** 空のとき紙に出る既定（説明用。値はテンプレートの文脈が決める）。 */
  fallback?: string;
  /** 入力の候補（よく使う書き方）。選んでも、自由に書いてもよい。 */
  suggestions?: string[];
  /** 国内の発注書だけの欄（海外向けの台帳では画面に出さない。英文の紙に差し込み先が無い）。 */
  domesticOnly?: boolean;
  /** 海外向け（英文）の台帳で出す既定の説明と入力の候補。値は紙にそのまま出るので英語で書く。 */
  en?: { fallback?: string; suggestions?: string[] };
}

/**
 * 発注全体の欄。名前はテンプレートの変数そのもの（手入力として文書に渡す）。
 * 既定のあるもの（支払日・法令・生成AI・検査・受領の場所）は空でも紙に既定が出るので、空欄にできない欄でも止めない。
 */
export const ORDER_FIELDS: OrderFieldDef[] = [
  // 発注日（紙の「発注日」）。第 1 版の発注書の日付になる。空なら発行した日。先の日付は置けない。
  // 発行後は変えない（紙の日付は発行のときに決まる）。写し（変更の判定）には入れない。
  { key: "ORDER_DATE", label: "発注日", cls: "optional", input: "date", fallback: "発行した日" },
  // 海外向けの紙は、支払条件を条件明細の支払条件・支払日から出す（Payment Terms / Payment Due）。この欄は使わない。
  { key: "PAYMENT_DAY", label: "支払日（受領月の翌月）", cls: "required", input: "text", fallback: "個人は20日・法人は末日",
    suggestions: ["末日", "20日", "10日", "15日", "25日"], domesticOnly: true },
  { key: "APPLICABLE_LAW", label: "適用される法令", cls: "required", input: "text", fallback: "個人はフリーランス法・法人は取適法", domesticOnly: true,
    // 両方が適用される取引（個人の受注者で、取適法の対象にもなる）と、どちらも適用されない取引（相手が大企業など）もある。
    suggestions: ["中小受託取引適正化法", "特定受託事業者に係る取引の適正化等に関する法律（フリーランス法）",
                  "中小受託取引適正化法 および 特定受託事業者に係る取引の適正化等に関する法律（フリーランス法）",
                  "適用なし（中小受託取引適正化法・フリーランス法のいずれも適用されない取引）"] },
  { key: "AI_POLICY", label: "生成AIの利用", cls: "required", input: "text", fallback: "事前に発注者の承諾が必要（約款第9条）",
    suggestions: ["成果物に生成AIの出力を含めるときは、事前に発注者の承諾が必要（約款第9条）",
                  "成果物に生成AIの出力を含めることはできない",
                  "生成AIの利用を承諾済み（利用したツールと箇所を納品時に申告する）"],
    en: { fallback: "紙に出さない（Standard Terms 第8条5項：事前の承諾が必要）",
          suggestions: ["Generative AI output may be included in the deliverables only with the Purchaser's prior consent (Standard Terms, Article 8.5)",
                        "Generative AI output must not be included in the deliverables",
                        "Use of generative AI is approved; the Contractor shall declare the tools used and the affected parts upon delivery"] } },
  { key: "INSPECTION_RULE", label: "検査", cls: "required", input: "text", fallback: "受領日から10営業日以内（約款第4条）",
    suggestions: ["受領日から10営業日以内に検査し、結果を通知（約款第4条）",
                  "受領日から5営業日以内に検査し、結果を通知"],
    en: { fallback: "紙に出さない（Standard Terms 第4条2項：受領から10営業日以内）",
          suggestions: ["Within ten (10) business days after receipt (Standard Terms, Article 4.2)",
                        "Within five (5) business days after receipt"] } },
  { key: "RECEIPT_PLACE", label: "受領の場所", cls: "required", input: "text", fallback: "発注者が指定する場所",
    suggestions: ["発注者が指定する場所（電子データは発注者が指定する共有フォルダへの格納）",
                  "発注者が指定する共有フォルダへの格納（電子データ）",
                  "発注者の担当者あての電子メールへの添付",
                  "発注者の本店所在地"],
    en: { fallback: "紙に出さない（明細・仕様の定めによる）",
          suggestions: ["Upload to the shared folder designated by the Purchaser (electronic data)",
                        "By e-mail to the Purchaser's contact person",
                        "The Purchaser's head office"] } },
  // 受注者の担当者（紙の受注者欄の「担当」）。取引先の担当者マスタからは自動で入れない（書類ごとに宛てる人が違う）。
  { key: "VENDOR_CONTACT_NAME", label: "受注者の担当者", cls: "optional", input: "text", notice: true },
  { key: "VENDOR_EMAIL", label: "受注者の担当者のメール", cls: "optional", input: "text", notice: true },
  { key: "VENDOR_CONTACT_PHONE", label: "受注者の担当者の電話", cls: "optional", input: "text", notice: true },
  { key: "NOTICE_TERMS", label: "通知特約", cls: "optional", input: "longtext", notice: true },
  // 通知先の追加（外部ディレクター・CC 先など）。明細ページの通知特約のカードに出る。
  { key: "notice_contacts", label: "通知先の追加", cls: "optional", input: "contacts", notice: true },
  // 発注全体の「未定にできる」欄（§3 の表）。紙の 1 ページ目「発注の内容」に出す。未定なら理由と予定日。
  { key: "OVERALL_DUE", label: "全体の校了予定", cls: "deferrable", input: "text" },
  { key: "SPEC_ANNEX", label: "別紙仕様書", cls: "deferrable", input: "text" },
  // 外部ディレクターへの発注（orders.kind = director）だけで使う：担当する案件・作品と業務の内容。紙の「外部ディレクターの業務」に出す。
  { key: "DIRECTOR_SCOPE", label: "外部ディレクターの業務の範囲", cls: "optional", input: "longtext", domesticOnly: true },
  { key: "REVISION_COUNT_INCLUDED", label: "報酬に含む修正の回数", cls: "optional", input: "text", suggestions: ["1", "2", "3"] },
  { key: "SPECIAL_TERMS", label: "本件業務の特約", cls: "optional", input: "longtext" },
  { key: "REMARKS", label: "備考", cls: "optional", input: "longtext" }
];

export const lineFieldOf = (key: string): LineFieldDef | undefined => LINE_FIELDS.find((f) => f.key === key);
export const orderFieldOf = (key: string): OrderFieldDef | undefined => ORDER_FIELDS.find((f) => f.key === key);

/** 台帳の欄 1 件（order_fields の行）。 */
export interface FieldRow {
  conditionId: number | null;
  key: string;
  state: FieldState;
  value: unknown;
  reason: string | null;
  dueOn: string | null;
  extendedCount?: number;
}

type Row = Record<string, any>;
const str = (v: unknown): string => (v === null || v === undefined ? "" : String(v).trim());
const isDate = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v);

/** 欄の値を明細の行に入れる。 */
function applyValue(row: Row, def: LineFieldDef, value: unknown): void {
  switch (def.key) {
    case "form": {
      const form = str(value);
      row.payment_terms = form;
      row.delivery_kind = form === "準委任" ? "SERVICE" : "DELIVERABLE";
      return;
    }
    case "rights": row.deliverable_ownership = str(value); return;
    case "price": {
      const n = Number(value);
      if (!Number.isFinite(n)) return;
      row.unit_price = n;
      row.amount_ex_tax = n * (Number(row.quantity) || 0);
      return;
    }
    case "qty": {
      const v = (value && typeof value === "object" ? value : { quantity: value }) as Row;
      const n = Number(v.quantity);
      if (Number.isFinite(n)) row.quantity = n;
      if (str(v.unit)) row.unit = str(v.unit);
      if (Number.isFinite(Number(row.unit_price))) row.amount_ex_tax = Number(row.unit_price) * (Number(row.quantity) || 0);
      return;
    }
    case "due": {
      const text = str(value);
      if (isDate(text)) { row.delivery_date = text; delete row.period_text; }
      else { row.period_text = text; }
      return;
    }
    default: row[def.rowKey] = str(value);
  }
}

/** 明細の行から欄の値（比べるための文字列）を取る。 */
export function lineText(row: Row, key: LineKey): string {
  switch (key) {
    case "form": return str(row.payment_terms) || (str(row.delivery_kind) === "SERVICE" ? "準委任" : "請負");
    case "rights": {
      const o = str(row.deliverable_ownership);
      return o === "contractor" ? "受注者" : o === "orderer" ? "発注者" : o;
    }
    case "price": return str(row.unit_price);
    case "qty": return [str(row.quantity), str(row.unit)].filter(Boolean).join(" ");
    case "due": return str(row.period_text) || str(row.delivery_date);
    default: return str(row[lineFieldOf(key)!.rowKey]);
  }
}

/**
 * 条件から組んだ明細の行（種）に、台帳の欄を重ねる。
 * 値ありの欄は種を上書きし、未定の欄は行の open（r7 の明細が理由・予定日を出す）に入れる。
 * 台帳に欄が無ければ種のまま（条件の値）。
 */
export function overlayLines(seeds: Row[], fields: FieldRow[]): Row[] {
  return seeds.map((seed) => {
    const row: Row = { ...seed };
    const id = Number(seed.condition_id);
    const mine = fields.filter((f) => f.conditionId !== null && Number(f.conditionId) === id);
    const open: Record<string, { reason: string; due: string }> = { ...(seed.open ?? {}) };
    for (const f of mine) {
      const def = lineFieldOf(f.key);
      if (!def) continue;
      // 値の無い「値あり」は条件の値に戻したもの（台帳の欄は消さないので、戻すときは値を空にして残す）。
      if (f.state === "set") { if (f.value !== null && f.value !== undefined && f.value !== "") applyValue(row, def, f.value); }
      else if (f.state === "open") open[def.key] = { reason: str(f.reason), due: str(f.dueOn) };
      else if (f.state === "blank") row[def.rowKey] = def.key === "due" ? null : "";
    }
    if (Object.keys(open).length) row.open = open;
    return row;
  });
}

export interface NoticeContact { label: string; name: string; contact: string }

/** 通知先の追加の行をそろえる（氏名か連絡先のある行だけ）。 */
export function noticeContactsOf(value: unknown): NoticeContact[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((r) => (r && typeof r === "object" ? r as Record<string, unknown> : {}))
    .map((r) => ({ label: str(r.label), name: str(r.name), contact: str(r.contact) }))
    .filter((r) => r.name || r.contact);
}

/** 発注全体の欄を、テンプレートへ渡す手入力にする（値ありのものだけ）。通知先の追加は行の配列のまま。 */
export function orderInputs(fields: FieldRow[]): Record<string, string | NoticeContact[]> {
  const out: Record<string, string | NoticeContact[]> = {};
  for (const f of fields) {
    const def = f.conditionId === null ? orderFieldOf(f.key) : undefined;
    if (!def || f.state !== "set") continue;
    if (def.input === "contacts") {
      const rows = noticeContactsOf(f.value);
      if (rows.length) out[f.key] = rows;
      continue;
    }
    const v = str(f.value);
    if (v) out[f.key] = v;
  }
  return out;
}

/** 写しに残す発注全体の値（比べるので文字にする）。 */
export function orderSnapshotValues(inputs: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(inputs)) {
    if (v === null || v === undefined || v === "") continue;
    out[k] = typeof v === "string" ? v : JSON.stringify(v);
  }
  return out;
}

/** 発注全体の未定の欄（紙の「発注の内容」と未定の一覧、写しに使う）。並びは目録の順。 */
export function orderOpenOf(fields: FieldRow[]): Array<{ key: string; label: string; reason: string; due: string }> {
  return ORDER_FIELDS.flatMap((def) => {
    const f = fields.find((x) => x.conditionId === null && x.key === def.key && x.state === "open");
    return f ? [{ key: def.key, label: def.label, reason: str(f.reason), due: str(f.dueOn) }] : [];
  });
}

/** 変えても補充（通知）で足りる発注全体の値：担当者・通知先・通知特約。 */
export const NOTICE_KEYS = new Set<string>([
  ...ORDER_FIELDS.filter((f) => f.notice).map((f) => f.key), "_ownerStaffId", "_ownerStaff"
]);

export interface Blocker { conditionId: number | null; key: string; label: string; message: string }

/**
 * 発行を止める欄（D3・D4）。
 *   ・空欄にできない欄が空（明細：契約形態・権利の帰属）
 *   ・未定にできない欄が未定、未定に理由・予定日がない
 *   ・仕様が決まっている発注（fixed）に未定の欄がある
 *   ・明細が 1 行も無い
 */
export function blockersOf(style: "evolving" | "fixed", lines: Row[], fields: FieldRow[]): Blocker[] {
  const out: Blocker[] = [];
  if (!lines.length) out.push({ conditionId: null, key: "lines", label: "明細", message: "明細の行（条件）がありません" });
  for (const f of fields) {
    const def = f.conditionId === null ? orderFieldOf(f.key) : lineFieldOf(f.key);
    if (!def || f.state !== "open") continue;
    const label = def.label;
    if (def.cls !== "deferrable") {
      out.push({ conditionId: f.conditionId, key: f.key, label, message: `${label}は未定にできません` });
    } else if (!str(f.reason) || !str(f.dueOn)) {
      out.push({ conditionId: f.conditionId, key: f.key, label, message: `${label}の未定に理由と予定日がありません` });
    } else if (style === "fixed") {
      out.push({ conditionId: f.conditionId, key: f.key, label,
                 message: `仕様が決まっている発注には未定の事項を置けません（${label}）` });
    }
  }
  lines.forEach((row, i) => {
    for (const def of LINE_FIELDS.filter((d) => d.cls === "required")) {
      if (!lineText(row, def.key)) {
        out.push({ conditionId: Number(row.condition_id) || null, key: def.key, label: def.label,
                   message: `No.${i + 1} の${def.label}が空です` });
      }
    }
  });
  return out;
}

// ── 写しと判定（§6） ──

export interface SnapshotField { state: "set" | "open"; text: string; reason?: string; due?: string }
/** 発行した時点の台帳の写し。明細の行ごとの欄の値・状態と、発注全体の欄。 */
export interface OrderSnapshot {
  lines: Array<{ conditionId: number; name: string; fields: Partial<Record<LineKey, SnapshotField>> }>;
  order: Record<string, string>;
  /** 発注全体の未定の欄（理由と予定日）。この項目の無い古い写しは、未定なしとして読む。 */
  orderOpen?: Record<string, { reason: string; due: string }>;
}

export function snapshotOf(lines: Row[], order: Record<string, string>,
                           orderOpen: Array<{ key: string; reason: string; due: string }> = []): OrderSnapshot {
  return {
    ...(orderOpen.length ? { orderOpen: Object.fromEntries(orderOpen.map((o) => [o.key, { reason: o.reason, due: o.due }])) } : {}),
    lines: lines.map((row) => {
      const fields: Partial<Record<LineKey, SnapshotField>> = {};
      for (const def of LINE_FIELDS) {
        const o = row.open?.[def.key];
        if (o) fields[def.key] = { state: "open", text: "", reason: str(o.reason), due: str(o.due) };
        else {
          const text = lineText(row, def.key);
          if (text) fields[def.key] = { state: "set", text };
        }
      }
      return { conditionId: Number(row.condition_id), name: str(row.item_name), fields };
    }),
    order: { ...order }
  };
}

export type RevisionKind = "initial_provisional" | "initial" | "supplement" | "change" | "split" | "none";

export interface Mark { conditionId: number; key: LineKey; mark: "conf" | "ext" | "chg"; old: string }

export interface Classification {
  kind: RevisionKind;
  marks: Mark[];
  /** 補充にあたる欄（確定・延長）と、変更にあたる欄（値の変更・行の増減）。 */
  supplements: Mark[];
  changes: Array<Mark | { conditionId: number; key: "line"; mark: "added" | "removed"; old: string }>;
  openCount: number;
}

const openCountOf = (s: OrderSnapshot) =>
  s.lines.reduce((n, l) => n + Object.values(l.fields).filter((f) => f?.state === "open").length, 0)
  + Object.keys(s.orderOpen ?? {}).length;

/** 発注全体の印は条件 0 に付ける（明細の行には付かない）。 */
export const ORDER_LEVEL = 0;

/**
 * 前回の版の写しと台帳のいまを比べて、出す書面の種別と欄の印を決める（§6 の表）。
 *   前回なし：未定があれば暫定版、なければ発注書
 *   未定 → 値あり（確定）、未定の予定日が変わった（延長）、通知特約の変更 … 補充
 *   値あり → 違う値、行の増減、発注全体の欄の変更（通知特約を除く）… 変更
 *   両方 … 分けて出す（split）。差分なし … 出さない
 */
export function classify(prev: OrderSnapshot | null, cur: OrderSnapshot): Classification {
  const openCount = openCountOf(cur);
  if (!prev) return { kind: openCount ? "initial_provisional" : "initial", marks: [], supplements: [], changes: [], openCount };
  const supplements: Mark[] = [];
  const changes: Classification["changes"] = [];
  const before = new Map(prev.lines.map((l) => [l.conditionId, l]));
  const after = new Map(cur.lines.map((l) => [l.conditionId, l]));
  for (const l of cur.lines) {
    const p = before.get(l.conditionId);
    if (!p) { changes.push({ conditionId: l.conditionId, key: "line", mark: "added", old: "" }); continue; }
    for (const def of LINE_FIELDS) {
      const a = p.fields[def.key];
      const b = l.fields[def.key];
      if (!a && !b) continue;
      if (a?.state === "open" && b?.state === "set") {
        supplements.push({ conditionId: l.conditionId, key: def.key, mark: "conf", old: "" });
      } else if (a?.state === "open" && b?.state === "open") {
        if (a.due !== b.due || a.reason !== b.reason) {
          supplements.push({ conditionId: l.conditionId, key: def.key, mark: "ext", old: str(a.due) });
        }
      } else if (a?.state === "set" && b?.state === "set") {
        if (a.text !== b.text) changes.push({ conditionId: l.conditionId, key: def.key, mark: "chg", old: a.text });
      } else if (a?.state === "set" && !b) {
        changes.push({ conditionId: l.conditionId, key: def.key, mark: "chg", old: a.text });
      } else if (!a && b?.state === "set") {
        changes.push({ conditionId: l.conditionId, key: def.key, mark: "chg", old: "" });
      } else if (a?.state === "set" && b?.state === "open") {
        // 決めた欄を未定に戻すのは、相手の承諾が要る変更。
        changes.push({ conditionId: l.conditionId, key: def.key, mark: "chg", old: a.text });
      } else if (!a && b?.state === "open") {
        changes.push({ conditionId: l.conditionId, key: def.key, mark: "chg", old: "" });
      }
    }
  }
  for (const p of prev.lines) {
    if (!after.has(p.conditionId)) changes.push({ conditionId: p.conditionId, key: "line", mark: "removed", old: p.name });
  }
  // 発注全体の未定にできる欄：未定 → 値あり（確定）・予定日の変更（延長）は補充、値あり → 未定 は変更。
  const prevOpen = prev.orderOpen ?? {};
  const curOpen = cur.orderOpen ?? {};
  for (const k of new Set([...Object.keys(prevOpen), ...Object.keys(curOpen)])) {
    const a = prevOpen[k];
    const b = curOpen[k];
    if (a && b) {
      if (a.due !== b.due || a.reason !== b.reason) supplements.push({ conditionId: ORDER_LEVEL, key: k as LineKey, mark: "ext", old: a.due });
    } else if (a && !b) {
      if (str(cur.order[k])) supplements.push({ conditionId: ORDER_LEVEL, key: k as LineKey, mark: "conf", old: "" });
      else changes.push({ conditionId: ORDER_LEVEL, key: k as LineKey, mark: "chg", old: `未定（${a.reason}／${a.due}まで）` });
    } else if (!a && b) {
      changes.push({ conditionId: ORDER_LEVEL, key: k as LineKey, mark: "chg", old: str(prev.order[k]) });
    }
  }
  const orderKeys = new Set([...Object.keys(prev.order), ...Object.keys(cur.order)]);
  let noticeChanged = false;
  for (const k of orderKeys) {
    // 前回か今回に未定だった欄は、上で見た。
    if (prevOpen[k] || curOpen[k]) continue;
    if (str(prev.order[k]) === str(cur.order[k])) continue;
    // 担当者・通知先の変更は受注者の承諾を要しない通知（補充に数える）。
    if (NOTICE_KEYS.has(k)) { noticeChanged = true; continue; }
    changes.push({ conditionId: 0, key: k as LineKey, mark: "chg", old: str(prev.order[k]) });
  }
  const hasSup = supplements.length > 0 || noticeChanged;
  const kind: RevisionKind = hasSup && changes.length ? "split" : hasSup ? "supplement" : changes.length ? "change" : "none";
  const marks: Mark[] = [...supplements, ...changes.filter((c): c is Mark => c.key !== "line" && c.conditionId !== 0)];
  return { kind, marks, supplements, changes, openCount };
}

/** 紙に出す欄の値（写しは比べるための素の値。単価は円で出す）。 */
export function displayText(key: string, text: string): string {
  if (key === "price" && /^-?\d+(\.\d+)?$/.test(text.trim())) return `¥ ${Number(text).toLocaleString("ja-JP")}`;
  return text;
}

/** 印を明細の行に付ける（r7 の明細が「v◯で確定」などを出す）。 */
export function withMarks(lines: Row[], marks: Mark[], show: (key: string, text: string) => string = displayText): Row[] {
  return lines.map((row) => {
    const mine = marks.filter((m) => m.conditionId === Number(row.condition_id));
    if (!mine.length) return row;
    const out: Row = { ...(row.marks ?? {}) };
    for (const m of mine) out[m.key] = { mark: m.mark, old: show(m.key, m.old) };
    return { ...row, marks: out };
  });
}

export const KIND_LABEL: Record<RevisionKind, string> = {
  initial_provisional: "暫定版（第1版）",
  initial: "発注書（第1版）",
  supplement: "補充",
  change: "変更",
  split: "補充と変更（分けて 2 通出す）",
  none: "差分なし（出さない）"
};

// ── 海外向け（英文）の発注書（orders.intl。紙は intl_purchase_order） ──
// 台帳の値と写しは国内と同じ形（契約形態は 請負／準委任、権利の帰属は 発注者／受注者）で持ち、紙に出すときだけ英語にする。
// 自由に書く欄（仕様・理由・特約など）は、書いたとおりに出る（英語で書く）。

export const LINE_LABEL_EN: Record<LineKey, string> = {
  form: "Contract type", rights: "Ownership of deliverables", price: "Unit price", qty: "Quantity",
  due: "Delivery / service period", recv: "Receipt", place: "Place of delivery", insp: "Inspection",
  pay: "Payment due", hand: "Materials provided by the Purchaser", spec: "Specifications"
};

export const ORDER_LABEL_EN: Record<string, string> = {
  ORDER_DATE: "Order date", PAYMENT_DAY: "Payment day", APPLICABLE_LAW: "Applicable statute", AI_POLICY: "Generative AI",
  INSPECTION_RULE: "Inspection", RECEIPT_PLACE: "Place of delivery", VENDOR_CONTACT_NAME: "Contractor's contact person",
  VENDOR_EMAIL: "Contractor's contact e-mail", VENDOR_CONTACT_PHONE: "Contractor's contact phone", NOTICE_TERMS: "Notice terms",
  notice_contacts: "Additional notice recipients", OVERALL_DUE: "Overall final approval (target)", SPEC_ANNEX: "Specification annex",
  DIRECTOR_SCOPE: "Scope of director services", REVISION_COUNT_INCLUDED: "Revisions included in the fee",
  SPECIAL_TERMS: "Special terms", REMARKS: "Remarks"
};

const CHANGE_CATEGORY_EN: Record<string, string> = {
  spec_change: "Change of specifications requested by the Purchaser",
  redo: "Rework of submitted deliverables",
  addition: "Addition of items or drafts not included in the Purchase Order",
  other: "Other change of terms agreed by the parties"
};

const FORM_EN: Record<string, string> = { 請負: "Contract for Work", 準委任: "Quasi-mandate", 委任: "Mandate" };
const RIGHTS_EN: Record<string, string> = { 発注者: "Purchaser", 受注者: "Contractor" };

/** 2027-01-31 → January 31, 2027。日付の形でなければそのまま。 */
export function dateEn(v: unknown): string {
  const s = str(v);
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return s;
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])))
    .toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric", timeZone: "UTC" });
}

/** 英文の紙に出す欄の値。契約形態・権利の帰属・単価・納期を英語の書き方にする。 */
export function displayTextEn(key: string, text: string, currency = "JPY"): string {
  const t = text.trim();
  if (key === "form") return t.split(/[／/]/).map((v) => FORM_EN[v.trim()] ?? v.trim()).filter(Boolean).join(" / ");
  if (key === "rights") return RIGHTS_EN[t] ?? t;
  if (key === "price" && /^-?\d+(\.\d+)?$/.test(t)) {
    const n = Number(t);
    return `${currency} ${n.toLocaleString("en-US", { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 })}`;
  }
  if (key === "due") return dateEn(t);
  return text;
}

/** 英文の紙の「未定」。 */
export const openTextEn = (reason: string, due: string): string =>
  `To be determined (${[str(reason), str(due) && `by ${dateEn(due)}`].filter(Boolean).join("; ")})`;

// ── 補充・変更の書面（§6.1 の表の 1 ページ目） ──

/** 変更の区分（約款第3条第2項の「変更等」と、それ以外の合意による変更）。 */
export const CHANGE_CATEGORIES: Array<{ key: string; label: string }> = [
  { key: "spec_change", label: "発注者の都合による仕様の変更（約款第3条第2項）" },
  { key: "redo", label: "提出物の作り直し（約款第3条第2項）" },
  { key: "addition", label: "発注書等にない品目・案の追加（約款第3条第2項）" },
  { key: "other", label: "その他、当事者の合意による条件の変更" }
];

export interface RevisionPaper {
  kind: "supplement" | "change";
  revision_no: number;
  base_no: string;
  base_date: string;
  /** 定めた欄（未定 → 値あり）。根拠つき。 */
  defined: Array<{ item: string; label: string; value: string; basis: string }>;
  /** 予定日を延ばした欄。 */
  extended: Array<{ item: string; label: string; from: string; to: string; reason: string }>;
  /** なお定まっていない欄。 */
  still_open: Array<{ item: string; label: string; reason: string; due: string }>;
  /** 担当者・通知先のカード（補充では変わらなくても出す）。 */
  contacts: Array<{ label: string; before: string; after: string; changed: boolean }>;
  contacts_changed: boolean;
  /** 変わる欄（変更）。 */
  changes: Array<{ item: string; label: string; old: string; now: string }>;
  added: string[];
  removed: string[];
  change_category: string;
  change_reason: string;
  cost_text: string;
  /** 変更の書面で明細に出す品目（条件 id）。補充は全品目（分けて出す補充は only_affected で絞る）。 */
  affected: number[];
  /** 補充と変更を分けて出すときの補充：明細は affected（変更の混ざらない品目）だけを出す。 */
  only_affected?: boolean;
}

/**
 * 補充と変更が混ざったとき（split）に、先に出す補充の写し：前回の写しに、補充にあたるところ（確定・延長・担当者と通知先）
 * だけを当てたもの。これを補充の版の写しにすると、次の発行は残りの変更だけになる（§6。補充と変更は分けて出す）。
 */
export function supplementsOnly(prev: OrderSnapshot, cur: OrderSnapshot, cls: Classification): OrderSnapshot {
  const mid: OrderSnapshot = JSON.parse(JSON.stringify(prev));
  mid.orderOpen = { ...(prev.orderOpen ?? {}) };
  for (const m of cls.supplements) {
    if (m.conditionId === ORDER_LEVEL) {
      const open = cur.orderOpen?.[m.key];
      if (m.mark === "ext" && open) mid.orderOpen[m.key] = { ...open };
      if (m.mark === "conf") { delete mid.orderOpen[m.key]; mid.order[m.key] = cur.order[m.key] ?? ""; }
      continue;
    }
    const line = mid.lines.find((l) => l.conditionId === m.conditionId);
    const now = cur.lines.find((l) => l.conditionId === m.conditionId)?.fields[m.key];
    if (line && now) line.fields[m.key] = { ...now };
  }
  for (const k of NOTICE_KEYS) {
    if (str(prev.order[k]) === str(cur.order[k])) continue;
    if (str(cur.order[k])) mid.order[k] = cur.order[k];
    else delete mid.order[k];
  }
  if (!Object.keys(mid.orderOpen).length) delete mid.orderOpen;
  return mid;
}

/** 分けて出す補充で明細に出す品目：補充にあたる品目のうち、変更の混ざらないもの。 */
export function supplementOnlyItems(cls: Classification): number[] {
  const changed = new Set(cls.changes.map((c) => c.conditionId));
  return [...new Set(cls.supplements.map((m) => m.conditionId))].filter((id) => id !== ORDER_LEVEL && !changed.has(id));
}

const ORDER_LABEL: Record<string, string> = Object.fromEntries(ORDER_FIELDS.map((f) => [f.key, f.label]));
const contactsText = (json: string | undefined, en = false): string => {
  if (!json) return "";
  try {
    return noticeContactsOf(JSON.parse(json)).map((c) => (en
      ? [c.label && `${c.label}: `, c.name, c.contact && ` (${c.contact})`]
      : [c.label && `${c.label}：`, c.name, c.contact && `（${c.contact}）`]).filter(Boolean).join("")).join(en ? ", " : "、");
  } catch { return json; }
};
const vendorText = (o: Record<string, string>) =>
  [o.VENDOR_CONTACT_NAME, o.VENDOR_EMAIL, o.VENDOR_CONTACT_PHONE].filter(Boolean).join("　");

/**
 * 補充・変更の書面に出す中身を、前回の版の写しと台帳のいまから組む。
 * 項目名は「No.n 品目名」（いまの明細の並び。外した品目は前回の名前）。
 */
export function revisionPaper(prev: OrderSnapshot, cur: OrderSnapshot, cls: Classification, opts: {
  kind: "supplement" | "change"; revisionNo: number; baseNo: string; baseDate: string;
  basis?: Map<string, string>; changeCategory?: string | null; changeReason?: string | null; costText?: string | null;
  /** 紙のことば。en は海外向け（英文）の発注書。currency は単価に付ける通貨コード（en のとき）。 */
  lang?: "ja" | "en"; currency?: string;
}): RevisionPaper {
  const en = opts.lang === "en";
  const WHOLE = en ? "Order as a whole" : "発注全体";
  const NONE = en ? "(none)" : "（なし）";
  const show = (k: string, text: string) => (en ? displayTextEn(k, text, opts.currency) : displayText(k, text));
  const openText = (reason: string, due: string) => (en ? openTextEn(reason, due) : `未定（${reason}／${due}まで）`);
  const no = new Map(cur.lines.map((l, i) => [l.conditionId, `No.${i + 1} ${l.name}`]));
  const itemOf = (id: number) => no.get(id) ?? prev.lines.find((l) => l.conditionId === id)?.name ?? (en ? `Item ${id}` : `条件 ${id}`);
  const label = (k: string) => (en
    ? (lineFieldOf(k) ? LINE_LABEL_EN[k as LineKey] : ORDER_LABEL_EN[k] ?? k)
    : lineFieldOf(k)?.label.replace(/（.*?）$/, "") ?? ORDER_LABEL[k] ?? k);
  const curField = (id: number, k: LineKey) => cur.lines.find((l) => l.conditionId === id)?.fields[k];
  const prevField = (id: number, k: LineKey) => prev.lines.find((l) => l.conditionId === id)?.fields[k];

  const whole = (id: number) => id === ORDER_LEVEL;
  const defined = cls.supplements.filter((m) => m.mark === "conf").map((m) => whole(m.conditionId)
    ? { item: WHOLE, label: label(m.key), value: str(cur.order[m.key]), basis: opts.basis?.get(`null:${m.key}`) ?? "" }
    : {
      item: itemOf(m.conditionId), label: label(m.key), value: show(m.key, curField(m.conditionId, m.key)?.text ?? ""),
      basis: opts.basis?.get(`${m.conditionId}:${m.key}`) ?? ""
    });
  const extended = cls.supplements.filter((m) => m.mark === "ext").map((m) => whole(m.conditionId)
    ? { item: WHOLE, label: label(m.key), from: prev.orderOpen?.[m.key]?.due ?? m.old,
        to: cur.orderOpen?.[m.key]?.due ?? "", reason: cur.orderOpen?.[m.key]?.reason ?? "" }
    : {
      item: itemOf(m.conditionId), label: label(m.key), from: prevField(m.conditionId, m.key)?.due ?? m.old,
      to: curField(m.conditionId, m.key)?.due ?? "", reason: curField(m.conditionId, m.key)?.reason ?? ""
    });
  const stillOpen: RevisionPaper["still_open"] = Object.entries(cur.orderOpen ?? {})
    .map(([k, o]) => ({ item: WHOLE, label: label(k), reason: o.reason, due: o.due }));
  for (const l of cur.lines) {
    for (const def of LINE_FIELDS) {
      const f = l.fields[def.key];
      if (f?.state === "open") stillOpen.push({ item: itemOf(l.conditionId), label: label(def.key), reason: f.reason ?? "", due: f.due ?? "" });
    }
  }
  const contactRow = (lab: string, before: string, after: string) => ({ label: lab, before, after, changed: before !== after });
  const contacts = [
    contactRow(en ? "Purchaser's contact" : "発注者の担当者", prev.order._ownerStaff ?? "", cur.order._ownerStaff ?? ""),
    contactRow(en ? "Contractor's contact" : "受注者の担当者", vendorText(prev.order), vendorText(cur.order)),
    contactRow(en ? "Additional notice recipients" : "通知先の追加",
      contactsText(prev.order.notice_contacts, en), contactsText(cur.order.notice_contacts, en)),
    contactRow(en ? "Notice terms" : "通知特約", prev.order.NOTICE_TERMS ?? "", cur.order.NOTICE_TERMS ?? "")
  ].filter((r) => r.before || r.after);

  const changes: RevisionPaper["changes"] = [];
  const added: string[] = [];
  const removed: string[] = [];
  const affected = new Set<number>();
  for (const c of cls.changes) {
    if (c.key === "line") {
      if (c.mark === "added") { added.push(itemOf(c.conditionId)); affected.add(c.conditionId); }
      else removed.push(c.old || itemOf(c.conditionId));
      continue;
    }
    if (c.conditionId === ORDER_LEVEL) {
      const o = cur.orderOpen?.[c.key];
      // 前回が未定だった欄の「変更前」は classify が日本語で組んでいる。英文の紙では写しから組み直す。
      const was = prev.orderOpen?.[c.key];
      changes.push({ item: WHOLE, label: label(c.key), old: (en && was ? openText(was.reason, was.due) : c.old) || NONE,
                     now: o ? openText(o.reason, o.due) : cur.order[c.key] ?? NONE });
      continue;
    }
    const nowF = curField(c.conditionId, c.key as LineKey);
    changes.push({ item: itemOf(c.conditionId), label: label(c.key), old: c.old ? show(c.key, c.old) : NONE,
                   now: nowF?.state === "open" ? openText(nowF.reason ?? "", nowF.due ?? "")
                     : nowF?.text ? show(c.key, nowF.text) : NONE });
    affected.add(c.conditionId);
  }
  // 変更の書面に確定・延長も載せる（補充と変更が混ざったとき）。明細はその品目も出す。
  if (opts.kind === "change") for (const m of cls.supplements) if (!whole(m.conditionId)) affected.add(m.conditionId);
  const category = en ? CHANGE_CATEGORY_EN[str(opts.changeCategory)] ?? ""
    : CHANGE_CATEGORIES.find((x) => x.key === opts.changeCategory)?.label ?? "";
  return {
    kind: opts.kind, revision_no: opts.revisionNo, base_no: opts.baseNo, base_date: opts.baseDate,
    defined, extended, still_open: stillOpen, contacts, contacts_changed: contacts.some((r) => r.changed),
    changes, added, removed, change_category: category, change_reason: str(opts.changeReason), cost_text: str(opts.costText),
    affected: [...affected]
  };
}
