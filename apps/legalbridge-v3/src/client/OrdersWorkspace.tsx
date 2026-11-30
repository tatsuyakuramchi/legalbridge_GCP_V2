import { useCallback, useEffect, useMemo, useState } from "react";
import { api, ApiError } from "./api.js";
import { useReadOnly } from "./read-only.js";
import { SearchSelect, searchParties, type SearchOption } from "./SearchSelect.js";
import { LINE_FIELDS, ORDER_FIELDS, lineText, type LineKey } from "../server/orders/ledger.js";
import type { OrderDetail, OrderOutlook, OrderSummary } from "../server/orders/service.js";

/**
 * 発注台帳（docs/v3-outsourcing-orders.md §5）。
 *
 * 発注を 1 通の文書ではなく台帳で持つ。欄の値と未定事項（理由・予定日）、経過（提出・確定・延長・校了…）を
 * 積み上げ、どの段階でも右の「いま発行すると」でその時点の発注書を出せる。
 * 文書作成の画面からは切り離してある（仕様を固めながら進める業務委託の発注はここから作る）。
 */

const STATE_LABEL: Record<string, string> = { drafting: "未発行", active: "発行済み・進行中", closed: "完了", void: "無効" };
const STYLE_LABEL: Record<string, string> = { evolving: "仕様を固めながら進める", fixed: "仕様が決まっている" };
const CLASS_LABEL: Record<string, string> = { required: "空欄にできない", fixed: "固定文言", deferrable: "未定にできる", optional: "任意" };
const FILTERS: Array<{ key: string; label: string }> = [
  { key: "open", label: "進行中" }, { key: "drafting", label: "未発行" }, { key: "active", label: "発行済み" },
  { key: "closed", label: "完了" }, { key: "", label: "すべて" }
];
const EVENT_TYPES: Array<{ key: string; label: string }> = [
  { key: "submission", label: "提出" }, { key: "change_request", label: "変更の求め" },
  { key: "consult_request", label: "協議の申出" }, { key: "final_notice", label: "校了の通知" }, { key: "note", label: "記録" }
];
const KIND_TONE: Record<string, string> = {
  initial_provisional: "var(--warn-soft)", initial: "var(--accent-soft)", supplement: "var(--in-soft)",
  change: "var(--out-soft)", split: "var(--out-soft)", none: "var(--sunken)"
};
const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Tokyo" }).format(new Date());
const message = (e: unknown) => (e instanceof ApiError ? e.message : String(e));

const searchServiceConditions = async (q: string): Promise<SearchOption[]> => {
  const r = await api.get<{ conditions: Array<{ id: number; conditionNo: string | null; name: string;
                                               counterparty: { name: string } | null }> }>(
    `/conditions?q=${encodeURIComponent(q)}&kind=service`);
  return r.conditions.map((c) => ({ value: String(c.id), label: `${c.conditionNo ?? ""} ${c.name}`.trim(),
                                    hint: c.counterparty?.name ?? null }));
};

export function OrdersWorkspace({ onOpenDocument, initialId }: {
  onOpenDocument: (id: number) => void;
  initialId?: number | null;
}) {
  const [openId, setOpenId] = useState<number | null>(initialId ?? null);
  return openId
    ? <OrderLedger id={openId} onBack={() => setOpenId(null)} onOpenDocument={onOpenDocument} />
    : <OrderList onOpen={setOpenId} />;
}

function OrderList({ onOpen }: { onOpen: (id: number) => void }) {
  const readOnly = useReadOnly();
  const [filter, setFilter] = useState("open");
  const [q, setQ] = useState("");
  const [rows, setRows] = useState<OrderSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [title, setTitle] = useState("");
  const [style, setStyle] = useState<"evolving" | "fixed">("evolving");
  const [partyId, setPartyId] = useState("");

  const load = useCallback(async () => {
    const p = new URLSearchParams();
    if (filter) p.set("state", filter);
    if (q.trim()) p.set("q", q.trim());
    try { setRows(await api.get<OrderSummary[]>(`/orders?${p}`)); setError(null); }
    catch (e) { setError(message(e)); }
  }, [filter, q]);
  useEffect(() => { void load(); }, [load]);

  async function create() {
    try {
      const r = await api.post<{ id: number }>("/orders", {
        title, style, counterpartyId: partyId ? Number(partyId) : null
      });
      onOpen(r.id);
    } catch (e) { setError(message(e)); }
  }

  return (
    <div className="stack">
      <div className="panel">
        <div className="panel-hd">
          <h2>発注台帳</h2>
          <span className="faint">仕様を固めながら進める業務委託の発注。欄と未定事項を積み上げ、いつでもその時点で発注書を出せます</span>
          <span style={{ flex: 1 }} />
          {!readOnly && <button className="btn btn-sm primary" onClick={() => setCreating((v) => !v)}>新しい台帳</button>}
        </div>
        {creating && (
          <div className="panel-bd stack">
            <div className="row">
              <label className="stack" style={{ flex: 2 }}>件名
                <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="SS大富豪 グラフィック制作" />
              </label>
              <label className="stack" style={{ flex: 2 }}>相手先（受注者）
                <SearchSelect value={partyId} onChange={(v) => setPartyId(v)} search={searchParties} placeholder="取引先を探す" emptyLabel="あとで決める" />
              </label>
              <label className="stack" style={{ flex: 1 }}>種類
                <select value={style} onChange={(e) => setStyle(e.target.value as "evolving" | "fixed")}>
                  <option value="evolving">{STYLE_LABEL.evolving}</option>
                  <option value="fixed">{STYLE_LABEL.fixed}</option>
                </select>
              </label>
            </div>
            <div className="row">
              <span className="faint">発注番号は作った時点で振ります（未発行でもメールの件名に書けます）。</span>
              <span style={{ flex: 1 }} />
              <button className="btn btn-sm" onClick={() => setCreating(false)}>やめる</button>
              <button className="btn btn-sm primary" disabled={!title.trim()} onClick={() => void create()}>作る</button>
            </div>
          </div>
        )}
        <div className="panel-bd row">
          <span className="chips">
            {FILTERS.map((f) => (
              <button key={f.key || "all"} type="button" className="chip" aria-pressed={filter === f.key} onClick={() => setFilter(f.key)}>{f.label}</button>
            ))}
          </span>
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="番号・件名・相手先" style={{ width: 220 }} />
        </div>
      </div>
      {error && <div className="alert">{error}</div>}
      <div className="panel tablewrap">
        <table>
          <thead><tr><th>発注番号</th><th>件名</th><th>相手先</th><th>状態</th><th className="num">明細</th><th className="num">未定</th><th>次の予定日</th><th className="num">版</th></tr></thead>
          <tbody>
            {(rows ?? []).map((r) => (
              <tr key={r.id}>
                <td><button className="linky code" onClick={() => onOpen(r.id)}>{r.orderNo}</button></td>
                <td>{r.title}<div className="faint">{STYLE_LABEL[r.style]}</div></td>
                <td>{r.counterparty?.name ?? <span className="faint">未設定</span>}</td>
                <td>{STATE_LABEL[r.state] ?? r.state}</td>
                <td className="num">{r.lineCount}</td>
                <td className="num">{r.openCount ? <b>{r.openCount}</b> : 0}</td>
                <td>{r.nextDue ?? <span className="faint">—</span>}</td>
                <td className="num">{r.revisions}</td>
              </tr>
            ))}
            {rows && !rows.length && <tr><td colSpan={8} className="faint">台帳はありません</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}

type Tab = "content" | "lines" | "open" | "events" | "revisions";
const TABS: Array<{ key: Tab; label: string }> = [
  { key: "content", label: "内容" }, { key: "lines", label: "明細" }, { key: "open", label: "未定事項" },
  { key: "events", label: "経過" }, { key: "revisions", label: "版" }
];

function OrderLedger({ id, onBack, onOpenDocument }: { id: number; onBack: () => void; onOpenDocument: (id: number) => void }) {
  const readOnly = useReadOnly();
  const [order, setOrder] = useState<OrderDetail | null>(null);
  const [outlook, setOutlook] = useState<OrderOutlook | null>(null);
  const [tab, setTab] = useState<Tab>("lines");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [showPaper, setShowPaper] = useState(false);

  const load = useCallback(async () => {
    try {
      const [o, l] = await Promise.all([api.get<OrderDetail>(`/orders/${id}`), api.get<OrderOutlook>(`/orders/${id}/outlook`)]);
      setOrder(o); setOutlook(l); setError(null);
    } catch (e) { setError(message(e)); }
  }, [id]);
  useEffect(() => { void load(); }, [load]);

  /** 書き込んで読み直す。返り値に注意書きがあれば出す。 */
  const run = useCallback(async (fn: () => Promise<unknown>, done?: string) => {
    setBusy(true); setError(null); setNotice(null);
    try {
      const r = await fn() as { warning?: string | null } | undefined;
      setNotice(r?.warning ?? done ?? null);
      await load();
    } catch (e) { setError(message(e)); }
    finally { setBusy(false); }
  }, [load]);

  const setField = (body: Record<string, unknown>) => run(() => api.post(`/orders/${id}/fields`, body));

  if (!order) return <div className="stack"><button className="btn btn-sm" onClick={onBack}>← 一覧へ</button>{error && <div className="alert">{error}</div>}</div>;
  const locked = readOnly || order.state === "void" || order.state === "closed";

  return (
    <div className="stack">
      <div className="panel">
        <div className="panel-hd">
          <button className="btn btn-sm" onClick={onBack}>← 一覧へ</button>
          <h2><span className="code">{order.orderNo}</span>　{order.title}</h2>
          <span className="tag">{STATE_LABEL[order.state]}</span>
          <span className="tag">{STYLE_LABEL[order.style]}</span>
          <span className="faint">{order.counterparty?.name ?? "相手先 未設定"}</span>
        </div>
      </div>
      {error && <div className="alert">{error}</div>}
      {notice && <div className="note ok">{notice}</div>}
      <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) 340px", gap: 12, alignItems: "start" }}>
        <div className="panel">
          <div className="panel-bd">
            <div className="tabs" role="tablist">
              {TABS.map((t) => (
                <button key={t.key} role="tab" aria-selected={tab === t.key} onClick={() => setTab(t.key)}>
                  {t.label}{t.key === "open" && order.openCount ? `（${order.openCount}）` : ""}
                </button>
              ))}
            </div>
            {tab === "content" && <ContentTab order={order} locked={locked} busy={busy} setField={setField}
              onUpdate={(body) => run(() => api.patch(`/orders/${id}`, body), "保存しました")} />}
            {tab === "lines" && <LinesTab order={order} outlook={outlook} locked={locked} busy={busy} setField={setField}
              onAdd={(ids) => run(() => api.post(`/orders/${id}/lines`, { conditionIds: ids }))}
              onRemove={(cid) => run(() => api.post(`/orders/${id}/lines/${cid}/remove`))} />}
            {tab === "open" && <OpenTab order={order} locked={locked} busy={busy} setField={setField} />}
            {tab === "events" && <EventsTab order={order} locked={locked} busy={busy}
              onAdd={(body) => run(() => api.post(`/orders/${id}/events`, body), "経過を記録しました")}
              onVoid={(eventId, reason) => run(() => api.post(`/orders/${id}/events/${eventId}/void`, { reason }))} />}
            {tab === "revisions" && <RevisionsTab order={order} onOpenDocument={onOpenDocument} />}
          </div>
        </div>
        <OutlookPanel outlook={outlook} lines={order.lines} busy={busy} locked={locked} showPaper={showPaper} setShowPaper={setShowPaper}
          onIssue={() => run(() => api.post(`/orders/${id}/issue`), "発行しました。版のタブに出ます")} />
      </div>
    </div>
  );
}

/** 右の欄：いま発行すると（§5）。 */
function OutlookPanel({ outlook, lines, busy, locked, showPaper, setShowPaper, onIssue }: {
  outlook: OrderOutlook | null; lines: OrderDetail["lines"]; busy: boolean; locked: boolean; showPaper: boolean;
  setShowPaper: (v: boolean) => void; onIssue: () => void;
}) {
  if (!outlook) return <div className="panel"><div className="panel-bd faint">読み込み中…</div></div>;
  return (
    <div className="panel" style={{ position: "sticky", top: 8 }}>
      <div className="panel-hd"><h2>いま発行すると</h2></div>
      <div className="panel-bd stack">
        <div>
          <span className="tag" style={{ background: KIND_TONE[outlook.kind], borderColor: "transparent", fontWeight: 700 }}>{outlook.kindLabel}</span>
          <div className="faint" style={{ marginTop: 4 }}>書類番号 <span className="code">{outlook.nextDocumentNo}</span></div>
        </div>
        {outlook.openCount > 0 && <div>紙に出る未定の欄：<b>{outlook.openCount}</b> 件（理由と予定日つき）</div>}
        {outlook.marks.length > 0 && (
          <div className="stack" style={{ gap: 2 }}>
            <b>前回の版からの印</b>
            {outlook.marks.map((m, i) => (
              <span key={i} className="faint">{m.mark === "conf" ? "確定" : m.mark === "ext" ? "延長" : "変更"}：{lineLabel(lines, m.conditionId)} の{LINE_FIELDS.find((f) => f.key === m.key)?.label ?? m.key}{m.old ? `（前：${m.old}）` : ""}</span>
            ))}
          </div>
        )}
        {outlook.blockers.length > 0 && (
          <div className="alert stack" style={{ gap: 2 }}>
            <b>発行を止めている欄</b>
            {outlook.blockers.map((b, i) => <span key={i}>・{b.message}</span>)}
          </div>
        )}
        {outlook.missing.length > 0 && <div className="alert">テンプレートの必須の欄が空：{outlook.missing.join("、")}</div>}
        {outlook.reason && !outlook.blockers.length && !outlook.missing.length && <div className="faint">{outlook.reason}</div>}
        <div className="row">
          <button className="btn btn-sm" disabled={!outlook.html} onClick={() => setShowPaper(!showPaper)}>{showPaper ? "紙を閉じる" : "紙を見る"}</button>
          <span style={{ flex: 1 }} />
          {!locked && <button className="btn btn-sm primary" disabled={busy || !outlook.canIssue} onClick={onIssue}>発行する</button>}
        </div>
        {showPaper && outlook.html && <iframe className="preview" title="発注書のプレビュー" srcDoc={outlook.html} style={{ width: "100%", minHeight: 560 }} />}
      </div>
    </div>
  );
}

function lineLabel(lines: OrderDetail["lines"], conditionId: number): string {
  const i = lines.findIndex((l) => l.conditionId === conditionId);
  return i >= 0 ? `No.${i + 1} ${lines[i].name}` : `条件 ${conditionId}`;
}

type SetField = (body: Record<string, unknown>) => Promise<void>;

function fieldOf(order: OrderDetail, conditionId: number | null, key: string) {
  return order.fields.find((f) => (f.conditionId ?? null) === conditionId && f.key === key) ?? null;
}

function ContentTab({ order, locked, busy, setField, onUpdate }: {
  order: OrderDetail; locked: boolean; busy: boolean; setField: SetField; onUpdate: (body: Record<string, unknown>) => Promise<void>;
}) {
  const [title, setTitle] = useState(order.title);
  const [contact, setContact] = useState(order.contactEmail ?? "");
  const [partyId, setPartyId] = useState(order.counterparty ? String(order.counterparty.id) : "");
  return (
    <div className="stack">
      <div className="row" style={{ alignItems: "end" }}>
        <label className="stack" style={{ flex: 2 }}>件名<input value={title} disabled={locked} onChange={(e) => setTitle(e.target.value)} /></label>
        <label className="stack" style={{ flex: 2 }}>相手先
          <SearchSelect value={partyId} valueLabel={order.counterparty?.name ?? null} disabled={locked}
            onChange={(v) => setPartyId(v)} search={searchParties} placeholder="取引先を探す" emptyLabel="未設定" />
        </label>
        <label className="stack" style={{ flex: 2 }}>発注者の担当者（メール）<input value={contact} disabled={locked} onChange={(e) => setContact(e.target.value)} /></label>
        {!locked && <button className="btn btn-sm" disabled={busy} onClick={() => void onUpdate({
          title, contactEmail: contact || null, counterpartyId: partyId ? Number(partyId) : null })}>保存</button>}
      </div>
      <div className="row">
        <span className="faint">種類：{STYLE_LABEL[order.style]}</span>
        {!locked && <button className="btn btn-sm" disabled={busy} onClick={() => void onUpdate({ style: order.style === "fixed" ? "evolving" : "fixed" })}>
          「{STYLE_LABEL[order.style === "fixed" ? "evolving" : "fixed"]}」にする</button>}
      </div>
      <table>
        <thead><tr><th style={{ width: 180 }}>欄</th><th style={{ width: 110 }}>区分</th><th>値</th></tr></thead>
        <tbody>
          {ORDER_FIELDS.map((def) => {
            const f = fieldOf(order, null, def.key);
            return (
              <tr key={def.key}>
                <td>{def.label}</td>
                <td className="faint">{CLASS_LABEL[def.cls]}</td>
                <td><TextEditor multiline={def.input === "longtext"} value={f?.state === "set" ? String(f.value ?? "") : ""}
                  placeholder={def.fallback ? `空なら：${def.fallback}` : ""} disabled={locked || busy}
                  onSave={(v) => setField({ conditionId: null, key: def.key, state: "set", value: v })} /></td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="faint">修正と変更の扱いは約款第3条によります（固定文言）。報酬に含む修正の回数を入れると、発注書に括弧書きで添えます。</p>
    </div>
  );
}

function TextEditor({ value, onSave, disabled, multiline, placeholder }: {
  value: string; onSave: (v: string) => Promise<void> | void; disabled?: boolean; multiline?: boolean; placeholder?: string;
}) {
  const [text, setText] = useState(value);
  useEffect(() => { setText(value); }, [value]);
  const dirty = text !== value;
  return (
    <div className="row" style={{ alignItems: "start" }}>
      {multiline
        ? <textarea value={text} rows={3} disabled={disabled} placeholder={placeholder} onChange={(e) => setText(e.target.value)} style={{ flex: 1 }} />
        : <input value={text} disabled={disabled} placeholder={placeholder} onChange={(e) => setText(e.target.value)} style={{ flex: 1 }} />}
      {dirty && !disabled && <button className="btn btn-sm" onClick={() => void onSave(text)}>保存</button>}
    </div>
  );
}

function LinesTab({ order, outlook, locked, busy, setField, onAdd, onRemove }: {
  order: OrderDetail; outlook: OrderOutlook | null; locked: boolean; busy: boolean; setField: SetField;
  onAdd: (ids: number[]) => Promise<void>; onRemove: (conditionId: number) => Promise<void>;
}) {
  const [adding, setAdding] = useState("");
  const rows = useMemo(() => new Map((outlook?.lines ?? []).map((r) => [Number(r.condition_id), r])), [outlook]);
  return (
    <div className="stack">
      {!locked && (
        <div className="row">
          <div style={{ flex: 1 }}>
            <SearchSelect value={adding} onChange={(v) => setAdding(v)} search={searchServiceConditions} placeholder="明細に足す条件（業務委託）を探す" />
          </div>
          <button className="btn btn-sm" disabled={!adding || busy} onClick={() => { void onAdd([Number(adding)]); setAdding(""); }}>明細に足す</button>
        </div>
      )}
      {!order.lines.length && <p className="faint">明細の行がありません。条件明細（業務委託）を足してください。</p>}
      {order.lines.map((line, i) => (
        <LineCard key={line.conditionId} no={i + 1} line={line} row={rows.get(line.conditionId) ?? null} order={order}
          locked={locked} busy={busy} setField={setField} onRemove={() => onRemove(line.conditionId)} />
      ))}
    </div>
  );
}

function LineCard({ no, line, row, order, locked, busy, setField, onRemove }: {
  no: number; line: OrderDetail["lines"][number]; row: Record<string, unknown> | null; order: OrderDetail;
  locked: boolean; busy: boolean; setField: SetField; onRemove: () => Promise<void>;
}) {
  const [editing, setEditing] = useState<LineKey | null>(null);
  const [showPrinciple, setShowPrinciple] = useState(false);
  // 原則と違うときだけ入れる欄（受領・受領の場所・検査・支払期日）は、値・未定・編集中でなければ畳む。
  const PRINCIPLE: LineKey[] = ["recv", "place", "insp", "pay"];
  const visible = LINE_FIELDS.filter((def) => {
    if (!PRINCIPLE.includes(def.key) || showPrinciple || editing === def.key) return true;
    const f = fieldOf(order, line.conditionId, def.key);
    return Boolean(f && (f.state === "open" || (f.state === "set" && f.value !== null && f.value !== "")));
  });
  const hidden = LINE_FIELDS.length - visible.length;
  return (
    <div className="panel">
      <div className="panel-hd">
        <h2>No.{no}　{line.name}</h2>
        <span className="faint code">{line.conditionNo}</span>
        <span style={{ flex: 1 }} />
        {!locked && <button className="btn btn-sm" disabled={busy} onClick={() => { if (confirm(`No.${no} を明細から外しますか？`)) void onRemove(); }}>外す</button>}
      </div>
      <div className="panel-bd">
        <table>
          <tbody>
            {visible.map((def) => {
              const f = fieldOf(order, line.conditionId, def.key);
              const open = f?.state === "open";
              const raw = row ? lineText(row, def.key) : "";
              const text = def.key === "price" && raw && Number.isFinite(Number(raw)) ? `¥ ${Number(raw).toLocaleString("ja-JP")}` : raw;
              const fromLedger = f?.state === "set" && f.value !== null && f.value !== "";
              return (
                <tr key={def.key}>
                  <td style={{ width: 170 }}>{def.label}<div className="faint" style={{ fontSize: 11 }}>{CLASS_LABEL[def.cls]}</div></td>
                  <td>
                    {open
                      ? <span><span className="tag" style={{ background: "var(--warn-soft)", borderColor: "transparent" }}>未定</span> {f!.reason}／{f!.dueOn} まで{f!.extendedCount ? `（延長 ${f!.extendedCount} 回）` : ""}</span>
                      : text ? <span style={{ whiteSpace: "pre-wrap" }}>{text}</span> : <span className="faint">（空）</span>}
                    {!open && text && <span className="faint" style={{ marginLeft: 6, fontSize: 11 }}>{fromLedger ? "台帳" : "条件"}</span>}
                    {editing === def.key && (
                      <LineFieldEditor def={def} current={fromLedger ? f!.value : null} canDefer={def.cls === "deferrable" && order.style === "evolving"}
                        canBlank={def.cls === "optional"} open={open ? { reason: f!.reason ?? "", dueOn: f!.dueOn ?? "" } : null}
                        onCancel={() => setEditing(null)}
                        onSave={async (body) => { await setField({ conditionId: line.conditionId, key: def.key, ...body }); setEditing(null); }} />
                    )}
                  </td>
                  <td style={{ width: 70, textAlign: "right" }}>
                    {!locked && editing !== def.key && <button className="btn btn-sm" disabled={busy} onClick={() => setEditing(def.key)}>直す</button>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {(hidden > 0 || showPrinciple) && (
          <button className="linky faint" style={{ marginTop: 6 }} onClick={() => setShowPrinciple(!showPrinciple)}>
            {showPrinciple ? "原則どおりの欄を畳む" : `原則と違う受領・受領の場所・検査・支払期日を入れる（${hidden} 欄）`}
          </button>
        )}
      </div>
    </div>
  );
}

function LineFieldEditor({ def, current, canDefer, canBlank, open, onSave, onCancel }: {
  def: (typeof LINE_FIELDS)[number]; current: unknown; canDefer: boolean; canBlank: boolean;
  open: { reason: string; dueOn: string } | null;
  onSave: (body: Record<string, unknown>) => Promise<void>; onCancel: () => void;
}) {
  const [mode, setMode] = useState<"set" | "open">(open ? "open" : "set");
  const initial = current && typeof current === "object" ? current as { quantity?: number; unit?: string } : null;
  const [text, setText] = useState(initial ? String(initial.quantity ?? "") : current === null || current === undefined ? "" : String(current));
  const [unit, setUnit] = useState(initial?.unit ?? "");
  const [reason, setReason] = useState(open?.reason ?? "");
  const [dueOn, setDueOn] = useState(open?.dueOn ?? "");
  const value = def.input === "qty" ? (text ? { quantity: Number(text), unit: unit || undefined } : "")
    : def.input === "number" ? (text ? Number(text) : "") : text;
  return (
    <div className="stack" style={{ marginTop: 6, padding: 8, background: "var(--sunken)", borderRadius: 6 }}>
      {canDefer && (
        <span className="chips">
          <button type="button" className="chip" aria-pressed={mode === "set"} onClick={() => setMode("set")}>値を入れる</button>
          <button type="button" className="chip" aria-pressed={mode === "open"} onClick={() => setMode("open")}>未定にする</button>
        </span>
      )}
      {mode === "set" ? (
        def.input === "choice" ? (
          <select value={text} onChange={(e) => setText(e.target.value)}>
            <option value="">（条件の値のまま）</option>
            {(def.choices ?? []).map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
        ) : def.input === "longtext" ? (
          <textarea rows={4} value={text} onChange={(e) => setText(e.target.value)} placeholder="空にすると条件の値に戻します" />
        ) : def.input === "qty" ? (
          <div className="row"><input type="number" value={text} onChange={(e) => setText(e.target.value)} placeholder="数量" style={{ width: 120 }} />
            <input value={unit} onChange={(e) => setUnit(e.target.value)} placeholder="単位（点・案…）" style={{ width: 120 }} /></div>
        ) : (
          <input type={def.input === "number" ? "number" : "text"} value={text} onChange={(e) => setText(e.target.value)}
            placeholder={def.input === "date_or_text" ? "2027-01-31 または「2027年1月〜3月」" : "空にすると条件の値に戻します"} />
        )
      ) : (
        <div className="row">
          <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="理由（仕様の検討中 など）" style={{ flex: 2 }} />
          <input type="date" value={dueOn} onChange={(e) => setDueOn(e.target.value)} style={{ flex: 1 }} />
        </div>
      )}
      <div className="row">
        {mode === "open" && <span className="faint">未定にするには理由と予定日が要ります（取適法 4 条）。</span>}
        <span style={{ flex: 1 }} />
        <button className="btn btn-sm" onClick={onCancel}>やめる</button>
        {canBlank && mode === "set" && <button className="btn btn-sm" onClick={() => void onSave({ state: "blank" })}>空のまま出す</button>}
        <button className="btn btn-sm primary" disabled={mode === "open" && (!reason.trim() || !dueOn)}
          onClick={() => void onSave(mode === "open" ? { state: "open", reason, dueOn } : { state: "set", value })}>保存</button>
      </div>
    </div>
  );
}

function OpenTab({ order, locked, busy, setField }: { order: OrderDetail; locked: boolean; busy: boolean; setField: SetField }) {
  const open = order.fields.filter((f) => f.state === "open").sort((a, b) => String(a.dueOn).localeCompare(String(b.dueOn)));
  const [acting, setActing] = useState<{ key: string; conditionId: number | null; mode: "confirm" | "extend" } | null>(null);
  const [value, setValue] = useState("");
  const [basis, setBasis] = useState("");
  const [due, setDue] = useState("");
  const [reason, setReason] = useState("");
  const lineName = (cid: number | null) => {
    const i = order.lines.findIndex((l) => l.conditionId === cid);
    return i >= 0 ? `No.${i + 1} ${order.lines[i].name}` : "発注全体";
  };
  if (!open.length) return <p className="faint">未定の欄はありません。</p>;
  return (
    <table>
      <thead><tr><th>品目</th><th>欄</th><th>理由</th><th>予定日</th><th className="num">延長</th><th /></tr></thead>
      <tbody>
        {open.map((f) => {
          const label = LINE_FIELDS.find((d) => d.key === f.key)?.label ?? f.key;
          const here = acting && acting.key === f.key && acting.conditionId === f.conditionId;
          const overdue = (f.dueOn ?? "") < today();
          return (
            <tr key={`${f.conditionId}:${f.key}`}>
              <td>{lineName(f.conditionId)}</td>
              <td>{label}</td>
              <td>{f.reason}</td>
              <td style={overdue ? { color: "var(--out)", fontWeight: 700 } : undefined}>{f.dueOn}{overdue ? "（過ぎています）" : ""}</td>
              <td className="num">{f.extendedCount}</td>
              <td style={{ minWidth: 260 }}>
                {!locked && !here && (
                  <div className="row">
                    <button className="btn btn-sm" disabled={busy} onClick={() => { setActing({ key: f.key, conditionId: f.conditionId, mode: "confirm" }); setValue(""); setBasis(""); }}>確定する</button>
                    <button className="btn btn-sm" disabled={busy} onClick={() => { setActing({ key: f.key, conditionId: f.conditionId, mode: "extend" }); setDue(f.dueOn ?? ""); setReason(f.reason ?? ""); }}>延長する</button>
                  </div>
                )}
                {here && acting!.mode === "confirm" && (
                  <div className="stack">
                    <textarea rows={2} value={value} onChange={(e) => setValue(e.target.value)} placeholder={`${label}の値`} />
                    <input value={basis} onChange={(e) => setBasis(e.target.value)} placeholder="確定の根拠（1/20 のメールで確定 など）" />
                    <div className="row"><span style={{ flex: 1 }} />
                      <button className="btn btn-sm" onClick={() => setActing(null)}>やめる</button>
                      <button className="btn btn-sm primary" disabled={!value.trim()} onClick={() => void setField({
                        conditionId: f.conditionId, key: f.key, state: "set",
                        value: f.key === "qty" ? { quantity: Number(value) } : f.key === "price" ? Number(value) : value, basis
                      }).then(() => setActing(null))}>確定</button></div>
                  </div>
                )}
                {here && acting!.mode === "extend" && (
                  <div className="stack">
                    <input type="date" value={due} onChange={(e) => setDue(e.target.value)} />
                    <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="理由" />
                    {f.extendedCount >= 1 && <span className="alert">延長は 1 回までです。2 回目は品目を外して別に発注するかを判断してください。</span>}
                    <div className="row"><span style={{ flex: 1 }} />
                      <button className="btn btn-sm" onClick={() => setActing(null)}>やめる</button>
                      <button className="btn btn-sm primary" disabled={!due || !reason.trim()} onClick={() => void setField({
                        conditionId: f.conditionId, key: f.key, state: "open", reason, dueOn: due
                      }).then(() => setActing(null))}>延長</button></div>
                  </div>
                )}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function EventsTab({ order, locked, busy, onAdd, onVoid }: {
  order: OrderDetail; locked: boolean; busy: boolean;
  onAdd: (body: Record<string, unknown>) => Promise<void>; onVoid: (eventId: number, reason: string) => Promise<void>;
}) {
  const [type, setType] = useState("submission");
  const [on, setOn] = useState(today());
  const [cid, setCid] = useState("");
  const [note, setNote] = useState("");
  const lineName = (c: number | null) => {
    const i = order.lines.findIndex((l) => l.conditionId === c);
    return i >= 0 ? `No.${i + 1} ${order.lines[i].name}` : "";
  };
  return (
    <div className="stack">
      {!locked && (
        <div className="row" style={{ alignItems: "end" }}>
          <label className="stack">種類<select value={type} onChange={(e) => setType(e.target.value)}>
            {EVENT_TYPES.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}</select></label>
          <label className="stack">日付<input type="date" value={on} onChange={(e) => setOn(e.target.value)} /></label>
          <label className="stack">品目<select value={cid} onChange={(e) => setCid(e.target.value)}>
            <option value="">（発注全体）</option>
            {order.lines.map((l, i) => <option key={l.conditionId} value={l.conditionId}>No.{i + 1} {l.name}</option>)}</select></label>
          <label className="stack" style={{ flex: 1 }}>内容<input value={note} onChange={(e) => setNote(e.target.value)} placeholder="初校の提出（検討用）など" /></label>
          <button className="btn btn-sm primary" disabled={busy || !on} onClick={() => void onAdd({
            type, occurredOn: on, conditionId: cid ? Number(cid) : null, detail: note ? { note } : {} }).then(() => setNote(""))}>記録</button>
        </div>
      )}
      <table>
        <thead><tr><th>日付</th><th>種類</th><th>品目</th><th>内容</th><th>記録した人</th><th /></tr></thead>
        <tbody>
          {order.events.map((e) => (
            <tr key={e.id} style={e.status === "void" ? { opacity: 0.45, textDecoration: "line-through" } : undefined}>
              <td>{e.occurredOn}</td>
              <td>{e.label}</td>
              <td>{lineName(e.conditionId)}</td>
              <td className="faint">{eventText(e)}</td>
              <td className="faint">{e.actor}</td>
              <td>{!locked && e.status === "active" && e.type !== "issue" && (
                <button className="btn btn-sm" disabled={busy} onClick={() => {
                  const reason = prompt("無効にする理由");
                  if (reason) void onVoid(e.id, reason);
                }}>無効</button>)}</td>
            </tr>
          ))}
          {!order.events.length && <tr><td colSpan={6} className="faint">経過はまだありません</td></tr>}
        </tbody>
      </table>
    </div>
  );
}

function eventText(e: OrderDetail["events"][number]): string {
  const d = e.detail as Record<string, unknown>;
  if (e.type === "issue") return `${String(d.documentNo ?? "")}（第${String(d.revisionNo ?? "")}版）`;
  if (e.type === "extend") return `予定日 ${String(d.from ?? "")} → ${String(d.to ?? "")}`;
  if (e.type === "confirm") return `${String(d.key ?? "")} を確定${d.basis ? `（${String(d.basis)}）` : ""}`;
  return String(d.note ?? "");
}

function RevisionsTab({ order, onOpenDocument }: { order: OrderDetail; onOpenDocument: (id: number) => void }) {
  const KIND: Record<string, string> = { initial: "第1版", supplement: "補充", change: "変更" };
  if (!order.revisionList.length) return <p className="faint">発行した版はまだありません。右の「発行する」で第1版（未定の欄があれば暫定版）を出します。</p>;
  return (
    <table>
      <thead><tr><th>版</th><th>種別</th><th>書類番号</th><th>状態</th><th>発行</th></tr></thead>
      <tbody>
        {order.revisionList.map((r) => (
          <tr key={r.documentId}>
            <td>v{r.revisionNo}</td>
            <td>{KIND[r.revisionKind] ?? r.revisionKind}</td>
            <td><button className="linky code" onClick={() => onOpenDocument(r.documentId)}>{r.documentNo ?? `文書 ${r.documentId}`}</button></td>
            <td>{r.status}</td>
            <td className="faint">{r.issuedAt?.slice(0, 10) ?? ""}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
