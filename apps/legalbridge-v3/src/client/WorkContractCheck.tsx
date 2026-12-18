import { useEffect, useMemo, useState } from "react";
import { api, ApiError } from "./api.js";
import { useReadOnly } from "./read-only.js";
import { allCoauthored, defaultTermsTemplate } from "./PartyTermsCompose.js";
import { STAGE_LABEL, type CheckPerson, type CheckWork, type ContractStage, type WorkContractCheck as Check } from "../server/works/contract-check.js";

/**
 * 作品ごとの契約の確認（文書 › 作品ごとの契約。server/works/contract-check.ts）。
 *
 * 出版の作品 × 契約書を結ぶ人（相手先と、共著の取り分の人）を 1 行ずつ並べ、その人宛ての条件書・契約書が
 * どこまで進んだか（未作成 → 下書き → 決定済み・未送付 → 送付済み・締結待ち → 締結済み）を出す。
 * 未作成の人を選んで、その人宛ての下書きをまとめて作る（同じ人の作品は 1 通にまとめる）。
 * 下書きは POST /agreement-map/parties/:id/terms-draft（取引先ごとの「作る・送る」と同じ）。中身は文書の画面で確かめて決定する。
 */
type Filter = "open" | ContractStage | "all";
const FILTERS: Array<[Filter, string]> = [
  ["open", "締結できていない"], ["none", "未作成"], ["draft", "下書き"], ["decided", "決定済み・未送付"],
  ["sent", "締結待ち"], ["signed", "締結済み"], ["all", "すべて"]
];
const TAG: Record<ContractStage, string> = { none: "tag danger", draft: "tag warn", decided: "tag warn", sent: "tag", signed: "tag ok" };
const NEXT: Record<ContractStage, string> = {
  none: "下書きを作る", draft: "開いて確かめ、決定する", decided: "開いて送る", sent: "締結（受領）を待つ。届いたら文書で受領を記録", signed: ""
};
const pct = (ppm: number | null) => (ppm === null ? "" : `${Math.round(ppm / 100) / 100}%`);
const norm = (s: string) => s.replace(/\s+/g, "").toLowerCase();

/** 絞り込み（純粋関数）。人の段階で見る：作品のうち、当てはまる人が 1 人でもいれば作品を出し、その人だけ並べる。 */
export function filterCheck(works: CheckWork[], filter: Filter, text: string, coauthoredOnly: boolean): CheckWork[] {
  const q = norm(text);
  const hit = (p: CheckPerson) => filter === "all" || (filter === "open" ? p.stage !== "signed" : p.stage === filter);
  return works
    .filter((w) => !coauthoredOnly || w.coauthored)
    .filter((w) => !q || norm(w.workTitle).includes(q) || w.people.some((p) => norm(p.partyName).includes(q)))
    .map((w) => ({ ...w, people: w.people.filter(hit) }))
    .filter((w) => w.people.length > 0);
}

/** 選んだ（作品 × 人）を、人ごとの下書き 1 通にまとめる（純粋関数）。 */
export function draftPlans(works: CheckWork[], picked: ReadonlySet<string>) {
  const byParty = new Map<number, { partyId: number; partyName: string; conditionIds: number[]; works: number; rows: Array<{ role: "own" | "share"; sharePpm: number | null }> }>();
  for (const w of works) for (const p of w.people) {
    if (!picked.has(`${w.workId}:${p.partyId}`) || !p.missingConditionIds.length) continue;
    const cur = byParty.get(p.partyId) ?? { partyId: p.partyId, partyName: p.partyName, conditionIds: [], works: 0, rows: [] };
    cur.conditionIds.push(...p.missingConditionIds); cur.works += 1;
    cur.rows.push(...p.conditions.filter((c) => p.missingConditionIds.includes(c.id)).map((c) => ({ role: c.role, sharePpm: c.sharePpm })));
    byParty.set(p.partyId, cur);
  }
  return [...byParty.values()].map((x) => ({ ...x, coauthored: allCoauthored(x.rows) }));
}

export function WorkContractCheck({ onOpenDocument, onOpenDraft }: {
  onOpenDocument?: (id: number) => void; onOpenDraft?: (id: number) => void;
}) {
  const readOnly = useReadOnly();
  const [data, setData] = useState<Check | null>(null);
  const [filter, setFilter] = useState<Filter>("open");
  const [text, setText] = useState("");
  const [coOnly, setCoOnly] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [made, setMade] = useState<Array<{ partyName: string; id?: number; error?: string }> | null>(null);

  async function load() {
    setBusy("読んでいます"); setError(null);
    try { setData(await api.get<Check>("/works-contract-check")); setPicked(new Set()); }
    catch (e) { setError(e instanceof ApiError ? e.message : String(e)); }
    finally { setBusy(null); }
  }
  useEffect(() => { void load(); }, []);

  const shown = useMemo(() => filterCheck(data?.works ?? [], filter, text, coOnly), [data, filter, text, coOnly]);
  const makeable = shown.flatMap((w) => w.people.filter((p) => p.missingConditionIds.length > 0).map((p) => `${w.workId}:${p.partyId}`));
  const plans = draftPlans(data?.works ?? [], picked);
  const toggle = (k: string) => setPicked((prev) => { const n = new Set(prev); if (n.has(k)) n.delete(k); else n.add(k); return n; });
  const people = (data?.works ?? []).flatMap((w) => w.people);
  const count = (s: ContractStage) => people.filter((p) => p.stage === s).length;

  async function make() {
    if (!plans.length || !data) return;
    if (!window.confirm(`${plans.length} 人宛ての下書きを作ります（同じ人の作品は 1 通にまとめます）。\n${plans.map((p) => `・${p.partyName}（${p.works} 作品）`).join("\n")}\n\n下書きは番号を取りません。中身を確かめてから決定してください。`)) return;
    setBusy("下書きを作っています"); setError(null); setMade(null);
    const out: Array<{ partyName: string; id?: number; error?: string }> = [];
    try {
      const t = await api.get<{ templates: Array<{ templateKey: string }> }>("/document-templates");
      const keys = t.templates.map((x) => x.templateKey).filter((k) => /^pub_license_terms/.test(k) || k === "pub_coauthor_license");
      for (const p of plans) {
        const master = data.masters[p.partyId] ?? null;
        const key = defaultTermsTemplate(keys, master?.isV5 ?? false, p.works, { hasMaster: Boolean(master), coauthored: p.coauthored });
        try {
          const r = await api.post<{ id: number }>(`/agreement-map/parties/${p.partyId}/terms-draft`, { templateKey: key, conditionIds: [...new Set(p.conditionIds)] });
          out.push({ partyName: p.partyName, id: r.id });
        } catch (e) { out.push({ partyName: p.partyName, error: e instanceof ApiError ? e.message : String(e) }); }
      }
      setMade(out);
      await load();
    } catch (e) { setError(e instanceof ApiError ? e.message : String(e)); }
    finally { setBusy(null); }
  }

  return (
    <div className="panel">
      <div className="panel-hd">
        <h2>作品ごとの契約の確認（出版）</h2>
        <span className="faint">作品ごとに、契約書を結ぶ人（相手先と共著者）1 人ずつの進み具合。未作成の人は、ここから下書きを作れます</span>
      </div>
      <div className="panel-bd stack">
        <div className="row" style={{ gap: 6, flexWrap: "wrap", alignItems: "center" }}>
          {FILTERS.map(([f, label]) => (
            <button key={f} type="button" className="chip" aria-pressed={filter === f} onClick={() => setFilter(f)}>
              {label}{f !== "open" && f !== "all" ? ` ${count(f)}` : f === "open" ? ` ${people.filter((p) => p.stage !== "signed").length}` : ""}
            </button>
          ))}
        </div>
        <div className="row" style={{ gap: 10, flexWrap: "wrap", alignItems: "center" }}>
          <input placeholder="作品名・人の名前で探す" value={text} onChange={(e) => setText(e.target.value)} style={{ minWidth: 240 }} />
          <label className="row" style={{ gap: 4, alignItems: "center" }}>
            <input type="checkbox" checked={coOnly} onChange={(e) => setCoOnly(e.target.checked)} />共著の作品だけ
          </label>
          <button className="btn btn-sm ghost" disabled={!!busy || !makeable.length}
                  onClick={() => setPicked(new Set(makeable))}>未作成をすべて選ぶ（{makeable.length}）</button>
          {picked.size > 0 && <button className="btn btn-sm ghost" disabled={!!busy} onClick={() => setPicked(new Set())}>外す</button>}
          <button className="btn btn-sm primary" style={{ marginLeft: "auto" }} disabled={readOnly || !!busy || !plans.length} onClick={() => void make()}>
            選んだ {plans.length} 人宛ての下書きを作る
          </button>
          <button className="btn btn-sm ghost" disabled={!!busy} onClick={() => void load()}>読み直す</button>
          {busy && <span className="faint">{busy}…</span>}
        </div>
        <div className="faint">
          数は「作品 × 人」。共著の作品は、相手先（代表）のほかに、取り分を直接払う共著者 1 人ずつにその人宛ての契約書が要ります
          （代表が分配する条件・許諾者経由の取り分の人は、代表の紙に入るので出しません）。
          締結済み＝受領の記録がある紙（CloudSign の締結を含む）・取り込んだ締結済みの紙・過去分として送付済みにした紙。
          ひな形は、基本契約が無く共著だけの人は共著用の出版許諾契約書、ほかは基本契約の版に合わせた条件書です。
        </div>
        {error && <div className="alert">{error}</div>}
        {made && (
          <div className="note ok">
            {made.filter((m) => m.id).length} 通の下書きを作りました。
            {made.filter((m) => m.id).map((m) => (
              <button key={m.id} className="linky" style={{ marginLeft: 8 }} onClick={() => (onOpenDraft ?? onOpenDocument)?.(m.id!)}>{m.partyName} の下書きを開く</button>
            ))}
            {made.filter((m) => m.error).map((m, i) => <div key={i} className="alert" style={{ marginTop: 4 }}>{m.partyName}：{m.error}</div>)}
          </div>
        )}
        {data && !shown.length && <div className="faint">当てはまる作品はありません。</div>}
        {shown.length > 0 && (
          <table className="table">
            <thead><tr><th style={{ width: 28 }}></th><th>作品</th><th>契約書を結ぶ人</th><th>進み具合</th><th>その人宛ての文書</th><th>次にすること</th></tr></thead>
            <tbody>
              {shown.map((w) => w.people.map((p, i) => {
                const k = `${w.workId}:${p.partyId}`;
                const canMake = p.missingConditionIds.length > 0;
                const master = data?.masters[p.partyId];
                return (
                  <tr key={k}>
                    <td>{canMake && <input type="checkbox" aria-label={`${w.workTitle} ${p.partyName}`} checked={picked.has(k)} disabled={!!busy} onChange={() => toggle(k)} />}</td>
                    {i === 0 && <td rowSpan={w.people.length} style={{ verticalAlign: "top", minWidth: 180 }}>
                      <b>{w.workTitle}</b>{w.coauthored && <span className="tag" style={{ marginLeft: 6 }}>共著</span>}
                      {w.representative && <div className="faint">代表が分配（共著者の分は代表の契約書に入ります）</div>}
                    </td>}
                    <td>
                      {p.partyName}
                      <span className="faint" style={{ marginLeft: 6 }}>
                        {p.role === "own" ? (w.coauthored ? "相手先（代表）" : "相手先") : `共著者${p.representatives.length ? `（代表：${p.representatives.join("、")}）` : ""}`}
                        {p.sharePpm !== null ? ` 取り分 ${pct(p.sharePpm)}` : ""}
                      </span>
                      {!master && !p.coauthored && p.stage === "none" && <span className="tag warn" style={{ marginLeft: 6 }}>基本契約なし</span>}
                    </td>
                    <td>
                      <span className={TAG[p.stage]}>{p.stage === "none" && p.docs.length > 0 ? "一部未作成" : STAGE_LABEL[p.stage]}</span>
                      {p.docs.length > 0 && p.missingConditionIds.length > 0 && <span className="faint" style={{ marginLeft: 6 }}>文書に載っていない条件 {p.missingConditionIds.length} 本</span>}
                    </td>
                    <td>
                      {p.docs.length === 0 && <span className="faint">なし</span>}
                      {p.docs.map((d) => (
                        <div key={d.id}>
                          <button className="linky code" onClick={() => (d.stage === "draft" ? onOpenDraft ?? onOpenDocument : onOpenDocument)?.(d.id)}>{d.documentNo ?? `下書き #${d.id}`}</button>
                          <span className="faint" style={{ marginLeft: 6 }}>{d.templateLabel ?? ""}・{STAGE_LABEL[d.stage]}</span>
                        </div>
                      ))}
                    </td>
                    <td className="faint">{p.docs.length > 0 && canMake ? "載っていない条件の下書きを作る（今ある下書きに足すなら、その下書きを開いて条件を足す）" : NEXT[p.stage]}</td>
                  </tr>
                );
              }))}
            </tbody>
          </table>
        )}
        {(data?.works ?? []).some((w) => w.people.some((p) => p.stage === "none" && !p.coauthored && !data!.masters[p.partyId])) && (
          <div className="faint">「基本契約なし」の人は、条件書の前に基本契約が要ります。文書 › まとめて作る なら、基本契約と条件書を一度に起こせます。</div>
        )}
      </div>
    </div>
  );
}
