import { useState } from "react";
import { api, ApiError } from "./api.js";

/**
 * 重複した条件をまとめる・同じ条件に付いた文書を一本化する、の 2 つの欄。
 * 監査 › 条件の点検（全件）と、作業台の取引先「作る・送る」（その取引先の分）で同じものを使う。
 */

export interface CheckCondition {
  id: number; conditionNo: string | null; name: string;
  partyId: number | null; partyName: string | null; workId: number | null; workTitle: string | null;
  usageType: string | null; usageLabel: string; ratePct: number | null;
  settlementMode: string | null; timing: "periodic" | "event"; agreementNo: string | null;
  events: number; documents: number;
}
/** 同じ宛先・同じ条件に付いた決定済みの条件書・契約書（server/documents/overlap.ts）。 */
export interface OverlapDoc {
  id: number; documentNo: string | null; label: string | null; issuedAt: string | null; sentAt: string | null;
  series: number[]; conditions: Array<{ id: number; conditionNo: string | null; name: string; workTitle: string | null }>;
}
export interface OverlapGroup {
  key: string; partyName: string | null;
  shared: Array<{ id: number; conditionNo: string | null; name: string; workTitle: string | null }>;
  documents: OverlapDoc[];
}

interface UnifyProps {
  readOnly: boolean;
  onDone: () => void;
  onNotice: (text: string) => void;
  onError: (text: string | null) => void;
}

/** 重複した条件（同じ作者 × 作品 × 利用形態に生きた条件が 2 本以上）。残す条件を選んでまとめる。 */
export function DuplicateConditionPanels({ groups, readOnly, onDone, onNotice, onError, onOpenCondition }: UnifyProps & {
  groups: Array<{ key: string; conditions: CheckCondition[] }>; onOpenCondition: (id: number) => void;
}) {
  const [keep, setKeep] = useState<Record<string, number>>({});
  const [busy, setBusy] = useState(false);
  async function merge(group: { key: string; conditions: CheckCondition[] }) {
    // 既定で残すのは、報告・決定した文書の多い方（付け替えが少なくて済む）。
    const keepId = keep[group.key] ?? [...group.conditions].sort((a, b) => (b.documents + b.events) - (a.documents + a.events))[0].id;
    const kept = group.conditions.find((c) => c.id === keepId)!;
    const drops = group.conditions.filter((c) => c.id !== keepId);
    if (!window.confirm(`${drops.map((c) => c.conditionNo ?? `#${c.id}`).join("・")} の報告を ${kept.conditionNo ?? `#${keepId}`} に移し、無効にします。\n共著の取り分は、残す条件に無ければ移します。両方にあって受取人か割合が違うときは、まとめずに止まります。\nよろしいですか？`)) return;
    onError(null); setBusy(true);
    try {
      const r = await api.post<{ movedEvents: number }>("/conditions-check/merge", { keepId, dropIds: drops.map((c) => c.id) });
      onNotice(`${kept.conditionNo ?? `#${keepId}`} にまとめました（報告 ${r.movedEvents} 件を移しました）`);
      onDone();
    } catch (e) { onError((e as ApiError).message); }
    finally { setBusy(false); }
  }
  return (
    <>
      {groups.map((g) => (
        <div key={g.key} className="panel">
          <div className="panel-hd">
            <h2>{g.conditions[0].partyName} × {g.conditions[0].workTitle} × {g.conditions[0].usageLabel}</h2>
            <span className="faint">生きている条件が {g.conditions.length} 本。入金・報告がどちらに付くか決まりません。残す方を選んでまとめてください（ほかの条件の報告を移して無効にします。決定した文書・支払・計算書のある条件は寄せられません）</span>
            {!readOnly && <button className="btn btn-sm" style={{ marginLeft: "auto" }} disabled={busy} onClick={() => void merge(g)}>選んだ条件にまとめる</button>}
          </div>
          <div className="tablewrap"><table>
            <thead><tr><th>残す</th><th>条件</th><th>作者</th><th>作品</th><th>利用形態・料率</th><th>決済の型</th><th>根拠</th><th className="num">報告</th><th className="num">決定した文書</th></tr></thead>
            <tbody>{g.conditions.map((c) => (
              <tr key={c.id}>
                <td><input type="radio" name={`keep-${g.key}`} aria-label={`${c.conditionNo ?? c.id} を残す`}
                           checked={(keep[g.key] ?? [...g.conditions].sort((a, b) => (b.documents + b.events) - (a.documents + a.events))[0].id) === c.id}
                           onChange={() => setKeep((k) => ({ ...k, [g.key]: c.id }))} /></td>
                <td><button className="linky code" onClick={() => onOpenCondition(c.id)}>{c.conditionNo ?? `#${c.id}`}</button><div className="faint">{c.name}</div></td>
                <td>{c.partyName ?? "—"}</td>
                <td>{c.workTitle ?? "—"}</td>
                <td>{c.usageLabel}{c.ratePct !== null ? ` ${c.ratePct}%` : ""}</td>
                <td>{c.settlementMode ? (c.timing === "event" ? "イベント式" : "時限式") : <span className="tag warn">空</span>}</td>
                <td>{c.agreementNo ? <span className="code">{c.agreementNo}</span> : <span className="tag warn">なし</span>}</td>
                <td className="num">{c.events}</td><td className="num">{c.documents}</td>
              </tr>
            ))}</tbody>
          </table></div>
        </div>
      ))}
    </>
  );
}

/** 同じ宛先・同じ条件に付いた決定済みの条件書・契約書。残す文書を選んで一本化する。 */
export function DocOverlapPanels({ groups, readOnly, onDone, onNotice, onError, onOpenDocument }: UnifyProps & {
  groups: OverlapGroup[]; onOpenDocument?: (id: number) => void;
}) {
  const [docKeep, setDocKeep] = useState<Record<string, number>>({});
  const [busy, setBusy] = useState(false);
  /** drop の条件がすべて keep に載っているか（載っていない条件があれば退かせない）。 */
  const covered = (k: OverlapDoc, d: OverlapDoc) => d.series.every((x) => k.series.includes(x));
  async function retire(g: OverlapGroup) {
    const kept = g.documents.find((d) => d.id === (docKeep[g.key] ?? g.documents[0].id))!;
    const drops = g.documents.filter((d) => d.id !== kept.id && covered(kept, d));
    if (!drops.length) return;
    const no = (d: OverlapDoc) => d.documentNo ?? `#${d.id}`;
    const sent = drops.filter((d) => d.sentAt);
    if (!window.confirm(`${no(kept)} を残し、${drops.map(no).join("・")} を差し替え済みにします。\n`
        + (sent.length ? `★ ${sent.map(no).join("・")} は相手に送付済みです。相手との間でも ${no(kept)} に切り替わっていることを確かめてください。\n` : "")
        + "退かせた文書の合意は、ほかに使われていなければ終了にします。よろしいですか？")) return;
    onError(null); setBusy(true);
    try {
      const r = await api.post<{ retired: unknown[]; closedAgreements: Array<{ agreementNo: string | null }> }>(
        "/conditions-check/retire-documents", { keepId: kept.id, dropIds: drops.map((d) => d.id) });
      onNotice(`${no(kept)} に一本化しました（${r.retired.length} 通を差し替え済みに`
        + (r.closedAgreements.length ? `、合意 ${r.closedAgreements.map((a) => a.agreementNo ?? "").filter(Boolean).join("・")} を終了` : "") + "）");
      onDone();
    } catch (e) { onError((e as ApiError).message); }
    finally { setBusy(false); }
  }
  return (
    <>
      {groups.map((g) => {
        const keptId = docKeep[g.key] ?? g.documents[0].id;
        const kept = g.documents.find((d) => d.id === keptId)!;
        const can = g.documents.filter((d) => d.id !== keptId && covered(kept, d)).length;
        return (
          <div key={g.key} className="panel">
            <div className="panel-hd">
              <h2>{g.partyName ?? "（宛先なし）"} × {g.shared.map((c) => c.workTitle ?? c.name).join("・")}</h2>
              <span className="faint">同じ条件に決定済みの文書が {g.documents.length} 通。覚書のように並んで効く文書はそのままで構いません。
                置き換わっているなら、残す文書を選んで一本化してください</span>
              {!readOnly && <button className="btn btn-sm" style={{ marginLeft: "auto" }} disabled={busy || !can}
                                    onClick={() => void retire(g)}>選んだ文書に一本化する</button>}
            </div>
            <div className="tablewrap"><table>
              <thead><tr><th>残す</th><th>文書</th><th>種類</th><th>決定日</th><th>送付</th><th>載っている条件</th><th>一本化</th></tr></thead>
              <tbody>{g.documents.map((d) => (
                <tr key={d.id}>
                  <td><input type="radio" name={`dockeep-${g.key}`} aria-label={`${d.documentNo ?? d.id} を残す`}
                             checked={keptId === d.id} onChange={() => setDocKeep((k) => ({ ...k, [g.key]: d.id }))} /></td>
                  <td>{onOpenDocument
                    ? <button className="linky code" onClick={() => onOpenDocument(d.id)}>{d.documentNo ?? `#${d.id}`}</button>
                    : <span className="code">{d.documentNo ?? `#${d.id}`}</span>}</td>
                  <td>{d.label ?? "—"}</td>
                  <td>{d.issuedAt ? d.issuedAt.slice(0, 10) : "—"}</td>
                  <td>{d.sentAt ? <span className="tag">送付済み</span> : <span className="faint">未送付</span>}</td>
                  <td>{d.conditions.map((c) => c.workTitle ?? c.name).join("・")}<span className="faint">（{d.conditions.length} 本）</span></td>
                  <td>{d.id === keptId ? <span className="tag ok">残す</span>
                    : covered(kept, d) ? <span className="faint">差し替え済みにする</span>
                    : <span className="tag warn">残す文書に無い条件があるので残る</span>}</td>
                </tr>
              ))}</tbody>
            </table></div>
          </div>
        );
      })}
    </>
  );
}
