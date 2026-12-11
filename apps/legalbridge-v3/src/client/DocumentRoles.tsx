import { useEffect, useState } from "react";
import { api, ApiError } from "./api.js";
import { SearchSelect, type SearchOption } from "./SearchSelect.js";

/**
 * 文書の役割（何のための文書か）。docs/document-roles.md
 *
 * 種別（覚書・念書・通知書…）は文書の形。役割はその中身で、「終了のための覚書」
 * 「未払金を清算する覚書」のように、台帳のどこを動かす根拠かを表す。1 通に複数持てる。
 *
 * 終了・不更新・期間変更は「反映する」で台帳に当てる（第2段階。既存の解除・不更新・合意更新の口を呼ぶ）。
 * 清算も「反映する」で当てる（第3段階）：未払金の清算は支払の作り直し、中間・最終清算は清算金の支払と
 * 清算済みの線（最終は条件を閉じる）。
 * 条件変更・地位承継・確認・その他は記録だけ。
 * 定義はサーバ（documents/roles.ts）が /documents/import-status で返す。ここの FALLBACK は
 * 返ってくるまでの表示用。
 */

export type RoleKey = "termination" | "non_renewal" | "term_change" | "settlement"
  | "amendment" | "succession" | "confirmation" | "other";
export type SettlementMode = "final" | "interim" | "arrears";

export interface RoleDef { key: RoleKey; label: string; hint: string; dateLabel: string | null; appliesTo: string | null }
export interface ModeDef { key: SettlementMode; label: string; hint: string }

export const FALLBACK_ROLES: RoleDef[] = [
  { key: "termination", label: "終了", hint: "合意解約・解除の覚書", dateLabel: "終了日", appliesTo: "契約の解除" },
  { key: "non_renewal", label: "不更新", hint: "自動更新しない旨の合意・通知", dateLabel: "決めた日", appliesTo: "契約の不更新" },
  { key: "term_change", label: "期間変更", hint: "期間の延長・合意による更新", dateLabel: "変更日", appliesTo: "契約の合意更新" },
  { key: "settlement", label: "清算", hint: "最終清算・中間清算（契約は続く）・未払金の清算", dateLabel: "基準日", appliesTo: "清算金の支払" },
  { key: "amendment", label: "条件変更", hint: "料率・金額・範囲の変更", dateLabel: "変更日", appliesTo: null },
  { key: "succession", label: "地位承継", hint: "契約上の地位の移転・譲渡", dateLabel: "承継日", appliesTo: null },
  { key: "confirmation", label: "確認", hint: "解釈・事実の確認", dateLabel: null, appliesTo: null },
  { key: "other", label: "その他", hint: "備考に書く", dateLabel: null, appliesTo: null }
];
export const FALLBACK_MODES: ModeDef[] = [
  { key: "final", label: "最終清算", hint: "契約・条件が終わる" },
  { key: "interim", label: "中間清算（契約は続く）", hint: "基準日までを清算済みにする。基準日までの未払はそのまま別に払う" },
  { key: "arrears", label: "未払金の清算", hint: "溜まった未払を整理し直す" }
];

/** 画面で編む 1 行。日付・金額は文字のまま持ち、送るときに整える。 */
export interface RoleDraft {
  role: RoleKey;
  effectiveOn: string;
  note: string;
  scope: "whole" | "conditions";
  newEnd: string;
  mode: SettlementMode;
  amount: string;
  /** 清算金が税抜（net）か税込（gross）か。 */
  amountBasis: "net" | "gross";
  direction: "out" | "in";
  dueOn: string;
  /** 対象の条件（空なら既定：文書に繋いだ条件、清算はそれも無ければ契約の有効な条件すべて）。 */
  conditionIds: number[];
  /** 反映済み（直せない）。 */
  applied?: boolean;
  /** 反映済みの行の params（送るときそのまま返す）。 */
  rawParams?: Record<string, unknown>;
}

export interface StoredRole {
  role: RoleKey; effectiveOn: string | null; note: string | null;
  params: { scope?: "whole" | "conditions"; conditionIds?: number[]; newEnd?: string | null;
            settlement?: { mode: SettlementMode; throughOn?: string | null; amount?: number | null;
                           amountBasis?: "net" | "gross"; direction?: "in" | "out" | null; dueOn?: string | null;
                           items?: ArrearsChoice[]; merge?: boolean; offset?: boolean } };
  appliedAt: string | null;
  appliedBy?: string | null;
  appliedRef?: Record<string, unknown> | null;
}

/** 台帳に反映する役割（サーバの APPLICABLE_ROLES と同じ）。ほかは記録だけ。 */
export const APPLICABLE: RoleKey[] = ["termination", "non_renewal", "term_change", "settlement"];
/** 「反映する」を出す役割（サーバの APPLICABLE_ROLES と同じ。清算は型が入っていれば）。 */
export const APPLY_NOW: RoleKey[] = ["termination", "non_renewal", "term_change"];
export const canApplyNow = (r: Pick<StoredRole, "role" | "params">) =>
  APPLY_NOW.includes(r.role) || (r.role === "settlement" && Boolean(r.params.settlement?.mode));

export const blankRole = (role: RoleKey): RoleDraft => ({
  role, effectiveOn: "", note: "", scope: "whole", newEnd: "", mode: "final", amount: "", amountBasis: "net", direction: "out", dueOn: "",
  conditionIds: []
});

export const draftOf = (r: StoredRole): RoleDraft => ({
  ...blankRole(r.role),
  effectiveOn: r.effectiveOn ?? "", note: r.note ?? "",
  scope: r.params.scope ?? "whole", newEnd: r.params.newEnd ?? "",
  mode: r.params.settlement?.mode ?? "final",
  amount: r.params.settlement?.amount == null ? "" : String(r.params.settlement.amount),
  amountBasis: r.params.settlement?.amountBasis === "gross" ? "gross" : "net",
  direction: r.params.settlement?.direction ?? "out",
  dueOn: r.params.settlement?.dueOn ?? "",
  conditionIds: r.params.conditionIds ?? [],
  applied: Boolean(r.appliedAt),
  rawParams: r.params as Record<string, unknown>
});

/** API に送る形（documents/roles.ts normalizeRoles が読む形）。 */
export function rolesPayload(drafts: RoleDraft[]): Array<Record<string, unknown>> {
  return drafts.map((d) => {
    if (d.applied) return { role: d.role, effectiveOn: d.effectiveOn || null, params: d.rawParams ?? {}, note: d.note.trim() || null };
    const params: Record<string, unknown> = {};
    if (d.role === "termination" || d.role === "term_change") params.scope = d.scope;
    if (d.role === "term_change" && d.newEnd) params.newEnd = d.newEnd;
    if (usesConditions(d) && d.conditionIds.length) params.conditionIds = d.conditionIds;
    if (d.role === "settlement") {
      const amount = d.amount.replace(/[,，\s]/g, "");
      params.settlement = {
        mode: d.mode,
        ...(d.mode !== "arrears" && d.effectiveOn ? { throughOn: d.effectiveOn } : {}),
        ...(amount !== "" ? { amount: Number(amount) } : {}),
        ...(d.amountBasis === "gross" ? { amountBasis: "gross" } : {}),
        direction: d.direction,
        ...(d.dueOn ? { dueOn: d.dueOn } : {})
      };
      // 反映の画面で選んで残した未払の扱いは、役割を直しても消さない
      const prev = (d.rawParams?.settlement ?? null) as Record<string, unknown> | null;
      if (d.mode === "arrears" && prev?.mode === "arrears") {
        for (const k of ["items", "merge", "offset"] as const) if (prev[k] !== undefined) (params.settlement as Record<string, unknown>)[k] = prev[k];
      }
    }
    return { role: d.role, effectiveOn: d.effectiveOn || null, params, note: d.note.trim() || null };
  });
}

/** 対象の条件を選ぶ役割か（清算はいつも。終了・期間変更は範囲が「選んだ条件だけ」のとき）。 */
export const usesConditions = (d: Pick<RoleDraft, "role" | "scope">) =>
  d.role === "settlement" || ((d.role === "termination" || d.role === "term_change") && d.scope === "conditions");

/** 対象の条件の候補（GET /document-roles/conditions）。 */
export interface ConditionChoice {
  id: number; conditionNo: string | null; name: string; status: string; termEnd: string | null;
  agreementNo: string | null; linked: boolean;
}
/** 候補をどこから聞くか。文書の画面は documentId、登録の前は agreementId・conditionIds。 */
export interface ConditionSource { documentId?: number | null; agreementId?: number | null; conditionIds?: number[] }

function useConditionChoices(source: ConditionSource | undefined, open: boolean): ConditionChoice[] | null {
  const [list, setList] = useState<ConditionChoice[] | null>(null);
  const key = source ? `${source.documentId ?? ""}|${source.agreementId ?? ""}|${(source.conditionIds ?? []).join(",")}` : "";
  useEffect(() => {
    if (!open || !source) return;
    let live = true;
    const q = new URLSearchParams();
    if (source.documentId) q.set("documentId", String(source.documentId));
    if (source.agreementId) q.set("agreementId", String(source.agreementId));
    if (source.conditionIds?.length) q.set("conditionIds", source.conditionIds.join(","));
    api.get<{ conditions: ConditionChoice[] }>(`/document-roles/conditions?${q}`)
      .then((r) => { if (live) setList(r.conditions); })
      .catch(() => { if (live) setList([]); });
    return () => { live = false; };
  }, [open, key]);
  return list;
}

/** 対象の条件のチェック。何も選ばなければ既定（言葉で出す）。 */
function ConditionChecklist(
  { draft, choices, disabled, onChange }: {
    draft: RoleDraft; choices: ConditionChoice[] | null; disabled: boolean; onChange: (ids: number[]) => void;
  }
) {
  if (choices === null) return <small className="faint">対象にできる条件を読んでいます…</small>;
  const chosen = new Set(draft.conditionIds);
  // 選んである条件が候補に無い（契約を外した・閉じた）ときも見えるように残す
  const missing = draft.conditionIds.filter((id) => !choices.some((c) => c.id === id));
  const linked = choices.filter((c) => c.linked);
  const fallback = draft.role === "settlement"
    ? (linked.length ? `文書に繋いだ条件（${linked.length} 本）` : "当てる契約の有効な条件すべて")
    : (linked.length ? `文書に繋いだ条件（${linked.length} 本）` : "なし（反映のときに断られます。条件を選んでください）");
  if (!choices.length && !missing.length) {
    return <small className="faint">選べる条件がありません（文書を契約か条件に繋ぐと、ここで選べます）。選ばなければ：{fallback}</small>;
  }
  const toggle = (id: number, on: boolean) =>
    onChange(on ? [...draft.conditionIds, id] : draft.conditionIds.filter((x) => x !== id));
  const allIds = choices.filter((c) => c.status === "active").map((c) => c.id);
  return (
    <div className="stack" style={{ gap: 4 }}>
      <div className="row" style={{ gap: 8, flexWrap: "wrap", alignItems: "center" }}>
        <span>対象の条件</span>
        <small className="faint">
          {chosen.size ? `${chosen.size} 本を選択` : `選ばなければ：${fallback}`}
        </small>
        {!disabled && allIds.length > 1 && (
          <button type="button" className="linky" onClick={() => onChange(allIds)}>すべて選ぶ</button>
        )}
        {!disabled && chosen.size > 0 && (
          <button type="button" className="linky" onClick={() => onChange([])}>選択を外す</button>
        )}
      </div>
      <div className="stack" style={{ gap: 2, maxHeight: 220, overflowY: "auto" }}>
        {choices.map((c) => (
          <label key={c.id} className="row" style={{ gap: 6 }}>
            <input type="checkbox" checked={chosen.has(c.id)} disabled={disabled}
                   onChange={(e) => toggle(c.id, e.target.checked)} />
            <span>{c.conditionNo ?? `#${c.id}`} {c.name}</span>
            {c.agreementNo && <small className="faint">{c.agreementNo}</small>}
            {c.termEnd && <small className="faint">〜{c.termEnd}</small>}
            {c.status !== "active" && <small className="faint">（有効でない）</small>}
            {c.linked && <span className="tag ghost">文書に繋いだ条件</span>}
          </label>
        ))}
        {missing.map((id) => (
          <label key={id} className="row" style={{ gap: 6 }}>
            <input type="checkbox" checked disabled={disabled} onChange={() => toggle(id, false)} />
            <span>#{id}</span><small className="faint">（候補に無い条件）</small>
          </label>
        ))}
      </div>
    </div>
  );
}

/** 役割と清算の型の定義（サーバから一度だけ）。 */
export function useRoleDefs(open: boolean): { roles: RoleDef[]; modes: ModeDef[] } {
  const [defs, setDefs] = useState({ roles: FALLBACK_ROLES, modes: FALLBACK_MODES });
  useEffect(() => {
    if (!open) return;
    api.get<{ roles?: RoleDef[]; settlementModes?: ModeDef[] }>("/documents/import-status")
      .then((r) => setDefs({ roles: r.roles?.length ? r.roles : FALLBACK_ROLES,
                             modes: r.settlementModes?.length ? r.settlementModes : FALLBACK_MODES }))
      .catch(() => undefined);
  }, [open]);
  return defs;
}

const modeShort = (m: SettlementMode) => (m === "final" ? "最終" : m === "interim" ? "中間" : "未払金");

/** 一覧・見出しのバッジ。 */
export function RoleBadges(
  { roles }: { roles?: Array<{ role: string; label: string; applied: boolean; applicable?: boolean }> }
) {
  if (!roles?.length) return null;
  return (
    <>
      {roles.map((r) => {
        const applicable = r.applicable ?? APPLICABLE.includes(r.role as RoleKey);
        const cls = r.applied ? "ok" : applicable ? "ghost warn" : "ghost";
        const title = r.applied ? "台帳に反映済み" : applicable ? "台帳には未反映（文書の画面の「反映する」で当てる）" : "記録だけの役割";
        return <span key={r.role} className={`tag ${cls}`} title={title}>{r.label}{!r.applied && applicable ? "・未反映" : ""}</span>;
      })}
    </>
  );
}

/**
 * 役割を選んで、役割ごとの値を入れる欄。登録・番号取り・文書の画面で同じものを使う。
 */
export function RolePicker(
  { value, onChange, defs, modes, conditionSource }: {
    value: RoleDraft[]; onChange: (next: RoleDraft[]) => void; defs: RoleDef[]; modes: ModeDef[];
    /** 対象の条件の候補をどこから聞くか。無ければ条件は選べない（既定のまま）。 */
    conditionSource?: ConditionSource;
  }
) {
  const choices = useConditionChoices(conditionSource, value.some(usesConditions));
  const has = (k: RoleKey) => value.some((v) => v.role === k);
  const toggle = (k: RoleKey, on: boolean) => {
    if (on) onChange([...value, blankRole(k)]);
    else onChange(value.filter((v) => v.role !== k || v.applied));
  };
  const patch = (k: RoleKey, p: Partial<RoleDraft>) => onChange(value.map((v) => (v.role === k ? { ...v, ...p } : v)));

  return (
    <div className="stack" style={{ gap: 6 }}>
      <div className="row" style={{ flexWrap: "wrap", gap: 10 }}>
        {defs.map((d) => {
          const row = value.find((v) => v.role === d.key);
          return (
            <label key={d.key} className="row" style={{ gap: 4 }} title={d.hint}>
              <input type="checkbox" checked={has(d.key)} disabled={row?.applied}
                     onChange={(e) => toggle(d.key, e.target.checked)} />
              {d.label}{row?.applied && <span className="faint">（反映済み）</span>}
            </label>
          );
        })}
      </div>
      {value.map((v) => {
        const d = defs.find((x) => x.key === v.role);
        if (!d) return null;
        const off = Boolean(v.applied);
        const mode = modes.find((m) => m.key === v.mode);
        return (
          <div key={v.role} className="note stack" style={{ gap: 6 }}>
            <b>{d.label}{v.role === "settlement" ? `（${modeShort(v.mode)}）` : ""}</b>
            <span className="faint">{v.role === "settlement" && mode ? mode.hint : d.hint}</span>
            <div className="form-grid">
              {v.role === "settlement" && (
                <label className="field">
                  <span>清算の型</span>
                  <select value={v.mode} disabled={off} onChange={(e) => patch(v.role, { mode: e.target.value as SettlementMode })}>
                    {modes.map((m) => <option key={m.key} value={m.key}>{m.label}</option>)}
                  </select>
                </label>
              )}
              {d.dateLabel && (
                <label className="field">
                  <span>{v.role === "settlement" && v.mode === "arrears" ? "清算日" : d.dateLabel}</span>
                  <input type="date" value={v.effectiveOn} disabled={off}
                         onChange={(e) => patch(v.role, { effectiveOn: e.target.value })} />
                  {v.role === "settlement" && v.mode === "interim" && (
                    <small className="faint">この日までの分を清算済みにします。以後の予定・実績は従来どおり</small>
                  )}
                </label>
              )}
              {v.role === "termination" && (
                <label className="field">
                  <span>範囲</span>
                  <select value={v.scope} disabled={off} onChange={(e) => patch(v.role, { scope: e.target.value as "whole" | "conditions" })}>
                    <option value="whole">契約全体</option>
                    <option value="conditions">選んだ条件だけ</option>
                  </select>
                </label>
              )}
              {v.role === "term_change" && (
                <label className="field">
                  <span>範囲</span>
                  <select value={v.scope} disabled={off} onChange={(e) => patch(v.role, { scope: e.target.value as "whole" | "conditions" })}>
                    <option value="whole">契約の終了日（合意更新）</option>
                    <option value="conditions">選んだ条件の終了日だけ</option>
                  </select>
                </label>
              )}
              {v.role === "term_change" && (
                <label className="field">
                  <span>新しい終了日</span>
                  <input type="date" value={v.newEnd} disabled={off} onChange={(e) => patch(v.role, { newEnd: e.target.value })} />
                </label>
              )}
              {v.role === "settlement" && (<>
                <label className="field">
                  <span>{v.mode === "arrears" ? "清算で払う・受け取る合計" : "清算金"}</span>
                  <input inputMode="numeric" value={v.amount} disabled={off} placeholder="空なら未定。0 は債権債務なし"
                         onChange={(e) => patch(v.role, { amount: e.target.value })} />
                </label>
                {v.mode === "arrears" && <label className="field">
                  <span>金額の書き方</span>
                  <select value={v.amountBasis} disabled={off} onChange={(e) => patch(v.role, { amountBasis: e.target.value as "net" | "gross" })}>
                    <option value="net">税抜</option>
                    <option value="gross">税込（源泉を引く前）</option>
                  </select>
                </label>}
                <label className="field">
                  <span>向き</span>
                  <select value={v.direction} disabled={off} onChange={(e) => patch(v.role, { direction: e.target.value as "in" | "out" })}>
                    <option value="out">当社が払う</option>
                    <option value="in">当社が受け取る</option>
                  </select>
                </label>
                <label className="field">
                  <span>期日</span>
                  <input type="date" value={v.dueOn} disabled={off} onChange={(e) => patch(v.role, { dueOn: e.target.value })} />
                </label>
              </>)}
              <label className="field">
                <span>備考</span>
                <input value={v.note} placeholder={v.role === "other" ? "何のための文書か" : ""}
                       onChange={(e) => patch(v.role, { note: e.target.value })} />
              </label>
            </div>
            {conditionSource && usesConditions(v) && (
              <ConditionChecklist draft={v} choices={choices} disabled={off}
                                  onChange={(ids) => patch(v.role, { conditionIds: ids })} />
            )}
            {v.role === "settlement" && v.mode === "arrears" && (
              <small className="faint">未払 1 件ずつの扱い（払う・減額・免除・まとめる・相殺）は、台帳に反映するときに選びます</small>
            )}
          </div>
        );
      })}
    </div>
  );
}

/** 文書の画面：役割を見る・直す。 */
export function DocumentRolesPanel(
  { documentId, editable, onChanged }: { documentId: number; editable: boolean; onChanged?: () => void }
) {
  const defs = useRoleDefs(true);
  const [ready, setReady] = useState<boolean | null>(null);
  const [stored, setStored] = useState<StoredRole[]>([]);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<RoleDraft[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** 反映の下見を開いている役割。 */
  const [applying, setApplying] = useState<RoleKey | null>(null);
  const [appliedMsg, setAppliedMsg] = useState<string | null>(null);
  /** 中間・最終清算の取り消しを開いているか。 */
  const [canceling, setCanceling] = useState(false);

  function load() {
    api.get<{ ready: boolean; roles: StoredRole[] }>(`/documents/${documentId}/roles`)
      .then((r) => { setReady(r.ready); setStored(r.roles); })
      .catch(() => setReady(false));
  }
  useEffect(load, [documentId]);

  async function save() {
    setBusy(true); setError(null);
    try {
      const r = await api.put<{ roles: StoredRole[] }>(`/documents/${documentId}/roles`, { roles: rolesPayload(draft) });
      setStored(r.roles); setEditing(false); onChanged?.();
    } catch (e) { setError(e instanceof ApiError ? e.message : String(e)); }
    finally { setBusy(false); }
  }

  if (ready === false) return null;
  const labelOf = (r: StoredRole) => {
    const d = defs.roles.find((x) => x.key === r.role)?.label ?? r.role;
    return r.role === "settlement" && r.params.settlement ? `${d}（${modeShort(r.params.settlement.mode)}）` : d;
  };

  if (!editing) {
    const pending = stored.filter((r) => !r.appliedAt && canApplyNow(r));
    return (
      <div className="stack" style={{ gap: 6 }}>
        <div className="row" style={{ gap: 6, flexWrap: "wrap", alignItems: "center" }}>
          <span className="faint">役割</span>
          {stored.length
            ? <RoleBadges roles={stored.map((r) => ({ role: r.role, label: labelOf(r), applied: Boolean(r.appliedAt) }))} />
            : <span className="faint">なし</span>}
          {stored.map((r) => (r.effectiveOn || r.params.conditionIds?.length) && (
            <span key={`d-${r.role}`} className="faint">
              {labelOf(r)} {r.effectiveOn ?? ""}{r.params.conditionIds?.length ? `（対象の条件 ${r.params.conditionIds.length} 本）` : ""}
            </span>
          ))}
          {editable && (
            <button type="button" className="linky" onClick={() => { setDraft(stored.map(draftOf)); setEditing(true); setAppliedMsg(null); }}>
              {stored.length ? "直す" : "付ける"}
            </button>
          )}
          {editable && pending.map((r) => (
            <button key={`a-${r.role}`} type="button" className="btn btn-sm" disabled={applying !== null}
                    onClick={() => { setApplying(r.role); setAppliedMsg(null); }}>
              「{labelOf(r)}」を台帳に反映する
            </button>
          ))}
        </div>
        {stored.filter((r) => r.appliedAt).map((r) => (
          <span key={`s-${r.role}`} className="faint">
            {appliedSummary(r, labelOf(r))}
            {editable && canCancel(r) && !canceling && (
              <>　<button type="button" className="linky" onClick={() => { setCanceling(true); setAppliedMsg(null); }}>清算を取り消す</button></>
            )}
          </span>
        ))}
        {canceling && (
          <SettlementCancel documentId={documentId} onClose={() => setCanceling(false)}
                            onDone={(msg) => { setCanceling(false); setAppliedMsg(msg); load(); onChanged?.(); }} />
        )}
        {appliedMsg && <div className="note ok">{appliedMsg}</div>}
        {applying && (
          <RoleApply documentId={documentId} role={applying}
                     label={labelOf(stored.find((r) => r.role === applying)!)}
                     onClose={() => setApplying(null)}
                     onApplied={(msg) => { setApplying(null); setAppliedMsg(msg); load(); onChanged?.(); }} />
        )}
      </div>
    );
  }
  return (
    <div className="note stack" style={{ gap: 8 }}>
      <b>役割（何のための文書か）</b>
      <span className="faint">保存しただけでは台帳（契約・条件・支払）は動きません。終了・不更新・期間変更・清算は保存後に「反映する」で当てます。反映済みの役割は直せません</span>
      <RolePicker value={draft} onChange={setDraft} defs={defs.roles} modes={defs.modes} conditionSource={{ documentId }} />
      {error && <div className="alert">{error}</div>}
      <div className="row">
        <button className="btn btn-sm primary" disabled={busy} onClick={() => void save()}>{busy ? "保存中…" : "保存"}</button>
        <button className="btn btn-sm" disabled={busy} onClick={() => { setEditing(false); setError(null); }}>やめる</button>
      </div>
    </div>
  );
}

/** 反映済みの役割の 1 行（何を作り、どこに当てたか）。 */
export function appliedSummary(r: StoredRole, label: string): string {
  const ref = (r.appliedRef ?? {}) as Record<string, any>;
  const when = r.appliedAt ? r.appliedAt.slice(0, 10) : "";
  const no = ref.agreementNo ?? (ref.agreementId ? `#${ref.agreementId}` : null);
  if (r.role === "termination") {
    return `${label}：${when} に反映。${no ?? ""} を ${ref.on ?? ""} で${ref.scope === "conditions" ? "一部の条件だけ" : ""}解除（解除合意 ${ref.terminationNo ?? "—"}）`;
  }
  if (r.role === "non_renewal") return `${label}：${when} に反映。${no ?? ""} は ${ref.currentEnd ?? "いまの期間"} の満了で終わる（更新しない）`;
  if (r.role === "term_change") {
    if (ref.scope === "conditions") {
      const n = Array.isArray(ref.conditions) ? ref.conditions.length : 0;
      return `${label}：${when} に反映。条件 ${n} 本の終了日を ${ref.newEnd ?? ""} に`;
    }
    return `${label}：${when} に反映。${no ?? ""} の終了日 ${ref.from ?? "—"} → ${ref.newEnd ?? ""}`;
  }
  if (r.role === "settlement" && ref.mode === "arrears") {
    const created = Array.isArray(ref.created) ? ref.created : [];
    const canceled = Array.isArray(ref.canceled) ? ref.canceled.length : 0;
    const offset = created.filter((c: any) => c.offsetPaidOn).length;
    const totals = Array.isArray(ref.totals) ? ref.totals.map((t: any) => `${t.currency} ${yenSigned(Number(t.net))}`).join("・") : "";
    return `${label}：${when} に反映。支払 ${canceled} 本を取り消し、${created.length} 本を立てた${offset ? `（うち相殺で決済 ${offset} 本）` : ""}${totals ? `。差額 ${totals}` : ""}`;
  }
  if (r.role === "settlement" && (ref.mode === "interim" || ref.mode === "final")) {
    const n = Array.isArray(ref.conditions) ? ref.conditions.length : 0;
    const amount = ref.amount == null ? "" : `清算金 ${Number(ref.amount).toLocaleString("ja-JP")}${ref.paymentNo ? `（${ref.paymentNo}）` : "（支払なし）"}`;
    return `${label}：${when} に反映。条件 ${n} 本を ${ref.throughOn ?? ""} まで清算済みに。${amount}${ref.mode === "final" ? "。条件を完了扱いに" : ""}`;
  }
  return `${label}：${when} に反映`;
}

/** 取り消せる反映（中間・最終清算）。未払金の清算は支払の画面で直す。 */
export const canCancel = (r: Pick<StoredRole, "role" | "appliedAt" | "appliedRef">) =>
  r.role === "settlement" && Boolean(r.appliedAt) && ["interim", "final"].includes(String(r.appliedRef?.mode ?? ""));

/** 当社から見た額（払う＝正）を言葉に。 */
export const yenSigned = (n: number) =>
  n === 0 ? "差額なし" : n > 0 ? `当社が払う ${n.toLocaleString("ja-JP")}` : `当社が受け取る ${(-n).toLocaleString("ja-JP")}`;

export interface ArrearsChoice { paymentId?: number | null; eventId?: number | null; action: "pay" | "reduce" | "waive"; amount?: number | null }
interface ArrearsRow {
  key: string; kind: "payment" | "event"; label: string; paymentNo: string | null; partyName: string;
  direction: "in" | "out"; currency: string; net: number; tax: number; withholding: number; dueOn: string | null;
  action: "pay" | "reduce" | "waive"; payNet: number; locked: string | null; problem: string | null;
}
interface ArrearsDraft {
  direction: "in" | "out"; partyName: string; currency: string; net: number; tax: number; withholding: number;
  dueOn: string | null; note: string; paidOn: string | null; from: string[];
}
export interface ArrearsPreview {
  rows: ArrearsRow[];
  cancel: Array<{ paymentId: number; paymentNo: string | null }>;
  keep: Array<{ paymentId: number; paymentNo: string | null; amendDue: string | null; dueOn: string | null }>;
  create: ArrearsDraft[];
  totals: Array<{ currency: string; net: number; gross: number }>;
  options: { merge: boolean; offset: boolean; dueOn: string | null; settleOn: string };
}

/** 画面の選び方を API の形に（払うのままの行も送る：下見のあとに増えた未払と区別するため）。 */
export function arrearsChoices(rows: ArrearsRow[], edits: Record<string, { action: ArrearsRow["action"]; amount: string }>): ArrearsChoice[] {
  return rows.map((r) => {
    const e = edits[r.key] ?? { action: r.action, amount: String(r.payNet) };
    const id = Number(r.key.slice(2));
    const amount = e.action === "reduce" ? Number(e.amount.replace(/[,，\s]/g, "")) : null;
    return { ...(r.key.startsWith("p:") ? { paymentId: id } : { eventId: id }), action: e.action,
             ...(amount !== null && Number.isFinite(amount) ? { amount } : {}) };
  });
}

interface ApplyLine { label: string; from: string | null; to: string | null; note?: string | null }
interface ApplyTarget { id: number; agreementNo: string | null; title: string }
export interface ApplyOutcome {
  role: RoleKey; roleLabel: string; documentNo: string | null;
  target: ApplyTarget | null; candidates: ApplyTarget[];
  lines: ApplyLine[]; warnings: string[];
  result: Record<string, unknown> | null; refused: string | null; applied: boolean;
  arrears?: ArrearsPreview;
  settle?: SettlePreview;
}

export interface SettlePreview {
  mode: "interim" | "final"; throughOn: string | null; amount: number | null;
  paymentDirection: "in" | "out" | null; currency: string | null;
  lines: Array<{ conditionId: number; label: string; recorded: number; paid: number; unpaid: number; unbilled: number;
                 openSchedules: number; laterEvents: number; share: number; adjustment: number }>;
  totals: { recorded: number; paid: number; unpaid: number; unbilled: number; openSchedules: number; adjustment: number };
}

const targetLabel = (t: ApplyTarget) => `${t.agreementNo ?? `#${t.id}`} ${t.title}`;

const searchAgreements = async (q: string): Promise<SearchOption[]> => {
  const r = await api.get<{ agreements: Array<{ id: number; agreementNo: string | null; title: string; kind: string; counterparty: { name: string } }> }>(
    `/agreements?q=${encodeURIComponent(q)}`);
  return r.agreements.filter((a) => a.kind === "master" || a.kind === "standalone")
    .map((a) => ({ value: String(a.id), label: `${a.agreementNo ?? `#${a.id}`} ${a.title}`, hint: a.counterparty?.name ?? null }));
};

/**
 * 反映の下見と確定。下見はサーバで同じ処理を走らせて戻したもの（断る言葉も結果も確定と同じ）。
 * 解除などは取り消せないので、何が変わるかを並べてから押させる。
 */
export function RoleApply(
  { documentId, role, label, onClose, onApplied }: {
    documentId: number; role: RoleKey; label: string; onClose: () => void; onApplied: (msg: string) => void;
  }
) {
  const [agreementId, setAgreementId] = useState<number | null>(null);
  const [preview, setPreview] = useState<ApplyOutcome | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** 未払金の清算：画面で選んだ扱い。sent は下見に使った値（確定は同じ値で送る）。 */
  const [edits, setEdits] = useState<Record<string, { action: ArrearsChoice["action"]; amount: string }>>({});
  const [opts, setOpts] = useState<{ merge: boolean; offset: boolean; dueOn: string } | null>(null);
  const [sent, setSent] = useState<Record<string, unknown> | undefined>(undefined);
  const [dirty, setDirty] = useState(false);

  useEffect(() => {
    setLoading(true); setError(null);
    api.post<ApplyOutcome>(`/documents/${documentId}/roles/${role}/preview`, { agreementId, settlement: sent })
      .then((r) => {
        setPreview(r); setDirty(false);
        if (r.arrears) {
          setEdits(Object.fromEntries(r.arrears.rows.map((x) => [x.key, { action: x.action, amount: String(x.payNet) }])));
          setOpts({ merge: r.arrears.options.merge, offset: r.arrears.options.offset, dueOn: r.arrears.options.dueOn ?? "" });
        }
      })
      .catch((e) => setError(e instanceof ApiError ? e.message : String(e)))
      .finally(() => setLoading(false));
  }, [documentId, role, agreementId, sent]);

  const settlementBody = () => (preview?.arrears && opts
    ? { items: arrearsChoices(preview.arrears.rows, edits), merge: opts.merge, offset: opts.offset, dueOn: opts.dueOn || null }
    : undefined);

  async function apply() {
    setBusy(true); setError(null);
    try {
      const r = await api.post<ApplyOutcome>(`/documents/${documentId}/roles/${role}/apply`, { agreementId, settlement: sent });
      const ref = (r.result ?? {}) as Record<string, any>;
      onApplied(role === "termination"
        ? `反映しました。解除合意 ${ref.terminationNo ?? ""} を作り、${r.lines.length} 本の条件を ${ref.on ?? ""} で終えました`
        : role === "settlement" && (ref.mode === "interim" || ref.mode === "final")
          ? `反映しました。${ref.throughOn ?? ""} まで清算済みにしました${ref.paymentNo ? `。清算金の支払 ${ref.paymentNo} を立てました` : ""}${ref.mode === "final" ? "。条件を完了扱いにしました" : ""}`
        : role === "settlement"
          ? `反映しました。支払 ${(ref.canceled ?? []).length} 本を取り消し、${(ref.created ?? []).length} 本を立てました`
          : `反映しました（${label}）`);
    } catch (e) { setError(e instanceof ApiError ? e.message : String(e)); }
    finally { setBusy(false); }
  }
  const edit = (key: string, p: Partial<{ action: ArrearsChoice["action"]; amount: string }>) => {
    setEdits((cur) => ({ ...cur, [key]: { ...(cur[key] ?? { action: "pay", amount: "" }), ...p } })); setDirty(true);
  };
  const a = preview?.arrears;

  const p = preview;
  return (
    <div className="note stack" style={{ gap: 8 }}>
      <b>「{label}」を台帳に反映する</b>
      {loading && <span className="faint">下見を作っています…</span>}
      {p && (<>
        <div className="row" style={{ gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <span className="faint">当てる契約</span>
          {p.target ? <b>{targetLabel(p.target)}</b> : <span className="warn">決まっていません</span>}
          {p.candidates.length > 1 && (
            <select value={agreementId ?? ""} aria-label="当てる契約"
                    onChange={(e) => setAgreementId(e.target.value ? Number(e.target.value) : null)}>
              <option value="">文書・条件から選ぶ</option>
              {p.candidates.map((c) => <option key={c.id} value={c.id}>{targetLabel(c)}</option>)}
            </select>
          )}
          <span style={{ minWidth: 260 }}>
            <SearchSelect value={agreementId ? String(agreementId) : ""} search={searchAgreements}
                          placeholder="ほかの契約を探す"
                          valueLabel={p.target && agreementId === p.target.id ? targetLabel(p.target) : null}
                          onChange={(value) => setAgreementId(value ? Number(value) : null)} />
          </span>
        </div>
        {a && opts && (
          <div className="stack" style={{ gap: 6 }}>
            <div className="tablewrap">
              <table>
                <thead><tr><th>未払</th><th>相手先</th><th>向き</th><th className="num">税抜</th><th>期日</th><th>扱い</th><th className="num">払う額（税抜）</th></tr></thead>
                <tbody>
                  {a.rows.map((r) => {
                    const e = edits[r.key] ?? { action: r.action, amount: String(r.payNet) };
                    return (
                      <tr key={r.key}>
                        <td>{r.paymentNo ?? <span className="faint">支払なし</span>} {r.label}
                          {(r.locked || r.problem) && <div className="faint warn">{r.locked ?? r.problem}</div>}</td>
                        <td>{r.partyName}</td>
                        <td>{r.direction === "out" ? "払う" : "受け取る"}</td>
                        <td className="num">{r.net.toLocaleString("ja-JP")}</td>
                        <td>{r.dueOn ?? "—"}</td>
                        <td>
                          <select value={e.action} aria-label={`${r.label}の扱い`} onChange={(ev) => edit(r.key, { action: ev.target.value as ArrearsChoice["action"] })}>
                            <option value="pay" disabled={Boolean(r.problem)}>払う</option>
                            <option value="reduce" disabled={Boolean(r.locked || r.problem)}>減額</option>
                            <option value="waive" disabled={Boolean(r.locked)}>免除</option>
                          </select>
                        </td>
                        <td className="num">
                          {e.action === "reduce"
                            ? <input inputMode="numeric" style={{ width: 110 }} value={e.amount} aria-label={`${r.label}の払う額`}
                                     onChange={(ev) => edit(r.key, { amount: ev.target.value })} />
                            : (e.action === "waive" ? 0 : r.net).toLocaleString("ja-JP")}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <div className="row" style={{ gap: 12, alignItems: "center", flexWrap: "wrap" }}>
              <label className="row" style={{ gap: 4 }}>
                <input type="checkbox" checked={opts.merge} onChange={(e) => { setOpts({ ...opts, merge: e.target.checked }); setDirty(true); }} />
                相手先ごとに 1 本にまとめる
              </label>
              <label className="row" style={{ gap: 4 }} title="受取と支払の小さいほうを清算日で決済済みにし、差額だけ振り込む・受け取る">
                <input type="checkbox" checked={opts.offset} onChange={(e) => { setOpts({ ...opts, offset: e.target.checked }); setDirty(true); }} />
                受取と支払を相殺する
              </label>
              <label className="row" style={{ gap: 4 }}>
                <span className="faint">清算金の期日</span>
                <input type="date" value={opts.dueOn} onChange={(e) => { setOpts({ ...opts, dueOn: e.target.value }); setDirty(true); }} />
              </label>
              <button type="button" className="btn btn-sm" disabled={loading || !dirty} onClick={() => setSent(settlementBody())}>
                この扱いで下見し直す
              </button>
            </div>
            {dirty && <span className="faint warn">扱いを変えました。「下見し直す」で結果を確かめてから反映してください</span>}
            <b>反映すると</b>
            <ul style={{ margin: 0, paddingLeft: 18 }}>
              {a.cancel.length > 0 && <li>取り消す支払：{a.cancel.map((c) => c.paymentNo ?? `#${c.paymentId}`).join("、")}</li>}
              {a.keep.length > 0 && <li>そのまま払う支払：{a.keep.map((k) => `${k.paymentNo ?? `#${k.paymentId}`}${k.amendDue ? `（期日を ${k.amendDue} に）` : ""}`).join("、")}</li>}
              {a.create.map((c, i) => (
                <li key={i}>
                  立てる支払：{c.partyName} に{c.direction === "out" ? "払う" : "受け取る"} {c.currency} {c.net.toLocaleString("ja-JP")}
                  （税 {c.tax.toLocaleString("ja-JP")}{c.withholding ? `・源泉 ${c.withholding.toLocaleString("ja-JP")}` : ""}）
                  {c.paidOn ? `・相殺で ${c.paidOn} に決済済み` : c.dueOn ? `・期日 ${c.dueOn}` : ""}
                </li>
              ))}
              {a.totals.map((t) => <li key={t.currency}><b>差額 {t.currency}：{yenSigned(t.net)}（税込 {yenSigned(t.gross)}）</b></li>)}
            </ul>
          </div>
        )}
        {p.settle && <SettleTable plan={p.settle} />}
        {!a && !p.settle && p.lines.length > 0 && (
          <div className="tablewrap">
            <table>
              <thead><tr><th>対象</th><th>いまの終了日</th><th>反映後</th><th></th></tr></thead>
              <tbody>
                {p.lines.map((l, i) => (
                  <tr key={i}><td>{l.label}</td><td>{l.from ?? "—"}</td><td>{l.to ?? "—"}</td><td className="faint">{l.note ?? ""}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {p.warnings.length > 0 && (
          <ul className="faint" style={{ margin: 0, paddingLeft: 18 }}>
            {p.warnings.map((w, i) => <li key={i}>{w}</li>)}
          </ul>
        )}
        {p.refused && <div className="alert">{p.refused}</div>}
      </>)}
      {error && <div className="alert">{error}</div>}
      <div className="row">
        <button className="btn btn-sm primary" disabled={busy || loading || !p || Boolean(p.refused) || dirty}
                onClick={() => void apply()}>
          {busy ? "反映中…" : "反映する（取り消せません）"}
        </button>
        <button className="btn btn-sm" disabled={busy} onClick={onClose}>やめる</button>
      </div>
    </div>
  );
}

/** 中間清算・最終清算の下見：条件ごとに 基準日までの実績の内訳と、清算金の按分・調整。 */
function SettleTable({ plan }: { plan: SettlePreview }) {
  const n = (v: number) => v.toLocaleString("ja-JP");
  const t = plan.totals;
  return (
    <div className="stack" style={{ gap: 6 }}>
      <span className="faint">
        {plan.mode === "final" ? "清算日" : "基準日"} {plan.throughOn ?? "—"} までの実績。未払（支払が立っているもの）は清算金に含めず別に払います
      </span>
      <div className="tablewrap">
        <table>
          <thead><tr>
            <th>条件</th><th className="num">実績</th><th className="num">支払済み</th><th className="num">未払（別に払う）</th>
            <th className="num">支払なし</th><th className="num">清算金</th><th className="num">調整</th><th>予定</th>
          </tr></thead>
          <tbody>
            {plan.lines.map((l) => (
              <tr key={l.conditionId}>
                <td>{l.label}</td><td className="num">{n(l.recorded)}</td><td className="num">{n(l.paid)}</td>
                <td className="num">{n(l.unpaid)}</td><td className="num">{n(l.unbilled)}</td>
                <td className="num"><b>{n(l.share)}</b></td>
                <td className="num">{l.adjustment ? `${l.adjustment > 0 ? "+" : ""}${n(l.adjustment)}` : "—"}</td>
                <td className="faint">{l.openSchedules ? `${l.openSchedules} 回を清算済みに` : ""}{l.laterEvents ? ` 後の実績 ${l.laterEvents} 件` : ""}</td>
              </tr>
            ))}
          </tbody>
          {plan.lines.length > 1 && (
            <tfoot><tr>
              <td>計</td><td className="num">{n(t.recorded)}</td><td className="num">{n(t.paid)}</td><td className="num">{n(t.unpaid)}</td>
              <td className="num">{n(t.unbilled)}</td><td className="num"><b>{n(plan.amount ?? 0)}</b></td>
              <td className="num">{t.adjustment ? n(t.adjustment) : "—"}</td><td />
            </tr></tfoot>
          )}
        </table>
      </div>
      <b>
        {(plan.amount ?? 0) > 0
          ? `清算金の支払を 1 本立てます：${plan.paymentDirection === "in" ? "受け取る" : "払う"} ${plan.currency ?? ""} ${n(plan.amount ?? 0)}（税抜。税・源泉・期日は実績から）`
          : "清算金 0：支払は立てません"}
      </b>
    </div>
  );
}

/**
 * 中間清算・最終清算の取り消し。下見（何が戻るか・断る理由）を見せ、理由を入れて確定する。
 * 清算金の支払・調整の実績を取り消し、清算済みの線を消し、最終清算で閉じた条件を開け直す。役割は未反映に戻る。
 */
export function SettlementCancel(
  { documentId, onClose, onDone }: { documentId: number; onClose: () => void; onDone: (msg: string) => void }
) {
  const [preview, setPreview] = useState<ApplyOutcome | null>(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api.post<ApplyOutcome>(`/documents/${documentId}/roles/settlement/cancel-preview`, {})
      .then(setPreview).catch((e) => setError(e instanceof ApiError ? e.message : String(e)));
  }, [documentId]);
  async function run() {
    setBusy(true); setError(null);
    try {
      const r = await api.post<ApplyOutcome>(`/documents/${documentId}/roles/settlement/cancel`, { reason: reason.trim() });
      const ref = (r.result ?? {}) as Record<string, any>;
      onDone(`清算を取り消しました${(ref.canceledPayments ?? []).length ? `（支払 ${(ref.canceledPayments as string[]).join("・")} を取り消し）` : ""}。役割は未反映に戻りました`);
    } catch (e) { setError(e instanceof ApiError ? e.message : String(e)); }
    finally { setBusy(false); }
  }
  const p = preview;
  return (
    <div className="note stack" style={{ gap: 8 }}>
      <b>清算を取り消す</b>
      {!p && !error && <span className="faint">下見を作っています…</span>}
      {p && p.lines.length > 0 && (
        <div className="tablewrap">
          <table>
            <thead><tr><th>条件</th><th>いま</th><th>取り消すと</th><th></th></tr></thead>
            <tbody>{p.lines.map((l, i) => (
              <tr key={i}><td>{l.label}</td><td>{l.from ?? "—"}</td><td>{l.to ?? "—"}</td><td className="faint">{l.note ?? ""}</td></tr>
            ))}</tbody>
          </table>
        </div>
      )}
      {p && p.warnings.length > 0 && (
        <ul className="faint" style={{ margin: 0, paddingLeft: 18 }}>{p.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul>
      )}
      {p?.refused && <div className="alert">{p.refused}</div>}
      {p && !p.refused && (
        <label className="field">
          <span>取り消す理由</span>
          <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="覚書の金額を直すため など" />
        </label>
      )}
      {error && <div className="alert">{error}</div>}
      <div className="row">
        <button className="btn btn-sm primary" disabled={busy || !p || Boolean(p.refused) || !reason.trim()} onClick={() => void run()}>
          {busy ? "取り消し中…" : "清算を取り消す"}
        </button>
        <button className="btn btn-sm" disabled={busy} onClick={onClose}>やめる</button>
      </div>
    </div>
  );
}
