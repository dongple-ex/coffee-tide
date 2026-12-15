import type { BoardSyncResult } from "@/app/hooks/useCloudSync";
import type { WorkspaceItem } from "../data/contracts";
import type { UnifiedData } from "../types/unified";
import { getSyncConflictFields } from "../sync/merge";
import type { CanvasDocument } from "./types";
import type { WorkReference } from "./workAccess";
import { readBoard } from "./workCanvas";
import { applyWorkChange, documentEqual, documentLinks, type WorkChange, type WorkTarget } from "./workEditor";

export interface WorkBindings {
  ownerScope: string;
  items: UnifiedData[];
  tasks: UnifiedData[];
  enabled: boolean;
  onSave: (previous: WorkspaceItem | undefined, next: WorkspaceItem) => void;
  syncBoard?: (previous: WorkspaceItem, next: WorkspaceItem, queued: () => void, confirmedWrite?: () => Promise<WorkspaceItem>) => Promise<BoardSyncResult>;
  acceptServerBoard?: (item: WorkspaceItem, resolve?: boolean) => Promise<boolean>;
  onConfirmed?: (sent: WorkspaceItem, serverItem: WorkspaceItem) => void;
  onCacheChange?: (base: CanvasDocument, document: CanvasDocument) => void;
}

export interface BoardSnapshot {
  item: WorkspaceItem;
  links: WorkReference[];
}

export class WorkComparison extends Error {
  constructor(message: string, readonly latest?: WorkspaceItem) { super(message); }
}

export function editingItems(context: WorkBindings, target: WorkTarget): UnifiedData[] {
  const task = context.tasks.find(item => item.id === target.taskId);
  if (!task || context.ownerScope !== target.ownerScope) { throw new WorkComparison("업무 또는 계정이 바뀌었습니다."); }
  return context.items.some(row => row.id === task.id) ? context.items : [task, ...context.items];
}

export async function readServerBoard(target: WorkTarget, signal?: AbortSignal, denied?: (status: number) => never): Promise<BoardSnapshot | null> {
  if (target.ownerScope === "guest" || !navigator.onLine) { return null; }
  const { taskId, boardItemId, cardId, documentId } = target;
  let response: Response;
  try {
    response = await fetch("/api/sync/board", {
      method: "POST", cache: "no-store", signal,
      headers: { "Content-Type": "application/json", "x-ct-owner": target.ownerScope },
      body: JSON.stringify({ taskId, boardItemId, cardId, documentId }),
    });
  } catch (error) {
    if (signal?.aborted) { throw error; }
    return null;
  }
  if (denied && [401, 403, 404, 410].includes(response.status)) { denied(response.status); }
  if (response.status === 410) { throw new WorkComparison("업무 또는 보드가 삭제되어 기기 초안만 보존합니다."); }
  if (response.status === 401) { throw new Error("로그인한 계정을 다시 확인해 주세요."); }
  if (response.status === 403 || response.status === 400) { throw new Error("문서를 열 수 있는 권한과 업무 정보를 확인해 주세요."); }
  if (!response.ok) { return null; }
  const value: BoardSnapshot = await response.json();
  if (value.item?.id !== boardItemId || readBoard(value.item)?.taskId !== taskId || !Array.isArray(value.links)) {
    throw new Error("서버에서 확인한 업무가 다릅니다. 문서를 다시 열어 주세요.");
  }
  return value;
}

function checkLinks({ item, links }: BoardSnapshot, change: WorkChange) {
  const { target, action } = change;
  if (action === "create") {
    if (links.length && !links.every(link => link.boardItemId === item.id && link.cardId === target.cardId)) {
      throw new WorkComparison("새 문서 ID가 다른 카드에 연결되어 있습니다.", item);
    }
    return;
  }
  if (!links.some(link => link.boardItemId === item.id && link.cardId === target.cardId)
      || (action !== "split" && links.length !== 1)) {
    throw new WorkComparison("문서 연결이 달라졌습니다. 업무와 카드를 다시 비교해 주세요.", item);
  }
}

export async function commitWorkChange(
  current: () => WorkBindings, change: WorkChange, queued: () => void, signal: AbortSignal, pending?: WorkspaceItem,
): Promise<{ state: "device" | "deferred" | "queued" | "applied"; item?: WorkspaceItem }> {
  const { target } = change;
  const guest = target.ownerScope === "guest";
  let rebased = false;
  for (;;) {
    const snapshot = guest ? null : await readServerBoard(target, signal);
    if (signal.aborted) { throw new Error("편집을 종료했습니다."); }
    const context = current();
    if (!context.enabled) { throw new Error("캔버스 편집이 꺼져 있습니다."); }
    const items = editingItems(context, target);
    const local = items.find(row => row.id === target.boardItemId) as WorkspaceItem | undefined;
    const board = local && readBoard(local);
    if (!local || !board || board.taskId !== target.taskId) { throw new WorkComparison("원래 캔버스를 찾을 수 없습니다."); }
    if (!guest && !snapshot) { return { state: "deferred" }; }
    if (snapshot) {
      if (pending && getSyncConflictFields(local, pending).length && getSyncConflictFields(local, snapshot.item).length) {
        throw new WorkComparison("다른 창의 대기 중인 변경이 있습니다. 최신본을 비교해 주세요.", snapshot.item);
      }
      const splitConfirmed = change.action === "split" && pending && !getSyncConflictFields(snapshot.item, pending).length;
      if (!splitConfirmed) { checkLinks(snapshot, change); }
      if (readBoard(snapshot.item)?.createdAt !== board.createdAt || snapshot.item.version < local.version) {
        throw new WorkComparison("보드 기준이 바뀌었습니다. 최신 상태를 확인해 주세요.", snapshot.item);
      }
    }
    const source = snapshot?.item ?? local;
    const card = readBoard(source)?.cards.find(row => row.id === target.cardId);
    if (card?.document?.id === change.draft.id && documentEqual(card.document, change.draft)
        && !!card.archived === (change.action === "archive") && (change.action !== "split" || (pending && !getSyncConflictFields(source, pending).length))) {
      if (snapshot && (pending || local.version !== source.version || getSyncConflictFields(local, source).length)) {
        if (!await context.acceptServerBoard?.(source)) { throw new WorkComparison("대기 중인 변경이 있습니다.", source); }
        current().onConfirmed?.(local, source);
      }
      return { state: guest ? "device" : "applied", item: source };
    }
    const moved = source.version !== change.baseVersion;
    if (moved && change.action !== "edit") { throw new WorkComparison("저장할 보드의 버전이 바뀌었습니다.", source); }
    if (moved && rebased) { throw new WorkComparison("보드가 다시 변경됐습니다. 내 초안과 최신본을 비교해 주세요.", source); }
    if (moved) { rebased = true; }
    if (!guest && !moved && getSyncConflictFields(local, source).length && !rebased && !pending) {
      throw new WorkComparison("다른 창에 아직 동기화되지 않은 변경이 있습니다.", source);
    }
    const rows = items.map(row => row.id === source.id ? source : row);
    if (change.action === "edit" && documentLinks(rows, target.documentId).status !== "single") {
      throw new WorkComparison("문서의 단일 연결을 확인할 수 없습니다.", source);
    }
    let next: WorkspaceItem;
    try {
      const candidate = applyWorkChange(rows, target.ownerScope, change);
      next = pending && !moved ? pending : candidate;
    } catch (error) {
      if (error instanceof Error && /210,000|262,144/.test(error.message)) { throw error; }
      throw new WorkComparison(error instanceof Error ? error.message : "원래 문서가 변경되었습니다.", source);
    }
    if (next !== local && next !== pending) { context.onSave(local, next); }
    if (guest) { return { state: "device", item: next }; }
    if (!context.syncBoard) { throw new Error("동기화 연결을 확인해 주세요."); }
    const result = await context.syncBoard(source, next, queued);
    if (signal.aborted) { throw new Error("편집을 종료했습니다."); }
    if (result.status === "queued") { return { state: "queued", item: next }; }
    if (result.status === "applied" && result.serverItem && result.serverItem.id === next.id
        && result.serverItem.version > source.version && !getSyncConflictFields(next, result.serverItem).length) {
      current().onConfirmed?.(next, result.serverItem);
      return { state: "applied", item: result.serverItem };
    }
    if (result.status !== "conflict") { throw new Error(result.error ?? "서버에서 변경을 확인하지 못했습니다."); }
    const conflict = result.serverItem;
    const latest = conflict && readBoard(conflict)?.cards.find(row => row.id === target.cardId);
    if (rebased || change.action !== "edit" || !conflict || !latest?.document || latest.archived
        || latest.document.id !== target.documentId || !change.base || !documentEqual(latest.document, change.base)) {
      throw new WorkComparison("다른 기기의 변경이 있습니다. 내 초안과 최신본을 비교해 주세요.", conflict);
    }
    rebased = true;
    change = { ...change, retry: true, baseVersion: conflict.version };
  }
}
