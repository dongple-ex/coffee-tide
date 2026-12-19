import "server-only";
import { assigned, assignment, independent, recoverableDenial, taskBoard } from "./access";
import { changeRequest } from "./changes";
import { ensure, exact, found, id, integer, pageQuery, requireWatch, revisionMatches, type Data } from "./protocol";
import type { Watch } from "./records";
import { available, type WorkStore } from "./store";
import { isWatchSelector, sourceFingerprint } from "./watchCompare";

const keys = ["taskId", "boardItemId", "agentId", "sourceId", "type", "selector", "action"];

function parseTarget(body: Data) {
  ensure(body.action === "notify" && body.type === "source_revision",
    422, "UNSUPPORTED_ACTION", "선택한 자료의 변경 알림만 지원합니다.");
  ensure(isWatchSelector(body.selector), 422, "INVALID_SELECTOR", "본문 또는 제목과 본문을 선택해 주세요.");
  return {
    task_id: id(body.taskId), board_item_id: id(body.boardItemId), agent_id: id(body.agentId), source_id: id(body.sourceId),
    type: body.type, selector: body.selector, action: body.action,
  } satisfies Pick<Watch, "task_id" | "board_item_id" | "agent_id" | "source_id" | "type" | "selector" | "action">;
}

export async function watchAccess(tx: WorkStore, target: Pick<Watch, "task_id" | "board_item_id" | "agent_id" | "source_id">) {
  const { task_id: task, board_item_id: boardId, agent_id: agent, source_id: key } = target;
  const board = await taskBoard(tx, task, boardId);
  const source = await independent(tx, key, board.board);
  const ctx = await assignment(tx, task, boardId, agent);
  const binding = ctx.sources.find(row => row.source_id === key);
  ensure(ctx.binding.permissions.includes("observe") && assigned(binding, ctx) &&
    (binding?.purpose === "reference" || binding?.purpose === "both"),
    403, "NOT_ASSIGNED", "이 담당에게 감시 권한과 해당 원본을 배정해 주세요.");
  ensure(ctx.task.status === "pending", 409, "TASK_INACTIVE", "진행 중인 업무에만 변경 알림을 켤 수 있습니다.");
  return { source, bindingRevision: ctx.binding.revision, agentRevision: ctx.agent.revision };
}

export async function previewWatch(tx: WorkStore, body: Data) {
  requireWatch(tx.owner);
  const target = parseTarget(exact(body, keys));
  try {
    const { source } = await watchAccess(tx, target);
    return { allowed: true, sourceVersion: source.version, sourceTitle: source.title };
  } catch (error) {
    return { allowed: false, reason: recoverableDenial(error) };
  }
}

function describe(row: Watch) {
  return {
    ruleId: row.rule_id, taskId: row.task_id, boardItemId: row.board_item_id, agentId: row.agent_id,
    sourceId: row.source_id, type: row.type, selector: row.selector, action: row.action, status: row.status,
    revision: row.revision, lastSourceVersion: row.last_source_version, lastSuccessAt: row.last_success_at,
    lastAttemptAt: row.last_attempt_at, lastError: row.last_error, gap: row.gap,
  };
}

export async function listWatches(tx: WorkStore, body: Data) {
  const task = id(body.taskId);
  const agent = id(body.agentId);
  const page = pageQuery(tx.owner, "watches", exact(body, ["taskId", "agentId", "cursor", "limit"]));
  found(await tx.one("work_agent_bindings", { task_id: task, agent_id: agent }));
  let query = tx.db.from("work_agent_watches").select("*").eq("user_id", tx.owner).eq("task_id", task).eq("agent_id", agent);
  if (page.last) { query = query.gt("rule_id", page.last); }
  const rows = available(await query.order("rule_id").limit(page.size + 1)) as Watch[];
  const items = [];
  for (const row of rows.slice(0, page.size)) {
    const value = describe(row);
    if (row.status === "retired" || row.status === "revoked") { items.push(value); continue; }
    try {
      const { source } = await watchAccess(tx, row);
      items.push({ ...value, sourceTitle: source.title });
    } catch (error) { items.push({ ...value, lastError: recoverableDenial(error) }); }
  }
  return { items, nextCursor: rows.length > page.size ? page.next(rows[page.size - 1].rule_id) : null };
}

export async function setWatch(tx: WorkStore, ruleId: string, body: Data) {
  const target = parseTarget(exact(body, [...keys, "requestId", "expectedRevision", "expectedSourceVersion", "status"]));
  const status = body.status;
  ensure(status === "active" || status === "paused" || status === "retired");
  const expected = integer(body.expectedRevision, 0);
  const change = await changeRequest(tx, "watch", ruleId, body);
  if (change.prior) { return change.prior.receipt; }
  const prior = await tx.one("work_agent_watches", { rule_id: ruleId });
  if (prior) {
    ensure(prior.task_id === target.task_id, 409, "RULE_SCOPE", "원래 업무에서만 이 규칙을 바꿀 수 있습니다.");
    ensure(prior.status !== "retired" && prior.status !== "revoked", 410, "RULE_ENDED", "종료된 규칙입니다. 새 규칙을 만들어 주세요.");
  }
  revisionMatches(expected, prior?.revision ?? 0);
  const same = prior && prior.agent_id === target.agent_id && prior.board_item_id === target.board_item_id &&
    prior.source_id === target.source_id && prior.selector.length === target.selector.length;
  let row: Watch;
  if (status === "active") {
    requireWatch(tx.owner);
    const access = await watchAccess(tx, target);
    const sameActive = same && prior.status === "active" && prior.binding_revision === access.bindingRevision &&
      prior.agent_revision === access.agentRevision;
    if (!sameActive || body.expectedSourceVersion !== undefined) {
      ensure(integer(body.expectedSourceVersion) === access.source.version, 409, "SOURCE_CHANGED", "자료가 바뀌었습니다. 미리보기를 다시 확인해 주세요.");
    }
    const now = new Date().toISOString();
    row = sameActive ? prior : {
      ...target, rule_id: ruleId, revision: expected + 1, status, last_source_version: access.source.version,
      binding_revision: access.bindingRevision, agent_revision: access.agentRevision,
      last_fingerprint: sourceFingerprint(target.selector, access.source), last_attempt_at: now, last_success_at: now,
      last_error: null, gap: !!prior,
    };
  } else {
    ensure(same && prior, 409, "RULE_SCOPE", "규칙을 중지하거나 종료할 때에는 원래 대상을 유지해 주세요.");
    row = status === prior.status ? prior : { ...prior, status, revision: expected + 1, gap: true };
  }
  if (row !== prior) { tx.put("work_agent_watches", row); }
  const result = describe(row);
  change.save(row.revision, result);
  return result;
}
