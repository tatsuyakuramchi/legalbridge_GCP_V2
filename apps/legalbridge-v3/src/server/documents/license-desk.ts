import type { Queryable } from "../core/db.js";
import { DomainError } from "../core/errors.js";
import { termHistory, type TermEvent } from "../agreements/term-history.js";

/**
 * ライセンス契約の「変更・終了の書面」を、契約から起こす（作成ツール（GAS。gas/license）の起票と同じことを、アプリの中で行う）。
 *
 * 事業部は GAS のフォームで起票する。法務はアプリの契約の画面から、同じ「やりたいこと」で書面の下書きを作れる。
 * 対象の契約・相手先・いまの満了日・条件（料率・事前承諾）はアプリの台帳から入るので、番号や件名を打たない。
 *
 *   期間を延ばす・条件を変える・再許諾先／OEM先を足す … 変更合意書（license_amendment。選んだものが章になる。1 通にまとめられる）
 *   相手先を足すだけで、通知書を選んだとき           … 再許諾・他社販売（OEM）通知書（sublicense_notice）
 *   満了で終える（自動更新の契約だけ）               … 契約不更新通知書（license_nonrenewal_notice）
 *   途中で終える                                     … 解除合意書（license_termination）
 * 新しい許諾（個別条件書）は、契約の画面の「条件明細を登録」から（条件が先、紙が後。individual_license_terms_v5）。
 *
 * 作るのは下書きだけ。契約の期間・条件明細・解除は、決定のあと契約の画面で記録する（286 のひな形と同じ決まり）。
 * どの書面にするか・欄に何を入れるかは planLicenseDoc（純粋な関数）。台帳から読むのは LicenseDeskService.detail。
 */

export type DeskAction = "extend" | "amend" | "partner";
export interface DeskCondition {
  id: number; conditionNo: string | null; name: string; workTitle: string | null; usageType: string | null;
  ratePct: number | null; mgAmount: number | null; agAmount: number | null;
  /** 事前の承諾が要る（空は要）。 */
  consentRequired: boolean; sublicensable: boolean | null;
}
export interface DeskDetail {
  agreement: { id: number; agreementNo: string | null; title: string; kind: string; status: string; autoRenewal: boolean; currentEnd: string | null };
  party: { id: number; name: string; address: string | null; individual: boolean };
  conditions: DeskCondition[];
}
export interface DeskInput {
  agreementId: number;
  /** 変更合意書に載せること。end を選んだときは空。 */
  actions: DeskAction[];
  end?: "decline" | "terminate" | null;
  /** 相手先を足すだけのとき、変更合意書（amend）か通知書（notice）か。空なら事前承諾で決める。 */
  partnerDoc?: "amend" | "notice" | null;
  newEnd?: string | null;
  changes?: Array<{ conditionId: number; ratePct?: number | null; mgAmount?: number | null; agAmount?: number | null; effectiveFrom?: string | null }>;
  partner?: { baseConditionId: number; name: string; address?: string | null; brand?: string | null; regions?: string | null;
              languages?: string | null; ratePct?: number | null; startOn?: string | null } | null;
  noticeDate?: string | null;
  terminationDate?: string | null; sellOffMonths?: number | null; settlement?: string | null;
}
export interface DeskPlan { templateKey: string; label: string; manualInputs: Record<string, unknown>; conditionIds: number[] }

const yen = (n: number) => `${n.toLocaleString("ja-JP")} 円`;
const bad = (message: string) => new DomainError("VALIDATION", message);
const isPartnerUsage = (u: string | null) => u === "sublicense" || u === "oem";

export function planLicenseDoc(input: DeskInput, d: DeskDetail): DeskPlan {
  const a = d.agreement;
  if (a.status === "terminated") throw bad(`${a.agreementNo ?? "この契約"} は解除済みです`);
  const common = {
    TARGET_AGREEMENT_NO: a.agreementNo ?? "", TARGET_AGREEMENT_TITLE: a.title, CURRENT_END_DATE: a.currentEnd ?? "",
    LICENSOR_NAME: d.party.name, LICENSOR_ADDRESS: d.party.address ?? ""
  };
  const all = d.conditions.map((c) => c.id);

  if (input.end === "decline") {
    if (!a.autoRenewal) throw bad("この契約は自動更新ではないので、満了日で終わります（不更新の通知は要りません）");
    return { templateKey: "license_nonrenewal_notice", label: "契約不更新通知書", conditionIds: all,
             manualInputs: { ...common, LICENSOR_HONORIFIC: d.party.individual ? "様" : "御中", ...(input.noticeDate ? { NOTICE_DATE: input.noticeDate } : {}) } };
  }
  if (input.end === "terminate") {
    if (!input.terminationDate) throw bad("解除日を入れてください");
    const months = Number(input.sellOffMonths ?? 0);
    return { templateKey: "license_termination", label: "解除合意書", conditionIds: all,
             manualInputs: { ...common, TERMINATION_DATE: input.terminationDate, SELL_OFF_PERIOD: months > 0 ? `${months}か月` : "なし",
                             SETTLEMENT_TERMS: (input.settlement ?? "").trim() || "原契約の定めによる。" } };
  }

  const actions = [...new Set(input.actions)];
  if (!actions.length) throw bad("やりたいことを選んでください");
  const manual: Record<string, unknown> = { ...common };
  const used = new Set<number>();

  if (actions.includes("extend")) {
    if (!input.newEnd) throw bad("新しい終了日を入れてください");
    if (a.currentEnd && input.newEnd <= a.currentEnd) throw bad(`新しい終了日（${input.newEnd}）が、いまの満了日（${a.currentEnd}）より後ではありません`);
    manual.NEW_END_DATE = input.newEnd;
    manual.IS_RENEWAL = a.autoRenewal;
    all.forEach((id) => used.add(id));
  }
  if (actions.includes("amend")) {
    const lines = (input.changes ?? []).flatMap((ch) => {
      const c = d.conditions.find((x) => x.id === ch.conditionId);
      if (!c) throw bad(`条件 ${ch.conditionId} が、この契約にありません`);
      const parts = [
        ch.ratePct != null && ch.ratePct !== c.ratePct ? `料率 ${c.ratePct ?? "—"}% → ${ch.ratePct}%` : "",
        ch.mgAmount != null && ch.mgAmount !== c.mgAmount ? `最低保証 ${c.mgAmount != null ? yen(c.mgAmount) : "なし"} → ${yen(ch.mgAmount)}` : "",
        ch.agAmount != null && ch.agAmount !== c.agAmount ? `前払保証 ${c.agAmount != null ? yen(c.agAmount) : "なし"} → ${yen(ch.agAmount)}` : ""
      ].filter(Boolean);
      if (!parts.length) return [];
      used.add(c.id);
      return [`${c.conditionNo ?? `#${c.id}`}（${c.name}）：${parts.join("、")}${ch.effectiveFrom ? `（${ch.effectiveFrom} から適用）` : ""}`];
    });
    if (!lines.length) throw bad("変える条件を 1 つ以上入れてください（料率・最低保証・前払保証のどれかを、いまと違う値に）");
    manual.CHANGE_DETAILS = lines.join("\n");
  }
  if (actions.includes("partner")) {
    const p = input.partner;
    const base = p ? d.conditions.find((c) => c.id === p.baseConditionId) : undefined;
    if (!p || !base) throw bad("対象の条件を選んでください（この契約に、再許諾／OEM の条件がありません）");
    if (!isPartnerUsage(base.usageType)) throw bad(`条件 ${base.conditionNo ?? base.id} は、再許諾／OEM の条件ではありません`);
    const oem = base.usageType === "oem";
    if (!oem && base.sublicensable === false) throw bad(`条件 ${base.conditionNo ?? base.id} は再許諾できません`);
    const name = (p.name ?? "").trim();
    if (!name) throw bad("追加する相手先を入れてください");
    const rate = p.ratePct != null ? `${p.ratePct}%` : base.ratePct != null ? `${base.ratePct}%（対象の条件のとおり）` : "対象の条件に定める料率のとおり";
    used.add(base.id);
    // 相手先を足すだけで通知書：通知でよい条件はそれが既定。承諾が要る条件でも、法務が選べば通知書にできる。
    const doc = actions.length > 1 ? "amend" : (input.partnerDoc ?? (base.consentRequired ? "amend" : "notice"));
    if (doc === "notice") {
      return { templateKey: "sublicense_notice", label: oem ? "他社販売（OEM）通知書" : "再許諾通知書", conditionIds: [base.id],
               manualInputs: { 対象契約: a.title, 対象契約番号: a.agreementNo ?? "", 対象製品: base.workTitle ?? "",
                               取引モデル: oem ? "自社製造・他社販売（OEM）" : "再許諾", 相手先名称: name, 相手先住所: p.address ?? "",
                               販売名義: oem ? (p.brand ?? "").trim() || name : "", 許諾地域: p.regions ?? "", 許諾言語: p.languages ?? "",
                               料率: p.ratePct != null ? String(p.ratePct) : base.ratePct != null ? String(base.ratePct) : "", 開始日: p.startOn ?? "" } };
    }
    Object.assign(manual, {
      PARTNER_NAME: name, PARTNER_ADDRESS: p.address ?? "", PARTNER_KIND: oem ? "販売者（他社販売（OEM））" : "再許諾先",
      PARTNER_MODEL: oem ? "他社販売（OEM）" : "再許諾", PARTNER_CONDITION_NAME: base.name, PARTNER_CONDITION_NO: base.conditionNo ?? "",
      PARTNER_BRAND: oem ? (p.brand ?? "").trim() : "", PARTNER_REGIONS: p.regions ?? "", PARTNER_LANGUAGES: p.languages ?? "",
      PARTNER_RATE: rate, PARTNER_START: p.startOn || "別途定める日",
      PARTNER_LIST: oem ? "販売者の一覧（別紙に定めがあるときは当該別紙）" : "再許諾先の一覧（別紙3があるときは別紙3）"
    });
  }
  return { templateKey: "license_amendment", label: "変更合意書", manualInputs: manual, conditionIds: [...used] };
}

type Row = Record<string, any>;
const ds = (v: unknown): string | null => (v instanceof Date ? v.toISOString().slice(0, 10) : v ? String(v).slice(0, 10) : null);

export class LicenseDeskService {
  constructor(private readonly database: Queryable,
              private readonly issues: { createDraft(input: { templateKey: string; conditionIds: number[]; agreementId?: number | null; manualInputs?: Record<string, unknown> }, actor: string): Promise<{ id: number }> },
              private readonly today: () => string = () => new Date().toISOString().slice(0, 10)) {}

  /** 対象の契約と、その下のライセンスの条件（基本契約なら、その下の個別契約の条件も）。 */
  async detail(agreementId: number): Promise<DeskDetail> {
    const a = (await this.database.query(
      `SELECT a.id, a.agreement_no, a.title, a.kind, a.status, a.direction, a.executed_on, a.effective_on, a.expires_on, a.auto_renewal, a.renewal_months,
              a.renewal_stopped_on, a.terminated_on, p.id AS party_id, p.name AS party_name, p.address AS party_address, p.kind AS party_kind
         FROM agreements a JOIN parties p ON p.id = a.counterparty_id WHERE a.id = $1`, [agreementId])).rows[0] as Row | undefined;
    if (!a) throw new DomainError("NOT_FOUND", `契約 ${agreementId} が見つかりません`);
    if (!["master", "standalone", "supplement"].includes(String(a.kind))) throw bad("契約（基本契約・個別契約・単体契約）を選んでください");
    // 書面は「相手先が許諾者、当社が許諾を受ける側」で組む。当社が出す側（OUT。販売先・許諾先）の契約からは作らない。
    if (a.direction === "out") throw bad("この契約は当社が出す側（OUT）です。変更・終了の書面は、許諾を受ける側（IN）の契約から作ります");
    const events = ((await this.database.query(
      "SELECT kind, on_date, new_end FROM term_events WHERE target_type = 'agreement' AND target_id = $1", [agreementId])).rows as Row[])
      .map((e): TermEvent => ({ kind: e.kind, onDate: ds(e.on_date) ?? "", newEnd: ds(e.new_end) }));
    const currentEnd = termHistory({ termStart: ds(a.effective_on) ?? ds(a.executed_on), termEnd: ds(a.expires_on), autoRenew: a.auto_renewal === true,
      renewMonths: a.renewal_months === null || a.renewal_months === undefined ? null : Number(a.renewal_months),
      renewStoppedOn: ds(a.renewal_stopped_on), terminatedOn: ds(a.terminated_on), events }, this.today()).currentEnd ?? null;
    const conditions = ((await this.database.query(
      `SELECT c.id, c.condition_no, c.name, w.title AS work_title, c.usage_type, c.rate_ppm, c.mg_amount, c.ag_amount, c.sublicense_consent, c.sublicensable
         FROM conditions c LEFT JOIN agreements ca ON ca.id = c.agreement_id LEFT JOIN works w ON w.id = c.work_id
        WHERE c.kind = 'license' AND c.direction = 'in' AND c.status IN ('active', 'scheduled')
          AND (c.agreement_id = $1 OR (ca.parent_id = $1 AND ca.kind IN ('supplement', 'standalone')))
        ORDER BY c.id`, [agreementId])).rows as Row[]).map((c): DeskCondition => ({
      id: Number(c.id), conditionNo: c.condition_no ?? null, name: String(c.name ?? ""), workTitle: c.work_title ?? null, usageType: c.usage_type ?? null,
      ratePct: c.rate_ppm === null || c.rate_ppm === undefined ? null : Number(c.rate_ppm) / 10000,
      mgAmount: c.mg_amount === null || c.mg_amount === undefined ? null : Number(c.mg_amount),
      agAmount: c.ag_amount === null || c.ag_amount === undefined ? null : Number(c.ag_amount),
      consentRequired: c.sublicense_consent !== "covered", sublicensable: c.sublicensable ?? null }));
    return {
      agreement: { id: Number(a.id), agreementNo: a.agreement_no ?? null, title: String(a.title ?? ""), kind: String(a.kind), status: String(a.status),
                   autoRenewal: a.auto_renewal === true, currentEnd },
      party: { id: Number(a.party_id), name: String(a.party_name ?? ""), address: a.party_address ?? null, individual: a.party_kind === "individual" },
      conditions
    };
  }

  /** 下書きを作る。返すのは文書の id と、どの書面になったか。 */
  async create(input: DeskInput, actor: string): Promise<{ id: number; templateKey: string; label: string }> {
    const plan = planLicenseDoc(input, await this.detail(input.agreementId));
    const made = await this.issues.createDraft({ templateKey: plan.templateKey, conditionIds: plan.conditionIds, agreementId: input.agreementId,
                                                 manualInputs: plan.manualInputs }, actor);
    return { id: made.id, templateKey: plan.templateKey, label: plan.label };
  }
}
