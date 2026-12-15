import { Fragment, useEffect, useMemo, useState } from "react";
import { api, ApiError } from "./api.js";
import { useReadOnly } from "./read-only.js";
import type { EntityKind } from "./Relations.js";
import type { PartyTermsCondition, PartyTermsList } from "../server/agreements/party-terms.js";

/**
 * 取引先⇔基本契約 › 条件から条件書を作る。
 *
 * 作者（取引先）を選ぶと、その人の出版の条件を作品ごとに並べる：
 *   - その人が相手先の条件（単独の作品）
 *   - 共著の作品で、その人が取り分に入っている条件（相手先は代表。A-068）
 * その人宛ての条件書（決定済み・下書き）が出ているかの印を付け、チェックした条件で条件書の下書きを作って
 * 文書の画面で開く。共著の条件が入れば受取人（その人）宛て。サーバは GET/POST /agreement-map/parties/:id/terms-*。
 */

const USAGE_SHORT: Record<string, string> = { pub_print: "紙", pub_digital: "電子", pub_sub_print: "再許諾（紙）", pub_sub_digital: "再許諾（電子）" };
const pct = (ppm: number | null) => (ppm === null ? "—" : `${Number((ppm / 10000).toFixed(4))}%`);
const norm = (v: unknown) => String(v ?? "").normalize("NFKC").replace(/[\s　]/g, "").toLowerCase();
/** 別紙形式にする作品数の目安（サーバの PUB_TITLES_ANNEX_HINT と同じ）。 */
const ANNEX_HINT = 12;

export type TermsFilter = "all" | "missing" | "share";

/** 条件書が出ているか（決定済みがあれば済み。下書きだけなら作りかけ）。 */
export const termsState = (c: Pick<PartyTermsCondition, "terms">): "issued" | "draft" | "none" =>
  c.terms.some((d) => d.status === "issued") ? "issued" : c.terms.length ? "draft" : "none";

/** 一覧の絞り込み（純粋関数）。作品名・条件番号・代表の名前で探し、条件書なし／共著で絞る。 */
export function filterTermsRows(rows: PartyTermsCondition[], q: string, filter: TermsFilter): PartyTermsCondition[] {
  const key = norm(q);
  return rows.filter((c) => (filter === "all" || (filter === "missing" && termsState(c) !== "issued") || (filter === "share" && c.role === "share"))
    && (!key || norm(c.workTitle).includes(key) || norm(c.conditionNo).includes(key) || norm(c.name).includes(key) || norm(c.counterpartyName).includes(key)));
}

/** 作品ごとにまとめる（純粋関数）。作品の無い条件は条件ごと。並びは一覧の順。 */
export function groupByWork(rows: PartyTermsCondition[]): Array<{ key: string; title: string; conditions: PartyTermsCondition[] }> {
  const out = new Map<string, { key: string; title: string; conditions: PartyTermsCondition[] }>();
  for (const c of rows) {
    const key = c.workId ? `w${c.workId}` : `c${c.id}`;
    const g = out.get(key) ?? { key, title: c.workTitle ?? c.name, conditions: [] };
    g.conditions.push(c);
    out.set(key, g);
  }
  return [...out.values()];
}

/** 共著用の出版許諾契約書（別紙なし・基本契約なしの単体）。 */
export const COAUTHOR_KEY = "pub_coauthor_license";

/** 選んだ条件がどれも共著の作品か（純粋関数）。取り分に入っている条件（share）か、相手先でも取り分のある条件（own＋取り分）。 */
export const allCoauthored = (chosen: Array<Pick<PartyTermsCondition, "role" | "sharePpm">>): boolean =>
  chosen.length > 0 && chosen.every((c) => c.role === "share" || c.sharePpm !== null);

/**
 * 既定のひな形（純粋関数）。基本契約が V5 なら V5、作品が多ければ別紙形式（契約なしの一括と同じ決め方）。
 * 基本契約が無く、選んだ条件がどれも共著で、作品が目安以内なら、共著用の出版許諾契約書（1 通で済む）。
 */
export function defaultTermsTemplate(keys: string[], isV5: boolean, works: number,
                                     opts: { hasMaster?: boolean; coauthored?: boolean } = {}): string {
  const annex = works > ANNEX_HINT;
  if (opts.coauthored && opts.hasMaster === false && !annex && keys.includes(COAUTHOR_KEY)) return COAUTHOR_KEY;
  const want = isV5 ? (annex ? "pub_license_terms_v5_annex" : "pub_license_terms_v5") : (annex ? "pub_license_terms_v3_annex" : "pub_license_terms_v3");
  return keys.includes(want) ? want : keys[0] ?? want;
}

export function PartyTermsCompose({ partyId, onOpen, onOpenDocument, onChoose, onDoc }: {
  partyId: number;
  onOpen?: (kind: EntityKind, id: number) => void;
  /** 作った下書きを文書の画面で開く（直して決定する）。 */
  onOpenDocument?: (documentId: number) => void;
  /**
   * 文書の画面の ①（載せるものを選ぶ）で使うとき：下書きは作らず、選んだ条件を渡す（いま作っている文書に載せる）。
   * ひな形の欄と基本契約の行は出さない（文書の画面の側で決める）。
   */
  onChoose?: (chosen: PartyTermsCondition[]) => void;
  /** いま作っている文書に載せている条件（「載せ済み」と出し、選べなくする）。 */
  onDoc?: number[];
}) {
  const picking = Boolean(onChoose);
  const onDocSet = useMemo(() => new Set(onDoc ?? []), [onDoc]);
  const readOnly = useReadOnly();
  const [list, setList] = useState<PartyTermsList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState<TermsFilter>("missing");
  const [checked, setChecked] = useState<Set<number>>(new Set());
  const [templates, setTemplates] = useState<Array<{ templateKey: string; label: string }>>([]);
  const [templateKey, setTemplateKey] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    setList(null); setChecked(new Set()); setError(null);
    api.get<PartyTermsList>(`/agreement-map/parties/${partyId}/terms-conditions`)
      .then((r) => { if (live) setList(r); })
      .catch((e: ApiError) => { if (live) setError(e.message); });
    return () => { live = false; };
  }, [partyId]);
  useEffect(() => {
    if (picking) return;
    api.get<{ templates: Array<{ templateKey: string; label: string }> }>("/document-templates")
      .then((r) => setTemplates(r.templates.filter((t) => /^pub_license_terms/.test(t.templateKey) || t.templateKey === COAUTHOR_KEY)))
      .catch(() => setTemplates([]));
  }, [picking]);
  // 載せた条件は選びから外す（二重に載せない）。
  useEffect(() => {
    if (!onDocSet.size) return;
    setChecked((prev) => (([...prev].some((id) => onDocSet.has(id))) ? new Set([...prev].filter((id) => !onDocSet.has(id))) : prev));
  }, [onDocSet]);

  const rows = useMemo(() => filterTermsRows(list?.conditions ?? [], q, filter), [list, q, filter]);
  const groups = useMemo(() => groupByWork(rows), [rows]);
  const chosen = (list?.conditions ?? []).filter((c) => checked.has(c.id));
  const chosenWorks = new Set(chosen.map((c) => c.workId ?? `c${c.id}`)).size;
  const payee = chosen.some((c) => c.role === "share");
  const autoKey = defaultTermsTemplate(templates.map((t) => t.templateKey), Boolean(list?.master?.isV5), chosenWorks,
                                       { hasMaster: Boolean(list?.master), coauthored: allCoauthored(chosen) });
  const key = templateKey || autoKey;
  const all = list?.conditions ?? [];
  const tally = {
    all: all.length, share: all.filter((c) => c.role === "share").length,
    missing: all.filter((c) => termsState(c) !== "issued").length
  };

  const toggle = (ids: number[], on: boolean) => setChecked((prev) => {
    const n = new Set(prev);
    for (const id of ids) { if (onDocSet.has(id)) continue; if (on) n.add(id); else n.delete(id); }
    return n;
  });

  async function compose() {
    if (!chosen.length || !key) return;
    setBusy(true); setError(null);
    try {
      const r = await api.post<{ id: number }>(`/agreement-map/parties/${partyId}/terms-draft`,
        { templateKey: key, conditionIds: chosen.map((c) => c.id) });
      onOpenDocument?.(r.id);
    } catch (e) { setError(e instanceof ApiError ? e.message : String(e)); }
    finally { setBusy(false); }
  }

  if (!list) return error ? <div className="alert">{error}</div> : <div className="faint">読み込み中…</div>;
  return (
    <div className="stack" style={{ gap: 8 }}>
      {picking ? (
        <p className="faint" style={{ margin: 0 }}>
          {list.party.name} の出版の条件です（単独の作品と、共著で取り分に入っている作品）。チェックして「この文書に載せる」を押します。
          共著の条件が入れば受取人（{list.party.name}）宛てになります。
        </p>
      ) : (<>
      <p className="faint" style={{ margin: 0 }}>
        {list.party.name} の出版の条件です。単独の作品（相手先がこの人）と、共著の作品（相手先は代表で、この人が取り分に入っている条件）を並べます。
        チェックした条件で条件書の下書きを作り、文書の画面で開きます。共著の条件が入れば受取人（{list.party.name}）宛てになります。
      </p>
      <div className="row" style={{ gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        <span>基本契約：</span>
        {list.master
          ? <button className="linky code" onClick={() => onOpen?.("agreement", list.master!.id)}>{list.master.agreementNo ?? `#${list.master.id}`}</button>
          : <span className="faint">なし（決定で単体契約になります。先に基本契約を作るなら 運用 › 契約なし）</span>}
        {list.master && <span className="faint">{list.master.title}</span>}
      </div>
      </>)}
      {error && <div className="alert">{error}</div>}
      <div className="row" style={{ gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        <input type="search" value={q} placeholder="作品名・条件番号・代表の名前で探す" aria-label="条件を探す"
               style={{ flex: 1, minWidth: 200 }} onChange={(e) => setQ(e.target.value)} />
        <div className="chips" role="radiogroup" aria-label="絞り込み">
          {([["missing", `条件書なし ${tally.missing}`], ["share", `共著 ${tally.share}`], ["all", `すべて ${tally.all}`]] as const).map(([k, label]) => (
            <button key={k} type="button" className="chip" role="radio" aria-checked={filter === k} aria-pressed={filter === k}
                    onClick={() => setFilter(k)}>{label}</button>
          ))}
        </div>
      </div>
      <div style={{ maxHeight: 520, overflow: "auto" }}>
        <table className="grid compact">
          <thead>
            <tr>
              <th style={{ width: 28 }}>
                <input type="checkbox" aria-label="表示中をすべて選ぶ" disabled={!rows.length}
                       checked={rows.length > 0 && rows.every((c) => checked.has(c.id))}
                       onChange={(e) => toggle(rows.map((c) => c.id), e.target.checked)} />
              </th>
              <th>作品・条件</th><th>利用</th><th>料率</th><th>相手先</th><th>契約</th><th>この人宛ての条件書</th>
            </tr>
          </thead>
          <tbody>
            {groups.map((g) => (
              <Fragment key={g.key}>
                <tr className="group-row">
                  <td>
                    <input type="checkbox" aria-label={`${g.title} をすべて選ぶ`}
                           disabled={g.conditions.every((c) => onDocSet.has(c.id))}
                           checked={g.conditions.every((c) => checked.has(c.id) || onDocSet.has(c.id))}
                           onChange={(e) => toggle(g.conditions.map((c) => c.id), e.target.checked)} />
                  </td>
                  <td colSpan={6}>
                    <b>{g.title}</b>
                    {g.conditions.some((c) => c.role === "share") && <span className="tag accent" style={{ marginLeft: 6 }}>共著</span>}
                  </td>
                </tr>
                {g.conditions.map((c) => {
                  const st = termsState(c);
                  return (
                    <tr key={c.id}>
                      <td><input type="checkbox" aria-label={`${c.conditionNo ?? c.id} を選ぶ`}
                                 checked={checked.has(c.id) || onDocSet.has(c.id)} disabled={onDocSet.has(c.id)}
                                 onChange={(e) => toggle([c.id], e.target.checked)} /></td>
                      <td><button className="linky code" onClick={() => onOpen?.("condition", c.id)}>{c.conditionNo ?? `#${c.id}`}</button>
                        {c.status === "scheduled" && <span className="tag" style={{ marginLeft: 4 }}>予約</span>}
                        {onDocSet.has(c.id) && <span className="tag ok" style={{ marginLeft: 4 }}>載せ済み</span>}</td>
                      <td>{USAGE_SHORT[c.usageType ?? ""] ?? c.usageType ?? ""}</td>
                      <td>{pct(c.ratePpm)}{c.sharePpm !== null && <span className="faint">（この人 {pct(c.sharePpm)}）</span>}</td>
                      <td>{c.role === "share" ? <><span className="tag">代表</span> {c.counterpartyName}</> : <span className="faint">この人</span>}</td>
                      <td className="code faint">{c.agreementNo ?? (c.agreementId ? `#${c.agreementId}` : "契約なし")}</td>
                      <td>
                        {st === "none" && <span className="tag warn">なし</span>}
                        {c.terms.map((d) => (
                          <button key={d.id} className="linky code" style={{ marginRight: 6 }} onClick={() => onOpen?.("document", d.id)}>
                            {d.status === "draft" ? `下書き #${d.id}` : d.documentNo ?? `#${d.id}`}
                          </button>
                        ))}
                      </td>
                    </tr>
                  );
                })}
              </Fragment>
            ))}
            {!groups.length && (
              <tr><td colSpan={7} className="faint">
                {all.length ? "当たる条件がありません" : "この人の出版の条件（単独・共著の取り分）はありません"}
              </td></tr>
            )}
          </tbody>
        </table>
      </div>
      {picking ? (
      <div className="row" style={{ gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        <button type="button" className="btn primary" disabled={!chosen.length}
                onClick={() => { onChoose?.(chosen); setChecked(new Set()); }}>
          {chosen.length ? `選んだ ${chosenWorks} 作品（条件 ${chosen.length} 本）をこの文書に載せる` : "条件にチェックを付ける"}
        </button>
        {payee && <span className="faint">共著の条件が入るので、受取人（{list.party.name}）宛ての条件書になります</span>}
        {chosen.some((c) => termsState(c) === "issued") && <span className="tag warn">条件書の出ている条件が入っています（直すなら前の条件書の訂正版で）</span>}
      </div>
      ) : (
      <div className="row" style={{ gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        <label className="row" style={{ gap: 6, alignItems: "center" }}>
          <span>ひな形</span>
          <select value={key} onChange={(e) => setTemplateKey(e.target.value)} aria-label="条件書のひな形">
            {templates.map((t) => <option key={t.templateKey} value={t.templateKey}>{t.label}</option>)}
          </select>
        </label>
        <button className="btn primary" disabled={readOnly || busy || !chosen.length || !key} onClick={() => void compose()}>
          {busy ? "作っています…" : chosen.length ? `選んだ ${chosenWorks} 作品（条件 ${chosen.length} 本）で条件書の下書きを作る` : "条件にチェックを付ける"}
        </button>
        {payee && <span className="faint">共著の条件が入るので、受取人（{list.party.name}）宛ての{key === COAUTHOR_KEY ? "契約書" : "条件書"}になります</span>}
        {key === COAUTHOR_KEY && <span className="faint">共著用の出版許諾契約書：基本契約なしの 1 通で済みます（別紙なし。{ANNEX_HINT} 作品まで）</span>}
        {key === COAUTHOR_KEY && !allCoauthored(chosen) && chosen.length > 0 && <span className="tag warn">共著でない条件が入っています</span>}
        {key === COAUTHOR_KEY && chosenWorks > ANNEX_HINT && <span className="tag warn">{chosenWorks} 作品。別紙形式の条件書のほうが読みやすい数です</span>}
        {chosen.some((c) => termsState(c) === "issued") && <span className="tag warn">条件書の出ている条件が入っています（同じ条件の条件書が 2 枚になります。直すなら前の条件書の訂正版で）</span>}
      </div>
      )}
    </div>
  );
}
