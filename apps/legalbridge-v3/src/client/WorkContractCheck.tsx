import { useEffect, useMemo, useState } from "react";
import { api, ApiError } from "./api.js";
import { useReadOnly } from "./read-only.js";
import { openWorkRoyalty } from "./route.js";
import { allCoauthored, defaultTermsTemplate } from "./PartyTermsCompose.js";
import { CATEGORY_LABEL, PAY_LABEL, STAGE_LABEL, type CheckCategory, type CheckPerson, type CheckWork, type ContractStage, type PayStage, type WorkContractCheck as Check } from "../server/works/contract-check.js";

/**
 * 作品ごとの契約の確認（文書 › 作品ごとの契約。server/works/contract-check.ts）。
 *
 * 作品 × 契約書を結ぶ人 × 種類（出版・利用許諾・業務委託）を 1 行ずつ並べ、その人宛ての契約の紙（条件書・契約書・発注書）が
 * どこまで進んだか（未作成 → 下書き → 決定済み・未送付 → 送付済み・締結待ち → 締結済み）を出す。
 * 未作成の人を選んで、その人宛ての下書きをまとめて作る（同じ人の作品は 1 通にまとめる）。
 * 下書きは POST /agreement-map/parties/:id/terms-draft（取引先ごとの「作る・送る」と同じ）。中身は文書の画面で確かめて決定する。
 *
 * 続けて、その人 × その作品の実績が 計算書 → 支払 まで進んだかも並べる。計算書に載っていない実績があれば、
 * この画面のまま計算書の下書きを作り、紙を確かめて「決めて支払を立てる」（出版の台帳と同じ手順。/pub-ledger/statements）。
 * 決定済みで支払の無い計算書は「支払を立てる」（POST /documents/:id/payment）。
 *
 * まき直し：共著の人に旧い条件書・契約書が出ている行を選び、人ごとに共著用の出版許諾契約書 1 通へまき直す下書きを作る
 * （POST /works-contract-check/repaper。旧い文書が退くのは決定したとき）。
 * 差し替え：決定済みの契約の紙・検収書は、理由を書いて訂正版の下書きを作る（POST /documents/:id/reissue）。
 * 計算書は、結ばれた実績・条件・受取人を入れた訂正版を文書の画面で開く（/statement-documents/remake-info。決定で支払も立て直る）。
 */
type Filter = "todo" | "open" | ContractStage | "all";
export type PayFilter = "all" | PayStage;
const PAY_FILTERS: PayFilter[] = ["all", "statement", "draft", "unpaid", "planned", "paid", "noEvents"];
const PAY_TAG: Record<PayStage, string> = { noEvents: "tag", statement: "tag danger", draft: "tag warn", unpaid: "tag warn", planned: "tag", paid: "tag ok" };
/** まだ手を動かすことが残っているか（契約が締結まで行っていない・計算書か支払が立っていない実績がある）。 */
export const hasTodo = (p: Pick<CheckPerson, "stage" | "pay">): boolean =>
  p.stage !== "signed" || p.pay.stage === "statement" || p.pay.stage === "draft" || p.pay.stage === "unpaid";
const yen = (n: number | null | undefined) => (n === null || n === undefined ? "" : `¥${Math.round(n).toLocaleString("ja-JP")}`);
interface StatementDraft {
  documentId: number; workTitle: string; partyName: string;
  totals: { netExTax?: number; tax?: number; totalIncTax?: number; withholdingTax?: number; netTransfer?: number } | null;
  /** この画面で作った下書きか（やめたら捨てる）。前からある下書きは捨てない。 */
  fresh: boolean;
}
const FILTERS: Array<[Filter, string]> = [
  ["todo", "やることがある"], ["open", "締結できていない"], ["none", "未作成"], ["draft", "下書き"], ["decided", "決定済み・未送付"],
  ["sent", "締結待ち"], ["signed", "締結済み"], ["all", "すべて"]
];
const TAG: Record<ContractStage, string> = { none: "tag danger", draft: "tag warn", decided: "tag warn", sent: "tag", signed: "tag ok" };
const NEXT: Record<ContractStage, string> = {
  none: "下書きを作る", draft: "開いて確かめ、決定する", decided: "開いて送る", sent: "締結（受領）を待つ。届いたら文書で受領を記録", signed: ""
};
const pct = (ppm: number | null) => (ppm === null ? "" : `${Math.round(ppm / 100) / 100}%`);
const norm = (s: string) => s.replace(/\s+/g, "").toLowerCase();

/** 絞り込み（純粋関数）。人の段階で見る：作品のうち、当てはまる人が 1 人でもいれば作品を出し、その人だけ並べる。 */
/** 行の鍵（作品 × 人 × 種類）。 */
export const rowKey = (workId: number, p: Pick<CheckPerson, "partyId" | "category">): string => `${workId}:${p.partyId}:${p.category}`;
/** ここで下書きをまとめて作れる行（発注書は発注台帳で作る）。 */
const canDraft = (p: Pick<CheckPerson, "category" | "missingConditionIds">): boolean => p.category !== "order" && p.missingConditionIds.length > 0;
const LICENSE_TERMS_KEY = "individual_license_terms_v5";
/** 共著用の契約書にまき直せる行。 */
export const COAUTHOR_KEY = "pub_coauthor_license";
/**
 * まき直し先のひな形にまき直せる行（純粋関数）。共著用の契約書へは、共著の人の旧い条件書・契約書の行（サーバの判定）。
 * 出版の条件書のひな形へは、出版の行で、まき直し先と違うひな形の紙（決定済み・下書き）がある行（相手先だけの人も含む）。
 * 下書きしか無い行は、その下書きを捨てて、まき直し先のひな形で作り直す（下書きのひな形を替える）。
 */
export const canRepaper = (p: Pick<CheckPerson, "repaperConditionIds" | "category" | "docs" | "coauthored">, target: string = COAUTHOR_KEY): boolean =>
  target === COAUTHOR_KEY
    ? (p.repaperConditionIds ?? []).length > 0
      // 共著の人の、違うひな形の下書きだけがある行（下書きのひな形を替える）。
      || (p.category === "pub" && p.coauthored && p.docs.length > 0 && p.docs.every((d) => d.stage === "draft" && d.templateKey !== COAUTHOR_KEY))
    : p.category === "pub" && p.docs.some((d) => d.templateKey !== target) && !p.docs.some((d) => d.templateKey === target);
/** 差し替え（訂正版）をこの画面から出せる契約の紙。発注書は発注台帳から。下書きは開いて直す。 */
export const canReplace = (d: { stage: ContractStage; templateKey: string | null }): boolean =>
  d.stage !== "draft" && d.stage !== "none" && !/purchase_order$/.test(d.templateKey ?? "");

/** 選んだ（作品 × 人）のうち、まき直せる行を、人ごとの 1 通にまとめる（純粋関数）。 */
export function repaperPlans(works: CheckWork[], picked: ReadonlySet<string>, target: string = COAUTHOR_KEY) {
  const byParty = new Map<number, { partyId: number; partyName: string; workIds: number[]; docs: string[]; drafts: number[] }>();
  for (const w of works) for (const p of w.people) {
    if (!picked.has(rowKey(w.workId, p)) || !canRepaper(p, target)) continue;
    const cur = byParty.get(p.partyId) ?? { partyId: p.partyId, partyName: p.partyName, workIds: [], docs: [], drafts: [] };
    if (!cur.workIds.includes(w.workId)) cur.workIds.push(w.workId);
    // 開いている旧いひな形の下書き（差し替えの訂正版など）は、まき直すときに捨てる。
    for (const d of p.docs) {
      if (d.templateKey === target) continue;
      if (d.stage === "draft") { if (!cur.drafts.includes(d.id)) cur.drafts.push(d.id); continue; }
      const no = d.documentNo ?? `#${d.id}`; if (!cur.docs.includes(no)) cur.docs.push(no);
    }
    byParty.set(p.partyId, cur);
  }
  return [...byParty.values()];
}

export function filterCheck(works: CheckWork[], filter: Filter, text: string, coauthoredOnly: boolean, pay: PayFilter = "all",
                            category: CheckCategory | "all" = "all"): CheckWork[] {
  const q = norm(text);
  const hit = (p: CheckPerson) => (pay === "all" || p.pay.stage === pay) && (category === "all" || p.category === category)
    && (filter === "all" || (filter === "todo" ? hasTodo(p) : filter === "open" ? p.stage !== "signed" : p.stage === filter));
  return works
    .filter((w) => !coauthoredOnly || w.coauthored)
    .filter((w) => !q || norm(w.workTitle).includes(q) || w.people.some((p) => norm(p.partyName).includes(q)))
    .map((w) => ({ ...w, people: w.people.filter(hit) }))
    .filter((w) => w.people.length > 0);
}

/** 選んだ（作品 × 人 × 種類）を、人 × 種類ごとの下書き 1 通にまとめる（純粋関数）。業務委託（発注書）は入れない。 */
export function draftPlans(works: CheckWork[], picked: ReadonlySet<string>) {
  const byParty = new Map<string, { partyId: number; partyName: string; category: CheckCategory; conditionIds: number[]; works: number;
                                    rows: Array<{ role: "own" | "share"; sharePpm: number | null }> }>();
  for (const w of works) for (const p of w.people) {
    if (!picked.has(rowKey(w.workId, p)) || !canDraft(p)) continue;
    const key = `${p.partyId}:${p.category}`;
    const cur = byParty.get(key) ?? { partyId: p.partyId, partyName: p.partyName, category: p.category, conditionIds: [], works: 0, rows: [] };
    cur.conditionIds.push(...p.missingConditionIds); cur.works += 1;
    cur.rows.push(...p.conditions.filter((c) => p.missingConditionIds.includes(c.id)).map((c) => ({ role: c.role, sharePpm: c.sharePpm })));
    byParty.set(key, cur);
  }
  return [...byParty.values()].map((x) => ({ ...x, coauthored: allCoauthored(x.rows) }));
}

export function WorkContractCheck({ onOpenDocument, onOpenDraft, onCompose, onRemakeStatement }: {
  /** 計算書の訂正版を、実績・条件・受取人を入れて文書の画面で開く。 */
  onRemakeStatement?: (a: { documentIds: number[]; documentNos: string[]; templateKey: string | null;
                            conditionIds: number[]; eventIds: number[]; payeePartyId: number | null; partyId: number }) => void;
  onOpenDocument?: (id: number) => void; onOpenDraft?: (id: number) => void;
  /** 条件から発注台帳を作って開く（業務委託の発注書）。 */
  onCompose?: (conditionIds: number[], eventIds: number[], matterId: number | null, templateKey: string | null) => void;
}) {
  const readOnly = useReadOnly();
  const [data, setData] = useState<Check | null>(null);
  const [filter, setFilter] = useState<Filter>("todo");
  const [payFilter, setPayFilter] = useState<PayFilter>("all");
  const [category, setCategory] = useState<CheckCategory | "all">("all");
  const [payOn, setPayOn] = useState("");
  const [drawer, setDrawer] = useState<StatementDraft | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [coOnly, setCoOnly] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** まき直し先のひな形（出版の条件書・共著用の契約書）。 */
  const [targets, setTargets] = useState<Array<{ templateKey: string; label: string }>>([]);
  const [target, setTarget] = useState(COAUTHOR_KEY);
  useEffect(() => {
    api.get<{ templates: Array<{ templateKey: string; label: string }> }>("/document-templates")
      .then((t) => setTargets(t.templates.filter((x) => /^pub_license_terms/.test(x.templateKey) || x.templateKey === COAUTHOR_KEY)
        .sort((a, b) => Number(b.templateKey === COAUTHOR_KEY) - Number(a.templateKey === COAUTHOR_KEY))))
      .catch(() => undefined);
  }, []);
  const [made, setMade] = useState<Array<{ partyName: string; id?: number; error?: string }> | null>(null);

  async function load() {
    setBusy("読んでいます"); setError(null);
    try { setData(await api.get<Check>("/works-contract-check")); setPicked(new Set()); }
    catch (e) { setError(e instanceof ApiError ? e.message : String(e)); }
    finally { setBusy(null); }
  }
  useEffect(() => { void load(); }, []);

  const shown = useMemo(() => filterCheck(data?.works ?? [], filter, text, coOnly, payFilter, category), [data, filter, text, coOnly, payFilter, category]);
  const makeable = shown.flatMap((w) => w.people.filter(canDraft).map((p) => rowKey(w.workId, p)));
  const plans = draftPlans(data?.works ?? [], picked);
  const repaperable = shown.flatMap((w) => w.people.filter((p) => canRepaper(p, target)).map((p) => rowKey(w.workId, p)));
  const repapers = repaperPlans(data?.works ?? [], picked, target);
  const targetLabel = targets.find((t) => t.templateKey === target)?.label ?? "共著用の出版許諾契約書";
  const toggle = (k: string) => setPicked((prev) => { const n = new Set(prev); if (n.has(k)) n.delete(k); else n.add(k); return n; });
  const people = (data?.works ?? []).flatMap((w) => w.people);
  const count = (s: ContractStage) => people.filter((p) => p.stage === s).length;

  async function make() {
    if (!plans.length || !data) return;
    if (!window.confirm(`${plans.length} 通の下書きを作ります（同じ人の作品は 1 通にまとめます）。\n${plans.map((p) => `・${p.partyName}（${CATEGORY_LABEL[p.category]}・${p.works} 作品）`).join("\n")}\n\n下書きは番号を取りません。中身を確かめてから決定してください。`)) return;
    setBusy("下書きを作っています"); setError(null); setMade(null);
    const out: Array<{ partyName: string; id?: number; error?: string }> = [];
    try {
      const t = await api.get<{ templates: Array<{ templateKey: string }> }>("/document-templates");
      const keys = t.templates.map((x) => x.templateKey).filter((k) => /^pub_license_terms/.test(k) || k === "pub_coauthor_license");
      for (const p of plans) {
        const master = data.masters[p.partyId] ?? null;
        const conditionIds = [...new Set(p.conditionIds)];
        try {
          // 出版は出版の条件書・共著用の契約書。ほかの利用許諾は個別利用許諾条件書（共著の取り分の人は受取人宛て）。
          const r = p.category === "pub"
            ? await api.post<{ id: number }>(`/agreement-map/parties/${p.partyId}/terms-draft`, {
                templateKey: defaultTermsTemplate(keys, master?.isV5 ?? false, p.works, { hasMaster: Boolean(master), coauthored: p.coauthored }), conditionIds })
            : await api.post<{ id: number }>("/documents", {
                templateKey: LICENSE_TERMS_KEY, conditionIds, matterId: null,
                manualInputs: p.rows.some((x) => x.role === "share") ? { _payeePartyId: p.partyId } : {} });
          out.push({ partyName: p.partyName, id: r.id });
        } catch (e) { out.push({ partyName: p.partyName, error: e instanceof ApiError ? e.message : String(e) }); }
      }
      setMade(out);
      await load();
    } catch (e) { setError(e instanceof ApiError ? e.message : String(e)); }
    finally { setBusy(null); }
  }

  const fail = (e: unknown) => setError(e instanceof ApiError ? e.message : String(e));
  /** 選んだ人の旧い条件書・契約書を、人ごとに共著用の契約書 1 通へまき直す下書きを作る。 */
  async function repaper() {
    if (!repapers.length) return;
    if (!window.confirm(`${repapers.length} 人ぶん、「${targetLabel}」にまき直す下書きを作ります（同じ人の作品は 1 通にまとめます）。\n${repapers.map((p) => `・${p.partyName}（${p.workIds.length} 作品。${p.docs.length ? `今の文書：${p.docs.join("・")}` : "決定済みの文書なし（下書きのひな形を替えます）"}${p.drafts.length ? `。開いている下書き ${p.drafts.map((x) => `#${x}`).join("・")} は捨てます` : ""}）`).join("\n")}\n\n今の文書が差し替え済みになるのは、下書きを決定したときです。`)) return;
    setBusy("まき直しの下書きを作っています"); setError(null); setMade(null); setNotice(null);
    try {
      const r = await api.post<{ outcomes: Array<{ partyId: number; documentId?: number; error?: string }> }>(
        "/works-contract-check/repaper", { items: repapers.map((p) => ({ partyId: p.partyId, workIds: p.workIds })), discardDrafts: repapers.some((p) => p.drafts.length > 0), templateKey: target });
      setMade(r.outcomes.map((o) => ({ partyName: repapers.find((p) => p.partyId === o.partyId)?.partyName ?? "", id: o.documentId, error: o.error })));
      await load();
    } catch (e) { fail(e); }
    finally { setBusy(null); }
  }
  /** 決定済みの紙を差し替える（訂正版の下書きを作って開く。元の紙が退くのは決定したとき）。 */
  async function replaceDoc(d: { id: number; documentNo: string | null }) {
    const no = d.documentNo ?? `#${d.id}`;
    const reason = window.prompt(`${no} を差し替えます（訂正版の下書きを作ります。${no} が差し替え済みになるのは、下書きを決定したときです）。\n差し替える理由を書いてください。`, "");
    if (reason === null) return;
    if (!reason.trim()) { setError("差し替える理由を書いてください"); return; }
    setBusy("差し替えの下書きを作っています"); setError(null); setNotice(null);
    try {
      const r = await api.post<{ id: number }>(`/documents/${d.id}/reissue`, { reason: reason.trim() });
      setNotice(`${no} の差し替え（訂正版）の下書きを作りました。中身を直して決定してください。`);
      await load();
      (onOpenDraft ?? onOpenDocument)?.(r.id);
    } catch (e) { fail(e); }
    finally { setBusy(null); }
  }
  /** 計算書を作り直す（訂正版）。結ばれた実績・条件・受取人を入れて文書の画面へ。決定すると支払も立て直る。 */
  async function remakeStatement(p: CheckPerson, d: { id: number; documentNo: string | null }) {
    setError(null); setNotice(null);
    try {
      const r = await api.post<{ documentIds: number[]; documentNos: string[]; templateKey: string | null;
                                 conditionIds: number[]; eventIds: number[]; payeePartyId: number | null; blocked: string | null }>(
        "/statement-documents/remake-info", { documentIds: [d.id] });
      if (r.blocked) { setError(r.blocked); return; }
      if (!window.confirm(`計算書 ${r.documentNos[0] ?? ""} を作り直します。\n結ばれた実績と条件を入れた訂正版の下書きを、文書の画面で開きます。決定すると元の計算書は差し替え済みになり、支払も立て直します。`)) return;
      onRemakeStatement!({ ...r, partyId: p.partyId });
    } catch (e) { fail(e); }
  }
  /** 計算書に載っていない実績で、その人宛ての計算書の下書きを作って紙を出す。 */
  async function draftStatement(w: CheckWork, p: CheckPerson) {
    setBusy("下書きを作っています"); setError(null); setNotice(null);
    try {
      if (p.category === "order") {
        // 業務委託：検収書・役務提供完了通知書の下書き（契約の種類で分かれれば、分かれたぶんだけ）。開いて確かめて決定する。
        const conditionIds = p.pay.unstated.map((x) => x.conditionId);
        const eventIds = p.pay.unstated.flatMap((x) => x.eventIds);
        const g = await api.post<{ groups: Array<{ templateKey: string; conditionIds: number[]; eventIds: number[] }> }>(
          "/documents/settlement-groups", { conditionIds, eventIds });
        const ids: number[] = [];
        for (const x of g.groups) {
          const d = await api.post<{ id: number }>("/documents", { templateKey: x.templateKey, conditionIds: x.conditionIds, matterId: null,
                                                                eventIds: x.eventIds, manualInputs: x.eventIds.length ? { _eventIds: x.eventIds } : {} });
          ids.push(d.id);
        }
        setNotice(`${p.partyName} 宛ての検収書の下書きを ${ids.length} 通作りました。開いて確かめ、決定してください（決定したら「読み直す」で支払へ進めます）。`);
        await load();
        if (ids[0]) (onOpenDraft ?? onOpenDocument)?.(ids[0]);
        return;
      }
      const r = await api.post<{ documentId: number; totals: StatementDraft["totals"] }>(
        "/pub-ledger/statements", { entries: p.pay.unstated, payOn: payOn || null });
      setDrawer({ documentId: r.documentId, workTitle: w.workTitle, partyName: p.partyName, totals: r.totals ?? null, fresh: true });
    } catch (e) { fail(e); }
    finally { setBusy(null); }
  }
  async function decideStatement() {
    if (!drawer) return;
    setBusy("決定しています"); setError(null);
    try {
      const r = await api.post<{ documentNo: string | null; payment: { paymentNo: string | null } | null; paymentError: string | null }>(
        `/pub-ledger/statements/${drawer.documentId}/decide`, {});
      setNotice(r.paymentError ?? `${drawer.partyName} 宛ての計算書 ${r.documentNo ?? ""} を決めて、支払 ${r.payment?.paymentNo ?? ""}（予定）を立てました。`);
      setDrawer(null);
      await load();
    } catch (e) { fail(e); }
    finally { setBusy(null); }
  }
  async function closeDrawer() {
    if (!drawer) return;
    const d = drawer; setDrawer(null);
    if (d.fresh) {
      await api.post(`/documents/${d.documentId}/void`, { reason: "作品ごとの契約の確認で作るのをやめた" }).catch(() => undefined);
      await load();
    }
  }
  /** 決定済みで支払の無い計算書に、支払（予定）を立てる。 */
  async function makePayments(p: CheckPerson) {
    if (!window.confirm(`${p.partyName} 宛ての計算書 ${p.pay.unpaid.map((d) => d.documentNo ?? `#${d.id}`).join("、")} から支払（予定）を立てます。よいですか？`)) return;
    setBusy("支払を立てています"); setError(null); setNotice(null);
    const done: string[] = []; const errors: string[] = [];
    for (const d of p.pay.unpaid) {
      try {
        const r = await api.post<{ paymentNo?: string | null; payment_no?: string | null }>(`/documents/${d.id}/payment`, { dueOn: payOn || null });
        done.push(`${d.documentNo ?? `#${d.id}`} → ${r.paymentNo ?? r.payment_no ?? "支払"}`);
      } catch (e) { errors.push(`${d.documentNo ?? `#${d.id}`}：${e instanceof ApiError ? e.message : String(e)}`); }
    }
    if (done.length) setNotice(`支払（予定）を立てました：${done.join("、")}`);
    if (errors.length) setError(errors.join("\n"));
    await load();
    setBusy(null);
  }

  return (
    <div className="panel">
      <div className="panel-hd">
        <h2>作品ごとの契約・計算書・支払の確認</h2>
        <span className="faint">作品ごとに、契約書を結ぶ人（相手先と共著者）1 人ずつの、契約書 → 計算書・検収書 → 支払 の進み具合。無いものはここから作れます</span>
      </div>
      <div className="panel-bd stack">
        <div className="row" style={{ gap: 6, flexWrap: "wrap", alignItems: "center" }}>
          {FILTERS.map(([f, label]) => (
            <button key={f} type="button" className="chip" aria-pressed={filter === f} onClick={() => setFilter(f)}>
              {label}{f === "todo" ? ` ${people.filter(hasTodo).length}` : f === "open" ? ` ${people.filter((p) => p.stage !== "signed").length}` : f === "all" ? "" : ` ${count(f)}`}
            </button>
          ))}
        </div>
        <div className="row" style={{ gap: 6, flexWrap: "wrap", alignItems: "center" }}>
          <span className="faint">種類</span>
          {(["all", "pub", "license", "order"] as const).map((c) => (
            <button key={c} type="button" className="chip" aria-pressed={category === c} onClick={() => setCategory(c)}>
              {c === "all" ? "すべて" : `${CATEGORY_LABEL[c]} ${people.filter((p) => p.category === c).length}`}
            </button>
          ))}
        </div>
        <div className="row" style={{ gap: 6, flexWrap: "wrap", alignItems: "center" }}>
          <span className="faint">計算書・支払</span>
          {PAY_FILTERS.map((f) => (
            <button key={f} type="button" className="chip" aria-pressed={payFilter === f} onClick={() => setPayFilter(f)}>
              {f === "all" ? "すべて" : `${PAY_LABEL[f]} ${people.filter((p) => p.pay.stage === f).length}`}
            </button>
          ))}
          <label className="row" style={{ gap: 6, alignItems: "center", marginLeft: "auto" }}>支払予定日（空なら条件の支払日）
            <input type="date" value={payOn} onChange={(e) => setPayOn(e.target.value)} /></label>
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
        <div className="row" style={{ gap: 10, flexWrap: "wrap", alignItems: "center" }}>
          <label className="row" style={{ gap: 6, alignItems: "center" }}>まき直し先のひな形
            <select aria-label="まき直し先のひな形" value={target} disabled={!!busy} onChange={(e) => { setTarget(e.target.value); setPicked(new Set()); }}>
              {!targets.some((t) => t.templateKey === COAUTHOR_KEY) && <option value={COAUTHOR_KEY}>出版許諾契約書（共著用）</option>}
              {targets.map((t) => <option key={t.templateKey} value={t.templateKey}>{t.label}</option>)}
            </select></label>
          {repaperable.length > 0 && <button className="btn btn-sm ghost" disabled={!!busy}
                  onClick={() => setPicked(new Set(repaperable))}>まき直せる行をすべて選ぶ（{repaperable.length}）</button>}
          <button className="btn btn-sm" disabled={readOnly || !!busy || !repapers.length} onClick={() => void repaper()}>
            選んだ {repapers.length} 人をこのひな形にまき直す
          </button>
        </div>
        <div className="faint">
          数は「作品 × 人 × 種類（出版・利用許諾・業務委託）」。当社が払う側の条件が対象です。
          業務委託は、発注書（または単体契約・発注番号の控え）→ 検収書 → 支払。発注書は発注台帳で作ります。
          出版以外の利用許諾（ボードゲームなど）の計算書は、作品の「許諾料の計算書」で作ります（基準価格・使い方を入れて計算するため）。
          共著の作品は、相手先（代表）のほかに、取り分を直接払う共著者 1 人ずつにその人宛ての契約書が要ります
          （代表が分配する条件・許諾者経由の取り分の人は、代表の紙に入るので出しません）。
          締結済み＝受領の記録がある紙（CloudSign の締結を含む）・取り込んだ締結済みの紙・過去分として送付済みにした紙。
          ひな形は、基本契約が無く共著だけの人は共著用の出版許諾契約書、ほかは基本契約の版に合わせた条件書です。
        </div>
        <div className="faint">
          計算書・支払は、その人 × その作品の実績（売上報告など）のうち、いちばん遅れているものの段階です。
          計算書に載っていない実績があれば「計算書を作る」で下書きを作り、紙を確かめて「決めて支払を立てる」まで、この画面のまま進めます。
          共著の作品は、計算書も支払も受取人ごとに 1 件ずつです。
        </div>
        <div className="faint">
          まき直し（ひな形を替える）：「まき直し先のひな形」を選ぶと、そのひな形にまき直せる行に「まき直せます」と出ます。選んで「このひな形にまき直す」で、人ごとに 1 通の下書きを作ります。
          共著用の契約書へは共著の人の行だけ、出版の条件書へは、違うひな形の紙がある出版の行が対象です。
          違うひな形の下書きしか無い行も選べます（その下書きを捨てて、選んだひな形で作り直します）
          （「差し替え」で作った旧いひな形の下書きが開いていれば、それは捨てます）。
          差し替え（同じひな形のまま中身を直す）：決定済みの紙の「差し替え」で、理由を書いて訂正版の下書きを作ります（計算書は「作り直す」。決定すると支払も立て直します）。
          どちらも、元の紙が差し替え済みになるのは下書きを決定したときです。発注書の訂正は発注台帳から出します。
        </div>
        {error && <div className="alert" style={{ whiteSpace: "pre-wrap" }}>{error}</div>}
        {notice && <div className="note ok">{notice}</div>}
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
            <thead><tr><th style={{ width: 28 }}></th><th>作品</th><th>契約書を結ぶ人</th><th>契約書</th><th>その人宛ての文書</th><th>計算書・支払</th><th>次にすること</th></tr></thead>
            <tbody>
              {shown.map((w) => w.people.map((p, i) => {
                const k = rowKey(w.workId, p);
                const canMake = canDraft(p);
                const paper = p.category === "order" ? "検収書" : "計算書";
                const master = data?.masters[p.partyId];
                return (
                  <tr key={k}>
                    <td>{(canMake || canRepaper(p, target)) && <input type="checkbox" aria-label={`${w.workTitle} ${p.partyName}`} checked={picked.has(k)} disabled={!!busy} onChange={() => toggle(k)} />}</td>
                    {i === 0 && <td rowSpan={w.people.length} style={{ verticalAlign: "top", minWidth: 180 }}>
                      <b>{w.workTitle}</b>{w.coauthored && <span className="tag" style={{ marginLeft: 6 }}>共著</span>}
                      {w.representative && <div className="faint">代表が分配（共著者の分は代表の契約書に入ります）</div>}
                    </td>}
                    <td>
                      {p.partyName}
                      <span className="tag" style={{ marginLeft: 6 }}>{CATEGORY_LABEL[p.category]}</span>
                      <span className="faint" style={{ marginLeft: 6 }}>
                        {p.role === "own" ? (w.coauthored && p.sharePpm !== null ? "相手先（代表）" : "相手先") : `共著者${p.representatives.length ? `（代表：${p.representatives.join("、")}）` : ""}`}
                        {p.sharePpm !== null ? ` 取り分 ${pct(p.sharePpm)}` : ""}
                      </span>
                      {p.category === "pub" && !master && !p.coauthored && p.stage === "none" && <span className="tag warn" style={{ marginLeft: 6 }}>基本契約なし</span>}
                    </td>
                    <td>
                      <span className={TAG[p.stage]}>{p.stage === "none" && p.docs.length > 0 ? "一部未作成" : STAGE_LABEL[p.stage]}</span>
                      {p.docs.length > 0 && p.missingConditionIds.length > 0 && <span className="faint" style={{ marginLeft: 6 }}>文書に載っていない条件 {p.missingConditionIds.length} 本</span>}
                    </td>
                    <td>
                      {p.docs.length === 0 && <span className="faint">{p.covered.length ? p.covered.join("、") : "なし"}</span>}
                      {p.docs.map((d) => (
                        <div key={d.id}>
                          <button className="linky code" onClick={() => (d.stage === "draft" ? onOpenDraft ?? onOpenDocument : onOpenDocument)?.(d.id)}>{d.documentNo ?? `下書き #${d.id}`}</button>
                          <span className="faint" style={{ marginLeft: 6 }}>{d.templateLabel ?? ""}・{STAGE_LABEL[d.stage]}</span>
                          {canReplace(d) && <button className="linky" style={{ marginLeft: 8 }} disabled={readOnly || !!busy}
                                                    title="訂正版の下書きを作ります。この文書が差し替え済みになるのは、下書きを決定したときです"
                                                    onClick={() => void replaceDoc(d)}>差し替え</button>}
                        </div>
                      ))}
                      {canRepaper(p, target) && <div><span className="tag warn">まき直せます</span><span className="faint" style={{ marginLeft: 6 }}>{targetLabel} へ{p.docs.some((d) => d.stage === "draft" && d.templateKey !== target) ? "（開いている下書きは捨てます）" : ""}</span></div>}
                    </td>
                    <td>
                      <span className={PAY_TAG[p.pay.stage]}>{p.pay.stage === "statement" ? `${paper} 未作成` : p.pay.stage === "draft" ? `${paper} 下書き` : PAY_LABEL[p.pay.stage]}</span>
                      {p.pay.events > 0 && <span className="faint" style={{ marginLeft: 6 }}>実績 {p.pay.events} 件</span>}
                      {p.pay.statements.map((d) => (
                        <div key={`s${d.id}`}><button className="linky code" onClick={() => onOpenDocument?.(d.id)}>{d.documentNo ?? `#${d.id}`}</button>
                          {p.category === "order"
                            ? <button className="linky" style={{ marginLeft: 8 }} disabled={readOnly || !!busy} onClick={() => void replaceDoc(d)}>差し替え</button>
                            : onRemakeStatement && <button className="linky" style={{ marginLeft: 8 }} disabled={readOnly || !!busy}
                                title="実績・条件・受取人はそのままで訂正版を作ります。決定すると元の計算書は差し替え済みになり、支払も立て直します"
                                onClick={() => void remakeStatement(p, d)}>作り直す</button>}
                        </div>
                      ))}
                      {p.pay.drafts.map((d) => (
                        <div key={`d${d.id}`}><button className="linky code" onClick={() => (onOpenDraft ?? onOpenDocument)?.(d.id)}>{paper}の下書き #{d.id}</button></div>
                      ))}
                      {p.pay.payments.map((y) => (
                        <div key={`p${y.id}`} className="faint"><span className="code">{y.paymentNo ?? `支払 #${y.id}`}</span> {y.status === "paid" ? "支払済み" : y.status === "approved" ? "承認済み（未払）" : "予定"}</div>
                      ))}
                    </td>
                    <td>
                      <div className="faint">{p.docs.length > 0 && canMake ? "載っていない条件の下書きを作る（今ある下書きに足すなら、その下書きを開いて条件を足す）"
                        : p.category === "order" && p.stage === "none" ? "" : NEXT[p.stage]}</div>
                      {p.category === "order" && p.missingConditionIds.length > 0 && (
                        <button className="btn btn-sm" style={{ marginTop: 4 }} disabled={readOnly || !!busy || !onCompose}
                                onClick={() => onCompose?.(p.missingConditionIds, [], null, "purchase_order")}>発注書を作る（発注台帳へ）</button>
                      )}
                      {p.pay.unstated.length > 0 && p.category === "license" && (
                        // 出版以外の利用許諾（ボードゲームなど）は、基準価格・使い方を入れて計算するので、作品の計算書の画面で作る。
                        <button className="btn btn-sm" style={{ marginTop: 4 }} disabled={!!busy} onClick={() => openWorkRoyalty(w.workId)}>
                          計算書を作る（作品の「許諾料の計算書」へ・実績 {p.pay.unstated.reduce((n, x) => n + x.eventIds.length, 0)} 件）
                        </button>
                      )}
                      {p.pay.unstated.length > 0 && p.category !== "license" && (
                        <button className="btn btn-sm" style={{ marginTop: 4 }} disabled={readOnly || !!busy} onClick={() => void draftStatement(w, p)}>
                          {paper}を作る（実績 {p.pay.unstated.reduce((n, x) => n + x.eventIds.length, 0)} 件）
                        </button>
                      )}
                      {p.pay.drafts.length > 0 && <div className="faint" style={{ marginTop: 4 }}>{paper}の下書きを開いて確かめ、決定する</div>}
                      {p.pay.unpaid.length > 0 && (
                        <button className="btn btn-sm" style={{ marginTop: 4 }} disabled={readOnly || !!busy} onClick={() => void makePayments(p)}>
                          支払を立てる（{p.pay.unpaid.length} 通）
                        </button>
                      )}
                      {p.pay.unstated.length > 0 && p.stage !== "signed" && <div className="faint">※ 契約書がまだ締結まで進んでいません</div>}
                    </td>
                  </tr>
                );
              }))}
            </tbody>
          </table>
        )}
        {(data?.works ?? []).some((w) => w.people.some((p) => p.category === "pub" && p.stage === "none" && !p.coauthored && !data!.masters[p.partyId])) && (
          <div className="faint">「基本契約なし」の人は、条件書の前に基本契約が要ります。文書 › まとめて作る なら、基本契約と条件書を一度に起こせます。</div>
        )}
        {drawer && (
          <div className="pl-drawer" role="dialog" aria-label="利用許諾料計算書（下書き）">
            <div className="pl-drawer-hd">
              <b>利用許諾料計算書</b><span className="tag pin">下書き</span>
              <span className="faint">{drawer.workTitle} › {drawer.partyName}</span>
              <button className="linky" style={{ marginLeft: "auto" }} disabled={!!busy} onClick={() => void closeDrawer()}>閉じる ×</button>
            </div>
            <div className="pl-drawer-bd">
              {drawer.totals && (
                <table className="pl-sum"><tbody>
                  <tr className="b"><td>小計（税抜）</td><td className="num">{yen(drawer.totals.netExTax)}</td></tr>
                  <tr><td>消費税</td><td className="num">{yen(drawer.totals.tax)}</td></tr>
                  <tr className="b"><td>合計</td><td className="num">{yen(drawer.totals.totalIncTax)}</td></tr>
                  {(drawer.totals.withholdingTax ?? 0) > 0 && <tr><td>源泉徴収税</td><td className="num">−{yen(drawer.totals.withholdingTax)}</td></tr>}
                  <tr className="b"><td>差引支払額</td><td className="num">{yen(drawer.totals.netTransfer)}</td></tr>
                </tbody></table>
              )}
              <iframe title="利用許諾料計算書（下書き）" className="pl-paper" src={`/api/v3/pub-ledger/statements/${drawer.documentId}/html`} />
              {error && <div className="alert">{error}</div>}
            </div>
            <div className="pl-drawer-ft">
              <button className="btn primary" disabled={readOnly || !!busy || !((drawer.totals?.totalIncTax ?? 0) > 0)} onClick={() => void decideStatement()}>決めて支払を立てる</button>
              {!((drawer.totals?.totalIncTax ?? 0) > 0) && <span className="alert">金額が 0 です。実績の数量・金額を確かめてください（このままでは決められません）</span>}
              <button className="btn" disabled={!!busy} onClick={() => void closeDrawer()}>やめる（下書きを捨てる）</button>
              <span className="faint">決めると計算書番号が付き、支払（予定）が立ちます</span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
