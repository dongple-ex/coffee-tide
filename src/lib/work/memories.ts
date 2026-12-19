import "server-only";
import { allowedSource, assignment, scopeEvidence, type Assignment } from "./access";
import { changeRequest } from "./changes";
import { assessMemory, authorizedMemories, canReadMemory, closeMemory, ended, MEMORY_LIFETIME, memoryParts, replaceMemory, type Parts } from "./memoryAccess";
import { byId, ensure, exact, fingerprint, found, id, integer, literal, memoryEnabled, pageQuery, requireMemory, revisionMatches, versions, type Data } from "./protocol";
import type { MemoryRecord, MemoryShare, MemorySource, VersionRef } from "./records";
import { available, type WorkStore } from "./store";

async function viewer(tx: WorkStore, taskId: string, agentId: string) {
  const binding = found(await tx.one("work_agent_bindings", { task_id: taskId, agent_id: agentId }));
  const ctx = await assignment(tx, taskId, binding.board_item_id, agentId);
  ensure(binding.permissions.includes("use_memory"), 403, "MEMORY_FORBIDDEN", "담당에게 업무 기억 권한을 배정해 주세요.");
  return ctx;
}

function itemRefs(parts: Parts) {
  return parts.sources.filter(s => s.source_kind === "item").map(s => ({ id: s.source_id, revision: s.source_revision })).sort(byId);
}

function present(tx: WorkStore, ctx: Assignment, row: MemoryRecord, parts: Parts, current?: Map<string, number>) {
  const output = parts.sources.find(s => s.source_kind === "output");
  return {
    memoryId: row.memory_id, taskId: row.task_id, agentId: row.agent_id, revision: row.revision,
    kind: row.kind, state: row.state, threadId: row.thread_id, decisionKey: row.decision_key,
    content: row.content ?? undefined, confirmedAt: row.confirmed_at, expiresAt: row.expires_at,
    sharedWithAgentIds: parts.shares.filter(s => s.memory_revision === row.revision &&
      (ctx.agent.agent_id === row.agent_id || ctx.agent.agent_id === s.recipient_agent_id)).map(s => s.recipient_agent_id).sort(),
    sourceRefs: itemRefs(parts).map(ref => ({ ...ref, currentRevision: current?.get(ref.id) ?? ref.revision })),
    sourceRunId: output?.source_id, sourceOutputRevision: output?.source_revision,
    allowModelUse: row.allow_model_use, usable: memoryEnabled(tx.owner) && row.state === "confirmed" && row.allow_model_use,
    reason: row.reason,
  };
}

async function inspected(tx: WorkStore, ctx: Assignment, row: MemoryRecord, thread?: string) {
  const parts = await memoryParts(tx, row);
  if (!canReadMemory(row, parts, ctx, thread)) { return; }
  const result = await assessMemory(tx, row, parts, ctx);
  if (result.state !== row.state && (result.state === "revoked" || result.state === "expired" || result.state === "stale")) {
    if (ctx.agent.agent_id !== row.agent_id) { return; }
    const updated = closeMemory(tx, row, parts, result.state, found(result.reason));
    return present(tx, ctx, updated.row, updated.parts, result.current);
  }
  return present(tx, ctx, row, parts, result.current);
}

export async function listMemories(tx: WorkStore, input: Data) {
  const page = pageQuery(tx.owner, "memories", exact(input, ["agentId", "taskId", "threadId", "state", "limit", "cursor"]));
  const taskId = id(input.taskId);
  const agentId = id(input.agentId);
  const thread = input.threadId === undefined ? undefined : id(input.threadId);
  if (input.state !== undefined) {
    ensure(["candidate", "confirmed", "discarded", "expired", "revoked", "stale"].includes(id(input.state)));
  }
  const ctx = await viewer(tx, taskId, agentId);
  let own = tx.db.from("work_agent_memories").select("memory_id").eq("user_id", tx.owner)
    .eq("task_id", taskId).eq("agent_id", agentId);
  let shared = tx.db.from("work_memory_shares").select("memory_id").eq("user_id", tx.owner)
    .eq("task_id", taskId).eq("recipient_agent_id", agentId).eq("binding_revision", ctx.binding.revision);
  if (page.last) {
    own = own.gt("memory_id", page.last);
    shared = shared.gt("memory_id", page.last);
  }
  const requests = await Promise.all([own.order("memory_id").limit(page.size + 1), shared.order("memory_id").limit(page.size + 1)]);
  const keys = [...new Set(requests.flatMap(r => available(r).map(row => row.memory_id as string)))].sort(
    (a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
  const items = [];
  for (const key of keys.slice(0, page.size)) {
    const row = await tx.one("work_agent_memories", { memory_id: key, task_id: taskId });
    if (!row) { continue; }
    const item = await inspected(tx, ctx, row, thread);
    if (item && (!input.state || item.state === input.state)) { items.push(item); }
  }
  return { items, nextCursor: keys.length > page.size ? page.next(keys[page.size - 1]) : null };
}

function parseChange(data: Data) {
  const common = ["taskId", "agentId", "requestId", "expectedRevision", "action", "content"];
  const { action } = data;
  ensure(["propose", "summary", "confirm", "revise", "reconfirm"].includes(id(action)), 422, "INVALID_TRANSITION", "기억 변경 방식을 확인해 주세요.");
  const generated = action === "propose" || action === "summary";
  exact(data, [...common, ...(generated ? ["sourceRunId", "sourceOutputRevision"] : ["decisionKey", "sharedWithAgentIds", "expiresAt"]),
    ...action === "summary" ? ["threadId"] : ["sourceRefs"], ...action === "propose" ? [] : ["allowModelUse", "confirmed"]]);
  const content = literal(data.content, 8000);
  ensure(Array.from(content).length <= 2000, 413, "INPUT_TOO_LARGE", "업무 기억은 2,000자 이하로 줄여 주세요.");
  const refs = action === "summary" ? [] : versions(data.sourceRefs, 9);
  const recipients = generated ? [] : data.sharedWithAgentIds ?? [];
  ensure(Array.isArray(recipients) && recipients.length <= 100 && new Set(recipients).size === recipients.length);
  const shares = recipients.map(raw => id(raw)).sort();
  ensure(action === "propose" || (data.confirmed === true && typeof data.allowModelUse === "boolean"),
    422, "INVALID_TRANSITION", "기억 등록을 확인하고 전송 동의를 별도로 선택해 주세요.");
  const expires = data.expiresAt == null ? null : id(data.expiresAt);
  if (expires) {
    ensure(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?Z$/.test(expires) && Number.isFinite(Date.parse(expires)));
  }
  return {
    action, content, expires, shares, refs, generated, requestId: id(data.requestId, 160),
    taskId: id(data.taskId), agentId: id(data.agentId), revision: integer(data.expectedRevision, 0),
    key: generated ? null : id(data.decisionKey), allow: data.allowModelUse === true,
    thread: action === "summary" ? id(data.threadId) : null,
    source: generated ? { id: id(data.sourceRunId), revision: integer(data.sourceOutputRevision) } : null,
  };
}

type Change = ReturnType<typeof parseChange>;

async function fromResult(tx: WorkStore, ctx: Assignment, change: Change) {
  const ref = found(change.source);
  const run = found(await tx.one("work_agent_runs", { run_id: ref.id, task_id: ctx.task.id, agent_id: ctx.agent.agent_id, board_item_id: ctx.item.id }));
  ensure(run.operation !== "review" && run.status === "succeeded" && (!change.thread || run.thread_id === change.thread),
    403, "UNVERIFIED_SOURCE", "원래 작성 결과와 같은 갈래를 사용해 주세요.");
  const output = found(await tx.one("work_agent_outputs", { run_id: ref.id }));
  revisionMatches(ref.revision, output.revision);
  ensure(output.body && Date.parse(output.expires_at) > Date.now(), 410, "PARENT_EXPIRED", "작성 결과의 기한이 지났습니다.");
  tx.before(output.expires_at);
  ensure(output.body.includes(change.content) && !["revoked", "stale", "expired"].includes(output.state),
    403, "UNVERIFIED_SOURCE", "현재 결과에서 확인한 문장만 선택해 주세요.");
  const { changed } = await scopeEvidence(tx, run.scope, "read");
  ensure(!changed, 409, "SOURCE_CHANGED", "작성 근거의 버전이 바뀌었습니다.");
  await authorizedMemories(tx, ctx, run.scope);
  const evidence = [...run.scope.excerpts, ...(run.scope.origin ? [run.scope.origin] : [])];
  const refs = [...new Map(evidence.map(row => [row.id, { id: row.id, revision: row.revision }])).values()].sort(byId);
  ensure(change.thread || fingerprint(refs) === fingerprint(change.refs), 403, "EVIDENCE_CHANGED", "기존 작성 근거를 모두 유지해 주세요.");
  return { refs, validUntil: change.thread || !refs.length ? output.expires_at : null };
}

async function shareWith(tx: WorkStore, ctx: Assignment, recipients: string[], refs: VersionRef[], key: Pick<MemoryShare, "memory_id" | "memory_revision">) {
  const shares: MemoryShare[] = [];
  for (const agent of recipients) {
    ensure(agent !== ctx.agent.agent_id, 422, "INVALID_PERMISSION", "다른 담당만 공유 대상으로 선택해 주세요.");
    const target = await viewer(tx, ctx.task.id, agent);
    ensure(target.item.id === ctx.item.id, 403, "MEMORY_FORBIDDEN", "같은 보드에 배정한 담당만 선택해 주세요.");
    for (const ref of refs) { await allowedSource(tx, target, ref.id, "reference"); }
    shares.push({ ...key, task_id: ctx.task.id, recipient_agent_id: agent, binding_revision: target.binding.revision });
  }
  return shares;
}

async function checkTransition(tx: WorkStore, ctx: Assignment, change: Change, previous?: MemoryRecord) {
  const parts = previous ? await memoryParts(tx, previous) : { sources: [], shares: [] };
  if (!previous) {
    ensure(change.generated || change.action === "confirm", 422, "INVALID_TRANSITION", "기억을 먼저 등록해 주세요.");
    return parts;
  }
  ensure(!ended(previous), 410, "MEMORY_EXPIRED", "종료한 기억은 새 번호로 등록해 주세요.");
  const { state } = await assessMemory(tx, previous, parts, ctx);
  ensure(state !== "expired", 410, "MEMORY_EXPIRED", "기억의 기한이 지났습니다.");
  ensure(state !== "revoked", 403, "MEMORY_FORBIDDEN", "기억의 원본과 권한을 다시 확인해 주세요.");
  ensure(state !== "stale" || change.action === "reconfirm", 409, "SOURCE_CHANGED", "최신 원본을 선택하고 다시 확인해 주세요.");
  ensure(previous.kind === "decision" && (change.action === "confirm" && state === "candidate" ||
    change.action === "revise" && state === "confirmed" || change.action === "reconfirm" && state === "stale"),
    422, "INVALID_TRANSITION", "기억 상태에 맞는 변경을 선택해 주세요.");
  const ids = new Set(change.refs.map(ref => ref.id));
  ensure(itemRefs(parts).every(ref => ids.has(ref.id)), 403, "EVIDENCE_CHANGED", "기존 근거를 유지하고 최신 버전을 확인해 주세요.");
  return parts;
}

async function checkKey(tx: WorkStore, ctx: Assignment, key: string, memoryId: string) {
  const duplicate = await tx.one("work_agent_memories", { task_id: ctx.task.id, kind: "decision", state: "confirmed", decision_key: key });
  if (!duplicate || duplicate.memory_id === memoryId) { return; }
  if (duplicate.expires_at && Date.parse(duplicate.expires_at) <= Date.now()) {
    closeMemory(tx, duplicate, await memoryParts(tx, duplicate), "expired", "MEMORY_EXPIRED");
    return;
  }
  ensure(false, 409, "DECISION_CONFLICT", "같은 기준 키로 확인한 결정이 있습니다. 두 결정을 비교한 뒤 기존 결정을 수정해 주세요.");
}

export async function saveMemory(tx: WorkStore, memoryId: string, input: Data) {
  requireMemory(tx.owner);
  const change = parseChange(input);
  const ctx = await viewer(tx, change.taskId, change.agentId);
  ensure(ctx.agent.role === "writer", 403, "ROLE_FORBIDDEN", "업무 결정은 작성 담당으로 등록해 주세요.");
  const request = await changeRequest(tx, "memory", memoryId, change);
  const previous = await tx.one("work_agent_memories", { memory_id: memoryId });
  ensure(!previous || (previous.task_id === change.taskId && previous.agent_id === change.agentId), 404, "NOT_FOUND");
  if (request.prior) {
    const item = found(await inspected(tx, ctx, found(previous), change.thread ?? undefined));
    return { ...item, repeated: true, appliedRevision: request.prior.revision };
  }
  revisionMatches(change.revision, previous?.revision ?? 0);
  const previousParts = await checkTransition(tx, ctx, change, previous);
  if (change.key) { await checkKey(tx, ctx, change.key, memoryId); }
  const derived = change.generated ? await fromResult(tx, ctx, change) : null;
  const refs = derived?.refs ?? change.refs;
  const revision = change.revision + 1;
  const key = { memory_id: memoryId, memory_revision: revision };
  const sources: MemorySource[] = [];
  for (const ref of refs) {
    const item = await allowedSource(tx, ctx, ref.id, "reference");
    ensure(item.version === ref.revision, 409, "SOURCE_CHANGED", "근거의 버전이 바뀌었습니다. 최신판을 다시 확인해 주세요.");
    sources.push({ ...key, source_kind: "item", source_id: ref.id, source_revision: ref.revision, valid_until: null });
  }
  if (derived && change.source) {
    sources.push({ ...key, source_kind: "output", source_id: change.source.id, source_revision: change.source.revision, valid_until: derived.validUntil });
  } else {
    const origin = previousParts.sources.find(s => s.source_kind === "output");
    if (origin) { sources.push({ ...origin, ...key }); }
    sources.push({ ...key, source_kind: "user", source_id: memoryId, source_revision: revision, valid_until: null });
  }
  const shares = await shareWith(tx, ctx, change.shares, refs, key);
  const now = Date.now();
  const end = Math.min(...sources.flatMap(s => s.valid_until ? [Date.parse(s.valid_until)] : []),
    change.generated ? now + MEMORY_LIFETIME : change.expires ? Date.parse(change.expires) : Infinity);
  ensure(end > now, 410, "MEMORY_EXPIRED", "기억의 만료 시각을 확인해 주세요.");
  if (Number.isFinite(end)) { tx.before(end); }
  const candidate = change.action === "propose";
  const row: MemoryRecord = {
    memory_id: memoryId, task_id: change.taskId, agent_id: change.agentId, kind: change.thread ? "summary" : "decision",
    thread_id: change.thread, decision_key: change.key, content: change.content, state: candidate ? "candidate" : "confirmed",
    confirmed_by: candidate ? null : tx.owner, confirmed_at: candidate ? null : new Date(now).toISOString(),
    allow_model_use: !candidate && change.allow, revision, expires_at: Number.isFinite(end) ? new Date(end).toISOString() : null,
    reason: null,
  };
  replaceMemory(tx, row, previousParts, { sources, shares });
  request.save(revision, { taskId: row.task_id, memoryId, action: change.action, state: row.state });
  return present(tx, ctx, row, { sources, shares });
}

export async function discardMemory(tx: WorkStore, memoryId: string, input: Data) {
  exact(input, ["requestId", "expectedRevision"]);
  const request = await changeRequest(tx, "discard", memoryId, input);
  if (request.prior) { return request.prior.receipt; }
  const prior = found(await tx.one("work_agent_memories", { memory_id: memoryId }));
  revisionMatches(integer(input.expectedRevision), prior.revision);
  ensure(!ended(prior), 410, "MEMORY_EXPIRED", "이미 종료된 기억입니다.");
  const { row } = closeMemory(tx, prior, await memoryParts(tx, prior), "discarded", "USER_DISCARDED");
  const receipt = { memoryId, taskId: row.task_id, revision: row.revision, state: row.state, discardedAt: new Date().toISOString() };
  request.save(row.revision, receipt);
  return receipt;
}

export async function purgeMemories(tx: WorkStore) {
  const items = available(await tx.db.from("work_agent_memories").select("*").eq("user_id", tx.owner)
    .not("content", "is", null).lt("expires_at", new Date().toISOString()).order("expires_at").limit(10)) as MemoryRecord[];
  for (const row of items) { closeMemory(tx, row, await memoryParts(tx, row), "expired", "MEMORY_EXPIRED"); }
}
