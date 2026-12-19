"use client";

import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import type { CanvasDocument } from "@/lib/canvas/types";
import { documentEqual, documentHash, type WorkTarget } from "@/lib/canvas/workEditor";
import { rawRange, safeRange, textareaText, type WorkRange } from "@/lib/canvas/workEditorText";
import {
  byteLength, decisionIdentity, originMatches, panelKey, readPanelDraft, requestIdentity, savePanelDraft,
  selectionPayload, targetsDocument, workHash, workList, workRequest, WorkRequestError,
  type PanelDraft, type WorkBinding, type WorkExcerpt, type WorkReceipt, type WorkRun, type WorkSource, type WorkSourceText,
} from "@/lib/work/client";
import { checkChoices, noMemory, type MemoryChoice } from "@/lib/work/memoryClient";
import { WorkMemoryCandidate, WorkMemoryInput, WorkMemoryPanel } from "./WorkMemory";
import { WorkMemoryAgents } from "./WorkMemoryAgents";
import { WorkWatch } from "./WorkWatch";
import { useWorkWatch } from "./WorkWatchAccess";
import { UiIcon } from "../UiIcon";
import styles from "./WorkBaristaPanel.module.css";

interface Props {
  target: WorkTarget;
  document: CanvasDocument;
  baseVersion: number;
  range: WorkRange;
  reviewed: boolean;
  canSend: boolean;
  onClose: () => void;
  initialMemory?: boolean;
  pushEndpoint?: string | null;
  onSubmitted?: () => void;
  onDecision: (runId: string, body: {
    decisionId: string; decision: "accept" | "dismiss"; outputRevision: number;
    expectedBoardVersion?: number; documentHash?: string;
  }) => Promise<void>;
}

const statuses: Record<string, string> = {
  queued: "대기 중", claimed: "실행 준비 중", running: "실행 중", succeeded: "완료", cancelled: "취소됨",
  discarded: "결과 폐기", failed: "실행 실패", unknown: "전송 결과 확인 필요", pending: "제안 도착",
  accepted: "반영 완료", dismissed: "건너뜀", stale: "원문 변경", revoked: "권한 회수", expired: "만료됨",
};
function expired(deadline: string) { return !(Date.parse(deadline) > Date.now()); }
function active(run: WorkRun) { return ["queued", "claimed", "running"].includes(run.status); }
function proposal(run: WorkRun) { return run.status === "succeeded" && run.output?.state === "pending"; }
function runPath(run: WorkRun) { return "/api/work-runs/" + encodeURIComponent(run.runId); }
function rangeText(range: WorkRange) { return `${range.start + 1}–${range.end}자`; }

export function WorkBaristaPanel(props: Props) {
  return <Panel key={panelKey(props.target)} {...props} />;
}

function Panel({ target, initialMemory, pushEndpoint, document: doc, baseVersion, range, reviewed, canSend, onClose, onDecision, onSubmitted }: Props) {
  const { ownerScope: owner, taskId, boardItemId, cardId, documentId } = target;
  const key = panelKey(target);
  const task = { owner, taskId, boardItemId };
  const [memory, setMemory] = useState<MemoryChoice>(noMemory);
  const guest = !owner || owner === "guest";
  const root = useRef<HTMLDialogElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const composing = useRef(false);
  const lock = useRef<AbortController | null>(null);
  const background = useRef<AbortController | null>(null);
  const selectionAction = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [alert, setAlert] = useState("");
  const [notice, setNotice] = useState("");
  const [tab, setTab] = useState<"proposal" | "jobs" | "memory" | "agents" | "watch">(initialMemory ? "memory" : "proposal");
  const [binding, setBinding] = useState<WorkBinding>();
  const watches = useWorkWatch(task, binding, tab === "watch");
  const [sources, setSources] = useState<WorkSource[]>([]);
  const [assigning, setAssigning] = useState<string[]>();
  const [origin, setOrigin] = useState<WorkSourceText>();
  const [offset, setOffset] = useState(-1);
  const [reference, setReference] = useState<WorkSourceText>();
  const [excerptRange, setExcerptRange] = useState<WorkRange>();
  const [excerpts, setExcerpts] = useState<WorkExcerpt[]>([]);
  const [confirmed, setConfirmed] = useState(false);
  const [notify, setNotify] = useState(false);
  const [runs, setRuns] = useState<WorkRun[]>([]);
  const [receipt, setReceipt] = useState<WorkReceipt>();
  const [detail, setDetail] = useState<{ run: WorkRun; original?: string }>();
  const current = useRef<PanelDraft>({ prompt: "" });
  const [draft, setDraft] = useState<PanelDraft>({ prompt: "" });
  const [storageError, setStorageError] = useState(false);
  const [scope, setScope] = useState({ doc, range, baseVersion, canSend, reviewed });
  if (scope.range.start !== range.start || scope.range.end !== range.end || scope.baseVersion !== baseVersion ||
    scope.canSend !== canSend || scope.reviewed !== reviewed || !documentEqual(scope.doc, doc)) {
    setScope({ doc, range, baseVersion, canSend, reviewed });
    setMemory(noMemory);
    setOrigin(undefined);
    setOffset(-1);
    setConfirmed(false);
    if (!documentEqual(scope.doc, doc)) { setDetail(undefined); }
  }
  useLayoutEffect(() => () => { selectionAction.current?.abort(); }, [scope]);

  const selected = safeRange(doc.content, range) ? doc.content.slice(range.start, range.end) : "";
  const selectionBytes = byteLength(selected);
  const promptBytes = byteLength(draft.prompt);
  const excerptLimit = binding?.memoryEnabled ? 8 : 5;
  const permitted = !binding?.permissions || binding.permissions.includes("suggest");
  const canRequest = binding?.available && permitted && canSend && !reviewed && doc.id === documentId && selected.trim() && selectionBytes <= 3000;
  const matches = origin ? originMatches(origin, selected) : [];
  const assigned = sources.filter(row => row.allowed && row.assigned && binding?.sourceIds.includes(row.id));
  const choices = [...sources, ...(binding?.sourceIds ?? []).filter(id => !sources.some(row => row.id === id)).map(id => ({
    id, revision: 0, title: "연결 해제된 자료", allowed: false, reason: "선택을 해제한 뒤 배정을 저장하세요.",
  }))];
  const changed = assigning && binding && (binding.sourceIds.length !== assigning.length ||
    assigning.some(id => !binding.sourceIds.includes(id)));
  const ready = canRequest && origin && matches.includes(offset) && confirmed && draft.prompt.trim() &&
    promptBytes <= 2000 && !assigning && !reference && !busy;
  const proposals = runs.filter(proposal);
  const unread = proposals.filter(run => !run.output?.readAt).length;
  const waiting = runs.filter(active).length;

  function save(patch: Partial<PanelDraft>) {
    current.current = { ...current.current, ...patch };
    setDraft(current.current);
    try { savePanelDraft(key, current.current); setStorageError(false); }
    catch { setStorageError(true); }
  }

  function resetApproval() {
    setMemory(noMemory);
    setOrigin(undefined); setOffset(-1); setReference(undefined); setExcerptRange(undefined);
    setExcerpts([]); setConfirmed(false); setAssigning(undefined); setNotify(false);
  }

  async function perform(action: (signal: AbortSignal) => Promise<void>, mode: "manual" | "selection" | "poll" = "manual") {
    if (composing.current || guest) { return; }
    if (lock.current && (lock.current !== background.current || mode === "poll")) { return; }
    background.current?.abort();
    const controller = new AbortController();
    lock.current = controller;
    if (mode === "selection") { selectionAction.current = controller; }
    if (mode === "poll") { background.current = controller; }
    else { setBusy(true); setAlert(""); setNotice(""); }
    try {
      await action(controller.signal);
    } catch (error) {
      if (controller.signal.aborted) { return; }
      if (error instanceof WorkRequestError && [401, 403, 404, 409, 410].includes(error.status)) {
        resetApproval();
        setDetail(undefined);
        setReceipt(undefined);
        if ([401, 403, 404].includes(error.status)) { setSources([]); setBinding(undefined); setRuns([]); }
        if (mode === "selection") { save({ pending: undefined }); }
      }
      setAlert(error instanceof Error ? error.message : "업무 바리스타 연결 상태를 다시 확인해 주세요.");
    } finally {
      if (selectionAction.current === controller) { selectionAction.current = null; }
      if (background.current === controller) { background.current = null; }
      if (lock.current === controller) { lock.current = null; setBusy(false); }
    }
  }

  async function refresh(agent: WorkBinding, signal: AbortSignal) {
    const filters = { taskId, boardItemId, agentId: agent.agentId, cardId, documentId };
    const rows = (await workList<WorkRun>(owner, "/api/work-runs", filters, signal))
      .filter(row => targetsDocument(row, target, agent.agentId));
    signal.throwIfAborted();
    setRuns(rows);
    setDetail(prev => rows.some(row => row.runId === prev?.run.runId && proposal(row) &&
      row.output?.revision === prev.run.output?.revision) ? prev : undefined);
    const { pending } = current.current;
    const receipt = pending && rows.find(row => row.requestId === pending.requestId);
    if (pending && receipt) {
      const hash = await workHash(current.current.prompt);
      signal.throwIfAborted();
      save({ pending: undefined, ...(pending.promptHash === hash ? { prompt: "" } : {}) });
      resetApproval();
      setNotice("이전 요청의 접수를 확인했습니다.");
      onSubmitted?.();
    }
    return receipt;
  }

  async function loadSources(agent: WorkBinding, signal: AbortSignal) {
    const rows = await workList<WorkSource>(owner, "/api/work-sources", { taskId, boardItemId, agentId: agent.agentId }, signal);
    signal.throwIfAborted();
    setSources(rows);
  }

  async function connect(signal: AbortSignal) {
    const agent = await workRequest<WorkBinding>(owner, "/api/work-agents/default-binding", {
      method: "POST", body: { taskId, boardItemId }, signal,
    });
    signal.throwIfAborted();
    setBinding(agent);
    if ((!agent.watchEnabled && !agent.hasWatches && tab === "watch") ||
      (!agent.memoryEnabled && tab === "agents") || (!agent.memoryEnabled && !agent.hasMemories && tab === "memory")) {
      setTab("proposal");
    }
    if (agent.memoryEnabled !== binding?.memoryEnabled || agent.bindingRevision !== binding?.bindingRevision || !agent.available) { resetApproval(); }
    await refresh(agent, signal);
    if (agent.available) { await loadSources(agent, signal); }
  }

  const initialize = useEffectEvent(() => {
    if (guest) { return; }
    try { current.current = readPanelDraft(key); setDraft(current.current); }
    catch { setStorageError(true); }
    void perform(connect);
  });
  const poll = useEffectEvent(() => {
    if (binding && waiting && !root.current?.ownerDocument.hidden) {
      void perform(async signal => { await refresh(binding, signal); }, "poll");
    }
  });

  useLayoutEffect(() => {
    const panel = root.current!;
    const parent = panel.parentElement!;
    let viewport: VisualViewport | null = null;
    let frame = 0;
    function show() {
      if (!panel.isConnected) { return; }
      const view = panel.ownerDocument.defaultView;
      if (!view) { return; }
      const sheet = parent.clientWidth <= 840;
      if (sheet) {
        const height = viewport?.height ?? view.innerHeight;
        panel.toggleAttribute("data-compact", height <= 550);
        panel.style.setProperty("--sheet-height", Math.round(height * (height <= 620 ? .96 : .8)) + "px");
        panel.style.setProperty("--sheet-bottom", Math.max(0, view.innerHeight - height - (viewport?.offsetTop ?? 0)) + "px");
      }
      if (panel.open && panel.matches(":modal") === sheet) { return; }
      if (panel.open) { panel.close(); }
      if (sheet) { panel.showModal(); } else { panel.show(); }
    }
    const resize = new ResizeObserver(show);
    function attach() {
      if (!panel.isConnected) { frame = window.requestAnimationFrame(attach); return; }
      viewport = panel.ownerDocument.defaultView?.visualViewport ?? null;
      viewport?.addEventListener("resize", show);
      viewport?.addEventListener("scroll", show);
      resize.observe(parent);
      show();
    }
    attach();
    return () => {
      window.cancelAnimationFrame(frame);
      viewport?.removeEventListener("resize", show);
      viewport?.removeEventListener("scroll", show);
      resize.disconnect();
      lock.current?.abort();
      lock.current = null;
      panel.close();
    };
  }, []);
  useEffect(() => { initialize(); }, []);
  useEffect(() => {
    if (!waiting) { return; }
    const timer = window.setInterval(poll, 2200);
    const page = root.current!.ownerDocument;
    page.addEventListener("visibilitychange", poll);
    return () => { window.clearInterval(timer); page.removeEventListener("visibilitychange", poll); };
  }, [waiting]);

  async function assign(signal: AbortSignal) {
    if (!binding || !assigning || !changed) { return; }
    const agent = await workRequest<WorkBinding>(owner,
      `/api/work-agents/${encodeURIComponent(binding.agentId)}/bindings/${encodeURIComponent(taskId)}`, {
        method: "PUT", body: { boardItemId, role: "writer", sourceIds: assigning, expectedRevision: binding.bindingRevision }, signal,
      });
    signal.throwIfAborted();
    setBinding(agent);
    resetApproval();
    await loadSources(agent, signal);
    await refresh(agent, signal);
    setNotice(agent.sourceIds.length ? "배정한 자료에서 승인 원본을 선택해 주세요." : "자료 배정을 해제했습니다.");
  }

  function chooseSource(id: string, original: boolean) {
    setConfirmed(false);
    if (original) { setOrigin(undefined); setOffset(-1); }
    else { setReference(undefined); setExcerptRange(undefined); }
    const source = assigned.find(row => row.id === id);
    if (!binding || !source) { return; }
    void perform(async signal => {
      const query = new URLSearchParams({ taskId, boardItemId, agentId: binding.agentId, sourceId: id });
      const data = await workRequest<WorkSourceText>(owner, `/api/work-sources?${query}`, { signal });
      signal.throwIfAborted();
      if (data.id !== source.id || data.revision !== source.revision) {
        throw new WorkRequestError(409, "SOURCE_CHANGED", "자료가 바뀌었습니다. 새로고침 후 다시 선택해 주세요.", false);
      }
      if (original) {
        setOrigin(data);
        const found = originMatches(data, selected);
        setOffset(found.length === 1 ? found[0] : -1);
      } else { setReference(data); }
    }, "selection");
  }

  const observeExcerpt = useCallback((node: HTMLTextAreaElement | null) => {
    if (!node || !reference) { return; }
    const select = () => setExcerptRange(rawRange(reference.content, { start: node.selectionStart, end: node.selectionEnd }));
    node.addEventListener("select", select);
    node.addEventListener("selectionchange", select);
    return () => {
      node.removeEventListener("select", select);
      node.removeEventListener("selectionchange", select);
    };
  }, [reference]);

  async function preview(signal: AbortSignal) {
    if (!binding || !reference || !excerptRange || !safeRange(reference.content, excerptRange)) { return; }
    const { id, revision, title, content } = reference;
    const data = await workRequest<{ preview: string; excerptId: string; excerptHash: string }>(owner,
      "/api/work-excerpts/preview", {
        method: "POST", body: { taskId, boardItemId, agentId: binding.agentId, sourceId: id, sourceRevision: revision, ...excerptRange }, signal,
      });
    const hash = await workHash(content.slice(excerptRange.start, excerptRange.end));
    signal.throwIfAborted();
    if (data.excerptHash !== hash || await workHash(data.preview) !== hash) { throw new Error("자료의 원문을 다시 확인해 주세요."); }
    signal.throwIfAborted();
    setExcerpts(prev => [...prev, { id, revision, title, ...excerptRange, preview: data.preview, excerptId: data.excerptId }]);
    setReference(undefined); setExcerptRange(undefined); setConfirmed(false);
  }

  async function submit(signal: AbortSignal) {
    if (!ready || !binding || !origin) { return; }
    if (current.current.pending && await refresh(binding, signal)) { return; }
    const prompt = draft.prompt;
    await checkChoices(task, binding, memory, signal);
    const payload = {
      ...selectionPayload(target, await documentHash(doc), range, await workHash(selected), baseVersion, binding, excerpts),
      ...(memory.refs.length ? { memoryRefs: memory.refs } : {}),
    };
    const proof = { id: origin.id, revision: origin.revision, start: offset, end: offset + selected.length };
    const signature = await workHash(JSON.stringify([payload, proof, binding.agentRevision, ...(memory.threadId ? [memory.threadId] : [])]));
    const pending = requestIdentity(current.current.pending, signature, await workHash(prompt), memory.threadId);
    signal.throwIfAborted();
    save({ pending });
    const shared = { ...payload, requestId: pending.requestId, threadId: pending.threadId };
    const grant = await workRequest<{ inputGrantId: string }>(owner, "/api/work-input-grants", {
      method: "POST", body: { ...shared, origin: proof, confirmed: true }, signal,
    });
    signal.throwIfAborted();
    const result = await workRequest<{ runId: string; status: string; revision: number }>(owner, "/api/work-runs", {
      method: "POST", body: { ...shared, prompt, inputGrantId: grant.inputGrantId, pushEndpoint: notify && pushEndpoint || undefined }, signal,
    });
    signal.throwIfAborted();
    if (!result.runId) { throw new Error("접수 상태를 다시 확인해 주세요."); }
    save({ prompt: "", pending: undefined });
    resetApproval();
    setTab("jobs"); setNotice("선택 구간의 수정 요청을 접수했습니다.");
    onSubmitted?.();
    await refresh(binding, signal);
  }

  async function openRun(row: WorkRun, signal: AbortSignal, showReceipt = false) {
    if (!binding) { return; }
    setDetail(undefined);
    setReceipt(undefined);
    const run = await workRequest<WorkRun>(owner, runPath(row), { signal });
    signal.throwIfAborted();
    if (run.runId !== row.runId || !targetsDocument(run, target, binding.agentId) || !run.target) {
      throw new Error("이 문서에 연결된 작업만 확인할 수 있습니다.");
    }
    if (showReceipt) {
      const record = run.receipt;
      if (!record || record.runId !== run.runId || record.taskId !== taskId || record.boardItemId !== boardItemId ||
        record.cardId !== cardId || record.documentId !== documentId || record.outputRevision !== run.output?.revision ||
        (run.output.decisionId && record.decisionId !== run.output.decisionId)) {
        throw new Error("해당 결정 영수증을 확인할 수 없습니다. 상태를 다시 불러와 주세요.");
      }
      setReceipt(record);
      return;
    }
    if (!proposal(run) || !run.output?.body || expired(run.output.expiresAt)) {
      await refresh(binding, signal);
      setNotice(statuses[run.output?.state ?? run.status] ?? "결과를 확인할 수 없습니다.");
      return;
    }
    const text = doc.content.slice(run.target.start, run.target.end);
    const valid = safeRange(doc.content, run.target) && await documentHash(doc) === run.target.documentHash &&
      await workHash(text) === run.target.selectionHash;
    signal.throwIfAborted();
    setTab("proposal");
    setDetail({ run, original: valid ? text : undefined });
    scroll.current?.scrollTo(0, 0);
  }

  const opened = detail?.run;
  const result = opened?.output;
  const markRead = useEffectEvent(async (row: WorkRun, signal: AbortSignal) => {
    if (!row.output || row.output.readAt || !proposal(row)) { return; }
    try {
      await workRequest(owner, runPath(row) + "/read", {
        method: "POST", body: { outputRevision: row.output.revision }, signal,
      });
      signal.throwIfAborted();
      const readAt = new Date().toISOString();
      setRuns(prev => prev.map(run => run.runId === row.runId && run.output?.revision === row.output?.revision && run.output
        ? { ...run, output: { ...run.output, readAt } } : run));
      onSubmitted?.();
    } catch (error) {
      if (signal.aborted) { return; }
      if (error instanceof WorkRequestError && [401, 403, 404, 409, 410].includes(error.status)) {
        setDetail(undefined); resetApproval();
      }
      setAlert(error instanceof Error ? error.message : "제안의 읽음 상태를 저장하지 못했습니다.");
    }
  });

  useEffect(() => {
    const node = scroll.current?.querySelector("[data-work-proposal]");
    if (!node || !opened || tab !== "proposal" || opened.output?.readAt) { return; }
    const controller = new AbortController();
    const page = node.ownerDocument;
    let visible = false;
    function check() {
      if (visible && opened && !page.hidden && !controller.signal.aborted) {
        observer.disconnect();
        page.removeEventListener("visibilitychange", check);
        void markRead(opened, controller.signal);
      }
    }
    const observer = new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; check(); });
    observer.observe(node);
    page.addEventListener("visibilitychange", check);
    return () => { observer.disconnect(); page.removeEventListener("visibilitychange", check); controller.abort(); };
  }, [opened, tab]);

  useEffect(() => {
    if (!result) { return; }
    const timer = window.setTimeout(() => {
      setDetail(undefined);
      setNotice("제안의 유효기간이 지났습니다. 작업 상태를 다시 확인해 주세요.");
    }, Math.max(0, Date.parse(result.expiresAt) - Date.now()));
    return () => window.clearTimeout(timer);
  }, [result]);

  async function decide(action: "accept" | "dismiss", signal: AbortSignal) {
    if (!opened || !result || !binding || (action === "accept" && (!detail.original || !canSend || reviewed))) { return; }
    const decision = decisionIdentity(current.current.decision, opened.runId, result.revision, action);
    save({ decision });
    await onDecision(opened.runId, {
      decisionId: decision.decisionId, decision: action, outputRevision: result.revision,
      ...(action === "accept" ? { expectedBoardVersion: baseVersion, documentHash: opened.target!.documentHash } : {}),
    });
    signal.throwIfAborted();
    save({ decision: undefined });
    setDetail(undefined);
    setNotice(action === "accept" ? "제안을 문서에 반영했습니다." : "제안을 건너뛰었습니다.");
    await refresh(binding, signal);
  }

  async function cancel(row: WorkRun, signal: AbortSignal) {
    if (!binding) { return; }
    await workRequest(owner, runPath(row) + "/cancel", {
      method: "POST", body: { expectedRevision: row.revision, expectedStatus: row.status }, signal,
    });
    signal.throwIfAborted();
    await refresh(binding, signal);
  }

  function handleKey(event: KeyboardEvent<HTMLDialogElement>) {
    event.stopPropagation();
    if (event.nativeEvent.isComposing || composing.current || event.keyCode === 229) { return; }
    if (event.key === "Escape") {
      event.preventDefault();
      if (assigning) { setAssigning(undefined); }
      else if (detail) { setDetail(undefined); }
      else { onClose(); }
    }
    if ((event.ctrlKey || event.metaKey) && ["s", "/"].includes(event.key.toLowerCase())) {
      event.preventDefault();
      if (event.key === "/" && !event.repeat) { onClose(); }
    }
  }

  function changeTab(next: typeof tab) {
    if (tab !== next) { setMemory(noMemory); setConfirmed(false); }
    setDetail(undefined); setReceipt(undefined); setAssigning(undefined); setTab(next);
    scroll.current?.scrollTo(0, 0);
  }
  function prompt(value: string) { save({ prompt: value }); setConfirmed(false); }
  const excerptBytes = reference && excerptRange ? byteLength(reference.content.slice(excerptRange.start, excerptRange.end)) : 0;
  const label = reviewed ? "검토 완료를 해제한 뒤 수정할 수 있어요." :
    !canSend ? "문서의 저장과 동기화를 마친 뒤 요청할 수 있어요." :
    !selected.trim() ? "문서에서 다듬을 문구를 선택해 주세요." :
    selectionBytes > 3000 ? "선택한 문구를 3,000바이트 이내로 줄여 주세요." : "";

  return <dialog className={styles.panel} ref={root} data-work-barista="" aria-label="업무 바리스타"
    onKeyDown={handleKey} onCompositionStart={() => { composing.current = true; }}
    onCompositionEnd={() => { composing.current = false; }}
    onCancel={event => { event.preventDefault(); event.stopPropagation(); if (!composing.current) { onClose(); } }}>
    <header className={styles.header}>
      <span className={styles.avatar} aria-hidden="true" />
      <div><strong>바리스타</strong><small>작성 담당</small></div>
      {!guest && <button type="button" aria-label="상태 다시 확인" title="상태 다시 확인" disabled={busy}
        onClick={() => void perform(connect)}><UiIcon name="refresh" size={16} /></button>}
      <button type="button" aria-label="바리스타 닫기" onClick={onClose}><UiIcon name="close" /></button>
    </header>
    <div className={styles.tabs} role="group" aria-label="바리스타 보기">
      <button type="button" aria-pressed={tab === "proposal"} onClick={() => changeTab("proposal")}>제안
        {unread > 0 && <span aria-label={`미확인 ${unread}건`}>{unread}</span>}</button>
      <button type="button" aria-pressed={tab === "jobs"} onClick={() => changeTab("jobs")}>작업
        {waiting > 0 && <span>{waiting}</span>}</button>
      {(binding?.memoryEnabled || binding?.hasMemories) && <button type="button" disabled={busy}
        aria-pressed={tab === "memory"} onClick={() => changeTab("memory")}>업무 기억</button>}
      {watches.allowed && <button type="button" disabled={busy}
        aria-pressed={tab === "watch"} onClick={() => changeTab("watch")}>감시
        {watches.count > 0 && <span aria-label={`미확인 ${watches.count}건`}>{watches.count}</span>}</button>}
      {binding?.memoryEnabled && <button type="button" disabled={busy}
        aria-pressed={tab === "agents"} onClick={() => changeTab("agents")}>담당 설정</button>}
    </div>
    {alert && <p className={styles.warning} role="alert">{alert}</p>}
    {notice && <p className={styles.notice} role="status">{notice}</p>}
    {storageError && <p className={styles.warning} role="alert">요청문을 보관할 수 없습니다. 이 창을 닫기 전에 복사해 주세요.</p>}
    <div ref={scroll} className={styles.scroll} aria-busy={busy}>
      {guest ? <p className={styles.note}>로그인 후 서버에 저장한 업무 문서에서 요청할 수 있어요.</p> :
        !binding ? <p className={styles.note}>{busy ? "담당 확인 중…" : "서버 연결을 확인하고 상태를 다시 불러와 주세요."}</p> : <>
        {!binding.available && tab !== "watch" && <p className={styles.note}>{binding.reason ?? "서버에서 업무 바리스타를 연결해 주세요."}</p>}
        {draft.pending && <div className={styles.box}>
          <strong>접수 확인 필요</strong><small>요청 번호 {draft.pending.requestId}</small>
          <button type="button" className={styles.secondary} disabled={busy}
            onClick={() => void perform(async signal => {
              if (!await refresh(binding, signal)) { setNotice("아직 접수 내역이 없습니다. 요청문과 선택 구간을 확인해 주세요."); }
            })}>접수 상태 확인</button>
        </div>}
        {tab === "watch" ? <WorkWatch scope={task} access={watches} settings={() => changeTab("agents")} /> :
          tab === "memory" ? <WorkMemoryPanel scope={task} writerId={binding.agentId} runs={runs} /> :
          tab === "agents" ? <WorkMemoryAgents scope={task} onChanged={() => { resetApproval(); void perform(connect); }} /> :
          tab === "jobs" ? <>
          {!runs.length && <p className={styles.note}>이 문서에서 요청한 작업이 여기에 표시됩니다.</p>}
          {runs.map(row => <article className={styles.box} key={row.runId}>
            <div className={styles.row}><strong>{statuses[row.output?.state ?? row.status] ?? "상태 확인 필요"}</strong>
              <small>{new Date(row.createdAt).toLocaleString("ko-KR", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</small></div>
            {row.target && <small>선택 구간 · {rangeText(row.target)}</small>}
            {row.reason && <small>{row.reason}</small>}
            {row.status === "unknown" && <small>전달 여부를 확인할 수 없어 다시 보내지 않았습니다.</small>}
            <Delivery run={row} />
            {proposal(row) && <button type="button" className={styles.secondary} disabled={busy}
              onClick={() => void perform(signal => openRun(row, signal), "selection")}>제안 보기</button>}
            {active(row) && <button type="button" className={styles.secondary} disabled={busy || Boolean(row.cancelRequestedAt)}
              onClick={() => void perform(signal => cancel(row, signal))}>{row.cancelRequestedAt ? "중단 요청됨" : row.status === "queued" ? "대기 취소" : "중단 요청"}</button>}
            {row.output && (row.output.decisionId || ["accepted", "dismissed"].includes(row.output.state)) &&
              (receipt?.runId === row.runId ? <div className={styles.quote}>
                <strong>결정 영수증 · {statuses[receipt.state]}</strong>
                <small>보드 {receipt.boardVersion}판 · {new Date(receipt.decidedAt).toLocaleString("ko-KR")}</small>
                <small>결정 번호 {receipt.decisionId}</small>
              </div> : <button type="button" className={styles.secondary} disabled={busy}
                onClick={() => void perform(signal => openRun(row, signal, true))}>결정 영수증 보기</button>)}
            <details><summary>요청 번호</summary><small>{row.requestId}</small></details>
          </article>)}
        </> : opened && result ? <article className={styles.box}>
          <div className={styles.row}><strong>수정 제안</strong>
            <button type="button" onClick={() => setDetail(undefined)}>목록</button></div>
          {detail.original ? <del className={styles.before}>{detail.original}</del> :
            <p className={styles.warning}>원문이 달라졌습니다. 제안을 반영할 수 없습니다.</p>}
          <ins className={styles.after} data-work-proposal="">{result.body}</ins>
          <Delivery run={opened} />
          {binding.memoryEnabled && <WorkMemoryCandidate key={opened.runId} scope={task} run={opened} />}
          {result.evidence.map((ref, index) => <small key={index}>{index ? "참고" : "원본"} · {sources.find(row => row.id === ref.id)?.title ?? ref.id} · {ref.revision}판 · {rangeText(ref)}</small>)}
          {(reviewed || !canSend) && <small>{label}</small>}
          <div className={styles.row}>
            <button type="button" className={styles.secondary} disabled={busy}
              onClick={() => void perform(signal => decide("dismiss", signal))}>건너뛰기</button>
            <button type="button" className={styles.primary} disabled={busy || reviewed || !canSend || !detail.original}
              onClick={() => void perform(signal => decide("accept", signal))}>반영하기</button>
          </div>
        </article> : <>
          {proposals.map(row => <article key={row.runId} className={styles.box}>
            <div className={styles.row}><strong>{row.output?.readAt ? "수정 제안" : "미확인 제안"}</strong>
              <small>{row.target && rangeText(row.target)}</small></div>
            <button type="button" className={styles.secondary} disabled={busy}
              onClick={() => void perform(signal => openRun(row, signal), "selection")}>제안 보기</button>
          </article>)}
          {binding.available && <>
            {!permitted && <p className={styles.note}>담당 설정에서 수정 제안 권한을 배정하세요.</p>}
            {label && <p className={styles.note}>{label}</p>}
            <div className={styles.row}><strong>업무 자료 · {assigned.length}</strong>
              <button type="button" className={styles.secondary} disabled={busy} aria-expanded={Boolean(assigning)}
                onClick={() => setAssigning(assigning ? undefined : [...binding.sourceIds])}>자료 배정</button></div>
            {assigning ? <div className={styles.box}>
              <small>이 업무의 작성 담당에게 허용할 자료를 선택하세요. 배정을 바꾸면 진행 중인 작업이 중단될 수 있습니다.</small>
              {!choices.length && <small>업무 보드의 참고 자료에 원본을 먼저 추가해 주세요.</small>}
              {choices.map(source => <label key={source.id} className={styles.check}>
                <input type="checkbox" checked={assigning.includes(source.id)}
                  disabled={busy || !assigning.includes(source.id) && (!source.allowed || assigning.length >= 20)}
                  onChange={event => setAssigning(event.target.checked ? [...assigning, source.id] : assigning.filter(id => id !== source.id))} />
                <span>{source.title}<small>{source.reason ?? `${source.revision}판`}</small></span>
              </label>)}
              <div className={styles.row}><button type="button" disabled={busy} onClick={() => setAssigning(undefined)}>취소</button>
                <button type="button" className={styles.primary} disabled={busy || !changed}
                  onClick={() => void perform(assign)}>배정 저장</button></div>
            </div> : !assigned.length ? <small>선택 문구가 들어 있는 원본을 업무 보드의 참고 자료에 추가한 뒤 배정해 주세요.</small> :
              canRequest && <div className={styles.box}>
                <strong>선택 구간 · {rangeText(range)}</strong>
                <div className={styles.quote}>{selected}</div>
                <label>승인 원본
                  <select value={origin?.id ?? ""} disabled={busy} onChange={event => chooseSource(event.target.value, true)}>
                    <option value="">같은 문구가 있는 자료 선택</option>
                    {assigned.map(source => <option key={source.id} value={source.id}>{source.title} · {source.revision}판</option>)}
                  </select>
                </label>
                {origin && (matches.length === 0 ? <small>일치하는 구간이 없습니다. 다른 원본을 선택해 주세요.</small> :
                  matches.length === 1 ? <small>원본 {rangeText({ start: offset, end: offset + selected.length })}와 일치합니다.</small> :
                  <label>원본에서 일치하는 위치
                    <select value={offset} disabled={busy} onChange={event => { setOffset(Number(event.target.value)); setConfirmed(false); }}>
                      <option value={-1}>위치 선택</option>
                      {matches.map(start => <option key={start} value={start}>{rangeText({ start, end: start + selected.length })}</option>)}
                    </select></label>)}
                {excerpts.map(item => <div key={item.id}>
                  <div className={styles.row}><small>{item.title} · {item.revision}판 · {rangeText(item)}</small>
                    <button type="button" aria-label={item.title + " 발췌 제외"} disabled={busy} onClick={() => {
                      setExcerpts(prev => prev.filter(row => row.id !== item.id)); setConfirmed(false);
                    }}><UiIcon name="close" size={15} /></button></div>
                  <div className={styles.quote}>{item.preview}</div>
                </div>)}
                {excerpts.length < excerptLimit && <label>참고 발췌 <small>선택 사항 · {excerpts.length}/{excerptLimit}</small>
                  <select value={reference?.id ?? ""} disabled={busy} onChange={event => chooseSource(event.target.value, false)}>
                    <option value="">자료 선택</option>
                    {assigned.filter(source => !excerpts.some(row => row.id === source.id))
                      .map(source => <option key={source.id} value={source.id}>{source.title} · {source.revision}판</option>)}
                  </select>
                </label>}
                {reference && <>
                  <small>아래에서 참고할 구간만 선택하세요.</small>
                  <textarea className={styles.source} aria-label="참고 자료 원문" readOnly value={textareaText(reference.content)}
                    ref={observeExcerpt} />
                  <small>{excerptBytes.toLocaleString()} / 3,000바이트</small>
                  <button type="button" className={styles.secondary} disabled={busy || !excerptRange || !safeRange(reference.content, excerptRange) || excerptBytes > 3000}
                    onClick={() => void perform(preview, "selection")}>발췌 미리보기</button>
                </>}
              </div>}
            {canRequest && !assigning && binding.memoryEnabled && <WorkMemoryInput scope={task} agent={binding}
              value={memory} change={choice => { setMemory(choice); setConfirmed(false); }} runs={runs} disabled={busy} />}
          </>}
        </>}
      </>}
    </div>
    {binding?.available && tab === "proposal" && !detail && canRequest && !assigning && <footer className={styles.composer}>
      <div className={styles.quick}>
        <button type="button" disabled={busy} onClick={() => prompt("핵심만 남겨 간결하게 다듬어 주세요.")}>간결하게</button>
        <button type="button" disabled={busy} onClick={() => prompt("원래 뜻을 유지하고 자연스럽게 다듬어 주세요.")}>문체 다듬기</button>
      </div>
      <textarea className={styles.prompt} aria-label="수정 요청" disabled={busy} value={draft.prompt} rows={2}
        placeholder="어떻게 다듬을까요?" onChange={event => prompt(event.target.value)} />
      {promptBytes > 2000 && <small role="alert">요청문을 2,000바이트 이내로 줄여 주세요.</small>}
      <label className={styles.check}>
        <input type="checkbox" disabled={busy || !origin || !matches.includes(offset) || Boolean(reference)} checked={confirmed}
          onChange={event => setConfirmed(event.target.checked)} />
        <span>이번 요청에만 사용<small>Kanana에 요청문, 선택 구간과 발췌 {excerpts.length}건{memory.refs.length > 0 && ` 및 기억 ${memory.refs.length}건`} 전송</small></span>
      </label>
      {pushEndpoint && <label className={styles.check}>
        <input type="checkbox" disabled={busy} checked={notify} onChange={event => setNotify(event.target.checked)} />
        이 기기로 이번 요청의 완료 알림 받기
      </label>}
      <button type="button" className={styles.primary} disabled={!ready} onClick={() => void perform(submit, "selection")}>
        <UiIcon name="spark" size={15} />선택 부분 다듬기</button>
    </footer>}
  </dialog>;
}

function Delivery({ run }: { run: WorkRun }) {
  const data = run.delivery;
  if (!data) { return null; }
  return <details>
    <summary>{run.status === "unknown" ? "전송 시도" : "처리 정보"} · {data.provider}</summary>
    <small>{data.model} · {data.bytes.toLocaleString()}바이트 · {run.fallback ? "대체 처리" : "대체 처리 없음"}</small>
    <small>선택 {data.selectionBytes.toLocaleString()}바이트 · 발췌 {data.references.length}건</small>
    {data.decisions?.map(item => <small key={item.id}>결정 · {item.id} · {item.revision}판</small>)}
    {data.summary && <small>갈래 요약 · {data.summary.id} · {data.summary.revision}판</small>}
    {data.references.map(item => <small key={item.id}>{item.id} · {item.revision}판 · {item.truncated ? "일부 전송" : "잘림 없음"}</small>)}
  </details>;
}
