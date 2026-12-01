import { useEffect, useState } from "react";
import { api } from "./api.js";

/**
 * 台帳でタスクを進める：デイリータスクと案件から、発注台帳と作品台帳へ飛ぶ。
 *
 * 作業（タスク・案件）は入口で、中身は台帳で進める。発注書は発注台帳から出す（未定の事項・補充・変更・受領まで）、
 * 作品の権利・条件・支払は作品台帳で見る（2026-12-01）。台帳が無ければ、条件から相手先ごとに発注台帳を作る。
 */

export interface HubOrder {
  id: number; orderNo: string; title: string; state: string; counterparty: string | null; lines: number; openCount?: number;
}
export interface HubWork { id: number; title: string; code?: string | null; note?: string | null }

const ORDER_STATE: Record<string, string> = { drafting: "未発行", active: "発行済み・進行中", closed: "完了" };

export function LedgerHub({ orders, works, conditionIds, matterId, defaultTitle, canWrite, canCreateOrder = true,
  onOpenOrder, onOpenWork, onError }: {
  /** 繋がっている発注台帳。null は読み込み中。 */
  orders: HubOrder[] | null;
  works: HubWork[];
  /** 発注台帳を作るときに使う条件（まだどの台帳にも載っていないもの。相手先ごとに 1 冊）。 */
  conditionIds: number[];
  matterId?: number | null;
  /** 条件が無いときの空の台帳の件名。 */
  defaultTitle: string;
  canWrite: boolean;
  /** 発注台帳を作る口を出すか（発注の作業でないときは出さない）。 */
  canCreateOrder?: boolean;
  onOpenOrder?: (orderId: number) => void;
  onOpenWork?: (workId: number) => void;
  onError: (message: string | null) => void;
}) {
  const [busy, setBusy] = useState(false);
  /** 条件から（相手先ごとに 1 冊）か、件名だけの新しい台帳（相手先と明細は台帳で入れる）。 */
  const create = async (fromConditions: boolean) => {
    if (!onOpenOrder) return;
    setBusy(true); onError(null);
    try {
      if (fromConditions && conditionIds.length) {
        const r = await api.post<{ orders: Array<{ id: number }> }>("/orders/from-conditions",
          { conditionIds, matterId: matterId ?? null });
        onOpenOrder(r.orders[0].id);
      } else {
        const r = await api.post<{ id: number }>("/orders", { title: defaultTitle, matterId: matterId ?? null });
        onOpenOrder(r.id);
      }
    } catch (e) { onError((e as Error).message); }
    finally { setBusy(false); }
  };
  const list = orders ?? [];
  const showOrders = Boolean(onOpenOrder) && (list.length > 0 || canCreateOrder);
  const showWorks = Boolean(onOpenWork) && works.length > 0;
  if (!showOrders && !showWorks) return null;

  return (
    <div className="panel">
      <div className="panel-hd"><h2>台帳でタスクを進める</h2>
        <span className="faint">発注書は発注台帳で（未定の事項・補充・変更・受領まで）、作品の権利・条件・支払は作品台帳で進めます</span></div>
      <div className="panel-bd stack" style={{ gap: 10 }}>
        {showOrders && (
          <div className="stack" style={{ gap: 6 }}>
            <div className="faint" style={{ fontWeight: 600 }}>発注台帳</div>
            {orders === null && <span className="faint">読み込んでいます…</span>}
            {list.map((o) => (
              <div key={o.id} className="row" style={{ gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                <button className="linky code" onClick={() => onOpenOrder!(o.id)}>{o.orderNo}</button>
                <span>{o.title}</span>
                <span className="faint">{o.counterparty ?? "相手先 未設定"}・明細 {o.lines}</span>
                <span className="tag">{ORDER_STATE[o.state] ?? o.state}</span>
                {(o.openCount ?? 0) > 0 && <span className="tag warn">未定 {o.openCount}</span>}
                <span style={{ flex: 1 }} />
                <button className="btn btn-sm primary" onClick={() => onOpenOrder!(o.id)}>発注台帳を開く</button>
              </div>
            ))}
            {orders !== null && canCreateOrder && canWrite && (
              <div className="row" style={{ gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                <span className="faint">
                  {conditionIds.length ? `台帳にまだ載っていない条件が ${conditionIds.length} 本あります。条件から相手先ごとに作るか、新しく作ります`
                    : "新しい発注台帳を作ります（件名は「" + defaultTitle + "」。相手先と明細は台帳で入れる）"}
                </span>
                <span style={{ flex: 1 }} />
                {conditionIds.length > 0 && (
                  <button className={`btn btn-sm${list.length ? "" : " primary"}`} disabled={busy} onClick={() => void create(true)}>条件から発注台帳を作る</button>
                )}
                <button className={`btn btn-sm${list.length || conditionIds.length ? "" : " primary"}`} disabled={busy}
                        onClick={() => void create(false)}>新しく発注台帳を作る</button>
              </div>
            )}
            {orders !== null && !list.length && !canWrite && <span className="faint">発注台帳はまだありません</span>}
          </div>
        )}
        {showWorks && (
          <div className="stack" style={{ gap: 6 }}>
            <div className="faint" style={{ fontWeight: 600 }}>作品台帳</div>
            {works.map((w) => (
              <div key={w.id} className="row" style={{ gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                {w.code && <span className="code faint">{w.code}</span>}
                <button className="linky" onClick={() => onOpenWork!(w.id)}>{w.title}</button>
                {w.note && <span className="faint">{w.note}</span>}
                <span style={{ flex: 1 }} />
                <button className="btn btn-sm" onClick={() => onOpenWork!(w.id)}>作品台帳を開く</button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * 案件の画面の「台帳でタスクを進める」。案件の発注台帳（GET /matters/:id/order-ledgers）と、案件の作品。
 * どの案件からでも発注台帳を新しく作れる。まだ台帳に載っていない条件があれば、条件から相手先ごとにも作れる。
 */
export function MatterLedgerHub({ matterId, matterTitle, works, reloadKey, canWrite, onOpenOrder, onOpenWork, onError }: {
  matterId: number; matterTitle: string;
  works: Array<{ id: number; title: string; workCode?: string | null }>;
  reloadKey?: number; canWrite: boolean;
  onOpenOrder?: (orderId: number) => void;
  onOpenWork?: (workId: number) => void;
  onError: (message: string | null) => void;
}) {
  const [data, setData] = useState<{ orders: HubOrder[]; conditionIds: number[]; freeConditionIds: number[] } | null>(null);
  useEffect(() => {
    if (!onOpenOrder) return;
    let live = true;
    setData(null);
    api.get<{ orders: HubOrder[]; conditionIds: number[]; freeConditionIds: number[] }>(`/matters/${matterId}/order-ledgers`)
      .then((r) => { if (live) setData(r); })
      .catch(() => { if (live) setData({ orders: [], conditionIds: [], freeConditionIds: [] }); });
    return () => { live = false; };
  }, [matterId, reloadKey, onOpenOrder]);
  return (
    <LedgerHub orders={onOpenOrder ? data?.orders ?? null : []} works={works.map((w) => ({ id: w.id, title: w.title, code: w.workCode ?? null }))}
               conditionIds={data?.freeConditionIds ?? []} matterId={matterId} defaultTitle={matterTitle}
               canWrite={canWrite} onOpenOrder={onOpenOrder} onOpenWork={onOpenWork}
               onError={onError} />
  );
}
