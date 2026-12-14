import type { WorkspaceItem } from "../data/contracts";
import type { UnifiedData } from "../types/unified";
import { computeUserScope } from "../youtube/continuity";
import { isWorkCanvasItem, readBoard, assertBoardSize } from "./workCanvas";

export function resolveWorkspaceOwner(id: string, email?: string) {
  const legacy = computeUserScope(email);
  const isolated = { id, scope: "account_" + id };
  if (!legacy) { return isolated; }
  try {
    const key = "ct_workspace_owner:" + legacy;
    if (localStorage.getItem(key) === null) { localStorage.setItem(key, id); }
    if (localStorage.getItem(key) === id) { return { id, scope: legacy }; }
  } catch {
    return isolated;
  }
  return isolated;
}

export function saveBoardSnapshot(
  key: string, items: UnifiedData[], previous: WorkspaceItem | undefined, next: WorkspaceItem,
): UnifiedData[] {
  const board = readBoard(next);
  if (!board || (previous && next.id !== previous.id)) { throw new Error("저장할 업무 캔버스를 확인해 주세요."); }
  assertBoardSize(board, next);
  const raw = localStorage.getItem(key);
  const stored = raw === null ? [] : JSON.parse(raw);
  if (!Array.isArray(stored) || stored.some(row => !row || typeof row.id !== "string")) {
    throw new Error("기기 저장소의 기존 자료를 읽을 수 없어 변경을 보류했습니다.");
  }
  const current = stored.find(row => row.id === next.id);
  if (JSON.stringify(current) !== JSON.stringify(previous) ||
      (!previous && stored.some(row => isWorkCanvasItem(row) && row.sourceRef === board.taskId)) ||
      JSON.stringify(stored) !== JSON.stringify(items)) {
    throw new Error("다른 창에서 자료를 변경했습니다. 최신 내용을 확인한 후 다시 저장해 주세요.");
  }
  const result = previous ? items.map(row => row.id === previous.id ? next : row) : [...items, next];
  const serialized = JSON.stringify(result);
  localStorage.setItem(key, serialized);
  if (localStorage.getItem(key) !== serialized) { throw new Error("기기 저장을 확인할 수 없습니다. 다시 확인해 주세요."); }
  return result;
}
