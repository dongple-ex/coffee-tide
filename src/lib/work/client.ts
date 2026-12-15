import type { TerminalWorkReceipt } from "@/lib/ai/desktopAi";
import type { WorkTarget } from "@/lib/canvas/workEditor";
import type { WorkRange } from "@/lib/canvas/workEditorText";
import { generateId } from "@/lib/ids";

export class WorkRequestError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly retryable: boolean) {
    super(message);
  }
}

export async function workRequest<T>(owner: string, path: string, options: {
  method?: "POST" | "GET" | "PUT" | "DELETE"; body?: unknown; signal?: AbortSignal;
  headers?: { "If-Match": string; "Idempotency-Key": string };
} = {}): Promise<T> {
  if (!owner.trim() || owner === "guest" || !/^\/api\/work-[a-z-]+(?:[/?]|$)/.test(path)) {
    throw new WorkRequestError(403, "WORK_DISABLED", "로그인 후 업무 바리스타 연결을 확인해 주세요.", false);
  }
  const { method = "GET", signal, body } = options;
  let response: Response;
  try {
    response = await fetch(path, {
      method, signal, cache: "no-store", credentials: "same-origin", redirect: "error",
      headers: { ...options.headers, "x-ct-owner": owner, ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (error) {
    if (signal?.aborted) { throw error; }
    throw new WorkRequestError(0, "NETWORK", "연결이 끊겼습니다. 접수 상태를 다시 확인해 주세요.", true);
  }
  if (response.status === 204) { return undefined as T; }
  let data;
  try { data = await response.json(); }
  catch (error) {
    if (signal?.aborted) { throw error; }
    throw new WorkRequestError(response.status, "BAD_RESPONSE", "서버 응답을 확인할 수 없습니다. 상태를 다시 확인해 주세요.", true);
  }
  if (!response.ok) {
    throw new WorkRequestError(response.status, data?.code ?? "REQUEST_FAILED",
      typeof data?.error === "string" ? data.error : "요청을 처리할 수 없습니다. 연결 상태를 확인해 주세요.",
      data?.retryable ?? (response.status === 429 || response.status >= 500));
  }
  return data as T;
}

export interface RevisionRef { id: string; revision: number }
export interface WorkBinding {
  name?: string;
  role?: "writer" | "reviewer";
  memoryEnabled?: boolean;
  hasMemories?: boolean;
  watchEnabled?: boolean;
  hasWatches?: boolean;
  permissions?: string[];
  status?: string;
  bindingStatus?: string;
  sourceRefs?: RevisionRef[];
  agentId: string;
  agentRevision: number;
  bindingRevision: number;
  policyVersion: number;
  available: boolean;
  pcAvailable?: boolean;
  reason?: string;
  sourceIds: string[];
  executor: "kanana";
}

export interface WorkSource { id: string; revision: number; title: string; assigned: boolean; allowed: boolean; reason?: string }
export interface WorkSourceText { id: string; revision: number; title: string; content: string }
export interface SourceRange extends WorkRange { id: string; revision: number }
export interface WorkExcerpt extends SourceRange { excerptId: string; preview: string; title: string }
export interface WorkReceipt {
  runId: string; taskId: string; boardItemId: string; cardId: string; documentId: string;
  decisionId: string; boardVersion: number; state: "accepted" | "dismissed"; decidedAt: string; outputRevision: number;
}
export interface WorkRun {
  executionTarget?: "server" | "device";
  pc?: { provider: TerminalWorkReceipt["provider"]; configuredModel: string; bytes: number; responseModel?: string; requestHash?: string };
  runId: string;
  requestId: string;
  taskId: string;
  boardItemId: string;
  agentId: string;
  threadId: string;
  operation: string;
  status: string;
  revision: number;
  reason?: string;
  createdAt: string;
  cancelRequestedAt?: string | null;
  parentRunId?: string;
  parentOutputRevision?: number;
  receipt?: WorkReceipt;
  target?: WorkRange & { cardId: string; documentId: string; documentHash: string; selectionHash: string };
  delivery?: {
    provider: string; model: string; bytes: number; selectionBytes: number;
    decisions?: RevisionRef[]; summary?: RevisionRef; parent?: RevisionRef;
    references: { id: string; revision: number; truncated: boolean }[];
  } | null;
  fallback: boolean;
  board?: import("../data/contracts").WorkspaceItem;
  output?: {
    cardId?: string; documentId?: string; boardVersion?: number; reason?: string;
    kind: "proposal" | "document" | "review";
    findings?: { text: string; evidenceIds: string[] }[]; insufficient_evidence?: boolean; sameModel?: boolean; citedIds?: string[];
    revision: number; state: string; provider: string; body?: string; readAt?: string;
    expiresAt: string; evidence: SourceRange[]; decisionId?: string;
  };
}

export function targetsDocument(run: WorkRun, target: WorkTarget, agent: string) {
  return run.taskId === target.taskId && run.boardItemId === target.boardItemId && run.agentId === agent &&
    run.operation === "revise_document" && run.target?.cardId === target.cardId && run.target.documentId === target.documentId;
}

export function byteLength(value: string) { return new TextEncoder().encode(value).length; }

export async function workHash(value: string) {
  const result = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(result), byte => byte.toString(16).padStart(2, "0")).join("");
}

export interface PanelDraft {
  pcPending?: TerminalWorkReceipt;
  prompt: string;
  pending?: { requestId: string; threadId: string; signature: string; promptHash: string };
  decision?: { runId: string; revision: number; action: "accept" | "dismiss"; decisionId: string };
}

function prefix(owner: string) { return `ct_work_panel:${encodeURIComponent(owner)}:`; }

export function panelKey({ ownerScope, taskId, boardItemId, cardId, documentId }: WorkTarget) {
  return prefix(ownerScope) + JSON.stringify([taskId, boardItemId, cardId, documentId]);
}

export function readPanelDraft(key: string): PanelDraft {
  const raw = sessionStorage.getItem(key);
  if (!raw) { return { prompt: "" }; }
  const { prompt, pending, decision, pcPending } = JSON.parse(raw);
  if (typeof prompt !== "string") { throw new Error("저장된 요청문을 확인할 수 없습니다."); }
  return { prompt, pending, decision, pcPending };
}

export function savePanelDraft(key: string, draft: PanelDraft) {
  if (!draft.prompt && !draft.pending && !draft.pcPending && !draft.decision) { sessionStorage.removeItem(key); }
  else { sessionStorage.setItem(key, JSON.stringify(draft)); }
}

export function clearWorkPanelSession(owner: string) {
  if (typeof window === "undefined") { return; }
  try {
    for (const key of Object.keys(sessionStorage)) {
      if (key.startsWith(prefix(owner))) { sessionStorage.removeItem(key); }
    }
  } catch (error) {
    console.warn("바리스타 요청 기록을 지우지 못했습니다.", error instanceof Error ? error.name : "StorageError");
  }
}

export function requestIdentity(pending: PanelDraft["pending"], signature: string, promptHash: string, threadId?: string) {
  if (pending?.signature === signature && pending.promptHash === promptHash) { return pending; }
  return { requestId: generateId("request"), threadId: threadId ?? generateId("thread"), signature, promptHash };
}

export function decisionIdentity(decision: PanelDraft["decision"], runId: string, revision: number, action: "accept" | "dismiss") {
  if (decision?.runId === runId && decision.revision === revision && decision.action === action) { return decision; }
  return { runId, revision, action, decisionId: generateId("decision") };
}

export async function workList<T>(owner: string, path: string, filters: Record<string, string>, signal: AbortSignal) {
  const query = new URLSearchParams(filters);
  const rows: T[] = [];
  const cursors = new Set<string>();
  while (!signal.aborted) {
    const page = await workRequest<{ items: T[]; nextCursor?: string }>(owner, `${path}?${query}`, { signal });
    rows.push(...page.items);
    if (!page.nextCursor) { return rows; }
    if (cursors.has(page.nextCursor)) { throw new Error("목록을 처음부터 다시 불러와 주세요."); }
    cursors.add(page.nextCursor);
    query.set("cursor", page.nextCursor);
  }
  throw signal.reason;
}

export function selectionPayload(target: WorkTarget, documentHash: string, range: WorkRange, selectionHash: string,
  board: number, binding: WorkBinding, excerpts: WorkExcerpt[]) {
  const { taskId, boardItemId, cardId, documentId } = target;
  return {
    operation: "revise_document", taskId, boardItemId, agentId: binding.agentId,
    target: { cardId, documentId, documentHash, start: range.start, end: range.end, selectionHash },
    selectedRefs: excerpts.map(({ id, revision, excerptId }) => ({ id, revision, excerptId })),
    expectedVersions: { board, binding: binding.bindingRevision, policy: binding.policyVersion },
  };
}

export function originMatches(source: WorkSourceText, selection: string) {
  const matches: number[] = [];
  if (!selection) { return matches; }
  let index = source.content.indexOf(selection);
  while (index !== -1 && matches.length < 100) {
    matches.push(index);
    index = source.content.indexOf(selection, index + 1);
  }
  return matches;
}
