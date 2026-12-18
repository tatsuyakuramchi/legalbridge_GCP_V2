import { useEffect, useMemo, useState } from "react";
import { api, ApiError } from "./api.js";
import { defaultTermsTemplate } from "./PartyTermsCompose.js";

/**
 * 条件を選んで 1 通にまとめる（取引先 › 作る・送る。GET/POST /parties/:id/terms-bundle）。
 *
 * その人の出版の条件明細（その人が相手先の条件も、共著の取り分の条件も）を一覧に出し、選んだ条件を、選んだひな形の
 * 下書き 1 通に載せる。選ばなかった条件の文書はそのまま残る（例：作ってある共著用の契約書は残し、ほかを条件書 1 通に）。
 * 選んだ条件の決定済みの条件書・契約書は、条件明細がすべてまとめた紙に載っていれば、決定したときに退く
 * （一部の条件だけ選んだ文書は残る）。選んだ条件に開いている下書き（訂正版を含む）はいま捨てる。番号は新しく取る。
 * 共著用の契約書へは、その人に取り分のある条件だけ載せられる。
 */
export interface BundleRow {
  id: number; conditionNo: string | null; workId: number | null; workTitle: string | null; usageType: string | null;
  role: "own" | "share"; sharePpm: number | null; counterpartyName: string;
  terms: Array<{ id: number; documentNo: string | null; status: "issued" | "draft"; templateKey: string | null }>;
}
interface Preview { master: { isV5: boolean } | null; total: number; works: number; coauthored: boolean; rows: BundleRow[] }
const COAUTHOR_KEY = "pub_coauthor_license";
const USAGE: Record<string, string> = { pub_print: "紙", pub_digital: "電子", pub_sub_print: "紙（再許諾）", pub_sub_digital: "電子（再許諾）" };
const pct = (ppm: number | null) => (ppm === null ? "" : `${Math.round(ppm / 100) / 100}%`);
const docNo = (d: { id: number; documentNo: string | null }) => d.documentNo ?? `#${d.id}`;

/** そのひな形に載せられる条件か（共著用の契約書は、取り分のある条件だけ）。 */
export const bundleSelectable = (r: Pick<BundleRow, "role" | "sharePpm">, templateKey: string): boolean =>
  templateKey !== COAUTHOR_KEY || r.role === "share" || r.sharePpm !== null;

/**
 * 選んだ条件でまとめたときに起きること（純粋関数）。retire：決定で退く文書（その文書の条件がすべて選ばれている）。
 * keep：一部の条件だけ選んだので残る文書。drafts：いま捨てる下書き。
 */
export function bundleSelection(rows: BundleRow[], picked: ReadonlySet<number>, templateKey: string) {
  const chosen = rows.filter((r) => picked.has(r.id) && bundleSelectable(r, templateKey));
  const ids = new Set(chosen.map((r) => r.id));
  const retire: string[] = [], keep: string[] = [], drafts: number[] = [];
  const seen = new Set<number>();
  for (const r of chosen) for (const d of r.terms) {
    if (seen.has(d.id)) continue;
    seen.add(d.id);
    if (d.status === "draft") { drafts.push(d.id); continue; }
    const all = rows.filter((x) => x.terms.some((t) => t.id === d.id)).every((x) => ids.has(x.id));
    (all ? retire : keep).push(docNo(d));
  }
  return {
    conditionIds: chosen.map((r) => r.id), works: new Set(chosen.map((r) => r.workId ?? `c${r.id}`)).size,
    shared: chosen.filter((r) => r.role === "share").length, retire, keep, drafts: drafts.sort((a, b) => a - b)
  };
}

/** 確認の文（純粋関数）。 */
export function bundleConfirmText(label: string, s: ReturnType<typeof bundleSelection>): string {
  return [`選んだ条件明細 ${s.conditionIds.length} 本（${s.works} 作品${s.shared ? `。うち共著の取り分 ${s.shared} 本` : ""}）を、「${label}」の下書き 1 通にまとめます。`, "",
    s.retire.length ? `・決定したときに退く文書：${s.retire.join("、")}` : "・退く決定済みの文書はありません",
    ...(s.keep.length ? [`・残る文書（一部の条件だけ選んだため）：${s.keep.join("、")}`] : []),
    ...(s.drafts.length ? [`・いま捨てる下書き：${s.drafts.map((d) => `#${d}`).join("、")}（手で入れた内容は引き継ぎません）`] : []),
    "・選ばなかった条件の文書は、そのまま残ります",
    "・番号は、決定のときに新しく取ります。計算書・支払はそのまま残ります"].join("\n");
}

export function TermsBundlePanel({ partyId, version, disabled, onMade, onError }: {
  partyId: number; version: number; disabled: boolean;
  onMade: (id: number, note: string) => void; onError: (message: string) => void;
}) {
  const [targets, setTargets] = useState<Array<{ templateKey: string; label: string }>>([]);
  const [labels, setLabels] = useState<Record<string, string>>({});
  const [key, setKey] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    setPicked(new Set());
    Promise.all([
      api.get<{ templates: Array<{ templateKey: string; label: string }> }>("/document-templates"),
      api.get<Preview>(`/parties/${partyId}/terms-bundle`)
    ]).then(([t, base]) => {
      if (!live) return;
      const list = t.templates.filter((x) => /^pub_license_terms/.test(x.templateKey) || x.templateKey === COAUTHOR_KEY);
      setTargets(list);
      setLabels(Object.fromEntries(t.templates.map((x) => [x.templateKey, x.label])));
      setPreview(base);
      // 既定のひな形は、条件書を作るときと同じ決め方（基本契約の版・作品数・共著だけか）。
      setKey((cur) => cur || defaultTermsTemplate(list.map((x) => x.templateKey), base.master?.isV5 ?? false, base.works,
                                                  { hasMaster: Boolean(base.master), coauthored: base.coauthored }));
    }).catch(() => undefined);
    return () => { live = false; };
  }, [partyId, version]);

  const rows = preview?.rows ?? [];
  const sel = useMemo(() => bundleSelection(rows, picked, key), [rows, picked, key]);
  if (!preview || rows.length === 0) return null;
  const label = targets.find((t) => t.templateKey === key)?.label ?? key;
  const selectable = rows.filter((r) => bundleSelectable(r, key));
  const pick = (ids: number[]) => setPicked(new Set(ids));
  const toggle = (id: number) => setPicked((p) => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  // もう同じひな形の 1 通に、選んだ条件だけが載っている（まとめ直しても同じ）。
  const same = sel.conditionIds.length > 0 && sel.keep.length === 0 && sel.drafts.length === 0 && sel.retire.length === 1
    && rows.filter((r) => picked.has(r.id)).every((r) => r.terms.length === 1 && r.terms[0]!.templateKey === key);

  async function run() {
    if (!window.confirm(bundleConfirmText(label, sel))) return;
    setBusy(true);
    try {
      const r = await api.post<{ id: number; works: number; replaced: string[]; discarded: number[] }>(
        `/parties/${partyId}/terms-bundle`, { templateKey: key, conditionIds: sel.conditionIds });
      setPicked(new Set());
      onMade(r.id, `選んだ条件を 1 通にまとめた下書きを作りました（${r.works} 作品）。確かめて決定してください。`
        + (sel.retire.length ? `決定すると ${sel.retire.join("、")} が差し替え済みになります。` : ""));
    } catch (e) { onError(e instanceof ApiError ? e.message : String(e)); }
    finally { setBusy(false); }
  }

  return (
    <div className="panel">
      <div className="panel-hd">
        <h2>条件を選んで 1 通にまとめる</h2>
        <span className="faint">この人の出版の条件明細（共著の取り分も、それ以外も）から選んで、1 通の文書にします。選ばなかった条件の文書はそのまま残ります</span>
      </div>
      <div className="panel-bd stack" style={{ gap: 6 }}>
        <div className="row" style={{ gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <span>ひな形</span>
          <select aria-label="まとめるひな形" value={key} disabled={busy || disabled} onChange={(e) => setKey(e.target.value)}>
            {targets.map((t) => <option key={t.templateKey} value={t.templateKey}>{t.label}</option>)}
          </select>
          <button className="linky" disabled={busy} onClick={() => pick(selectable.map((r) => r.id))}>すべて選ぶ</button>
          <button className="linky" disabled={busy} onClick={() => pick(selectable.filter((r) => r.role === "share").map((r) => r.id))}>共著の取り分だけ</button>
          <button className="linky" disabled={busy} onClick={() => pick(selectable.filter((r) => r.role !== "share").map((r) => r.id))}>共著の取り分以外</button>
          <button className="linky" disabled={busy}
                  onClick={() => pick(selectable.filter((r) => !r.terms.some((d) => d.status === "issued" && d.templateKey === COAUTHOR_KEY)).map((r) => r.id))}>
            共著用の契約書に載っていないもの</button>
          <button className="linky" disabled={busy} onClick={() => pick([])}>すべて外す</button>
          <button className="btn btn-sm primary" style={{ marginLeft: "auto" }}
                  disabled={disabled || busy || !key || sel.conditionIds.length === 0 || same} onClick={() => void run()}>
            {busy ? "まとめています…" : `選んだ ${sel.conditionIds.length} 本を 1 通にまとめる`}
          </button>
        </div>
        <table className="table">
          <thead><tr><th style={{ width: 28 }}></th><th>作品</th><th>媒体</th><th>立場</th><th>今の文書</th></tr></thead>
          <tbody>
            {rows.map((r) => {
              const ok = bundleSelectable(r, key);
              return (
                <tr key={r.id} style={ok ? undefined : { opacity: 0.5 }}>
                  <td><input type="checkbox" aria-label={`${r.workTitle ?? ""} ${USAGE[r.usageType ?? ""] ?? ""}`} checked={ok && picked.has(r.id)}
                             disabled={!ok || busy} onChange={() => toggle(r.id)} /></td>
                  <td>{r.workTitle ?? "（作品なし）"} <span className="faint code">{r.conditionNo ?? ""}</span></td>
                  <td>{USAGE[r.usageType ?? ""] ?? r.usageType ?? ""}</td>
                  <td className="faint">{r.role === "share" ? `共著の取り分 ${pct(r.sharePpm)}（代表：${r.counterpartyName}）`
                    : r.sharePpm !== null ? `相手先（代表）・取り分 ${pct(r.sharePpm)}` : "相手先"}</td>
                  <td>
                    {r.terms.length === 0 && <span className="faint">なし</span>}
                    {r.terms.map((d) => (
                      <div key={d.id}><span className="code">{docNo(d)}</span>
                        <span className="faint" style={{ marginLeft: 6 }}>{labels[d.templateKey ?? ""] ?? ""}{d.status === "draft" ? "・下書き" : ""}</span></div>
                    ))}
                    {!ok && <div className="faint">共著用の契約書には載せられません（取り分のない条件）</div>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <div className="faint">
          {sel.conditionIds.length === 0 ? "まとめる条件を選んでください。"
            : same ? "選んだ条件は、もうこのひな形の 1 通にまとまっています。"
            : <>選んだ条件 {sel.conditionIds.length} 本・{sel.works} 作品{sel.shared ? `（うち共著の取り分 ${sel.shared} 本）` : ""}。
                {sel.retire.length > 0 && <> 決定で退く文書：{sel.retire.join("、")}。</>}
                {sel.keep.length > 0 && <> 残る文書（一部の条件だけ選んだため）：{sel.keep.join("、")}。</>}
                {sel.drafts.length > 0 && <> いま捨てる下書き：{sel.drafts.map((d) => `#${d}`).join("、")}。</>}</>}
          {key !== COAUTHOR_KEY && !preview.master && <> 基本契約がありません（条件書は基本契約の下で出す紙です。基本契約が無い共著だけの人は、共著用の契約書を選んでください）。</>}
        </div>
      </div>
    </div>
  );
}
