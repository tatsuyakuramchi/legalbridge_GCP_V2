import { useEffect, useMemo, useRef, useState } from "react";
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
 *   - 作品名で足す：作品を探して、その作品の出版の条件明細（取得・利用許諾・出版／出版の再許諾・今の版）を載せる。
 *     当たった作品にチェックを付けてまとめて載せる。すでに載せている条件明細があれば、同じ相手先（許諾者）の条件だけ
 *     （条件書は許諾者 1 者につき 1 枚）。共著の作品（A-068）は、条件の相手先が代表でも、この文書の相手が
 *     取り分に入っていれば載せる。そのときは受取人をその人にする（受取人宛ての条件書。甲＝その人）
 *
 * 作品が数十になっても使えるように：探す欄は上に貼りつき、結果は一覧を押し下げずに重ねて出す。
 * 一覧は高さを決めて中でスクロールし、一覧の中を作品名・No. で探す・追加／欠番で絞る。上に件数を出す。
 */

const PUB_USAGES = new Set(["pub_print", "pub_digital", "pub_sub_print", "pub_sub_digital"]);
const USAGE_SHORT: Record<string, string> = { pub_print: "紙", pub_digital: "電子", pub_sub_print: "再許諾（紙）", pub_sub_digital: "再許諾（電子）" };
const pct = (ppm: number | null) => (ppm === null ? "" : `${Number((ppm / 10000).toFixed(4))}%`);
const norm = (v: unknown) => String(v ?? "").normalize("NFKC").replace(/[\s　]/g, "").toLowerCase();

/** 条件ごとの取り分に入っている人（共著。A-068）。条件 id → 人の id。 */
export type ShareHolders = Map<number, number[]>;

/**
 * 作品の条件明細のうち、この条件書に載せられるもの（純粋関数）。相手先が決まっていればその相手先の条件と、
 * その相手が取り分に入っている条件（共著の作品。条件の相手先は代表）。
 */
export function pubConditionsToAdd(conds: ConditionSummary[], partyId: number | null, holders: ShareHolders = new Map()): ConditionSummary[] {
  return conds.filter((c) => c.direction === "in" && c.kind === "license" && PUB_USAGES.has(String(c.usageType ?? ""))
    && (c.status === "active" || c.status === "scheduled")
    && (partyId === null || c.counterparty?.id === partyId || (holders.get(c.id) ?? []).includes(partyId)));
}

/** 相手先は別（代表）で、取り分にだけ入っている条件か（純粋関数）。載せるなら受取人宛ての条件書にする。 */
export const isShareOnly = (c: ConditionSummary, partyId: number | null, holders: ShareHolders = new Map()) =>
  partyId !== null && c.counterparty?.id !== partyId && (holders.get(c.id) ?? []).includes(partyId);

/** 作品を載せた結果（純粋関数）。載せる条件・理由。共著は、取り分で載せた条件があるか（coauthor）。 */
export type AddOutcome = { kind: "added"; conds: ConditionSummary[]; coauthor?: boolean } | { kind: "already" } | { kind: "other_party"; names: string[] } | { kind: "none" };
export function addOutcome(conds: ConditionSummary[], partyId: number | null, picked: Set<number>, holders: ShareHolders = new Map()): AddOutcome {
  const all = pubConditionsToAdd(conds, null);
  const mine = pubConditionsToAdd(conds, partyId, holders);
  const add = mine.filter((c) => !picked.has(c.id));
  if (add.length) {
    return add.some((c) => isShareOnly(c, partyId, holders)) ? { kind: "added", conds: add, coauthor: true } : { kind: "added", conds: add };
  }
  if (mine.length) return { kind: "already" };
  if (all.length) return { kind: "other_party", names: [...new Set(all.map((c) => c.counterparty?.name ?? "—"))] };
  return { kind: "none" };
}

/** 条件の取り分に入っている人を引く（共著。A-068）。取り分の無い条件は入れない。 */
async function shareHoldersOf(conditionIds: number[]): Promise<ShareHolders> {
  const ids = [...new Set(conditionIds)];
  const out: ShareHolders = new Map();
  for (let i = 0; i < ids.length; i += 200) {
    const r = await api.get<{ conditions: Array<{ id: number; distribution?: string | null; shares: Array<{ partyId: number; viaCounterparty?: boolean }> }> }>(
      `/conditions/shares?ids=${ids.slice(i, i + 200).join(",")}`);
    // 共著者宛てに載せられるのは、当社から直接払う取り分だけ。代表が分配する条件と、許諾者経由の人の分は
    // 相手先（代表・許諾者）の条件書に入る（party-terms.ts・missing-contracts.ts と同じ見方）。
    for (const c of r.conditions) {
      const holders = c.distribution === "representative" ? [] : c.shares.filter((x) => !x.viaCounterparty).map((x) => x.partyId);
      if (holders.length) out.set(c.id, holders);
    }
  }
  return out;
}

/** 一覧の絞り込み（純粋関数）。作品名・版元・No. で探し、追加／欠番で絞る。 */
export function filterWorks(numbering: TitleNumbering | null, q: string, tab: "all" | "new" | "gap") {
  const key = norm(q);
  const hit = (title: string, publisher: string, no: number) =>
    !key || norm(title).includes(key) || norm(publisher).includes(key) || String(no) === key;
  const titles = (numbering?.titles ?? []).filter((t) => (tab === "all" || (tab === "new" && t.isNew && numbering?.fixed)) && hit(t.title, t.publisher, t.no));
  const dropped = tab === "new" ? [] : (numbering?.dropped ?? []).filter((d) => hit(d.title, d.publisher, d.no));
  return { titles: tab === "gap" ? [] : titles, dropped };
}

export function PubWorksPanel({ numbering, picked, known, partyId, partyName, onAdd, onRemove, onPayee }: {
  /** プレビューの一覧の番号（無ければまだ読み込み中）。 */
  numbering: TitleNumbering | null;
  picked: number[];
  /** 条件明細の候補（名前・利用形態を出すのに使う）。 */
  known: ConditionSummary[];
  /**
   * この条件書の相手（受取人を選んでいればその人、無ければ載せている条件明細の相手先）。作品名で足すときは、
   * この相手の条件と、この相手が取り分に入っている共著の条件だけ。
   */
  partyId: number | null; partyName: string | null;
  onAdd: (conds: ConditionSummary[]) => void;
  onRemove: (conditionIds: number[]) => void;
  /** 共著の条件を取り分で載せたとき、受取人をその人にする（相手先＝代表の条件が混ざるので、受取人宛てでないと出せない）。 */
  onPayee?: (partyId: number) => void;
}) {
  const [q, setQ] = useState("");
  const query = useDebounced(q.trim(), 300);
  const [hits, setHits] = useState<MatrixSearchHit[] | null>(null);
  const [checked, setChecked] = useState<Set<number>>(new Set());
  /** 作品ごとの、載せようとした結果（載せた・載せ済み・別の許諾者・出版の条件なし）。 */
  const [outcomes, setOutcomes] = useState<Map<number, AddOutcome>>(new Map());
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [fetched, setFetched] = useState<ConditionSummary[]>([]);
  const [open, setOpen] = useState(true);
  const [listQ, setListQ] = useState("");
  const [tab, setTab] = useState<"all" | "new" | "gap">("all");
  const searchRef = useRef<HTMLDivElement | null>(null);
  // 相手（受取人）が替わったら、載せられるかの印は付け直す（別の許諾者だった作品が、取り分で載せられることがある）。
  useEffect(() => { setOutcomes(new Map()); }, [partyId]);

  useEffect(() => {
    if (query.length < 1) { setHits(null); return; }
    let live = true;
    api.get<{ works: MatrixSearchHit[] }>(`/work-matrix/search?q=${encodeURIComponent(query)}`)
      .then((r) => { if (live) { setHits(r.works); setChecked(new Set()); } }).catch(() => { if (live) setHits([]); });
    return () => { live = false; };
  }, [query]);
  // 結果の外を押したら閉じる（入力は残す。もう一度入力欄を押せば出る）。
  const [showHits, setShowHits] = useState(false);
  useEffect(() => { if (hits) setShowHits(true); }, [hits]);
  useEffect(() => {
    const away = (e: MouseEvent) => { if (searchRef.current && !searchRef.current.contains(e.target as Node)) setShowHits(false); };
    document.addEventListener("mousedown", away);
    return () => document.removeEventListener("mousedown", away);
  }, []);

  const byId = useMemo(() => new Map([...known, ...fetched].map((c) => [c.id, c])), [known, fetched]);
  const pickedSet = new Set(picked);
  /** いま載せている作品（載せている条件明細の作品）。結果に「載せ済み」と出す。 */
  const onDocWorks = new Set(picked.map((id) => byId.get(id)?.work?.id).filter((v): v is number => typeof v === "number"));
  const statusOf = (w: MatrixSearchHit): AddOutcome | null => outcomes.get(w.id) ?? (onDocWorks.has(w.id) ? { kind: "already" } : null);
  /** まだ載せていない・載せられる見込みの作品（載せ済み・別の許諾者・条件なしと分かった作品は選べない）。 */
  const selectable = (hits ?? []).filter((w) => !statusOf(w));

  async function addWorks(ids: number[]) {
    if (!ids.length) return;
    setBusy(true); setNote(null);
    try {
      const results = await Promise.all(ids.map((id) =>
        api.get<{ conditions: ConditionSummary[] }>(`/conditions?workId=${id}&direction=in&kind=license&limit=200`).then((r) => [id, r.conditions] as const)));
      // 共著の取り分（A-068）。条件の相手先が代表でも、この文書の相手が取り分に入っていれば載せられる。
      const holders = await shareHoldersOf(results.flatMap(([, cs]) => pubConditionsToAdd(cs, null).map((c) => c.id)));
      const next = new Map(outcomes);
      const toAdd: ConditionSummary[] = [];
      const seen = new Set(pickedSet);
      // 許諾者が決まっていなければ、最初に載せる作品の許諾者に合わせる（条件書は 1 者につき 1 枚）。
      let party = partyId;
      let coauthor = false;
      for (const [id, conds] of results) {
        if (party === null) party = pubConditionsToAdd(conds, null)[0]?.counterparty?.id ?? null;
        const o = addOutcome(conds, party, seen, holders);
        next.set(id, o);
        if (o.kind === "added") { for (const c of o.conds) { toAdd.push(c); seen.add(c.id); } if (o.coauthor) coauthor = true; }
      }
      setOutcomes(next);
      // 取り分で載せた共著の条件があれば、受取人をこの相手にする（甲＝この人。全体の料率とこの人の取り分を併記）。
      if (coauthor && party !== null) onPayee?.(party);
      setFetched((prev) => [...prev.filter((p) => !results.some(([, cs]) => cs.some((c) => c.id === p.id))), ...results.flatMap(([, cs]) => cs)]);
      setChecked(new Set());
      const added = results.filter(([id]) => next.get(id)?.kind === "added").length;
      const skipped = results.length - added;
      if (toAdd.length) onAdd(toAdd);
      setNote([added ? `${added} 作品（条件明細 ${toAdd.length} 本）を載せました。番号は一覧に出ます` : "",
               coauthor ? "共著の作品は取り分で載せました。受取人をこの人にしています（条件書は受取人宛て）" : "",
               skipped ? `${skipped} 作品は載せていません（結果の印を見てください）` : ""].filter(Boolean).join("。"));
    } catch (e) { setNote(e instanceof ApiError ? e.message : String(e)); }
    finally { setBusy(false); }
  }

  const condText = (id: number) => {
    const c = byId.get(id);
    if (!c) return `#${id}`;
    return `${USAGE_SHORT[c.usageType ?? ""] ?? ""} ${pct(c.ratePpm)}`.trim();
  };
  // 件数（紙・電子・再許諾・追加・欠番）。
  const all = numbering?.titles ?? [];
  const usageCount = (u: (x: string) => boolean) => all.filter((t) => t.conditionIds.some((id) => u(String(byId.get(id)?.usageType ?? "")))).length;
  const tally = {
    print: usageCount((u) => u === "pub_print"), digital: usageCount((u) => u === "pub_digital"),
    sub: usageCount((u) => u === "pub_sub_print" || u === "pub_sub_digital"),
    added: numbering?.fixed ? all.filter((t) => t.isNew).length : 0, gap: numbering?.dropped.length ?? 0
  };
  const shown = filterWorks(numbering, listQ, tab);
  const statusLabel = (s: AddOutcome | null) => !s ? null
    : s.kind === "added" ? <span className="tag ok">{s.coauthor ? "載せた（共著の取り分）" : "載せた"}</span>
    : s.kind === "already" ? <span className="tag">載せ済み</span>
    : s.kind === "other_party" ? <span className="tag warn" title={`許諾者：${s.names.join("・")}`}>別の許諾者</span>
    : <span className="tag warn">出版の条件なし</span>;

  return (
    <div className="pub-works stack" style={{ gap: 6 }}>
      <div className="row" style={{ gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        <b>作品一覧</b>
        <span className="tag accent">{all.length} 作品</span>
        <span className="faint">{numbering?.fixed ? "訂正元の番号を引き継ぎ、足した作品は次の番号から" : "紙の No. はこの順"}</span>
        <button type="button" className="linky" style={{ marginLeft: "auto" }} onClick={() => setOpen((v) => !v)}>{open ? "畳む" : "開く"}</button>
      </div>
      {open && (<>
        <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
          <span className="tag">紙 {tally.print}</span><span className="tag">電子 {tally.digital}</span>
          {tally.sub > 0 && <span className="tag">再許諾 {tally.sub}</span>}
          {tally.added > 0 && <span className="tag accent">追加 {tally.added}</span>}
          {tally.gap > 0 && <span className="tag">欠番 {tally.gap}</span>}
        </div>
        {/* 探す欄：一覧が伸びても見える位置に貼りつく。結果は一覧を押し下げずに重ねて出す。 */}
        <div className="pub-works-search" ref={searchRef}>
          <div className="row" style={{ gap: 8, alignItems: "center" }}>
            <input type="search" value={q} placeholder="作品名・作品コード・著者名で探して足す" style={{ flex: 1, minWidth: 200 }}
                   aria-label="作品名で足す" onChange={(e) => setQ(e.target.value)} onFocus={() => { if (hits) setShowHits(true); }}
                   onKeyDown={(e) => { if (e.key === "Escape") setShowHits(false); }} />
            {partyName && <span className="faint">{partyName} の分</span>}
          </div>
          {showHits && hits && (
            <div className="pub-works-drop" role="dialog" aria-label="探した作品">
              {hits.length === 0 && <div className="faint" style={{ padding: 8 }}>見つかりません</div>}
              <div className="pub-works-hits">
                {hits.map((w) => {
                  const s = statusOf(w);
                  const can = !s;
                  return (
                    <label key={w.id} className={`pub-works-hit${can ? "" : " done"}`}>
                      <input type="checkbox" disabled={!can || busy} checked={checked.has(w.id)}
                             onChange={(e) => setChecked((prev) => { const n = new Set(prev); if (e.target.checked) n.add(w.id); else n.delete(w.id); return n; })} />
                      <span style={{ flex: 1, minWidth: 0 }}>
                        <span>{w.title}</span>
                        <span className="faint code" style={{ marginLeft: 6 }}>{w.workCode ?? ""}</span>
                        {w.authors.length > 0 && <span className="faint" style={{ marginLeft: 6 }}>{w.authors.join("・")}</span>}
                      </span>
                      {statusLabel(s)}
                    </label>
                  );
                })}
              </div>
              {hits.length > 0 && (
                <div className="row pub-works-drop-foot" style={{ gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                  <button type="button" className="btn btn-sm primary" disabled={busy || !checked.size} onClick={() => void addWorks([...checked])}>
                    {busy ? "載せています…" : checked.size ? `${checked.size} 作品をまとめて載せる` : "作品にチェックを付ける"}
                  </button>
                  <button type="button" className="btn btn-sm" disabled={busy || !selectable.length}
                          onClick={() => setChecked(new Set(selectable.map((w) => w.id)))}>当たった作品をすべて選ぶ（{selectable.length}）</button>
                  <button type="button" className="linky" style={{ marginLeft: "auto" }} onClick={() => setShowHits(false)}>閉じる（Esc）</button>
                </div>
              )}
            </div>
          )}
        </div>
        {note && <div className="note">{note}</div>}
        {numbering === null && picked.length > 0 && <span className="faint">作品一覧を読み込み中…</span>}
        {(all.length > 0 || (numbering?.dropped.length ?? 0) > 0) && (<>
          <div className="row" style={{ gap: 6, alignItems: "center", flexWrap: "wrap" }}>
            <input type="search" value={listQ} placeholder="一覧の中を探す（作品名・版元・No.）" style={{ flex: 1, minWidth: 180 }}
                   aria-label="一覧の中を探す" onChange={(e) => setListQ(e.target.value)} />
            <div className="chips" role="radiogroup" aria-label="一覧の絞り込み">
              {([["all", "すべて"], ["new", "追加"], ["gap", "欠番"]] as const).map(([k, label]) => (
                <button key={k} type="button" className="chip" role="radio" aria-checked={tab === k} aria-pressed={tab === k} onClick={() => setTab(k)}>{label}</button>
              ))}
            </div>
          </div>
          {/* 一覧は高さを決めて中でスクロール（下の条件明細の欄・入力欄が遠くならない）。 */}
          <div className="pub-works-list">
            <table className="grid compact">
              <thead><tr><th style={{ width: 44 }}>No.</th><th>作品</th><th>載せている条件明細</th><th style={{ width: 44 }}></th></tr></thead>
              <tbody>
                {shown.titles.map((t) => (
                  <tr key={`${t.no}-${t.title}-${t.publisher}`}>
                    <td className="code">{t.no}{t.isNew && numbering?.fixed && <div><span className="tag accent">追加</span></div>}</td>
                    <td>{t.title}{t.publisher && <div className="faint">{t.publisher} 版</div>}</td>
                    <td className="faint">{t.conditionIds.map(condText).join("／") || "（手で足した行）"}</td>
                    <td>{t.conditionIds.length > 0 && (
                      <button type="button" className="linky" onClick={() => onRemove(t.conditionIds)}
                              title={`この作品の条件明細（${t.conditionIds.map((id) => byId.get(id)?.conditionNo ?? `#${id}`).join("・")}）を外す。紙の一覧から消え、訂正版では番号は欠番になる`}>外す</button>
                    )}</td>
                  </tr>
                ))}
                {shown.dropped.map((d) => (
                  <tr key={`dropped-${d.no}`} className="faint">
                    <td className="code">{d.no}</td>
                    <td colSpan={3}>{d.title}{d.publisher ? `（${d.publisher} 版）` : ""}　— 欠番（訂正元にあって今回は載せていない作品。戻せば No.{d.no}）</td>
                  </tr>
                ))}
                {!shown.titles.length && !shown.dropped.length && <tr><td colSpan={4} className="faint">当たる作品がありません</td></tr>}
              </tbody>
            </table>
          </div>
        </>)}
      </>)}
    </div>
  );
}
