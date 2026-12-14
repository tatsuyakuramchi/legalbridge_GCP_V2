import { useEffect, useState } from "react";
import { api, ApiError } from "./api.js";
import {
  DEFAULT_ORDER_ALERT, ORDER_ALERT_KEY, ORDER_ALERT_RULES, RULE_KEYS, parseOrderAlertSettings, readOrderAlertSettings,
  type AlertAudience, type AlertRuleSettings, type OrderAlertRule, type OrderAlertSettings, type RepeatCadence
} from "../server/ops/order-alert-settings.js";

/**
 * 発注台帳のアラートの設定（settings の order_alert。jobs/order-alert.ts）。
 * 期日が来たら出すべき書面を出すための知らせ。ルール（未確定事項・納品・検収書・変更の書面・延長）ごとに、
 * 基準日から何日目に知らせるか・済むまで繰り返すか・宛先（最初・繰り返し）を決める。書面を出すと止まる。
 * Slack（指定チャンネル・担当者への DM）は入り口だけ：値は持てるが、有効にするまで送らない。
 */

interface PreviewAlert { key: string; rule: OrderAlertRule; phase: "first" | "repeat"; orderNo: string; title: string; to: AlertAudience[]; body?: string; dmContact?: boolean }

const WHO: Array<{ key: AlertAudience; label: string }> = [{ key: "contact", label: "担当者" }, { key: "legal", label: "法務" }];

export function OrderAlertForm({ value, onSaved }: { value: unknown; onSaved: () => void }) {
  const [draft, setDraft] = useState<OrderAlertSettings>(DEFAULT_ORDER_ALERT);
  const [offsetsText, setOffsetsText] = useState<Record<string, string>>({});
  const [emailsText, setEmailsText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [preview, setPreview] = useState<{ date: string; alerts: PreviewAlert[]; alreadySent: number } | null>(null);

  useEffect(() => {
    const v = readOrderAlertSettings(value);
    setDraft(v);
    setOffsetsText(Object.fromEntries(RULE_KEYS.map((k) => [k, v.rules[k].offsets.join(", ")])));
    setEmailsText(v.legalEmails.join("\n"));
  }, [JSON.stringify(value)]);

  const set = (patch: Partial<OrderAlertSettings>) => { setDraft({ ...draft, ...patch }); setSaved(false); };
  const setRule = (k: OrderAlertRule, patch: Partial<AlertRuleSettings>) =>
    set({ rules: { ...draft.rules, [k]: { ...draft.rules[k], ...patch } } });
  const toggle = (k: OrderAlertRule, field: "to" | "repeatTo", who: AlertAudience) => {
    const cur = draft.rules[k][field];
    setRule(k, { [field]: cur.includes(who) ? cur.filter((x) => x !== who) : [...cur, who] });
  };
  const assembled = (): OrderAlertSettings => ({
    ...draft,
    rules: Object.fromEntries(RULE_KEYS.map((k) => [k, {
      ...draft.rules[k], offsets: (offsetsText[k] ?? "").split(/[,、\s]+/).filter(Boolean).map((x) => Number(x.replace("−", "-")))
    }])) as OrderAlertSettings["rules"],
    legalEmails: emailsText.split(/[\n,、\s]+/).map((x) => x.trim()).filter(Boolean)
  });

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
        <span className="faint">期日が来たら、出すべき書面（補充・変更・検収書など）を出すための知らせ。メールとアプリの通知（画面の鈴）で送ります</span>
      </div>
      <div className="panel-bd stack">
        <label className="row" style={{ gap: 6 }}><input type="checkbox" checked={draft.enabled} onChange={(e) => set({ enabled: e.target.checked })} />
          知らせる（止めている間も「試しに見る」で判定だけ見られます）</label>
        <div className="tablewrap">
          <table>
            <thead>
              <tr>
                <th style={{ width: 150 }}>ルール（基準日）</th>
                <th>知らせる日<div className="faint" style={{ fontWeight: 400, fontSize: 10.5 }}>基準日から。前は −、当日は 0</div></th>
                <th>済むまで繰り返す</th>
                <th>最初の宛先</th>
                <th>繰り返しの宛先</th>
                <th>すること／止まるとき</th>
              </tr>
            </thead>
            <tbody>
              {RULE_KEYS.map((k) => {
                const meta = ORDER_ALERT_RULES[k];
                const r = draft.rules[k];
                return (
                  <tr key={k} style={r.on ? undefined : { opacity: 0.5 }}>
                    <td>
                      <label className="row" style={{ gap: 6 }}><input type="checkbox" checked={r.on} onChange={(e) => setRule(k, { on: e.target.checked })} /><b>{meta.label}</b></label>
                      <div className="faint" style={{ fontSize: 11 }}>{meta.base}</div>
                      {meta.appOnly && <span className="tag" style={{ fontSize: 10.5 }}>アプリの通知のみ</span>}
                    </td>
                    <td>{meta.eventOnly ? <span className="faint">起きたときに 1 回</span>
                      : <input value={offsetsText[k] ?? ""} style={{ width: 110 }} placeholder="-7, -1, 0"
                          onChange={(e) => { setOffsetsText({ ...offsetsText, [k]: e.target.value }); setSaved(false); }} />}</td>
                    <td>{meta.eventOnly ? <span className="faint">—</span> : (
                      <div className="row" style={{ gap: 4 }}>
                        <select value={r.repeat} onChange={(e) => setRule(k, { repeat: e.target.value as RepeatCadence })}>
                          <option value="none">繰り返さない</option>
                          <option value="weekdays">平日ごと</option>
                          <option value="daily">毎日</option>
                        </select>
                        {r.repeat !== "none" && <><input type="number" value={r.repeatFrom} style={{ width: 56 }}
                          onChange={(e) => setRule(k, { repeatFrom: Number(e.target.value) })} /><span className="faint">日後から</span></>}
                      </div>
                    )}</td>
                    <td>{WHO.map((w) => (
                      <label key={w.key} className="row" style={{ gap: 4 }}><input type="checkbox" checked={r.to.includes(w.key)} onChange={() => toggle(k, "to", w.key)} />{w.label}</label>
                    ))}</td>
                    <td>{meta.eventOnly || r.repeat === "none" ? <span className="faint">—</span> : WHO.map((w) => (
                      <label key={w.key} className="row" style={{ gap: 4 }}><input type="checkbox" checked={r.repeatTo.includes(w.key)} onChange={() => toggle(k, "repeatTo", w.key)} />{w.label}</label>
                    ))}</td>
                    <td style={{ fontSize: 11.5 }}>{meta.action}<div className="faint">止まる：{meta.stops}</div></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p className="faint" style={{ margin: 0 }}>担当者＝台帳の「発注者の担当者」（社員）。担当者が決まっていない台帳は、担当者宛ても法務へ回します。同じ知らせは 1 日 1 回です。</p>
        <div className="row" style={{ gap: 16, alignItems: "start", flexWrap: "wrap" }}>
          <label className="stack" style={{ flex: 1, minWidth: 260 }}>法務のメールの宛先（1 行に 1 つ）
            <textarea rows={3} value={emailsText} onChange={(e) => { setEmailsText(e.target.value); setSaved(false); }} placeholder="legal@arclight.co.jp" />
            <span className="faint" style={{ fontSize: 11.5 }}>文書を相手先へ送るとき（文書の送付・まとめて送る・案件のやり取りで文書を添えるとき）と、発注台帳のメールの下書きで、自動で CC に入ります。アプリの通知は法務の全員に出ます</span>
          </label>
          <label className="stack" style={{ flex: 1, minWidth: 260 }}>発注書に書く連絡の CC 先
            <input value={draft.mailCc ?? ""} onChange={(e) => set({ mailCc: e.target.value.trim() })} placeholder="po-intake@example.co.jp" />
            <span className="faint" style={{ fontSize: 11.5 }}>発注台帳から出す発注書の「連絡の方法」に、件名に発注番号を入れてこのアドレスを CC に入れるよう書きます（メール取込で読む受信箱）。空なら件名のお願いだけ</span>
          </label>
          <div className="stack">
            <b style={{ fontSize: 12 }}>送り方</b>
            <label className="row" style={{ gap: 6 }}><input type="checkbox" checked={draft.email} onChange={(e) => set({ email: e.target.checked })} />メールの下書き</label>
            <span className="faint" style={{ fontSize: 11.5, maxWidth: 260 }}>メールは自動では送りません。法務の通知に下書きを付け、通知の「確認して送信」で送ります</span>
            <label className="row" style={{ gap: 6 }}><input type="checkbox" checked={draft.app} onChange={(e) => set({ app: e.target.checked })} />アプリの通知（画面の鈴）</label>
          </div>
          <div className="stack" style={{ padding: 8, border: "1px dashed var(--line-strong)", borderRadius: 6 }}>
            <b style={{ fontSize: 12 }}>Slack</b>
            <label className="row" style={{ gap: 6 }}><input type="checkbox" checked={draft.slack.enabled}
              onChange={(e) => set({ slack: { ...draft.slack, enabled: e.target.checked } })} />Slack にも送る</label>
            <label className="stack">指定チャンネル（ID）<input value={draft.slack.channelId} placeholder="C0123ABCD" style={{ width: 160 }}
              onChange={(e) => set({ slack: { ...draft.slack, channelId: e.target.value.trim() } })} /></label>
            <label className="row" style={{ gap: 6 }}><input type="checkbox" checked={draft.slack.dmContact}
              onChange={(e) => set({ slack: { ...draft.slack, dmContact: e.target.checked } })} />担当者に個別 DM（社員の Slack ID）</label>
            <span className="faint" style={{ fontSize: 11.5, maxWidth: 260 }}>DM には事業部の入力ページのリンクを付けます。DM が届いた担当者には、担当者宛てのメールの下書きを作りません（Slack ID が無い・送れないときは下書きで）。支払の知らせは Slack に出しません</span>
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
                <summary>{a.title}<span className="faint">（{a.phase === "repeat" ? "繰り返し・" : ""}{a.to.map((x) => (x === "contact" ? (a.dmContact ? "担当者（Slack DM）" : "担当者") : "法務")).join("・")}）</span></summary>
                <pre style={{ whiteSpace: "pre-wrap", fontSize: 12 }}>{a.body}</pre>
              </details>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
