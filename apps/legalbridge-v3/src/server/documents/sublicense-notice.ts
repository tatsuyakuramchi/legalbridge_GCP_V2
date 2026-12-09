import type { TemplateVariable } from "./binding.js";
import type { Warning } from "./preflight.js";
import { dateStr, str, type Queryable } from "../core/db.js";
import { DomainError, translate } from "../core/errors.js";
import { ppmToPct } from "../royalty/economics.js";
import { inContractRef } from "../royalty/in-contract.js";

/**
 * 再許諾・他社販売（OEM）の通知書／承諾書（作品 › 権利とお金の流れ から作る）。
 *
 * 個別利用許諾条件書V5 は、再許諾と自社製造・他社販売（OEM）に、取引モデルごとの事前承諾（要／不要）を持つ
 * （条件明細の「別途合意」conditions.sublicense_consent。r5 の 02 の「再許諾」「他社販売（OEM）」の行）。
 *   不要（covered）  … 事前に許諾者へ通知し、別紙3「再許諾先一覧」に記載する → 通知書（sublicense_notice）。メールで送る
 *   要（required・空）… 相手先ごとに許諾者の事前の書面による承諾 → 承諾書（sublicense_consent）。許諾者が署名する
 *                       （CloudSign を既定にする。send-service の preferSign）
 * どちらも、記載した相手先をもって条件書の別紙3 に記載したものとする（条件書を訂正版にしなくてよい）。
 *
 * 宛先は作者（IN 条件の相手先）。相手先（再許諾先・販売者）は OUT 条件から下書きの欄に入れる（人が直せる）。
 * 合意（契約）には繋がない：条件書の下の手続きの書面で、決定しても契約の器を立てない。
 * 本文は infra/v3/templates/sublicense_notice.html（2 つのひな形で共用。登録は infra/v3/259）。項目はコードが持つ。
 */
export const SUBLICENSE_NOTICE_KEY = "sublicense_notice";
export const SUBLICENSE_CONSENT_KEY = "sublicense_consent";
export const isSublicenseNoticeTemplate = (templateKey: string): boolean =>
  templateKey === SUBLICENSE_NOTICE_KEY || templateKey === SUBLICENSE_CONSENT_KEY;
/** 相手の署名が要る（承諾書）。送るときの既定を CloudSign にする。 */
export const prefersSignature = (templateKey: string): boolean => templateKey === SUBLICENSE_CONSENT_KEY;

/** 取引モデル（OUT 条件の利用区分から）。 */
export const SLN_MODELS = ["再許諾", "自社製造・他社販売（OEM）"] as const;
export const slnModelOf = (usageType: unknown): (typeof SLN_MODELS)[number] =>
  usageType === "oem" ? "自社製造・他社販売（OEM）" : "再許諾";

export const SUBLICENSE_NOTICE_VARIABLES: TemplateVariable[] = [
  { name: "書類番号", label: "書類番号", group: "I. 基本情報", dbField: "auto.docNumber", noGuess: true },
  { name: "日付", label: "日付", type: "date", group: "I. 基本情報", dbField: "auto.today", noGuess: true },
  { name: "対象契約", label: "対象契約（基本契約・個別利用許諾条件書）", group: "I. 基本情報", noGuess: true,
    helpText: "作品の画面から作ると、作者の条件の契約（基本契約 / 条件書）が入ります" },
  { name: "対象契約番号", label: "対象契約の番号", group: "I. 基本情報", noGuess: true },
  { name: "対象製品", label: "対象製品・対象著作物", group: "I. 基本情報", noGuess: true },
  { name: "回答期限", label: "ご回答の期限（承諾書）", type: "date", group: "I. 基本情報", noGuess: true,
    helpText: "空なら期限を書きません" },

  { name: "許諾者名称", label: "許諾者 名称", group: "II. 許諾者（宛先）", required: true, from: "condition.counterparty.name" },
  { name: "許諾者住所", label: "許諾者 住所", type: "textarea", group: "II. 許諾者（宛先）", from: "condition.counterparty.address" },
  { name: "許諾者代表者名", label: "許諾者 代表者名", group: "II. 許諾者（宛先）", dbField: "vendor.vendor_rep_line", noGuess: true,
    helpText: "法人の代表者の肩書と氏名。個人は空のまま" },

  { name: "被許諾者名称", label: "当社 名称", group: "III. 当社", required: true, from: "company.name" },
  { name: "被許諾者住所", label: "当社 住所", type: "textarea", group: "III. 当社", from: "company.address" },
  { name: "被許諾者代表者名", label: "当社 代表者名", group: "III. 当社", from: "company.rep" },
  { name: "被許諾者連絡先", label: "当社 担当（連絡先）", type: "contact", group: "III. 当社", dbField: "staff.contact_line", noGuess: true },

  { name: "取引モデル", label: "取引モデル", type: "select", options: [...SLN_MODELS], group: "IV. 相手先", noGuess: true, required: true },
  { name: "相手先名称", label: "相手先（再許諾先・販売者）名称", group: "IV. 相手先", noGuess: true, required: true },
  { name: "相手先住所", label: "相手先 住所・所在国", type: "textarea", group: "IV. 相手先", noGuess: true },
  { name: "販売名義", label: "販売名義・ブランド（他社販売）", group: "IV. 相手先", noGuess: true,
    helpText: "相手先の名義・商標で売るときの名義。他社販売のときだけ出ます" },
  { name: "許諾地域", label: "地域", group: "IV. 相手先", noGuess: true },
  { name: "許諾言語", label: "言語", group: "IV. 相手先", noGuess: true },
  { name: "料率", label: "料率（当社が許諾者に払う。%）", group: "IV. 相手先", noGuess: true },
  { name: "開始日", label: "開始日（予定）", type: "date", group: "IV. 相手先", noGuess: true },
  { name: "内容", label: "内容（製品・版・数量の見込みなど）", type: "textarea", group: "IV. 相手先", noGuess: true },
  { name: "備考", label: "備考", type: "textarea", group: "IV. 相手先", noGuess: true }
];

/** 回答期限は承諾書だけ（通知書のフォームには出さない）。 */
export const sublicenseNoticeVariables = (templateKey: string): TemplateVariable[] =>
  templateKey === SUBLICENSE_CONSENT_KEY ? SUBLICENSE_NOTICE_VARIABLES : SUBLICENSE_NOTICE_VARIABLES.filter((v) => v.name !== "回答期限");

type Data = Record<string, any>;
const text = (v: unknown): string => (v == null ? "" : String(v).trim());

/** 本文に渡す値。項目（bound）→ 手入力（manual）→ 文脈。 */
export function sublicenseNoticePatch(templateKey: string, context: Data, manual: Data = {}): Data {
  const pick = (...keys: string[]): string => {
    for (const key of keys) {
      const value = manual[key] ?? context[key];
      if (value != null && String(value).trim() !== "") return String(value).trim();
    }
    return "";
  };
  const counterparty = context.condition?.counterparty ?? {};
  const isConsent = templateKey === SUBLICENSE_CONSENT_KEY;
  const model = pick("取引モデル") || slnModelOf(context.condition?.usageType);
  const isOem = model.includes("他社販売");
  const subject = isOem ? "他社販売（OEM）" : "再許諾";
  const rate = pick("料率").replace(/[%％\s]/g, "");
  return {
    isConsent, isOem,
    docTitle: isConsent ? `${subject}承諾書` : `${subject}に関する通知書`,
    subject,
    partnerLabel: isOem ? "販売者" : "再許諾先",
    docNo: pick("書類番号") || text(context.document?.number),
    docDate: pick("日付") || text(context.document?.issuedOn),
    contractTitle: pick("対象契約"),
    contractNo: pick("対象契約番号"),
    productName: pick("対象製品") || text(context.condition?.work?.title),
    replyBy: isConsent ? pick("回答期限") : "",
    licensorName: pick("許諾者名称") || text(counterparty.name),
    licensorHonorific: text(counterparty.kind) === "individual" ? "様" : "御中",
    licensorAddress: pick("許諾者住所") || text(counterparty.address),
    licensorRep: text(counterparty.kind) === "individual" ? "" : pick("許諾者代表者名"),
    licenseeName: pick("被許諾者名称") || text(context.company?.name),
    licenseeAddress: pick("被許諾者住所") || text(context.company?.address),
    licenseeRep: pick("被許諾者代表者名") || text(context.company?.rep),
    licenseeContact: pick("被許諾者連絡先"),
    model,
    partnerName: pick("相手先名称"),
    partnerAddress: pick("相手先住所"),
    brand: isOem ? pick("販売名義") : "",
    region: pick("許諾地域"),
    language: pick("許諾言語"),
    rateText: rate ? `${rate}%` : "",
    startOn: pick("開始日"),
    detail: pick("内容"),
    remarks: pick("備考")
  };
}

/** 決定の前に見せる。 */
export function sublicenseNoticeWarnings(templateKey: string, context: Data, manual: Data = {}): Warning[] {
  const v = sublicenseNoticePatch(templateKey, context, manual);
  const out: string[] = [];
  if (!v.partnerName) out.push(`${v.partnerLabel}の名称が空です`);
  if (!v.contractTitle && !v.contractNo) out.push("対象契約（基本契約・個別利用許諾条件書）が空です。作者の条件に決定済みの条件書があるか確かめてください");
  if (!v.region && !v.language) out.push("地域・言語が空です");
  return out.map((message) => ({ kind: "other" as const, message }));
}

/** 下書きを作る入口（DocumentIssueService.createDraft）。テストで差し替えられるよう型だけ持つ。 */
export interface DraftMaker {
  createDraft(input: { templateKey: string; conditionIds: number[]; manualInputs: Record<string, unknown> }, actor: string): Promise<{ id: number }>;
}

/**
 * 作者の条件（IN）と相手先の条件（OUT）から下書きを作る。事前承諾が「不要」なら通知書、それ以外は承諾書。
 * 欄は下書きに入れる（人が直せる）。
 */
export async function draftSublicenseNotice(
  q: Queryable, maker: DraftMaker,
  input: { inConditionId: number; outConditionId: number | null; kind?: "notice" | "consent" | null }, actor: string
): Promise<{ id: number; templateKey: string }> {
  let manualInputs: Record<string, unknown>;
  let templateKey: string;
  try {
    const inRow = (await q.query(
      `SELECT c.id, c.direction, c.kind, c.usage_type, c.sublicense_consent, c.work_id, w.title AS work_title,
              p.name AS party_name
         FROM conditions c LEFT JOIN works w ON w.id = c.work_id LEFT JOIN parties p ON p.id = c.counterparty_id
        WHERE c.id = $1`, [input.inConditionId])).rows[0] as Data | undefined;
    if (!inRow) throw new DomainError("NOT_FOUND", `条件 ${input.inConditionId} が見つかりません`);
    if (inRow.direction !== "in" || inRow.kind !== "license") {
      throw new DomainError("VALIDATION", "宛先は作者の利用許諾の条件（IN）を選んでください");
    }
    const outRow = input.outConditionId ? (await q.query(
      `SELECT c.id, c.direction, c.usage_type, c.rate_ppm, to_char(c.term_start, 'YYYY-MM-DD') AS term_start,
              p.name AS partner_name, p.address AS partner_address,
              (SELECT string_agg(sc.label, '・' ORDER BY sc.sort_order, sc.label) FROM condition_scopes sc
                WHERE sc.condition_id = c.id AND sc.scope_type = 'region') AS regions,
              (SELECT string_agg(sc.label, '・' ORDER BY sc.sort_order, sc.label) FROM condition_scopes sc
                WHERE sc.condition_id = c.id AND sc.scope_type = 'language') AS languages
         FROM conditions c
         LEFT JOIN parties p ON p.id = c.counterparty_id
        WHERE c.id = $1`, [input.outConditionId])).rows[0] as Data | undefined : undefined;
    if (input.outConditionId && !outRow) throw new DomainError("NOT_FOUND", `条件 ${input.outConditionId} が見つかりません`);
    const inRate = (await q.query("SELECT rate_ppm FROM conditions WHERE id = $1", [input.inConditionId])).rows[0] as Data | undefined;
    const usage = str(outRow?.usage_type) ?? str(inRow.usage_type);
    const consent = input.kind ? input.kind === "consent" : inRow.sublicense_consent !== "covered";
    templateKey = consent ? SUBLICENSE_CONSENT_KEY : SUBLICENSE_NOTICE_KEY;
    const ref = await inContractRef(q, input.inConditionId);
    const ratePpm = inRate?.rate_ppm;
    manualInputs = {
      取引モデル: slnModelOf(usage),
      対象製品: str(inRow.work_title) ?? "",
      対象契約: ref.title,
      対象契約番号: ref.number,
      相手先名称: str(outRow?.partner_name) ?? "",
      相手先住所: str(outRow?.partner_address) ?? "",
      許諾地域: str(outRow?.regions) ?? "",
      許諾言語: str(outRow?.languages) ?? "",
      料率: ratePpm === null || ratePpm === undefined ? "" : String(ppmToPct(Number(ratePpm))),
      開始日: dateStr(outRow?.term_start) ?? "",
      _sublicenseOutConditionId: input.outConditionId ?? null
    };
  } catch (error) { throw translate(error); }
  const made = await maker.createDraft({ templateKey, conditionIds: [input.inConditionId], manualInputs }, actor);
  return { id: made.id, templateKey };
}
