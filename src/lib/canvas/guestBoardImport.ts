import { loadManualState } from "@/app/hooks/useManualItems";
import { getIndexedDb } from "../browser/workspaceDb";
import type { WorkspaceItem } from "../data/contracts";
import { isWorkflowTask } from "../data/itemTypes";
import { generateId } from "../ids";
import type { UnifiedData } from "../types/unified";
import {
  createBoardItem, isWorkCanvasItem, readBoard, snapshotDocument, withBoard,
  type WorkAsset, type WorkBoard, type WorkCard,
} from "./workCanvas";
import { readWorkAsset, saveWorkAsset } from "./workCanvasAssets";
import { documentHash } from "./workEditor";

interface ImportOptions {
  ownerScope: string;
  guestBoardItemId: string;
  targetTask: UnifiedData;
  items: UnifiedData[];
  confirmed: boolean;
  commit?: (item: WorkspaceItem) => void;
}

export interface GuestBoardMap {
  tasks: Record<string, string>;
  boards: Record<string, string>;
  cards: Record<string, string>;
  documents: Record<string, string>;
  assets: Record<string, string>;
}

function guestBoard(id: string) {
  const guest = loadManualState("guest");
  if (guest.error) { throw new Error(guest.error); }
  const parents = guest.items.filter((item) => item.id === id);
  const board = parents.length === 1 ? readBoard(parents[0]) : null;
  if (!board) { throw new Error("가져올 게스트 캔버스와 버전을 다시 확인해 주세요."); }
  const tasks = guest.items.filter((item) => item.id === board.taskId);
  if (tasks.length !== 1 || !isWorkflowTask(tasks[0]) || isWorkCanvasItem(tasks[0]) || (tasks[0] as WorkspaceItem).deletedAt) {
    throw new Error("원래 게스트 업무를 찾을 수 없습니다. 업무와 캔버스를 다시 확인해 주세요.");
  }
  return { board, version: (parents[0] as WorkspaceItem).version };
}

function mappedId(mapping: Map<string, string>, id: string) {
  if (!mapping.has(id)) { mapping.set(id, generateId("import")); }
  return mapping.get(id)!;
}

async function fileHash(file: File) {
  const bytes = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
  return new Uint8Array(bytes).join(",");
}

async function copyAsset(
  ownerScope: string, card: WorkCard, copies: Map<string, WorkAsset>
): Promise<WorkAsset> {
  const source = card.asset;
  if (!source || source.storage !== "local" || typeof source.id !== "string" || !source.id) {
    throw new Error("첨부 형식을 확인할 수 없어 게스트 캔버스를 유지했습니다.");
  }
  const file = await readWorkAsset("guest", source.id);
  if (!file || file.name !== source.name || file.type !== source.mimeType || file.size !== source.size) {
    throw new Error("게스트 첨부 원본이 저장된 기기에서 다시 시도해 주세요.");
  }
  const existing = copies.get(source.id);
  if (existing) { return existing; }
  const copied = await saveWorkAsset(ownerScope, file);
  copies.set(source.id, copied);
  const restored = await readWorkAsset(ownerScope, copied.id);
  if (!restored || restored.name !== file.name || restored.size !== file.size ||
      restored.type !== file.type || await fileHash(restored) !== await fileHash(file)) {
    throw new Error("첨부 사본을 검증하지 못했습니다. 게스트 원본은 유지했습니다.");
  }
  return copied;
}

async function removeCopies(ownerScope: string, copies: Map<string, WorkAsset>) {
  if (!copies.size) { return; }
  const db = await getIndexedDb(ownerScope);
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction("local_assets", "readwrite");
    const store = tx.objectStore("local_assets");
    for (const asset of copies.values()) {
      const request = store.get(asset.id);
      request.onsuccess = () => {
        if (request.result?.ownerScope === ownerScope) { store.delete(asset.id); }
      };
    }
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error("가져오지 못한 첨부 사본을 정리하지 못했습니다."));
  });
}

export async function importGuestBoard(options: ImportOptions): Promise<{ item: WorkspaceItem; map: GuestBoardMap }> {
  const { ownerScope, guestBoardItemId, targetTask, items } = options;
  if (options.confirmed !== true || !ownerScope.trim() || ownerScope.trim() !== ownerScope || ownerScope === "guest") {
    throw new Error("복사할 계정과 대상 업무를 먼저 확인해 주세요.");
  }
  const matches = items.filter((item) => item.id === targetTask.id);
  if (matches.length !== 1 || matches[0].title !== targetTask.title) {
    throw new Error("계정에 저장된 업무 한 건을 다시 선택해 주세요.");
  }
  const original = guestBoard(guestBoardItemId);
  const source = original.board;
  const parent = { ...createBoardItem(matches[0], items), id: generateId("work-canvas") };
  if (parent.id === guestBoardItemId || items.some((item) => item.id === parent.id)) {
    throw new Error("겹치지 않는 캔버스 ID를 만들지 못했습니다. 다시 시도해 주세요.");
  }
  const cardIds = new Map<string, string>();
  const documentIds = new Map<string, string>();
  const copies = new Map<string, WorkAsset>();
  const cards: WorkCard[] = [];
  try {
    for (const card of source.cards) {
      if (card.itemId && card.itemId !== source.taskId) {
        throw new Error("다른 게스트 자료와의 연결을 확인해야 합니다. 해당 자료를 다른 계정에 자동 연결하지 않습니다.");
      }
      const next = { ...card, id: mappedId(cardIds, card.id) };
      if (card.itemId) { next.itemId = targetTask.id; }
      if (card.document) {
        const id = mappedId(documentIds, card.document.id);
        next.document = { ...snapshotDocument(card.document), id };
        if (await documentHash(next.document) !== await documentHash(card.document)) {
          throw new Error("문서 사본의 지문이 원본과 다릅니다.");
        }
      }
      if (card.kind === "asset" || card.asset) { next.asset = await copyAsset(ownerScope, card, copies); }
      cards.push(next);
    }
    const board: WorkBoard = {
      ...source, taskId: targetTask.id, title: targetTask.title, cards,
      createdAt: parent.created_at, updatedAt: parent.updatedAt,
      links: source.links.map((link) => ({ ...link, from: cardIds.get(link.from)!, to: cardIds.get(link.to)! })),
      events: source.events.map((event) => ({
        ...event, id: generateId("event"), ...(event.cardId ? { cardId: mappedId(cardIds, event.cardId) } : {}),
      })),
    };
    const item = withBoard(parent, board);
    if (JSON.stringify(guestBoard(guestBoardItemId)) !== JSON.stringify(original)) {
      throw new Error("게스트 캔버스가 변경되었습니다. 내용을 다시 확인해 주세요.");
    }
    const map: GuestBoardMap = {
      tasks: { [source.taskId]: targetTask.id }, boards: { [guestBoardItemId]: item.id },
      cards: Object.fromEntries(cardIds), documents: Object.fromEntries(documentIds),
      assets: Object.fromEntries(Array.from(copies, ([id, copy]) => [id, copy.id])),
    };
    await options.commit?.(item);
    return { item, map };
  } catch (error) {
    await removeCopies(ownerScope, copies);
    throw error;
  }
}
