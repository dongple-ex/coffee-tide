import "server-only";
import { randomUUID } from "node:crypto";
import { currentSelection, recoverableDenial, taskBoard } from "./access";
import { approvedRequest, scopeInput } from "./context";
import { documentKeys } from "./attach";
import { previousDraft } from "./localDraftServer";
import { consume, runInput } from "./grants";
import { DAY, ensure, exact, fingerprint, found, id, integer, pageQuery, requireEnabled, revisionMatches, type Data } from "./protocol";
import type { Output, Run, Stored } from "./records";
import { available, type WorkStore } from "./store";
import { workDestination } from "./notify";
import { parseReviewResult } from "./reviewResult";
import { purgeMemories } from "./memories";

export function serverRun(run: Run) {
  return (run.execution_target === undefined || run.execution_target === "server") &&
    (run.scope.executionTarget === undefined || run.scope.executionTarget === "server");
}

export async function runStatus(tx: WorkStore, runId: string) {
  const run = found(await tx.one("work_agent_runs", { run_id: runId }));
  await taskBoard(tx, run.task_id, run.board_item_id);
  return { ...brief(run), executionTarget: serverRun(run) ? "server" : "device", cancelRequestedAt: run.cancel_requested_at ?? null };
}

function elapsedDeviceState(run: Run) {
  if (run.execution_target !== "device" || run.scope.executionTarget !== "device" || run.scope.channel !== "web" ||
      run.scope.resultMode !== "document" || !run.scope.deadlineAt) { return; }
  const now = Date.now();
  if (run.status === "queued" && Date.parse(run.scope.deadlineAt) <= now) { return "cancelled"; }
  if (run.status === "claimed" && (Date.parse(run.scope.deadlineAt) <= now ||
      (run.lease_until && Date.parse(run.lease_until) <= now))) { return "cancelled"; }
  if (run.status === "running" && run.lease_until && Date.parse(run.lease_until) <= now) {
    return run.cancel_requested_at ? "discarded" : "unknown";
  }
}

export function expireDevice(tx: WorkStore, run: Run) {
  const state = elapsedDeviceState(run);
  if (!state) { return false; }
  tx.put("work_agent_runs", terminal(run, state, state === "unknown" ? "OUTCOME_UNKNOWN" :
    run.cancel_requested_at ? "USER_CANCELLED" : "EXPIRED"));
  return true;
}

function brief(run: Run) {
  return { runId: run.run_id, requestId: run.request_id, status: elapsedDeviceState(run) ?? run.status, revision: run.revision,
    ...(serverRun(run) ? {} : { executionTarget: "device" as const }) };
}

function accepted(run: Run) {
  return { ...brief(run), ...(run.scope.operation === "review" ? {
    parentRunId: run.scope.parentRunId, parentOutputRevision: run.scope.parentOutputRevision,
  } : {}) };
}

export async function checkQueue(tx: WorkStore, queued: number) {
  if (queued >= 5) {
    for (const row of await tx.rows("work_agent_runs", { status: "queued" }, 5)) {
      if (expireDevice(tx, row)) { queued--; }
    }
  }
  ensure(queued < 5, 429, "QUEUE_FULL", "작업함에 대기 중인 요청이 5건입니다.");
}

export async function enqueue(tx: WorkStore, input: Data, queued: number) {
  requireEnabled(tx.owner);
  const { pushEndpoint, ...data } = input;
  const request = runInput(data);
  const digest = fingerprint({ ...request, pushEndpoint });
  const prior = await tx.one("work_agent_runs", { request_id: request.requestId });
  if (prior) {
    ensure(prior.fingerprint === digest, 409, "REQUEST_KEY_REUSED", "이미 다른 요청에 사용한 요청 번호입니다.");
    await scopeInput(tx, prior.scope, "read");
    return accepted(prior);
  }
  await checkQueue(tx, queued);
  const scope = await consume(tx, request);
  await approvedRequest(tx, scope, request.prompt);
  const notification = await workDestination(tx.owner, request.requestId, pushEndpoint);
  const value: Run = {
    run_id: randomUUID(), task_id: scope.taskId, board_item_id: scope.boardItemId, agent_id: scope.agentId,
    thread_id: scope.threadId, request_id: request.requestId, fingerprint: digest, grant_id: request.inputGrantId,
    prompt: request.prompt, operation: scope.operation, scope: { ...scope, notification }, status: "queued", revision: 1,
    attempt: 0, available_at: new Date().toISOString(), lease_id: null, lease_until: null, started_at: null,
    cancel_requested_at: null, finished_at: null, reason: null, delivery: null,
  };
  tx.put("work_agent_runs", value);
  return accepted(value);
}

export function terminal(run: Run, status: "cancelled" | "failed" | "unknown" | "discarded" | "succeeded", reason: string | null): Run {
  return { ...run, status, scope: { ...run.scope, notification: undefined }, prompt: null, revision: run.revision + 1, lease_id: null, lease_until: null,
    finished_at: new Date().toISOString(), reason };
}

export async function cancelRun(tx: WorkStore, runId: string, input: Data) {
  exact(input, ["expectedRevision", "expectedStatus"]);
  const run = found(await tx.one("work_agent_runs", { run_id: runId }));
  if (run.cancel_requested_at || run.status === "cancelled" || run.status === "discarded") { return brief(run); }
  revisionMatches(integer(input.expectedRevision), run.revision);
  ensure(run.status === input.expectedStatus && ["queued", "claimed", "running"].includes(run.status),
    409, "STATE_CHANGED", "실행 상태가 바뀌어 중단할 수 없습니다.");
  const value = run.status === "running" ? { ...run, revision: run.revision + 1 } : terminal(run, "cancelled", "USER_CANCELLED");
  value.cancel_requested_at = new Date().toISOString();
  tx.put("work_agent_runs", value);
  return { ...brief(value), cancelRequestedAt: value.cancel_requested_at };
}

async function visibleState(tx: WorkStore, run: Stored<Run>, output: Output) {
  if (Date.parse(output.expires_at) <= Date.now()) { return "expired"; }
  if (output.state === "revoked") { return "revoked"; }
  try {
    const { ctx, changed } = await scopeInput(tx, run.scope, "read");
    if (output.state !== "attached" && run.scope.executionTarget === "device" && run.scope.draftRef) {
      await previousDraft(tx, ctx, run.scope, run.scope.draftRef);
    }
    if (output.kind === "document" && changed && output.state !== "attached") { return "needs_review"; }
    if (output.state === "pending" && run.scope.target) { await currentSelection(tx, ctx, run.scope.target); }
    return output.state;
  } catch (error) {
    const reason = recoverableDenial(error);
    return ["DOCUMENT_CHANGED", "DOCUMENT_SHARED", "SOURCE_CHANGED", "ORIGIN_CHANGED"].includes(reason) ? "stale" : "revoked";
  }
}

export async function describeRun(tx: WorkStore, run: Stored<Run>, detail: boolean, includeBoard = false) {
  const { item } = await taskBoard(tx, run.task_id, run.board_item_id);
  const output = run.status === "succeeded" ? await tx.one("work_agent_outputs", { run_id: run.run_id }) : undefined;
  const state = output ? await visibleState(tx, run, output) : null;
  const hidden = !state || ["revoked", "expired", "stale"].includes(state);
  const receipt = detail && output?.decision_id
    ? await tx.one("work_request_receipts", { operation: "decision", request_id: output.decision_id }) : undefined;
  const attachment = output?.kind === "document" && state === "attached"
    ? await tx.one("work_request_receipts", { operation: "attach", request_id: run.run_id }) : undefined;
  const delivery = run.delivery && hidden
    ? { ...run.delivery, references: [], decisions: undefined, summary: undefined, parent: undefined } : run.delivery;
  const deviceEvent = detail && run.scope.executionTarget === "device" && run.status === "succeeded"
    ? await tx.one("work_request_receipts", { operation: "device_attempt", request_id: run.run_id }) : undefined;
  const review = output?.kind === "review" && !hidden && detail ? found(parseReviewResult(found(output.body))) : null;
  const parent = review && run.scope.operation === "review" ? await tx.one("work_agent_runs", { run_id: run.scope.parentRunId }) : null;
  const reviewBody = review?.findings.map(row => row.text).join("\n") || "검토에 필요한 근거가 부족합니다.";
  return {
    ...brief(run), taskId: run.task_id, boardItemId: run.board_item_id, threadId: run.thread_id, agentId: run.agent_id,
    operation: run.operation, createdAt: run.created_at, startedAt: run.started_at, finishedAt: run.finished_at,
    cancelRequestedAt: run.cancel_requested_at, reason: run.reason ?? undefined, target: run.scope.target,
    ...(run.scope.operation === "review" && !hidden ? { parentRunId: run.scope.parentRunId, parentOutputRevision: run.scope.parentOutputRevision } : {}),
    ...(run.scope.executionTarget === "device" && run.scope.resultMode === "document" ? {
      pc: { provider: run.scope.executor, configuredModel: run.scope.model, bytes: run.scope.bytes,
        responseModel: deviceEvent?.receipt.responseModel, requestHash: run.scope.preparedHash?.slice(0, 10) },
    } : {}),
    delivery, fallback: false, receipt: receipt?.receipt,
    board: detail && includeBoard && attachment ? item : undefined,
    output: output ? {
      ...(attachment ? { ...documentKeys(run.run_id), boardVersion: attachment.revision } : {}),
      reason: state === "needs_review" ? run.reason ?? "SOURCE_CHANGED" : undefined,
      kind: output.kind, revision: output.revision, state, provider: output.provider, expiresAt: output.expires_at,
      readAt: output.read_at ? new Date(output.read_at).toISOString() : undefined, appliedAt: output.applied_at ? new Date(output.applied_at).toISOString() : undefined, decisionId: output.decision_id ?? undefined,
      ...(review ? { ...review, citedIds: [...new Set(review.findings.flatMap(row => row.evidenceIds))],
        sameModel: !!parent?.delivery && parent.delivery.model === run.delivery?.model && parent.delivery.provider === run.delivery.provider } : {}),
      evidence: hidden ? [] : output.evidence, body: hidden || !detail ? undefined : review ? reviewBody : output.body,
    } : undefined,
  };
}

export async function runDetail(tx: WorkStore, runId: string, includeBoard = false) {
  return describeRun(tx, found(await tx.one("work_agent_runs", { run_id: runId })), true, includeBoard);
}

export async function runList(tx: WorkStore, input: Data) {
  exact(input, ["taskId", "boardItemId", "agentId", "cardId", "documentId", "threadId", "operation", "limit", "cursor"]);
  const taskId = id(input.taskId);
  const page = pageQuery(tx.owner, "runs", input);
  let query = tx.db.from("work_agent_runs").select("*").eq("user_id", tx.owner).eq("task_id", taskId);
  const filters = { boardItemId: "board_item_id", agentId: "agent_id", cardId: "scope->target->>cardId",
    documentId: "scope->target->>documentId", threadId: "thread_id", operation: "operation" };
  for (const [name, field] of Object.entries(filters)) {
    if (input[name] !== undefined) { query = query.eq(field, id(input[name])); }
  }
  if (page.last) {
    const [at, last] = page.last.split("|");
    ensure(/^[0-9T:.+Z-]+$/.test(at) && /^[a-f0-9-]{36}$/.test(last), 400, "INVALID_CURSOR", "목록을 새로 고쳐 주세요.");
    query = query.or("created_at.lt." + at + ",and(created_at.eq." + at + ",run_id.lt." + last + ")");
  }
  const rows = available(await query.order("created_at", { ascending: false }).order("run_id", { ascending: false })
    .limit(page.size + 1)) as Stored<Run>[];
  const items = [];
  for (const row of rows.slice(0, page.size)) { items.push(await describeRun(tx, row, false)); }
  const last = rows[page.size - 1];
  return { items, nextCursor: rows.length > page.size ? page.next(last.created_at + "|" + last.run_id) : null };
}

export async function markRead(tx: WorkStore, runId: string, input: Data) {
  exact(input, ["outputRevision"]);
  const run = found(await tx.one("work_agent_runs", { run_id: runId }));
  const output = found(await tx.one("work_agent_outputs", { run_id: runId }));
  revisionMatches(integer(input.outputRevision), output.revision);
  tx.before(output.expires_at);
  await scopeInput(tx, run.scope, "read");
  const readAt = output.read_at ? new Date(output.read_at).toISOString() : new Date().toISOString();
  if (!output.read_at) { tx.put("work_agent_outputs", { ...output, read_at: readAt }); }
  return { runId, outputRevision: output.revision, readAt };
}

export async function purgeExpired(tx: WorkStore) {
  await purgeMemories(tx);
  const now = new Date().toISOString();
  const cutoff = new Date(Date.now() - 30 * DAY).toISOString();
  const old = available(await tx.db.from("work_agent_outputs").select("*").eq("user_id", tx.owner)
    .lt("expires_at", now).not("body", "is", null).limit(100)) as Output[];
  for (const output of old) {
    tx.put("work_agent_outputs", { ...output, body: null, evidence: [], state: output.state === "pending" ? "expired" : output.state });
  }
  const receipts = available(await tx.db.from("work_request_receipts").select("operation,request_id").eq("user_id", tx.owner)
    .lt("created_at", cutoff).limit(100));
  for (const row of receipts) { tx.delete("work_request_receipts", row); }
  const grants = available(await tx.db.from("work_input_grants").select("grant_id").eq("user_id", tx.owner).lt("expires_at", cutoff).limit(100));
  for (const row of grants) { tx.delete("work_input_grants", row); }
  const runs = available(await tx.db.rpc("work_prunable_runs", {
    p_user: tx.owner, p_cutoff: cutoff, p_limit: 100,
  })) as { run_id: string }[];
  for (const row of runs) { tx.delete("work_agent_runs", row); }
  return old.length + receipts.length + grants.length + runs.length;
}
