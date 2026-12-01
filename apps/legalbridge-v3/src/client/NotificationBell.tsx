import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "./api.js";

/**
 * アプリの中の通知（画面の鈴。server/notifications/service.ts）。発注台帳のアラートなどが書く。
 * 自分宛てと、法務なら法務の全員宛て。押すと一覧、行を押すとその画面へ（既読にする）。
 * メールは自動では送らない。下書きの付いた通知（法務だけに見える）は「確認して送信」で中身を見て、直して、送る。
 */

interface Item {
  id: number; kind: string; title: string; body: string;
  link: { view: string; id?: number | null } | null; createdAt: string; read: boolean;
  mail?: { to: string[]; cc: string[]; subject: string; body: string; documentId?: number | null } | null;
  mailSentAt?: string | null; mailSentBy?: string | null;
}

const stamp = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Tokyo", dateStyle: "short", timeStyle: "short" }).format(d);
};

/** 下書きのメールを確かめて送る（宛先はそのまま、件名・本文は直せる）。 */
function MailDraft({ n, onSent }: { n: Item; onSent: () => Promise<void> }) {
  const mail = n.mail!;
  const [open, setOpen] = useState(false);
  const [subject, setSubject] = useState(mail.subject);
  const [body, setBody] = useState(mail.body);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const who = [mail.to.join("、"), mail.cc.length ? `CC ${mail.cc.join("、")}` : ""].filter(Boolean).join(" ／ ");
  if (n.mailSentAt) {
    return <div className="faint" style={{ fontSize: 11.5, padding: "0 14px 8px" }}>✉ 送信済み {stamp(n.mailSentAt)}・{n.mailSentBy}（{who}）</div>;
  }
  const send = async () => {
    setBusy(true); setError(null);
    try {
      await api.post(`/notifications/${n.id}/send-mail`, { subject, body });
      setOpen(false);
      await onSent();
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  };
  return (
    <div style={{ padding: "0 14px 8px" }}>
      {!open ? (
        <div className="row" style={{ gap: 8, alignItems: "center" }}>
          <span className="tag warn" style={{ fontSize: 11 }}>✉ メール未送信</span>
          <span className="faint" style={{ fontSize: 11.5, flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>宛先 {who}</span>
          <button className="btn btn-sm" onClick={() => setOpen(true)}>確認して送信</button>
        </div>
      ) : (
        <div className="stack" style={{ gap: 6, padding: 8, border: "1px solid var(--line)", borderRadius: 6, background: "var(--paper, #fff)" }}>
          <div style={{ fontSize: 11.5 }}><b>宛先</b> {who}</div>
          {mail.documentId ? <div style={{ fontSize: 11.5 }}><b>添付</b> 発行した書面の PDF（送るときに付けます）</div> : null}
          <label className="stack" style={{ fontSize: 11.5 }}>件名
            <input value={subject} onChange={(e) => setSubject(e.target.value)} />
          </label>
          <label className="stack" style={{ fontSize: 11.5 }}>本文
            <textarea rows={9} value={body} onChange={(e) => setBody(e.target.value)} style={{ fontSize: 12 }} />
          </label>
          {error && <div className="alert" style={{ fontSize: 11.5 }}>{error}</div>}
          <div className="row" style={{ gap: 6, justifyContent: "flex-end" }}>
            <button className="btn btn-sm" onClick={() => { setOpen(false); setSubject(mail.subject); setBody(mail.body); setError(null); }} disabled={busy}>やめる</button>
            <button className="btn btn-sm primary" onClick={() => void send()} disabled={busy || !subject.trim() || !body.trim()}>
              {busy ? "送信中…" : "このメールを送信"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

const POLL_MS = 120_000;

export function NotificationBell({ onOpen, slim }: { onOpen: (link: { view: string; id?: number | null }) => void; slim?: boolean }) {
  const [items, setItems] = useState<Item[]>([]);
  const [unread, setUnread] = useState(0);
  const [open, setOpen] = useState(false);
  /** 一覧はナビの外に出す（ナビは幅が狭く、はみ出すと切れる）。鈴の右に開く。 */
  const [at, setAt] = useState<{ left: number; top: number }>({ left: 0, top: 0 });

  const load = useCallback(async () => {
    try {
      const r = await api.get<{ items: Item[]; unread: number }>("/notifications");
      setItems(r.items); setUnread(r.unread);
    } catch { /* 通知が読めなくても画面は止めない（227 を当てる前など） */ }
  }, []);
  useEffect(() => {
    void load();
    const t = window.setInterval(() => void load(), POLL_MS);
    return () => window.clearInterval(t);
  }, [load]);

  // 画面を移ったとき・外を押したときに閉じる。
  const box = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(false);
    const outside = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    window.addEventListener("hashchange", close);
    document.addEventListener("mousedown", outside);
    return () => { window.removeEventListener("hashchange", close); document.removeEventListener("mousedown", outside); };
  }, [open]);

  const read = async (ids: number[] | null) => {
    try { await api.post("/notifications/read", { ids }); } catch { /* 既読にできなくても進む */ }
    await load();
  };

  return (
    <div ref={box} style={{ position: "relative", margin: "0 12px 8px" }}>
      <button className="nav-item" style={{ width: "100%", textAlign: "left" }}
              onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setAt({ left: r.right + 8, top: r.top }); setOpen((v) => !v); }}
              title="通知" aria-expanded={open}>
        {slim ? "🔔" : "🔔 通知"}
        {unread > 0 && <span className="tag warn" style={{ marginLeft: 6 }}>{unread}</span>}
      </button>
      {open && (
        <div className="panel" style={{ position: "fixed", left: at.left, top: at.top, zIndex: 50, width: 400, maxHeight: "70vh",
                                         overflowY: "auto", boxShadow: "0 6px 20px rgba(0,0,0,.15)" }}>
          <div className="panel-hd">
            <h2>通知</h2>
            <span style={{ flex: 1 }} />
            {unread > 0 && <button className="btn btn-sm" onClick={() => void read(null)}>すべて既読</button>}
            <button className="btn btn-sm" onClick={() => setOpen(false)}>閉じる</button>
          </div>
          {!items.length && <div className="panel-bd faint">通知はありません</div>}
          {items.map((n) => (
            <div key={n.id} style={{ borderTop: "1px solid var(--line)", background: n.read ? "none" : "var(--accent-soft)" }}>
              <button className="linky" onClick={() => { void read([n.id]); if (n.link) onOpen(n.link); setOpen(false); }}
                      style={{ display: "block", width: "100%", textAlign: "left", padding: "8px 14px", background: "none", color: "var(--ink)" }}>
                <div style={{ fontWeight: n.read ? 400 : 700, fontSize: 12.5 }}>{n.title}</div>
                <div className="faint" style={{ fontSize: 11.5, whiteSpace: "pre-wrap", maxHeight: 54, overflow: "hidden" }}>{n.body.split("\n\n")[0]}</div>
                <div className="faint" style={{ fontSize: 10.5 }}>{stamp(n.createdAt)}</div>
              </button>
              {n.mail && <MailDraft n={n} onSent={async () => { await read([n.id]); }} />}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
