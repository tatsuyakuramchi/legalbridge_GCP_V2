import { useEffect, useState } from "react";
import { DOCUMENT_STATE_NOTE, StatusTag } from "./labels.js";

import { Relations, type EntityKind } from "./Relations.js";
import { DocumentParties } from "./DocumentParties.js";
import { DocumentEvents } from "./DocumentEvents.js";
import { DocumentSend } from "./DocumentSend.js";
import { DocumentAttachFile } from "./DocumentImport.js";
import { api, ApiError } from "./api.js";
import { CollectedListPanel } from "./CollectedListPanel.js";
import { DocumentRolesPanel } from "./DocumentRoles.js";

const SENT_VIA_LABEL: Record<string, string> = {
  gmail: "メール", cloudsign: "CloudSign", post: "郵送", hand: "手渡し", email_other: "別のメール",
  cloudsign_ui: "CloudSign の画面", past: "過去分", other: "その他"
};
const RECEIVED_VIA_LABEL: Record<string, string> = {
  signed_copy: "署名済みの控え", reply: "メールの返信", verbal: "口頭・電話", confirmed: "相手の確認",
  cloudsign: "CloudSign 締結", past: "過去分", other: "その他"
};

/**
 * 文書1件の詳細。
 *
 * これまで一覧の行にボタンが7つ並んでいて、その状態でできないものも混ざって
 * いた（発行済みに「編集」が出るなど）。状態ごとに、いまできることだけを出す。
 *
 * 差し替えは版の連鎖として見せる。以前は状態に「差し替え済み」と出るだけで、
 * 何に差し替わったのかが画面のどこにも無かった。
 */

export interface DocumentRow {
  id: number; documentNo: string | null; status: string; templateLabel: string | null;
  /** ひな形の鍵（取込文書は null）。 */
  templateKey?: string | null;
  /** 紙・メールに出る番号。訂正版は枝番（-R2）を外した本体＋選んだなら「（改訂 n）」。 */
  printedNo?: string | null;
  title: string | null; counterparty: string | null;
  conditionCount: number;
  conditions: Array<{ id: number; conditionNo: string | null }>;
  matterId: number | null; matterNo: string | null;
  supersedesId: number | null;
  supersededById: number | null; supersededByNo: string | null;
  issuedAt: string | null; storageUrl: string | null;
  imported: boolean;
  /** 相手方が付けた文書番号の控え（A-072）。 */
  counterpartyDocNo?: string | null;
  /** 役割（終了・清算（中間）…）。一覧で引いたときだけ入る。docs/document-roles.md */
  roles?: Array<{ role: string; label: string; applied: boolean; applicable?: boolean }>;
  /** 人が見る段階。下書き → 決定済み → 送信済み（退いた版・無効はそのまま）。 */
  phase: "draft" | "decided" | "sent" | "superseded" | "void";
  sentAt: string | null;
  /** gmail / cloudsign / post / hand / email_other / cloudsign_ui / past / other（A-074）。 */
  sentVia: string | null;
  receivedAt?: string | null;
  receivedVia?: string | null;
  /**
   * この文書の実績にもう立っている支払（取消済みを除く）。
   * 一覧の行には付かないので、詳細を引いたときだけ入る。
   */
  payments?: Array<{
    id: number; paymentNo: string | null; status: string; amount: number; dueOn: string | null;
  }>;
}

export interface TemplateOption { templateKey: string; label: string; category: string | null }

interface Integrations {
  drive: { documents: boolean; matterFolders: boolean };
  channels: Array<{ channel: string; mode: "off" | "dry_run" | "live"; configured: boolean }>;
}

const day = (iso: string | null) => (iso ? iso.slice(0, 10) : "—");

/** 版の連鎖の中から文書番号を引く。番号の無い版は id で呼ぶ。 */
const byNo = (versions: DocumentRow[], id: number) =>
  versions.find((v) => v.id === id)?.documentNo ?? `#${id}`;

/**
 * 相手方が付けた文書番号の控え（A-072）。当社の番号とは別に持ち、
 * 個別条件書・発注書・検収書・計算書で引用するとき 当社／相手方／両方 を選べる。
 * 相手方の番号は相手方の文書が届いてから分かるので、決定済みの文書にもあとから控えられる。
 */
function CounterpartyNo({ doc, busy, onChanged, readOnly }: { doc: DocumentRow; busy: boolean; onChanged: () => void; readOnly:boolean }) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(doc.counterpartyDocNo ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (doc.status === "void") return null;
  async function save() {
    setSaving(true); setError(null);
    try {
      await api.put(`/documents/${doc.id}/counterparty-no`, { counterpartyDocNo: value.trim() || null });
      setEditing(false); onChanged();
    } catch (e) { setError(e instanceof ApiError ? e.message : String(e)); }
    finally { setSaving(false); }
  }
  if (!editing || readOnly) {
    return (
      <span className="row" style={{ gap: 4, alignItems: "center" }} title="相手方が付けた文書番号の控え。引用するとき 当社番号／相手方番号／両方 を選べます">
        {doc.counterpartyDocNo
          ? <span className="faint">相手方番号 <b className="code">{doc.counterpartyDocNo}</b></span>
          : <span className="faint">相手方番号なし</span>}
        {!readOnly && <button type="button" className="linky" disabled={busy} onClick={() => { setValue(doc.counterpartyDocNo ?? ""); setEditing(true); }}>
          {doc.counterpartyDocNo ? "直す" : "控える"}
        </button>}
      </span>
    );
  }
  return (
    <span className="row" style={{ gap: 4, alignItems: "center" }}>
      <input value={value} placeholder="相手方の文書番号" aria-label="相手方の文書番号" style={{ width: 180 }}
             onChange={(e) => setValue(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") void save(); }} />
      <button type="button" className="btn btn-sm primary" disabled={saving} onClick={() => void save()}>{saving ? "保存中…" : "保存"}</button>
      <button type="button" className="btn btn-sm" disabled={saving} onClick={() => setEditing(false)}>やめる</button>
      {error && <span className="alert">{error}</span>}
    </span>
  );
}

export function DocumentDetail(
  { doc, versions, templates, integrations, busy, onOpen, onChanged, onLinkCondition, openConditions,
    onEditDraft, onIssueDraft, onReissue, onReissueJudge, onDerive, onVoid, onStore, onPayment, onSettleFromOrder,
    isAdmin, onSelect, openStep, readOnly = false }: {
    readOnly?: boolean;
    /** 決定した発注書から検収書・役務提供完了通知書を作る（支払文書 →「発注書から検収書」へ）。 */
    onSettleFromOrder?: (id: number) => void;
    /** 送る流れで最初に開く段（URL から）。あれば「送る」も開く。 */
    openStep?: string | null;
    doc: DocumentRow;
    /** 「下敷きに次を作る」で選べるひな形。 */
    templates: TemplateOption[];
    /** 古い順に並べた版の連鎖。1件だけなら履歴は出さない。 */
    versions: DocumentRow[];
    integrations: Integrations | null;
    busy: boolean;
    onOpen?: (kind: EntityKind, id: number) => void;
    onChanged: () => void;
    onEditDraft: (id: number) => void;
    onIssueDraft: (id: number) => void;
    /** 訂正版を作る（作業テーブルの①へ）。 */
    onReissue: (id: number, no: string | null) => void;
    /** 店舗イベント審判の画面で訂正版を作る（発注書だけ）。 */
    onReissueJudge?: (id: number) => void;
    /** この文書を下敷きに、別の（または同じ）ひな形で次の下書きを作る。 */
    /** 下敷きにして次を作る（作業テーブルの①へ。どの文書を作るかはそこで決める）。 */
    onDerive: (id: number) => void;
    onVoid: (id: number, no: string | null) => void;
    onStore: (id: number) => void;
    /** この書類から支払を立てる。検収書と利用許諾計算書だけが対象。 */
    onPayment?: (id: number) => void | Promise<void>;
    /** 送る（内容確認メール → CloudSign）を開いた状態で描く。 */
    isAdmin?: boolean;
    onSelect: (id: number) => void;
    /** 「つながり」の条件明細の欄を開く。 */
    onLinkCondition: () => void;
    /** 開いた状態で描く（上の案内から押されたとき）。 */
    openConditions?: boolean;
  }
) {
  const note = doc.imported && doc.status === "draft"
    ? { headline: "番号だけ取ってあります（ファイル待ち）。",
        detail: "番号を本文に書き込んだファイルを付けると決定済みになります。中身はこのシステムでは作りません。" }
    : DOCUMENT_STATE_NOTE[doc.phase] ?? { headline: doc.status, detail: "" };
  // 連携が全部 off（予備系）でも「送る」は出す。送信の口が無くても、相手の確認と
  // CloudSign の状態は手で記録できるので、閉じてしまうと段が進められない。
  const canSend = !readOnly && doc.status === "issued";
  // 「送る」を開いているか。決定済みなら既定で開く（次にやることがこれ）。
  const [sending, setSending] = useState(doc.phase === "decided" || Boolean(openStep));
  // この版を直している最中の下書き。あるあいだは、もう1枚作らせない
  // （発行できるのは1枚だけなので、残りは行き場が無くなる）。
  const pending = versions.find((v) => v.supersedesId === doc.id && v.status === "draft") ?? null;
  // 条件明細が繋がっていない。書類は条件の出力物なので、繋がっていないと
  // 「何の取引から出た紙か」が分からない。移行してきた文書はほぼこの状態。
  const unlinked = doc.conditions.length === 0;

  return (
    <div className="stack">
      <div className="panel">
        <div className="panel-hd">
          <h2 className="code">{doc.documentNo ?? "（未決定）"}</h2>
          {/* 訂正版は社内の番号に枝番が付く。相手に出る番号はここに出す（違うときだけ）。 */}
          {doc.printedNo && doc.printedNo !== doc.documentNo && (
            <span className="faint" title="紙とメールに出る番号。枝番（-R）は社内の番号です">
              紙には <b className="code">{doc.printedNo}</b>
            </span>
          )}
          <span className="tag">{doc.templateLabel ?? "種別なし"}</span>
          <StatusTag kind="document" value={doc.phase} />
          {doc.imported && <span className="tag">取込</span>}
          {doc.imported && doc.status === "draft" && <span className="tag warn">番号のみ・ファイル待ち</span>}
          <CounterpartyNo doc={doc} busy={busy} onChanged={onChanged} readOnly={readOnly}/>
        </div>
        <div className="panel-bd stack">
          {/* 役割（何のための文書か。終了・清算…）。docs/document-roles.md */}
          <DocumentRolesPanel key={doc.id} documentId={doc.id} editable={!readOnly && doc.status !== "void"} onChanged={onChanged} />
          <div className={`state ${doc.phase}`}>
            <span className="mark" />
            <span className="txt">
              <b>{note.headline}</b>
              <span>
                {note.detail}
                {doc.phase === "sent" && doc.sentAt && (
                  <>　最後に送ったのは {day(doc.sentAt)}（{SENT_VIA_LABEL[doc.sentVia ?? ""] ?? "メール"}）。
                    {doc.receivedAt && <>受領 {day(doc.receivedAt)}（{RECEIVED_VIA_LABEL[doc.receivedVia ?? ""] ?? "記録あり"}）。</>}</>
                )}
                {doc.status === "superseded" && doc.supersededByNo && (
                  <>　現行は <b className="code">{doc.supersededByNo}</b> です。</>
                )}
              </span>
            </span>
          </div>

          {/* 番号を先に取った文書。本文に番号を書き込んだファイルを付けると決定済みになる。 */}
          {!readOnly && doc.imported && doc.status === "draft" && (
            <div className="note stack" style={{ gap: 6 }}>
              <span>
                番号 <b className="code">{doc.documentNo}</b> は取ってありますが、まだファイルがありません。
                番号を本文に書き込んだファイルを付けると決定済みになり、送付や実績の紐づけができます。
              </span>
              <div className="row">
                <DocumentAttachFile documentId={doc.id} documentNo={doc.documentNo} onDone={onChanged} />
                <button className="btn" disabled={busy}
                        onClick={() => onVoid(doc.id, doc.documentNo)}>番号を使わない（破棄）</button>
              </div>
            </div>
          )}

          {/* 状態ごとに、できることだけを出す。 */}
          <div className="row">
            {!readOnly && doc.status === "draft" && !doc.imported && (<>
              <button className="btn primary" disabled={busy}
                      onClick={() => onEditDraft(doc.id)}>中身を直す</button>
              <button className="btn" disabled={busy}
                      onClick={() => onIssueDraft(doc.id)}>
                {doc.supersedesId ? "訂正版の内容を確認" : "内容を確認して決定"}
              </button>
              <button className="btn" disabled={busy}
                      onClick={() => onVoid(doc.id, doc.documentNo)}>破棄する</button>
            </>)}

            {doc.status === "issued" && (<>
              {!doc.imported && (<>
                <a className="btn" href={`/api/v3/documents/${doc.id}/html`}
                   target="_blank" rel="noreferrer">本文を見る</a>
                <a className="btn" href={`/api/v3/documents/${doc.id}/pdf`}>PDF</a>
              </>)}
              {doc.storageUrl
                ? <a className="btn" href={doc.storageUrl} target="_blank" rel="noreferrer">
                    {doc.imported ? "ファイル" : "Drive で開く"}
                  </a>
                : !readOnly && !doc.imported && integrations?.drive.documents
                  ? <button className="btn" disabled={busy}
                            onClick={() => onStore(doc.id)}>Drive に保存</button>
                  : null}
              {canSend && (
                <button className={doc.phase === "decided" ? "btn primary" : "btn"} disabled={busy}
                        aria-pressed={sending} onClick={() => setSending((v) => !v)}>送る</button>
              )}
              {!doc.imported && (!readOnly || pending) && (pending
                ? <button className="btn"
                          onClick={() => onSelect(pending.id)}>訂正版の下書きを開く</button>
                : <button className="btn" disabled={busy}
                          onClick={() => onReissue(doc.id, doc.documentNo)}>訂正版を作る</button>
              )}
              {/* 審判の発注書は 店舗・開催日 から組み直すほうが早い。手で作った発注書もここから直せる。 */}
              {!readOnly && !doc.imported && !pending && onReissueJudge && doc.templateKey === "purchase_order" && doc.status === "issued" && (
                <button className="btn" disabled={busy} title="店舗・取引先・開催日から明細を組み直して訂正版を作る"
                        onClick={() => onReissueJudge(doc.id)}>訂正版を作る（店舗イベント審判）</button>
              )}
              {/* 当社の支払は検収書か利用許諾計算書から起きる。支払を立てないと
                  経理提出用の一覧に出ない。
                  すでに立っていれば押せない。押してから「すでに支払 #26 が
                  あります」と断られるより、何が立っているかを先に出す。 */}
              {onPayment && (
                doc.payments?.length
                  ? <span className="faint" title="同じ実績に2件の支払は立てられません。立て直すなら、お金の画面でその支払を取り消してください">
                      支払は立っています：
                      {doc.payments.map((y) => (
                        <span key={y.id} style={{ marginLeft: 4 }}>
                          <span className="code">{y.paymentNo ?? `#${y.id}`}</span>{" "}
                          <StatusTag kind="payment" value={y.status} />{" "}
                          ¥{y.amount.toLocaleString("ja-JP")}
                          {y.dueOn ? `（期日 ${y.dueOn}）` : ""}
                        </span>
                      ))}
                    </span>
                  : !readOnly ? <button className="btn" disabled={busy}
                            onClick={() => void onPayment(doc.id)}>支払を立てる</button> : <span className="faint">支払記録なし</span>
              )}
              {!readOnly && onSettleFromOrder && !doc.imported
                && (doc.templateKey === "purchase_order" || doc.templateKey === "intl_purchase_order") && (
                <button className="btn primary" disabled={busy}
                        title="この発注書に結んだ条件だけで検収書・役務提供完了通知書を作る。実費・手数料はかかった額を入れる"
                        onClick={() => onSettleFromOrder(doc.id)}>
                  この発注書から検収書を作る
                </button>
              )}
              {!readOnly && <><button className="btn" disabled={busy} title="この文書を下敷きに、次の書類（発注書のあとの検収書など）を作業テーブルで作る。この文書は残る"
                      onClick={() => onDerive(doc.id)}>
                下敷きに次を作る
              </button>
              <button className="btn" disabled={busy}
                      onClick={() => onVoid(doc.id, doc.documentNo)}>無効にする</button></>}
            </>)}

            {doc.status === "superseded" && (<>
              <a className="btn" href={`/api/v3/documents/${doc.id}/pdf`}>PDF</a>
              {doc.supersededById && (
                <button className="btn primary"
                        onClick={() => onSelect(doc.supersededById!)}>現行の版を開く</button>
              )}
            </>)}

            {doc.status === "void" && !doc.imported && (
              <a className="btn" href={`/api/v3/documents/${doc.id}/pdf`}>PDF</a>
            )}
          </div>

          {!readOnly && doc.status === "issued" && !doc.imported && (
            <div className="faint">
              {pending
                ? "この版を直している下書きがあります。まだ有効なのはこの版で、"
                  + "下書きを決定した瞬間に入れ替わります。下書きを捨ててもこの版は残ります。"
                : "直すなら「訂正版を作る」。作業テーブルで理由を書くと、条件明細も実績も引き継いだ下書きができ、決定した瞬間にこの版と入れ替わります。"
                  + "次の書類（発注書のあとの検収書など）なら「下敷きに次を作る」。作業テーブルで何を作るか決めます。この版はそのまま残ります。"}
            </div>
          )}

          {/*
            繋ぎ直しは下の「つながり」でできるが、そこはページの一番下にある。
            欠けているときだけ上に出して、押せばその欄が開くようにする。
          */}
          {unlinked && (
            <div className="note warn">
              条件明細が繋がっていません。この書類がどの取引から出たものかが辿れません。
              {" "}
              {!readOnly && <button className="linky" onClick={onLinkCondition}>
                下の「つながり」で繋ぐ
              </button>}
            </div>
          )}

          {doc.status === "draft" && doc.supersedesId !== null && (
            <div className="faint">
              {byNo(versions, doc.supersedesId)} の訂正版です。
              決定すると、その版が退いて、結びついている実績もこちらへ移ります。
              前の版を無効にする操作は要りません。
            </div>
          )}
        </div>
      </div>

      {!readOnly && sending && doc.status === "issued" && (
        <DocumentSend documentId={doc.id} documentNo={doc.documentNo} templateLabel={doc.templateLabel}
                      matterId={doc.matterId} channels={integrations?.channels ?? []}
                      isAdmin={isAdmin ?? true} onChanged={onChanged} onClose={() => setSending(false)}
                      initialOpen={openStep ?? null} />
      )}

      {/* 版の履歴。1版しかないときは出さない（枠だけ増えても読むものが無い）。 */}
      {versions.length > 1 && (
        <div className="panel">
          <div className="panel-hd">
            <h2>版の履歴</h2><span className="faint">{versions.length} 版</span>
          </div>
          <div className="panel-bd">
            <ol className="hist">
              {versions.map((v) => (
                <li key={v.id} className={v.id === doc.id ? "cur" : ""}>
                  <span className="tick"><span className="pip" /></span>
                  <span className="meta">
                    <span className="row" style={{ gap: 7 }}>
                      <button className="linky code" onClick={() => onSelect(v.id)}>
                        {v.documentNo ?? "（未決定）"}
                      </button>
                      {v.id === doc.id
                        ? <span className="tag accent">この版</span>
                        : <StatusTag kind="document" value={v.phase} />}
                    </span>
                    <span className="faint">{day(v.issuedAt)}</span>
                  </span>
                </li>
              ))}
            </ol>
          </div>
        </div>
      )}

      {/*
        決定済みの文書だけ。下書きは決定のときに実績を選ぶので、ここで先に
        結ぶと二重になる。取込文書は決定の経路を通っていないので、ここが
        唯一の結び先になる。
      */}
      {(doc.status === "issued" || doc.status === "superseded") && (
        <DocumentEvents documentId={doc.id} documentNo={doc.documentNo}
                        conditions={doc.conditions} onChanged={onChanged} readOnly={readOnly} />
      )}

      {/* 画集（対象著作物明細方式）：別紙の版（改訂明細の作成・受領の記録・別紙だけの PDF）。 */}
      {(doc.templateKey === "pub_collected_terms_v5" || doc.templateKey === "pub_collected_license")
        && doc.status !== "draft" && doc.status !== "void" && (
        <CollectedListPanel documentId={doc.id} canEdit={!readOnly && doc.status === "issued" && isAdmin !== false} />
      )}

      <LegacyLinks documentId={doc.id} onOpen={onOpen} />

      {/* 連名の条件書・3 社契約：文書は 1 件のまま、関わる取引先を役割つきで持つ（docs/v3-tidy.md 型 3）。 */}
      <DocumentParties documentId={doc.id} onOpen={onOpen} onChanged={onChanged} />

      <Relations kind="document" id={doc.id} initialOpen={openConditions ? "conditions" : undefined}
                 onOpen={onOpen} onChanged={onChanged} />
    </div>
  );
}

interface LegacyLinkData {
  predecessors: Array<{ documentId: number | null; documentNo: string; issuedOn: string | null; order: { id: number; orderNo: string } }>;
  successors: Array<{ order: { id: number; orderNo: string; title: string };
                      documents: Array<{ id: number; documentNo: string | null; title: string | null; templateLabel: string | null; status: string }> }>;
}
const LEGACY_STATUS: Record<string, string> = { draft: "下書き", issued: "決定済み", superseded: "訂正済み" };

/**
 * 過去文書との紐づけ。過去の発注を整理して取り込んだ台帳は、もとの発注書を番号で引用している。
 * 新しい文書からはもとの発注書へ、もとの発注書からはそれを引き継いだ台帳と文書へ、ここから辿れる。繋がりが無ければ出さない。
 */
function LegacyLinks({ documentId, onOpen }: { documentId: number; onOpen?: (kind: EntityKind, id: number) => void }) {
  const [data, setData] = useState<LegacyLinkData | null>(null);
  useEffect(() => {
    let live = true;
    setData(null);
    api.get<LegacyLinkData>(`/documents/${documentId}/legacy-links`).then((r) => { if (live) setData(r); }).catch(() => undefined);
    return () => { live = false; };
  }, [documentId]);
  if (!data || (!data.predecessors.length && !data.successors.length)) return null;
  return (
    <div className="panel">
      <div className="panel-hd"><h2>過去文書との紐づけ</h2>
        <span className="faint">過去の発注を整理して取り込んだ台帳が引用している、もとの発注書との繋がり</span></div>
      <div className="panel-bd stack" style={{ gap: 8 }}>
        {data.predecessors.length > 0 && (
          <div className="stack" style={{ gap: 4 }}>
            <div className="faint" style={{ fontWeight: 600 }}>引き継いでいる過去の文書（旧発注番号）</div>
            {data.predecessors.map((p) => (
              <div key={`${p.order.id}:${p.documentNo}`} className="row" style={{ gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                {p.documentId && onOpen
                  ? <button className="linky code" onClick={() => onOpen("document", p.documentId!)}>{p.documentNo}</button>
                  : <span className="code">{p.documentNo}</span>}
                {p.issuedOn && <span className="faint">{p.issuedOn}</span>}
                {!p.documentId && <span className="tag" title="この番号の文書はシステムに登録されていません。番号だけを引用しています">番号だけの引用</span>}
                <span className="faint">発注台帳 {p.order.orderNo} が引用</span>
              </div>
            ))}
          </div>
        )}
        {data.successors.map((s) => (
          <div key={s.order.id} className="stack" style={{ gap: 4 }}>
            <div className="faint" style={{ fontWeight: 600 }}>この文書を引き継いだ発注台帳 <span className="code">{s.order.orderNo}</span> {s.order.title}</div>
            {!s.documents.length && <span className="faint">この台帳からは、まだ文書が出ていません</span>}
            {s.documents.map((d) => (
              <div key={d.id} className="row" style={{ gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                {onOpen ? <button className="linky code" onClick={() => onOpen("document", d.id)}>{d.documentNo ?? `#${d.id}`}</button>
                  : <span className="code">{d.documentNo ?? `#${d.id}`}</span>}
                {d.templateLabel && <span className="tag">{d.templateLabel}</span>}
                <span>{d.title}</span>
                <span className="faint">{LEGACY_STATUS[d.status] ?? d.status}</span>
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}
