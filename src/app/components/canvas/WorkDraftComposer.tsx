"use client";

import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import type { WorkspaceItem } from "@/lib/data/contracts";
import {
  byteLength, readPanelDraft, savePanelDraft, workHash, workList, workRequest, WorkRequestError,
  type PanelDraft, type WorkBinding, type WorkExcerpt, type WorkRun,
} from "@/lib/work/client";
import {
  draftDetail, draftInBoard, draftKey, draftPath, draftPending, draftRequest, matchesDraftCard,
  type AttachReply, type DraftScope,
} from "@/lib/work/draftClient";
import { checkChoices, directory, noMemory, type MemoryChoice } from "@/lib/work/memoryClient";
import { canReview, reviewDetail, reviewList } from "@/lib/work/reviewClient";
import { WorkMemoryCandidate, WorkMemoryInput, WorkMemoryPanel } from "./WorkMemory";
import { WorkMemoryAgents } from "./WorkMemoryAgents";
import { WorkWatch } from "./WorkWatch";
import { useWorkWatch } from "./WorkWatchAccess";
import type { WatchFeatures } from "@/lib/work/watchClient";
import { WorkReview, WorkReviewResult } from "./WorkReview";
import { DraftSources } from "./WorkDraftComposerSources";
import { UiIcon } from "../UiIcon";
import styles from "./WorkDraftComposer.module.css";

interface Props extends DraftScope {
  version: number;
  initialRunId?: string;
  pushEndpoint?: string | null;
  onBoard: (item: WorkspaceItem) => Promise<boolean>;
  onOpenCard: (id: string) => void;
}

type Operation = (signal: AbortSignal) => Promise<void>;
type View = "request" | "jobs" | "memory" | "agents" | "watch" | undefined;
const titles = { request: "새 초안 요청", jobs: "초안 작업함", memory: "업무 기억", agents: "담당 설정", watch: "자료 변경 알림" };
const labels: Record<string, string> = {
  queued: "대기 중", claimed: "준비 중", running: "작성 중", unknown: "전달 여부 미확인",
  cancelled: "취소됨", failed: "작성 실패", discarded: "결과 폐기", succeeded: "작성 완료",
  pending: "연결 대기", attached: "문서 연결 완료", needs_review: "연결 확인 필요", expired: "본문 만료", revoked: "접근 종료",
  stale: "자료 변경",
};
const reasons: Record<string, string> = {
  SOURCE_CHANGED: "참고 자료가 바뀌었습니다. 이 초안은 이전 버전의 자료로 작성했습니다.",
  BOARD_TOO_LARGE: "보드 크기 한도를 초과했습니다. 문서를 정리한 뒤 다시 연결해 주세요.",
  WRITE_FAILED: "보드에 저장하지 못했습니다. 동기화를 확인하고 다시 연결해 주세요.",
  REVISION_CHANGED: "다른 곳에서 보드를 변경했습니다. 최신 상태를 확인해 주세요.",
  DOCUMENT_CHANGED: "문서가 변경되었습니다. 현재 보드와 비교해 주세요.",
  CARD_EXISTS: "같은 카드나 문서가 이미 있습니다. 기존 항목을 확인해 주세요.",
  ASSIGNMENT_CHANGED: "자료 배정이 바뀌었습니다.", USER_CANCELLED: "사용자가 중단했습니다.",
  PROVIDER_BUSY: "Kanana가 다른 요청을 처리 중입니다.", PROVIDER_UNAVAILABLE: "Kanana 연결을 확인해 주세요.",
};

export function WorkDraftComposer(props: Props) {
  return <Composer key={draftKey(props)} {...props} />;
}

function Composer(props: Props) {
  const { owner, taskId, boardItemId, version, initialRunId, pushEndpoint, onBoard, onOpenCard } = props;
  const key = draftKey(props);
  const guest = !owner || owner === "guest";
  const popup = useRef<HTMLDialogElement>(null);
  const composing = useRef(false);
  const action = useRef<{ controller: AbortController; mode: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [view, setView] = useState<View>(initialRunId ? "jobs" : undefined);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [storageError, setStorageError] = useState(false);
  const saved = useRef<PanelDraft>({ prompt: "" });
  const [draft, setDraft] = useState<PanelDraft>({ prompt: "" });
  const [agent, setAgent] = useState<WorkBinding>();
  const [memory, setMemory] = useState<MemoryChoice>(noMemory);
  const [enabled, setEnabled] = useState(false);
  const [hasMemories, setHasMemories] = useState(false);
  const [watchFlags, setWatchFlags] = useState<WatchFeatures>();
  const watches = useWorkWatch(props, watchFlags, view === "watch");
  const [featureNotice, setFeatureNotice] = useState("");
  const [excerpts, setExcerpts] = useState<WorkExcerpt[]>([]);
  const [editingSources, setEditingSources] = useState(false);
  const [approved, setApproved] = useState<number>();
  const [notify, setNotify] = useState(false);
  const [runs, setRuns] = useState<WorkRun[]>([]);
  const [detail, setDetail] = useState<WorkRun>();
  const [openable, setOpenable] = useState<string>();
  const synchronized = useRef(0);
  const unread = watches.count + runs.filter(row => row.output && !row.output.readAt && ["attached", "needs_review", "pending"].includes(row.output.state)).length;
  const working = runs.filter(draftPending).length;
  const requestBytes = byteLength(draft.prompt);
  const valid = !guest && version > 0 && !!draft.prompt.trim() && requestBytes <= 2000;
  const canDraft = agent?.available && (!agent.permissions || agent.permissions.includes("draft"));
  const ready = !busy && valid && approved === version && canDraft && !editingSources;

  function save(patch: Partial<PanelDraft>) {
    saved.current = { ...saved.current, ...patch };
    setDraft(saved.current);
    try { savePanelDraft(key, saved.current); setStorageError(false); }
    catch { setStorageError(true); }
  }

  function resetReview() {
    setMemory(noMemory);
    setApproved(undefined);
    setNotify(false);
    setEditingSources(false);
    setExcerpts([]);
  }

  function close() {
    if (composing.current) { return; }
    const pending = action.current;
    if (pending?.mode === "view") { pending.controller.abort(); }
    setView(undefined); setDetail(undefined); setOpenable(undefined); setAgent(undefined);
    resetReview();
  }

  async function perform(operation: Operation, mode: "view" | "submit" | "poll" | "update" = "view") {
    if (guest || composing.current) { return; }
    if (action.current) {
      if (mode === "poll" || action.current.mode !== "poll") { return; }
      action.current.controller.abort();
    }
    const controller = new AbortController();
    action.current = { controller, mode };
    if (mode !== "poll") { setBusy(true); setError(""); setMessage(""); }
    try {
      await operation(controller.signal);
    } catch (problem) {
      if (controller.signal.aborted) { return; }
      if (problem instanceof WorkRequestError && [401, 403, 404, 409, 410].includes(problem.status)) {
        resetReview(); setDetail(undefined); setOpenable(undefined);
        if (mode === "submit") { save({ pending: undefined }); }
        if ([401, 403, 404].includes(problem.status)) { setAgent(undefined); setRuns([]); }
      }
      setError(problem instanceof Error ? problem.message : "네트워크 연결과 작업 상태를 확인해 주세요.");
    } finally {
      if (action.current?.controller === controller) { action.current = null; setBusy(false); }
    }
  }

  async function receive(board: WorkspaceItem | undefined, link: NonNullable<WorkRun["output"]> | AttachReply, signal: AbortSignal) {
    if (!board || !matchesDraftCard(board, props, link)) {
      setMessage("원래 문서와 카드의 연결을 확인할 수 없습니다. 삭제되거나 보관한 카드는 다시 만들지 않습니다.");
      return false;
    }
    if (board.version > Math.max(version, synchronized.current)) {
      const merged = await onBoard(board);
      signal.throwIfAborted();
      if (!merged) { setMessage("저장하지 않은 변경이 있습니다. 최신 보드와 비교해 주세요."); return false; }
      synchronized.current = board.version;
    }
    return true;
  }

  function features(state: WatchFeatures & { memoryEnabled?: boolean; hasMemories?: boolean }) {
    setWatchFlags({ watchEnabled: state.watchEnabled, hasWatches: state.hasWatches });
    if (view === "watch" && !state.watchEnabled && !state.hasWatches) { setView("jobs"); }
    setEnabled(Boolean(state.memoryEnabled));
    setHasMemories(Boolean(state.hasMemories));
    setFeatureNotice("");
  }

  async function refresh(signal: AbortSignal, reload = false) {
    const rows = (await workList<WorkRun>(owner, "/api/work-runs", { taskId, boardItemId, operation: "create_document" }, signal))
      .filter(row => draftInBoard(row, props));
    signal.throwIfAborted();
    if (reload) {
      try {
        const current = await directory(props, signal);
        features(current);
      } catch (error) {
        signal.throwIfAborted();
        if (error instanceof WorkRequestError && [401, 403].includes(error.status)) { throw error; }
        features({});
        setFeatureNotice("담당과 업무 기억을 확인할 수 없습니다. 작업 상태를 새로고침하세요.");
      }
    }
    rows.push(...await reviewList(props, signal));
    rows.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
    signal.throwIfAborted();
    setRuns(rows);
    setDetail(prev => prev && rows.some(row => row.runId === prev.runId && row.output?.revision === prev.output?.revision &&
      row.output?.state === prev.output?.state) ? prev : undefined);
    const { pending, prompt } = saved.current;
    const accepted = pending && rows.find(row => row.requestId === pending.requestId);
    if (pending && accepted) {
      const same = await workHash(prompt) === pending.promptHash;
      signal.throwIfAborted();
      save({ pending: undefined, ...(same && saved.current.prompt === prompt ? { prompt: "" } : {}) });
      setMessage("이전 초안 요청의 접수를 확인했습니다.");
      resetReview();
    }
    const latest = rows.reduce<WorkRun | undefined>((best, row) => row.output?.state === "attached" &&
      (row.output.boardVersion ?? 0) > (best?.output?.boardVersion ?? Math.max(version, synchronized.current)) ? row : best, undefined);
    if (latest) {
      const fresh = await draftDetail(props, latest.runId, signal);
      if (fresh.output?.state === "attached") { await receive(fresh.board, fresh.output, signal); }
    }
    return accepted;
  }

  const initialize = useEffectEvent(() => {
    if (guest) { return; }
    try { saved.current = readPanelDraft(key); setDraft(saved.current); }
    catch { setStorageError(true); }
    void perform(async signal => { await refresh(signal, true); }, "poll");
  });
  const resume = useEffectEvent(() => {
    if (!document.hidden && !guest) { void perform(async signal => { await refresh(signal, true); }, "poll"); }
  });
  const poll = useEffectEvent(() => {
    if (!document.hidden && !guest) { void perform(async signal => { await refresh(signal); }, "poll"); }
  });
  useEffect(() => {
    initialize();
    window.addEventListener("online", resume);
    document.addEventListener("visibilitychange", resume);
    return () => {
      window.removeEventListener("online", resume);
      document.removeEventListener("visibilitychange", resume);
      action.current?.controller.abort();
      action.current = null;
    };
  }, []);
  useEffect(() => {
    if (!working) { return; }
    const timer = window.setInterval(poll, 2400);
    return () => window.clearInterval(timer);
  }, [working]);
  useLayoutEffect(() => () => {
    const current = action.current;
    if (current?.mode === "submit") { current.controller.abort(); }
  }, [version]);
  const shown = Boolean(view);
  useLayoutEffect(() => {
    if (!shown) { return; }
    const element = popup.current!;
    const viewport = element.ownerDocument.defaultView?.visualViewport;
    function fit() {
      if (viewport) {
        element.style.setProperty("--visible-height", viewport.height + "px");
        element.style.setProperty("--visible-top", viewport.offsetTop + "px");
      }
    }
    fit();
    element.showModal();
    viewport?.addEventListener("resize", fit);
    viewport?.addEventListener("scroll", fit);
    return () => {
      viewport?.removeEventListener("resize", fit);
      viewport?.removeEventListener("scroll", fit);
      element.close();
    };
  }, [shown]);

  function showRequest() {
    if (composing.current || guest || busy) { return; }
    setView("request"); setDetail(undefined); setAgent(undefined); resetReview();
    void perform(async signal => {
      const result = await workRequest<WorkBinding>(owner, "/api/work-agents/default-binding",
        { method: "POST", body: { taskId, boardItemId }, signal });
      signal.throwIfAborted();
      setAgent(result); features(result);
    });
  }

  function showJobs() {
    if (composing.current || guest || busy) { return; }
    setView("jobs"); setDetail(undefined); resetReview();
    void perform(async signal => { await refresh(signal, true); });
  }

  async function submit(signal: AbortSignal) {
    if (!ready || !agent) { return; }
    if (saved.current.pending && await refresh(signal)) { setView(current => current ? "jobs" : undefined); return; }
    await checkChoices(props, agent, memory, signal);
    const request = await draftRequest(props, version, agent, excerpts, draft, notify && pushEndpoint || undefined, memory);
    signal.throwIfAborted();
    save({ pending: request.identity });
    const { inputGrantId } = await workRequest<{ inputGrantId: string }>(owner, "/api/work-input-grants",
      { method: "POST", body: request.grant, signal });
    signal.throwIfAborted();
    const response = await workRequest<{ runId: string }>(owner, "/api/work-runs",
      { method: "POST", body: request.submit(inputGrantId), signal });
    signal.throwIfAborted();
    if (!response.runId) { throw new Error("작업함에서 초안의 접수 상태를 먼저 확인해 주세요."); }
    save({ pending: undefined, prompt: "" });
    resetReview(); setView(current => current ? "jobs" : undefined);
    setMessage("초안 요청을 접수했습니다. 작업함에서 진행 상태를 확인하세요.");
    await refresh(signal);
  }

  async function showResult(row: WorkRun, signal: AbortSignal) {
    const { board, ...run } = row.operation === "review" ? await reviewDetail(props, row, signal) :
      await draftDetail(props, row.runId, signal);
    const output = run.output;
    if (!output || run.status !== "succeeded" || output.state === "revoked") {
      await refresh(signal);
      setMessage("결과를 열 수 없습니다. 작업 상태와 자료 권한을 확인하세요.");
      return;
    }
    const linked = output.kind === "document" && output.state === "attached" && await receive(board, output, signal);
    signal.throwIfAborted();
    setOpenable(linked ? output.cardId : undefined);
    setDetail(run);
  }

  async function attach(row: WorkRun, signal: AbortSignal) {
    const output = row.output;
    if (!draftInBoard(row, props) || output?.kind !== "document" || !["pending", "needs_review"].includes(output.state)) { return; }
    const reply = await workRequest<AttachReply>(owner, draftPath(row.runId) + "/attach", {
      method: "POST", body: { expectedStatus: output.state, outputRevision: output.revision }, signal,
    });
    signal.throwIfAborted();
    if (reply.runId !== row.runId) { throw new Error("원래 작업의 연결 상태를 다시 확인해 주세요."); }
    if (reply.attachment === "attached" && reply.board && await receive(reply.board, reply, signal)) {
      setMessage("저장한 초안을 원래 업무에 연결했습니다.");
    } else if (reply.attachment === "needs_review") {
      setMessage("자료 버전 또는 보드 상태를 확인해 주세요. 기존 초안은 작업함에 남겨 두었습니다.");
    }
    await refresh(signal);
    if (popup.current?.open) { await showResult(row, signal); }
  }

  async function cancel(row: WorkRun, signal: AbortSignal) {
    await workRequest(owner, draftPath(row.runId) + "/cancel", {
      method: "POST", body: { expectedRevision: row.revision, expectedStatus: row.status }, signal,
    });
    signal.throwIfAborted();
    await refresh(signal);
  }

  const markRead = useEffectEvent(async (row: WorkRun, signal: AbortSignal) => {
    if (!row.output || row.output.readAt) { return; }
    try {
      const data = await workRequest<{ readAt: string }>(owner, draftPath(row.runId) + "/read",
        { method: "POST", body: { outputRevision: row.output.revision }, signal });
      signal.throwIfAborted();
      setRuns(prev => prev.map(item => item.runId === row.runId && item.output && item.output.revision === row.output?.revision
        ? { ...item, output: { ...item.output, readAt: data.readAt } } : item));
    } catch (problem) {
      if (signal.aborted) { return; }
      if (problem instanceof WorkRequestError && [401, 403, 404, 409, 410].includes(problem.status)) { setDetail(undefined); }
      setError(problem instanceof Error ? problem.message : "읽음 상태를 저장하지 못했습니다.");
    }
  });
  useEffect(() => {
    if (!detail?.output?.body || !popup.current?.open) { return; }
    const output = detail.output;
    const content = popup.current.querySelector("[data-draft-body]");
    if (!content) { return; }
    const controller = new AbortController();
    const expiry = window.setTimeout(() => { setDetail(undefined); setMessage("결과 본문의 보관 기간이 지났습니다."); },
      Math.max(0, Date.parse(output.expiresAt) - Date.now()));
    let visible = false;
    function check() {
      if (detail && visible && !document.hidden) {
        observer.disconnect();
        document.removeEventListener("visibilitychange", check);
        void markRead(detail, controller.signal);
      }
    }
    const observer = new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; check(); });
    observer.observe(content);
    document.addEventListener("visibilitychange", check);
    return () => {
      window.clearTimeout(expiry); controller.abort(); observer.disconnect(); document.removeEventListener("visibilitychange", check);
    };
  }, [detail]);

  function prompt(value: string) { save({ prompt: value }); setApproved(undefined); }
  const output = detail?.output;
  function showSettings(next: "agents" | "memory" | "watch") {
    if (busy || composing.current || guest) { return; }
    setView(next); setDetail(undefined); resetReview();
    setError(""); setMessage("");
  }
  const summary = guest ? "로그인 후 초안 요청 가능" : version < 1 ? "보드를 동기화한 뒤 요청해 주세요." :
    draft.pending ? "접수 확인 필요" : unread ? `미확인 ${unread}건` : working ? `진행 중 ${working}건` : "";
  return <div className={styles.dock} data-work-drafts=""
    onCompositionStart={() => { composing.current = true; }} onCompositionEnd={() => { composing.current = false; }}>
    <div className={styles.ask}>
      <UiIcon name="spark" />
      <input type="text" placeholder={guest || version < 1 ? summary : "이 업무에 AI 작업 요청"} aria-label="이 업무에 AI 작업 요청"
        autoComplete="off" disabled={guest || busy} value={draft.prompt} onChange={event => prompt(event.target.value)}
        onKeyDown={event => {
          if (event.key === "Enter" && !event.repeat && !event.nativeEvent.isComposing && event.keyCode !== 229) {
            event.preventDefault(); showRequest();
          }
        }} />
      <button type="button" disabled={guest || busy} aria-label="새 초안 요청" title="새 초안 요청"
        className={draft.prompt.trim() ? styles.primary : ""} onClick={showRequest}>↑</button>
    </div>
    <button type="button" className={styles.inbox} aria-label={summary && !guest ? `작업함 · ${summary}` : "작업함"}
      title={summary || "이 업무의 작업함"} disabled={guest || busy} onClick={showJobs}>
      <UiIcon name="inbox" size={17} />작업함{(unread || working || draft.pending) &&
        <span aria-hidden="true">{unread || working || "!"}</span>}
    </button>
    {!view && (storageError || error || message) && <div role="status" className={styles.tip}>
      {storageError ? "요청문을 보관하지 못했습니다. 닫기 전에 복사해 주세요." : error || message}
      {!storageError && <button type="button" aria-label="안내 닫기" onClick={() => { setError(""); setMessage(""); }}><UiIcon name="close" size={15} /></button>}
    </div>}
    {view && <dialog ref={popup} className={styles.dialog} aria-label={titles[view]}
      onCancel={event => { event.preventDefault(); event.stopPropagation(); close(); }}
      onKeyDown={event => {
        event.stopPropagation();
        if (event.key !== "Escape") { return; }
        event.preventDefault();
        if (event.nativeEvent.isComposing || composing.current || event.keyCode === 229) { return; }
        if (detail) { setDetail(undefined); } else { close(); }
      }}>
      <header className={styles.heading}>
        <UiIcon name={view === "request" ? "spark" : "inbox"} />
        <h2>{titles[view]}</h2>
        {view === "jobs" && <button type="button" aria-label="작업 상태 새로고침" disabled={busy} onClick={showJobs}>
          <UiIcon name="refresh" size={16} /></button>}
        <button type="button" aria-label="초안 창 닫기" onClick={close}><UiIcon name="close" /></button>
      </header>
      {(enabled || hasMemories || watches.allowed) && <div className={styles.tabs} role="group" aria-label="바리스타 보기">
        <button type="button" disabled={busy} aria-pressed={view === "jobs"} onClick={showJobs}>작업</button>
        {(enabled || hasMemories) && <button type="button" disabled={busy}
          aria-pressed={view === "memory"} onClick={() => showSettings("memory")}>업무 기억</button>}
        {watches.allowed && <button type="button" disabled={busy} aria-pressed={view === "watch"} onClick={() => showSettings("watch")}>
          감시{watches.count > 0 && <span className={styles.badge} aria-label={`미확인 ${watches.count}건`}>{watches.count}</span>}</button>}
        {enabled && <button type="button" disabled={busy} aria-pressed={view === "agents"} onClick={() => showSettings("agents")}>담당 설정</button>}
      </div>}
      {featureNotice && <p role="status" className={styles.info}>{featureNotice}</p>}
      {error && <p role="alert" className={styles.warning}>{error}</p>}
      {storageError && <p role="alert" className={styles.warning}>요청문을 보관할 수 없습니다. 창을 닫기 전에 복사해 주세요.</p>}
      {message && <p role="status" className={styles.info}>{message}</p>}
      <div className={styles.content} aria-busy={busy}>
        {draft.pending && <section className={styles.card}>
          <strong>접수 확인 필요</strong><small>요청 번호 {draft.pending.requestId}</small>
          <button type="button" disabled={busy} onClick={() => void perform(async signal => {
            if (!await refresh(signal)) { setMessage("아직 접수된 작업이 없습니다. 요청문을 확인해 주세요."); }
          })}>접수 상태 확인</button>
        </section>}
        {view === "watch" ? <WorkWatch scope={props} access={watches} settings={() => showSettings("agents")}
          openDraft={row => {
            setView("jobs"); resetReview();
            void perform(signal => showResult(row, signal));
          }} /> : view === "memory" ? <WorkMemoryPanel scope={props} writerId={agent?.agentId} runs={runs} /> :
          view === "agents" ? <WorkMemoryAgents scope={props} onChanged={() => {
            resetReview(); setAgent(undefined);
            void perform(async signal => { await refresh(signal, true); });
          }} /> : view === "request" ? <>
          <label className={styles.field}>요청문
            <textarea aria-label="초안 요청문" value={draft.prompt} disabled={busy} rows={4} placeholder="작성할 문서와 포함할 내용을 알려 주세요."
              onChange={event => prompt(event.target.value)} />
          </label>
          <small>{requestBytes.toLocaleString()} / 2,000바이트{requestBytes > 2000 && " · 요청문을 줄여 주세요."}</small>
          {version < 1 && <p>{summary}</p>}
          {agent && canDraft ? <>
            <DraftSources scope={props} agent={agent} excerpts={excerpts} busy={busy} perform={perform}
              editing={editingSources} edit={next => { setEditingSources(next); setApproved(undefined); }}
              change={next => { setExcerpts(next); setApproved(undefined); }}
              assigned={next => { setAgent(next); resetReview(); }} />
            {enabled && agent.memoryEnabled && <WorkMemoryInput scope={props} agent={agent} runs={runs}
              value={memory} disabled={busy} change={choice => { setMemory(choice); setApproved(undefined); }} />}
            <div className={styles.explain}>
              <strong>Kanana에 보낼 내용</strong>
              <p>{memory.refs.length ? `요청문과 선택한 발췌 ${excerpts.length}건, 업무 기억 ${memory.refs.length}건을 보냅니다.` :
                excerpts.length ? `요청문과 미리 본 발췌 ${excerpts.length}건만 보냅니다.` : "입력한 요청문만 보냅니다."}</p>
              <p>완성된 초안은 이 업무의 새 문서 카드로 자동 연결됩니다. 연결할 수 없으면 작업함에 보관합니다.</p>
            </div>
            <label className={styles.check}>
              <input type="checkbox" checked={approved === version} disabled={busy || !valid || editingSources}
                onChange={event => setApproved(event.target.checked ? version : undefined)} />이번 요청에만 사용
            </label>
            {pushEndpoint && <label className={styles.check}>
              <input type="checkbox" checked={notify} disabled={busy} onChange={event => setNotify(event.target.checked)} />
              이 기기로 이번 요청의 완료 알림 받기
            </label>}
          </> : <p>{busy ? "작성 담당 확인 중…" : agent?.available ? "담당 설정에서 작성 권한을 배정하세요." : agent?.reason ?? "서버에서 업무 바리스타 연결과 권한을 확인해 주세요."}</p>}
        </> : detail && output ? <>
          <div className={styles.line}><strong>{output.kind === "review" ? "검토 결과" : output.state === "attached" && !openable ? "원래 카드 확인 필요" : labels[output.state] ?? "결과 확인"}</strong>
            <button type="button" onClick={() => setDetail(undefined)}>목록으로</button></div>
          {output.kind === "review" ? <WorkReviewResult run={detail} /> : output.body ? <div data-draft-body="" className={styles.body}>{output.body}</div> :
            <p>초안 본문을 열 수 없습니다. 보관 기간이나 자료 권한을 확인해 주세요.</p>}
          {output.reason && <p className={styles.explain}>{reasons[output.reason] ?? "보드 상태와 자료 버전을 확인해 주세요."}</p>}
          <small>생성 · {output.provider} · {detail.fallback ? "대체 처리" : "대체 처리 없음"}</small>
          {output.evidence.map(ref => <small key={ref.id}>참고 자료 {ref.id} · {ref.revision}판 · {ref.start + 1}–{ref.end}자</small>)}
          {detail.delivery?.decisions?.map(ref => <small key={ref.id}>참고한 결정 · {ref.id} · {ref.revision}판</small>)}
          {detail.delivery?.summary && <small>갈래 요약 · {detail.delivery.summary.id} · {detail.delivery.summary.revision}판</small>}
          {output.kind === "document" && openable && <button type="button" className={styles.primary} onClick={() => { close(); onOpenCard(openable); }}>문서 열기</button>}
          {output.kind === "document" && ["needs_review", "pending"].includes(output.state) && <>
            <small>다시 연결하면 저장된 초안을 사용합니다. 새로 작성하지 않습니다.</small>
            <button type="button" className={styles.primary} disabled={busy}
              onClick={() => void perform(signal => attach(detail, signal), "update")}>다시 연결</button>
          </>}
          {enabled && canReview(props, detail) && <>
            <WorkMemoryCandidate key={detail.runId} scope={props} run={detail} />
            <WorkReview key={detail.runId + ":review"} scope={props} parent={detail} version={version} busy={busy}
              perform={perform} accepted={async signal => {
                setDetail(undefined); setMessage("검토 요청을 접수했습니다. 작업함에서 의견을 확인하세요.");
                await refresh(signal, true);
              }} />
          </>}
        </> : <>
          {initialRunId && !busy && !runs.some(row => row.runId === initialRunId) && <p>이 업무에서 요청한 결과를 찾을 수 없습니다.</p>}
          {!runs.length && !busy && !initialRunId && <p>이 업무에 요청한 초안이 없습니다.</p>}
          {[...runs].sort((a, b) => Number(b.runId === initialRunId) - Number(a.runId === initialRunId)).map(row =>
            <article className={styles.card} key={row.runId} data-current={row.runId === initialRunId}>
              <div className={styles.line}>
                <strong>{row.operation === "review" ? "검토 · " + (row.status === "succeeded" && row.output?.state === "pending"
                  ? "의견 도착" : labels[row.output?.state ?? row.status] ?? "상태 확인") :
                  labels[row.output?.state ?? row.status] ?? "작업 상태 확인"}</strong>
                {row.output && !row.output.readAt && ["attached", "pending", "needs_review"].includes(row.output.state) &&
                  <span className={styles.badge}>미확인</span>}
                <small>{new Date(row.createdAt).toLocaleString("ko-KR")}</small>
              </div>
              {row.status === "unknown" && <p>전달 여부를 확인할 수 없어 다시 보내지 않았습니다. 기존 작업 상태만 확인합니다.</p>}
              {(row.output?.reason || row.reason) && <small>{reasons[row.output?.reason ?? row.reason!] ?? row.reason}</small>}
              {row.delivery && <small>{row.delivery.provider} · {row.delivery.model} · {row.delivery.bytes.toLocaleString()}바이트</small>}
              {row.parentRunId && <small>검토 대상 · {row.parentRunId} · {row.parentOutputRevision}판</small>}
              <small>요청 번호 {row.requestId}</small>
              {row.output && row.output.state !== "revoked" && <button type="button" disabled={busy}
                onClick={() => void perform(signal => showResult(row, signal))}>결과 보기</button>}
              {["queued", "claimed", "running"].includes(row.status) && <button type="button"
                disabled={busy || Boolean(row.cancelRequestedAt)}
                onClick={() => void perform(signal => cancel(row, signal), "update")}>
                {row.cancelRequestedAt ? "중단 요청됨" : row.status === "queued" ? "대기 취소" : "중단 요청"}
              </button>}
            </article>)}
        </>}
      </div>
      <footer className={styles.actions}>
        <button type="button" disabled={busy} onClick={view === "request" ? showJobs : showRequest}>
          {view === "request" ? "작업함" : "새 초안 요청"}</button>
        {view === "request" ? <button type="button" className={styles.primary} disabled={!ready}
          onClick={() => void perform(submit, "submit")}>초안 작성 요청</button> :
          <button type="button" onClick={close}>닫기</button>}
      </footer>
    </dialog>}
  </div>;
}
