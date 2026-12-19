import "server-only";
import { allowedSource, assignment, recoverableDenial, type Assignment } from "./access";
import { DAY, ensure, found, revisionMatches, WorkError } from "./protocol";
import type { MemoryRecord, MemoryShare, MemorySource, RunScope, VersionRef } from "./records";
import type { WorkStore } from "./store";

export const MEMORY_LIFETIME = 7 * DAY;
export function ended(row: MemoryRecord) {
  return row.state === "revoked" || row.state === "expired" || row.state === "discarded";
}

export function memoryDeadline(row: MemoryRecord, sources: MemorySource[]) {
  const times = [row.expires_at, ...sources.map(s => s.valid_until)].filter((at): at is string => !!at);
  return Math.min(...times.map(at => Date.parse(at)));
}

export async function memoryParts(tx: WorkStore, row: MemoryRecord) {
  const key = { memory_id: row.memory_id };
  const [sources, shares] = await Promise.all([
    tx.rows("work_memory_sources", key, 12), tx.rows("work_memory_shares", key, 100),
  ]);
  return { sources, shares };
}

export interface Parts { sources: MemorySource[]; shares: MemoryShare[] }

export function replaceMemory(tx: WorkStore, row: MemoryRecord, previous: Parts, next: Parts) {
  const key = { memory_id: row.memory_id };
  for (const source of previous.sources) {
    tx.delete("work_memory_sources", { ...key, source_kind: source.source_kind, source_id: source.source_id });
  }
  for (const share of previous.shares) {
    tx.delete("work_memory_shares", { ...key, recipient_agent_id: share.recipient_agent_id });
  }
  tx.put("work_agent_memories", row);
  for (const source of next.sources) { tx.put("work_memory_sources", source); }
  for (const share of next.shares) { tx.put("work_memory_shares", share); }
}

export function closeMemory(tx: WorkStore, previous: MemoryRecord, parts: Parts, state: "stale" | "expired" | "revoked" | "discarded", reason: string) {
  const revision = previous.revision + 1;
  const row: MemoryRecord = {
    ...previous, state, revision, reason, allow_model_use: false,
    ...(state === "stale" ? {} : { content: null, decision_key: null, confirmed_by: null, confirmed_at: null }),
  };
  const sources = state === "stale" ? parts.sources.map(s => ({ ...s, memory_revision: revision,
    source_revision: s.source_kind === "user" ? revision : s.source_revision })) : [];
  replaceMemory(tx, row, parts, { sources, shares: [] });
  return { row, parts: { sources, shares: [] } };
}

async function auditSource(tx: WorkStore, owner: Assignment, source: MemorySource, viewer: Assignment, trail: Set<string>) {
  if (source.source_kind === "user") {
    ensure(source.source_id === source.memory_id && source.source_revision === source.memory_revision, 403, "UNVERIFIED_SOURCE");
    return;
  }
  if (source.source_kind === "item") {
    const item = await allowedSource(tx, owner, source.source_id, "reference");
    if (owner.agent.agent_id !== viewer.agent.agent_id) { await allowedSource(tx, viewer, source.source_id, "reference"); }
    return item.version;
  }
  const run = found(await tx.one("work_agent_runs", { run_id: source.source_id }));
  ensure(run.task_id === owner.task.id && run.agent_id === owner.agent.agent_id && run.board_item_id === owner.item.id &&
    run.status === "succeeded" && run.operation !== "review" && owner.binding.permissions.includes(run.operation),
    403, "UNVERIFIED_SOURCE", "확인할 수 없는 실행 결과입니다.");
  const output = found(await tx.one("work_agent_outputs", { run_id: source.source_id }));
  revisionMatches(source.source_revision, output.revision);
  ensure(!["revoked", "stale"].includes(output.state), 403, "SOURCE_FORBIDDEN");
  if (source.valid_until) {
    ensure(output.body && Date.parse(output.expires_at) > Date.now(), 410, "MEMORY_EXPIRED", "유일한 근거의 보관 기간이 지났습니다.");
    tx.before(output.expires_at);
  }
  for (const ref of run.scope.memoryRefs ?? []) {
    await usableMemory(tx, owner, run.thread_id, ref, trail);
    if (owner.agent.agent_id !== viewer.agent.agent_id) { await usableMemory(tx, viewer, "", ref, trail); }
  }
}

export async function assessMemory(tx: WorkStore, row: MemoryRecord, parts: Parts, viewer: Assignment, trail = new Set<string>()) {
  const current = new Map<string, number>();
  const result = (state: MemoryRecord["state"], reason: string | null) => ({ state, reason, current });
  if (ended(row)) { return result(row.state, row.reason); }
  const deadline = memoryDeadline(row, parts.sources);
  if (deadline <= Date.now()) { return result("expired", "MEMORY_EXPIRED"); }
  if (Number.isFinite(deadline)) { tx.before(deadline); }
  try {
    ensure(!trail.has(row.memory_id), 409, "EVIDENCE_CHANGED", "근거가 변경되었습니다.");
    const seen = new Set(trail).add(row.memory_id);
    const owner = viewer.agent.agent_id === row.agent_id ? viewer : await assignment(tx, row.task_id, viewer.item.id, row.agent_id);
    ensure(owner.agent.role === "writer" && owner.binding.permissions.includes("use_memory") && parts.sources.length &&
      parts.sources.every(s => s.memory_revision === row.revision), 403, "UNVERIFIED_SOURCE");
    let stale = row.state === "stale";
    for (const source of parts.sources) {
      const version = await auditSource(tx, owner, source, viewer, seen);
      if (version !== undefined) {
        current.set(source.source_id, version);
        if (version !== source.source_revision) { stale = true; }
      }
    }
    return stale ? result("stale", "SOURCE_CHANGED") : result(row.state, row.reason);
  } catch (error) {
    const reason = recoverableDenial(error);
    if (error instanceof WorkError && error.status === 410) { return result("expired", reason); }
    if (error instanceof WorkError && error.status === 409) { return result("stale", reason); }
    return result("revoked", reason);
  }
}

export function canReadMemory(row: MemoryRecord, parts: Parts, viewer: Assignment, threadId?: string) {
  if (row.task_id !== viewer.task.id) { return false; }
  if (row.kind === "summary") { return row.agent_id === viewer.agent.agent_id && row.thread_id === threadId; }
  if (row.agent_id === viewer.agent.agent_id) { return true; }
  return row.state === "confirmed" && parts.shares.some(share => share.recipient_agent_id === viewer.agent.agent_id &&
    share.memory_revision === row.revision && share.task_id === row.task_id && share.binding_revision === viewer.binding.revision);
}

async function usableMemory(tx: WorkStore, viewer: Assignment, thread: string, ref: VersionRef, trail: Set<string>) {
  const memory = found(await tx.one("work_agent_memories", { memory_id: ref.id, task_id: viewer.task.id }));
  const parts = await memoryParts(tx, memory);
  ensure(viewer.binding.permissions.includes("use_memory") && canReadMemory(memory, parts, viewer, thread),
    403, "MEMORY_FORBIDDEN", "이 담당이나 갈래에 공유되지 않은 기억입니다.");
  revisionMatches(ref.revision, memory.revision);
  const assessment = await assessMemory(tx, memory, parts, viewer, trail);
  ensure(assessment.state !== "expired", 410, "MEMORY_EXPIRED", "기억의 보관 기한이 지났습니다.");
  ensure(assessment.state !== "stale", 409, "EVIDENCE_CHANGED", "근거가 바뀌었습니다. 업무 기억을 다시 확인해 주세요.");
  ensure(assessment.state === "confirmed" && memory.confirmed_by === tx.owner && memory.confirmed_at &&
    memory.content && memory.allow_model_use, 403, "MEMORY_FORBIDDEN", "확인하고 전송에 동의한 기억만 선택할 수 있습니다.");
  return { record: memory, parts, item: { id: memory.memory_id, revision: memory.revision, text: memory.content } };
}

export async function authorizedMemories(tx: WorkStore, viewer: Assignment, scope: RunScope) {
  const decisions = [];
  let summary;
  for (const ref of scope.memoryRefs ?? []) {
    const matched = await usableMemory(tx, viewer, scope.threadId, ref, new Set());
    if (matched.record.kind === "summary") {
      ensure(!summary && scope.operation !== "review", 403, "PRIVATE_SUMMARY", "임시 요약은 원래 작성 갈래에서만 사용합니다.");
      summary = matched;
    } else { decisions.push(matched.item); }
  }
  ensure(decisions.length <= 10, 413, "INPUT_TOO_LARGE", "선택한 결정을 10개 이하로 줄여 주세요.");
  return { decisions, summary };
}
