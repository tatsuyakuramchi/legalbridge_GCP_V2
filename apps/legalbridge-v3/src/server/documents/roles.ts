/**
 * 文書の役割（何のための文書か）。docs/document-roles.md
 *
 * 種別（覚書・念書・通知書…）は文書の形で、番号の頭を決める。役割はその中身で、
 * 「終了のための覚書」「未払金を清算する覚書」のように、台帳のどこを動かす根拠になるかを表す。
 * 1 通に複数持てる（「合意解約及び清算に関する覚書」は終了＋清算）。
 *
 * 第1段階は記録だけ。反映（解除・不更新・期間変更・清算を台帳に当てる）は既存の口を呼ぶ形で
 * 後から足す。ここは純粋な定義と検査。DB は触らない。
 */

import { DomainError } from "../core/errors.js";

export type DocumentRoleKey =
  | "termination" | "non_renewal" | "term_change" | "settlement"
  | "amendment" | "succession" | "confirmation" | "other";

/**
 * 清算の型。
 *   final   最終清算。契約・条件が終わる（解除合意に伴う清算・債権債務なしの確認）
 *   interim 中間清算。契約は続く。基準日までを清算済みにして、以後は従来どおり
 *   arrears  未払金の清算。溜まった未払を払う・減額する・免除する・まとめる・相殺する
 */
export type SettlementMode = "final" | "interim" | "arrears";

export interface RoleDef {
  key: DocumentRoleKey;
  label: string;
  /** 画面の説明。 */
  hint: string;
  /** 基準日の呼び名（無い役割は null）。 */
  dateLabel: string | null;
  /** 反映するときに呼ぶ既存の口（画面に出す。null は記録だけ）。 */
  appliesTo: string | null;
}

export const ROLE_DEFS: RoleDef[] = [
  { key: "termination", label: "終了", hint: "合意解約・解除の覚書。契約全体か、選んだ条件だけを終える",
    dateLabel: "終了日", appliesTo: "契約の解除（解除合意 -T を作る）" },
  { key: "non_renewal", label: "不更新", hint: "自動更新しない旨の合意・通知",
    dateLabel: "決めた日", appliesTo: "契約の不更新" },
  { key: "term_change", label: "期間変更", hint: "期間の延長・合意による更新",
    dateLabel: "変更日", appliesTo: "契約の合意更新／条件の期間" },
  { key: "settlement", label: "清算", hint: "最終清算・中間清算（契約は続く）・未払金の清算",
    dateLabel: "基準日", appliesTo: "清算金の支払・条件の清算済み" },
  { key: "amendment", label: "条件変更", hint: "料率・金額・範囲の変更。根拠として繋ぐだけ（台帳は料率変更などで直す）",
    dateLabel: "変更日", appliesTo: null },
  { key: "succession", label: "地位承継", hint: "契約上の地位の移転・譲渡",
    dateLabel: "承継日", appliesTo: null },
  { key: "confirmation", label: "確認", hint: "解釈・事実の確認。記録だけ",
    dateLabel: null, appliesTo: null },
  { key: "other", label: "その他", hint: "上のどれでもない。備考に書く",
    dateLabel: null, appliesTo: null }
];

export const SETTLEMENT_MODE_DEFS: Array<{ key: SettlementMode; label: string; hint: string }> = [
  { key: "final", label: "最終清算", hint: "契約・条件が終わる。清算金を立てて、条件を完了扱いにする" },
  { key: "interim", label: "中間清算（契約は続く）",
    hint: "基準日までを清算済みにする。基準日までの未払はそのまま別に払う。以後の予定・実績は従来どおり" },
  { key: "arrears", label: "未払金の清算", hint: "溜まった未払を、払う・減額・免除・まとめる・相殺で整理し直す" }
];

const ROLE_KEYS = new Set<string>(ROLE_DEFS.map((r) => r.key));
const MODE_KEYS = new Set<string>(SETTLEMENT_MODE_DEFS.map((m) => m.key));

/**
 * 台帳に反映する役割。ほかは記録だけ（反映待ちに数えない）。
 * 清算は第3段階で反映を足す（それまでは反映待ちのまま残る）。
 */
export const APPLICABLE_ROLES: DocumentRoleKey[] = ["termination", "non_renewal", "term_change", "settlement"];
export const isApplicableRole = (key: string): boolean => (APPLICABLE_ROLES as string[]).includes(key);

export const roleLabel = (key: string): string => ROLE_DEFS.find((r) => r.key === key)?.label ?? key;
export const settlementModeLabel = (key: string): string =>
  SETTLEMENT_MODE_DEFS.find((m) => m.key === key)?.label ?? key;

/** 未払金の清算で、未払1件をどう扱うか（反映のときに決める。第3段階）。 */
export type ArrearsAction = "pay" | "reduce" | "waive";

export interface SettlementParams {
  mode: SettlementMode;
  /** final / interim：この日までを清算した。 */
  throughOn?: string | null;
  /** 清算金（最小通貨単位）。0 は「債権債務なし」。空は未定。 */
  amount?: number | null;
  /** 清算金が 税抜（net。既定）か 税込（gross＝税抜＋消費税。源泉は引く前）か。覚書の書き方に合わせる。 */
  amountBasis?: "net" | "gross";
  currency?: string | null;
  /** out こちらが払う／in 受け取る。 */
  direction?: "in" | "out" | null;
  dueOn?: string | null;
  /** arrears：未払1件ずつの扱い。 */
  items?: Array<{ paymentId?: number | null; eventId?: number | null; action: ArrearsAction; amount?: number | null }>;
  /** arrears：1本の支払にまとめる。 */
  merge?: boolean;
  /** arrears：受取と支払を相殺して差額だけ立てる。 */
  offset?: boolean;
}

export interface RoleParams {
  /**
   * termination：whole 契約ごと／conditions 選んだ条件だけ。
   * term_change：whole 契約の終了日（合意更新）／conditions 条件の終了日だけ。
   */
  scope?: "whole" | "conditions";
  /** termination・settlement：対象の条件（空なら文書に繋いだ条件）。 */
  conditionIds?: number[];
  /** term_change：新しい終了日。 */
  newEnd?: string | null;
  /** settlement のみ。 */
  settlement?: SettlementParams;
}

export interface DocumentRoleInput {
  role: DocumentRoleKey;
  effectiveOn?: string | null;
  params?: RoleParams;
  note?: string | null;
}

export interface DocumentRole extends Required<Pick<DocumentRoleInput, "role">> {
  effectiveOn: string | null;
  params: RoleParams;
  note: string | null;
  appliedAt: string | null;
  appliedBy: string | null;
  appliedRef: Record<string, unknown> | null;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

function date(value: unknown, what: string): string | null {
  if (value === undefined || value === null || value === "") return null;
  const s = String(value).trim();
  if (!DATE.test(s) || Number.isNaN(Date.parse(s))) throw new DomainError("VALIDATION", `${what}は YYYY-MM-DD で入れてください`);
  return s;
}

function money(value: unknown, what: string): number | null {
  if (value === undefined || value === null || value === "") return null;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0) throw new DomainError("VALIDATION", `${what}は 0 以上の整数（最小通貨単位）で入れてください`);
  return n;
}

function ids(value: unknown): number[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out = [...new Set(value.map((v) => Math.trunc(Number(v))))].filter((n) => Number.isFinite(n) && n > 0);
  return out.length ? out : undefined;
}

function settlementParams(raw: unknown): SettlementParams {
  const s = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const mode = String(s.mode ?? "");
  if (!MODE_KEYS.has(mode)) throw new DomainError("VALIDATION", "清算の型（最終清算・中間清算・未払金の清算）を選んでください");
  const out: SettlementParams = { mode: mode as SettlementMode };
  const through = date(s.throughOn, "清算の基準日");
  if (through) out.throughOn = through;
  const amount = money(s.amount, "清算金");
  if (amount !== null) out.amount = amount;
  const currency = String(s.currency ?? "").trim().toUpperCase();
  if (currency) {
    if (!/^[A-Z]{3}$/.test(currency)) throw new DomainError("VALIDATION", "通貨は 3 文字（JPY など）で入れてください");
    out.currency = currency;
  }
  if (s.amountBasis === "gross") out.amountBasis = "gross";
  if (s.direction === "in" || s.direction === "out") out.direction = s.direction;
  const due = date(s.dueOn, "清算金の期日");
  if (due) out.dueOn = due;
  if (mode === "arrears") Object.assign(out, normalizeArrearsOptions(s));
  return out;
}

/** 未払金の清算の選び方（未払 1 件ずつの扱い・まとめる・相殺）。役割の値と、反映の画面から来る値で同じ検査。 */
export function normalizeArrearsOptions(raw: unknown): Pick<SettlementParams, "items" | "merge" | "offset" | "dueOn"> {
  const s = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const out: Pick<SettlementParams, "items" | "merge" | "offset" | "dueOn"> = {};
  if (Array.isArray(s.items)) {
    out.items = s.items.map((x) => {
      const it = (x ?? {}) as Record<string, unknown>;
      const action = String(it.action ?? "");
      if (action !== "pay" && action !== "reduce" && action !== "waive") {
        throw new DomainError("VALIDATION", "未払の扱いは 払う／減額／免除 のどれかです");
      }
      const paymentId = Number(it.paymentId) > 0 ? Math.trunc(Number(it.paymentId)) : null;
      const eventId = Number(it.eventId) > 0 ? Math.trunc(Number(it.eventId)) : null;
      if (!paymentId && !eventId) throw new DomainError("VALIDATION", "未払の行に支払か実績を指定してください");
      const amt = money(it.amount, "減額後の金額");
      if (action === "reduce" && amt === null) throw new DomainError("VALIDATION", "減額するときは払う額を入れてください");
      return { paymentId, eventId, action: action as ArrearsAction, ...(amt !== null ? { amount: amt } : {}) };
    });
  }
  // 画面で外したもの（false・空の期日）も、役割の値より先に効くように残す。
  if (typeof s.merge === "boolean") out.merge = s.merge;
  if (typeof s.offset === "boolean") out.offset = s.offset;
  if ("dueOn" in s) out.dueOn = date(s.dueOn, "清算金の期日");
  return out;
}

/**
 * 画面・API から来た役割を整える。知らない役割、同じ役割の重複、形の崩れた値は断る。
 * 必須の値（終了日など）は記録の段階では求めない（反映するときに求める）。分からないまま
 * 番号を取ることがあるため。
 */
export function normalizeRoles(raw: unknown): DocumentRoleInput[] {
  if (raw === undefined || raw === null || raw === "") return [];
  const list = typeof raw === "string" ? parseJson(raw) : raw;
  if (!Array.isArray(list)) throw new DomainError("VALIDATION", "役割の形が読めません");
  const seen = new Set<string>();
  return list.map((x) => {
    const r = (x ?? {}) as Record<string, unknown>;
    const role = String(r.role ?? "");
    if (!ROLE_KEYS.has(role)) throw new DomainError("VALIDATION", `役割「${role}」は扱えません`);
    if (seen.has(role)) throw new DomainError("VALIDATION", `役割「${roleLabel(role)}」が重なっています`);
    seen.add(role);
    const p = (r.params && typeof r.params === "object" ? r.params : {}) as Record<string, unknown>;
    const params: RoleParams = {};
    const cond = ids(p.conditionIds);
    if (role === "termination") {
      params.scope = p.scope === "conditions" ? "conditions" : "whole";
      if (cond) params.conditionIds = cond;
    }
    if (role === "term_change") {
      const end = date(p.newEnd, "新しい終了日");
      if (end) params.newEnd = end;
      params.scope = p.scope === "conditions" ? "conditions" : "whole";
      if (cond) params.conditionIds = cond;
    }
    if (role === "settlement") {
      params.settlement = settlementParams(p.settlement);
      if (cond) params.conditionIds = cond;
    }
    const note = String(r.note ?? "").trim().slice(0, 1000);
    return {
      role: role as DocumentRoleKey,
      effectiveOn: date(r.effectiveOn, `${roleLabel(role)}の${ROLE_DEFS.find((d) => d.key === role)?.dateLabel ?? "日付"}`),
      params,
      note: note || null
    };
  });
}

function parseJson(s: string): unknown {
  try { return JSON.parse(s); } catch { throw new DomainError("VALIDATION", "役割の形が読めません（JSON）"); }
}

/** 一覧・バッジに出す短い名前。清算は型まで（「清算（中間）」）。 */
export function roleBadge(role: Pick<DocumentRole, "role" | "params">): string {
  if (role.role === "settlement" && role.params.settlement) {
    const m = role.params.settlement.mode;
    return `清算（${m === "final" ? "最終" : m === "interim" ? "中間" : "未払金"}）`;
  }
  return roleLabel(role.role);
}
