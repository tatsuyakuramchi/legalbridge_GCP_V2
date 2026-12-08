import type { TemplateVariable } from "./binding.js";

/**
 * 業務委託基本契約書（service_master）r2。体裁は著作物利用許諾基本契約書V5 にそろえ、条文は
 * 業務委託基本契約約款（スポット契約用）第2版を基本契約の形に直したもの。
 *
 * 本文は infra/v3/templates/service_master.html（登録は infra/v3/253）。条文は固定で、差し込むのは
 * 当事者・締結日・有効期間・支払先・税務・通知先・特約事項・署名欄だけ。
 *
 * 項目はコードが持つ。r2 の版は variables を空で登録し、空のときだけここの項目を使う
 * （documents/repository.ts の variablesFor）。項目を持つ旧版（V1 から移した版）で作った文書は、旧版の項目のまま。
 * 発注者＝当社、受注者＝相手先（OUT の業務委託）。
 */
export const SERVICE_MASTER_KEY = "service_master";
export const isServiceMasterTemplate = (templateKey: string): boolean => templateKey === SERVICE_MASTER_KEY;

type Data = Record<string, any>;

export const SERVICE_MASTER_VARIABLES: TemplateVariable[] = [
  { name: "書類番号", label: "書類番号", group: "I. 基本情報", dbField: "auto.docNumber", noGuess: true },
  { name: "締結日", label: "締結日", type: "date", group: "I. 基本情報", required: true,
    dbField: "auto.today", noGuess: true },
  { name: "契約期間", label: "有効期間", type: "select", options: ["1年", "2年", "3年", "5年"], group: "I. 基本情報",
    noGuess: true, default: "1年",
    helpText: "締結日からの最初の期間。基本条件の「有効期間」に出て、第16条はそれを指す" },
  { name: "更新期間", label: "自動更新", type: "select", options: ["1年", "2年", "3年", "自動更新しない"], group: "I. 基本情報",
    noGuess: true, default: "1年",
    helpText: "満了の時に終了の申入れがなければ、この期間ごとに自動更新する。「自動更新しない」なら期間満了で終わる" },
  { name: "終了予告期間", label: "終了の申入れ期限", type: "select", options: ["1か月", "2か月", "3か月", "6か月"], group: "I. 基本情報",
    noGuess: true, default: "1か月",
    helpText: "更新させないときは、満了のこの期間前までに書面で申し入れる（自動更新するときだけ本文に出る）" },
  { name: "特約事項", label: "特約事項", type: "textarea", group: "I. 基本情報", noGuess: true,
    helpText: "本契約の条項に加えて適用する定め（条項と抵触するときは特約事項が優先）。空なら「なし」" },

  { name: "受注者名称", label: "受注者 名称", group: "II. 受注者", required: true,
    from: "condition.counterparty.name" },
  { name: "受注者住所", label: "受注者 住所", type: "textarea", group: "II. 受注者", required: true,
    from: "condition.counterparty.address" },
  { name: "受注者代表者名", label: "受注者 代表者名", group: "II. 受注者",
    dbField: "vendor.vendor_rep_line", noGuess: true,
    helpText: "法人の代表者の肩書と氏名（代表取締役 ◯◯）。個人の受注者は空のままでよい（署名欄は「個人のため省略」）" },
  { name: "受注者登録番号", label: "受注者 登録番号（T番号）", group: "II. 受注者",
    from: "condition.counterparty.invoiceNo", helpText: "適格請求書発行事業者でなければ空のまま（基本条件の税務に「未登録」と出る）" },
  { name: "受注者連絡先", label: "受注者 通知先", type: "contact", group: "II. 受注者",
    dbField: "vendor.contact_line", noGuess: true,
    helpText: "取引先の主担当（個人は本人）が入ります。違う人にするなら上書きする" },

  { name: "発注者名称", label: "発注者 名称", group: "III. 発注者", required: true, from: "company.name" },
  { name: "発注者住所", label: "発注者 住所", type: "textarea", group: "III. 発注者", from: "company.address" },
  { name: "発注者代表者名", label: "発注者 代表者名", group: "III. 発注者", from: "company.rep" },
  { name: "発注者連絡先", label: "発注者 通知先", type: "contact", group: "III. 発注者",
    dbField: "staff.contact_line", noGuess: true,
    helpText: "文書の担当者（部署・氏名・メール・電話）が入ります。違う人にするなら上書きする" }
];

const text = (v: unknown): string => (v == null ? "" : String(v).trim());
const joinContact = (parts: unknown[]) => parts.map((v) => text(v)).filter(Boolean).join(" ／ ");

/** 「1年」〜「5年」→ 年数。読めなければ既定の 1。 */
export function serviceMasterTermYears(value: unknown): number {
  const n = Number(String(value ?? "").replace(/[^0-9]/g, ""));
  return [1, 2, 3, 5].includes(n) ? n : 1;
}

/** 「1年」〜「3年」→ 更新の年数。「自動更新しない」は 0。読めなければ既定の 1。 */
export function serviceMasterRenewYears(value: unknown): number {
  const raw = String(value ?? "").trim();
  if (raw.includes("しない") || raw === "なし") return 0;
  const n = Number(raw.replace(/[^0-9]/g, ""));
  return [1, 2, 3].includes(n) ? n : 1;
}

/** 「1か月」〜「6か月」→ 月数。読めなければ既定の 1。 */
export function serviceMasterNoticeMonths(value: unknown): number {
  const n = Number(String(value ?? "").replace(/[^0-9]/g, ""));
  return [1, 2, 3, 6].includes(n) ? n : 1;
}

/**
 * 本文に渡す値。項目（bound）→ 手入力（manual）→ 文脈 の順で見る（licenseMasterV5Patch と同じ規則）。
 * 支払先の 1 行（BANK_INFO）は共通の値（template-context の common）から来る。
 * 受注者の通知先は相手先の主担当（個人は本人）だけから取る。当社の担当者は入れない。
 */
export function serviceMasterPatch(context: Data, manual: Data = {}): Data {
  const pick = (...keys: string[]): string => {
    for (const key of keys) {
      const value = manual[key] ?? context[key];
      if (value != null && String(value).trim() !== "") return String(value).trim();
    }
    return "";
  };
  const counterparty = context.condition?.counterparty ?? {};
  const isCorp = text(counterparty.kind) !== "individual";
  const contacts = Array.isArray(context.contacts) ? context.contacts : [];
  const primary = contacts.find((c: Data) => c?.role === "primary") ?? {};
  const company = context.company ?? {};
  const owner = context.owner ?? {};
  const representative = [text(counterparty.representativeTitle), text(counterparty.representativeName)].filter(Boolean).join(" ");
  return {
    docNo: pick("書類番号") || text(context.document?.number),
    signDate: pick("締結日") || text(context.document?.issuedOn),
    termYears: serviceMasterTermYears(pick("契約期間")),
    renewYears: serviceMasterRenewYears(pick("更新期間")),
    autoRenew: serviceMasterRenewYears(pick("更新期間")) > 0,
    noticeMonths: serviceMasterNoticeMonths(pick("終了予告期間")),
    specialTerms: pick("特約事項"),

    vendorName: pick("受注者名称") || text(counterparty.name),
    vendorAddress: pick("受注者住所") || text(counterparty.address),
    vendorRep: isCorp ? (pick("受注者代表者名") || representative) : "",
    vendorIsCorp: isCorp,
    vendorInvoiceNo: pick("受注者登録番号") || text(counterparty.invoiceNo),
    /** 源泉徴収。取引先の設定（個人はふつう対象）。 */
    withholding: counterparty.withholding === true,
    vendorContact: pick("受注者連絡先")
      || joinContact([primary.department, primary.name, primary.email, primary.phone])
      || (isCorp ? "" : joinContact([counterparty.name, counterparty.email, counterparty.phone])),

    clientName: pick("発注者名称") || text(company.name),
    clientAddress: pick("発注者住所") || text(company.address),
    clientRep: pick("発注者代表者名") || text(company.rep ?? company.representative),
    clientContact: pick("発注者連絡先")
      || joinContact([owner.department, owner.name, owner.email, owner.phone])
      || joinContact([company.department ?? company.contactDepartment, company.contactName ?? company.contact,
                      company.email ?? company.contactEmail, company.tel ?? company.phone]),

    hasBank: Boolean(context.bank)
  };
}
