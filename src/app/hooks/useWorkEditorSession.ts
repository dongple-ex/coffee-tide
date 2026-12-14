"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { CanvasDocument } from "@/lib/canvas/types";
import { generateId } from "@/lib/ids";
import { readBoard, snapshotDocument, type WorkCard } from "@/lib/canvas/workCanvas";
import {
  commitWorkChange, editingItems, readServerBoard, WorkComparison, type WorkBindings,
} from "@/lib/canvas/workCommit";
import type { WorkReference } from "@/lib/canvas/workAccess";
import {
  documentEqual, documentHash, documentLinks, isNewDocumentReady, type WorkChange, type WorkTarget,
} from "@/lib/canvas/workEditor";
import { pushHistory, redoHistory, undoHistory, type WorkHistory } from "@/lib/canvas/workEditorText";
import {
  archiveWorkDocument, clearWorkDraft, isWorkReviewed, listWorkDrafts, saveWorkDraft, setWorkReviewed, type WorkDraft,
} from "@/lib/canvas/workDrafts";
import { loadCanvasDocsFromLS } from "@/lib/ai/canvasAi";
import type { WorkspaceItem } from "@/lib/data/contracts";
import { workRequest } from "@/lib/work/client";

export interface WorkEntry {
  target: WorkTarget;
  baseVersion: number;
  document: CanvasDocument;
  isNew: boolean;
  archived: boolean;
  sessionEpoch: string;
  recovery?: WorkDraft;
}

export function workEntry(ownerScope: string, item: WorkspaceItem, card?: WorkCard, copy?: CanvasDocument): WorkEntry {
  const board = readBoard(item);
  if (!board || (card && !card.document)) { throw new Error("열 수 있는 문서가 아닙니다."); }
  const now = new Date().toISOString();
  const document: CanvasDocument = card?.document ?? {
    id: generateId("document"), title: copy ? (copy.title || "문서") + " 사본" : "새 문서",
    content: copy?.content ?? "", type: copy?.type ?? "doc", createdAt: now, updatedAt: now,
  };
  return {
    target: { ownerScope, taskId: board.taskId, boardItemId: item.id, cardId: card?.id ?? generateId("card"), documentId: document.id },
    document, isNew: !card, archived: !!card?.archived, baseVersion: item.version, sessionEpoch: generateId("editor"),
  };
}

type Phase = "opening" | "ready" | "editing" | "device" | "deferred" | "queued" | "applied" | "comparison" | "failed";

interface Session {
  target: WorkTarget;
  document: CanvasDocument;
  base: CanvasDocument | null;
  baseVersion: number;
  history: WorkHistory;
  localSeq: number;
  deviceSeq: number;
  savedAt?: string;
  phase: Phase;
  error: string;
  reviewed: boolean;
  archived: boolean;
  links: WorkReference[];
  options: { name: string; document: CanvasDocument; draft?: WorkDraft }[];
  latest?: WorkspaceItem;
  composing: boolean;
  busy: boolean;
  pendingAction?: boolean;
  confirmed?: boolean;
}

function explain(error: unknown) {
  if (error instanceof DOMException && error.name === "QuotaExceededError") {
    return "기기 저장 공간이 부족합니다. 공간을 확보하거나 원문을 내보내 주세요.";
  }
  return error instanceof Error ? error.message : "저장을 확인하지 못했습니다. 원문을 내보내 주세요.";
}

export function useWorkEditorSession(entry: WorkEntry, bindings: WorkBindings) {
  const [view, render] = useState<Session>(() => ({
    target: entry.target, document: entry.document, base: entry.isNew ? null : entry.document,
    baseVersion: entry.baseVersion, phase: "opening", error: "", archived: entry.archived,
    localSeq: 0, deviceSeq: 0, history: { undo: [], redo: [] }, links: [], options: [],
    reviewed: false, busy: false, composing: false,
  }));
  const model = useRef(view);
  const live = useRef(bindings);
  const lifetime = useRef<AbortController | null>(null);
  const operation = useRef<Promise<boolean> | null>(null);
  const pendingBoard = useRef<{ session: Session; action: WorkChange["action"]; item: WorkspaceItem } | null>(null);
  const composingBase = useRef<CanvasDocument | null>(null);
  const dirtyStart = useRef(0);
  const targetSplit = useRef("");
  const lastWrite = useRef<Promise<unknown> | null>(null);
  const recovered = useRef<WorkDraft | undefined>(entry.recovery);
  const [writerId] = useState(() => generateId("writer"));

  useLayoutEffect(() => { live.current = bindings; }, [bindings]);

  const update = useCallback((patch: Partial<Session>) => {
    if (!lifetime.current || lifetime.current.signal.aborted) { return; }
    model.current = { ...model.current, ...patch };
    render(model.current);
  }, []);

  const report = useCallback((error: unknown) => {
    if (error instanceof WorkComparison) {
      update({ error: error.message, phase: "comparison", latest: error.latest });
    } else {
      update({ error: explain(error), phase: "failed" });
    }
  }, [update]);

  useLayoutEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    const { target, document, isNew } = entry;
    const cache = loadCanvasDocsFromLS(target.ownerScope);
    const cached = cache.docs.find(row => row.id === target.documentId);
    const options: Session["options"] = [];
    if (cached && !documentEqual(cached, document)) {
      options.push({ name: "이 기기 버전", document: snapshotDocument(cached) });
    }
    void (async () => {
      const local = documentLinks(editingItems(live.current, target), target.documentId);
      const [drafts, reviewed, server] = await Promise.all([
        listWorkDrafts(target),
        isNew ? false : documentHash(document).then(hash => isWorkReviewed(target, hash)),
        readServerBoard(target, controller.signal),
      ]);
      if (controller.signal.aborted) { return; }
      for (const draft of drafts) {
        if (!documentEqual(draft.document, document)) {
          options.push({ name: "복구 초안 · " + new Date(draft.savedAt).toLocaleString("ko-KR"), document: draft.document, draft });
        }
      }
      const links = server && server.links.length > local.links.length ? server.links : local.links;
      const card = server && readBoard(server.item)?.cards.find(row => row.id === target.cardId);
      const changed = server && !isNew && (!card?.document || card.document.id !== target.documentId ||
        !!card.archived !== entry.archived || !documentEqual(card.document, document));
      update({ phase: changed ? "comparison" : "ready", reviewed, links, options, savedAt: drafts[0]?.savedAt,
        confirmed: !!server && !changed && !isNew && server.item.version === entry.baseVersion,
        latest: changed ? server.item : undefined,
        error: changed ? "서버 카드와 내용이 다릅니다. 두 문서를 비교해 주세요." : cache.error ?? "",
      });
      if (isNew && isNewDocumentReady(document) && !changed) {
        update({ phase: "editing", localSeq: 1 });
      }
    })().catch(error => { if (!controller.signal.aborted) { report(error); } });
    return () => { controller.abort(); lifetime.current = null; };
  }, [entry, report, update]);

  function canEdit(s: Session) {
    return live.current.enabled && s.phase !== "opening" && s.phase !== "comparison" && s.options.length === 0 &&
      !s.archived && s.links.length <= 1 && !s.busy && !s.pendingAction;
  }

  function modify(doc: CanvasDocument, history?: WorkHistory) {
    const s = model.current;
    if (!canEdit(s) || s.document.id !== doc.id || documentEqual(doc, s.document)) { return; }
    const document = { ...doc, updatedAt: new Date().toISOString() };
    if (!dirtyStart.current) { dirtyStart.current = Date.now(); }
    update({ document, localSeq: s.localSeq + 1, history: history ?? (s.composing ? s.history : pushHistory(s.history, s.document, document)),
      phase: "editing", error: "", reviewed: false });
  }

  function compose(start: boolean) {
    const s = model.current;
    if (start) {
      composingBase.current = s.document;
      update({ composing: true });
    } else {
      update({ composing: false, history: composingBase.current ? pushHistory(s.history, composingBase.current, s.document) : s.history });
      composingBase.current = null;
    }
  }

  function travel(direction: "undo" | "redo") {
    const s = model.current;
    if (s.composing) { return; }
    const change = (direction === "undo" ? undoHistory : redoHistory)(s.history, s.document);
    modify(change.document, change.history);
  }

  const writeDraft = useCallback(async (s: Session, signal: AbortSignal) => {
    if (s.deviceSeq >= s.localSeq || s.composing || s.localSeq === 0) { return; }
    const hash = s.base ? await documentHash(s.base) : "";
    if (signal.aborted) { return; }
    const stored = await saveWorkDraft({
      ...s.target, writerId, localSeq: s.localSeq, baseVersion: s.baseVersion,
      documentHash: hash, document: s.document, baseDocument: s.base ?? undefined, isNew: !s.base,
    });
    if (signal.aborted || model.current.target !== s.target || model.current.deviceSeq > stored.localSeq) { return; }
    update({ deviceSeq: stored.localSeq, savedAt: stored.savedAt });
  }, [update, writerId]);

  const persist = useCallback(async (s: Session, signal: AbortSignal) => {
    while (lastWrite.current) { await lastWrite.current; }
    if (signal.aborted || model.current.deviceSeq >= s.localSeq) { return; }
    if (s.target !== model.current.target) { return; }
    const pending = writeDraft({ ...s, base: model.current.base, baseVersion: model.current.baseVersion }, signal);
    lastWrite.current = pending;
    try { await pending; }
    finally { if (lastWrite.current === pending) { lastWrite.current = null; } }
  }, [writeDraft]);

  async function commit(s: Session, signal: AbortSignal, action: WorkChange["action"], pending?: WorkspaceItem): Promise<boolean> {
    const normal = action === "edit" || action === "create";
    if (normal && !pending) {
      await persist(s, signal);
      if (signal.aborted) { return false; }
      if (model.current.localSeq === s.localSeq) { dirtyStart.current = 0; }
      if ((action === "create" && !isNewDocumentReady(s.document)) || (s.base && documentEqual(s.base, s.document))) {
        await clearWorkDraft(s.target, writerId, s.localSeq);
        if (signal.aborted || model.current.localSeq !== s.localSeq || model.current.composing) { return false; }
        update({ phase: "ready" });
        return true;
      }
    }
    if (!pending && action === "archive") {
      await archiveWorkDocument(s.target, s.document);
    }
    if (signal.aborted) { return false; }
    if (action === "split" && !targetSplit.current) { targetSplit.current = generateId("document"); }
    const draft = action === "split" ? { ...s.document, id: targetSplit.current } : s.document;
    const result = await commitWorkChange(() => live.current, {
      target: s.target, base: s.base, baseVersion: s.baseVersion, draft, action, confirmed: action === "split",
    }, () => {
      if (!signal.aborted && model.current.localSeq === s.localSeq) { update({ phase: "queued" }); }
    }, signal, pending);
    if (signal.aborted) { return false; }
    const latest = s.localSeq === model.current.localSeq;
    if (result.state === "deferred" || result.state === "queued") {
      if (result.state === "queued" && result.item) { pendingBoard.current = { session: s, action, item: result.item }; }
      if (latest) {
        update({ phase: result.state, pendingAction: !normal && result.state === "queued", error: normal ? "" : "서버에서 변경을 확인한 뒤 다시 열어 주세요." });
      }
      return normal && latest;
    }
    const card = result.item && readBoard(result.item)?.cards.find(row => row.id === s.target.cardId);
    if (!card?.document || card.document.id !== draft.id || !documentEqual(card.document, draft) || !result.item) {
      throw new WorkComparison("카드의 저장 내용을 확인할 수 없습니다.", result.item);
    }
    pendingBoard.current = null;
    const saved = card.document;
    const target = action === "split" ? { ...s.target, documentId: saved.id } : s.target;
    update({
      target, base: saved, baseVersion: result.item.version, confirmed: result.state === "applied", pendingAction: false, archived: !!card.archived, error: "",
      ...(latest ? { phase: result.state, document: saved } : {}),
      ...(action === "split" ? { links: [], history: { undo: [], redo: [] }, reviewed: false, options: [] } : {}),
    });
    if (normal && s.base) { live.current.onCacheChange?.(s.base, saved); }
    if (s.localSeq > 0) {
      while (lastWrite.current) { await lastWrite.current; }
      await clearWorkDraft(s.target, writerId, s.localSeq, normal && !latest ? { document: saved, version: result.item.version } : undefined);
    }
    if (recovered.current && latest && !signal.aborted) {
      const original = recovered.current;
      if (documentEqual(original.document, saved)) {
        await clearWorkDraft(original, original.writerId, original.localSeq);
        recovered.current = undefined;
      }
    }
    return true;
  }

  async function submit(s: Session, signal: AbortSignal, action?: "split" | "archive" | "restore") {
    const pending = pendingBoard.current;
    if (pending) {
      if (s.localSeq > pending.session.localSeq) { await persist(s, signal); }
      if (signal.aborted) { return false; }
      const done = await commit(pending.session, signal, pending.action, pending.item);
      if (signal.aborted) { return false; }
      if (pendingBoard.current) {
        if (s.localSeq === model.current.localSeq && s.localSeq > pending.session.localSeq) {
          update({ phase: "deferred", error: "앞선 변경을 확인하면 남은 입력을 저장합니다." });
        }
        return done && !action;
      }
      if (!done || action === pending.action || (!action && s.localSeq === pending.session.localSeq)) { return done; }
      s = model.current;
      if (s.composing) { return false; }
    }
    return commit(s, signal, action ?? (s.base ? "edit" : "create"));
  }

  async function save(action?: "split" | "archive" | "restore"): Promise<boolean> {
    const controller = lifetime.current;
    if (!controller || controller.signal.aborted || model.current.composing) { return false; }
    while (operation.current) {
      const pending = operation.current;
      if (model.current.deviceSeq < model.current.localSeq) {
        try { await persist(model.current, controller.signal); }
        catch (error) { report(error); return false; }
      }
      await pending;
      if (controller.signal.aborted) { return false; }
    }
    const s = model.current;
    if (s.composing || s.phase === "comparison" || s.busy || s.phase === "opening") { return false; }
    if (!pendingBoard.current && !action && (s.localSeq === 0 || ["applied", "device", "ready"].includes(s.phase))) { return true; }
    if (!live.current.enabled || s.options.length > 0 || (s.links.length > 1 && action !== "split") ||
        (s.archived && action !== "restore")) { return false; }
    if (action) { update({ busy: true }); }
    const run = submit(s, controller.signal, action).catch(error => {
      if (!controller.signal.aborted) { report(error); }
      return false;
    });
    operation.current = run;
    try { return await run; }
    finally {
      if (operation.current === run) { operation.current = null; }
      if (action && !controller.signal.aborted) { update({ busy: false }); }
    }
  }

  const saveRef = useRef(save);
  useLayoutEffect(() => { saveRef.current = save; });

  useEffect(() => {
    if (view.phase !== "editing" || view.composing) { return; }
    const delay = dirtyStart.current ? Math.min(300, Math.max(0, dirtyStart.current + 2000 - Date.now())) : 300;
    const timer = window.setTimeout(() => { void saveRef.current(); }, delay);
    return () => window.clearTimeout(timer);
  }, [view.phase, view.localSeq, view.composing]);

  useEffect(() => {
    const leave = (event: BeforeUnloadEvent) => {
      const s = model.current;
      if (s.deviceSeq < s.localSeq || s.composing) { event.preventDefault(); event.returnValue = true; }
    };
    const preserve = () => {
      if (document.visibilityState !== "hidden" || model.current.composing) { return; }
      const controller = lifetime.current;
      if (controller) { void persist(model.current, controller.signal).catch(report); }
    };
    const reconnect = () => {
      if (model.current.phase === "deferred" || model.current.phase === "queued") { void saveRef.current(); }
    };
    window.addEventListener("online", reconnect);
    window.addEventListener("beforeunload", leave);
    document.addEventListener("visibilitychange", preserve);
    return () => {
      window.removeEventListener("online", reconnect);
      window.removeEventListener("beforeunload", leave);
      document.removeEventListener("visibilitychange", preserve);
    };
  }, [report, persist]);

  async function selectLatest() {
    const s = model.current;
    const controller = lifetime.current;
    if (!controller || s.busy || s.composing) { return false; }
    update({ busy: true });
    try {
      await persist(s, controller.signal);
      const remote = await readServerBoard(s.target, controller.signal);
      if (controller.signal.aborted) { return false; }
      const current = live.current;
      const local = current.items.find(row => row.id === s.target.boardItemId) as WorkspaceItem | undefined;
      if (s.target.ownerScope !== "guest" && !remote) { throw new Error("최신 문서를 확인하려면 연결이 필요합니다."); }
      const item = remote?.item ?? local;
      const card = item && readBoard(item)?.cards.find(row => row.id === s.target.cardId);
      if (!item || !local || !card?.document || card.document.id !== s.target.documentId) {
        throw new WorkComparison("원래 문서가 없습니다. 내 초안은 별도로 보존합니다.", item);
      }
      if (remote) {
        if (!await current.acceptServerBoard?.(item, true)) { throw new Error("다른 변경이 전송 중입니다. 잠시 후 다시 시도해 주세요."); }
        if (controller.signal.aborted) { return false; }
        live.current.onConfirmed?.(local, item);
      }
      pendingBoard.current = null;
      update({
        document: card.document, base: card.document, baseVersion: item.version, archived: !!card.archived,
        links: remote?.links ?? documentLinks(current.items, card.document.id).links,
        phase: "ready", confirmed: !!remote, pendingAction: false, reviewed: false, history: { undo: [], redo: [] }, error: "", options: [], latest: undefined,
      });
      return true;
    } catch (error) {
      update({ error: explain(error) });
      return false;
    } finally { update({ busy: false }); }
  }

  async function decide(runId: string, body: {
    decisionId: string; decision: "accept" | "dismiss"; outputRevision: number; expectedBoardVersion?: number; documentHash?: string;
  }) {
    const s = model.current;
    const controller = lifetime.current;
    if (!controller || s.composing || s.busy || pendingBoard.current || operation.current || !s.base ||
      !canEdit(s) || !s.confirmed || !documentEqual(s.base, s.document) || !["applied", "ready"].includes(s.phase) ||
      (body.decision === "accept" && s.reviewed)) {
      throw new Error("편집과 동기화를 마친 뒤 제안을 확인해 주세요.");
    }
    const target = s.target;
    const previous = live.current.items.find(row => row.id === target.boardItemId) as WorkspaceItem | undefined;
    if (!previous || previous.version !== s.baseVersion) { throw new Error("최신 문서와 비교해 주세요."); }
    update({ busy: true });
    try {
      const response = await workRequest<{
        receipt: { taskId: string; boardItemId: string; cardId: string; documentId: string; boardVersion: number;
          decisionId: string; state: string; beforeHash: string; afterHash: string };
        board?: WorkspaceItem;
      }>(target.ownerScope, "/api/work-runs/" + encodeURIComponent(runId) + "/decision",
        { method: "POST", body, signal: controller.signal });
      controller.signal.throwIfAborted();
      const { receipt } = response;
      if (!receipt || receipt.decisionId !== body.decisionId || receipt.taskId !== target.taskId ||
          receipt.boardItemId !== target.boardItemId || receipt.cardId !== target.cardId || receipt.documentId !== target.documentId) {
        throw new Error("요청한 결정과 대상 문서가 다릅니다. 최신 상태를 확인해 주세요.");
      }
      if (body.decision === "dismiss") { return; }
      const item = response.board ?? (await readServerBoard(target, controller.signal))?.item;
      const card = item && readBoard(item)?.cards.find(row => row.id === target.cardId);
      if (!item || item.id !== previous.id || item.version !== receipt.boardVersion || receipt.state !== "accepted" ||
          !card?.document || card.archived || card.document.id !== target.documentId ||
          receipt.beforeHash !== await documentHash(s.document) || receipt.afterHash !== await documentHash(card.document) ||
          (live.current.items.find(row => row.id === previous.id) as WorkspaceItem | undefined)?.version !== previous.version ||
          model.current.localSeq !== s.localSeq || controller.signal.aborted ||
          !await live.current.acceptServerBoard?.(item)) {
        throw new WorkComparison("저장된 결정과 최신 문서를 비교해 주세요.", item);
      }
      controller.signal.throwIfAborted();
      live.current.onConfirmed?.(previous, item);
      live.current.onCacheChange?.(s.base, card.document);
      update({ base: card.document, document: card.document, baseVersion: item.version, phase: "applied", confirmed: true,
        history: pushHistory(s.history, s.document, card.document), reviewed: false, error: "" });
    } catch (error) {
      if (error instanceof WorkComparison) { report(error); }
      throw error;
    } finally { if (!controller.signal.aborted) { update({ busy: false }); } }
  }

  async function review() {
    const s = model.current;
    if (!s.base || s.composing || !documentEqual(s.base, s.document)) { return; }
    try {
      const hash = await documentHash(s.document);
      await setWorkReviewed(s.target, hash, !s.reviewed);
      if (model.current.document === s.document) { update({ reviewed: !s.reviewed }); }
    } catch (error) { update({ error: explain(error) }); }
  }

  function resume(draft: WorkDraft) {
    const s = model.current;
    if (!s.base || !draft.baseDocument || !documentEqual(s.base, draft.baseDocument) || draft.document.id !== s.target.documentId
      || s.archived || s.links.length > 1 || s.phase === "comparison") { return; }
    recovered.current = draft;
    update({ options: [], error: "" });
    modify(draft.document);
  }

  const readOnly = !bindings.enabled || view.phase === "opening" || view.phase === "comparison" ||
    view.options.length > 0 || view.links.length > 1 || view.archived || view.busy || !!view.pendingAction;
  return {
    view, readOnly, modify, compose, travel, save, review, selectLatest, resume, decide,
    keepCard: () => update({ options: [] }),
    warn: (error: string) => update({ error }),
    isDirty: () => model.current.localSeq > model.current.deviceSeq,
    isComposing: () => model.current.composing,
  };
}

export type WorkSession = ReturnType<typeof useWorkEditorSession>;
