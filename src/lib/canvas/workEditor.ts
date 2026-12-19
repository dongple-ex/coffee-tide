import type { WorkspaceItem } from "../data/contracts";
import { isWorkflowTask } from "../data/itemTypes";
import { generateId } from "../ids";
import type { UnifiedData } from "../types/unified";
import type { CanvasDocument } from "./types";
import {
  addWorkCard, isWorkCanvasItem, readBoard, validDocument, withBoard,
  type WorkBoard, type WorkCard, type WorkEvent,
} from "./workCanvas";

export interface WorkTarget {
  ownerScope: string;
  taskId: string;
  boardItemId: string;
  cardId: string;
  documentId: string;
}

export interface WorkChange {
  target: WorkTarget;
  baseVersion: number;
  base: CanvasDocument | null;
  draft: CanvasDocument;
  action: "edit" | "create" | "split" | "archive" | "restore";
  complete?: boolean;
  retry?: boolean;
  confirmed?: boolean;
  defaultTitle?: string;
}

interface DocumentLink {
  taskId: string;
  boardItemId: string;
  cardId: string;
  title: string;
  archived: boolean;
}

export async function documentHash(doc: CanvasDocument): Promise<string> {
  const input = new TextEncoder().encode(JSON.stringify([doc.title, doc.type, doc.content]));
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", input));
  return Array.from(bytes, value => value.toString(16).padStart(2, "0")).join("");
}

export function documentEqual(a: CanvasDocument, b: CanvasDocument): boolean {
  return a.title === b.title && a.type === b.type && a.content === b.content;
}

function validId(value: string): boolean {
  return typeof value === "string" && value.trim().length > 0 && value.length <= 240;
}

function targetBoard(items: UnifiedData[], target: WorkTarget, ownerScope: string) {
  if (!ownerScope || target.ownerScope !== ownerScope ||
    ![target.taskId, target.boardItemId, target.cardId, target.documentId].every(validId)) { return null; }
  const tasks = items.filter(item => item.id === target.taskId);
  if (tasks.length !== 1 || !isWorkflowTask(tasks[0]) || isWorkCanvasItem(tasks[0]) || (tasks[0] as WorkspaceItem).deletedAt) {
    return null;
  }
  const parents = items.filter(item => item.id === target.boardItemId);
  if (parents.length !== 1) { return null; }
  const item = parents[0] as WorkspaceItem;
  const board = readBoard(item);
  return board?.taskId === target.taskId ? { item, board } : null;
}

export function findWorkDocument(items: UnifiedData[], target: WorkTarget, ownerScope: string) {
  const found = targetBoard(items, target, ownerScope);
  if (!found) { return null; }
  const card = found.board.cards.find(entry => entry.id === target.cardId);
  if (!card?.document || card.document.id !== target.documentId) { return null; }
  return { ...found, card, document: card.document };
}

export function documentLinks(items: UnifiedData[], documentId: string, complete = true): {
  status: "single" | "shared" | "unknown" | "missing";
  links: DocumentLink[];
} {
  const links: DocumentLink[] = [];
  let known = complete && validId(documentId);
  const seen = new Set<string>();
  for (const item of items) {
    if (!isWorkCanvasItem(item) || (item as WorkspaceItem).deletedAt) { continue; }
    const board = readBoard(item);
    if (!board || seen.has(item.id)) { known = false; continue; }
    seen.add(item.id);
    for (const card of board.cards) {
      if (card.document?.id !== documentId) { continue; }
      links.push({
        taskId: board.taskId, boardItemId: item.id, cardId: card.id, title: item.title, archived: Boolean(card.archived),
      });
    }
  }
  return { links, status: links.length > 1 ? "shared" : !known ? "unknown" : links.length ? "single" : "missing" };
}

export function isNewDocumentReady(draft: CanvasDocument, defaultTitle = "새 문서"): boolean {
  return Boolean(draft.content.trim() || (draft.title.trim() && draft.title !== defaultTitle));
}

function addDocument(items: UnifiedData[], item: WorkspaceItem, board: WorkBoard, change: WorkChange): WorkspaceItem {
  const { target, draft, baseVersion } = change;
  if (change.base !== null || draft.id !== target.documentId || !isNewDocumentReady(draft, change.defaultTitle)) {
    throw new Error("새 문서의 제목이나 내용을 입력한 후 다시 저장해 주세요.");
  }
  const same = board.cards.find(card => card.id === target.cardId);
  if (same?.document?.id === draft.id && !same.archived && documentEqual(same.document, draft)) { return item; }
  if (same || documentLinks(items, draft.id).links.length || baseVersion !== item.version) {
    throw new Error("원래 캔버스가 변경되었습니다. 새 문서를 저장할 위치를 다시 선택해 주세요.");
  }
  return withBoard(item, addWorkCard(board, { kind: "document", id: target.cardId, title: draft.title, document: draft }));
}

const labels = { edit: "문서 수정", split: "문서 분리", archive: "문서 보관", restore: "문서 복원" };

export function applyWorkChange(items: UnifiedData[], ownerScope: string, change: WorkChange): WorkspaceItem {
  const { target, baseVersion, base, draft, action } = change;
  const found = targetBoard(items, target, ownerScope);
  if (!found || !validDocument(draft) || !Number.isSafeInteger(baseVersion) || baseVersion < 1) {
    throw new Error("계정과 업무, 원본 캔버스 및 문서 정보를 다시 확인해 주세요.");
  }
  const { item, board } = found;
  if (item.version < baseVersion || (item.version !== baseVersion && (change.retry || action !== "edit"))) {
    throw new Error("캔버스 버전이 달라졌습니다. 내 초안과 최신본을 비교해 주세요.");
  }
  if (action === "create") { return addDocument(items, item, board, change); }
  const card = board.cards.find(entry => entry.id === target.cardId);
  const original = card?.document;
  if (!original || !card || !validDocument(base) || base.id !== target.documentId ||
    !documentEqual(original, base) || Boolean(card.archived) !== (action === "restore")) {
    throw new Error("원래 카드나 문서 또는 보관 상태가 달라졌습니다. 내 초안과 최신본을 비교해 주세요.");
  }
  if (action === "split") {
    if (!change.confirmed || !validId(draft.id) || draft.id === target.documentId || !documentEqual(draft, base)) {
      throw new Error("기존 카드의 문서만 새 ID로 분리할지 확인해 주세요.");
    }
    if (original.id === draft.id) { return item; }
    if (documentLinks(items, draft.id).links.length) { throw new Error("이미 연결된 문서 ID입니다."); }
  } else if (draft.id !== target.documentId || documentLinks(items, target.documentId, change.complete).status !== "single") {
    throw new Error("단일 연결을 확인할 수 없습니다. 연결을 확인하거나 이 업무에서 따로 편집해 주세요.");
  }
  if (original.id !== target.documentId) {
    throw new Error("연결된 문서가 변경되었습니다. 원래 초안을 확인해 주세요.");
  }
  if (action === "edit" && documentEqual(draft, original)) { return item; }
  if ((action === "archive" || action === "restore") && !documentEqual(draft, original)) {
    throw new Error("수정한 내용을 먼저 저장하거나 별도 사본으로 보존해 주세요.");
  }
  const at = new Date().toISOString();
  let updated: WorkCard;
  switch (action) {
    case "edit":
      updated = {
        ...card, title: draft.title,
        document: { ...original, title: draft.title, type: draft.type, content: draft.content, updatedAt: at },
      };
      break;
    case "split":
      updated = { ...card, document: { ...original, id: draft.id } };
      break;
    case "archive":
    case "restore":
      updated = { ...card, archived: action === "archive" };
      break;
    default:
      throw new Error("지원하지 않는 문서 변경입니다.");
  }
  const event: WorkEvent = { id: generateId("event"), at, cardId: card.id, label: labels[action], actor: "user" };
  return withBoard(item, {
    ...board, updatedAt: at, cards: board.cards.map(entry => entry === card ? updated : entry), events: [...board.events, event],
  });
}
