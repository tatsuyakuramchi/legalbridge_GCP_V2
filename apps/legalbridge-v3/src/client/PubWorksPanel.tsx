import { useEffect, useMemo, useState } from "react";
import { api, ApiError } from "./api.js";
import { useDebounced } from "./ListTools.js";
import type { ConditionSummary } from "../server/core/model.js";
import type { MatrixSearchHit } from "../server/works/matrix.js";
import type { TitleNumbering } from "../server/documents/pub-terms.js";

/**
 * 出版の条件書の「作品一覧」と「作品名で足す」（文書の作成の、条件明細を選ぶ欄の上）。
 *
 * 条件明細の一覧（条件番号・条件名）だけでは、数十タイトルになるとどの作品が載っているか分からない。
 *   - 作品一覧：紙に出る No.・作品名・版元と、その作品で載せている条件明細。訂正版は訂正元の番号を引き継ぎ、
 *     足した作品は次の番号から（サーバの numberTitles。プレビューの pubTitles）。訂正元にあって外した作品は欠番として出す
 *   - 作品名で足す：作品を探して、その作品の出版の条件明細（取得・利用許諾・出版／出版の再許諾・今の版）をまとめて載せる。
 *     すでに載せている条件明細があれば、同じ相手先（許諾者）の条件だけ（条件書は許諾者 1 者につき 1 枚）
 */

const PUB_USAGES = new Set(["pub_print", "pub_digital", "pub_sub_print", "pub_sub_digital"]);
const USAGE_SHORT: Record<string, string> = { pub_print: "紙", pub_digital: "電子", pub_sub_print: "再許諾（紙）", pub_sub_digital: "再許諾（電子）" };
const pct = (ppm: number | null) => (ppm === null ? "" : `${Number((ppm / 10000).toFixed(4))}%`);

/** 作品の条件明細のうち、この条件書に載せられるもの（純粋関数）。相手先が決まっていればその相手先だけ。 */
export function pubConditionsToAdd(conds: ConditionSummary[], partyId: number | null): ConditionSummary[] {
  return conds.filter((c) => c.direction === "in" && c.kind === "license" && PUB_USAGES.has(String(c.usageType ?? ""))
    && (c.status === "active" || c.status === "scheduled")
    && (partyId === null || c.counterparty?.id === partyId));
}

export function PubWorksPanel({ numbering, picked, known, partyId, partyName, onAdd, onRemove }: {
  /** プレビューの一覧の番号（無ければまだ読み込み中）。 */
  numbering: TitleNumbering | null;
  picked: number[];
  /** 条件明細の候補（名前・利用形態を出すのに使う）。 */
  known: ConditionSummary[];
  /** いま載せている条件明細の相手先（許諾者）。作品名で足すときは、この相手先の条件だけ。 */
  partyId: number | null; partyName: string | null;
  onAdd: (conds: ConditionSummary[]) => void;
  onRemove: (conditionIds: number[]) => void;
}) {
  const [q, setQ] = useState("");
  const query = useDebounced(q.trim(), 300);
  const [hits, setHits] = useState<MatrixSearchHit[] | null>(null);
  const [busy, setBusy] = useState<number | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [fetched, setFetched] = useState<ConditionSummary[]>([]);
  const [open, setOpen] = useState(true);

  useEffect(() => {
    if (query.length < 1) { setHits(null); return; }
    let live = true;
    api.get<{ works: MatrixSearchHit[] }>(`/work-matrix/search?q=${encodeURIComponent(query)}`)
      .then((r) => { if (live) setHits(r.works); }).catch(() => { if (live) setHits([]); });
    return () => { live = false; };
  }, [query]);

  const byId = useMemo(() => new Map([...known, ...fetched].map((c) => [c.id, c])), [known, fetched]);
  const pickedSet = new Set(picked);
  const shownWorks = numbering?.titles ?? [];

  async function addWork(w: MatrixSearchHit) {
    setBusy(w.id); setNote(null);
    try {
      const r = await api.get<{ conditions: ConditionSummary[] }>(`/conditions?workId=${w.id}&direction=in&kind=license&limit=200`);
      const all = pubConditionsToAdd(r.conditions, null);
      const add = pubConditionsToAdd(r.conditions, partyId).filter((c) => !pickedSet.has(c.id));
      setFetched((prev) => [...prev.filter((p) => !r.conditions.some((c) => c.id === p.id)), ...r.conditions]);
      if (add.length) {
        onAdd(add);
        setNote(`「${w.title}」の条件明細 ${add.length} 本を載せました（${add.map((c) => USAGE_SHORT[c.usageType ?? ""] ?? "").join("・")}）`);
      } else if (all.length && partyId !== null && !all.some((c) => c.counterparty?.id === partyId)) {
        setNote(`「${w.title}」の出版の条件明細は、${partyName ?? "この許諾者"} のものではありません（${[...new Set(all.map((c) => c.counterparty?.name ?? "—"))].join("・")}）。条件書は許諾者 1 者につき 1 枚です`);
      } else if (all.length) {
        setNote(`「${w.title}」の条件明細はもう載っています`);
      } else {
        setNote(`「${w.title}」には出版（紙・電子・再許諾）の条件明細がありません。先に条件明細を登録してください`);
      }
    } catch (e) { setNote(e instanceof ApiError ? e.message : String(e)); }
    finally { setBusy(null); }
  }

  const condText = (id: number) => {
    const c = byId.get(id);
    if (!c) return `#${id}`;
    return `${c.conditionNo ?? `#${c.id}`} ${USAGE_SHORT[c.usageType ?? ""] ?? ""} ${pct(c.ratePpm)}`.trim();
  };

  return (
    <div className="stack pub-works" style={{ gap: 6, padding: "8px 10px", border: "1px solid var(--line)", borderRadius: 6 }}>
      <div className="row" style={{ gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        <b>作品一覧</b>
        <span className="faint">{shownWorks.length} 作品{numbering?.fixed ? "（訂正元の番号を引き継ぎ、足した作品は次の番号から）" : "（紙の No. はこの順）"}</span>
        <button type="button" className="linky" style={{ marginLeft: "auto" }} onClick={() => setOpen((v) => !v)}>{open ? "畳む" : "開く"}</button>
      </div>
      {open && (<>
        <div className="row" style={{ gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <span className="faint">作品名で足す</span>
          <input type="search" value={q} placeholder="作品名・作品コード・著者名で探す" style={{ flex: 1, minWidth: 220 }}
                 aria-label="作品名で足す" onChange={(e) => setQ(e.target.value)} />
          {partyName && <span className="faint">{partyName} の出版の条件明細を載せます</span>}
        </div>
        {hits && (
          <div className="stack" style={{ gap: 2, maxHeight: 200, overflow: "auto" }}>
            {hits.length === 0 && <span className="faint">見つかりません</span>}
            {hits.map((w) => (
              <div key={w.id} className="row" style={{ gap: 8, alignItems: "center" }}>
                <span>{w.title}</span>
                <span className="faint code">{w.workCode ?? ""}</span>
                {w.authors.length > 0 && <span className="faint">{w.authors.join("・")}</span>}
                <button type="button" className="btn btn-sm" style={{ marginLeft: "auto" }} disabled={busy !== null}
                        onClick={() => void addWork(w)}>{busy === w.id ? "読み込み中…" : "この作品を載せる"}</button>
              </div>
            ))}
          </div>
        )}
        {note && <div className="note">{note}</div>}
        {numbering === null && picked.length > 0 && <span className="faint">作品一覧を読み込み中…</span>}
        {shownWorks.length > 0 && (
          <table className="grid compact">
            <thead><tr><th style={{ width: 48 }}>No.</th><th>作品</th><th>載せている条件明細</th><th style={{ width: 70 }}></th></tr></thead>
            <tbody>
              {shownWorks.map((t) => (
                <tr key={`${t.no}-${t.title}-${t.publisher}`}>
                  <td className="code">{t.no}{t.isNew && numbering?.fixed && <div><span className="tag accent">追加</span></div>}</td>
                  <td>{t.title}{t.publisher && <div className="faint">{t.publisher} 版</div>}</td>
                  <td className="faint">{t.conditionIds.map(condText).join("／") || "（手で足した行）"}</td>
                  <td>{t.conditionIds.length > 0 && (
                    <button type="button" className="linky" onClick={() => onRemove(t.conditionIds)}
                            title="この作品の条件明細を外す（紙の一覧から消える。訂正版では番号は欠番になる）">外す</button>
                  )}</td>
                </tr>
              ))}
              {(numbering?.dropped ?? []).map((d) => (
                <tr key={`dropped-${d.no}`} className="faint">
                  <td className="code">{d.no}</td>
                  <td colSpan={3}>{d.title}{d.publisher ? `（${d.publisher} 版）` : ""}　— 訂正元にあって今回は載せていない作品（欠番。番号は振り直しません）</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </>)}
    </div>
  );
}
