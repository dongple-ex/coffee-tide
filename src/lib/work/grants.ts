import "server-only";
import { randomUUID } from "node:crypto";
import { assignment, sourceText } from "./access";
import { scopeInput } from "./context";
import {
  ensure, exact, fingerprint, FIVE_MINUTES, found, hashValue, id, integer, literal, POLICY_VERSION,
  requireEnabled, sha, signed, verify, versions, byId, type Data,
} from "./protocol";
import type { Excerpt, Grant, Reference, RunScope, Selection } from "./records";
import type { WorkStore } from "./store";

function reference(value: unknown): Reference {
  const ref = exact(value, ["id", "revision", "start", "end"]);
  return { id: id(ref.id), revision: integer(ref.revision), start: integer(ref.start, 0), end: integer(ref.end) };
}

function target(value: unknown): Selection {
  const row = exact(value, ["cardId", "documentId", "start", "end", "documentHash", "selectionHash"]);
  return {
    cardId: id(row.cardId), documentId: id(row.documentId), start: integer(row.start, 0), end: integer(row.end),
    documentHash: hashValue(row.documentHash), selectionHash: hashValue(row.selectionHash),
  };
}

export function selected(value: unknown) {
  ensure(Array.isArray(value));
  ensure(value.length <= 8, 413, "INPUT_TOO_LARGE", "참고 원본을 8개 이하로 줄여 주세요.");
  const refs = value.map(raw => {
    const ref = exact(raw, ["id", "revision", "excerptId"]);
    return { id: id(ref.id), revision: integer(ref.revision), excerptId: literal(ref.excerptId, 8192) };
  });
  ensure(new Set(refs.map(row => row.id)).size === refs.length, 422, "DUPLICATE_SOURCE", "같은 자료는 한 번만 선택해 주세요.");
  return refs.sort(byId);
}

export function verifiedExcerpts(tx: WorkStore, selectedRefs: ReturnType<typeof selected>,
  scope: Pick<RunScope, "taskId" | "agentId" | "boardItemId" | "expectedVersions">, agentRevision: number): Excerpt[] {
  return selectedRefs.map(row => {
    const token = verify(tx.owner, "excerpt", row.excerptId);
    const ref = reference(token.ref);
    ensure(token.taskId === scope.taskId && token.agentId === scope.agentId && token.boardItemId === scope.boardItemId &&
      token.policy === POLICY_VERSION && token.agentRevision === agentRevision &&
      token.bindingRevision === scope.expectedVersions.binding && ref.id === row.id && ref.revision === row.revision,
      403, "INVALID_EXCERPT", "해당 담당과 자료로 다시 미리보기 해 주세요.");
    tx.before(integer(token.expires));
    return { ...ref, hash: hashValue(token.hash), tokenHash: sha(row.excerptId) };
  });
}

const commonKeys = ["requestId", "operation", "taskId", "boardItemId", "agentId", "threadId", "expectedVersions", "target", "selectedRefs",
  "memoryRefs", "parentRunId", "parentOutputRevision"];
function request(body: Data) {
  ensure(body.operation === "revise_document" || body.operation === "create_document" || body.operation === "review",
    403, "UNSUPPORTED_OPERATION", "지원하지 않는 업무 요청입니다.");
  if (body.operation !== "revise_document") {
    ensure(!("target" in body) && !("origin" in body), 422, "INVALID_TARGET", "이 요청에는 편집기 선택 구간이나 승인 원본을 지정할 수 없습니다.");
  }
  ensure(body.operation === "review" || (!("parentRunId" in body) && !("parentOutputRevision" in body)),
    422, "INVALID_TARGET", "검토 요청에서만 부모 결과를 지정할 수 있습니다.");
  const expected = exact(body.expectedVersions, ["board", "binding", "policy"]);
  const memoryRefs = body.operation === "review" || body.memoryRefs !== undefined ? versions(body.memoryRefs, 11) : undefined;
  return {
    requestId: id(body.requestId, 160), taskId: id(body.taskId), boardItemId: id(body.boardItemId),
    agentId: id(body.agentId), threadId: id(body.threadId), selectedRefs: selected(body.selectedRefs),
    ...(memoryRefs ? { memoryRefs } : {}),
    ...(body.operation === "review" ? { operation: body.operation, parentRunId: id(body.parentRunId),
      parentOutputRevision: integer(body.parentOutputRevision) } as const :
      body.operation === "revise_document" ? { operation: body.operation, target: target(body.target) } as const :
      { operation: body.operation } as const),
    expectedVersions: { board: integer(expected.board), binding: integer(expected.binding), policy: integer(expected.policy) },
  } as const;
}

export function runInput(body: Data) {
  exact(body, [...commonKeys, "prompt", "inputGrantId"]);
  return { ...request(body), prompt: literal(body.prompt, 2000), inputGrantId: id(body.inputGrantId, 160) };
}

export async function preview(tx: WorkStore, input: Data) {
  requireEnabled(tx.owner);
  exact(input, ["taskId", "boardItemId", "agentId", "sourceId", "sourceRevision", "start", "end"]);
  const taskId = id(input.taskId);
  const boardItemId = id(input.boardItemId);
  const agentId = id(input.agentId);
  const ctx = await assignment(tx, taskId, boardItemId, agentId);
  const ref = reference({ id: input.sourceId, revision: input.sourceRevision, start: input.start, end: input.end });
  const text = await sourceText(tx, ctx, ref, "reference");
  const hash = sha(text);
  const expires = Date.now() + FIVE_MINUTES;
  const excerptId = signed(tx.owner, "excerpt", {
    taskId, boardItemId, agentId, ref, hash, expires, agentRevision: ctx.agent.revision,
    bindingRevision: ctx.binding.revision, policy: POLICY_VERSION,
  });
  return { excerptId, preview: text, excerptHash: hash, validForSeconds: 300 };
}

function grantReply(grant: Grant) {
  return { inputGrantId: grant.grant_id, requestId: grant.request_id, scope: grant.operation === "revise_document" ? "selection" : grant.operation === "review" ? "review" : "request",
    referenceCount: grant.scope.excerpts.length, consumed: !!grant.consumed_at,
    validForSeconds: grant.consumed_at ? 0 : Math.max(0, Math.ceil((Date.parse(grant.expires_at) - Date.now()) / 1000)) };
}

export async function grant(tx: WorkStore, body: Data) {
  requireEnabled(tx.owner);
  exact(body, [...commonKeys, "confirmed", "origin"]);
  ensure(body.confirmed === true, 403, "CONFIRM_REQUIRED", "전송할 범위를 직접 확인해 주세요.");
  const { requestId, selectedRefs, ...scope } = request(body);
  ensure(scope.operation !== "revise_document" || body.origin, 403, "ORIGIN_REQUIRED", "선택한 문장이 있는 허용 원본이 필요합니다.");
  const origin = scope.operation === "revise_document" ? reference(body.origin) : undefined;
  const digest = fingerprint({ requestId, selectedRefs, ...scope, origin });
  const old = await tx.one("work_input_grants", { request_id: requestId });
  if (old) {
    ensure(old.fingerprint === digest, 409, "REQUEST_KEY_REUSED", "이미 다른 범위에 사용한 요청 번호입니다.");
    if (!old.consumed_at) { tx.before(old.expires_at); }
    await scopeInput(tx, old.scope, old.consumed_at ? "read" : "before");
    return grantReply(old);
  }
  const { agent } = await assignment(tx, scope.taskId, scope.boardItemId, scope.agentId);
  const excerpts = verifiedExcerpts(tx, selectedRefs, scope, agent.revision);
  const approved: RunScope = scope.operation === "revise_document"
    ? { ...scope, agentRevision: agent.revision, origin: found(origin), excerpts }
    : { ...scope, agentRevision: agent.revision, excerpts };
  await scopeInput(tx, approved);
  const value: Grant = {
    grant_id: randomUUID(), request_id: requestId, operation: scope.operation, fingerprint: digest,
    scope: approved, expires_at: new Date(Date.now() + FIVE_MINUTES).toISOString(), consumed_at: null,
  };
  tx.put("work_input_grants", value);
  return grantReply(value);
}

export async function consume(tx: WorkStore, input: ReturnType<typeof runInput>) {
  const approval = found(await tx.one("work_input_grants", { grant_id: input.inputGrantId }));
  const { excerpts, origin, agentRevision, ...scope } = approval.scope;
  const { requestId, selectedRefs, inputGrantId, prompt, ...submitted } = input;
  ensure((input.operation !== "revise_document" || origin) && agentRevision && inputGrantId && prompt && approval.request_id === requestId &&
    approval.operation === input.operation && !approval.consumed_at && fingerprint(scope) === fingerprint(submitted) &&
    excerpts.length === selectedRefs.length && excerpts.every((excerpt, i) => excerpt.id === selectedRefs[i].id &&
      excerpt.revision === selectedRefs[i].revision && excerpt.tokenHash === sha(selectedRefs[i].excerptId)),
    403, "GRANT_MISMATCH", "승인받은 요청과 제출한 범위가 다릅니다.");
  tx.before(approval.expires_at);
  tx.put("work_input_grants", { ...approval, consumed_at: new Date().toISOString() });
  return approval.scope;
}
