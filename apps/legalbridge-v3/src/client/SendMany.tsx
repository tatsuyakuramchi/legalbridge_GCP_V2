import { DocPeek } from "./DocPeek.js";
import { useEffect, useState } from "react";
import { api, ApiError } from "./api.js";
import { MAIL_PURPOSES, type MailPurpose } from "../server/ops/mail-templates.js";
import { RecipientPicker, type Person } from "./RecipientPicker.js";

/**
 * 選んだ何枚かの文書を、1通・1封筒で送る。
 *
 * 同じ取引先へ発注書を数枚、あるいは発注書と検収書を1式で送る。1枚ずつ送ると
 * 相手の受信箱が同じ件名で埋まり、どれが何の組か読めなくなる。
 *
 * 相手先の違う文書は混ぜられない（サーバが弾く）。A社への便りに B社の発注書が
 * 付くのは取り返しがつかない。
 *
 * 束の画面から「発注書と検収書を 1 封筒で」と来たときは CloudSign を先に出し、
 * 署名者にその取引先の署名者（無ければ主担当）を入れておく。相手が 20 社あると、
 * 1 社ずつ探して足すのが一番時間を食う。
 */

interface Candidate {
  kind: "contact" | "staff"; name: string | null; email: string;
  belongsTo: string | null; role: string | null;
}

interface Doc { id: number; documentNo: string | null; counterparty: string | null; imported?: boolean; storageUrl?: string | null }
/** 設定の「メールの文面」から選ぶ文面。送付は文書の種類で検収書・計算書・その他に分かれる。 */
type Purpose = MailPurpose;
/** 決まった文面。設定で足した文面（custom:<key>）は /mail-purposes から足す。取引先への内容確認だけ記録が party_check。 */
const PURPOSES: Array<{ value: Purpose; label: string; hint: string; recordAs?: "party_check" }> =
  MAIL_PURPOSES.map((p) => (p.value === "party_check" || p.value === "contract_unify" ? { ...p, recordAs: "party_check" as const } : p));
interface Draft {
  to: Array<{ name: string | null; email: string }>; cc: Array<{ name: string | null; email: string }>;
  subject: string; body: string; warnings: string[];
  staffName?: string; staffNameFrom?: "notice" | "input" | null;
}
interface Outcome {
  sent: boolean; duplicated?: boolean; warnings?: string[];
  gate: { reasons: string[]; mode: string };
  preview?: { recipient: string; bodyPreview: string };
  externalId?: string;
  draft?: boolean;
}

export function SendMany(
  { documents, channels, isAdmin, initialWay, prefillSigners, prefillMail, title, onDone, onClose }: {
    documents: Doc[];
    channels: Array<{ channel: string; mode: "off" | "dry_run" | "live"; configured: boolean }>;
    isAdmin: boolean;
    /** 最初に開いておく送り方。省略すればメール。 */
    initialWay?: "mail" | "cloudsign";
    /** 相手先の署名者（無ければ主担当）を署名者に入れておく。相手先が 1 つのときだけ効く。 */
    prefillSigners?: boolean;
    /**
     * 内容確認のメールの宛先を入れておく（To＝取引先の主担当、無ければ署名者／Cc＝当社担当者・事業部の担当者）。
     * 1 枚目の文書の送り先候補から引く。
     */
    prefillMail?: boolean;
    title?: string;
    onDone: () => void;
    onClose: () => void;
  }
) {
  const numbers = documents.map((d) => d.documentNo ?? `#${d.id}`);
  const parties = [...new Set(documents.map((d) => d.counterparty ?? "（相手先なし）"))];
  // 相手先が1つに揃っているときは、その名前で候補を引いておく。
  const onePartyName = parties.length === 1 ? (documents[0]?.counterparty ?? "") : "";
  const [way, setWay] = useState<"mail" | "cloudsign">(initialWay === "cloudsign" && isAdmin ? "cloudsign" : "mail");
  const [mail, setMail] = useState<Record<string, Person[]>>({ to: [], cc: [], bcc: [] });
  const [sign, setSign] = useState<Record<string, Person[]>>({ signers: [], reportees: [] });
  const signFirst = initialWay === "cloudsign" && isAdmin;
  const [subject, setSubject] = useState(
    signFirst ? `${numbers.join("・")} 署名のお願い` : `${numbers.join("・")} のご確認`);
  const [body, setBody] = useState(signFirst
    ? `${numbers.join("・")} をお送りします。内容をご確認のうえ、ご署名をお願いいたします。`
    : `${numbers.join("・")} をお送りします。内容をご確認のうえ、問題なければご返信ください。`);
  const [attachPdf, setAttachPdf] = useState(true);
  /** 社内確認として送る（担当者に送って中身を見てもらう。相手先へは送っていない扱いで未送付に残る）。 */
  const [internal, setInternal] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [prefilled, setPrefilled] = useState<string | null>(null);
  /** 選んだ文面（設定の「メールの文面」）。選ばなければ上の簡単な文。 */
  const [purpose, setPurpose] = useState<Purpose | null>(null);
  const [purposes, setPurposes] = useState(PURPOSES);
  useEffect(() => {
    api.get<{ purposes: Array<{ value: Purpose; label: string; hint: string }> }>("/mail-purposes")
      .then((r) => setPurposes(r.purposes.map((p) => PURPOSES.find((x) => x.value === p.value) ?? p))).catch(() => setPurposes(PURPOSES));
  }, []);
  const [draftWarnings, setDraftWarnings] = useState<string[]>([]);

  // 文面を選ぶと、宛先・件名・本文を設定の文面から組み直す（1 通に全部の文書番号を載せる）。
  const [staffName, setStaffName] = useState("");
  const [staffFrom, setStaffFrom] = useState<"notice" | "input" | null>(null);
  async function loadDraft(p: Purpose, name: string = staffName) {
    setError(null);
    try {
      const d = await api.post<Draft>("/documents/mail-draft-many", { documentIds: documents.map((x) => x.id), purpose: p, staffName: name.trim() || null });
      setPurpose(p); setStaffFrom(d.staffNameFrom ?? null); if (d.staffName && !name.trim()) setStaffName(d.staffName);
      setMail({ to: d.to.map((x) => ({ email: x.email, name: x.name })), cc: d.cc.map((x) => ({ email: x.email, name: x.name })), bcc: [] });
      setSubject(d.subject); setBody(d.body); setDraftWarnings(d.warnings);
      setInternal(p === "owner_check");
      setPrefilled(null);
    } catch (e) { setError(e instanceof ApiError ? e.message : String(e)); }
  }

  // 署名者の自動入れ。取引先の連絡先のうち署名者の印が付いた人、無ければ主担当。
  // 見つからなければ何も入れない（探して足す）。
  useEffect(() => {
    if (!prefillSigners || !onePartyName) return;
    let live = true;
    api.get<{ recipients: Candidate[] }>(`/recipients/search?q=${encodeURIComponent(onePartyName)}`)
      .then((r) => {
        if (!live) return;
        const mine = r.recipients.filter((c) => c.kind === "contact" && c.belongsTo === onePartyName);
        const has = (c: Candidate, role: string) => (c.role ?? "").split(",").map((x) => x.trim()).includes(role);
        const picked = mine.filter((c) => has(c, "signer"));
        const primary = mine.filter((c) => has(c, "primary"));
        // 連絡先の無い取引先（個人に多い）は、取引先そのもののメール。
        const party = mine.filter((c) => has(c, "party"));
        const fallback = picked.length ? picked : primary.length ? primary : party;
        if (!fallback.length) { setPrefilled("取引先に署名者・主担当の連絡先もメールも無いので、探して足すか、アドレスを直接入れてください"); return; }
        setSign((prev) => prev.signers.length ? prev
          : { ...prev, signers: fallback.map((c) => ({ email: c.email, name: c.name })) });
        setPrefilled(`署名者に取引先の${picked.length ? "署名者" : primary.length ? "主担当" : "メール"}を入れておきました。違えば外してください`);
      })
      .catch(() => { if (live) setPrefilled(null); });
    return () => { live = false; };
  }, [prefillSigners, onePartyName]);

  // 内容確認のメール：To に取引先（主担当、無ければ署名者）、Cc に当社担当者・事業部の担当者。
  useEffect(() => {
    if (!prefillMail || !documents[0]) return;
    let live = true;
    type P = { name: string | null; email: string | null; roles?: string[] } | null;
    api.get<{ contacts: Array<{ name: string | null; email: string; roles: string[] }>; signers: Array<{ name: string | null; email: string }>;
              owner: P; requester: P }>(`/documents/${documents[0].id}/recipients`)
      .then((r) => {
        if (!live) return;
        const primaries = r.contacts.filter((c) => c.roles.includes("primary"));
        const to = (primaries.length ? primaries : r.signers).filter((c) => c.email).map((c) => ({ email: c.email, name: c.name }));
        const cc = [r.owner, r.requester].filter((x): x is NonNullable<P> => Boolean(x?.email))
          .map((x) => ({ email: x.email!, name: x.name }))
          .filter((x, i, a) => a.findIndex((y) => y.email === x.email) === i && !to.some((t) => t.email === x.email));
        setMail((prev) => prev.to.length || prev.cc.length ? prev : { ...prev, to, cc });
        setPrefilled(to.length || cc.length
          ? "宛先に取引先の主担当、Cc に当社担当者・事業部の担当者を入れておきました。違えば外してください"
          : "取引先・担当者の連絡先が見つからないので、探して足してください");
      })
      .catch(() => undefined);
    return () => { live = false; };
  }, [prefillMail, documents[0]?.id]);

  const modeOf = (ch: string) => channels.find((c) => c.channel === ch)?.mode ?? "off";
  const label = { off: "止めています", dry_run: "検証（送りません）", live: "送ります" } as const;

  async function send() {
    if (busy) return;   // 連打しても二度は送らない
    setBusy(true); setError(null); setOutcome(null);
    try {
      const r = way === "mail"
        ? await api.post<{ outcome: Outcome }>("/documents/send-many", {
            documentIds: documents.map((d) => d.id),
            to: mail.to.map((p) => p.email), cc: mail.cc.map((p) => p.email),
            bcc: mail.bcc.map((p) => p.email), subject, body, attachPdf, internal,
            recordAs: PURPOSES.find((x) => x.value === purpose)?.recordAs ?? "sent"
          })
        : await api.post<{ outcome: Outcome }>("/documents/sign-many", {
            documentIds: documents.map((d) => d.id),
            signers: sign.signers.map((p) => ({ email: p.email, name: p.name ?? undefined })),
            reportees: sign.reportees.map((p) => ({ email: p.email, name: p.name ?? undefined })),
            subject, body
          });
      setOutcome(r.outcome);
      if (r.outcome.sent) onDone();
    } catch (e) { setError(e instanceof ApiError ? e.message : String(e)); }
    finally { setBusy(false); }
  }

  const ready = way === "mail"
    ? mail.to.length > 0 && subject.trim() && body.trim()
    : sign.signers.length > 0;

  return (
    <div className="panel">
      <div className="panel-hd">
        <h2>{title ?? `選んだ ${documents.length} 件を送る`}</h2>
        <span className="faint">{parties.join("・")}　{documents.map((d, i) => (
          <span key={d.id}>{i > 0 && "・"}{d.documentNo ?? `#${d.id}`} <DocPeek id={d.id} imported={d.imported} storageUrl={d.storageUrl} documentNo={d.documentNo} /></span>
        ))}</span>
        <button className="btn btn-sm" style={{ marginLeft: "auto" }} onClick={onClose}>やめる</button>
      </div>
      <div className="panel-bd stack">
        {/* 相手先が混ざっていたらサーバが弾くが、押す前に分かるほうがよい。 */}
        {parties.length > 1 && (
          <div className="alert">
            相手先の違う文書が混ざっています（{parties.join("・")}）。
            1通にまとめると、片方への便りにもう片方の書類が付きます。相手先ごとに選び直してください。
          </div>
        )}

        <div className="tabs">
          <button aria-selected={way === "mail"} onClick={() => setWay("mail")}>
            メール（{label[modeOf("gmail")]}）
          </button>
          <button aria-selected={way === "cloudsign"} onClick={() => setWay("cloudsign")}
                  disabled={!isAdmin}
                  title={isAdmin ? undefined : "署名依頼は admin だけです"}>
            CloudSign に下書きを作る（{label[modeOf("cloudsign")]}）
          </button>
        </div>

        {way === "mail" && (
          <div className="stack" style={{ gap: 4 }}>
            <div className="row" style={{ flexWrap: "wrap" }}>
              <span className="faint">文面：</span>
              {purposes.map((p) => (
                <button key={p.value} className="chip" aria-pressed={purpose === p.value} title={p.hint}
                        disabled={busy || parties.length > 1} onClick={() => void loadDraft(p.value)}>{p.label}</button>
              ))}
            </div>
          {staffFrom !== "notice" && (
            <label className="field" style={{ maxWidth: 420 }}>
              <span>担当者名（通知条項に当社担当者が無いとき。{"{担当者名}"} に入る）</span>
              <input value={staffName} placeholder="例：倉持" disabled={busy}
                     onChange={(e) => setStaffName(e.target.value)}
                     onBlur={() => { if (purpose) void loadDraft(purpose, staffName); }} />
            </label>
          )}
            <div className="faint">運用 → 設定 →「メールの文面」から組みます（文書番号・金額は全部をつなぎます）。選んだあとに直せます</div>
            {draftWarnings.map((w) => <div key={w} className="note warn">{w}</div>)}
          </div>
        )}
        {way === "mail" ? (
          <RecipientPicker value={mail} onChange={setMail} initialKeyword={onePartyName}
            fields={[
              { key: "to", label: "To", hint: "宛先。1人以上" },
              { key: "cc", label: "Cc", hint: "相手にも見える写し。相手先へ送るときは、設定の法務のメールの宛先も自動で Cc に入ります" },
              { key: "bcc", label: "Bcc", hint: "相手には見えない写し" }
            ]} />
        ) : (
          <RecipientPicker value={sign} onChange={setSign} initialKeyword={onePartyName}
            fields={[
              { key: "signers", label: "署名者", hint: "並べた順に署名を求めます。1人以上" },
              { key: "reportees", label: "確認者・CC", hint: "署名はしませんが、書類を見られます" }
            ]} />
        )}

        <div className="frow"><div className="flabel"><span>件名</span></div>
          <div className="fbody">
            <input value={subject} onChange={(e) => setSubject(e.target.value)} />
          </div></div>
        <div className="frow"><div className="flabel"><span>本文</span></div>
          <div className="fbody">
            <textarea rows={5} value={body} onChange={(e) => setBody(e.target.value)} />
          </div></div>

        {way === "mail" && (
          <label className="row">
            <input type="checkbox" checked={attachPdf}
                   onChange={(e) => setAttachPdf(e.target.checked)} />
            <span>PDF を添える（{documents.length} 枚）</span>
          </label>
        )}
        {way === "mail" && (
          <label className="row" style={{ alignItems: "flex-start" }}>
            <input type="checkbox" checked={internal} onChange={(e) => setInternal(e.target.checked)} />
            <span>
              社内確認として送る（相手先にはまだ送っていない扱い）
              <div className="faint" style={{ fontSize: "0.85em" }}>
                宛先を当社の担当者に替えてください。送ったあとも未送付の一覧に残り、支払文書の「未送付」も消えません。
                担当者の確認が済んだら、あらためて相手先へ送ります
              </div>
              {internal && <div className="warn" style={{ fontSize: "0.85em" }}>To・Cc・Bcc に相手先の連絡先が残っていないか確かめてください</div>}
            </span>
          </label>
        )}
        {way === "cloudsign" && (
          <div className="note">
            {documents.length} 枚を1つの封筒に入れて、CloudSign に<b>下書き</b>として作ります（相手にはまだ届きません）。
            CloudSign の画面で中身を確かめてから送ってください。署名者は並べた順に署名します。
            送ったら、束の画面の「CS」の札で「送信済」を記録します。
            {prefilled && <div className="faint" style={{ marginTop: 4 }}>{prefilled}</div>}
          </div>
        )}

        {busy && (
          <div className="sending" role="status" aria-live="polite">
            <span className="spin" />
            <span><b>{way === "mail" ? "メールを送っています" : "CloudSign に下書きを作っています"}</b>　PDF を作って送っているので、しばらくお待ちください（二度押しは要りません）</span>
          </div>
        )}
        {error && <div className="alert">{error}</div>}
        {outcome && (
          <div className={outcome.sent ? "note ok" : "note warn"}>
            {outcome.sent
              ? outcome.draft
                ? `CloudSign に下書きを作りました${outcome.externalId ? `（${outcome.externalId}）` : ""}。送信は CloudSign の画面から行ってください`
                : `送りました${outcome.externalId ? `（${outcome.externalId}）` : ""}`
              : outcome.duplicated
                ? "同じ内容をすでに送っています（二重には送りません）"
                : `送っていません：${outcome.gate.reasons.join("／")}`}
            {(outcome.warnings ?? []).map((w) => <div key={w} className="danger" style={{ marginTop: 4 }}>⚠ {w}</div>)}
            {outcome.preview && (
              <div className="faint" style={{ marginTop: 4 }}>
                宛先 {outcome.preview.recipient}／{outcome.preview.bodyPreview.slice(0, 120)}
              </div>
            )}
          </div>
        )}

        <div className="row">
          <button className="btn primary" disabled={busy || !ready || parties.length > 1}
                  onClick={() => void send()}>
            {busy ? "送っています…" : way === "mail" ? "メールで送る" : "CloudSign に下書きを作る"}
          </button>
          <span className="faint">
            送る前に、宛先と添える書類を確かめてください。送った記録は案件のやり取りに残ります
          </span>
        </div>
      </div>
    </div>
  );
}
