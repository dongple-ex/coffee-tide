import "server-only";
import { randomUUID } from "node:crypto";
import { closeMemory, ended, memoryParts } from "./memoryAccess";
import { DAY, ensure, exact, found, id, integer, pageQuery, POLICY_VERSION, requireWatch, WorkError, type Data } from "./protocol";
import type { Watch } from "./records";
import { adminClient, available, transaction, WorkStore } from "./store";
import { compareSource, eventKey, sourceFingerprint } from "./watchCompare";
import { watchAccess } from "./watches";

const batch = 50;

async function invalidate(tx: WorkStore, rule: Watch, version?: number) {
  const affected: string[] = [];
  let last: string | undefined;
  for (;;) {
    let query = tx.db.from("work_memory_sources").select("memory_id,source_revision").eq("user_id", tx.owner)
      .eq("source_kind", "item").eq("source_id", rule.source_id);
    if (last) { query = query.gt("memory_id", last); }
    const sources = available(await query.order("memory_id").limit(100));
    for (const link of sources) {
      if (link.source_revision === version) { continue; }
      const memory = await tx.one("work_agent_memories", { task_id: rule.task_id, memory_id: link.memory_id });
      if (!memory || ended(memory)) { continue; }
      if (version && memory.kind === "decision") { affected.push(memory.memory_id); }
      if (version && memory.state === "stale") { continue; }
      closeMemory(tx, memory, await memoryParts(tx, memory), version ? "stale" : "revoked", version ? "SOURCE_CHANGED" : "SOURCE_FORBIDDEN");
    }
    if (sources.length < 100) { return affected; }
    last = sources[sources.length - 1].memory_id;
  }
}

function outcome(ruleId: string, decision: string, reason: string) {
  return { ruleId, decision, reason, runId: null };
}

async function observe(tx: WorkStore, ruleId: string, revision: number) {
  const rule = found(await tx.one("work_agent_watches", { rule_id: ruleId }));
  if (rule.status !== "active" || rule.revision !== revision) {
    return outcome(ruleId, "skipped", rule.status === "active" ? "REVISION_CHANGED" : "INACTIVE");
  }
  const now = Date.now();
  const at = new Date(now).toISOString();
  const failed = (reason: string) => {
    tx.put("work_agent_watches", { ...rule, last_attempt_at: at, last_error: reason });
    return outcome(ruleId, "failed", reason);
  };
  let access;
  try {
    access = await watchAccess(tx, rule);
    ensure(access.bindingRevision === rule.binding_revision && access.agentRevision === rule.agent_revision,
      409, "ASSIGNMENT_CHANGED", "담당의 배정이 변경되었습니다.");
  } catch (error) {
    if (!(error instanceof WorkError)) { throw error; }
    if (error.status >= 500) { return failed(error.code); }
    const pause = ["ASSIGNMENT_INACTIVE", "TASK_INACTIVE", "NOT_ASSIGNED", "ASSIGNMENT_CHANGED"].includes(error.code);
    if (!pause) { await invalidate(tx, rule); }
    tx.put("work_agent_watches", { ...rule, revision: rule.revision + 1, status: pause ? "paused" : "revoked",
      last_attempt_at: at, last_error: error.code, gap: true });
    return outcome(ruleId, "skipped", error.code);
  }
  const { source } = access;
  const fingerprint = sourceFingerprint(rule.selector, source);
  const { decision, reason, gap } = compareSource(rule, { version: source.version, fingerprint }, now);
  if (decision === "failed") { return failed(reason); }
  const fromVersion = rule.last_source_version;
  const toVersion = source.version;
  const result = { ...outcome(ruleId, decision, reason), fromVersion, toVersion, gap };
  const current = { ...rule, last_attempt_at: at, last_success_at: at, last_error: null };
  if (decision === "same") {
    tx.put("work_agent_watches", { ...current, gap: rule.gap || now - Date.parse(rule.last_success_at) > 30 * DAY });
    return result;
  }
  const key = eventKey(tx.owner, ruleId, revision, rule.source_id, source.version);
  const affected = await invalidate(tx, rule, source.version);
  tx.put("work_agent_watches", { ...current, last_source_version: toVersion, last_fingerprint: fingerprint, gap });
  tx.put("work_agent_decisions", { event_key: key, rule_id: ruleId, rule_revision: revision, source_id: rule.source_id,
    source_version: toVersion, decision, reason, policy_version: POLICY_VERSION, observed_at: at, run_id: null });
  if (decision === "ignored") { return result; }
  const alertId = randomUUID();
  tx.put("work_alerts", { alert_id: alertId, event_key: key, task_id: rule.task_id, state: "unread", revision: 1,
    from_version: fromVersion, to_version: toVersion, read_at: null, dismissed_at: null, affected_memory_ids: affected, gap });
  return { ...result, alertId };
}

async function selectRules(tx: WorkStore, input: Data) {
  if (input.reason !== "resume" && input.ruleId !== undefined) {
    exact(input, ["reason", "ruleId", "expectedRevision", "sourceVersion"]);
    if (input.sourceVersion !== undefined) { integer(input.sourceVersion); }
    const rule = { rule_id: id(input.ruleId), revision: integer(input.expectedRevision) };
    return { selected: [rule], nextCursor: null };
  }
  let query = tx.db.from("work_agent_watches").select("rule_id,revision").eq("user_id", tx.owner).eq("status", "active");
  if (input.reason === "resume") {
    exact(input, ["reason", "cursor"]);
  } else {
    exact(input, ["reason", "changedSourceIds", "cursor"]);
    ensure(Array.isArray(input.changedSourceIds) && input.changedSourceIds.length > 0 && input.changedSourceIds.length <= batch);
    const ids = [...new Set(input.changedSourceIds.map(value => id(value)))].sort();
    query = query.in("source_id", ids);
  }
  const page = pageQuery(tx.owner, "watch-check", { ...input, limit: batch });
  if (page.last) { query = query.gt("rule_id", page.last); }
  const rows = available(await query.order("rule_id").limit(batch + 1)) as Pick<Watch, "rule_id" | "revision">[];
  return { selected: rows.slice(0, batch), nextCursor: rows.length > batch ? page.next(rows[batch - 1].rule_id) : null };
}

async function pruneDecisions(tx: WorkStore) {
  const rows = available(await tx.db.from("work_agent_decisions").select("event_key").eq("user_id", tx.owner)
    .lt("created_at", new Date(Date.now() - 30 * DAY).toISOString()).order("created_at").limit(100));
  for (const row of rows) { tx.delete("work_agent_decisions", row); }
}

export async function checkWatches(owner: string, input: Data) {
  requireWatch(owner);
  ensure(input.reason === "resume" || input.reason === "sync" || input.reason === undefined);
  const db = adminClient();
  const { selected, nextCursor } = await selectRules(new WorkStore(owner, db), input);
  const items = [];
  for (const rule of selected) {
    try {
      const { value } = await transaction(owner, tx => observe(tx, rule.rule_id, rule.revision), db);
      items.push(value);
    } catch (error) {
      if (error instanceof WorkError && error.status === 404 && input.ruleId !== undefined) { throw error; }
      items.push(outcome(rule.rule_id, "failed", error instanceof WorkError ? error.code : "UNAVAILABLE"));
    }
  }
  if (input.reason === "resume" && !nextCursor) { await transaction(owner, pruneDecisions, db); }
  const checked = items.filter(item => item.decision === "notified").length;
  const failed = items.filter(item => item.decision === "failed").length;
  return { checked, ignored: items.length - checked - failed, failed, nextCursor, items };
}
