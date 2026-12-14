import "server-only";
import { randomUUID } from "node:crypto";
import { allowedSource, assigned, assignment, independent, linkedIds, recoverableDenial, taskBoard } from "./access";
import { ensure, exact, found, id, integer, literal, pageQuery, POLICY_VERSION, requireEnabled, revisionMatches, type Data } from "./protocol";
import type { Agent, Binding, Operation, Source } from "./records";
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

function summary(agent: Agent, binding: Binding, sourceIds: string[]) {
  const info = agentSummary(agent);
  return {
    ...info, bindingRevision: binding.revision, bindingStatus: binding.status, policyVersion: POLICY_VERSION,
    available: info.available && binding.status === "active",
    reason: binding.status === "active" ? info.reason : "이 업무의 배정이 중지되었습니다.",
    sourceIds: [...sourceIds].sort(),
  };
}

export async function listAgents(tx: WorkStore, input: Data) {
  const page = pageQuery(tx.owner, "agents", exact(input, ["limit", "cursor"]));
  let query = tx.db.from("work_agents").select("*").eq("user_id", tx.owner);
  if (page.last) { query = query.gt("agent_id", page.last); }
  const rows = available(await query.order("agent_id").limit(page.size + 1)) as Agent[];
  return { items: rows.slice(0, page.size).map(agentSummary), nextCursor: rows.length > page.size ? page.next(rows[page.size - 1].agent_id) : null };
}

async function endPending(tx: WorkStore, agentId: string, taskId?: string) {
  const match = { agent_id: agentId, ...(taskId ? { task_id: taskId } : {}) };
  const now = new Date().toISOString();
  for (const status of ["queued", "claimed", "running"] as const) {
    for (const run of await tx.rows("work_agent_runs", { ...match, status }, 6)) {
      tx.put("work_agent_runs", { ...run, revision: run.revision + 1, reason: "ASSIGNMENT_CHANGED", cancel_requested_at: now,
        ...(status === "running" ? {} : { status: "cancelled" as const, prompt: null, lease_id: null, lease_until: null, finished_at: now }) });
    }
  }
}

export async function setAgent(tx: WorkStore, agentId: string, body: Data) {
  requireEnabled(tx.owner);
  exact(body, ["role", "name", "status", "executor", "personaId", "expectedRevision"]);
  const prior = await tx.one("work_agents", { agent_id: agentId });
  revisionMatches(integer(body.expectedRevision, 0), prior?.revision ?? 0);
  const role = body.role ?? prior?.role;
  const executor = body.executor ?? prior?.executor;
  const status = body.status ?? prior?.status ?? "active";
  ensure(role === "writer" && (status === "active" || status === "paused"));
  ensure(executor === "kanana", 403, "UNSUPPORTED_EXECUTOR", "업무 전용 서버 실행기만 선택할 수 있습니다.");
  const agent: Agent = {
    agent_id: agentId, name: literal(body.name ?? prior?.name, 160), role, executor, status, revision: (prior?.revision ?? 0) + 1,
    persona_id: body.personaId === undefined ? prior?.persona_id ?? null : body.personaId === null ? null : id(body.personaId),
  };
  tx.put("work_agents", agent);
  if (prior) { await endPending(tx, agentId); }
  return agentSummary(agent);
}

const writerPermissions: Operation[] = ["revise_document", "create_document"];

export async function defaultBinding(tx: WorkStore, input: Data) {
  requireEnabled(tx.owner);
  exact(input, ["taskId", "boardItemId"]);
  const taskId = id(input.taskId);
  const boardItemId = id(input.boardItemId);
  await taskBoard(tx, taskId, boardItemId);
  const candidates = available(await tx.db.from("work_agents").select("*").eq("user_id", tx.owner)
    .eq("role", "writer").order("created_at").order("agent_id").limit(1)) as Agent[];
  const agent = candidates[0] ?? {
    agent_id: randomUUID(), name: "작성 담당", role: "writer", executor: "kanana", status: "active", revision: 1, persona_id: null,
  };
  if (!candidates.length) { tx.put("work_agents", agent); }
  const keys = { task_id: taskId, agent_id: agent.agent_id };
  let binding: Binding | undefined = await tx.one("work_agent_bindings", keys);
  if (!binding) {
    binding = { ...keys, board_item_id: boardItemId, status: "active", permissions: writerPermissions, revision: 1 };
    tx.put("work_agent_bindings", binding);
  }
  ensure(binding.board_item_id === boardItemId, 409, "BINDING_CHANGED", "원래 배정된 보드에서 다시 열어 주세요.");
  const sources = await tx.rows("work_agent_sources", keys, 20);
  return summary(agent, binding, sources.map(row => row.source_id));
}

export async function setBinding(tx: WorkStore, agentId: string, taskId: string, input: Data) {
  requireEnabled(tx.owner);
  exact(input, ["boardItemId", "role", "sourceIds", "expectedRevision", "status"]);
  const boardId = id(input.boardItemId);
  const { board } = await taskBoard(tx, taskId, boardId);
  const agent = found(await tx.one("work_agents", { agent_id: agentId }));
  ensure(agent.role === input.role && agent.role === "writer", 403, "ROLE_FORBIDDEN", "담당 역할을 확인해 주세요.");
  const key = { agent_id: agentId, task_id: taskId };
  const before = await tx.one("work_agent_bindings", key);
  revisionMatches(integer(input.expectedRevision, 0), before?.revision ?? 0);
  const status = input.status ?? before?.status ?? "active";
  ensure(status === "active" || status === "paused");
  const binding: Binding = {
    ...key, status, board_item_id: boardId, permissions: writerPermissions, revision: (before?.revision ?? 0) + 1,
  };
  const prior = await tx.rows("work_agent_sources", key, 20);
  const requested = input.sourceIds ?? prior.map(row => row.source_id);
  ensure(Array.isArray(requested) && requested.length <= 20 && new Set(requested).size === requested.length);
  const ids = requested.map(value => id(value)).sort();
  if (status === "active") {
    await tx.load(ids);
    for (const sourceId of ids) { await independent(tx, sourceId, board); }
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
  return summary(agent, binding, ids);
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
