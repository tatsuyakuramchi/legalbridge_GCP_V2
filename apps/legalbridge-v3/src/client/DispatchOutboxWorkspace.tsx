import { useCallback, useEffect, useState } from "react";
import { api, ApiError } from "./api.js";

type Resolution = "" | "sent" | "draft" | "not_sent";
interface OutboxItem {
  id: number;
  channel: string;
  targetType: string;
  targetId: number;
  status: "sending" | "unknown";
  actor: string;
  recipient: string;
  subject: string | null;
  attemptCount: number;
  claimedAt: string;
  stale: boolean;
  createdAt: string;
  updatedAt: string;
  lastError: string | null;
}
interface Draft {
  resolution: Resolution;
  externalId: string;
  reason: string;
}
const emptyDraft = (): Draft => ({ resolution: "", externalId: "", reason: "" });
const dateTime = (value: string) => {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString("ja-JP", { hour12: false });
};

export function DispatchOutboxWorkspace({ canResolve, canWrite }: {
  canResolve: boolean;
  canWrite: boolean;
}) {
  const [items, setItems] = useState<OutboxItem[]>([]);
  const [drafts, setDrafts] = useState<Record<number, Draft>>({});
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const reload = useCallback(async () => {
    if (!canResolve) return;
    setLoading(true);
    setError(null);
    try {
      const result = await api.get<{ items: OutboxItem[] }>("/dispatch/outbox/unresolved");
      setItems(result.items);
      setDrafts((current) => {
        const next: Record<number, Draft> = {};
        for (const item of result.items) next[item.id] = current[item.id] ?? emptyDraft();
        return next;
      });
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [canResolve]);

  useEffect(() => { void reload(); }, [reload]);

  const patchDraft = (id: number, patch: Partial<Draft>) => {
    setDrafts((current) => ({ ...current, [id]: { ...(current[id] ?? emptyDraft()), ...patch } }));
  };

  async function resolve(item: OutboxItem) {
    const draft = drafts[item.id] ?? emptyDraft();
    if (!draft.resolution) { setError("照合結果を選択してください。"); return; }
    if (draft.reason.trim().length < 5) { setError("照合理由を5文字以上で入力してください。"); return; }
    if (draft.resolution !== "not_sent" && !draft.externalId.trim()) {
      setError("送信済み・下書きの照合には外部サービス側のIDが必要です。"); return;
    }
    if (draft.resolution === "not_sent" &&
        !window.confirm("外部サービス側の送信履歴を確認し、未送信であることを確認しましたか？\n確認できた場合だけ再試行可能になります。")) return;
    if (!window.confirm("外部側の履歴・処理状態を確認したうえで、この送信記録を照合しますか？")) return;

    setBusyId(item.id);
    setError(null);
    setMessage(null);
    try {
      await api.post(`/dispatch/outbox/${item.id}/resolve`, {
        resolution: draft.resolution,
        externalId: draft.resolution === "not_sent" ? null : draft.externalId.trim(),
        reason: draft.reason.trim()
      });
      setMessage(`送信記録 #${item.id} を照合しました。`);
      await reload();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    } finally {
      setBusyId(null);
    }
  }

  if (!canResolve) {
    return <div className="panel"><div className="panel-bd">
      送信結果の照合は管理者または法務ロールのみ利用できます。
    </div></div>;
  }

  return (
    <div className="stack">
      <div className="panel">
        <div className="panel-hd">
          <div><h2>送信結果の照合</h2><span className="faint">送信中・結果不明の記録。自動再送は行いません。</span></div>
          <button className="btn btn-sm" onClick={() => void reload()} disabled={loading || busyId !== null}>
            {loading ? "更新中…" : "再読込"}
          </button>
        </div>
        <div className="panel-bd">
          <p className="note warn" style={{ marginTop: 0 }}>
            外部サービス側の送信履歴を確認してから照合してください。「未送信」は再試行を許可します。
            sending が15分以上経過していても、時間経過だけでは送信終了を意味しません。
          </p>
          {error && <div className="alert">{error}</div>}
          {message && <div className="note">{message}</div>}
          {!items.length && !loading && !error && <p className="faint">照合が必要な送信記録はありません。</p>}
        </div>
      </div>

      {items.map((item) => {
        const draft = drafts[item.id] ?? emptyDraft();
        const waiting = item.status === "sending" && !item.stale;
        return (
          <div className="panel" key={item.id}>
            <div className="panel-hd">
              <div>
                <h2>送信記録 #{item.id}</h2>
                <span className={`tag ${item.status === "unknown" ? "warn" : item.stale ? "out" : ""}`}>
                  {item.status === "unknown" ? "結果不明" : item.stale ? "長時間処理中" : "送信処理中"}
                </span>
              </div>
              <span className="faint">試行 {item.attemptCount} 回</span>
            </div>
            <div className="panel-bd stack">
              <dl className="dl">
                <dt>連携先</dt><dd>{item.channel}</dd>
                <dt>対象</dt><dd>{item.targetType} #{item.targetId}</dd>
                <dt>宛先</dt><dd>{item.recipient}</dd>
                <dt>件名</dt><dd>{item.subject || "（件名なし）"}</dd>
                <dt>実行者</dt><dd>{item.actor}</dd>
                <dt>送信予約</dt><dd>{dateTime(item.claimedAt)}</dd>
                <dt>最終更新</dt><dd>{dateTime(item.updatedAt)}</dd>
                {item.lastError && <><dt>記録されたエラー</dt><dd>{item.lastError}</dd></>}
              </dl>

              {waiting ? (
                <p className="note warn" style={{ marginBottom: 0 }}>
                  送信予約から15分未満です。外部側の処理が終了したことを確認できるまで、この画面からは照合できません。
                </p>
              ) : (
                <>
                  <div className="field">
                    <label>外部サービス側の確認結果</label>
                    <select value={draft.resolution} disabled={!canWrite || busyId === item.id}
                      onChange={(e) => patchDraft(item.id, { resolution: e.target.value as Resolution })}>
                      <option value="">選択してください</option>
                      <option value="sent">送信済み（外部IDを記録）</option>
                      <option value="draft">下書き作成済み（外部IDを記録）</option>
                      <option value="not_sent">未送信を確認（再試行可能にする）</option>
                    </select>
                  </div>
                  {draft.resolution !== "not_sent" && (
                    <div className="field">
                      <label>外部サービス側のID</label>
                      <input value={draft.externalId} disabled={!canWrite || busyId === item.id}
                        onChange={(e) => patchDraft(item.id, { externalId: e.target.value })}
                        placeholder="送信・下書きの外部ID" />
                    </div>
                  )}
                  <div className="field">
                    <label>照合理由・確認根拠（5〜500文字）</label>
                    <textarea value={draft.reason} disabled={!canWrite || busyId === item.id}
                      onChange={(e) => patchDraft(item.id, { reason: e.target.value })}
                      rows={2} maxLength={500}
                      placeholder="例：メール送信済みフォルダで該当宛先・件名・日時を確認" />
                  </div>
                  {!canWrite && <p className="note warn">現在は読み取り専用です。照合結果の登録はできません。</p>}
                  <div className="row" style={{ justifyContent: "flex-end" }}>
                    <button className="btn btn-sm primary" disabled={!canWrite || busyId !== null}
                      onClick={() => void resolve(item)}>
                      {busyId === item.id ? "照合中…" : "照合結果を記録"}
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
