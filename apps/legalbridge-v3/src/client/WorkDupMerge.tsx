import { useEffect, useState } from "react";
import { api, ApiError } from "./api.js";
import { defaultKeep, type DupGroup } from "../server/works/dedupe.js";
import type { WorkMergePreview } from "../server/works/write-service.js";

/**
 * まとめて直す › 重複した作品の統合。
 *
 * 置いた作品と題名（比べる形：全角半角・空白・記号をそろえたもの）が同じ作品を組にして出す。残す側を選び、
 * 下見（条件・実績・刊行物・CID・クレジットなど、移るものの数と止める理由・注意）を見てから統合する。
 * 統合は作品の統合（/works/:id/merge）そのもの。取り消しは作品の画面の「統合を取り消す」。
 * 題名が違う重複は「組み合わせを選んで統合」で、置いた作品どうしを選んで統合する。
 */

interface Plan { intoId: number; fromIds: number[] }

const movesText = (p: WorkMergePreview) => {
  const m = p.moves;
  return [
    m.conditions ? `条件 ${m.conditions}` : "", m.events ? `実績 ${m.events}` : "", m.editions ? `刊行物 ${m.editions}` : "",
    m.codes ? `CID ${m.codes}` : "", m.credits ? `クレジット ${m.credits}` : "", m.parts ? `パート ${m.parts}` : "",
    m.matters ? `案件 ${m.matters}` : "", m.links ? `案件の繋がり ${m.links}` : "", m.lineage ? `系譜 ${m.lineage}` : ""
  ].filter(Boolean).join("・") || "移るものはありません";
};

export function WorkDupMerge({ placed, works, version, onMerged, onPlace }: {
  placed: number[];
  /** 置いた作品（手で組み合わせを選ぶときの候補）。 */
  works: Array<{ id: number; workCode: string | null; title: string }>;
  version: number;
  /** 統合したら、置いた作品から消えた側を外し、残す側を置く。 */
  onMerged: (fromIds: number[], intoId: number, message: string) => void;
  onPlace: (id: number) => void;
}) {
  const [groups, setGroups] = useState<DupGroup[]>([]);
  const [plans, setPlans] = useState<Record<string, Plan>>({});
  const [previews, setPreviews] = useState<Record<string, WorkMergePreview[]>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [manual, setManual] = useState<{ from: string; into: string }>({ from: "", into: "" });

  useEffect(() => {
    if (!placed.length) { setGroups([]); return; }
    let live = true;
    api.get<{ groups: DupGroup[] }>(`/work-matrix/duplicates?ids=${placed.join(",")}`)
      .then((r) => {
        if (!live) return;
        setGroups(r.groups);
        setPlans(Object.fromEntries(r.groups.map((g) => {
          const intoId = defaultKeep(g.works);
          return [g.key, { intoId, fromIds: g.works.map((w) => w.id).filter((id) => id !== intoId) }];
        })));
        setPreviews({});
      })
      .catch((e: ApiError) => { if (live) setError(e.message); });
    return () => { live = false; };
  }, [placed.join(","), version]);

  async function preview(key: string, plan: Plan) {
    setBusy(true); setError(null);
    try {
      const list = await Promise.all(plan.fromIds.map((id) =>
        api.get<WorkMergePreview>(`/works/merge/preview?fromId=${id}&intoId=${plan.intoId}`)));
      setPreviews((p) => ({ ...p, [key]: list }));
    } catch (e) { setError((e as ApiError).message); } finally { setBusy(false); }
  }

  async function merge(key: string, plan: Plan) {
    const list = previews[key];
    if (!list || list.some((p) => p.blockers.length)) return;
    const into = list[0]!.into;
    const warn = list.flatMap((p) => p.warnings);
    if (!window.confirm(`${list.map((p) => `「${p.from.title}」（${p.from.workCode ?? `#${p.from.id}`}）`).join("・")} を\n` +
                        `「${into.title}」（${into.workCode ?? `#${into.id}`}）にまとめます。\n` +
                        `${list.map((p) => movesText(p)).join("／")}\n${warn.length ? `注意：${warn.join("／")}\n` : ""}` +
                        "取り消しは作品の画面の「統合を取り消す」からできます。よろしいですか？")) return;
    setBusy(true); setError(null);
    const done: number[] = [];
    try {
      for (const id of plan.fromIds) {
        await api.post(`/works/${id}/merge`, { intoId: plan.intoId });
        done.push(id);
      }
      onMerged(done, plan.intoId, `${done.length} 点を「${into.title}」にまとめました`);
    } catch (e) {
      setError(`${done.length ? `${done.length} 点はまとめました。` : ""}${(e as ApiError).message}`);
      if (done.length) onMerged(done, plan.intoId, `${done.length} 点を「${into.title}」にまとめました（途中で止まりました）`);
    } finally { setBusy(false); }
  }

  const manualKey = `manual:${manual.from}>${manual.into}`;
  const manualPlan: Plan | null = manual.from && manual.into && manual.from !== manual.into
    ? { intoId: Number(manual.into), fromIds: [Number(manual.from)] } : null;

  const block = (key: string, plan: Plan) => {
    const list = previews[key];
    const blocked = list?.some((p) => p.blockers.length);
    return (
      <div className="row" style={{ gap: 8, flexWrap: "wrap", alignItems: "flex-start" }}>
        <button className="btn btn-sm" disabled={busy || !plan.fromIds.length} onClick={() => void preview(key, plan)}>下見する</button>
        {list && (
          <div className="stack" style={{ gap: 2, flex: "1 1 360px" }}>
            {list.map((p) => (
              <div key={p.from.id}>
                <span className="code">{p.from.workCode ?? `#${p.from.id}`}</span> → <span className="code">{p.into.workCode ?? `#${p.into.id}`}</span>
                <span className="faint">　移るもの：{movesText(p)}</span>
                {p.blockers.map((b) => <div key={b} className="bad">止まる理由：{b}</div>)}
                {p.warnings.map((w) => <div key={w} style={{ color: "var(--warn, #a15c00)" }}>注意：{w}</div>)}
              </div>
            ))}
          </div>
        )}
        {list && <button className="btn btn-sm primary" disabled={busy || blocked} onClick={() => void merge(key, plan)}>
          {blocked ? "まとめられません" : `統合する（${plan.fromIds.length} 点）`}</button>}
      </div>
    );
  };

  if (!groups.length && works.length < 2) return null;
  return (
    <section className="stack mx-dups" style={{ gap: 6 }}>
      <b>重複した作品をまとめる <span className="faint" style={{ fontWeight: 400 }}>
        題名（全角半角・空白・記号をそろえたもの）が同じ作品。残す側を選び、下見を見てから統合する（条件・実績・刊行物・CID・クレジットなどが残す側へ移る）</span></b>
      {error && <div className="alert">{error}</div>}
      {!groups.length && <span className="faint">置いた作品に、題名が同じ作品はありません</span>}
      {groups.map((g) => {
        const plan = plans[g.key] ?? { intoId: g.works[0]!.id, fromIds: [] };
        const setPlan = (p: Plan) => { setPlans((x) => ({ ...x, [g.key]: p })); setPreviews((x) => { const n = { ...x }; delete n[g.key]; return n; }); };
        return (
          <div key={g.key} className="mx-group">
            <table className="mx-table">
              <thead><tr><th>残す</th><th>まとめる</th><th>作品</th><th className="num">条件</th><th /></tr></thead>
              <tbody>
                {g.works.map((w) => (
                  <tr key={w.id}>
                    <td><input type="radio" name={`keep-${g.key}`} checked={plan.intoId === w.id} aria-label={`${w.title} を残す`}
                               onChange={() => setPlan({ intoId: w.id, fromIds: g.works.map((x) => x.id).filter((id) => id !== w.id) })} /></td>
                    <td>{plan.intoId !== w.id && (
                      <input type="checkbox" checked={plan.fromIds.includes(w.id)} aria-label={`${w.title} をまとめる`}
                             onChange={(e) => setPlan({ ...plan, fromIds: e.target.checked ? [...plan.fromIds, w.id] : plan.fromIds.filter((x) => x !== w.id) })} />)}</td>
                    <td>{w.title} <span className="code faint">{w.workCode ?? `#${w.id}`}</span></td>
                    <td className="num">{w.conditionCount}</td>
                    <td>{!w.placed && <button className="linky" onClick={() => onPlace(w.id)}>表に置く</button>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {block(g.key, plan)}
          </div>
        );
      })}
      {works.length >= 2 && (
        <details>
          <summary className="faint">題名が違う重複は、組み合わせを選んで統合する</summary>
          <div className="row" style={{ gap: 8, flexWrap: "wrap", marginTop: 6 }}>
            <label>まとめる作品
              <select value={manual.from} onChange={(e) => setManual({ ...manual, from: e.target.value })}>
                <option value="">（選ぶ）</option>
                {works.map((w) => <option key={w.id} value={w.id}>{w.workCode ?? `#${w.id}`} {w.title}</option>)}
              </select></label>
            <span>→</span>
            <label>残す作品
              <select value={manual.into} onChange={(e) => setManual({ ...manual, into: e.target.value })}>
                <option value="">（選ぶ）</option>
                {works.filter((w) => String(w.id) !== manual.from).map((w) => <option key={w.id} value={w.id}>{w.workCode ?? `#${w.id}`} {w.title}</option>)}
              </select></label>
          </div>
          {manualPlan && block(manualKey, manualPlan)}
        </details>
      )}
    </section>
  );
}
