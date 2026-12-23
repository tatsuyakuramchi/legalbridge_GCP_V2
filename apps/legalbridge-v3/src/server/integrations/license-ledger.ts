import { inTransaction, type Queryable, type Transactable } from "../core/db.js";
import { translate } from "../core/errors.js";
import { recordAudit } from "../core/audit.js";
import { createWorkWithin } from "../works/write-service.js";
import { noteAgreementChange } from "../agreements/versions.js";
import { validateConditionInput, type ConditionInput, type EconomicsPatch } from "../conditions/write-service.js";
import { conditionNameFor } from "../conditions/naming.js";
import { spreadsheetIdOf, type SheetValuesReader } from "./google-sheets.js";
import { ymd } from "./sale-ledger.js";
import type { SettlementCycle } from "../conditions/settlement-mode.js";

/**
 * ライセンス契約（ボードゲーム）の作成ツール（GAS）の台帳を、アプリの契約・条件の台帳に取り込む。
 *
 * 起票・採番・書面の作成・クラウドサインへの送信は GAS（事業部が起票する）。アプリは台帳を読むだけ。
 * 台帳は 2 枚：
 *   「台帳」… 1 行が書面 1 通（書類番号で 1 行）
 *   「条件」… 書類番号ごとの条件の行（個別条件書の条件明細、条件変更の変更後）
 * 書面の種類と、締結済（通知書は通知済）になったときにアプリへ入れるもの：
 *   個別条件書            … 契約（個別契約。基本契約の下。無ければ単体）と条件明細を登録
 *   延長合意・更新確認    … 元の契約と条件に「更新」（新しい終了日）を記録
 *   条件変更              … 条件明細を改訂（前の版は残る）。新しい終了日があれば更新も記録
 *   不更新通知            … 元の契約の自動更新を止める
 *   （条件変更＝変更合意書は、期間の延長・条件の変更・再許諾先／OEM先の追加を 1 通にまとめられる）
 *   解除合意              … 元の契約を解除にし、条件の終了日を解除日に合わせる
 *   再許諾先・OEM先の追加 … 通知書／承諾書を契約の下の文書として記録（料率が違えば、その相手先だけの条件を足す）
 *
 * 書類番号で契約（agreements.agreement_no）に 1 件ずつ当てる。GAS から来たもの（source_system）だけ触る。
 * 締結済になる前は器だけ（下書き・交渉中）を置き、中身（条件・更新・解除）は締結済になったときに 1 回だけ入れる。
 * 締結済のあとに台帳が変わっても入れ直さない（計算書を出した条件を守る。直すときはアプリで）。
 * 相手先・契約・作品は、アプリが書き出した一覧（integrations/gas-directory.ts）の ID で当てる。
 */

export const LICENSE_LEDGER_KEY = "license_ledger";
export const LICENSE_SOURCE = "gas_license_ledger";

/** 標準の範囲。範囲内なら GAS が法務の確認なしで送る。範囲外・独占・解除・条件変更は法務が確認する。 */
export interface LicenseStandard {
  rateMinPct: number; rateMaxPct: number; mgMax: number; agMax: number; termMaxYears: number;
  allowExclusive: boolean; reviewTermination: boolean; reviewAmendment: boolean;
}
export interface LicenseLedgerSettings { enabled: boolean; spreadsheetId: string; standard: LicenseStandard }
export const DEFAULT_LICENSE_LEDGER: LicenseLedgerSettings = {
  enabled: false, spreadsheetId: "",
  standard: { rateMinPct: 3, rateMaxPct: 10, mgMax: 0, agMax: 500000, termMaxYears: 5,
              allowExclusive: false, reviewTermination: true, reviewAmendment: true }
};

export function parseLicenseLedgerSettings(input: unknown): { value: LicenseLedgerSettings; errors: string[] } {
  const src = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const sheet = spreadsheetIdOf(src.spreadsheetId);
  const errors: string[] = sheet.error ? [sheet.error] : [];
  const enabled = typeof src.enabled === "boolean" ? src.enabled : DEFAULT_LICENSE_LEDGER.enabled;
  if (enabled && !sheet.id) errors.push("取り込むならスプレッドシートの ID（または URL）を入れてください");
  const st = (src.standard && typeof src.standard === "object" ? src.standard : {}) as Record<string, unknown>;
  const D = DEFAULT_LICENSE_LEDGER.standard;
  const n = (key: keyof LicenseStandard, label: string, max: number) => {
    const raw = st[key];
    if (raw === undefined || raw === null || raw === "") return D[key] as number;
    const v = Number(raw);
    if (!Number.isFinite(v) || v < 0 || v > max) { errors.push(`${label}が読めません（${String(raw)}）`); return D[key] as number; }
    return v;
  };
  const b = (key: keyof LicenseStandard) => (typeof st[key] === "boolean" ? st[key] as boolean : D[key] as boolean);
  const standard: LicenseStandard = {
    rateMinPct: n("rateMinPct", "料率の下限", 100), rateMaxPct: n("rateMaxPct", "料率の上限", 100),
    mgMax: n("mgMax", "最低保証の上限", 1e12), agMax: n("agMax", "前払保証の上限", 1e12), termMaxYears: n("termMaxYears", "期間の上限", 99),
    allowExclusive: b("allowExclusive"), reviewTermination: b("reviewTermination"), reviewAmendment: b("reviewAmendment")
  };
  if (standard.rateMinPct > standard.rateMaxPct) errors.push("料率の下限が上限を超えています");
  return { value: { enabled, spreadsheetId: sheet.id, standard }, errors };
}

/** 一覧のスプレッドシートに書き出す形（GAS が読む。integrations/gas-directory.ts の「書き出し情報」）。 */
export function standardRows(s: LicenseStandard): unknown[][] {
  return [["ライセンス：料率の下限（%）", s.rateMinPct], ["ライセンス：料率の上限（%）", s.rateMaxPct],
          ["ライセンス：最低保証の上限（円）", s.mgMax], ["ライセンス：前払保証の上限（円）", s.agMax],
          ["ライセンス：期間の上限（年）", s.termMaxYears], ["ライセンス：独占を範囲内にする", s.allowExclusive ? "はい" : "いいえ"],
          ["ライセンス：解除合意は法務が確認", s.reviewTermination ? "はい" : "いいえ"],
          ["ライセンス：条件変更は法務が確認", s.reviewAmendment ? "はい" : "いいえ"]];
}

// ---------------------------------------------------------------------------
// 台帳を読む
// ---------------------------------------------------------------------------

export const LEDGER_SHEET = "台帳";
export const CONDITION_SHEET = "条件";

/** 見出し（GAS の Config.gs の LEDGER_COLS・CONDITION_COLS と同じ。docs/v3-license-ledger.md）。 */
export const LEDGER_HEADER = ["書類番号", "種類", "作成日時", "作成者", "状態", "取引先ID", "相手方の名称", "相手方のメール", "対象の契約番号",
  "向き", "件名", "締結日", "開始日", "終了日", "自動更新", "更新の単位（か月）", "更新拒絶の通知期限（か月前）", "新しい終了日", "不更新の通知日",
  "解除日", "在庫販売期間（か月）", "清算の内容", "取引モデル", "対象の条件番号", "追加する相手先の取引先ID", "追加する相手先の名称",
  "追加する相手先の住所", "販売名義", "許諾地域", "許諾言語", "追加する相手先の料率（%）", "追加の開始日", "範囲の判定", "判定の理由",
  "承認ルート", "GoogleドキュメントURL", "PDF URL", "クラウドサイン書類ID", "送信依頼日時", "送信依頼者", "メモ（差戻し理由など）", "入力内容（JSON）"] as const;
export const CONDITION_HEADER = ["書類番号", "行", "条件番号", "作品ID", "作品", "名称", "利用区分", "独占", "再許諾", "事前承諾", "算定方式",
  "料率（%）", "単価（円）", "定額（円）", "最低保証（円）", "前払保証（円）", "計算の基礎", "地域", "言語", "開始日", "終了日", "報告の周期",
  "支払条件", "適用開始日", "備考"] as const;

export type LedgerKind = "terms" | "extend" | "amend" | "decline" | "terminate" | "partner";

const text = (v: unknown) => (v === null || v === undefined ? "" : String(v).normalize("NFKC").trim());
const numberOf = (v: unknown): number | null => {
  const t = text(v).replace(/[,，円%\s]/g, "");
  if (!t || /^[（(]?空欄[）)]?$/.test(t) || t === "―" || t === "-") return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : NaN;
};
const idOf = (v: unknown) => { const n = numberOf(v); return n !== null && Number.isInteger(n) && n > 0 ? n : null; };

/** 書面の種類。読めなければ null。 */
export function kindOf(s: string): { kind: LedgerKind; consent?: boolean; oem?: boolean } | null {
  const t = text(s);
  if (/再許諾|サブライセンス|OEM|他社販売/i.test(t)) return { kind: "partner", consent: /承諾|同意/.test(t), oem: /OEM|他社販売/i.test(t) };
  if (/解除|解約/.test(t)) return { kind: "terminate" };
  if (/不更新|更新拒絶|更新しない/.test(t)) return { kind: "decline" };
  if (/条件変更|変更合意|変更覚書/.test(t)) return { kind: "amend" };
  if (/延長|更新/.test(t)) return { kind: "extend" };
  if (/条件書|個別/.test(t)) return { kind: "terms" };
  return null;
}

/** 台帳の状態 → 契約の状態。取消・却下は取り込まない（null）。通知書は「通知済」で完了。 */
export function ledgerStatusOf(s: string): "draft" | "negotiating" | "executed" | null {
  if (/締結済|通知済|完了/.test(s)) return "executed";
  if (/取消|却下/.test(s)) return null;
  if (/承認待ち|法務確認|送信依頼中|送信済|先方確認/.test(s)) return "negotiating";
  return "draft";
}

export interface ConditionLine {
  rowNumber: number; conditionNo: string; workId: number | null; workTitle: string; name: string; usage: string;
  /** 新しい作品（作品ID が「新規」で、作品に名前がある）。締結済になったときに作品を登録して条件を付ける。 */
  newWork: boolean;
  exclusive: boolean | null; sublicensable: boolean | null; consentRequired: boolean | null; pricing: string;
  ratePct: number | null; unitAmount: number | null; flatAmount: number | null; mgAmount: number | null; agAmount: number | null;
  royaltyBase: string; regions: string[]; languages: string[]; termStart: string | null; termEnd: string | null;
  cycle: string; paymentTerms: string; effectiveFrom: string | null; remarks: string; errors: string[];
}
export interface LicenseLedgerRow {
  rowNumber: number; docNo: string; kindText: string; status: string; partyId: number | null; partyName: string; partyEmail: string;
  targetNo: string; direction: "in" | "out"; title: string; executedOn: string | null; startOn: string | null; endOn: string | null;
  autoRenewal: boolean; renewalMonths: number | null; renewalNoticeMonths: number | null; newEnd: string | null; declinedOn: string | null;
  terminatedOn: string | null; selloffMonths: number | null; settlement: string; model: string; baseConditionNo: string;
  partnerId: number | null; partnerName: string; partnerAddress: string; brand: string; region: string; language: string;
  partnerRatePct: number | null; partnerStartOn: string | null; verdict: string; docUrl: string; pdfUrl: string;
  conditions: ConditionLine[];
}

const yes = (v: unknown): boolean | null => {
  const t = text(v);
  if (!t) return null;
  if (/^(あり|はい|可|要|独占|true|yes|○|〇)$/i.test(t)) return true;
  if (/^(なし|いいえ|不可|不要|非独占|false|no|×)$/i.test(t)) return false;
  return null;
};
const list = (v: unknown) => text(v).split(/[、,，／\/\n]+/).map((x) => x.trim()).filter((x) => x && !/^(全世界|全言語|制限なし|すべて|全て)$/.test(x));

function table(values: unknown[][], required: readonly string[], sheet: string) {
  const header = (values[0] ?? []).map(text);
  const at = (name: string) => header.indexOf(text(name));
  const missing = required.filter((n) => at(n) < 0);
  if (missing.length) throw new Error(`「${sheet}」の見出しが見つかりません（${missing.join("・")}）。ライセンス契約の作成ツールの台帳か確かめてください`);
  return { cell: (row: unknown[], name: string) => (at(name) >= 0 ? row[at(name)] : ""), body: values.slice(1) };
}

/** 2 枚のシートの値（1 行目が見出し）を行にする。書類番号の無い行は飛ばす。見出しが足りなければ投げる。 */
export function parseLicenseLedger(ledger: unknown[][], conditionSheet: unknown[][]): LicenseLedgerRow[] {
  const L = table(ledger, ["書類番号", "種類", "状態"], LEDGER_SHEET);
  const byDoc = new Map<string, ConditionLine[]>();
  if (conditionSheet.length) {
    const C = table(conditionSheet, ["書類番号"], CONDITION_SHEET);
    C.body.forEach((row, i) => {
      const docNo = text(C.cell(row, "書類番号"));
      if (!docNo) return;
      const errors: string[] = [];
      const amount = (name: string) => {
        const n = numberOf(C.cell(row, name));
        if (Number.isNaN(n)) { errors.push(`${name}が数ではありません`); return null; }
        return n;
      };
      const line: ConditionLine = {
        rowNumber: i + 2, conditionNo: text(C.cell(row, "条件番号")), workId: idOf(C.cell(row, "作品ID")), workTitle: text(C.cell(row, "作品")),
        newWork: NEW_WORK.test(text(C.cell(row, "作品ID"))) && text(C.cell(row, "作品")) !== "",
        name: text(C.cell(row, "名称")), usage: text(C.cell(row, "利用区分")), exclusive: yes(C.cell(row, "独占")),
        sublicensable: yes(C.cell(row, "再許諾")), consentRequired: yes(C.cell(row, "事前承諾")), pricing: text(C.cell(row, "算定方式")),
        ratePct: amount("料率（%）"), unitAmount: amount("単価（円）"), flatAmount: amount("定額（円）"), mgAmount: amount("最低保証（円）"),
        agAmount: amount("前払保証（円）"), royaltyBase: text(C.cell(row, "計算の基礎")), regions: list(C.cell(row, "地域")),
        languages: list(C.cell(row, "言語")), termStart: ymd(C.cell(row, "開始日")), termEnd: ymd(C.cell(row, "終了日")),
        cycle: text(C.cell(row, "報告の周期")), paymentTerms: text(C.cell(row, "支払条件")), effectiveFrom: ymd(C.cell(row, "適用開始日")),
        remarks: text(C.cell(row, "備考")), errors
      };
      if (line.ratePct !== null && (line.ratePct < 0 || line.ratePct > 100)) errors.push("料率は 0〜100% で入れてください");
      byDoc.set(docNo, [...(byDoc.get(docNo) ?? []), line]);
    });
  }
  return L.body.flatMap((row, i) => {
    const docNo = text(L.cell(row, "書類番号"));
    if (!docNo) return [];
    const n = (name: string) => { const v = numberOf(L.cell(row, name)); return v === null || Number.isNaN(v) ? null : v; };
    return [{
      rowNumber: i + 2, docNo, kindText: text(L.cell(row, "種類")), status: text(L.cell(row, "状態")), partyId: idOf(L.cell(row, "取引先ID")),
      partyName: text(L.cell(row, "相手方の名称")), partyEmail: text(L.cell(row, "相手方のメール")).toLowerCase(),
      targetNo: text(L.cell(row, "対象の契約番号")), direction: /OUT|当社が受け取る|許諾する/i.test(text(L.cell(row, "向き"))) ? "out" : "in",
      title: text(L.cell(row, "件名")), executedOn: ymd(L.cell(row, "締結日")), startOn: ymd(L.cell(row, "開始日")), endOn: ymd(L.cell(row, "終了日")),
      autoRenewal: yes(L.cell(row, "自動更新")) === true, renewalMonths: n("更新の単位（か月）"), renewalNoticeMonths: n("更新拒絶の通知期限（か月前）"),
      newEnd: ymd(L.cell(row, "新しい終了日")), declinedOn: ymd(L.cell(row, "不更新の通知日")), terminatedOn: ymd(L.cell(row, "解除日")),
      selloffMonths: n("在庫販売期間（か月）"), settlement: text(L.cell(row, "清算の内容")), model: text(L.cell(row, "取引モデル")),
      baseConditionNo: text(L.cell(row, "対象の条件番号")), partnerId: idOf(L.cell(row, "追加する相手先の取引先ID")),
      partnerName: text(L.cell(row, "追加する相手先の名称")), partnerAddress: text(L.cell(row, "追加する相手先の住所")), brand: text(L.cell(row, "販売名義")),
      region: text(L.cell(row, "許諾地域")), language: text(L.cell(row, "許諾言語")), partnerRatePct: n("追加する相手先の料率（%）"),
      partnerStartOn: ymd(L.cell(row, "追加の開始日")), verdict: text(L.cell(row, "範囲の判定")),
      docUrl: text(L.cell(row, "GoogleドキュメントURL")), pdfUrl: text(L.cell(row, "PDF URL")), conditions: byDoc.get(docNo) ?? []
    } satisfies LicenseLedgerRow];
  });
}

const USAGE = (s: string): "in_house" | "sublicense" | "oem" =>
  (/再許諾|サブライセンス/.test(s) ? "sublicense" : /OEM|他社販売/i.test(s) ? "oem" : "in_house");
const ppm = (pct: number) => Math.round(pct * 10000);
/** 報告の周期 → 決済の型の周期。読めなければ null（備考に残す）。 */
export const cycleOf = (s: string): SettlementCycle | null =>
  (/四半期|3\s*か?月|quarter/i.test(s) ? "quarter" : /半期|半年|6\s*か?月|half/i.test(s) ? "half_year"
    : /毎月|月次|^月$|1\s*か?月|month/i.test(s) ? "month" : /年|year|annual/i.test(s) ? "year" : null);

/** 条件の行 → 条件の登録の入力。足りないものは理由にして返す。 */
export function conditionInputOf(line: ConditionLine, base: { partyId: number; agreementId: number | null; direction: "in" | "out";
                                                                 termStart: string | null; termEnd: string | null }): { input?: ConditionInput; errors: string[] } {
  const errors = [...line.errors];
  if (!line.workId && !line.newWork) errors.push("作品ID がありません（一覧の「作品」から選んでください）");
  const pricing = /定額|一括|買取/.test(line.pricing) ? "fixed" : /単価|数量/.test(line.pricing) ? "unit_rate"
    : /料率|売上|印税/.test(line.pricing) ? "revenue_rate"
    : line.ratePct !== null ? "revenue_rate" : line.unitAmount !== null ? "unit_rate" : line.flatAmount !== null ? "fixed" : "none";
  if (pricing === "revenue_rate" && line.ratePct === null) errors.push("料率がありません");
  if (pricing === "unit_rate" && line.unitAmount === null) errors.push("単価がありません");
  if (pricing === "fixed" && line.flatAmount === null) errors.push("定額がありません");
  if (pricing === "none") errors.push("算定方式が読めません（売上×料率／数量×単価／定額）");
  const termStart = line.termStart ?? base.termStart, termEnd = line.termEnd ?? base.termEnd;
  if (termStart && termEnd && termEnd < termStart) errors.push("終了日が開始日より前です");
  if (errors.length) return { errors };
  const usage = USAGE(line.usage);
  // 報告の周期は決済の型（期間で決まる型＋周期）に入れる。空のままだと計算書の締めが決まらず、条件の点検に残り続ける。
  // 「製造・印刷のたび」は、回数無制限の型（製造・増刷のたびに計算書。画面の「回数無制限：製造ごと」と同じ）。
  const perEvent = /製造|印刷|増刷|都度|イベント/.test(line.cycle);
  const cycle = perEvent ? null : cycleOf(line.cycle);
  // 算定の基礎（フォームの選択肢）：受領額 × 料率 は入金ベース、基準価格・受領価格 × 数量 は製造・部数ベース。
  // 画面の登録（LicenseSetForm）と同じく、再許諾・他社販売の料率の条件にだけ付ける。読めた文字は備考に重ねない。
  const basisKnown = /^(固定額|基準価格\s*×\s*個数\s*×\s*料率)$/.test(line.royaltyBase)
    || /受領額|入金|基準価格|受領価格|製造|部数/.test(line.royaltyBase);
  const priceBasis = pricing === "revenue_rate" && usage !== "in_house"
    ? (/受領額|入金/.test(line.royaltyBase) ? "receipts" as const : /基準価格|受領価格|製造|部数/.test(line.royaltyBase) ? "list" as const : null) : null;
  // 再許諾の目的（フォームは備考に「目的：◯◯」と書く）。条件名に添う。
  const purposeOf = usage === "sublicense" ? /^目的[:：]\s*(.+)$/m.exec(line.remarks) : null;
  const remarks = purposeOf ? line.remarks.replace(purposeOf[0], "").trim() : line.remarks;
  const notes = [line.royaltyBase && !basisKnown && `計算の基礎：${line.royaltyBase}`, line.cycle && !cycle && !perEvent && `報告の周期：${line.cycle}`, remarks].filter(Boolean).join("\n");
  return { errors, input: {
    // 名前が空なら、作品と利用区分から決まりの名前が付く（ConditionWriteService）。
    name: line.name, direction: base.direction, kind: "license", counterpartyId: base.partyId, agreementId: base.agreementId,
    workId: line.workId, exclusivity: line.exclusive === null ? null : line.exclusive ? "exclusive" : "non_exclusive",
    sublicensable: line.sublicensable, sublicenseConsent: line.consentRequired === null ? null : line.consentRequired ? "required" : "covered",
    termStart, termEnd, pricingModel: pricing, ratePpm: pricing === "revenue_rate" ? ppm(line.ratePct!) : null,
    unitAmount: pricing === "unit_rate" ? line.unitAmount : null, flatAmount: pricing === "fixed" ? line.flatAmount : null,
    mgAmount: line.mgAmount, agAmount: line.agAmount, paymentTerms: line.paymentTerms || null, notes: notes || null, usageType: usage,
    ...(priceBasis ? { priceBasis } : {}), ...(purposeOf ? { purpose: purposeOf[1].trim() } : {}),
    ...(cycle ? { settlementMode: "term_bound" as const, settlementCycle: cycle } : {}),
    ...(perEvent ? { settlementMode: "open" as const, statementTiming: "event" as const } : {}),
    scopes: [...line.regions.map((label) => ({ scopeType: "region" as const, label, code: null })),
             ...line.languages.map((label) => ({ scopeType: "language" as const, label, code: null }))]
  } };
}

/** 条件名（空のとき）。作品名と利用区分から、画面で作るときと同じ規則で付ける。 */
const nameOf = (workTitle: string, input: ConditionInput) =>
  conditionNameFor({ workTitle, usageType: input.usageType ?? "in_house", sublicensee: input.sublicensee ?? null, purpose: input.purpose ?? null, sublicenseKind: null })
    || workTitle || "利用許諾";

// ---------------------------------------------------------------------------
// 取り込む
// ---------------------------------------------------------------------------

/** 条件の登録・改訂の口（ConditionWriteService。テストでは差し替える）。 */
export interface ConditionWriter {
  createWithin(client: Queryable, input: ConditionInput, actor: string): Promise<{ id: number; conditionNo: string | null }>;
  updateEconomics(id: number, patch: EconomicsPatch, actor: string, effectiveFrom?: string | null): Promise<unknown>;
}

export interface LicenseLedgerReport {
  ran: boolean;
  reason?: string;
  preview: boolean;
  rows: number;
  created: Array<{ docNo: string; kind: string; party: string; status: string }>;
  updated: Array<{ docNo: string; changes: string[] }>;
  applied: Array<{ docNo: string; what: string[] }>;
  unchanged: number;
  skipped: Array<{ docNo: string; row: number; reason: string }>;
}

type Row = Record<string, any>;
const ds = (v: unknown) => (v instanceof Date ? v.toISOString().slice(0, 10) : v ? String(v).slice(0, 10) : null);
class Skip extends Error {}
/** 「作品ID」の欄のこの文字は、新しい作品（作成ツールのフォームで「新しい作品」を選んだ行）。 */
export const NEW_WORK = /^新規/;
/** 作品名を比べる形（全角半角・大文字小文字・空白をそろえる）。 */
const titleKey = (s: string) => s.normalize("NFKC").replace(/\s+/g, "").toLowerCase();
const KIND_LABEL: Record<LedgerKind, string> = { terms: "個別条件書", extend: "延長・更新", amend: "条件変更", decline: "不更新", terminate: "解除合意", partner: "再許諾先・OEM先の追加" };

export class LicenseLedgerSync {
  constructor(private readonly database: Transactable, private readonly reader: SheetValuesReader,
              private readonly conditions: ConditionWriter, private readonly today: () => string = () => new Date().toISOString().slice(0, 10)) {}

  async run(options: { preview?: boolean; actor?: string } = {}): Promise<LicenseLedgerReport> {
    const preview = Boolean(options.preview);
    const actor = options.actor ?? "job:license-ledger-sync";
    const report: LicenseLedgerReport = { ran: true, preview, rows: 0, created: [], updated: [], applied: [], unchanged: 0, skipped: [] };
    const stored = await this.database.query("SELECT value FROM settings WHERE key = $1", [LICENSE_LEDGER_KEY]);
    const settings = parseLicenseLedgerSettings((stored.rows[0] as Row | undefined)?.value ?? {}).value;
    if (!settings.spreadsheetId) return { ...report, ran: false, reason: "台帳のスプレッドシートが設定されていません（設定の「ライセンス契約の台帳」）" };
    if (!settings.enabled && !preview) return { ...report, ran: false, reason: "取り込みは止めてあります（設定の「ライセンス契約の台帳」）" };
    let rows: LicenseLedgerRow[];
    try {
      const ledger = await this.reader.values(settings.spreadsheetId, LEDGER_SHEET);
      const conds = await this.reader.values(settings.spreadsheetId, CONDITION_SHEET).catch((e: Error) => {
        if (/シート「条件」がありません/.test(e.message)) return [] as unknown[][];
        throw e;
      });
      rows = parseLicenseLedger(ledger, conds);
    } catch (error) { return { ...report, ran: false, reason: (error as Error).message }; }
    report.rows = rows.length;
    for (const r of rows) {
      try { await this.one(r, report, preview, actor); }
      catch (error) {
        report.skipped.push({ docNo: r.docNo, row: r.rowNumber, reason: error instanceof Skip ? error.message : (translate(error) as Error).message });
      }
    }
    return report;
  }

  private async one(r: LicenseLedgerRow, report: LicenseLedgerReport, preview: boolean, actor: string): Promise<void> {
    const kind = kindOf(r.kindText);
    if (!kind) throw new Skip(`種類「${r.kindText}」が読めません`);
    const status = ledgerStatusOf(r.status);
    const existing = (await this.database.query(
      "SELECT id, status, executed_on, source_system, source_url FROM agreements WHERE agreement_no = $1 OR to_jsonb(agreements)->'former_nos' ? $1 ORDER BY (agreement_no = $1) DESC LIMIT 1", [r.docNo])).rows[0] as Row | undefined;
    if (existing && existing.source_system !== LICENSE_SOURCE) throw new Skip("同じ番号の契約がアプリにあります（ライセンスの台帳から来たものではないので触らない）");
    if (!status) throw new Skip(existing ? `台帳では「${r.status}」です。アプリの契約は手で確かめてください` : `台帳で「${r.status}」なので取り込まない`);
    if (existing?.status === "executed" || existing?.status === "terminated") {
      // 締結済のあとは入れ直さない。ファイルのリンクだけ合わせる。
      const url = r.pdfUrl || r.docUrl || null;
      if (status !== "executed") throw new Skip(`アプリでは締結済ですが、台帳は「${r.status}」です。手で確かめてください`);
      if (!url || url === (existing.source_url ?? null)) { report.unchanged += 1; return; }
      if (!preview) await this.database.query("UPDATE agreements SET source_url = $2, updated_at = now() WHERE id = $1", [existing.id, url]);
      report.updated.push({ docNo: r.docNo, changes: ["ファイルのリンク"] });
      return;
    }
    const plan = kind.kind === "terms" ? await this.planTerms(r) : await this.planOnTarget(r, kind);
    const sourceUrl = r.pdfUrl || r.docUrl || null;
    const executing = status === "executed";
    const on = r.executedOn ?? this.today();
    const what = executing ? plan.what : [];

    if (!existing) {
      if (!preview) {
        // 条件の改訂は自分のトランザクションで動く（ConditionWriteService）。先に済ませ、器はそのあとに置く。
        if (executing) await plan.before?.(actor);
        await inTransaction(this.database, async (client) => {
          await noteAgreementChange(client, actor, `ライセンスの台帳（${r.docNo}）`);
          const ins = await client.query(
            `INSERT INTO agreements (agreement_no, title, counterparty_id, direction, status, kind, domain, parent_id, executed_on, effective_on,
                                     expires_on, terminated_on, auto_renewal, renewal_months, renewal_notice_months, source_system, source_url)
             VALUES ($1, $2, $3, $4, $5, $6, 'license', $7, $8::date, $9::date, $10::date, $11::date, $12, $13, $14, $15, $16) RETURNING id`,
            [r.docNo, plan.title, plan.partyId, plan.direction, status, plan.agreementKind, plan.parentId, executing ? on : null,
             plan.effectiveOn ?? (executing ? on : null), plan.expiresOn, plan.agreementKind === "termination" && executing ? r.terminatedOn : null,
             plan.autoRenewal, plan.renewalMonths, plan.renewalNoticeMonths, LICENSE_SOURCE, sourceUrl]);
          const id = Number((ins.rows[0] as Row).id);
          if (executing) await this.applyAll(client, plan, id, on, actor);
          await recordAudit(client, { actor, action: "agreement.license_ledger_import", targetType: "agreement", targetId: id,
                                      detail: { docNo: r.docNo, row: r.rowNumber, kind: kind.kind, status, applied: what } });
        });
      }
      report.created.push({ docNo: r.docNo, kind: KIND_LABEL[kind.kind], party: plan.partyName, status });
      if (what.length) report.applied.push({ docNo: r.docNo, what });
      return;
    }
    const changes: string[] = [];
    if (existing.status !== status) changes.push(`状態 ${existing.status} → ${status}`);
    if (sourceUrl && sourceUrl !== (existing.source_url ?? null)) changes.push("ファイルのリンク");
    if (!changes.length) { report.unchanged += 1; return; }
    if (!preview) {
      if (executing) await plan.before?.(actor);
      await inTransaction(this.database, async (client) => {
        await noteAgreementChange(client, actor, `ライセンスの台帳（${r.docNo}）`);
        await client.query(
          `UPDATE agreements SET status = $2, executed_on = COALESCE($3::date, executed_on), effective_on = COALESCE($4::date, effective_on),
                  expires_on = COALESCE($5::date, expires_on), terminated_on = COALESCE($6::date, terminated_on),
                  source_url = COALESCE($7, source_url), updated_at = now() WHERE id = $1`,
          [existing.id, status, executing ? on : null, plan.effectiveOn ?? (executing ? on : null), plan.expiresOn,
           plan.agreementKind === "termination" && executing ? r.terminatedOn : null, sourceUrl]);
        if (executing) await this.applyAll(client, plan, Number(existing.id), on, actor);
        await recordAudit(client, { actor, action: "agreement.license_ledger_update", targetType: "agreement", targetId: Number(existing.id),
                                    detail: { docNo: r.docNo, row: r.rowNumber, kind: kind.kind, changes, applied: what } });
      });
    }
    report.updated.push({ docNo: r.docNo, changes });
    if (what.length) report.applied.push({ docNo: r.docNo, what });
  }

  /** 締結済になったとき：更新・解除の記録と、条件の登録を、器と同じトランザクションで入れる。 */
  private async applyAll(client: Queryable, plan: Plan, agreementId: number, on: string, actor: string): Promise<void> {
    // 条件を先に入れる（同じ書面で期間も延ばすとき、足した相手先だけの条件にも更新の記録が付くように）。
    const madeWorks = new Map<string, number>();
    for (const [i, input] of (plan.conditionInputs ?? []).entries()) {
      // 新しい作品は、ここで登録する（契約・条件と同じトランザクション。途中で止まれば作品も残らない）。同じ名前は 1 件だけ。
      const newTitle = plan.newWorkTitles?.[i] ?? null;
      let workId = input.workId;
      if (newTitle) {
        const key = titleKey(newTitle);
        if (!madeWorks.has(key)) {
          madeWorks.set(key, await createWorkWithin(client,
            { title: newTitle, remarks: `ライセンスの作成ツール（${plan.docNo ?? ""}）の起票で登録。種別・状態・原作との関係を確かめてください` },
            actor, { source: LICENSE_SOURCE, docNo: plan.docNo ?? null }));
        }
        workId = madeWorks.get(key)!;
      }
      // 個別条件書の条件は、いま置いた器（個別契約）に付ける。相手先だけの条件は、元の条件の契約のまま。
      const made = { ...input, workId, agreementId: plan.ownsConditions ? agreementId : input.agreementId };
      validateConditionInput(made);
      await this.conditions.createWithin(client, made, actor);
    }
    await plan.apply(client, agreementId, on, actor);
  }

  // -------------------------------------------------------------------
  // 個別条件書：契約（個別契約）と条件明細
  // -------------------------------------------------------------------

  private async planTerms(r: LicenseLedgerRow): Promise<Plan> {
    const party = await this.partyOf(r);
    let parentId: number | null = null;
    if (r.targetNo) {
      const m = (await this.database.query(
        "SELECT id, kind, counterparty_id, status FROM agreements WHERE agreement_no = $1 OR to_jsonb(agreements)->'former_nos' ? $1 ORDER BY (agreement_no = $1) DESC LIMIT 1", [r.targetNo])).rows[0] as Row | undefined;
      if (!m) throw new Skip(`基本契約 ${r.targetNo} がアプリにありません`);
      if (m.kind !== "master") throw new Skip(`${r.targetNo} は基本契約ではありません`);
      if (Number(m.counterparty_id) !== party.id) throw new Skip(`基本契約 ${r.targetNo} の相手先が違います`);
      if (m.status === "terminated" || m.status === "expired") throw new Skip(`基本契約 ${r.targetNo} は終了しています`);
      parentId = Number(m.id);
    }
    if (!r.conditions.length) throw new Skip("条件の行がありません（「条件」シートに書類番号の行を入れてください）");
    const base = { partyId: party.id, agreementId: null as number | null, direction: r.direction, termStart: r.startOn, termEnd: r.endOn };
    const inputs = r.conditions.map((line) => ({ line, ...conditionInputOf(line, base) }));
    const bad = inputs.filter((x) => x.errors.length);
    if (bad.length) throw new Skip(bad.map((x) => `条件 ${x.line.rowNumber} 行目：${x.errors.join("・")}`).join(" ／ "));
    // 新しい作品：同じ名前の作品が既にあれば、それに当てる（法務が先に登録した・前の書面で登録した）。無ければ締結済のときに登録する。
    const newTitles = new Map<string, string>();
    const toCreate: string[] = [];
    for (const x of inputs.filter((i) => i.line.newWork)) {
      const key = titleKey(x.line.workTitle);
      if (!newTitles.has(key)) {
        newTitles.set(key, x.line.workTitle);
        const same = (await this.database.query(
          `SELECT id, title FROM works WHERE status <> 'archived'
              AND lower(regexp_replace(normalize(title, NFKC), '\\s', '', 'g')) = $1 ORDER BY id`, [key])).rows as Row[];
        if (same.length > 1) throw new Skip(`条件 ${x.line.rowNumber} 行目：「${x.line.workTitle}」という作品が ${same.length} 件あります。台帳の作品ID に、どれかの ID を入れてください`);
        if (same.length === 1) newTitles.set(key, `#${same[0].id}`);
        else toCreate.push(x.line.workTitle);
      }
      const hit = newTitles.get(key)!;
      if (hit.startsWith("#")) { x.input!.workId = Number(hit.slice(1)); x.line.newWork = false; }
    }
    const workIds = [...new Set(inputs.filter((x) => !x.line.newWork).map((x) => x.input!.workId!))];
    const works = (await this.database.query("SELECT id, title FROM works WHERE id = ANY($1::bigint[])", [workIds])).rows as Row[];
    const missing = workIds.filter((id) => !works.some((w) => Number(w.id) === id));
    if (missing.length) throw new Skip(`作品ID ${missing.join("・")} が作品の台帳にありません`);
    // 同じ作品・同じ相手先・同じ利用区分の生きた条件があれば入れない（画面の登録 createLicenseSet と同じ決まり）。
    // 2 本あると、計算書・条件書がどちらの料率を使うか決められない。期間が終わった条件（解除・満了で自動更新なし）は当たらない。
    const seen = new Set<string>();
    for (const x of inputs) {
      const key = `${x.line.newWork ? titleKey(x.line.workTitle) : x.input!.workId}:${x.input!.usageType}`;
      if (seen.has(key)) throw new Skip(`条件 ${x.line.rowNumber} 行目：同じ作品・同じ利用区分の行が 2 つあります`);
      seen.add(key);
      if (x.line.newWork) continue;   // まだ無い作品に、既にある条件は無い
      const from = x.input!.termStart ?? r.executedOn ?? this.today();
      const clash = (await this.database.query(
        `SELECT c.condition_no FROM conditions c LEFT JOIN agreements a ON a.id = c.agreement_id
          WHERE c.work_id = $1 AND c.counterparty_id = $2 AND c.direction = $3 AND c.kind = 'license' AND c.status IN ('active', 'scheduled')
            AND COALESCE(c.usage_type, 'in_house') = $4 AND c.target_party_id IS NULL
            AND (c.term_end IS NULL OR c.term_end >= $5::date
                 OR (a.terminated_on IS NULL AND COALESCE(c.auto_renew, a.auto_renewal, false) AND COALESCE(c.renew_stopped_on, a.renewal_stopped_on) IS NULL)
                 OR (a.terminated_on IS NULL AND EXISTS (SELECT 1 FROM term_events e WHERE e.target_type = 'condition' AND e.target_id = c.id AND e.kind = 'renewed' AND e.new_end >= $5::date)))
          ORDER BY c.id LIMIT 1`, [x.input!.workId, party.id, r.direction, x.input!.usageType, from])).rows[0] as Row | undefined;
      if (clash) throw new Skip(`条件 ${x.line.rowNumber} 行目：この作品には、同じ相手先・同じ利用区分の条件（${clash.condition_no}）が既にあります。料率を変えるなら「条件を変える」で起票してください`);
    }
    // 新しい作品の名前は、最初に出てきた書き方にそろえる（空白や全角半角の違いで 2 つに見えないように）。
    const titleOf = (x: typeof inputs[number]) => x.line.newWork ? newTitles.get(titleKey(x.line.workTitle))! : String(works.find((w) => Number(w.id) === x.input!.workId)?.title ?? "");
    const title = r.title || `個別利用許諾条件書（${[...new Set(inputs.map(titleOf))].join("・")}）`;
    return {
      title, partyId: party.id, partyName: party.name, direction: r.direction, agreementKind: parentId ? "supplement" : "standalone", parentId,
      effectiveOn: r.startOn, expiresOn: r.endOn, autoRenewal: r.autoRenewal,
      renewalMonths: r.renewalMonths && r.renewalMonths > 0 && r.renewalMonths <= 120 ? Math.round(r.renewalMonths) : null,
      renewalNoticeMonths: r.renewalNoticeMonths, what: [...toCreate.map((t) => `作品「${t}」を新しく登録`), `条件 ${inputs.length} 本を登録`],
      apply: async () => undefined, ownsConditions: true,
      conditionInputs: inputs.map((x) => ({ ...x.input!, name: x.input!.name || nameOf(titleOf(x), x.input!) })),
      newWorkTitles: inputs.map((x) => (x.line.newWork ? titleOf(x) : null)), docNo: r.docNo
    };
  }

  // -------------------------------------------------------------------
  // 元の契約に効く書面：延長・条件変更・不更新・解除・再許諾先の追加
  // -------------------------------------------------------------------

  private async planOnTarget(r: LicenseLedgerRow, kind: { kind: LedgerKind; consent?: boolean; oem?: boolean }): Promise<Plan> {
    if (!r.targetNo) throw new Skip("対象の契約番号がありません（一覧の「契約」から選んでください）");
    const t = (await this.database.query(
      `SELECT a.id, a.agreement_no, a.kind, a.status, a.direction, a.counterparty_id, a.parent_id, a.expires_on, a.source_system, p.name AS party_name,
              a.executed_on, a.effective_on, a.auto_renewal, a.renewal_months, a.renewal_stopped_on, a.terminated_on
         FROM agreements a JOIN parties p ON p.id = a.counterparty_id WHERE a.agreement_no = $1 OR to_jsonb(a)->'former_nos' ? $1 ORDER BY (a.agreement_no = $1) DESC LIMIT 1`, [r.targetNo])).rows[0] as Row | undefined;
    if (!t) throw new Skip(`対象の契約 ${r.targetNo} がアプリにありません`);
    if (!["master", "standalone", "supplement"].includes(String(t.kind))) throw new Skip(`${r.targetNo} は契約ではありません（補助の文書）`);
    if (t.source_system === LICENSE_SOURCE && !/^ARC-GLT-/.test(String(t.agreement_no))) throw new Skip(`${r.targetNo} は延長・条件変更の書面です。元の契約を選んでください`);
    if (t.status === "terminated" && kind.kind !== "terminate") throw new Skip(`対象の契約 ${r.targetNo} は解除済みです`);
    if (r.partyId && r.partyId !== Number(t.counterparty_id)) throw new Skip(`対象の契約 ${r.targetNo} の相手先と、台帳の取引先ID が違います`);
    const targetId = Number(t.id);
    const rootId = t.kind === "supplement" && t.parent_id ? Number(t.parent_id) : targetId;
    const common: PlanCommon = { partyId: Number(t.counterparty_id), partyName: String(t.party_name), direction: (t.direction ?? "in") as "in" | "out",
                     parentId: rootId, effectiveOn: null as string | null, expiresOn: null as string | null, autoRenewal: false,
                     renewalMonths: null as number | null, renewalNoticeMonths: null as number | null };
    // 契約の下の条件（基本契約なら、その下の個別契約の条件も）。
    const conditionsOf = async (q: Queryable) => (await q.query(
      `SELECT c.id FROM conditions c LEFT JOIN agreements a ON a.id = c.agreement_id
        WHERE c.status IN ('active', 'scheduled') AND (c.agreement_id = $1 OR (a.parent_id = $1 AND a.kind IN ('supplement', 'standalone')))
        ORDER BY c.id`, [targetId])).rows.map((x) => Number((x as Row).id));

    if (kind.kind === "extend" || kind.kind === "amend") {
      if (kind.kind === "extend" && !r.newEnd) throw new Skip("新しい終了日がありません");
      // いまの満了日（合意による更新を反映。自動更新で伸びた分は、合意で決め直す対象なので当初の満了日から数える）。
      const evs = (await this.database.query(
        "SELECT kind, on_date, new_end FROM term_events WHERE target_type = 'agreement' AND target_id = $1", [targetId])).rows as Row[];
      const agreedEnd = evs.filter((e) => e.kind === "renewed" && e.new_end).map((e) => ds(e.new_end)!).sort().pop() ?? ds(t.expires_on);
      if (r.newEnd && agreedEnd && r.newEnd <= agreedEnd) throw new Skip(`新しい終了日（${r.newEnd}）が、いまの満了日（${agreedEnd}）より後ではありません`);
      const changes = kind.kind === "amend" ? await this.amendments(r, Number(t.counterparty_id)) : [];
      // 変更合意書は、期間の延長・条件の変更・再許諾先（OEM先）の追加を 1 通にまとめられる。
      const partner = kind.kind === "amend" && (r.partnerName || r.partnerId) ? await this.partnerPlan(r, {}, t, common, targetId, true) : null;
      if (kind.kind === "amend" && !changes.length && !r.newEnd && !partner) throw new Skip("変える条件がありません（「条件」シートに条件番号の行を入れてください）");
      const what = [...changes.map((c) => `条件 ${c.conditionNo} を改訂（${c.labels.join("・")}）`), ...(r.newEnd ? [`終了日を ${r.newEnd} に更新`] : []), ...(partner?.what ?? [])];
      return { ...common, title: r.title || (kind.kind === "amend" ? `変更の合意（${r.targetNo}）` : `契約期間の延長（${r.targetNo}）`), agreementKind: "supplement", what,
        conditionInputs: partner?.conditionInputs ?? [],
        before: async (actor) => {
          for (const c of changes) await this.conditions.updateEconomics(c.id, c.patch, actor, c.effectiveFrom);
        },
        apply: async (client, refId, signedOn, actor) => {
          await partner?.apply(client, refId, signedOn, actor);
          if (!r.newEnd) return;
          // 更新の記録は、次の期間が始まる日（満了日の翌日）までの日付でないと期間の行にならない（agreements/term-history.ts）。
          // 満了後に結んだ延長は、満了日の翌日に結んだものとして記録する（締結日は書面の器に残る）。
          const next = agreedEnd ? new Date(new Date(`${agreedEnd}T00:00:00Z`).getTime() + 86400000).toISOString().slice(0, 10) : null;
          const on = next && signedOn > next ? next : signedOn;
          await client.query(
            `INSERT INTO term_events (target_type, target_id, kind, on_date, new_end, ref_agreement_id, note, created_by)
             VALUES ('agreement', $1, 'renewed', $2::date, $3::date, $4, $5, $6)`, [targetId, on, r.newEnd, refId, `ライセンスの台帳 ${r.docNo}`, actor]);
          for (const id of await conditionsOf(client)) {
            await client.query(
              `INSERT INTO term_events (target_type, target_id, kind, on_date, new_end, ref_agreement_id, note, created_by)
               VALUES ('condition', $1, 'renewed', $2::date, $3::date, $4, $5, $6)`, [id, on, r.newEnd, refId, `ライセンスの台帳 ${r.docNo}`, actor]);
          }
        } };
    }
    if (kind.kind === "decline") {
      const day = r.declinedOn ?? r.executedOn;
      if (!day) throw new Skip("不更新の通知日がありません");
      return { ...common, title: r.title || `更新しない通知（${r.targetNo}）`, agreementKind: "document", what: [`${day} で自動更新を止める`],
        apply: async (client, _refId, _on, actor) => {
          await client.query("UPDATE agreements SET renewal_stopped_on = $2::date, updated_at = now() WHERE id = $1", [targetId, day]);
          await client.query(
            `INSERT INTO term_events (target_type, target_id, kind, on_date, note, created_by) VALUES ('agreement', $1, 'declined', $2::date, $3, $4)`,
            [targetId, day, `ライセンスの台帳 ${r.docNo}`, actor]);
        } };
    }
    if (kind.kind === "terminate") {
      if (!r.terminatedOn) throw new Skip("解除日がありません");
      if (t.status === "terminated") throw new Skip(`対象の契約 ${r.targetNo} はすでに解除済みです`);
      const note = [`解除合意 ${r.docNo}`, r.selloffMonths ? `在庫販売期間 ${r.selloffMonths} か月` : "", r.settlement && `清算：${r.settlement}`].filter(Boolean).join("／");
      return { ...common, title: r.title || `解除合意（${r.targetNo}）`, agreementKind: "termination", effectiveOn: r.terminatedOn,
        what: [`${r.terminatedOn} で解除（条件の終了日を合わせる）`],
        apply: async (client, refId, _on, actor) => {
          const day = r.terminatedOn!;
          // 対象と、その下の個別契約をまとめて終わらせる。
          const ended = (await client.query(
            `UPDATE agreements SET status = 'terminated', terminated_on = $2::date, updated_at = now()
              WHERE (id = $1 OR (parent_id = $1 AND kind IN ('supplement', 'standalone'))) AND status <> 'terminated' RETURNING id`, [targetId, day])).rows as Row[];
          for (const a of ended) {
            await client.query(
              `INSERT INTO term_events (target_type, target_id, kind, on_date, ref_agreement_id, note, created_by)
               VALUES ('agreement', $1, 'terminated', $2::date, $3, $4, $5)`, [Number(a.id), day, refId, note, actor]);
          }
          for (const id of await conditionsOf(client)) {
            await client.query(
              `UPDATE conditions SET term_end = CASE WHEN term_end IS NULL OR term_end > $2::date THEN $2::date ELSE term_end END,
                      renew_stopped_on = COALESCE(renew_stopped_on, $2::date), updated_at = now() WHERE id = $1`, [id, day]);
            await client.query(
              `INSERT INTO term_events (target_type, target_id, kind, on_date, ref_agreement_id, note, created_by)
               VALUES ('condition', $1, 'terminated', $2::date, $3, $4, $5)`, [id, day, refId, note, actor]);
            // 解除日より後の予定を取り消す。実績の付いた回は残す（AgreementService.terminate と同じ）。
            await client.query(
              `DELETE FROM condition_schedules s WHERE s.condition_id = $1 AND s.due_on > $2::date
                  AND NOT EXISTS (SELECT 1 FROM condition_events e WHERE e.schedule_id = s.id AND e.status = 'active')`, [id, day]);
          }
        } };
    }
    // 再許諾先・OEM先の追加（通知書／承諾書）。
    return this.partnerPlan(r, kind, t, common, targetId);
  }

  /**
   * 再許諾先・OEM先の追加。通知書／承諾書の 1 通でも、変更合意書の中の 1 項目でも同じ（combined）。
   * 変更合意書は両者が署名するので承諾あり。再許諾か OEM かは、対象の条件の利用区分（無ければ台帳の取引モデル）で決める。
   */
  private async partnerPlan(r: LicenseLedgerRow, given: { consent?: boolean; oem?: boolean }, t: Row, common: PlanCommon, targetId: number,
                            combined = false): Promise<Plan> {
    const base = r.baseConditionNo ? (await this.database.query(
      `SELECT id, agreement_id, counterparty_id, direction, work_id, rate_ppm, term_end, sublicense_consent, sublicensable, usage_type,
                currency, tax_category, settlement_mode, settlement_cycle, settlement_count, settlement_grace_days, payment_terms
         FROM conditions WHERE condition_no = $1 LIMIT 1`, [r.baseConditionNo])).rows[0] as Row | undefined : undefined;
    const kind = combined ? { consent: true, oem: base ? base.usage_type === "oem" : /OEM|他社販売/i.test(r.model) } : given;
    if (!r.partnerName && !r.partnerId) throw new Skip("追加する相手先がありません");
    let partnerName = r.partnerName;
    if (r.partnerId) {
      const p = (await this.database.query("SELECT id, name FROM parties WHERE id = $1 AND status <> 'merged'", [r.partnerId])).rows[0] as Row | undefined;
      if (!p) throw new Skip(`追加する相手先の取引先ID ${r.partnerId} が取引先にありません`);
      partnerName = partnerName || String(p.name);
    }
    const modelLabel = kind.oem ? "他社販売（OEM）先" : "再許諾先";
    const title = (!combined && r.title) || `${modelLabel}の追加（${kind.consent ? "承諾書" : "通知書"}）：${partnerName}`;
    let extra: { input: ConditionInput } | null = null;
    let baseNote = "";
    if (r.baseConditionNo) {
      const b = base;
      if (!b) throw new Skip(`対象の条件 ${r.baseConditionNo} がアプリにありません`);
      if (Number(b.counterparty_id) !== Number(t.counterparty_id)) throw new Skip(`対象の条件 ${r.baseConditionNo} の相手先が、対象の契約と違います`);
      // 承諾が要る条件（空は「要」）に通知書で足すのは、法務が承認したときだけ（作成ツールは、この組み合わせを必ず範囲外＝承認に回す）。
      if (!kind.consent && !kind.oem && b.sublicense_consent !== "covered" && !/範囲外/.test(r.verdict)) {
        throw new Skip(`条件 ${r.baseConditionNo} は再許諾に事前の承諾が要ります。通知書で足すなら法務の承認が要ります（作成ツールで起票し直すか、変更合意書にしてください）`);
      }
      if (!kind.oem && b.sublicensable === false) throw new Skip(`条件 ${r.baseConditionNo} は再許諾できません`);
      // 料率がいまの条件と違うときだけ、その相手先だけに効く条件を足す。
      if (r.partnerRatePct !== null && r.partnerId && ppm(r.partnerRatePct) !== Number(b.rate_ppm ?? -1)) {
        extra = { input: { name: "", direction: (b.direction ?? "in") as "in" | "out", kind: "license", counterpartyId: Number(b.counterparty_id),
          agreementId: b.agreement_id ? Number(b.agreement_id) : null, workId: b.work_id ? Number(b.work_id) : null, pricingModel: "revenue_rate",
          ratePpm: ppm(r.partnerRatePct), termStart: r.partnerStartOn, termEnd: ds(b.term_end), usageType: kind.oem ? "oem" : "sublicense",
          targetPartyId: r.partnerId, sublicensee: partnerName, notes: `${title}（${r.docNo}）`,
          // 通貨・税・決済の型・支払条件は、元の条件と同じ（料率だけが違う）。
          currency: b.currency ?? "JPY", taxCategory: b.tax_category ?? "taxable", paymentTerms: b.payment_terms ?? null,
          settlementMode: b.settlement_mode ?? null, settlementCycle: b.settlement_cycle ?? null,
          settlementCount: b.settlement_count === null || b.settlement_count === undefined ? null : Number(b.settlement_count),
          settlementGraceDays: b.settlement_grace_days === null || b.settlement_grace_days === undefined ? null : Number(b.settlement_grace_days),
          scopes: [...list(r.region).map((label) => ({ scopeType: "region" as const, label, code: null })),
                   ...list(r.language).map((label) => ({ scopeType: "language" as const, label, code: null }))] } };
      }
      if (extra) {
        const w = b.work_id ? (await this.database.query("SELECT title FROM works WHERE id = $1", [Number(b.work_id)])).rows[0] as Row | undefined : undefined;
        extra.input.name = nameOf(String(w?.title ?? ""), extra.input);
      }
      baseNote = `条件 ${r.baseConditionNo}`;
    } else if (r.partnerRatePct !== null) {
      baseNote = "対象の条件番号が無いので、料率は記録だけ";
    }
    return { ...common, title, agreementKind: "document", conditionInputs: extra ? [extra.input] : [],
      what: [`${modelLabel}「${partnerName}」を記録`, ...(extra ? [`この相手先だけの条件（${r.partnerRatePct}%）を登録`] : []), ...(baseNote && !extra ? [baseNote] : [])],
      apply: async (client, refId, on, actor) => {
        await recordAudit(client, { actor, action: kind.oem ? "license.oem_partner_added" : "license.sublicensee_added", targetType: "agreement", targetId: targetId,
          detail: { docNo: r.docNo, refAgreementId: refId, on, consent: Boolean(kind.consent), partnerId: r.partnerId, partnerName, address: r.partnerAddress,
                    brand: r.brand, region: r.region, language: r.language, ratePct: r.partnerRatePct, startOn: r.partnerStartOn, baseConditionNo: r.baseConditionNo } });
      } };
  }

  /** 条件変更：条件番号ごとに、いまの値と違うところだけを改訂にする。 */
  private async amendments(r: LicenseLedgerRow, partyId: number) {
    const out: Array<{ id: number; conditionNo: string; patch: EconomicsPatch; labels: string[]; effectiveFrom: string | null }> = [];
    for (const line of r.conditions) {
      if (line.errors.length) throw new Skip(`条件 ${line.rowNumber} 行目：${line.errors.join("・")}`);
      if (!line.conditionNo) throw new Skip(`条件 ${line.rowNumber} 行目：条件番号がありません（一覧の「条件」から選んでください）`);
      const c = (await this.database.query(
        `SELECT id, counterparty_id, status, rate_ppm, unit_amount, flat_amount, mg_amount, ag_amount FROM conditions
          WHERE condition_no = $1 OR condition_no LIKE $1 || '-R%' ORDER BY (status = 'active') DESC, id DESC LIMIT 1`, [line.conditionNo])).rows[0] as Row | undefined;
      if (!c) throw new Skip(`条件 ${line.conditionNo} がアプリにありません`);
      if (Number(c.counterparty_id) !== partyId) throw new Skip(`条件 ${line.conditionNo} の相手先が、対象の契約と違います`);
      if (c.status !== "active") throw new Skip(`条件 ${line.conditionNo} は有効ではありません（${c.status}）`);
      const patch: EconomicsPatch = {};
      const labels: string[] = [];
      const diff = (key: "ratePpm" | "unitAmount" | "flatAmount" | "mgAmount" | "agAmount", now: unknown, next: number | null, label: string) => {
        if (next === null || Number(now ?? NaN) === next) return;
        patch[key] = next; labels.push(label);
      };
      diff("ratePpm", c.rate_ppm, line.ratePct === null ? null : ppm(line.ratePct), `料率 ${line.ratePct}%`);
      diff("unitAmount", c.unit_amount, line.unitAmount, `単価 ${line.unitAmount}`);
      diff("flatAmount", c.flat_amount, line.flatAmount, `定額 ${line.flatAmount}`);
      diff("mgAmount", c.mg_amount, line.mgAmount, `最低保証 ${line.mgAmount}`);
      diff("agAmount", c.ag_amount, line.agAmount, `前払保証 ${line.agAmount}`);
      // 先の日付からの改訂（予定）がもう入っていて、同じ値なら飛ばす（改訂だけ済んで器を置く前に止まった取り込みのやり直し）。
      if (labels.length) {
        const col = { ratePpm: "rate_ppm", unitAmount: "unit_amount", flatAmount: "flat_amount", mgAmount: "mg_amount", agAmount: "ag_amount" } as const;
        const planned = (await this.database.query(
          `SELECT rate_ppm, unit_amount, flat_amount, mg_amount, ag_amount FROM conditions
            WHERE condition_no LIKE $1 || '-R%' AND status = 'scheduled' ORDER BY id DESC LIMIT 1`, [line.conditionNo])).rows[0] as Row | undefined;
        if (planned && (Object.keys(patch) as Array<keyof typeof col>).every((k) => Number(planned[col[k]] ?? NaN) === Number(patch[k]))) continue;
      }
      // いまの値と同じ行は飛ばす（途中で止まった取り込みをやり直しても、二重に改訂しない）。
      if (labels.length) out.push({ id: Number(c.id), conditionNo: line.conditionNo, patch, labels, effectiveFrom: line.effectiveFrom });
    }
    return out;
  }

  /** 相手先：一覧から選んだ取引先ID。無ければ名前（1 社に決まるときだけ）。 */
  private async partyOf(r: LicenseLedgerRow): Promise<{ id: number; name: string }> {
    if (r.partyId) {
      const p = (await this.database.query("SELECT id, name, status, merged_into_id FROM parties WHERE id = $1", [r.partyId])).rows[0] as Row | undefined;
      if (!p) throw new Skip(`取引先ID ${r.partyId} が取引先にありません`);
      if (p.status === "merged") throw new Skip(`取引先ID ${r.partyId} は統合済みです（統合先 ${p.merged_into_id}）。一覧を書き出し直して選び直してください`);
      return { id: Number(p.id), name: String(p.name) };
    }
    const hits = (await this.database.query(
      `SELECT id, name FROM parties WHERE status <> 'merged' AND regexp_replace(normalize(name, NFKC), '\\s+', '', 'g') = $1 LIMIT 2`,
      [r.partyName.normalize("NFKC").replace(/\s+/g, "")])).rows as Row[];
    if (hits.length === 1) return { id: Number(hits[0].id), name: String(hits[0].name) };
    throw new Skip(hits.length > 1 ? `相手先「${r.partyName}」が複数あって決まりません（取引先ID を入れてください）`
      : `相手先「${r.partyName}」が取引先にありません（取引先を登録してから取り込み直してください）`);
  }
}

type PlanCommon = Pick<Plan, "partyId" | "partyName" | "direction" | "parentId" | "effectiveOn" | "expiresOn" | "autoRenewal" | "renewalMonths" | "renewalNoticeMonths">;
interface Plan {
  title: string; partyId: number; partyName: string; direction: "in" | "out";
  agreementKind: "supplement" | "standalone" | "termination" | "document"; parentId: number | null;
  effectiveOn: string | null; expiresOn: string | null; autoRenewal: boolean; renewalMonths: number | null; renewalNoticeMonths: number | null;
  /** 締結済になったときにアプリへ入れるもの（結果に出す）。 */
  what: string[];
  /** 器を置く前に、自分のトランザクションで動くもの（条件の改訂）。 */
  before?: (actor: string) => Promise<void>;
  /** 器と同じトランザクションで入れるもの（更新・解除の記録）。refId は器の id。 */
  apply: (client: Queryable, refId: number, on: string, actor: string) => Promise<void>;
  /** 締結済になったときに登録する条件。ownsConditions なら agreementId を器の id にする（個別条件書）。 */
  conditionInputs?: ConditionInput[];
  ownsConditions?: boolean;
  /** conditionInputs と同じ並び。新しい作品の行は作品名、既にある作品の行は null。 */
  newWorkTitles?: Array<string | null>;
  docNo?: string;
}
