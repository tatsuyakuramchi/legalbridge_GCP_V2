import { Fragment, useEffect, useRef, useState } from "react";
import { api } from "./api.js";
import { ReadOnlyContext } from "./read-only.js";
import { GlobalSearch, type SearchHit } from "./GlobalSearch.js";
import { applyUpdate, usePwaStatus } from "./pwa.js";
import { MattersWorkspace } from "./MattersWorkspace.js";
import { MatterLedger } from "./MatterLedger.js";
import { ConditionsWorkspace } from "./ConditionsWorkspace.js";
import { AgreementsWorkspace } from "./AgreementsWorkspace.js";
import { AgreementMapWorkspace } from "./AgreementMapWorkspace.js";
import type { EntityKind } from "./Relations.js";
import { DocumentsWorkspace } from "./DocumentsWorkspace.js";
import { ClosingWorkspace } from "./ClosingWorkspace.js";
import { MoneyWorkspace } from "./MoneyWorkspace.js";
import { WorksWorkspace, type DocBack } from "./WorksWorkspace.js";
import { RightsMatrixOverview } from "./RightsMatrixOverview.js";
import { PartiesWorkspace } from "./PartiesWorkspace.js";
import { FlowMonitorWorkspace, flowTab, type FlowTab } from "./FlowMonitorWorkspace.js";
import {AuditOverview} from "./AuditOverview.js";
import {canAuditWrite,type AuditTarget} from "./AuditReview.js";
import { DriftWorkspace } from "./DriftWorkspace.js";
import { OpsWorkspace, HomeWorkspace, type OpsTab } from "./OpsWorkspace.js";
import { DeskHome, type TodayItem } from "./DeskHome.js";
import { MapLinksContext, type MapLinks } from "./mapLinks.js";
import type { SettlementSource } from "./OrderSettlement.js";
import { IntakeWorkspace } from "./IntakeWorkspace.js";
import { type TaskCtx } from "./DailyTasksWorkspace.js";
import { WorkbenchWorkspace, entryKey, WORKBENCH_STEPS, newWorkbenchState, loadWorkbenchState, type BulkMode, type WorkbenchEntry, type WorkbenchState } from "./WorkbenchWorkspace.js";
import { DealsWorkspace } from "./DealsWorkspace.js";
import { OrdersWorkspace, type OrderRef } from "./OrdersWorkspace.js";
import { NotificationBell } from "./NotificationBell.js";
import { PayDocsWorkspace, type AuthorTarget, type PayDocsPane } from "./PayDocsWorkspace.js";
import type { PayDocTile } from "../server/paydocs/rows.js";
import { RingiWorkspace } from "./RingiWorkspace.js";
import { RptWorkspace } from "./RptWorkspace.js";
import type { DocFlow } from "./FlowBar.js";
import { DEPTH_EVENT, formatHash, openWorkMatrix, openWorkRights, parseHash, pushRoute, routeDepth, routePath, type Route } from "./route.js";
import { DocPopup, DOC_POPUP_CLOSED } from "./DocPopup.js";
import type { ImportPreset } from "./BulkRegister.js";
import { ConditionCheck } from "./ConditionCheck.js";
import { NAV, NAV_VIEWS, activeHub, activeTab, visibleTabs, type NavHub, type NavTarget, type NavView } from "./nav.js";

type View = NavView;
interface Me {
  user?: { email: string; role: "admin" | "legal" | "requester" };
  readOnly: boolean;
  site?: {
    label: string; dataAsOf: string | null;
    /** つないでいる DB（手元で動かすアプリ。primary＝本番、standby＝手元の写し、null＝切り替えを使っていない）。 */
    db?: { target: "primary" | "standby" | null; reachable: boolean | null; primaryReachable: boolean | null };
  };
}

const sameEntry = (a: WorkbenchEntry, b: WorkbenchEntry) => entryKey(a) === entryKey(b);

export function App() {
  // 最初の画面は URL から決める。home を先に出すと、ホームの盤面と集計（重い）が走ったあとに
  // 目当ての画面へ移ることになり、本番では DB の接続を塞いで目当ての画面の要求が 5 秒待ちで落ちていた。
  const [view, setView] = useState<View>(() => {
    const r = parseHash(window.location.hash);
    if (!r || r.view === "rounds") return r ? "paydocs" : "home";
    // 旧 デイリータスク（daily）は案件台帳にまとめた。作業を指していれば、その案件を App が開き直す。
    if (r.view === "daily") return "matters";
    return NAV_VIEWS.has(r.view) ? (r.view as View) : "home";
  });
  const [conditionId, setConditionId] = useState<number | undefined>();
  /** 検索結果から開いたときに、その画面で選んでおく行。 */
  const [focus, setFocus] = useState<{ view: View; id: number } | null>(null);
  const [me, setMe] = useState<Me | null>(null);
  const [opsTab, setOpsTab] = useState<OpsTab | undefined>();
  const [flowMonitorTab,setFlowMonitorTab] = useState<FlowTab>(()=>flowTab(parseHash(window.location.hash)?.params.sub));
  /** まとめて登録・更新する を開いたときに選んでおく対象。 */
  const [importPreset, setImportPreset] = useState<ImportPreset | null>(null);
  /** 最後に押したメニューの項目（同じ画面が 2 つの項目にあるとき、どちらを光らせるか）。 */
  const [lastHub, setLastHub] = useState<string | null>(null);
  /** 「金額の直し」を案件の工程表から開いたとき、その案件で絞る。 */
  const [driftMatter, setDriftMatter] = useState<number | null>(null);
  /**
   * 案件台帳から「詳しい画面」で開いた案件（従来の案件の画面）。条件・実績・支払・統合などの
   * 詳しい操作はそちらに残している。案件台帳を離れたら戻す。
   */
  const [classicMatter, setClassicMatter] = useState<number | null>(null);
  useEffect(() => { if (view !== "matters") setClassicMatter(null); }, [view]);

  useEffect(() => { api.get<Me>("/me").then(setMe).catch(() => setMe(null)); }, []);

  /** 受付箱の未処理＋更新あり。左の桁に件数を出して、届いた依頼を見落とさない。 */
  const [intakeCount, setIntakeCount] = useState(0);
  /** 軽微な案件の終わっていない作業（旧 デイリータスク）。 */
  const [dailyCount, setDailyCount] = useState(0);
  useEffect(() => {
    api.get<{ new: number; updated: number }>("/intake/counts")
      .then((c) => setIntakeCount(c.new + c.updated)).catch(() => setIntakeCount(0));
    api.get<{ open: number }>("/tasks/counts")
      .then((c) => setDailyCount(c.open)).catch(() => setDailyCount(0));
  }, [view]);

  /** 左の桁を畳んでいるか。畳んだ状態はこの端末に覚えておく。 */
  // PWA：新しい版の入れ替え待ちと、回線の有無（pwa.ts）。
  const pwa = usePwaStatus();
  const [railSlim, setRailSlim] = useState(() => {
    try { return localStorage.getItem("lb.railSlim") === "1"; } catch { return false; }
  });
  useEffect(() => {
    try { localStorage.setItem("lb.railSlim", railSlim ? "1" : "0"); } catch { /* 使えなくても困らない */ }
  }, [railSlim]);

  /** 開いた直後に実績のフォームを出す回。支払文書処理から渡ってくる。 */
  const [conditionSchedule, setConditionSchedule] = useState<number | null>(null);
  const openCondition = (id: number, scheduleId: number | null = null) => {
    setConditionId(id); setConditionSchedule(scheduleId); setView("conditions");
  };
  /**
   * 発注台帳から条件明細へ来たときの戻る先。条件明細の画面の上に「← 発注台帳へ戻る」を出す。
   * 条件明細・文書の画面の外へ出たら忘れる（メニューから開き直したときに残らないように）。
   */
  const [orderReturn, setOrderReturn] = useState<OrderRef | null>(null);
  useEffect(() => { if (view !== "conditions") setOrderReturn(null); }, [view]);
  const backToOrder = (o: OrderRef) => {
    setConditionId(undefined); setCompose(null); setOpenDocument(undefined); setDocFlow(null);
    setOrderReturn(null);
    setFocus({ view: "orders", id: o.id }); setView("orders");
  };
  const openConditionFromOrder = (id: number, from?: OrderRef) => {
    openCondition(id);
    setOrderReturn(from ?? null);
  };

  /**
   * つながりから相手を開く。どの画面のどの関連から押しても、同じところへ行く。
   * これが無いと、繋がっているのが見えるだけで辿れない。
   */
  /** 案件台帳を開いたときの大きさの絞り込み（旧 デイリータスクの URL から来たら軽微）。 */
  const [ledgerScale, setLedgerScale] = useState<"light" | "full" | null>(null);
  /**
   * 作業を開く。作業は必ず案件の中にあるので、その案件を案件台帳で開く（軽微な案件なら
   * 詳細の「作業」タブに依頼の作業が出る）。旧 デイリータスクの画面の代わり。
   */
  const openTask = (taskId: number) => {
    setConditionId(undefined);
    api.get<{ matterId: number }>(`/tasks/${taskId}/matter`)
      .then((r) => { setLedgerScale(null); setFocus({ view: "matters", id: r.matterId }); setView("matters"); })
      .catch(() => { setFocus(null); setView("matters"); });
  };
  const openEntity = (kind: EntityKind, id: number) => {
    if (kind === "condition") return openCondition(id);
    if (kind === "document") return openDocumentAt(id);
    setConditionId(undefined);
    const next = ({ matter: "matters", document: "documents", party: "parties",
                    work: "works", agreement: "agreements" } as const)[kind];
    if (!next) return;
    if (kind === "agreement") setAgreementPreset(null);
    setFocus({ view: next, id });
    setView(next);
  };

  const openAuditTarget=(kind:AuditTarget,id:number)=>{
    if(kind==="task")return openTask(id);
    if(kind==="payment"||kind==="order"||kind==="intake"){
      setConditionId(undefined);setPick(null);
      const next=kind==="payment"?"money":kind==="order"?"orders":"intake";
      setFocus({view:next,id});setView(next);return;
    }
    openEntity(kind,id);
  };

  /** ホームの以前の盤面（10 本の集計）。押したときだけ出す（docs/desk-home.md）。 */
  const [showBoard, setShowBoard] = useState(false);
  /** ホームの「今日やること」の行から、元の画面を開く。 */
  const openTodayItem = (it: TodayItem) => {
    setConditionId(undefined);
    if (it.kind === "intake") { setFocus({ view: "intake", id: it.refId }); setView("intake"); return; }
    if (it.kind === "task") { openTask(it.refId); return; }
    if (it.source === "matter" || it.source === "money") return openEntity("matter", it.refId);
    if (it.source === "agreement") return openEntity("agreement", it.refId);
    if (it.source === "payment") { setFocus({ view: "money", id: it.refId }); setView("money"); return; }
    setFocus(null);
    setView("deals");
  };

  /**
   * 検索結果から開く。
   * 画面を切り替えるだけでは、押した相手をもう一度探させることになる。
   * 行を選べる画面には ID を渡して、開いた時点で選んでおく。
   */
  const openHit = (hit: SearchHit) => {
    if (hit.target === "condition") return openCondition(hit.id);
    if (hit.target === "agreement") return openEntity("agreement", hit.id);
    if (hit.target === "request") { setConditionId(undefined); setFocus({ view: "intake", id: hit.id }); setView("intake"); return; }
    setConditionId(undefined);
    const next = ({ matter: "matters", document: "documents", party: "parties",
                    work: "works", payment: "money" } as const)[hit.target];
    setFocus({ view: next, id: hit.id });
    setView(next);
  };

  /**
   * いま進めているデイリータスク（A-064）。作業の「文書を作る」から作品・条件明細・台帳の
   * 画面へ移ったあとも持ち続け、そこで作った文書をその作業に繋ぐ（requestId）。
   * 左のメニューから別の画面を開いたら解除する（作業と関係ない文書まで繋がないように）。
   */
  const [taskCtx, setTaskCtx] = useState<TaskCtx | null>(null);
  /**
   * 作業テーブルの進み具合。文書の画面へ行って決定して戻っても、どこまで済んだかが残る
   * （画面を離れると部品の中の状態は消えるので、ここに持つ）。
   */
  const [workbench, setWorkbench] = useState<WorkbenchState | null>(null);
  /** 取引管理の回から決済文書を作る：作業テーブルへ（この回の実績を渡す）。 */
  const issueRound = (h: { conditionId: number; conditionName: string; roundLabel: string; scheduleId: number | null; eventId: number | null }) =>
    startWorkbench({ kind: "round", conditionId: h.conditionId, scheduleId: h.scheduleId, eventId: h.eventId,
                     label: `${h.conditionName} ${h.roundLabel}` });
  const startWorkbench = (entry: WorkbenchEntry) => {
    // 同じ入口の途中の状態があれば続きから（画面の状態 → 手元に残したもの → 新規）。
    setWorkbench((prev) => (prev && sameEntry(prev.entry, entry) ? prev : loadWorkbenchState(entry) ?? newWorkbenchState(entry)));
    setFocus(null); setConditionId(undefined);
    setView("workbench");
  };

  /**
   * 支払文書の「作家の報告と計算書」をこの作家で開く（作品のタブ・デイリータスク・文書の画面の戻りから）。
   * 以前の 作品 › 利用許諾計算（A-074 で支払文書へ移した）。
   */
  const [payAuthor, setPayAuthor] = useState<(AuthorTarget & { nonce: number }) | null>(null);
  // 左のメニューから支払文書を開き直したときは一覧から（作家を持ち越さない）。
  useEffect(() => { if (view !== "paydocs") { setPayAuthor(null); setPayTile(null); setPayOrder(null); } }, [view]);
  const openAuthor = (a: AuthorTarget) => {
    setPayAuthor({ ...a, nonce: Date.now() }); setConditionId(undefined); setFocus(null); setView("paydocs");
  };

  /** その画面に渡す選択。別の画面へ移ったら持ち越さない。 */
  const focusFor = (view: View) => (focus && focus.view === view ? focus.id : undefined);


  /**
   * 案件の工程から「契約を登録する」で来たとき。相手先を入れた状態で契約の登録を開く。
   */
  const [agreementPreset, setAgreementPreset] =
    useState<{ partyId: number; partyName: string | null; nonce: number } | null>(null);
  useEffect(() => { if (view !== "agreements") setAgreementPreset(null); }, [view]);
  const startAgreement = (partyId: number, partyName: string | null) => {
    setAgreementPreset({ partyId, partyName, nonce: Date.now() });
    setFocus(null);
    setView("agreements");
  };

  /**
   * 文書の画面の上に出す「流れ」。契約 → 条件明細 → 文書 → 送信 と順に進めている途中なら、
   * いまどの段階か・戻る先を持つ。左のメニューから開いたときは持たない（素の文書の画面）。
   */
  const [docFlow, setDocFlow] = useState<DocFlow | null>(null);
  /** 作業テーブルの②から 1 枚作りに来た。決定したらその単位を済みにして、作業テーブルへ戻れる。 */
  const workbenchFlow = (unitKey: string, label: string): DocFlow => ({
    title: `作業テーブル：${label}`, steps: WORKBENCH_STEPS, step: 1,
    back: { label: "作業テーブル", go: () => { setFocus(null); setView("workbench"); } },
    onIssued: (documentId) => setWorkbench((s) => s && ({
      ...s, results: { ...s.results, [unitKey]: { status: "issued", documentIds: [documentId] } }
    }))
  });
  /** 契約の画面で条件明細を登録して、そのまま文書を作りに来た。 */
  const agreementFlow =(agreement: { id: number; label: string }): DocFlow => ({
    title: `契約 ${agreement.label}`, steps: ["契約を登録", "条件明細を登録", "文書を作る", "送る"], step: 2,
    back: { label: `契約 ${agreement.label}`, go: () => openEntity("agreement", agreement.id) }
  });
  /** 条件明細の画面で条件を登録して、そのまま文書を作りに来た。 */
  const conditionFlow = (conditionId: number): DocFlow => ({
    title: "条件明細", steps: ["条件明細を登録", "文書を作る", "送る"], step: 1,
    back: { label: "条件明細", go: () => openCondition(conditionId) }
  });

  /**
   * 文書を作りに行く。条件と実績を選んだ状態で「文書」画面を開く。
   * 作成のフォームは1つだけにしてあるので、どこから入っても同じものを見る。
   */
  const [compose, setCompose] =
    useState<{ conditionIds: number[]; eventIds: number[]; matterId: number | null;
               /** デイリータスクから来たとき、その元の依頼（作った文書を依頼に繋ぐ）。 */
               requestId?: number | null;
               templateKey?: string | null;
               /** 相手先。条件の無い文書（基本契約書）を作るとき、相手先の欄をここから引く。 */
               partyId?: number | null;
               /** 文書を載せる契約（巻き直した新契約の契約書を作るとき）。 */
               agreementId?: number | null;
               bulk?: boolean; settled?: boolean;
               /** 訂正版。退かせる元の文書と理由。 */
               supersedesId?: number | null; supersedesExtraIds?: number[]; reason?: string | null;
               /** 計算書の受取人（共著の取り分）。作り直すときに元の計算書の受取人を入れておく。 */
               payeePartyId?: number | null } | null>(null);
  /** 他の画面の「編集」から文書の画面へ来たときの相手。 */
  /**
   * 開く文書。ID だけだと、同じ文書をもう一度開けない。
   *
   * 一覧へ戻ってから同じ番号を開き直すと、ID が変わらないので状態が動かず、
   * 画面へ「開き直せ」が伝わらない。押しても一覧のままになっていた。
   * 押すたびに増える番号を添えて、同じ文書でも合図が飛ぶようにする。
   */
  const [openDocument, setOpenDocument] =
    useState<{ id: number; nonce: number; edit?: boolean } | undefined>();
  // 条件は複数受ける。発注書のように1枚で2件以上の条件を載せる書類があるので、
  // 案件から来たときはその案件の条件をまとめて選んだ状態にする。
  // 案件も受ける。案件や条件の画面から作った文書は、その案件に載せる。
  /**
   * 文書の画面から戻る先（台帳の回）。台帳から計算書を作りに来た・台帳から
   * 決定した文書を開いたときに持つ。文書の画面の上に「← 台帳へ戻る」を出す。
   */
  const [docBack, setDocBack] = useState<DocBack | null>(null);
  const goBack = (back: DocBack) => {
    setCompose(null); setOpenDocument(undefined);
    openAuthor({ partyId: back.partyId, workId: back.workId ?? null });
  };
  /** 発注書の代わりに台帳を作って開く（相手先が複数なら台帳の一覧へ）。失敗したら理由を出す。 */
  const openOrderLedgerFor = async (conditionIds: number[], matterId: number | null, supersedesDocumentId: number | null) => {
    try {
      if (supersedesDocumentId) {
        const r = await api.post<{ id: number }>("/orders/from-document", { documentId: supersedesDocumentId });
        setConditionId(undefined); setFocus({ view: "orders", id: r.id }); setView("orders");
        return;
      }
      const r = await api.post<{ orders: Array<{ id: number; orderNo: string; counterparty: string | null }> }>(
        "/orders/from-conditions", { conditionIds, matterId });
      setConditionId(undefined);
      if (r.orders.length === 1) { setFocus({ view: "orders", id: r.orders[0].id }); setView("orders"); return; }
      window.alert(`相手先ごとに発注台帳を ${r.orders.length} 冊作りました：\n${r.orders.map((o) => `${o.orderNo}（${o.counterparty ?? "相手先なし"}）`).join("\n")}`);
      setFocus(null); setView("orders");
    } catch (e) {
      window.alert(`発注台帳を作れませんでした：${(e as Error).message}`);
    }
  };
  /**
   * 文書を作る入口（条件明細・実績・案件・作品などの「◯◯を作る」は全部ここを通る）。
   * 検収書・役務提供完了通知書は、条件の契約の種類でひな形が決まる（請負 → 検収書、準委任 → 役務提供完了通知書）。
   * 呼ぶ側が「検収書」と決め打ちしていても、ここで条件に合うひな形に直す。請負と準委任が混ざっていれば
   * 2 通の下書きに分けて作り、文書の画面で 1 通ずつ確かめてもらう。訂正版は元の紙のひな形のまま。
   */
  const startCompose = (
    conditionIds: number[], eventIds: number[] = [], matterId: number | null = null,
    templateKey: string | null = null, back: DocBack | null = null,
    revise: { supersedesIds: number[]; reason: string } | null = null,
    requestId: number | null = null,
    flow: DocFlow | null = null,
    partyId: number | null = null,
    agreementId: number | null = null,
    payeePartyId: number | null = null
  ) => {
    const typed = templateKey === "inspection_certificate" || templateKey === "service_completion_notice";
    if (!typed || revise || !conditionIds.length) {
      startComposeNow(conditionIds, eventIds, matterId, templateKey, back, revise, requestId, flow, partyId, agreementId, payeePartyId);
      return;
    }
    void (async () => {
      try {
        const r = await api.post<{ groups: Array<{ templateKey: string; label: string; counterpartyName: string | null; conditionIds: number[]; eventIds: number[] }> }>(
          "/documents/settlement-groups", { conditionIds, eventIds });
        if (r.groups.length <= 1) {
          startComposeNow(conditionIds, eventIds, matterId, r.groups[0]?.templateKey ?? templateKey, back, revise, requestId, flow, partyId, agreementId);
          return;
        }
        // 2 通以上に分かれる：下書きを作って、文書の画面で 1 通ずつ確かめる。
        const made: Array<{ id: number; label: string; party: string | null }> = [];
        for (const g of r.groups) {
          const d = await api.post<{ id: number }>("/documents", {
            templateKey: g.templateKey, conditionIds: g.conditionIds, matterId, eventIds: g.eventIds,
            manualInputs: g.eventIds.length ? { _eventIds: g.eventIds } : {} });
          made.push({ id: d.id, label: g.label, party: g.counterpartyName });
        }
        window.alert(`契約の種類（請負・準委任）や相手先が分かれるので、下書きを ${made.length} 通に分けて作りました：\n`
          + made.map((m) => `・${m.label}${m.party ? `（${m.party}）` : ""}`).join("\n")
          + "\n文書の画面で 1 通ずつ中身を確かめて決定してください");
        openDocumentAt(made[0].id);
      } catch (e) {
        window.alert(`文書を作れませんでした：${(e as Error).message}`);
      }
    })();
  };
  const startComposeNow = (
    conditionIds: number[], eventIds: number[] = [], matterId: number | null = null,
    templateKey: string | null = null, back: DocBack | null = null,
    revise: { supersedesIds: number[]; reason: string } | null = null,
    requestId: number | null = null,
    flow: DocFlow | null = null,
    partyId: number | null = null,
    agreementId: number | null = null,
    payeePartyId: number | null = null
  ) => {
    // 発注書（国内）は発注台帳から作る（2026-12-01 の決定）。新しく作るときは条件から台帳を作って開き、
    // 既存の発注書の訂正は、その発注書から台帳を起こして開く（第 1 版に「これに代わる」旨が入る）。
    if (templateKey === "purchase_order") {
      void openOrderLedgerFor(conditionIds, matterId, revise?.supersedesIds[0] ?? null);
      return;
    }
    // 文書を作るのは作業テーブル。条件明細・作品・契約・案件・工程表の「文書を作る」は、
    // 流れの帯（契約・条件明細・作業テーブル）も訂正・台帳の戻り先も無ければ、作業テーブルの
    // ①（要る文書を決める）に条件を渡して開く。文書の画面に直接入るのは、流れの途中か訂正だけ。
    if (!flow && !revise && !back && !partyId && !agreementId && !payeePartyId) {
      startWorkbench({ kind: "conditions", conditionIds, eventIds, matterId, requestId: requestId ?? (matterId ? null : taskCtx?.requestId ?? null),
                       templateKey });
      return;
    }
    setDocBack(back);
    setDocFlow(flow);
    // 作業から離れて作品・条件明細の画面で作った文書も、その作業に繋ぐ（案件の文書は案件へ）。
    setCompose({ conditionIds, eventIds, matterId, requestId: requestId ?? (matterId ? null : taskCtx?.requestId ?? null), templateKey,
                 partyId, agreementId, payeePartyId,
                 supersedesId: revise?.supersedesIds[0] ?? null, supersedesExtraIds: revise?.supersedesIds.slice(1) ?? [],
                 reason: revise?.reason ?? null });
    setFocus(null);
    setOpenDocument(undefined);
    setView("documents");
  };

  /**
   * 発注書の一括作成へ移る。案件を決めた状態で開く。
   *
   * 入口が文書の画面の中にしか無く、案件から来た人は画面を移ってから
   * 案件をもう一度選び直す必要があった（同じ案件を2回選ばせていた）。
   */
  const startBulkOrders = (matterId: number) => startWorkbench({ kind: "bulk", mode: "orders", matterId });
  /** 案件から「検収済みをまとめて入れる」へ。案件を入れた状態で開く。 */
  const startSettledImport = (matterId: number) => startWorkbench({ kind: "bulk", mode: "settled", matterId });

  /**
   * ほかの画面の上にポップアップで開いている文書（DocPopup.tsx）。画面（view）は動かさない。
   * 画面を切り替えたら閉じる。閉じたら、下の一覧に「読み直せ」を知らせる（中で決定・送付したかもしれない）。
   */
  const [docPopup, setDocPopup] =
    useState<{ id: number; nonce: number; edit: boolean; flow: DocFlow | null } | null>(null);
  const docPopupGuard = useRef<() => boolean>(() => true);
  const closeDocPopup = () => {
    docPopupGuard.current = () => true;
    setDocPopup(null);
    window.dispatchEvent(new Event(DOC_POPUP_CLOSED));
  };
  useEffect(() => { setDocPopup(null); }, [view]);
  /** ポップアップの中から別の画面へ進む：閉じてから進む。 */
  const leavePopup = <A extends unknown[]>(go: (...a: A) => void) => (...a: A) => { closeDocPopup(); go(...a); };

  /** 画面の上の「← 前の画面へ戻る」を出すか（アプリの中で 1 歩でも進んでいるか）。 */
  const [canGoBack, setCanGoBack] = useState(() => routeDepth() > 0);
  useEffect(() => {
    const on = () => setCanGoBack(routeDepth() > 0);
    window.addEventListener("popstate", on);
    window.addEventListener(DEPTH_EVENT, on);
    return () => { window.removeEventListener("popstate", on); window.removeEventListener(DEPTH_EVENT, on); };
  }, []);

  /** 文書の画面へ移って、その文書を開く。流れの途中（取引の「開いて送る」）なら帯を付ける。 */
  const openDocumentAt = (documentId: number, back: DocBack | null = null, flow: DocFlow | null = null, edit = false) => {
    // ほかの画面から開くときは、その画面の上にポップアップで出す（元の画面は開いたまま。閉じれば続きに戻る）。
    // 文書の画面の中からと、台帳への戻り先を持つとき（計算書の流れ）は、これまでどおり画面を移る。
    if (view !== "documents" && !back) {
      setDocPopup((prev) => ({ id: documentId, nonce: (prev?.nonce ?? 0) + 1, edit, flow }));
      return;
    }
    setDocBack(back);
    setDocFlow(flow);
    setCompose(null);
    setFocus(null);
    setConditionId(undefined);
    setOpenDocument((prev) => ({ id: documentId, nonce: (prev?.nonce ?? 0) + 1, edit }));
    setView("documents");
  };

  // ---- URL（第 3 段）。画面と選んだ行をハッシュに写し、戻る・進む・リンクで同じ場所を開く。client/route.ts
  /** 取引先⇔基本契約 の中の切り替え（マップ／整理する）と、選んだ取引先。 */
  const [mapMode, setMapMode] = useState<"map" | "tidy">("map");
  const [mapParty, setMapParty] = useState<number | undefined>();
  /** 文書の送る流れで開く段（URL から来たとき）。 */
  const [docStep, setDocStep] = useState<string | null>(null);
  /** 支払文書を開くときの札（ホームの盤面から）。 */
  const [payTile, setPayTile] = useState<PayDocTile | null>(null);
  /** 支払文書を開くときのタブ（旧 回の一覧の URL は「入金と作者への支払」へ）。 */
  const [payPane, setPayPane] = useState<PayDocsPane | null>(null);
  /** 発注書の詳細画面から「発注書から検収書」へ来たときの発注書。 */
  const [payOrder, setPayOrder] = useState<SettlementSource | null>(null);
  /** 支払文書 › 発注書から検収書 を、その発注書・単体契約を選んだ状態で開く。 */
  const settleFrom = (source: SettlementSource) => {
    setFocus(null); setPayTile(null); setPayPane("order"); setPayOrder(source); setView("paydocs");
  };
  /** マップ（工程表）から次の文書・契約へ（mapLinks.ts）。 */
  const mapLinks: MapLinks = {
    settle: settleFrom,
    royalty: ({ partyId, workId }) => openAuthor({ partyId, workId }),
    agreement: (id) => openEntity("agreement", id),
    composeContract: (agreement, partyId, templateKey) =>
      startCompose([], [], null, templateKey, null, null, null, agreementFlow(agreement), partyId, agreement.id),
    composeForParty: (partyId, templateKey) => startCompose([], [], null, templateKey, null, null, null,
      {title:"取引先から文書を作る",steps:["取引先","文書を作る","送る"],step:1,back:{label:"取引先",go:()=>openEntity("party",partyId)}},partyId,null),
    // 流れの帯を付けないので、作業テーブルの①（要る文書を決める）に条件を渡して開く。
    composeTerms: (conditionIds, templateKey) => startCompose(conditionIds, [], null, templateKey ?? null),
    remakeStatement: (a) => startCompose(a.conditionIds, a.eventIds, null, a.templateKey, null,
      { supersedesIds: a.documentIds, reason: a.documentIds.length > 1
          ? `計算書 ${a.documentNos.join("・")} を 1 通にまとめて作り直し` : `計算書 ${a.documentNos[0] ?? ""} の作り直し` },
      null, null, null, null, a.payeePartyId),
    // 流れの帯を付けて、文書の画面に直接入る（作業テーブルを通すと受取人を渡せない）。
    shareStatement: (a) => startCompose([a.conditionId], a.eventIds, null, a.templateKey, null, null, null,
      { title: "共著の取り分の計算書", steps: ["取引先の契約・文書", "計算書を作る", "送る"], step: 1,
        back: { label: "取引先の契約・文書", go: () => window.history.back() } },
      null, null, a.payeePartyId),
    document: (id) => openEntity("document", id)
  };
  /** 画面の中で選んだ行（URL に写す。画面の key には使わないので開き直さない）。 */
  const [pick, setPick] = useState<{ view: View; id: number } | null>(null);
  const pickFor = (v: View) => (id: number | undefined) => setPick(id ? { view: v, id } : null);
  /** URL から来た場所を適用している最中（書き戻さない）。 */
  const applyingRoute = useRef(false);
  const VIEWS = useRef(NAV_VIEWS);

  const applyRoute = (r: Route | null) => {
    applyingRoute.current = true;
    try {
      // 旧 回の一覧（rounds）は支払文書の「入金と作者への支払」へ移した（docs/navigation.md）。
      if (r?.view === "rounds") {
        setFocus(null); setPayPane("receipts"); setView("paydocs");
        window.history.replaceState(window.history.state, "", "#/paydocs");
        return;
      }
      // 旧 デイリータスク（daily）は案件台帳にまとめた（docs/v3-matter-task-unification.md §11.3）。
      // 作業を指していれば、その作業の案件を開く。指していなければ軽微な案件で絞った案件台帳。
      if (r?.view === "daily") {
        window.history.replaceState(window.history.state, "", "#/matters");
        if (r.id) openTask(r.id);
        else { setFocus(null); setLedgerScale("light"); setView("matters"); }
        return;
      }
      if (!r || !VIEWS.current.has(r.view)) { setFocus(null); setView("home"); return; }
      const v = r.view as View;
      if (v === "agreements") setAgreementPreset(null);
      setPick(null);
      setTaskCtx(null); setDocFlow(null); setCompose(null); setDocBack(null); setOrderReturn(null);
      if (v === "conditions") { setConditionId(r.id ?? undefined); setConditionSchedule(null); setFocus(null); setView(v); return; }
      if (v === "documents") {
        setDocStep(r.params.step ?? null);
        if (r.id) setOpenDocument((prev) => ({ id: r.id!, nonce: (prev?.nonce ?? 0) + 1, edit: r.params.draft === "1" }));
        else setOpenDocument(undefined);
        setFocus(null); setView(v); return;
      }
      if (v === "ops") { setOpsTab((r.params.sub as OpsTab | undefined) ?? undefined); setFocus(null); setView(v); return; }
      if (v === "agreement-map") { setMapMode(r.params.mode === "tidy" ? "tidy" : "map"); setMapParty(r.id ?? undefined); }
      if (v === "drift") setDriftMatter(r.id ?? null);
      if (v === "flows") setFlowMonitorTab(flowTab(r.params.sub));
      setConditionId(undefined);
      setFocus(r.id ? { view: v, id: r.id } : null);
      setView(v);
    } finally {
      // 状態の反映は次の描画。書き戻しの effect もそのあとに走るので、そこで解く。
      window.setTimeout(() => { applyingRoute.current = false; }, 0);
    }
  };
  useEffect(() => {
    applyRoute(parseHash(window.location.hash));
    const onPop = () => applyRoute(parseHash(window.location.hash));
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const currentRoute = (): Route => {
    const params: Record<string, string> = {};
    let id: number | undefined;
    if (pick && pick.view === view) id = pick.id;
    else if (view === "conditions") id = conditionId;
    else if (view === "documents") { id = openDocument?.id; if (openDocument?.edit) params.draft = "1"; if (docStep) params.step = docStep; }
    else if (view === "ops") { if (opsTab) params.sub = opsTab; }
    else if (view==="flows"&&flowMonitorTab!=="outsourcing") params.sub=flowMonitorTab;
    else if (view === "agreement-map") { id = mapParty ?? focusFor(view); if (mapMode === "tidy") params.mode = "tidy"; }
    else if (view === "drift") id = driftMatter ?? undefined;
    else id = focusFor(view);
    return { view, id, params };
  };
  useEffect(() => {
    if (applyingRoute.current) return;
    const r = currentRoute();
    // 画面の中の段（?step=）は部品が足す。道が同じなら上書きしない。
    const cur = window.location.hash;
    if (routePath(formatHash(r)) === routePath(cur) && cur.includes("?")) return;
    pushRoute(r);
  }, [view, focus, pick, conditionId, openDocument, opsTab, mapMode, mapParty, driftMatter, flowMonitorTab]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- 左のメニュー（docs/navigation.md）----
  const isAdmin = me?.user?.role === "admin";
  const canReport= isAdmin||me?.user?.role==="legal";
  const auditWritable=canAuditWrite(me?.user?.role,Boolean(me?.readOnly));
  /** いまの画面の sub（運用はタブ、作業テーブルは一括のモード）。光らせる項目とタブを決める。 */
  const subNow = view === "ops" ? (opsTab ?? "quality")
    : view === "workbench" && workbench?.entry.kind === "bulk" ? workbench.entry.mode : null;
  const hubNow = activeHub(view, subNow, lastHub);
  const hubTabs = hubNow ? visibleTabs(hubNow, isAdmin) : [];
  const tabNow = hubNow ? activeTab(hubNow, view, subNow) : null;
  /** メニュー・タブから開く。左から開いたときは、ほかの画面から持ち込んだ絞り・作業の繋がりを解く。 */
  const go = (to: NavTarget) => {
    if (to.view === "agreements") setAgreementPreset(null);
    if (to.view === "conditions") setConditionId(undefined);
    setOrderReturn(null);
    // 案件から開いた絞りが残っていると、件数が合わずに見落とす。
    if (to.view === "drift") setDriftMatter(null);
    setTaskCtx(null);
    // 左の「文書」は素の文書の画面。流れの帯も外す。
    setDocFlow(null);
    setFocus(null);
    if (to.view === "ops") setOpsTab(to.sub as OpsTab);
    if (to.view==="flows") setFlowMonitorTab(flowTab(to.sub));
    if (to.view === "paydocs") { setPayPane(null); setPayOrder(null); }
    if (to.view === "ops") setImportPreset(null);
    if (to.view === "workbench") {
      if (to.sub) { startWorkbench({ kind: "bulk", mode: to.sub as BulkMode }); return; }
      setWorkbench(null);
    }
    setView(to.view);
  };
  /** 台帳の画面の「CSV で一括…」から、一括処理 › まとめて登録・更新する をその対象で開く。 */
  const openImport = (preset: ImportPreset) => {
    setLastHub("bulk");
    go({ view: "ops", sub: "imports" });
    setImportPreset(preset);
  };
  const openHub = (hub: NavHub) => {
    setLastHub(hub.key);
    const first = visibleTabs(hub, isAdmin)[0];
    if (first) go(first.to);
  };

  return (
    <ReadOnlyContext.Provider value={Boolean(me?.readOnly)}>
    <MapLinksContext.Provider value={mapLinks}>
    <div className={`app${railSlim ? " rail-slim" : ""}`}>
      <nav className="rail" aria-label="主ナビゲーション">
        {/* ウィンドウを半分にすると、この桁だけで横幅の2割を使う。畳めるようにして
            表の広い画面では中身に回す。畳んだかどうかは次に開いたときも残す。 */}
        <button className="rail-toggle" onClick={() => setRailSlim((v) => !v)}
                title={railSlim ? "ナビゲーションを開く" : "ナビゲーションを畳む"}
                aria-label={railSlim ? "ナビゲーションを開く" : "ナビゲーションを畳む"}>
          {railSlim ? "»" : "«"}
        </button>
        <div className="wordmark"><b>LegalBridge</b><span>Core</span></div>
        <GlobalSearch onOpen={openHit} />
        {/* アプリの中の通知（発注台帳のアラートなど）。押すとその台帳へ。 */}
        <NotificationBell slim={railSlim} onOpen={(link) => {
          if (link.id) setFocus({ view: link.view as View, id: Number(link.id) });
          setView(link.view as View);
        }} />
        {NAV.map((group, gi) => (
          <div key={group.section ?? `g${gi}`}>
            {group.section && <div className="nav-sec">{group.section}</div>}
            {group.hubs.filter((hub) => visibleTabs(hub, isAdmin).length > 0).map((hub) => (
              <button key={hub.key} className="nav-item"
                      aria-current={hubNow?.key === hub.key ? "page" : undefined}
                      onClick={() => openHub(hub)}>{hub.label}
                      {hub.key === "home" && intakeCount > 0 && (
                        <span className="tag warn" style={{ marginLeft: 6 }} title="受付箱の未処理・更新あり">{intakeCount}</span>
                      )}
                      {hub.key === "matters" && dailyCount > 0 && (
                        <span className="tag in" style={{ marginLeft: 6 }} title="軽微な案件の終わっていない作業">{dailyCount}</span>
                      )}</button>
            ))}
          </div>
        ))}
        <div className="rail-foot">
          <div className="faint">{me?.user?.email ?? "未認証"}</div>
          <div className="faint">{me?.user?.role ?? "—"}{me?.readOnly ? " ／ 読み取り専用" : ""}</div>
          {(me?.site?.label || me?.site?.db?.target) && (
            <div className={`site-badge${me.site?.db?.target === "primary" ? " site-badge-primary" : ""}`}
                 title={me.site?.dataAsOf ? `データは ${me.site.dataAsOf} 時点の写し` : undefined}>
              {me.site?.label && <b>{me.site.label}</b>}
              {/* つないでいる DB。本番（Cloud SQL）か、手元の写しか。docs/v3-local-app-cloud-db.md */}
              {me.site?.db?.target === "primary" && <span>DB：本番{me.site.db.reachable === false ? "（届きません）" : ""}</span>}
              {me.site?.db?.target === "standby" && <span>DB：手元の写し</span>}
              {me.site?.dataAsOf && me.site.db?.target !== "primary" && <span>データ {me.site.dataAsOf} 時点</span>}
            </div>
          )}
        </div>
      </nav>

      <main className="main">
        {/* 新しい版の画面が入った。入力中の内容を消さないよう、勝手には入れ替えず、押してもらう（pwa.ts）。 */}
        {pwa.updateReady && (
          <div className="note ok pwa-note" style={{ marginBottom: 12 }}>
            <span>新しい版の画面があります。入力中のものを保存してから入れ替えてください。</span>
            <button className="btn btn-sm" onClick={applyUpdate}>再読み込み</button>
          </div>
        )}
        {/* 回線が切れている。画面の殻は出るが、台帳は読めない・書けない。 */}
        {!pwa.online && (
          <div className="alert" style={{ marginBottom: 12 }}>
            オフラインです。回線がつながるまで、台帳の読み書きはできません（表示は切れる前のものです）。
          </div>
        )}
        {/* 本番 DB につなぐはずが届いていない。自動では切り替えない（経路の一時断でも起きる）ので、人に知らせる。 */}
        {me?.site?.db?.target === "primary" && me.site.db.reachable === false && (
          <div className="alert" style={{ marginBottom: 12 }}>
            本番 DB に届きません。登録・変更はいまはできません。しばらく待っても戻らなければ、管理者が手元の写しへ切り替えます
            （<span className="code">ops failover</span>。docs/v3-local-app-cloud-db.md）。
          </div>
        )}
        {/* 手元の写しで動いている。書いた分は復旧後に本番へ戻す。本番に届くようになったら戻しを促す。 */}
        {me?.site?.db?.target === "standby" && (
          <div className={`note ${me.site.db.primaryReachable ? "ok" : "warn"}`} style={{ marginBottom: 12 }}>
            手元の写し（ローカル DB）で動いています。ここで書いた分は、復旧後に本番へ戻します（文書番号は 9000 番台）。
            {me.site.db.primaryReachable
              ? <> 本番 DB に届くようになりました。管理者は <span className="code">ops failback</span> で戻せます。</>
              : me.site.dataAsOf ? ` データは ${me.site.dataAsOf} 時点の写しです。` : ""}
          </div>
        )}
        {/* 押してから断られると、書いた内容が消える。先に知らせる。 */}
        {me?.readOnly && (
          <div className="note warn" style={{ marginBottom: 12 }}>
            読み取り専用で動いています。登録・変更・送信はできません。
            {me.site?.dataAsOf ? `データは ${me.site.dataAsOf} 時点の写しです。` : ""}
          </div>
        )}
        {/* ほかの画面へ飛んだあとの戻る道。ブラウザの「戻る」と同じ場所へ戻る（一覧の検索・絞り込みは覚えている）。 */}
        {canGoBack && (
          <div className="app-back">
            <button className="btn btn-sm" onClick={() => window.history.back()} title="ひとつ前に開いていた画面へ戻る（ブラウザの「戻る」と同じ）">← 前の画面へ戻る</button>
          </div>
        )}
        {/* メニューの項目が画面を 2 つ以上束ねているときは、その切り替え（docs/navigation.md）。 */}
        {hubNow && hubTabs.length > 1 && (
          <div className="tabs hub-tabs" role="tablist" aria-label={hubNow.label}>
            {hubTabs.map((t, i) => (
              <Fragment key={`${t.to.view}:${t.to.sub ?? ""}`}>
                {t.group && t.group !== hubTabs[i - 1]?.group && <span className="hub-tab-group" aria-hidden="true">{t.group}</span>}
                <button role="tab" aria-selected={tabNow === t} onClick={() => go(t.to)}>{t.label}</button>
              </Fragment>
            ))}
          </div>
        )}
        {taskCtx && (
          <div className="note" style={{ marginBottom: 12, display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
            <span>
              <b>軽微な案件 {taskCtx.requestNo ?? `#${taskCtx.requestId}`}</b>「{taskCtx.title}」の作業中です。
              ここで作った文書はその作業に自動で繋がります。
            </span>
            <button className="btn btn-sm" onClick={() => { const id = taskCtx.taskId; setTaskCtx(null); openTask(id); }}>案件台帳に戻る</button>
            <button className="linky" onClick={() => setTaskCtx(null)}>繋がずに作る</button>
          </div>
        )}
        {view === "home" && (
          <DeskHome
            homeRole={me?.user?.role}
            onNavigate={(to) => {
              // All shortcuts use the same navigation/reset path as the left rail.
              setLastHub(activeHub(to.view, to.sub, null)?.key ?? null);
              go(to);
            }}
            onOpenItem={openTodayItem}
            onOpen={openEntity}
            onOpenCondition={openCondition}
            onOpenDocument={openDocumentAt}
            onOpenDraft={(id) => openDocumentAt(id, null, null, true)}
            onCompose={(conditionIds, eventIds, matterId, templateKey) => startCompose(conditionIds, eventIds, matterId, templateKey)}
            onOpenDeals={(conditionId) => openCondition(conditionId)}
            onShowBoard={() => setShowBoard(true)} />
        )}
        {view === "desk" && (
          <DeskHome mode="desk"
            onOpenItem={openTodayItem}
            onOpen={openEntity}
            onOpenCondition={openCondition}
            onOpenDocument={openDocumentAt}
            onOpenDraft={(id) => openDocumentAt(id, null, null, true)}
            onCompose={(conditionIds, eventIds, matterId, templateKey) => startCompose(conditionIds, eventIds, matterId, templateKey)}
            onOpenDeals={(conditionId) => openCondition(conditionId)} />
        )}
        {view === "home" && showBoard && (
          <HomeWorkspace intakeCount={intakeCount} dailyCount={dailyCount} onGo={(v, tab) => {
            setOpsTab(tab);
            // ホームから開くのは全社ぶん（札の件数と画面の件数を合わせる）。
            if (v === "drift") setDriftMatter(null);
            // 軽微な作業の残り：案件台帳を軽微な案件で絞って開く（旧 デイリータスク）。
            if (v === "light") { setFocus(null); setLedgerScale("light"); setView("matters"); return; }
            setLedgerScale(null);
            setView(v);
          }} onGoTo={(go) => {
            // 盤面の札：駅の画面へ。運用のタブ・支払文書の札・整理する の切り替えも渡す。
            if (!VIEWS.current.has(go.view)) return;
            setFocus(null); setConditionId(undefined); setTaskCtx(null); setDocFlow(null);
            setOpsTab(go.tab as OpsTab | undefined);
            setPayTile((go.tile as PayDocTile | undefined) ?? null);
            if (go.view === "agreement-map") { setMapMode(go.mode === "tidy" ? "tidy" : "map"); setMapParty(undefined); }
            if (go.view === "drift") setDriftMatter(null);
            setView(go.view as View);
          }} />
        )}
        {view === "intake" && (
          <IntakeWorkspace key={`i${focusFor("intake") ?? 0}`} initialId={focusFor("intake")}
            onOpenMatter={(id) => openEntity("matter", id)}
            onOpenTask={openTask}
            onCountsChange={(c) => setIntakeCount(c.new + c.updated)} onSelectId={pickFor("intake")} />
        )}
        {view === "orders" && (
          <OrdersWorkspace key={focus?.view === "orders" ? `o${focus.id}` : "o"} onOpenDocument={(id) => openDocumentAt(id)} onOpenCondition={openConditionFromOrder} onIssueRound={issueRound}
            // 台帳から基本契約書を作る（業務委託基本契約書の下書き。文書の画面の上の帯から台帳へ戻れる）。
            onComposeMaster={({ order, counterpartyId, matterId }) => startCompose([], [], matterId, "service_master", null, null, null, {
              title: `発注台帳 ${order.orderNo}`, steps: ["発注台帳", "基本契約書を作る", "送る"], step: 1,
              back: { label: `発注台帳 ${order.orderNo}`, go: () => backToOrder(order) }
            }, counterpartyId)}
            onComposeDocument={(conditionIds, eventIds, templateKey) => startCompose(conditionIds, eventIds, null, templateKey)}
            // 台帳から元の作業へ戻る（案件・デイリータスク・作品台帳）。
            onOpenMatter={(id) => openEntity("matter", id)} onOpenWork={(id) => openEntity("work", id)}
            onOpenTask={openTask}
            initialId={focus?.view === "orders" ? focus.id : null} />
        )}
        {view === "deals" && (
          <DealsWorkspace onOpenCondition={openCondition} onOpenDocument={openDocumentAt}
            onOpenMatter={(id) => openEntity("matter", id)}
            // 決済文書は作業テーブルで作る（この回の実績を渡す）。決定したら取引管理へ戻れる。
            onIssueDocument={issueRound}
            // 選んだ実績（複数の条件）で 1 通。相手先 × 検収書／役務提供完了通知書 ごと。
            onComposeDocument={(conditionIds, eventIds, templateKey) => startCompose(conditionIds, eventIds, null, templateKey)} />
        )}
        {view === "paydocs" && (
          <PayDocsWorkspace key={`pd${payTile ?? ""}${payPane ?? ""}${payOrder ? `${payOrder.kind}${payOrder.id}` : ""}`} initialTile={payTile} initialPane={payPane} initialSource={payOrder} onOpenCondition={openCondition} onOpenDocument={openDocumentAt}
            onOpenDraft={(id) => openDocumentAt(id, null, null, true)}
            onIssueRound={issueRound}
            onComposeEvents={(conditionIds, eventIds, templateKey) => startCompose(conditionIds, eventIds, null, templateKey)}
            onOpenClosing={() => setView("closing")}
            author={payAuthor} onOpenAuthor={openAuthor}
            onLedgerCompose={(ids, events, key, back, revise) => startCompose(ids, events, null, key, back, revise ?? null)}
            onOpenRequest={(id) => { setFocus({ view: "intake", id }); setView("intake"); }} />
        )}
        {view === "workbench" && (
          <WorkbenchWorkspace state={workbench} onState={setWorkbench} canWrite={me?.user?.role === "admin" || me?.user?.role === "legal"}
            onOpenDeals={() => { setFocus(null); setView("paydocs"); }}
            onCompose={(unit, a) => startCompose(a.conditionIds, a.eventIds, a.matterId, a.templateKey || null, null, null, a.requestId,
                                                 workbenchFlow(unit.key, unit.label), a.partyId)}
            // 訂正版・下敷きの下書きは、文書の画面を「直す」状態で開く。決定したらこの単位を済みにする。
            onOpenDraft={(unit, id) => openDocumentAt(id, null, workbenchFlow(unit.key, unit.label), true)}
            onOpenDocument={(id) => openDocumentAt(id, null, workbench
              ? { title: "作業テーブル", steps: WORKBENCH_STEPS, step: 2, back: { label: "作業テーブル", go: () => { setFocus(null); setView("workbench"); } } }
              : null)}
            onOpenTask={openTask}
            onOpenMatter={(id) => openEntity("matter", id)}
            onOpenCondition={openCondition} />
        )}
        {view === "matters" && classicMatter !== null && (
          <div className="note" style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <button className="btn btn-sm" onClick={() => { setFocus({ view: "matters", id: classicMatter }); setClassicMatter(null); }}>← 案件台帳へ戻る</button>
            <span className="faint">案件の詳しい画面です（条件・実績・支払・統合・Drive）</span>
          </div>
        )}
        {view === "matters" && classicMatter !== null && (
          <MattersWorkspace key={`m${classicMatter}`}
            onOpenCondition={openCondition} initialId={classicMatter}
            onOpen={openEntity} onCompose={startCompose} onOpenDocument={openDocumentAt}
            onBulkOrders={startBulkOrders}
            onSettledImport={startSettledImport}
            onRegisterAgreement={startAgreement}
            // 案件の「作業テーブルで文書を作る」。取引の型は作業テーブルが案件の種類と条件から推す。
            onOpenTrade={(m) => startWorkbench({ kind: "matter", matterId: m.id })}
            onIssueRound={issueRound}
            onOpenOrder={(id) => { setConditionId(undefined); setFocus({ view: "orders", id }); setView("orders"); }}
            onFixDrift={(matterId) => { setDriftMatter(matterId); setView("drift"); }} />
        )}
        {view === "matters" && classicMatter === null && (
          <MatterLedger key={`l${focusFor("matters") ?? 0}${ledgerScale ?? ""}`} initialId={focusFor("matters")}
            onSelectId={pickFor("matters")}
            onOpenWork={(id) => openEntity("work", id)}
            onOpenOrder={(id) => { setConditionId(undefined); setFocus({ view: "orders", id }); setView("orders"); }}
            onOpenPayment={(id) => { setConditionId(undefined); setFocus(id ? { view: "money", id } : null); setView("money"); }}
            onOpenDocument={(id) => openDocumentAt(id)}
            onCompose={(matterId) => startWorkbench({ kind: "matter", matterId })}
            onOpenClassic={(id) => setClassicMatter(id)}
            initialScale={ledgerScale}
            onOpenRequest={(id) => { setFocus({ view: "intake", id }); setView("intake"); }}
            onOpenLedger={(workId, partyId) => openAuthor({ partyId, workId })}
            // 軽微な案件の作業から作業テーブルへ（その作業の文脈で開く。作った文書は依頼に繋がる）。
            onGo={(ctx) => {
              setTaskCtx(ctx); setConditionId(undefined);
              startWorkbench({ kind: "task", taskId: ctx.taskId, requestId: ctx.requestId });
            }} />
        )}
        {view === "conditions" && orderReturn && (
          <div className="note" style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <button className="btn btn-sm" onClick={() => backToOrder(orderReturn)}>← 発注台帳 {orderReturn.orderNo} へ戻る</button>
            <span className="faint">発注台帳の明細から開いた条件明細です。直したら台帳に戻って「いま発行すると」を確かめてください</span>
          </div>
        )}
        {view === "conditions" && (
          <ConditionsWorkspace key={`${conditionId ?? 0}-${conditionSchedule ?? 0}`} onOpenImport={openImport}
                               initialId={conditionId} initialSchedule={conditionSchedule}
                               onCompose={startCompose} onOpen={openEntity}
                               onOpenDocument={openDocumentAt}
                               onIssueRound={issueRound}
                               // 条件を登録したら、その条件で文書を作る画面へ進む（戻る先はその条件）。
                               onCreated={({ conditionIds, templateKey }) =>
                                 startCompose(conditionIds, [], null, templateKey, null, null, null, conditionFlow(conditionIds[0]))}
                               onSelectId={pickFor("conditions")} />
        )}
        {view === "rights-overview" && (
          <section className="workspace">
            <header className="workspace-head"><h1>権利処理マッピング</h1></header>
            <RightsMatrixOverview onOpenWork={openWorkMatrix} onOpenFlow={openWorkRights} />
          </section>
        )}
        {view === "works" && (
          <WorksWorkspace key={`w${focusFor("works") ?? 0}`} onOpenImport={openImport}
            onOpenCheck={() => { setLastHub("audit"); go({ view: "condition-check" }); }}
            onOpenCondition={openCondition} initialId={focusFor("works")}
            onOpenDocument={openDocumentAt}
            onOpen={openEntity} onCompose={startCompose}
            payDocs={{ onIssueRound: issueRound, onOpenDraft: (id) => openDocumentAt(id, null, null, true), onOpenAuthor: openAuthor }}
            onSelectId={pickFor("works")} />
        )}
        {view === "parties" && (
          <PartiesWorkspace key={`p${focusFor("parties") ?? 0}`} initialId={focusFor("parties")}
            onOpen={openEntity} onSelectId={pickFor("parties")} onRegisterAgreement={startAgreement} onComposeParty={partyId=>startWorkbench({kind:"party",partyId})}
            canWrite={me?.user?.role === "admin" || me?.user?.role === "legal"} />
        )}
        {view === "documents" && (
          <DocumentsWorkspace
            key={compose ? `c${compose.bulk ? "bulk" : ""}${compose.settled ? "settled" : ""}${compose.matterId ?? ""}${compose.conditionIds.join("-")}r${compose.supersedesId ?? ""}p${compose.partyId ?? ""}a${compose.agreementId ?? ""}e${compose.eventIds.join(".")}q${compose.requestId??""}t${compose.templateKey??""}`
                          : openDocument ? `d${openDocument.id}` : "docs"}
            start={compose ?? undefined} openDocumentId={openDocument?.id}
            openNonce={openDocument?.nonce} openAsDraft={openDocument?.edit} openStep={docStep}
            onSelectDocument={(id) => { setDocStep(null); setOpenDocument((prev) => (prev?.id === id ? prev : { id, nonce: (prev?.nonce ?? 0) + 1 })); }}
            onBack={docBack ? { label: docBack.label, go: () => goBack(docBack) } : undefined}
            flow={docFlow}
            // 新しく作るのは作業テーブルで（相手先を選んで始める）。一括も作業テーブルの一括モードで。
            onOpenWorkbench={(mode, reviseDocumentId) => { if (mode) startWorkbench({ kind: "bulk", mode, reviseDocumentId: reviseDocumentId ?? null }); else { setWorkbench(null); setFocus(null); setView("workbench"); } }}
            // 訂正版・下敷きは作業テーブルの①で決める（文書の画面はそこへ送るだけ）。
            onOpenWorkbenchFor={(documentId, mode) => startWorkbench({ kind: "document", documentId, mode })}
            // 発注書から検収書：支払文書の「発注書から検収書」を、この発注書を選んだ状態で開く。
            onSettleFromOrder={(documentId) => settleFrom({ kind: "order", id: documentId })}
            onOpenOrderLedger={(conditionIds,matterId)=>openOrderLedgerFor(conditionIds,matterId,null)}
            onOpen={openEntity} />
        )}
        {view === "agreements" && (
          <AgreementsWorkspace key={`a${focusFor("agreements") ?? 0}-${agreementPreset?.nonce ?? 0}`}
            initialId={focusFor("agreements")} onOpen={openEntity}
            canWrite={me?.user?.role === "admin" || me?.user?.role === "legal"}
            createPreset={agreementPreset
              ? { partyId: agreementPreset.partyId, partyName: agreementPreset.partyName } : null}
            // 契約の画面で条件明細を登録したら、その条件で文書を作る画面へ進む（戻る先はその契約）。
            onCompose={(conditionIds, agreement, templateKey) =>
              startCompose(conditionIds, [], null, templateKey, null, null, null, agreementFlow(agreement))}
            // 巻き直した新契約の契約書をひな形で作る（条件は載せない。相手先と契約を入れた状態で開く）。
            onComposeContract={(agreement, partyId, templateKey) =>
              startCompose([], [], null, templateKey, null, null, null, agreementFlow(agreement), partyId, agreement.id)}
            onSelectId={pickFor("agreements")} />
        )}
        {view === "agreement-map" && (
          <AgreementMapWorkspace key={`am${focusFor("agreement-map") ?? mapParty ?? 0}`} onOpenImport={openImport}
            initialPartyId={focusFor("agreement-map") ?? mapParty} onOpen={openEntity}
            onCompose={(conditionIds) => startCompose(conditionIds, [], null, null)}
            // 条件から条件書を作る：作った下書きを文書の画面で、直す状態で開く。
            onOpenDocument={(id) => openDocumentAt(id, null, null, true)}
            onRegisterAgreement={startAgreement}
            initialMode={mapMode} onModeChange={setMapMode} onPartyChange={setMapParty} />
        )}
        {view === "closing" && (
          <ClosingWorkspace canWrite={me?.user?.role === "admin" || me?.user?.role === "legal"} onOpenCondition={openCondition} onOpenDocument={openDocumentAt}
            onRecord={(conditionId, scheduleId) => openCondition(conditionId, scheduleId)} />
        )}
        {view === "ringi" && (
          <RingiWorkspace key={`r${focusFor("ringi") ?? 0}`} initialId={focusFor("ringi")}
                          onOpen={(kind, id) => openEntity(kind, id)} onSelectId={pickFor("ringi")} />
        )}
        {view === "rpt" && <RptWorkspace />}
        {view === "money" && <MoneyWorkspace isAdmin={isAdmin} canWrite={me?.user?.role === "admin" || me?.user?.role === "legal"} initialId={focusFor("money")} onOpenCondition={openCondition} onOpenDocument={openDocumentAt} />}
        {view === "drift" && (
          <DriftWorkspace key={`dr${driftMatter ?? 0}`} initialMatterId={driftMatter}
            onOpenDocument={openDocumentAt} onOpenDraft={(id)=>openDocumentAt(id,null,null,true)} onOpenCondition={openCondition}
            onOpenMatter={(id) => openEntity("matter", id)} />
        )}
        {view === "flows" && <FlowMonitorWorkspace onOpenCondition={openCondition} onOpenWork={id=>openEntity("work",id)} onOpenPayment={id=>openAuditTarget("payment",id)} tab={flowMonitorTab} onTabChange={setFlowMonitorTab} />}
        {view === "condition-check" && <ConditionCheck canWrite={auditWritable} onOpenCondition={openCondition} onOpenWork={(id) => openEntity("work", id)} onOpenDocument={(id) => openDocumentAt(id)} />}
        {view === "ops" && opsTab==="overview" && <AuditOverview onGo={go} canReport={canReport}/>}
        {view === "ops" && opsTab!=="overview" && <OpsWorkspace key={`${opsTab ?? "quality"}:${importPreset?.kind ?? ""}:${importPreset?.mode ?? ""}`}
                                         initialTab={opsTab} onTabChange={setOpsTab} importPreset={importPreset}
                                         canWrite={auditWritable} canReport={canReport} isAdmin={isAdmin} onOpenTarget={openAuditTarget}
                                         onOpenDocument={(id) => openDocumentAt(id)} onOpenDraft={(id) => openDocumentAt(id, null, null, true)}
                                         onCompose={(conditionIds, eventIds, matterId, templateKey) => startCompose(conditionIds, eventIds, matterId, templateKey)}
            onRemakeStatement={mapLinks.remakeStatement}
                                         embedded={hubNow ? { title: tabNow?.label ?? hubNow.label, hint: tabNow?.hint ?? hubNow.hint ?? null } : undefined} />}
      </main>
      {docPopup && (
        <DocPopup handle={{ close: closeDocPopup, guard: docPopupGuard }}>
          <DocumentsWorkspace key={`pop${docPopup.id}`}
            openDocumentId={docPopup.id} openNonce={docPopup.nonce} openAsDraft={docPopup.edit}
            popup={{ close: closeDocPopup, guard: docPopupGuard }}
            flow={docPopup.flow ? { ...docPopup.flow, back: { label: docPopup.flow.back.label, go: leavePopup(docPopup.flow.back.go) } } : null}
            onOpenWorkbench={leavePopup((mode?: "orders" | "judge" | "settled", reviseDocumentId?: number) => {
              if (mode) startWorkbench({ kind: "bulk", mode, reviseDocumentId: reviseDocumentId ?? null });
              else { setWorkbench(null); setFocus(null); setView("workbench"); }
            })}
            onOpenWorkbenchFor={leavePopup((documentId: number, mode: "revise" | "derive") => startWorkbench({ kind: "document", documentId, mode }))}
            onSettleFromOrder={leavePopup((documentId: number) => settleFrom({ kind: "order", id: documentId }))}
            // 文書から別の文書へは、この窓のまま開き直す。ほかの相手（条件・作品・契約…）へは閉じてから進む。
            onOpen={(kind, id) => {
              if (kind === "document") { setDocPopup((prev) => ({ id, nonce: (prev?.nonce ?? 0) + 1, edit: false, flow: null })); return; }
              closeDocPopup(); openEntity(kind, id);
            }} />
        </DocPopup>
      )}
    </div>
    </MapLinksContext.Provider>
    </ReadOnlyContext.Provider>
  );
}
