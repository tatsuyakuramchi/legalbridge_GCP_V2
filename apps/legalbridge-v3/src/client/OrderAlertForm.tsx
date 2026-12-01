import { useEffect, useState } from "react";
import { api, ApiError } from "./api.js";
import {
  DEFAULT_ORDER_ALERT, ORDER_ALERT_KEY, ORDER_ALERT_LABEL, parseOrderAlertSettings, readOrderAlertSettings,
  type AlertAudience, type OrderAlertKind, type OrderAlertSettings
} from "../server/ops/order-alert-settings.js";

/**
 * 発注台帳のアラートの設定（settings の order_alert。jobs/order-alert.ts）。
 * 知らせる種類と宛先（担当者・法務）、法務のメールの宛先、送り方（メール・アプリの通知）。
 * Slack（指定チャンネル・担当者への DM）は入り口だけ：値は持てるが、有効にするまで送らない。
 */

interface PreviewAlert { key: string; kind: OrderAlertKind; orderNo: string; title: string; to: AlertAudience[]; body?: string }

export function OrderAlertForm({ value, onSaved }: { value: unknown; onSaved: () => void }) {
  const [draft, setDraft] = useState<OrderAlertSettings>(DEFAULT_ORDER_ALERT);
  const [daysText, setDaysText] = useState("");
  const [emailsText, setEmailsText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [preview, setPreview] = useState<{ date: string; alerts: PreviewAlert[]; alreadySent: number } | null>(null);

  useEffect(() => {
    const v = readOrderAlertSettings(value);
    setDraft(v); setDaysText(v.daysBefore.join(", ")); setEmailsText(v.legalEmails.join("\n"));
  }, [JSON.stringify(value)]);

  const set = (patch: Partial<OrderAlertSettings>) => { setDraft({ ...draft, ...patch }); setSaved(false); };
  const assembled = (): OrderAlertSettings => ({
    ...draft,
    daysBefore: daysText.split(/[,、\s]+/).filter(Boolean).map(Number),
    legalEmails: emailsText.split(/[\n,、\s]+/).map((x) => x.trim()).filter(Boolean)
  });
  const toggleTo = (k: OrderAlertKind, who: AlertAudience) => {
    const cur = draft.kinds[k];
    const to = cur.to.includes(who) ? cur.to.filter((x) => x !== who) : [...cur.to, who];
    set({ kinds: { ...draft.kinds, [k]: { ...cur, to } } });
  };

  async function save() {
    const parsed = parseOrderAlertSettings(assembled());
    if (parsed.errors.length) { setError(parsed.errors.join(" ／ ")); return; }
    setBusy(true); setError(null);
    try { await api.put(`/settings/${ORDER_ALERT_KEY}`, { value: parsed.value }); setSaved(true); onSaved(); }
    catch (e) { setError(e instanceof ApiError ? e.message : String(e)); }
    finally { setBusy(false); }
  }
  async function runPreview() {
    setBusy(true); setError(null);
    try { setPreview(await api.get("/jobs/order-alert/preview")); }
    catch (e) { setError(e instanceof ApiError ? e.message : String(e)); }
    finally { setBusy(false); }
  }

  return (
    <div className="panel">
      <div className="panel-hd">
        <h2>発注台帳のアラート</h2>
        <span className="faint">未定の事項の予定期日・延長・変更の求め・みなし受領・提出なし。メールとアプリの通知（画面の鈴）で知らせます</span>
      </div>
      <div className="panel-bd stack">
        <label className="row" style={{ gap: 6 }}><input type="checkbox" checked={draft.enabled} onChange={(e) => set({ enabled: e.target.checked })} />
          知らせる（止めている間も「試しに見る」で判定だけ見られます）</label>
        <div className="row" style={{ gap: 16, flexWrap: "wrap" }}>
          <label className="stack">予定期日の何日前に知らせるか<input value={daysText} onChange={(e) => { setDaysText(e.target.value); setSaved(false); }} style={{ width: 140 }} placeholder="7, 1" /></label>
          <label className="stack">変更の求めから何日で知らせるか<input type="number" value={draft.changePendingDays} style={{ width: 90 }}
            onChange={(e) => set({ changePendingDays: Number(e.target.value) })} /></label>
          <label className="row" style={{ gap: 6, alignSelf: "end" }}><input type="checkbox" checked={draft.overdueWeekdaysOnly}
            onChange={(e) => set({ overdueWeekdaysOnly: e.target.checked })} />超過は平日だけ知らせる</label>
        </div>
        <table>
          <thead><tr><th>知らせること</th><th>知らせる</th><th>担当者</th><th>法務</th></tr></thead>
          <tbody>
            {(Object.keys(ORDER_ALERT_LABEL) as OrderAlertKind[]).map((k) => (
              <tr key={k}>
                <td>{ORDER_ALERT_LABEL[k]}</td>
                <td><input type="checkbox" checked={draft.kinds[k].on} onChange={(e) => set({ kinds: { ...draft.kinds, [k]: { ...draft.kinds[k], on: e.target.checked } } })} /></td>
                <td><input type="checkbox" checked={draft.kinds[k].to.includes("contact")} onChange={() => toggleTo(k, "contact")} /></td>
                <td><input type="checkbox" checked={draft.kinds[k].to.includes("legal")} onChange={() => toggleTo(k, "legal")} /></td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="faint" style={{ margin: 0 }}>担当者＝台帳の「発注者の担当者」（社員）。担当者が決まっていない台帳は、担当者宛ても法務へ回します。</p>
        <div className="row" style={{ gap: 16, alignItems: "start", flexWrap: "wrap" }}>
          <label className="stack" style={{ flex: 1, minWidth: 260 }}>法務のメールの宛先（1 行に 1 つ）
            <textarea rows={3} value={emailsText} onChange={(e) => { setEmailsText(e.target.value); setSaved(false); }} placeholder="legal@example.co.jp" />
            <span className="faint" style={{ fontSize: 11.5 }}>空ならメールは担当者だけ。アプリの通知は法務の全員に出ます</span>
          </label>
          <div className="stack">
            <b style={{ fontSize: 12 }}>送り方</b>
            <label className="row" style={{ gap: 6 }}><input type="checkbox" checked={draft.email} onChange={(e) => set({ email: e.target.checked })} />メール</label>
            <label className="row" style={{ gap: 6 }}><input type="checkbox" checked={draft.app} onChange={(e) => set({ app: e.target.checked })} />アプリの通知（画面の鈴）</label>
          </div>
          <div className="stack" style={{ padding: 8, border: "1px dashed var(--line-strong)", borderRadius: 6 }}>
            <b style={{ fontSize: 12 }}>Slack（準備中）</b>
            <label className="row" style={{ gap: 6 }}><input type="checkbox" checked={draft.slack.enabled}
              onChange={(e) => set({ slack: { ...draft.slack, enabled: e.target.checked } })} />Slack にも送る</label>
            <label className="stack">指定チャンネル（ID）<input value={draft.slack.channelId} placeholder="C0123ABCD" style={{ width: 160 }}
              onChange={(e) => set({ slack: { ...draft.slack, channelId: e.target.value.trim() } })} /></label>
            <label className="row" style={{ gap: 6 }}><input type="checkbox" checked={draft.slack.dmContact}
              onChange={(e) => set({ slack: { ...draft.slack, dmContact: e.target.checked } })} />担当者に個別 DM（社員の Slack ID）</label>
          </div>
        </div>
        {error && <div className="alert">{error}</div>}
        <div className="row">
          <button className="btn btn-sm" disabled={busy} onClick={() => void runPreview()}>試しに見る（送らない）</button>
          <span style={{ flex: 1 }} />
          {saved && <span className="faint">保存しました</span>}
          <button className="btn btn-sm primary" disabled={busy} onClick={() => void save()}>保存</button>
        </div>
        {preview && (
          <div className="stack">
            <span className="faint">{preview.date} に流すと：{preview.alerts.length} 件（今日すでに知らせた {preview.alreadySent} 件）</span>
            {preview.alerts.map((a) => (
              <details key={a.key}>
                <summary>{a.orderNo}　{a.title}<span className="faint">（{a.to.map((x) => (x === "contact" ? "担当者" : "法務")).join("・")}）</span></summary>
                <pre style={{ whiteSpace: "pre-wrap", fontSize: 12 }}>{a.body}</pre>
              </details>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
