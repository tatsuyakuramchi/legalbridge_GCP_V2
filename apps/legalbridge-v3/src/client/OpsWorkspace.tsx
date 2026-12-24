import { TemplateCatalog } from "./TemplateCatalog.js";
import { useEffect, useState } from "react";
import { StatusTag } from "./labels.js";
import { CsvBar } from "./CsvBar.js";
import { api, ApiError, money } from "./api.js";
import { BulkRegister, type ImportPreset } from "./BulkRegister.js";
import { MissingContracts } from "./MissingContracts.js";
import { WorkContractCheck } from "./WorkContractCheck.js";
import { UnsentBundles } from "./UnsentBundles.js";
import { Leftovers } from "./Leftovers.js";
import { IndividualPayDay } from "./IndividualPayDay.js";
import { TermDefault } from "./TermDefault.js";
import { NoticeFill } from "./NoticeFill.js";
import { StatementMerge } from "./StatementMerge.js";
import { FixesBadge } from "./FixesBadge.js";
import { HomeBoard, type HomeGo } from "./HomeBoard.js";
import { PeriodReissuePanel } from "./PeriodReissue.js";
import { AccountingExport } from "./AccountingExport.js";
import { CompanyProfileForm } from "./CompanyProfileForm.js";
import { DeliveryAlertForm } from "./DeliveryAlertForm.js";
import { OrderAlertForm } from "./OrderAlertForm.js";
import { SaleLedgerForm } from "./SaleLedgerForm.js";
import { GasDirectoryForm, LicenseLedgerForm, PoLedgerForm } from "./GasLedgerForms.js";
import { MailTemplatesForm } from "./MailTemplatesForm.js";
import { DispatchAllowlistForm } from "./DispatchAllowlistForm.js";
import { GoogleLoginCard } from "./GoogleLoginCard.js";
import { TextSnippets } from "./TextSnippets.js";
import { StatementModels } from "./StatementModels.js";
import { AuditReport } from "./AuditReport.js";
import { DispatchOutboxWorkspace } from "./DispatchOutboxWorkspace.js";
import {AuditQualityPanel, AuditDeadlinesPanel, AuditEventsPanel,SOURCE_LABEL} from "./AuditPanels.js";
import {useAuditQuery} from "./useAuditQuery.js";
import {useReadOnly} from "./read-only.js";
import type {AuditDeadline as Deadline, AuditTarget} from "./AuditReview.js";

interface Setting { key: string; value: unknown; updatedAt: string | null }
interface Integrations {
  drive: { documents: boolean; matterFolders: boolean };
  channels: Array<{ channel: string; mode: "off" | "dry_run" | "live"; configured: boolean }>;
  allowlist: string[];
  inbound: { mail: boolean };
}
export type OpsTab = "overview" | "quality" | "deadlines" | "fixes" | "leftovers" | "exports" | "imports" | "contracts" | "work-contracts" | "sending" | "snippets" | "statement-models" | "templates"
  | "audit-report" | "audit" | "outbox" | "integrations" | "settings";

/** 専用のフォームで編集する設定。下の一覧には生の JSON を出さない。 */
const FORM_KEYS = new Set(["company_profile", "delivery_alert", "mail_templates", "dispatch_allowlist"]);

export function OpsWorkspace({ initialTab, onTabChange, embedded, importPreset, onOpenDocument, onOpenDraft, onCompose, onRemakeStatement, onOpenTarget, canWrite=false, canReport=false, isAdmin=false }: {
  canWrite?: boolean; canReport?: boolean; isAdmin?:boolean; onOpenTarget?: (kind:AuditTarget,id:number)=>void;
  initialTab?: OpsTab; onTabChange?: (tab: OpsTab) => void;
  /** 文書をこの画面の上に開く（作品ごとの契約の確認から）。 */
  onOpenDocument?: (id: number) => void; onOpenDraft?: (id: number) => void;
  onCompose?: (conditionIds: number[], eventIds: number[], matterId: number | null, templateKey: string | null) => void;
  /** 計算書の訂正版を文書の画面で開く（作品ごとの契約の確認から）。 */
  onRemakeStatement?: import("./mapLinks.js").MapLinks["remakeStatement"];
  /**
   * メニューの項目（一括処理・監査・設定）から開いたとき。運用のタブは束ねた項目の切り替えが代わりに出るので
   * 出さず、見出しは項目の名前にする（docs/navigation.md）。
   */
  embedded?: { title: string; hint: string | null };
  /** まとめて登録・更新する を開いたときに選んでおく対象（条件明細・作品などのボタンから）。 */
  importPreset?: ImportPreset | null;
} = {}) {
  const [tab, setTabState] = useState<OpsTab>(initialTab ?? "quality");
  const setTab = (t: OpsTab) => { setTabState(t); onTabChange?.(t); };
  const readOnly = useReadOnly();
  const [version,setVersion]=useState(0);
  const settingQuery=useAuditQuery<{settings:Setting[]}>(tab==="settings"&&isAdmin?"/settings":null,version);
  const integrationQuery=useAuditQuery<Integrations>(tab==="settings"||tab==="integrations"?"/integrations":null,version);
  const settings=settingQuery.status==="ready"?settingQuery.data.settings:null;
  const integrations=integrationQuery.status==="ready"?integrationQuery.data:null;
  const reload=()=>setVersion(v=>v+1);

  return (
    <section className="workspace">
      <header className="workspace-head">
        <h1>{embedded?.title ?? "運用"}</h1>
        <p>{embedded ? embedded.hint ?? "" : "整合の点検・期限・監査記録・設定。監査記録は追記専用の1本にまとめてあるので、送付も無効化も同じ形で残る。"}</p>
      </header>

      {settingQuery.status==="error" && <div className="alert">設定の取得に失敗：{settingQuery.error} <button className="btn btn-sm" onClick={reload}>再取得</button></div>}
      {integrationQuery.status==="error" && <div className="alert">連携情報の取得に失敗：{integrationQuery.error} <button className="btn btn-sm" onClick={reload}>再取得</button></div>}
      {(settingQuery.status==="loading"||integrationQuery.status==="loading")&&<div className="faint">確認中…</div>}

      {!embedded && <div className="tabs">
        <button aria-selected={tab === "quality"} onClick={() => setTab("quality")}>データ品質</button>
        <button aria-selected={tab === "deadlines"} onClick={() => setTab("deadlines")}>期限</button>
        <button aria-selected={tab === "fixes"} onClick={() => setTab("fixes")}>一括修正<FixesBadge /></button>
        <button aria-selected={tab === "leftovers"} onClick={() => setTab("leftovers")}>片づけ</button>
        <button aria-selected={tab === "exports"} onClick={() => setTab("exports")}>出力</button>
        <button aria-selected={tab === "imports"} onClick={() => setTab("imports")}>取込</button>
        <button aria-selected={tab === "contracts"} onClick={() => setTab("contracts")}>契約なし</button>
        <button aria-selected={tab === "work-contracts"} onClick={() => setTab("work-contracts")}>作品ごとの契約</button>
        <button aria-selected={tab === "sending"} onClick={() => setTab("sending")}>送付</button>
        <button aria-selected={tab === "snippets"} onClick={() => setTab("snippets")}>定型文</button>
        <button aria-selected={tab === "statement-models"} onClick={() => setTab("statement-models")}>計算書の表示</button>
        <button aria-selected={tab === "templates"} onClick={() => setTab("templates")}>ひな形</button>
        <button aria-selected={tab === "audit-report"} onClick={() => setTab("audit-report")}>監査レポート</button>
        <button aria-selected={tab === "audit"} onClick={() => setTab("audit")}>監査記録</button>
        <button aria-selected={tab === "outbox"} onClick={() => setTab("outbox")}>送信照合</button>
        <button aria-selected={tab === "integrations"} onClick={() => setTab("integrations")}>外部連携</button>
        {isAdmin && <button aria-selected={tab === "settings"} onClick={() => setTab("settings")}>設定</button>}
      </div>}

      {tab === "quality" && <AuditQualityPanel canWrite={canWrite&&!readOnly} onOpen={onOpenTarget}/>}
      {tab === "deadlines" && <AuditDeadlinesPanel onOpen={onOpenTarget}/>}

      {tab === "exports" && (
        <div className="stack">
        <div className="panel">
          <div className="panel-hd">
            <h2>ローカル予備系へのバックアップ</h2>
            <span className="faint">本番のアプリの版・DB の定義・全部の表の中身を 1 つの ZIP で（admin）</span>
          </div>
          <div className="panel-bd stack" style={{ gap: 8 }}>
            <p className="faint" style={{ margin: 0 }}>
              手元の予備系（infra/local）を本番と同じ形・同じ中身にするためのファイルです。ZIP を infra/local/dumps/ に置いて
              <code> docker compose run --rm ops import-backup /dumps/（ファイル名）</code> で取り込みます。
              中に入っている README.txt に、アプリの版のそろえ方と取り込み方を書いています。
              PDF の作り置きは入れません（手元で文書を開けば作り直されます）。
            </p>
            <p className="note warn" style={{ margin: 0 }}>口座番号・連絡先を含む本番の写しです。取り込んだら ZIP を消してください。</p>
            <div><a className="btn btn-sm primary" href="/api/v3/backup/download" download>バックアップを落とす（ZIP）</a></div>
          </div>
        </div>
        <AccountingExport />
        <div className="panel">
          <div className="panel-hd">
            <h2>一覧の出力</h2>
            <span className="faint">全件・CSV（Excel で開ける）</span>
          </div>
          <div className="panel-bd">
            <p className="faint">
              画面の一覧には表示上限があるが、ここからは全件出る。経理提出や V1 との
              突き合わせに使う。金額は主単位の数値で出すので、そのまま合計できる。
            </p>
            {/* 6つ並べると、どれも同じ見た目のボタンになる。何を出すかは
                選ばせて、押すところは1つにする。 */}
            <CsvBar
              exports={[["conditions", "条件"], ["balances", "条件の消化と残高"], ["payments", "支払"],
                        ["statements", "計算書"], ["documents", "文書"], ["parties", "取引先"]]
                .map(([key, label]) => ({ value: key!, label: label!,
                                          href: `/api/v3/exports/${key}.csv` }))} />
          </div>
        </div>
        </div>
      )}

      {tab === "fixes" && (
        <>
          <div className="faint" style={{ marginBottom: 8 }}>
            出したものをまとめて直す道具。どれも <b>試算 → 直す（出し直す）</b> の順で、試算は何も書き換えません。
            上から順に進めると 条件 → 契約書 → 計算書 → 回 の向きで直ります。
          </div>
          <TermDefault />
          <NoticeFill />
          <StatementMerge />
          <div className="panel"><div className="panel-bd"><PeriodReissuePanel /></div></div>
          <IndividualPayDay />
        </>
      )}
      {tab === "leftovers" && <Leftovers />}

      {tab === "imports" && (<>
        {/* 電子書籍売上の取込・年次締めは支払文書の「売上の取込」へ移した（実績の入口なので）。 */}
        <div className="note">電子書籍売上の取込と年次締めは「支払処理作業 › 支払文書 › 売上の取込」にあります。</div>
        <BulkRegister preset={importPreset} /></>)}
      {tab === "contracts" && <MissingContracts />}
      {tab === "work-contracts" && <WorkContractCheck onOpenDocument={onOpenDocument} onOpenDraft={onOpenDraft} onCompose={onCompose} onRemakeStatement={onRemakeStatement} />}
      {tab === "sending" && <UnsentBundles />}

      {tab === "snippets" && <TextSnippets />}
      {tab === "statement-models" && <StatementModels />}
      {tab === "templates" && <TemplateCatalog />}

      {tab === "audit-report" && (canReport?<AuditReport/>:<div className="note">監査レポートの閲覧は法務・管理者のみです。</div>)}
      {tab === "audit" && <AuditEventsPanel onOpen={onOpenTarget} canInspect={canReport}/>}
      {tab === "outbox" && <DispatchOutboxWorkspace canResolve={canReport} canWrite={canWrite&&!readOnly}/>}
      {tab === "settings" && !isAdmin && <div className="note">設定は管理者のみです。</div>}

      {tab === "integrations" && integrations && (
        <div className="stack">
          <GoogleLoginCard />
          <div className="panel">
            <div className="panel-hd"><h2>送信の段階</h2><span className="faint">設定し忘れは送らない（off が既定）</span></div>
            <div className="tablewrap">
              <table>
                <thead><tr><th>連携</th><th>段階</th><th>接続情報</th><th>意味</th></tr></thead>
                <tbody>
                  {integrations.channels.map((c) => (
                    <tr key={c.channel}>
                      <td className="code">{c.channel}</td>
                      <td><span className={`tag ${c.mode === "live" ? "ok" : c.mode === "dry_run" ? "warn" : ""}`}>
                        {c.mode}</span></td>
                      <td>{c.configured ? "設定済み" : <span className="faint">未設定</span>}</td>
                      <td className="faint">
                        {c.mode === "live" ? "実際に送信します"
                          : c.mode === "dry_run" ? "送らず、何が送られるかだけ返します"
                          : "送信しません。画面にも導線を出しません"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="panel-bd" style={{ paddingTop: 10 }}>
              <dl className="dl">
                <dt>宛先の許可リスト</dt>
                <dd>{integrations.allowlist.length
                  ? <span className="chips">{integrations.allowlist.map((a) => <span key={a} className="tag">{a}</span>)}</span>
                  : "制限なし"}</dd>
                <dt>Drive 保存</dt>
                <dd>{integrations.drive.documents ? "有効" : "未設定"}
                  {" ／ 案件フォルダ "}{integrations.drive.matterFolders ? "有効" : "未設定"}</dd>
                <dt>メールの取り込み</dt>
                <dd>{integrations.inbound.mail
                  ? "有効（ラベルの付いたメールから案件が立ちます）"
                  : <span className="faint">未設定（GMAIL_INTAKE_LABEL が空）</span>}</dd>
              </dl>
              <div className="faint" style={{ marginTop: 9 }}>
                送信を止めた事実も監査記録に残ります（<span className="code">*.blocked</span>）。
                「なぜ送られていないのか」を後から追えるようにするためです。
              </div>
            </div>
          </div>
        </div>
      )}

      {tab === "settings" && settings && (
        <div className="stack">
        <CompanyProfileForm
          value={settings.find((s) => s.key === "company_profile")?.value}
          onSaved={() => void reload()} />
        <DeliveryAlertForm
          value={settings.find((s) => s.key === "delivery_alert")?.value}
          onSaved={() => void reload()} />
        <OrderAlertForm
          value={settings.find((s) => s.key === "order_alert")?.value}
          onSaved={() => void reload()} />
        <GasDirectoryForm
          value={settings.find((s) => s.key === "gas_directory")?.value}
          onSaved={() => void reload()} />
        <SaleLedgerForm
          value={settings.find((s) => s.key === "sale_ledger")?.value}
          onSaved={() => void reload()} />
        <LicenseLedgerForm
          value={settings.find((s) => s.key === "license_ledger")?.value}
          onSaved={() => void reload()} />
        <PoLedgerForm
          value={settings.find((s) => s.key === "po_ledger")?.value}
          onSaved={() => void reload()} />
        <MailTemplatesForm
          value={settings.find((s) => s.key === "mail_templates")?.value}
          onSaved={() => void reload()} />
        <DispatchAllowlistForm
          value={settings.find((s) => s.key === "dispatch_allowlist")?.value}
          envAllowlist={(integrations as { envAllowlist?: string[] } | null)?.envAllowlist}
          onSaved={() => void reload()} />
        <div className="panel">
          <div className="panel-hd">
            <h2>その他の設定</h2><span className="faint">管理者のみ</span>
          </div>
          <div className="tablewrap">
            <table>
              <thead><tr><th>キー</th><th>値</th><th>更新</th></tr></thead>
              <tbody>
                {/* 自社情報・納期アラート・メールの文面は上のフォームで編集する。生のJSONを二重に出さない。 */}
                {settings.filter((s) => !FORM_KEYS.has(s.key)).map((s) => (
                  <tr key={s.key}>
                    <td className="code">{s.key}</td>
                    <td className="code faint">{JSON.stringify(s.value)}</td>
                    <td className="code">{s.updatedAt?.slice(0, 10) ?? "—"}</td>
                  </tr>
                ))}
                {settings.filter((s) => !FORM_KEYS.has(s.key)).length === 0 && (
                  <tr><td colSpan={3} className="faint">他に設定はありません</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
        </div>
      )}
    </section>
  );
}

/** ホーム。数字はすべて条件を起点に導出する。 */
export function HomeWorkspace(
  { onGo, onGoTo, intakeCount = 0, dailyCount = 0 }: {
    onGo: (view: "matters" | "money" | "ops" | "drift" | "intake" | "light" | "workbench", tab?: OpsTab) => void;
    /** 盤面（入口 3 つ・5 駅）からの行き先。view に加えて 運用のタブ・支払文書の札・整理する を渡す。 */
    onGoTo: (go: HomeGo) => void;
    /** 受付箱の未処理＋返信あり、デイリータスクの終わっていない作業（左の桁と同じ数）。 */
    intakeCount?: number; dailyCount?: number;
  }
) {
  const [summary, setSummary] = useState<{
    openMatters: number; dueSoon: number; agRemaining: number;
    qualityHigh: number; inConditions: number; outConditions: number;
  } | null>(null);
  /**
   * 金額・日付の取り残し。一覧と同じ組み立てをするので、他の数字と一緒に
   * 待たせず別に引く（札だけあとから埋まる）。
   */
  const [drift, setDrift] = useState<number | null>(null);
  const [deadlines, setDeadlines] = useState<Deadline[]>([]);

  useEffect(() => {
    api.get<NonNullable<typeof summary>>("/summary").then(setSummary).catch(() => setSummary(null));
    api.get<{ deadlines: Deadline[] }>("/deadlines?days=14").then((r) => setDeadlines(r.deadlines)).catch(() => setDeadlines([]));
    api.get<{ count: number }>("/drift/count").then((r) => setDrift(r.count)).catch(() => setDrift(null));
  }, []);

  const overdueCount = deadlines.filter((d) => d.overdue).length;

  return (
    <section className="workspace">
      <header className="workspace-head">
        <h1>今日の状況</h1>
        <p>入口は 3 つ（案件から・取引先から・まとめて）、本線は 5 駅（登録 → 作る → 確かめる → 送る → 記録）。駅ごとに待っているものを押して進める。</p>
      </header>

      {/* 入口 3 つと、5 駅で待っているもの（docs/v3-tidy.md 工程ナビ）。 */}
      <HomeBoard onGo={onGoTo} />

      <details>
        <summary style={{ cursor: "pointer", fontSize: 12.5, color: "var(--muted)" }}>文書を作る入口と、状況の札</summary>
      <div className="stack" style={{ marginTop: 10 }}>
      <div className="note">
        文書を作るのはここから：<b>作業テーブル</b> で 要る文書を決める → 作る・登録する → まとめ の順に 1 枚で進めます。
        予定・実績・支払は <b>取引管理</b> で
        <button className="btn btn-sm primary" style={{ marginLeft: 10 }} onClick={() => onGo("workbench")}>
          作業テーブル
        </button>
        <button className="btn btn-sm" style={{ marginLeft: 6 }} onClick={() => onGo("matters")}>
          案件だけ登録する
        </button>
        <span className="faint" style={{ marginLeft: 8 }}>案件の中の工程表でも、次にやることを順に出します</span>
      </div>

      {summary && (
        <div className="tiles">
          {/* 入口の 2 つ。振り分けていない依頼と、軽微な作業の残り。 */}
          <button className={`tile${intakeCount ? " alert" : ""}`} onClick={() => onGo("intake")}>
            <span className="lab">受付箱</span><span className="val">{intakeCount}</span>
            <span className="sub">振り分けていない依頼・返信あり</span>
          </button>
          <button className="tile" onClick={() => onGo("light")}>
            <span className="lab">軽微な案件</span><span className="val">{dailyCount}</span>
            <span className="sub">軽微な作業の残り</span>
          </button>
          <button className="tile" onClick={() => onGo("matters")}>
            <span className="lab">対応中の案件</span><span className="val">{summary.openMatters}</span>
            <span className="sub">IN {summary.inConditions} ／ OUT {summary.outConditions} 条件</span>
          </button>
          <button className="tile" onClick={() => onGo("ops", "deadlines")}>
            <span className="lab">7日以内の期限</span><span className="val">{summary.dueSoon}</span>
            <span className="sub">案件・契約満了・支払・予定</span>
          </button>
          <button className="tile" onClick={() => onGo("money")}>
            <span className="lab">未消化 AG 残</span><span className="val">{money(summary.agRemaining)}</span>
            <span className="sub">MGは下限なので残高を持たない</span>
          </button>
          <button className={`tile${summary.qualityHigh ? " alert" : ""}`} onClick={() => onGo("ops", "quality")}>
            <span className="lab">重大な不整合</span><span className="val">{summary.qualityHigh}</span>
            <span className="sub">未解決のもの</span>
          </button>
          {/* 決定済みの文書に焼き付いた金額・日付が、いまの条件と食い違っているもの。 */}
          <button className={`tile${drift ? " alert" : ""}`} onClick={() => onGo("drift")}>
            <span className="lab">金額の取り残し</span>
            <span className="val">{drift === null ? "…" : drift}</span>
            <span className="sub">条件を直したのに文書が古いまま</span>
          </button>
        </div>
      )}
      </div>
      </details>

      <div className="panel">
        <div className="panel-hd"><h2>次にやること</h2>
          <span className="faint">
            期日順・期限切れは全部{overdueCount > 0 && <strong className="danger">（超過 {overdueCount} 件）</strong>}
          </span></div>
        <div className="tablewrap">
          <table>
            <thead><tr><th>期日</th><th>種別</th><th>参照</th><th>内容</th></tr></thead>
            <tbody>
              {deadlines.slice(0, 12).map((d) => (
                <tr key={`${d.source}-${d.refId}`} className={d.overdue ? "overdue" : undefined}>
                  <td className="code">{d.dueOn}{d.overdue && <span className="danger"> 超過</span>}</td>
                  <td>{SOURCE_LABEL[d.source] ?? d.source}</td>
                  <td className="code">{d.refNo ?? `#${d.refId}`}</td>
                  <td>{d.title}</td>
                </tr>
              ))}
              {!deadlines.length && <tr><td colSpan={4} className="faint">期限はありません</td></tr>}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
}
