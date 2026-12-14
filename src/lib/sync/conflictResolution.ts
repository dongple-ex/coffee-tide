import type { WorkspaceItem } from "../data/contracts";
import { generateId } from "../ids";
import { assertBoardSize, isWorkCanvasItem, readBoard, type WorkBoard } from "../canvas/workCanvas";
import { getSyncConflictFields } from "./merge";
import type { MutationOperation, SyncConflict, SyncConflictChoice } from "./contracts";

export interface ConflictResolutionMutationDraft {
  itemId: string;
  operation: MutationOperation;
  baseVersion?: number;
  payload?: Partial<WorkspaceItem>;
}

export interface ConflictResolutionPlan {
  items: WorkspaceItem[];
  mutation?: ConflictResolutionMutationDraft;
}

function canKeepLocal(local: WorkBoard, server: WorkBoard): boolean {
  if (local.taskId !== server.taskId || local.createdAt !== server.createdAt || local.cards.length !== server.cards.length) {
    return false;
  }
  const cards = new Map(server.cards.map(card => [card.id, card]));
  return local.cards.every(card => {
    const other = cards.get(card.id);
    if (!other || card.kind !== other.kind || Boolean(card.archived) !== Boolean(other.archived)) { return false; }
    const a = card.document;
    const b = other.document;
    return a?.id === b?.id && a?.type === b?.type && a?.title === b?.title && a?.content === b?.content;
  });
}

function copyBoard(board: WorkBoard, now: string): WorkBoard {
  const cards = new Map<string, string>();
  const documents = new Map<string, string>();
  function copyId(mapping: Map<string, string>, id: string) {
    if (!mapping.has(id)) { mapping.set(id, generateId("sync-copy")); }
    return mapping.get(id)!;
  }
  return {
    ...board, createdAt: now, updatedAt: now,
    cards: board.cards.map(card => ({
      ...card, id: copyId(cards, card.id),
      ...(card.document ? { document: { ...card.document, id: copyId(documents, card.document.id) } } : {}),
    })),
    links: board.links.map(link => ({ ...link, from: copyId(cards, link.from), to: copyId(cards, link.to) })),
    events: board.events.map(event => ({
      ...event, id: generateId("sync-event"),
      ...(event.cardId ? { cardId: copyId(cards, event.cardId) } : {}),
    })),
  };
}

export function buildConflictResolutionPlan(
  currentItems: WorkspaceItem[],
  choice: SyncConflictChoice,
  conflict: SyncConflict,
  options: { now: string; copyId: string }
): ConflictResolutionPlan {
  const map = new Map(currentItems.map((item) => [item.id, item]));
  const canvas = isWorkCanvasItem(conflict.localItem) || isWorkCanvasItem(conflict.serverItem);
  const board = canvas ? readBoard(conflict.localItem) : null;
  if (canvas) {
    const current = map.get(conflict.itemId);
    const server = readBoard(conflict.serverItem);
    if (!current || conflict.serverItem.id !== conflict.itemId || conflict.localItem.id !== conflict.itemId ||
        !board || getSyncConflictFields(current, conflict.localItem).length ||
        (!server && !conflict.serverItem.deletedAt && choice !== "keep_both")) {
      throw new Error("원본 캔버스 또는 저장 상태가 변경되었습니다. 최신본을 다시 비교해 주세요.");
    }
    if (choice === "keep_local" && (!server || !canKeepLocal(board, server))) {
      throw new Error("문서 또는 카드가 변경되었습니다. 최신본을 선택하거나 두 버전을 별도로 보존해 주세요.");
    }
  }

  if (choice === "keep_server") {
    if (conflict.serverItem.deletedAt) map.delete(conflict.itemId);
    else map.set(conflict.itemId, conflict.serverItem);
    return { items: Array.from(map.values()) };
  }

  if (choice === "keep_local") {
    const local: WorkspaceItem = {
      ...conflict.localItem,
      version: conflict.serverItem.version + (canvas ? 0 : 1),
      updatedAt: options.now,
      deletedAt: undefined,
    };
    map.set(local.id, local);
    return {
      items: Array.from(map.values()),
      mutation: {
        itemId: local.id,
        operation: "update",
        baseVersion: conflict.serverItem.version,
        payload: local,
      },
    };
  }

  if (!conflict.serverItem.deletedAt) map.set(conflict.itemId, conflict.serverItem);
  else map.delete(conflict.itemId);
  if (map.has(options.copyId) || options.copyId === conflict.itemId) {
    throw new Error("사본 ID가 이미 사용 중입니다. 다시 시도해 주세요.");
  }
  const copied = board && copyBoard(board, options.now);
  const copy: WorkspaceItem = {
    ...conflict.localItem,
    id: options.copyId,
    title: `${conflict.localItem.title} (이 기기 사본)`,
    version: 1,
    created_at: options.now,
    updatedAt: options.now,
    deletedAt: undefined,
    attributes: {
      ...(conflict.localItem.attributes ?? {}),
      conflictSourceId: conflict.itemId,
      ...(copied ? { workCanvas: copied } : {}),
    },
  };
  if (copied) { assertBoardSize(copied, copy); }
  map.set(copy.id, copy);
  return {
    items: Array.from(map.values()),
    mutation: {
      itemId: copy.id,
      operation: "create",
      payload: copy,
    },
  };
}
