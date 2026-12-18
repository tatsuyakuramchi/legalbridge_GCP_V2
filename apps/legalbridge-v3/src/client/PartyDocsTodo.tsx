import { useEffect, useState } from "react";
import { api, ApiError } from "./api.js";
import { useReadOnly } from "./read-only.js";
import { DocOverlapPanels, DuplicateConditionPanels, type CheckCondition, type OverlapGroup } from "./ConditionUnify.js";
import { DocPeek } from "./DocPeek.js";
import { SendMany } from "./SendMany.js";
import { useDocPopupClosed } from "./DocPopup.js";
import { useMapLinks } from "./mapLinks.js";
import { openOrderLedger } from "./OrderLedgerTag.js";
import { openWorkPubLedger, openWorkRoyalty } from "./route.js";
import { defaultTermsTemplate } from "./PartyTermsCompose.js";
import { TermsBundlePanel } from "./TermsBundlePanel.js";
import type { DocumentSummary } from "../server/documents/repository.js";
import type { OutdatedDoc, TodoItem } from "../server/parties/doc-todo.js";
import { COAUTHOR_WORKS_HINT, crossMergeDocs, mergeGroups } from "../server/documents/merge-docs.js";

/**
 * 作業台 › 作る・送る。取引先 1 社の書類を、上から順に片づける。
 *
 *   ① まだ作っていない書類 … 条件・実績はあるのに文書が無いもの。「下書きを作る」で下書きにする
 *        （発注書は発注台帳、料率の計算書は台帳の画面で作るので、そこへ進む口を出す）
 *   ② 下書き（未決定）    … 1 通ずつポップアップで開いて、中身を確かめて決定する
 *   ③ 決定済み・未送付     … チェックして 1 通（メール）・1 封筒（CloudSign）で送る。古い版のひな形で決定した
 *        文書には印を出し、「新しいテンプレートで作り直す」で訂正版の下書き（現行の版）を ② に作る
 *
 *   まとめる … 同じひな形の出版の条件書・契約書が 2 通以上あれば、1 通にまとめた下書きを作る（②と③のあいだ）
 *
 * 文書はポップアップで開くので、この画面のまま続けて次へ進める。閉じたら一覧を読み直す。
 * 「無いもの」は GET /parties/:id/doc-todo、下書き・未送付は文書の一覧（/documents?partyId=&phase=）。
 */
type Channel = { channel: string; mode: "off" | "dry_run" | "live"; configured: boolean };
interface Todo {
  party: { id: number; name: string }; missing: TodoItem[]; outdated?: OutdatedDoc[];
  /** 重複した条件・同じ条件に付いた決定済みの文書（server/conditions/check-service.ts forParty）。 */
  unify?: { duplicates: Array<{ key: string; conditions: CheckCondition[] }>; docOverlaps: OverlapGroup[] };
}

/** 「下書きを作る」で済むか（そうでなければ、作る画面へ進む口）。 */
export const makesDraft = (item: Pick<TodoItem, "make">): boolean => item.make.type === "draft" || item.make.type === "pubDraft";
/** ボタンの名前（純粋関数）。 */
export function makeLabel(item: Pick<TodoItem, "make">): string {
  switch (item.make.type) {
    case "draft": case "pubDraft": return "下書きを作る";
    case "newOrderLedger": return "発注台帳を作って開く";
    case "openOrderLedger": return "発注台帳を開く";
    case "workRoyalty": return "許諾料の計算書を開く";
    case "workPubLedger": return "出版の台帳を開く";
    case "authorLedger": return "作家の台帳を開く";
  }
}

export function PartyDocsTodo({ partyId, onOpenDocument, onOpenDraft, onCompose, onOpenCondition }: {
  partyId: number;
  /** 文書をポップアップで開く（見る・送る）。 */
  onOpenDocument: (id: number) => void;
  /** 下書きを「直す」状態でポップアップに開く。 */
  onOpenDraft: (id: number) => void;
  /** 条件から発注台帳を作って開く（発注書）。 */
  onCompose: (conditionIds: number[], eventIds: number[], matterId: number | null, templateKey: string | null) => void;
  /** 条件明細を開く（重複した条件の欄から）。 */
  onOpenCondition?: (id: number) => void;
}) {
  const readOnly = useReadOnly();
  const links = useMapLinks();
  const [todo, setTodo] = useState<Todo | null>(null);
  const [drafts, setDrafts] = useState<DocumentSummary[]>([]);
  const [unsent, setUnsent] = useState<DocumentSummary[]>([]);
  const [picked, setPicked] = useState<Set<number> | null>(null);
  const [sending, setSending] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** 読み込みの失敗（作る・送るの失敗とは別に持つ。読み直しで作る側の結果を消さない）。 */
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [channels, setChannels] = useState<Channel[]>([]);
  const [isAdmin, setIsAdmin] = useState(true);
  const [version, setVersion] = useState(0);
  const reload = () => setVersion((v) => v + 1);
  useDocPopupClosed(reload);

  useEffect(() => {
    let live = true;
    Promise.all([
      api.get<Todo>(`/parties/${partyId}/doc-todo`),
      api.get<{ documents: DocumentSummary[] }>(`/documents?partyId=${partyId}&phase=draft`),
      api.get<{ documents: DocumentSummary[] }>(`/documents?partyId=${partyId}&phase=decided`)
    ]).then(([t, d, u]) => {
      if (!live) return;
      setTodo(t); setDrafts(d.documents);
      // 当社が出す文書だけ（相手から受け取った文書は送らない）。
      setUnsent(u.documents.filter((x) => !x.inbound));
      setLoadError(null);
    }).catch((e: ApiError) => { if (live) setLoadError(e.message); });
    return () => { live = false; };
  }, [partyId, version]);
  useEffect(() => {
    api.get<{ channels: Channel[] }>("/integrations").then((r) => setChannels(r.channels)).catch(() => setChannels([]));
    api.get<{ user?: { role: string } }>("/me").then((r) => setIsAdmin(r.user?.role === "admin" || r.user === undefined)).catch(() => undefined);
  }, []);

  /** 下書きを作る。検収書は契約の種類（請負・準委任）で分かれるので、分かれたぶんだけ作る。 */
  async function makeDrafts(item: TodoItem): Promise<number[]> {
    if (item.make.type === "pubDraft") {
      const t = await api.get<{ templates: Array<{ templateKey: string }> }>("/document-templates");
      const keys = t.templates.map((x) => x.templateKey).filter((k) => /^pub_license_terms/.test(k) || k === "pub_coauthor_license");
      const key = defaultTermsTemplate(keys, item.make.isV5, item.make.works, { hasMaster: item.make.hasMaster, coauthored: item.make.coauthored });
      const r = await api.post<{ id: number }>(`/agreement-map/parties/${partyId}/terms-draft`, { templateKey: key, conditionIds: item.conditionIds });
      return [r.id];
    }
    if (item.make.type !== "draft") return [];
    const inputs = (eventIds: number[]) => (eventIds.length ? { _eventIds: eventIds } : {});
    if (item.kind === "settlement") {
      const g = await api.post<{ groups: Array<{ templateKey: string; conditionIds: number[]; eventIds: number[] }> }>(
        "/documents/settlement-groups", { conditionIds: item.conditionIds, eventIds: item.eventIds });
      const ids: number[] = [];
      for (const x of g.groups) {
        const d = await api.post<{ id: number }>("/documents", { templateKey: x.templateKey, conditionIds: x.conditionIds, matterId: null,
                                                              eventIds: x.eventIds, manualInputs: inputs(x.eventIds) });
        ids.push(d.id);
      }
      return ids;
    }
    const d = await api.post<{ id: number }>("/documents", { templateKey: item.make.templateKey, conditionIds: item.conditionIds, matterId: null,
                                                          eventIds: item.eventIds, manualInputs: inputs(item.eventIds) });
    return [d.id];
  }

  async function run(items: TodoItem[], openFirst: boolean) {
    setError(null); setNotice(null);
    const made: number[] = [];
    const failed: string[] = [];
    for (const item of items) {
      setBusy(item.key);
      try { made.push(...await makeDrafts(item)); }
      catch (e) { failed.push(`${item.label}：${e instanceof ApiError ? e.message : String(e)}`); }
    }
    setBusy(null);
    if (failed.length) setError(`作れなかったものがあります。\n${failed.join("\n")}`);
    if (made.length) setNotice(`下書きを ${made.length} 通作りました。下の「下書き」から 1 通ずつ開いて、確かめて決定してください`);
    reload();
    if (openFirst && made.length === 1) onOpenDraft(made[0]);
  }

  /**
   * 古い版のひな形の文書を、新しい版で作り直す（訂正版の下書きを作る）。決定するまで元の版は有効。
   * 1 件なら作った下書きをそのまま開く。
   */
  async function remake(docs: OutdatedDoc[]) {
    setError(null); setNotice(null);
    const made: number[] = [];
    const failed: string[] = [];
    for (const o of docs) {
      setBusy(`remake-${o.documentId}`);
      try { made.push((await api.post<{ id: number }>(`/documents/${o.documentId}/remake-current`, {})).id); }
      catch (e) { failed.push(`${unsent.find((d) => d.id === o.documentId)?.documentNo ?? `#${o.documentId}`}：${e instanceof ApiError ? e.message : String(e)}`); }
    }
    setBusy(null);
    if (failed.length) setError(`作り直せなかったものがあります。\n${failed.join("\n")}`);
    if (made.length) setNotice(`新しいテンプレートの下書き（訂正版）を ${made.length} 通作りました。「下書き」から開いて確かめ、決定すると元の版と入れ替わります（番号は元のまま）`);
    reload();
    if (made.length === 1 && docs.length === 1) onOpenDraft(made[0]);
  }

  /** 1 通にまとめる：選んだ文書（ひな形ごと）。外したものは残す。 */
  const [mergeSkip, setMergeSkip] = useState<Set<number>>(new Set());
  /** ひな形の違う文書をまとめる：選んだ文書と、まとめ先のひな形。 */
  const [crossPick, setCrossPick] = useState<Set<number>>(new Set());
  const [crossTarget, setCrossTarget] = useState<string>("");
  async function merge(ids: number[], label: string, templateKey?: string) {
    const nos = ids.map((id) => [...drafts, ...unsent].find((d) => d.id === id)).map((d) => (d ? docNo(d) : ""));
    if (!window.confirm(`${label} ${ids.length} 通を 1 通にまとめた下書きを作ります。\n${nos.join("、")}\n\n`
      + (templateKey
        ? `・「${label}」の下書きになります。ほかのひな形の文書の中身（条件明細・作品）もこの 1 通に載ります\n`
          + "・決定済みの文書は、まとめた下書きを決定したときに退きます（番号は、同じひな形の決定済みの文書があればいちばん古いものを引き継ぎ、無ければ新しく取ります）\n"
          + "・ひな形ごとの手入力（特約・作品の行の著作権表示など）は、まとめ先のひな形の文書のものだけを引き継ぎます\n"
        : "・決定済みの文書は、まとめた下書きを決定したときに退きます（番号はいちばん古いものを引き継ぎます）\n")
      + "・下書きは、いま捨てます（中身はまとめた下書きに入ります）")) return;
    setError(null); setNotice(null); setBusy("merge");
    try {
      const r = await api.post<{ id: number; conditions: number; primaryNo: string | null; discarded: number[];
                                 kept: Array<{ id: number; message: string }>; rowsRebuilt: boolean }>(
        `/parties/${partyId}/merge-documents`, { documentIds: ids, ...(templateKey ? { templateKey } : {}) });
      setNotice([`1 通にまとめた下書きを作りました（条件 ${r.conditions} 本）。確かめて決定してください。`,
                 r.primaryNo ? `番号は ${r.primaryNo} を引き継ぎます。` : templateKey ? "番号は決定のときに新しく取ります。" : "",
                 r.rowsRebuilt ? "作品の行に手で入れた著作権表示・備考は引き継げなかったので、下書きで入れ直してください。" : "",
                 r.kept.length ? `捨てられなかった下書きが ${r.kept.length} 通あります（${r.kept.map((k) => `#${k.id}：${k.message}`).join("／")}）。` : ""]
        .filter(Boolean).join(""));
      setMergeSkip(new Set()); setCrossPick(new Set()); setCrossTarget(""); setPicked(null);
      reload();
      onOpenDraft(r.id);
    } catch (e) { setError(e instanceof ApiError ? e.message : String(e)); }
    finally { setBusy(null); }
  }

  function go(item: TodoItem) {
    const m = item.make;
    if (m.type === "newOrderLedger") onCompose(item.conditionIds, [], null, "purchase_order");
    else if (m.type === "openOrderLedger") openOrderLedger(m.orderId);
    else if (m.type === "workRoyalty") openWorkRoyalty(m.workId);
    else if (m.type === "workPubLedger") openWorkPubLedger(m.workId, { payeePartyId: partyId });
    else if (m.type === "authorLedger") links.royalty?.({ partyId, workId: m.workId });
  }

  const missing = todo?.missing ?? [];
  const draftable = missing.filter(makesDraft);
  const outdated = new Map((todo?.outdated ?? []).map((o) => [o.documentId, o]));
  /** まとめて作り直せるもの（まだ訂正版の下書きが無く、ここで作り直せるもの）。 */
  const remakeable = (todo?.outdated ?? []).filter((o) => !o.blocked && !o.reviseDraftId);
  // 送る文書は、何も選んでいなければ全部（開いた直後は全部にチェックが入っている）。
  // 訂正版の下書きがある文書は外しておく（作り直している最中の古い版を送らない）。
  const chosenIds = picked ?? new Set(unsent.filter((d) => !outdated.get(d.id)?.reviseDraftId).map((d) => d.id));
  const chosen = unsent.filter((d) => chosenIds.has(d.id));
  const toggle = (id: number) => { const n = new Set(chosenIds); if (n.has(id)) n.delete(id); else n.add(id); setPicked(n); };
  const docNo = (d: DocumentSummary) => d.documentNo ?? `#${d.id}`;
  // 1 通にまとめられる組（同じひな形の出版の条件書・契約書が 2 通以上。訂正版の下書きが開いている文書は外す）。
  const groups = mergeGroups([...unsent, ...drafts],
                             (todo?.outdated ?? []).filter((o) => o.reviseDraftId).map((o) => o.documentId));
  // ひな形の違う文書どうしをまとめる候補（まとめられるひな形が 2 種類以上あるとき）。
  const cross = crossMergeDocs([...unsent, ...drafts],
                               (todo?.outdated ?? []).filter((o) => o.reviseDraftId).map((o) => o.documentId));
  const crossChosen = cross.filter((d) => crossPick.has(d.id));
  const crossTargets = [...new Map(crossChosen.map((d) => [d.templateKey!, d.templateLabel ?? d.templateKey!])).entries()];
  const crossKey = crossTargets.some(([k]) => k === crossTarget) ? crossTarget : "";
  const crossWorks = crossChosen.reduce((n, d) => n + d.conditionCount, 0);

  return (
    <div className="stack" style={{ gap: 12 }}>
      {loadError && <div className="alert">{loadError}</div>}
      {error && <div className="alert" style={{ whiteSpace: "pre-wrap" }}>{error}</div>}
      {notice && <div className="note ok">{notice}</div>}
      {!todo && !loadError && <div className="faint">読み込み中…</div>}

      <div className="panel">
        <div className="panel-hd">
          <h2>① まだ作っていない書類 <span className="faint num">{missing.length}</span></h2>
          <span className="faint">条件・実績はあるのに文書が無いもの</span>
          {draftable.length > 1 && !readOnly && (
            <button className="btn btn-sm primary" style={{ marginLeft: "auto" }} disabled={busy !== null}
                    onClick={() => void run(draftable, false)}>下書きをまとめて作る（{draftable.length} 件）</button>
          )}
        </div>
        <div className="panel-bd stack" style={{ gap: 6 }}>
          {todo && !missing.length && <div className="faint">作っていない書類はありません。</div>}
          {missing.map((item) => (
            <div key={item.key} className="row" style={{ gap: 8, alignItems: "baseline", flexWrap: "wrap" }}>
              <b>{item.label}</b>
              <span className="faint" style={{ flex: "1 1 240px", minWidth: 0 }}>{item.detail}</span>
              {makesDraft(item)
                ? <button className="btn btn-sm" disabled={readOnly || busy !== null} onClick={() => void run([item], true)}>
                    {busy === item.key ? "作っています…" : makeLabel(item)}
                  </button>
                : <button className="btn btn-sm" onClick={() => go(item)} title="この書類は台帳の画面で作ります（上の「← 前の画面へ戻る」でここへ戻れます）">
                    {makeLabel(item)} →
                  </button>}
            </div>
          ))}
          {missing.some((m) => m.make.type === "pubDraft" && !m.make.hasMaster && !m.make.coauthored) && (
            <div className="faint">出版の基本契約（出版許諾契約書）がまだありません。条件書の前に「契約・文書」タブで登録するか、下書きを作ってから基本契約を付けてください。</div>
          )}
        </div>
      </div>

      <div className="panel">
        <div className="panel-hd">
          <h2>② 下書き（未決定） <span className="faint num">{drafts.length}</span></h2>
          <span className="faint">開いて中身を確かめ、決定する。閉じるとここへ戻ります</span>
        </div>
        <div className="panel-bd stack" style={{ gap: 4 }}>
          {todo && !drafts.length && <div className="faint">下書きはありません。</div>}
          {drafts.map((d) => (
            <div key={d.id} className="row" style={{ gap: 8, alignItems: "center", flexWrap: "wrap" }}>
              <span className="code">{docNo(d)}</span>
              <span>{d.templateLabel ?? ""}</span>
              <span className="faint" style={{ flex: "1 1 200px", minWidth: 0 }}>{d.title ?? ""}</span>
              <DocPeek id={d.id} imported={d.imported} storageUrl={d.storageUrl} documentNo={d.documentNo} />
              <button className="btn btn-sm primary" onClick={() => onOpenDraft(d.id)}>開いて確認・決定</button>
            </div>
          ))}
        </div>
      </div>

      <TermsBundlePanel partyId={partyId} version={version} disabled={readOnly || busy !== null}
                        onError={(m) => setError(m)}
                        onMade={(id, note) => { setError(null); setNotice(note); setPicked(null); reload(); onOpenDraft(id); }} />

      {groups.length > 0 && (
        <div className="panel">
          <div className="panel-hd">
            <h2>1 通にまとめる</h2>
            <span className="faint">同じひな形の文書が 2 通以上あります。送る前に、全部の作品を載せた 1 通にできます</span>
          </div>
          <div className="panel-bd stack" style={{ gap: 10 }}>
            {groups.map((g) => {
              const ids = g.docs.filter((d) => !mergeSkip.has(d.id)).map((d) => d.id);
              const works = g.docs.filter((d) => !mergeSkip.has(d.id)).reduce((n, d) => n + d.conditionCount, 0);
              return (
                <div key={g.templateKey} className="stack" style={{ gap: 4 }}>
                  <div className="row" style={{ gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                    <b>{g.templateLabel}</b>
                    <span className="faint">{g.docs.length} 通</span>
                    <button className="btn btn-sm primary" style={{ marginLeft: "auto" }} disabled={readOnly || busy !== null || ids.length < 2}
                            onClick={() => void merge(ids, g.templateLabel)}>
                      {busy === "merge" ? "まとめています…" : `選んだ ${ids.length} 通を 1 通にまとめる`}
                    </button>
                  </div>
                  {g.docs.map((d) => (
                    <label key={d.id} className="row" style={{ gap: 8, alignItems: "center", flexWrap: "wrap", cursor: "pointer" }}>
                      <input type="checkbox" checked={!mergeSkip.has(d.id)} disabled={busy !== null}
                             onChange={() => setMergeSkip((p) => { const n = new Set(p); if (n.has(d.id)) n.delete(d.id); else n.add(d.id); return n; })} />
                      <DocPeek id={d.id} imported={d.imported} storageUrl={d.storageUrl} documentNo={d.documentNo} />
                      <span className="code">{docNo(d)}</span>
                      <span className={`tag ${d.status === "draft" ? "" : "warn"}`}>{d.status === "draft" ? "下書き" : "決定済み・未送付"}</span>
                      <span className="faint" style={{ flex: "1 1 200px", minWidth: 0 }}>{d.title ?? ""}（条件 {d.conditionCount} 本）</span>
                    </label>
                  ))}
                  {g.templateKey === "pub_coauthor_license" && works > COAUTHOR_WORKS_HINT * 2 && (
                    <div className="faint">作品が多くなります（条件 {works} 本）。共著用の契約書は {COAUTHOR_WORKS_HINT} 作品までが読みやすい目安です。超えるなら別紙形式の条件書をお勧めします。</div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {cross.length > 0 && (
        <div className="panel">
          <div className="panel-hd">
            <h2>ひな形の違う文書を 1 通にまとめる</h2>
            <span className="faint">条件書と共著用の契約書など、ひな形の違う文書を、どちらかのひな形の 1 通にできます（まだ送っていない文書だけ）</span>
          </div>
          <div className="panel-bd stack" style={{ gap: 4 }}>
            {cross.map((d) => (
              <label key={d.id} className="row" style={{ gap: 8, alignItems: "center", flexWrap: "wrap", cursor: "pointer" }}>
                <input type="checkbox" checked={crossPick.has(d.id)} disabled={busy !== null}
                       onChange={() => setCrossPick((p) => { const n = new Set(p); if (n.has(d.id)) n.delete(d.id); else n.add(d.id); return n; })} />
                <DocPeek id={d.id} imported={d.imported} storageUrl={d.storageUrl} documentNo={d.documentNo} />
                <span className="code">{docNo(d)}</span>
                <span className="tag">{d.templateLabel ?? d.templateKey}</span>
                <span className={`tag ${d.status === "draft" ? "" : "warn"}`}>{d.status === "draft" ? "下書き" : "決定済み・未送付"}</span>
                <span className="faint" style={{ flex: "1 1 200px", minWidth: 0 }}>{d.title ?? ""}（条件 {d.conditionCount} 本）</span>
              </label>
            ))}
            <div className="row" style={{ gap: 8, alignItems: "center", flexWrap: "wrap", marginTop: 6 }}>
              <span>まとめ先のひな形</span>
              <select value={crossKey} disabled={busy !== null || crossTargets.length === 0} onChange={(e) => setCrossTarget(e.target.value)}>
                <option value="">{crossTargets.length ? "選んでください" : "先に文書を選んでください"}</option>
                {crossTargets.map(([k, label]) => <option key={k} value={k}>{label}</option>)}
              </select>
              <button className="btn btn-sm primary" style={{ marginLeft: "auto" }}
                      disabled={readOnly || busy !== null || crossChosen.length < 2 || !crossKey}
                      onClick={() => void merge(crossChosen.map((d) => d.id), crossTargets.find(([k]) => k === crossKey)?.[1] ?? crossKey, crossKey)}>
                {busy === "merge" ? "まとめています…" : `選んだ ${crossChosen.length} 通を 1 通にまとめる`}
              </button>
            </div>
            {crossKey === "pub_coauthor_license" && crossWorks > COAUTHOR_WORKS_HINT * 2 && (
              <div className="faint">作品が多くなります（条件 {crossWorks} 本）。共著用の契約書は {COAUTHOR_WORKS_HINT} 作品までが読みやすい目安です。超えるなら別紙形式の条件書をお勧めします。</div>
            )}
          </div>
        </div>
      )}

      <div className="panel">
        <div className="panel-hd">
          <h2>③ 決定済み・未送付 <span className="faint num">{unsent.length}</span></h2>
          <span className="faint">チェックした文書を 1 通（メール）・1 封筒（CloudSign）で送る</span>
          {chosen.length > 0 && !sending && (
            <button className="btn btn-sm primary" style={{ marginLeft: "auto" }} disabled={readOnly} onClick={() => setSending(true)}>
              選んだ {chosen.length} 件を 1 通で送る
            </button>
          )}
        </div>
        <div className="panel-bd stack" style={{ gap: 4 }}>
          {todo && !unsent.length && <div className="faint">未送付の文書はありません。</div>}
          {remakeable.length > 0 && (
            <div className="note warn row" style={{ gap: 10, alignItems: "center", flexWrap: "wrap" }}>
              <span>古い版のテンプレートで決定した文書が {remakeable.length} 件あります。送る前に、新しいテンプレートで作り直せます（番号は元のまま）。</span>
              {remakeable.length > 1 && (
                <button className="btn btn-sm" disabled={readOnly || busy !== null} onClick={() => void remake(remakeable)}>
                  {busy?.startsWith("remake-") ? "作り直しています…" : `まとめて作り直す（${remakeable.length} 件）`}
                </button>
              )}
            </div>
          )}
          {unsent.length > 1 && (
            <div className="row" style={{ gap: 10 }}>
              <button className="linky" onClick={() => setPicked(new Set(unsent.map((d) => d.id)))}>すべて選ぶ</button>
              <button className="linky" onClick={() => setPicked(new Set())}>すべて外す</button>
            </div>
          )}
          {unsent.map((d) => (
            <label key={d.id} className="row" style={{ gap: 8, alignItems: "center", flexWrap: "wrap", cursor: "pointer" }}>
              <input type="checkbox" checked={chosenIds.has(d.id)} disabled={sending} onChange={() => toggle(d.id)} />
              <DocPeek id={d.id} imported={d.imported} storageUrl={d.storageUrl} documentNo={d.documentNo} />
              <button className="linky code" onClick={(e) => { e.preventDefault(); onOpenDocument(d.id); }}>{docNo(d)}</button>
              <span>{d.templateLabel ?? ""}</span>
              <span className="faint" style={{ flex: "1 1 200px", minWidth: 0 }}>{d.title ?? ""}</span>
              {(() => {
                const o = outdated.get(d.id);
                if (!o) return null;
                return <>
                  <span className="tag warn" title="決定したあとにテンプレートが改訂されています">旧テンプレート（版 {o.versionNo} → いま {o.currentVersionNo}）</span>
                  {o.reviseDraftId
                    ? <button className="btn btn-sm" onClick={(e) => { e.preventDefault(); onOpenDraft(o.reviseDraftId!); }}>作り直しの下書きを開く</button>
                    : o.blocked
                      ? <span className="faint">{o.blocked}</span>
                      : <button className="btn btn-sm" disabled={readOnly || busy !== null}
                                onClick={(e) => { e.preventDefault(); void remake([o]); }}>
                          {busy === `remake-${o.documentId}` ? "作り直しています…" : "新しいテンプレートで作り直す"}
                        </button>}
                </>;
              })()}
            </label>
          ))}
          {sending && chosen.length > 0 && (
            <SendMany title={`${todo?.party.name ?? "取引先"} へ ${chosen.length} 件を 1 通で送る`}
              documents={chosen.map((d) => ({ id: d.id, documentNo: d.documentNo, counterparty: d.counterparty, imported: d.imported, storageUrl: d.storageUrl }))}
              channels={channels} isAdmin={isAdmin} prefillSigners prefillMail
              onDone={() => { setSending(false); setPicked(null); reload(); }}
              onClose={() => setSending(false)} />
          )}
        </div>
      </div>

      {((todo?.unify?.docOverlaps.length ?? 0) > 0 || (todo?.unify?.duplicates.length ?? 0) > 0) && (
        <div className="panel">
          <div className="panel-hd">
            <h2>④ 整理（重なった文書・重複した条件）</h2>
            <span className="faint">この取引先の分だけ。全件は 監査 › 条件の点検</span>
          </div>
          <div className="panel-bd">
            {(todo?.unify?.docOverlaps.length ?? 0) > 0 && (
              <>
                <h3>同じ条件に決定済みの文書が 2 通以上</h3>
                <DocOverlapPanels groups={todo!.unify!.docOverlaps} readOnly={readOnly} onOpenDocument={onOpenDocument}
                                  onDone={reload} onNotice={setNotice} onError={setError} />
              </>
            )}
            {(todo?.unify?.duplicates.length ?? 0) > 0 && (
              <>
                <h3>重複した条件</h3>
                <DuplicateConditionPanels groups={todo!.unify!.duplicates} readOnly={readOnly}
                                          onOpenCondition={onOpenCondition ?? (() => undefined)}
                                          onDone={reload} onNotice={setNotice} onError={setError} />
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
