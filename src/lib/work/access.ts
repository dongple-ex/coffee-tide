import "server-only";
import { canItemBeSentToCloudAi } from "../knowledge/policy";
import { isWorkflowTask } from "../data/itemTypes";
import { isWorkCanvasItem, readBoard, type WorkBoard } from "../canvas/workCanvas";
import { workReferences } from "../canvas/workAccess";
import { documentHash } from "../canvas/workEditor";
import { safeRange } from "../canvas/workEditorText";
import { ensure, found, literal, POLICY_VERSION, sha, WorkError, type Data } from "./protocol";
import { available, type WorkStore } from "./store";
import type { Reference, RunScope, Selection, Source } from "./records";
import { prepareWorkInput } from "./provider";

export async function taskBoard(tx: WorkStore, taskId: string, boardItemId: string) {
  await tx.load([taskId, boardItemId]);
  const task = await tx.item(taskId);
  const item = await tx.item(boardItemId);
  const board = readBoard(item);
  ensure(!task.deletedAt && isWorkflowTask(task) && !isWorkCanvasItem(task) && board?.taskId === task.id &&
    tx.raw(boardItemId).ai_policy === "disabled" && tx.raw(boardItemId).privacy_scope === "cloud_private",
    404, "NOT_FOUND", "업무와 캔버스의 동기화 상태를 확인해 주세요.");
  ensure(permitted(tx.raw(taskId)) && canItemBeSentToCloudAi(task), 403, "TASK_FORBIDDEN", "이 업무의 AI 사용이 허용되지 않습니다.");
  return { task, board, item };
}

function permitted(row: Data) {
  return row.ai_policy === "cloud_allowed" && (row.privacy_scope === "cloud_private" || row.privacy_scope === "external_allowed")
    && row.deleted_at === null;
}

export function linkedIds(board: WorkBoard) {
  return [...new Set(board.cards.flatMap(card => card.kind === "link" && !card.archived && card.itemId
    && !card.asset && !card.document ? [card.itemId] : []))].sort();
}

export async function independent(tx: WorkStore, sourceId: string, board?: WorkBoard) {
  if (board) {
    ensure(linkedIds(board).includes(sourceId), 403, "NOT_LINKED", "이 업무에 연결된 서버 자료를 선택해 주세요.");
  }
  const item = await tx.item(sourceId);
  const raw = tx.raw(sourceId);
  const a = item.attributes ?? {};
  ensure(!item.deletedAt, 404, "NOT_FOUND", "원본을 찾을 수 없습니다.");
  ensure(permitted(raw) && canItemBeSentToCloudAi(item) && ["document", "note", "reference"].includes(item.itemType) &&
    !isWorkCanvasItem(item) && !a.workAgentRunId && !a.derivedFrom && !a.originId && !a.sourceItemId &&
    !a.localOnly && a.storage !== "local" && a.storage !== "local_indexeddb" && a.allowDerivatives !== false &&
    item.content.trim().length > 0, 403, "SOURCE_FORBIDDEN", "정책과 출처를 확인할 수 있는 독립 원본만 사용할 수 있습니다.");
  const lineage = available(await tx.db.from("item_relations").select("id").eq("user_id", tx.owner)
    .eq("from_item_id", sourceId).eq("relation_type", "derived_from").is("deleted_at", null).limit(1));
  ensure(!lineage.length, 403, "SOURCE_FORBIDDEN", "파생 자료의 원출처가 확인되지 않았습니다.");
  return item;
}

export async function assignment(tx: WorkStore, taskId: string, boardItemId: string, agentId: string) {
  const [{ task, item, board }, agent, binding, sources] = await Promise.all([
    taskBoard(tx, taskId, boardItemId),
    tx.one("work_agents", { agent_id: agentId }),
    tx.one("work_agent_bindings", { task_id: taskId, agent_id: agentId }),
    tx.rows("work_agent_sources", { task_id: taskId, agent_id: agentId }, 20),
  ]);
  ensure(agent && binding && binding.board_item_id === boardItemId, 404, "NOT_FOUND", "업무에 배정된 담당을 확인해 주세요.");
  ensure(agent.status === "active" && binding.status === "active" && agent.executor === "kanana",
    403, "ASSIGNMENT_INACTIVE", "중지된 담당 또는 배정입니다.");
  return { task, item, board, agent, binding, sources };
}

export type Assignment = Awaited<ReturnType<typeof assignment>>;

export function assigned(source: Source | undefined, ctx: Assignment) {
  return !!source && source.binding_revision === ctx.binding.revision && source.policy_version === POLICY_VERSION;
}

export async function allowedSource(tx: WorkStore, ctx: Assignment, sourceId: string, purpose: "reference" | "origin") {
  const source = ctx.sources.find(row => row.source_id === sourceId);
  ensure(assigned(source, ctx) && (source?.purpose === purpose || source?.purpose === "both"),
    403, "NOT_ASSIGNED", "이 담당에게 원본과 참고 자료를 먼저 배정해 주세요.");
  return independent(tx, sourceId, ctx.board);
}

export function slice(content: string, span: { start: number; end: number }) {
  ensure(safeRange(content, span), 422, "INVALID_RANGE", "줄바꿈, 서식 또는 글자가 잘리지 않도록 다시 선택해 주세요.");
  return literal(content.slice(span.start, span.end), 3000);
}

export async function sourceText(tx: WorkStore, ctx: Assignment, ref: Reference, purpose: "reference" | "origin") {
  const source = await allowedSource(tx, ctx, ref.id, purpose);
  ensure(source.version === ref.revision, 409, purpose === "origin" ? "ORIGIN_CHANGED" : "SOURCE_CHANGED",
    "원본 버전이 달라졌습니다. 범위를 다시 확인해 주세요.");
  return slice(source.content, ref);
}

export async function currentSelection(tx: WorkStore, ctx: Assignment, target: Selection) {
  const card = ctx.board.cards.find(row => row.id === target.cardId);
  ensure(card?.document && card.document.id === target.documentId && !card.archived &&
    await documentHash(card.document) === target.documentHash, 409, "DOCUMENT_CHANGED", "본문 또는 카드 상태가 달라졌습니다.");
  const links = await workReferences(tx.db, tx.owner, target.documentId);
  ensure(links.length === 1 && links[0].cardId === card.id && links[0].boardItemId === ctx.item.id,
    409, "DOCUMENT_SHARED", "단일 문서로 분리한 뒤 다시 선택해 주세요.");
  const text = slice(card.document.content, target);
  ensure(sha(text) === target.selectionHash, 409, "SELECTION_CHANGED", "선택한 문장이 바뀌었습니다.");
  return { card, document: card.document, text };
}

export async function scopeInput(tx: WorkStore, scope: RunScope, check: "before" | "decision" | "read" | "finish" = "before") {
  const ctx = await assignment(tx, scope.taskId, scope.boardItemId, scope.agentId);
  const versions = scope.expectedVersions;
  ensure(ctx.agent.role === "writer" && ctx.binding.permissions.includes(scope.operation), 403, "ROLE_FORBIDDEN",
    "이 담당이 처리할 수 없는 요청입니다.");
  ensure(versions.policy === POLICY_VERSION && ctx.binding.revision === versions.binding &&
    ctx.agent.revision === scope.agentRevision, 409, "ASSIGNMENT_CHANGED", "담당이나 자료 배정이 바뀌었습니다. 범위를 다시 확인해 주세요.");
  if (check === "before" || (check === "finish" && scope.operation === "revise_document")) {
    ensure(ctx.item.version === versions.board, 409, "REVISION_CHANGED", "서버의 보드 버전을 확인해 주세요.");
  }
  await tx.load([...(scope.origin ? [scope.origin.id] : []), ...scope.excerpts.map(ref => ref.id)]);
  let selected = null;
  let selection = "";
  if (scope.operation === "revise_document") {
    selection = await sourceText(tx, ctx, scope.origin, "origin");
    ensure(sha(selection) === scope.target.selectionHash, 409, "ORIGIN_CHANGED", "허용 원본과 선택한 문장이 다릅니다.");
    if (check !== "read") {
      selected = await currentSelection(tx, ctx, scope.target);
      ensure(selected.text === selection, 409, "ORIGIN_CHANGED", "허용 원본에서 같은 문장을 선택해 주세요.");
    }
  }
  const references = [];
  let changed = false;
  for (const ref of scope.excerpts) {
    const item = await allowedSource(tx, ctx, ref.id, "reference");
    if (item.version !== ref.revision) {
      ensure(scope.operation === "create_document" && check !== "before", 409, "SOURCE_CHANGED", "참고 자료가 바뀌었습니다. 다시 선택해 주세요.");
      changed = true;
      continue;
    }
    const text = slice(item.content, ref);
    ensure(sha(text) === ref.hash, 409, "SOURCE_CHANGED", "확인한 참고 자료가 달라졌습니다.");
    references.push({ id: ref.id, revision: ref.revision, text });
  }
  return { ctx, selected, selection, references, changed };
}

export async function approvedRequest(tx: WorkStore, scope: RunScope, prompt: string) {
  const { selection, references } = await scopeInput(tx, scope);
  return prepareWorkInput(scope.operation === "revise_document"
    ? { operation: scope.operation, prompt, references, selection }
    : { operation: scope.operation, prompt, references });
}

export function recoverableDenial(error: unknown): string {
  if (!(error instanceof WorkError) || error.status >= 500) { throw error; }
  return found(error.code);
}
