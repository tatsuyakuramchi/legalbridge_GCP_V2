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
 * 清算の反映は第3段階。条件変更・地位承継・確認・その他は記録だけ。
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
  direction: "out" | "in";
  dueOn: string;
  /** 反映済み（直せない）。 */
  applied?: boolean;
  /** 反映済みの行の params（送るときそのまま返す）。 */
  rawParams?: Record<string, unknown>;
}

export interface StoredRole {
  role: RoleKey; effectiveOn: string | null; note: string | null;
  params: { scope?: "whole" | "conditions"; conditionIds?: number[]; newEnd?: string | null;
            settlement?: { mode: SettlementMode; throughOn?: string | null; amount?: number | null;
                           direction?: "in" | "out" | null; dueOn?: string | null } };
  appliedAt: string | null;
  appliedBy?: string | null;
  appliedRef?: Record<string, unknown> | null;
}

/** 台帳に反映する役割（サーバの APPLICABLE_ROLES と同じ）。ほかは記録だけ。 */
export const APPLICABLE: RoleKey[] = ["termination", "non_renewal", "term_change", "settlement"];
/** いま「反映する」を出す役割（清算は第3段階）。 */
export const APPLY_NOW: RoleKey[] = ["termination", "non_renewal", "term_change"];

export const blankRole = (role: RoleKey): RoleDraft => ({
  role, effectiveOn: "", note: "", scope: "whole", newEnd: "", mode: "final", amount: "", direction: "out", dueOn: ""
});

export const draftOf = (r: StoredRole): RoleDraft => ({
  ...blankRole(r.role),
  effectiveOn: r.effectiveOn ?? "", note: r.note ?? "",
  scope: r.params.scope ?? "whole", newEnd: r.params.newEnd ?? "",
  mode: r.params.settlement?.mode ?? "final",
  amount: r.params.settlement?.amount == null ? "" : String(r.params.settlement.amount),
  direction: r.params.settlement?.direction ?? "out",
  dueOn: r.params.settlement?.dueOn ?? "",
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
    if (d.role === "settlement") {
      const amount = d.amount.replace(/[,，\s]/g, "");
      params.settlement = {
        mode: d.mode,
        ...(d.mode !== "arrears" && d.effectiveOn ? { throughOn: d.effectiveOn } : {}),
        ...(amount !== "" ? { amount: Number(amount) } : {}),
        direction: d.direction,
        ...(d.dueOn ? { dueOn: d.dueOn } : {})
      };
    }
    return { role: d.role, effectiveOn: d.effectiveOn || null, params, note: d.note.trim() || null };
  });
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
  { value, onChange, defs, modes }: {
    value: RoleDraft[]; onChange: (next: RoleDraft[]) => void; defs: RoleDef[]; modes: ModeDef[];
  }
) {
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
                    <option value="conditions">文書に繋いだ条件だけ</option>
                  </select>
                </label>
              )}
              {v.role === "term_change" && (
                <label className="field">
                  <span>範囲</span>
                  <select value={v.scope} disabled={off} onChange={(e) => patch(v.role, { scope: e.target.value as "whole" | "conditions" })}>
                    <option value="whole">契約の終了日（合意更新）</option>
                    <option value="conditions">文書に繋いだ条件の終了日だけ</option>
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
    const pending = stored.filter((r) => !r.appliedAt && APPLY_NOW.includes(r.role));
    return (
      <div className="stack" style={{ gap: 6 }}>
        <div className="row" style={{ gap: 6, flexWrap: "wrap", alignItems: "center" }}>
          <span className="faint">役割</span>
          {stored.length
            ? <RoleBadges roles={stored.map((r) => ({ role: r.role, label: labelOf(r), applied: Boolean(r.appliedAt) }))} />
            : <span className="faint">なし</span>}
          {stored.map((r) => r.effectiveOn && (
            <span key={`d-${r.role}`} className="faint">{labelOf(r)} {r.effectiveOn}</span>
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
          <span key={`s-${r.role}`} className="faint">{appliedSummary(r, labelOf(r))}</span>
        ))}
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
      <span className="faint">保存しただけでは台帳（契約・条件・支払）は動きません。終了・不更新・期間変更は保存後に「反映する」で当てます。反映済みの役割は直せません</span>
      <RolePicker value={draft} onChange={setDraft} defs={defs.roles} modes={defs.modes} />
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
  return `${label}：${when} に反映`;
}

interface ApplyLine { label: string; from: string | null; to: string | null; note?: string | null }
interface ApplyTarget { id: number; agreementNo: string | null; title: string }
export interface ApplyOutcome {
  role: RoleKey; roleLabel: string; documentNo: string | null;
  target: ApplyTarget | null; candidates: ApplyTarget[];
  lines: ApplyLine[]; warnings: string[];
  result: Record<string, unknown> | null; refused: string | null; applied: boolean;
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

  useEffect(() => {
    setLoading(true); setError(null);
    api.post<ApplyOutcome>(`/documents/${documentId}/roles/${role}/preview`, { agreementId })
      .then(setPreview)
      .catch((e) => setError(e instanceof ApiError ? e.message : String(e)))
      .finally(() => setLoading(false));
  }, [documentId, role, agreementId]);

  async function apply() {
    setBusy(true); setError(null);
    try {
      const r = await api.post<ApplyOutcome>(`/documents/${documentId}/roles/${role}/apply`, { agreementId });
      const ref = (r.result ?? {}) as Record<string, any>;
      onApplied(role === "termination"
        ? `反映しました。解除合意 ${ref.terminationNo ?? ""} を作り、${r.lines.length} 本の条件を ${ref.on ?? ""} で終えました`
        : `反映しました（${label}）`);
    } catch (e) { setError(e instanceof ApiError ? e.message : String(e)); }
    finally { setBusy(false); }
  }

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
        {p.lines.length > 0 && (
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
        <button className="btn btn-sm primary" disabled={busy || loading || !p || Boolean(p.refused)}
                onClick={() => void apply()}>
          {busy ? "反映中…" : "反映する（取り消せません）"}
        </button>
        <button className="btn btn-sm" disabled={busy} onClick={onClose}>やめる</button>
      </div>
    </div>
  );
}
