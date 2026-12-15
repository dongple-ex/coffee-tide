import "server-only";
import { randomUUID } from "node:crypto";
import { allowedSource, assigned, assignment, independent, linkedIds, recoverableDenial, taskBoard } from "./access";
import { ensure, exact, found, id, integer, literal, memoryEnabled, pageQuery, POLICY_VERSION, requireEnabled, requireMemory, revisionMatches, versions, watchEnabled, workEnabled, type Data } from "./protocol";
import { changeRequest } from "./changes";
import type { Agent, Binding, Permission, Source, VersionRef } from "./records";
import { available, type WorkStore } from "./store";
import { workProviderReady } from "./provider";

export function agentSummary(agent: Agent) {
  const active = agent.status === "active" && agent.executor === "kanana" && workProviderReady();
  return {
    agentId: agent.agent_id, name: agent.name, role: agent.role, executor: agent.executor,
    revision: agent.revision, agentRevision: agent.revision, status: agent.status, personaId: agent.persona_id,
    available: active, reason: active ? undefined : agent.status !== "active" ? "담당이 중지되었습니다." : "서버의 Kanana 연결 설정이 필요합니다.",
  };
}

export function localDraftEnabled(owner: string) {
  return workEnabled(owner) && process.env.WORK_CLI_USERS?.split(",").some(value => value.trim() === owner) === true;
}

const codes = { create_document: "draft", revise_document: "suggest", review: "review", use_memory: "use_memory", observe: "observe" };
const writerPermissions: Permission[] = ["revise_document", "create_document"];

function fromPermissions(agent: Agent, value: unknown) {
  ensure(Array.isArray(value) && new Set(value).size === value.length);
  const allowed: Permission[] = [...(agent.role === "writer" ? writerPermissions : ["review"] as const), "use_memory", "observe"];
  return value.map(code => {
    const match = allowed.find(p => codes[p] === code);
    ensure(match, 422, "INVALID_PERMISSION", "작성과 검토는 별도 담당에게 배정해 주세요.");
    return match;
  }).sort();
}

async function features(tx: WorkStore, taskId: string) {
  const hasMemories = available(await tx.db.from("work_agent_memories").select("memory_id").eq("user_id", tx.owner)
    .eq("task_id", taskId).in("state", ["candidate", "confirmed", "stale"]).limit(1)).length > 0;
  const hasWatches = available(await tx.db.from("work_agent_watches").select("rule_id").eq("user_id", tx.owner)
    .eq("task_id", taskId).limit(1)).length > 0;
  return { memoryEnabled: memoryEnabled(tx.owner), hasMemories, watchEnabled: watchEnabled(tx.owner), hasWatches };
}

async function summary(tx: WorkStore, agent: Agent, binding: Binding, sourceIds: string[], board: Awaited<ReturnType<typeof taskBoard>>["board"]) {
  const info = agentSummary(agent);
  await tx.load(sourceIds);
  const sourceRefs: VersionRef[] = [];
  for (const key of sourceIds) {
    try {
      const source = await independent(tx, key, board);
      sourceRefs.push({ id: key, revision: source.version });
    } catch (error) { recoverableDenial(error); }
  }
  return {
    ...info, bindingRevision: binding.revision, bindingStatus: binding.status, policyVersion: POLICY_VERSION,
    available: info.available && binding.status === "active", permissions: binding.permissions.map(p => codes[p]),
    pcAvailable: localDraftEnabled(tx.owner) && agent.role === "writer" && agent.status === "active" &&
      binding.status === "active" && binding.permissions.includes("create_document"),
    reason: binding.status === "active" ? info.reason : "이 업무의 배정이 중지되었습니다.",
    sourceIds: [...sourceIds].sort(), sourceRefs,
  };
}

export async function listAgents(tx: WorkStore, input: Data) {
  const page = pageQuery(tx.owner, "agents", exact(input, ["taskId", "boardItemId", "limit", "cursor"]));
  const scoped = input.taskId !== undefined || input.boardItemId !== undefined;
  const taskId = scoped ? id(input.taskId) : "";
  const context = scoped ? await taskBoard(tx, taskId, id(input.boardItemId)) : null;
  let query = tx.db.from("work_agents").select("*").eq("user_id", tx.owner);
  if (page.last) { query = query.gt("agent_id", page.last); }
  const rows = available(await query.order("agent_id").limit(page.size + 1)) as Agent[];
  const items = [];
  for (const agent of rows.slice(0, page.size)) {
    const key = { task_id: taskId, agent_id: agent.agent_id };
    const binding = context && await tx.one("work_agent_bindings", key);
    if (!context || !binding || binding.board_item_id !== context.item.id) {
      items.push({ ...agentSummary(agent), bindingRevision: 0, bindingStatus: "unbound", sourceIds: [], sourceRefs: [],
        policyVersion: POLICY_VERSION, permissions: [] });
      continue;
    }
    const sources = await tx.rows("work_agent_sources", key, 20);
    items.push(await summary(tx, agent, binding, sources.map(s => s.source_id), context.board));
  }
  return { items, ...scoped ? await features(tx, taskId) : {}, nextCursor: rows.length > page.size ? page.next(rows[page.size - 1].agent_id) : null };
}

async function endPending(tx: WorkStore, agentId: string, taskId?: string) {
  const match = { agent_id: agentId, ...(taskId ? { task_id: taskId } : {}) };
  const now = new Date().toISOString();
  for (const status of ["queued", "claimed", "running"] as const) {
    for (const run of await tx.rows("work_agent_runs", { ...match, status }, 6)) {
      if (status === "running" && run.scope.executionTarget === "device" && run.cancel_requested_at) { continue; }
      tx.put("work_agent_runs", { ...run, revision: run.revision + 1, reason: "ASSIGNMENT_CHANGED", cancel_requested_at: now,
        ...(status === "running" ? {} : { status: "cancelled" as const, prompt: null, lease_id: null, lease_until: null, finished_at: now }) });
    }
  }
}

export async function setAgent(tx: WorkStore, agentId: string, body: Data) {
  requireEnabled(tx.owner);
  exact(body, ["requestId", "role", "name", "status", "executor", "personaId", "expectedRevision"]);
  const prior = await tx.one("work_agents", { agent_id: agentId });
  const modern = memoryEnabled(tx.owner) || body.requestId !== undefined || body.role === "reviewer" || prior?.role === "reviewer";
  if (modern) { requireMemory(tx.owner); }
  const change = modern ? await changeRequest(tx, "agent", agentId, body) : null;
  if (change?.prior) { return { ...agentSummary(found(prior)), repeated: true }; }
  revisionMatches(integer(body.expectedRevision, 0), prior?.revision ?? 0);
  const role = modern ? body.role : body.role ?? prior?.role;
  const executor = modern ? body.executor : body.executor ?? prior?.executor;
  const status = modern ? body.status : body.status ?? prior?.status ?? "active";
  ensure((role === "writer" || role === "reviewer") && (status === "active" || status === "paused" || status === "draft"));
  ensure(executor === "kanana", 403, "UNSUPPORTED_EXECUTOR", "업무 전용 서버 실행기만 선택할 수 있습니다.");
  if (prior && prior.role !== role) {
    const bound = available(await tx.db.from("work_agent_bindings").select("task_id").eq("user_id", tx.owner)
      .eq("agent_id", agentId).limit(1));
    ensure(!bound.length && prior.status === "draft", 409, "ROLE_IN_USE", "사용 중인 역할은 바꿀 수 없습니다. 새 담당을 등록해 주세요.");
  }
  ensure(!prior || status !== "draft" || prior.status === "draft", 422, "INVALID_TRANSITION", "등록한 담당은 일시 중지할 수 있습니다.");
  const agent: Agent = {
    agent_id: agentId, name: literal(body.name ?? prior?.name ?? (role === "writer" ? "작성 담당" : "검토 담당"), 160),
    role, executor, status, revision: (prior?.revision ?? 0) + 1,
    persona_id: body.personaId === undefined ? prior?.persona_id ?? null : body.personaId === null ? null : id(body.personaId),
  };
  tx.put("work_agents", agent);
  if (prior) { await endPending(tx, agentId); }
  change?.save(agent.revision, { agentId });
  return agentSummary(agent);
}

export async function defaultBinding(tx: WorkStore, input: Data) {
  requireEnabled(tx.owner);
  exact(input, ["taskId", "boardItemId"]);
  const taskId = id(input.taskId);
  const boardItemId = id(input.boardItemId);
  const { board } = await taskBoard(tx, taskId, boardItemId);
  const candidates = available(await tx.db.from("work_agents").select("*").eq("user_id", tx.owner)
    .eq("role", "writer").order("created_at").order("agent_id").limit(1)) as Agent[];
  const agent = candidates[0] ?? {
    agent_id: randomUUID(), name: "작성 담당", role: "writer", executor: "kanana", status: "active", revision: 1, persona_id: null,
  };
  if (!candidates.length) { tx.put("work_agents", agent); }
  const keys = { task_id: taskId, agent_id: agent.agent_id };
  let binding: Binding | undefined = await tx.one("work_agent_bindings", keys);
  if (!binding) {
    binding = { ...keys, board_item_id: boardItemId, status: "active",
      permissions: memoryEnabled(tx.owner) ? [...writerPermissions, "use_memory"] : writerPermissions, revision: 1 };
    tx.put("work_agent_bindings", binding);
  }
  ensure(binding.board_item_id === boardItemId, 409, "BINDING_CHANGED", "원래 배정된 보드에서 다시 열어 주세요.");
  const sources = await tx.rows("work_agent_sources", keys, 20);
  return { ...await features(tx, taskId), ...await summary(tx, agent, binding, sources.map(row => row.source_id), board) };
}

export async function setBinding(tx: WorkStore, agentId: string, taskId: string, input: Data) {
  requireEnabled(tx.owner);
  const modern = "requestId" in input || "permissions" in input || "sourceRefs" in input;
  const keys = modern ? ["requestId", "sourceRefs", "permissions"] : ["role", "sourceIds"];
  exact(input, ["boardItemId", "expectedRevision", "status", ...keys]);
  if (modern) { requireMemory(tx.owner); }
  const boardId = id(input.boardItemId);
  const { board } = await taskBoard(tx, taskId, boardId);
  const agent = found(await tx.one("work_agents", { agent_id: agentId }));
  ensure(modern || (agent.role === input.role && agent.role === "writer"), 403, "ROLE_FORBIDDEN", "담당 역할을 확인해 주세요.");
  const key = { agent_id: agentId, task_id: taskId };
  const before = await tx.one("work_agent_bindings", key);
  const prior = await tx.rows("work_agent_sources", key, 20);
  const permissions = modern ? fromPermissions(agent, input.permissions) :
    before?.permissions ?? (memoryEnabled(tx.owner) ? [...writerPermissions, "use_memory" as const] : writerPermissions);
  const refs = modern ? versions(input.sourceRefs, 20) : undefined;
  const change = modern ? await changeRequest(tx, "binding", agentId, { ...input, taskId, sourceRefs: refs, permissions }) : null;
  if (change?.prior) {
    return { ...await features(tx, taskId), ...await summary(tx, agent, found(before), prior.map(s => s.source_id), board), repeated: true };
  }
  revisionMatches(integer(input.expectedRevision, 0), before?.revision ?? 0);
  const status = modern ? input.status : input.status ?? before?.status ?? "active";
  ensure(status === "active" || status === "paused" || (modern && status === "revoked"));
  ensure(!before || before.status !== "revoked" || modern, 403, "ASSIGNMENT_INACTIVE", "해제한 배정을 먼저 확인해 주세요.");
  const binding: Binding = {
    ...key, status, board_item_id: boardId, permissions, revision: (before?.revision ?? 0) + 1,
  };
  const requested = refs?.map(ref => ref.id) ?? input.sourceIds ?? prior.map(row => row.source_id);
  ensure(Array.isArray(requested) && requested.length <= 20 && new Set(requested).size === requested.length);
  const ids = requested.map(value => id(value)).sort();
  if (status === "active") {
    ensure(agent.status === "active", 403, "ASSIGNMENT_INACTIVE", "먼저 담당을 활성화해 주세요.");
    await tx.load(ids);
    for (const sourceId of ids) {
      ensure(!modern || linkedIds(board).includes(sourceId), 403, "SOURCE_NOT_BOUND", "먼저 이 업무에 원본을 연결해 주세요.");
      const item = await independent(tx, sourceId, board);
      ensure(!refs || refs.find(ref => ref.id === sourceId)?.revision === item.version,
        409, "SOURCE_CHANGED", "원본의 현재 버전을 다시 선택해 주세요.");
    }
  } else {
    ensure(ids.every(value => prior.some(row => row.source_id === value)));
  }
  tx.put("work_agent_bindings", binding);
  for (const source of prior) {
    if (!ids.includes(source.source_id)) { tx.delete("work_agent_sources", { ...key, source_id: source.source_id }); }
  }
  for (const sourceId of ids) {
    tx.put("work_agent_sources", { ...key, source_id: sourceId, binding_revision: binding.revision,
      policy_version: POLICY_VERSION, purpose: "both" } satisfies Source);
  }
  if (before) { await endPending(tx, agentId, taskId); }
  change?.save(binding.revision, { agentId, taskId, sourceRefs: refs });
  return { ...await features(tx, taskId), ...await summary(tx, agent, binding, ids, board) };
}

export async function sourceList(tx: WorkStore, input: Data) {
  requireEnabled(tx.owner);
  exact(input, ["taskId", "boardItemId", "agentId", "sourceId", "cursor", "limit"]);
  const ctx = await assignment(tx, id(input.taskId), id(input.boardItemId), id(input.agentId));
  if (input.sourceId !== undefined) {
    const item = await allowedSource(tx, ctx, id(input.sourceId), "reference");
    return { id: item.id, revision: item.version, title: item.title, content: item.content };
  }
  const sourceIds = ctx.sources.map(row => row.source_id);
  const page = pageQuery(tx.owner, "linked", input).list(linkedIds(ctx.board), key => key);
  await tx.load(page.items);
  const items = await Promise.all(page.items.map(async key => {
    const permitted = assigned(ctx.sources.find(row => row.source_id === key), ctx);
    try {
      const item = await independent(tx, key, ctx.board);
      return { id: item.id, revision: item.version, title: item.title, assigned: permitted, allowed: true };
    } catch (error) {
      recoverableDenial(error);
      return { id: key, revision: 0, title: "사용할 수 없는 자료", assigned: permitted, allowed: false, reason: "원본과 전송 정책을 확인해 주세요." };
    }
  }));
  return { ...page, items, sourceIds };
}

export async function sourceCandidates(tx: WorkStore, input: Data) {
  requireEnabled(tx.owner);
  exact(input, ["taskId", "boardItemId", "cursor", "limit"]);
  const { board } = await taskBoard(tx, id(input.taskId), id(input.boardItemId));
  const linked = new Set(linkedIds(board));
  const page = pageQuery(tx.owner, "candidates", input);
  let query = tx.db.from("unified_items").select("id,title,version,attributes").eq("user_id", tx.owner)
    .is("deleted_at", null).eq("ai_policy", "cloud_allowed").in("privacy_scope", ["cloud_private", "external_allowed"])
    .in("item_type", ["document", "reference", "note"]);
  if (page.last) { query = query.gt("id", page.last); }
  const rows = available(await query.order("id").limit(page.size + 1));
  const items = rows.slice(0, page.size).filter(row => !linked.has(row.id) && !row.attributes?.workCanvas)
    .map(row => ({ id: row.id as string, title: row.title as string, revision: row.version as number }));
  return { items, nextCursor: rows.length > page.size ? page.next(rows[page.size - 1].id) : null };
}
