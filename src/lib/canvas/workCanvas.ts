import type { WorkspaceItem } from "../data/contracts";
import { isWorkflowTask } from "../data/itemTypes";
import { generateId } from "../ids";
import type { UnifiedData } from "../types/unified";
import type { CanvasDocument } from "./types";

export const MAX_WORK_ASSET_BYTES = 30 * 1024 * 1024;

export interface WorkAsset {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  storage: "local";
}

export interface WorkCard {
  id: string;
  kind: "note" | "document" | "task" | "link" | "checklist" | "asset";
  title: string;
  body: string;
  x: number;
  y: number;
  url?: string;
  itemId?: string;
  document?: CanvasDocument;
  archived?: boolean;
  checked?: boolean;
  asset?: WorkAsset | Record<string, unknown>;
}

export interface WorkLink {
  from: string;
  to: string;
}

export interface WorkEvent {
  id: string;
  at: string;
  label: string;
  cardId?: string;
  actor?: "user" | "ai" | "system";
}

export interface WorkBoard {
  schema: 1;
  taskId: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  cards: WorkCard[];
  links: WorkLink[];
  events: WorkEvent[];
}

const cardKinds = new Set<unknown>(["note", "document", "task", "link", "checklist", "asset"]);
const docTypes = new Set<unknown>(["doc", "report", "email", "meeting_note", "checklist", "code"]);

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function id(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function timestamp(value: unknown): boolean {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}

function coordinate(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function httpUrl(value: unknown): value is string {
  if (typeof value !== "string" || !URL.canParse(value)) { return false; }
  const url = new URL(value);
  return url.protocol === "https:" || url.protocol === "http:";
}

export function validDocument(value: unknown): value is CanvasDocument {
  return record(value) && id(value.id) && docTypes.has(value.type)
    && typeof value.title === "string" && typeof value.content === "string"
    && timestamp(value.createdAt) && timestamp(value.updatedAt)
    && (value.sourceQuestion === undefined || typeof value.sourceQuestion === "string");
}

export function snapshotDocument(doc: CanvasDocument): CanvasDocument {
  if (!validDocument(doc)) { throw new Error("연결할 문서 원본을 확인해 주세요."); }
  const { id, title, type, content, createdAt, updatedAt, sourceQuestion } = doc;
  return { id, title, type, content, createdAt, updatedAt, ...(sourceQuestion !== undefined ? { sourceQuestion } : {}) };
}

function validCard(card: unknown): card is WorkCard {
  return record(card) && id(card.id) && cardKinds.has(card.kind)
    && typeof card.title === "string" && typeof card.body === "string"
    && coordinate(card.x) && coordinate(card.y)
    && (card.url === undefined || httpUrl(card.url))
    && (card.itemId === undefined || id(card.itemId))
    && (card.kind === "document"
      ? validDocument(card.document) && card.document.history === undefined && card.document.historyIndex === undefined
      : card.document === undefined)
    && (card.archived === undefined || typeof card.archived === "boolean")
    && (card.checked === undefined || typeof card.checked === "boolean")
    && (card.asset === undefined || record(card.asset));
}

export function isWorkBoard(value: unknown): value is WorkBoard {
  if (!record(value) || value.schema !== 1 || !id(value.taskId) || typeof value.title !== "string"
    || !timestamp(value.createdAt) || !timestamp(value.updatedAt)
    || !Array.isArray(value.cards) || !Array.isArray(value.links) || !Array.isArray(value.events)) {
    return false;
  }
  const cards = new Set<string>();
  for (const card of value.cards) {
    if (!validCard(card) || cards.has(card.id)) { return false; }
    cards.add(card.id);
  }
  const edges = new Set<string>();
  for (const link of value.links) {
    if (!record(link) || !id(link.from) || !id(link.to) || !cards.has(link.from) || !cards.has(link.to)
      || link.from === link.to) { return false; }
    const key = JSON.stringify([link.from, link.to]);
    if (edges.has(key)) { return false; }
    edges.add(key);
  }
  return value.events.every((event: unknown) => record(event) && id(event.id)
    && timestamp(event.at) && typeof event.label === "string"
    && (event.cardId === undefined || id(event.cardId))
    && (event.actor === undefined || event.actor === "user" || event.actor === "ai" || event.actor === "system"));
}

export function isWorkCanvasItem(item: Partial<WorkspaceItem>): boolean {
  const attributes = item.attributes;
  return record(attributes) && Object.hasOwn(attributes, "workCanvas");
}

export function readBoard(item: UnifiedData): WorkBoard | null {
  const parent = item as WorkspaceItem;
  const board = parent.attributes?.workCanvas;
  if (!isWorkBoard(board) || !id(item.id) || item.id.length > 240 || parent.deletedAt
    || parent.source !== "manual" || parent.itemType !== "note" || parent.sourceRef !== board.taskId
    || parent.aiPolicy !== "disabled" || parent.privacyScope !== "cloud_private"
    || !Number.isSafeInteger(parent.version) || parent.version < 1) { return null; }
  return board;
}

export function boardFits(board: WorkBoard): boolean {
  return new TextEncoder().encode(JSON.stringify(board)).byteLength <= 210_000;
}

export function assertBoardSize(board: WorkBoard, payload: unknown): void {
  if (!boardFits(board)) { throw new Error("캔버스가 210,000바이트를 넘습니다. 문서를 분리하거나 내보내 주세요."); }
  if (JSON.stringify(payload).length > 262_144) {
    throw new Error("동기화 요청이 262,144자를 넘습니다. 내용을 나누거나 내보내 주세요.");
  }
}

export function createBoardItem(task: UnifiedData, items: UnifiedData[]): WorkspaceItem {
  if (!id(task.id) || !isWorkflowTask(task) || isWorkCanvasItem(task) || (task as WorkspaceItem).deletedAt) {
    throw new Error("캔버스를 만들 업무를 다시 선택해 주세요.");
  }
  const candidate = "work-canvas:" + task.id;
  if (items.some((item) => isWorkCanvasItem(item) && ((item as WorkspaceItem).sourceRef === task.id || item.id === candidate))) {
    throw new Error("기존 캔버스가 있습니다. 해당 업무의 캔버스를 확인해 주세요.");
  }
  const now = new Date().toISOString();
  const board: WorkBoard = {
    schema: 1, taskId: task.id, title: task.title, createdAt: now, updatedAt: now, cards: [], links: [], events: [],
  };
  const item: WorkspaceItem = {
    id: candidate.length <= 240 && !items.some((row) => row.id === candidate) ? candidate : generateId("work-canvas"),
    source: "manual", itemType: "note", sourceRef: task.id, privacyScope: "cloud_private", aiPolicy: "disabled",
    title: task.title, content: "", created_at: now, updatedAt: now, version: 1, author: { name: "나" },
    url: "", status: "pending", attributes: { workCanvas: board },
  };
  assertBoardSize(board, item);
  return item;
}

export function withBoard(item: WorkspaceItem, board: WorkBoard): WorkspaceItem {
  const previous = readBoard(item);
  if (!previous || !isWorkBoard(board) || previous.taskId !== board.taskId || previous.createdAt !== board.createdAt) {
    throw new Error("캔버스 정보가 일치하지 않습니다. 원본과 저장할 업무를 확인해 주세요.");
  }
  const next = { ...item, updatedAt: board.updatedAt, attributes: { ...item.attributes, workCanvas: board } };
  assertBoardSize(board, next);
  return next;
}

function changed(board: WorkBoard, patch: Partial<Pick<WorkBoard, "cards" | "links">>, label: string, cardId: string): WorkBoard {
  const at = new Date().toISOString();
  const event: WorkEvent = { id: generateId("event"), at, label, cardId, actor: "user" };
  return { ...board, ...patch, updatedAt: at, events: [...board.events, event] };
}

function requireCard(board: WorkBoard, cardId: string): WorkCard {
  const card = board.cards.find((item) => item.id === cardId);
  if (!card) { throw new Error("카드를 찾을 수 없습니다. 캔버스를 다시 열어 주세요."); }
  return card;
}

type NewCard = Pick<WorkCard, "title" | "kind">
  & Partial<Pick<WorkCard, "id" | "x" | "y" | "body" | "checked" | "document" | "itemId" | "url">>
  & { asset?: WorkAsset };

function freePosition(cards: WorkCard[]) {
  const occupied = new Set(cards.map(({ x, y }) => Math.round((x - 32) / 324) + "," + Math.round((y - 32) / 242)));
  let slot = 0;
  while (occupied.has((slot % 2) + "," + Math.floor(slot / 2))) { slot++; }
  return { x: 32 + (slot % 2) * 324, y: 32 + Math.floor(slot / 2) * 242 };
}

export function addWorkCard(board: WorkBoard, data: NewCard): WorkBoard {
  if (data.url !== undefined && !httpUrl(data.url)) { throw new Error("HTTP 또는 HTTPS 링크를 입력해 주세요."); }
  if (data.kind === "link" && !data.url && !data.itemId) { throw new Error("연결할 링크나 자료를 선택해 주세요."); }
  if (data.document && board.cards.some((card) => card.document?.id === data.document?.id)) {
    throw new Error("이 문서는 이미 캔버스에 연결되어 있습니다.");
  }
  const position = freePosition(board.cards);
  const card: WorkCard = {
    id: data.id ?? generateId("work-card"), kind: data.kind, title: data.title, body: data.body ?? "",
    x: data.x ?? position.x, y: data.y ?? position.y,
  };
  if (data.url !== undefined) { card.url = data.url; }
  if (data.itemId !== undefined) { card.itemId = data.itemId; }
  if (data.kind === "checklist") { card.checked = data.checked ?? false; }
  if (data.document) { card.document = snapshotDocument(data.document); }
  if (data.asset) {
    const { id: assetId, name, mimeType, size, storage } = data.asset;
    if (data.kind !== "asset" || !id(assetId) || typeof name !== "string" || typeof mimeType !== "string"
      || storage !== "local" || !Number.isSafeInteger(size) || size < 0 || size > MAX_WORK_ASSET_BYTES) {
      throw new Error("첨부 파일 정보와 크기를 확인해 주세요.");
    }
    card.asset = { id: assetId, name, mimeType, size, storage };
  }
  if (!validCard(card) || board.cards.some((entry) => entry.id === card.id)) {
    throw new Error("카드의 식별자, 위치, 자료를 확인해 주세요.");
  }
  return changed(board, { cards: [...board.cards, card] }, "카드 추가", card.id);
}

export function moveWorkCard(board: WorkBoard, cardId: string, x: number, y: number): WorkBoard {
  if (!coordinate(x) || !coordinate(y)) { throw new Error("카드 위치는 0 이상의 유한한 숫자여야 합니다."); }
  const card = requireCard(board, cardId);
  if (card.x === x && card.y === y) { return board; }
  const cards = board.cards.map((item) => item.id === cardId ? { ...item, x, y } : item);
  return changed(board, { cards }, "카드 이동", cardId);
}

export function removeWorkCard(board: WorkBoard, cardId: string): WorkBoard {
  requireCard(board, cardId);
  const cards = board.cards.filter((card) => card.id !== cardId);
  const links = board.links.filter((link) => link.from !== cardId && link.to !== cardId);
  return changed(board, { cards, links }, "카드 제거", cardId);
}

export function connectWorkCards(board: WorkBoard, from: string, to: string): WorkBoard {
  requireCard(board, from);
  requireCard(board, to);
  if (from === to) { throw new Error("다른 카드를 선택해 주세요."); }
  if (board.links.some((link) => link.from === from && link.to === to)) {
    throw new Error("이미 연결된 카드입니다.");
  }
  return changed(board, { links: [...board.links, { from, to }] }, "카드 연결", from);
}

export function toggleWorkCheck(board: WorkBoard, cardId: string): WorkBoard {
  const card = requireCard(board, cardId);
  if (card.kind !== "checklist") { throw new Error("체크리스트 카드를 선택해 주세요."); }
  const cards = board.cards.map((item) => item.id === cardId ? { ...item, checked: !item.checked } : item);
  return changed(board, { cards }, card.checked ? "체크 해제" : "체크 완료", cardId);
}
