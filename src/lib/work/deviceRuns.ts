import "server-only";
import { randomUUID } from "node:crypto";
import { localDraftEnabled } from "./agents";
import { attachDocument } from "./attach";
import { scopeInput } from "./context";
import { approvalText, isDeviceId, type DeviceApproval, type RegisteredPc } from "./devicePlan";
import { previousDraft, verifySelection } from "./localDraftServer";
import { DAY, ensure, exact, fingerprint, found, hashValue, id, integer, literal, sha, WorkError, type Data } from "./protocol";
import type { DeviceScope, Receipt, Run } from "./records";
import { checkQueue, expireDevice, terminal } from "./runs";
import { available, transaction, type WorkStore } from "./store";

type Device = RegisteredPc & { owner: string };
type DeviceRun = Run & { scope: Run["scope"] & DeviceScope };
const lease = 60_000;
const fields = ["requestId", "executionHash", "provider", "model", "accountGeneration", "billingRevision",
  "confirmUnknownRemaining", "bytes"];

function approval(input: Data): DeviceApproval {
  const { requestId, provider, confirmUnknownRemaining } = input;
  ensure(isDeviceId(requestId) && (provider === "codex_cli" || provider === "claude_cli") &&
    typeof confirmUnknownRemaining === "boolean" && integer(input.bytes) <= 48_000);
  return { requestId, provider, confirmUnknownRemaining, bytes: integer(input.bytes), model: id(input.model, 100),
    executionHash: hashValue(input.executionHash), accountGeneration: integer(input.accountGeneration),
    billingRevision: integer(input.billingRevision) };
}

async function active(tx: WorkStore, device: RegisteredPc) {
  ensure(localDraftEnabled(tx.owner), 403, "WORK_CLI_DISABLED", "이 계정의 PC 작성을 확인해 주세요.");
  const rows = available(await tx.db.from("work_agent_devices").select("device_id").eq("user_id", tx.owner)
    .eq("device_id", device.deviceId).eq("generation", device.generation).eq("status", "active").limit(1));
  ensure(rows.length === 1, 403, "DEVICE_REVOKED", "등록한 PC가 바뀌었습니다. 다시 확인해 주세요.");
}

export async function enqueueDevice(tx: WorkStore, input: Data, queued: number) {
  exact(input, ["executionTarget", "deviceId", "generation", "approved", "check", "approvalHash", ...fields]);
  ensure(input.executionTarget === "device" && isDeviceId(input.deviceId) && input.approved === true);
  const device = { deviceId: input.deviceId, generation: integer(input.generation) };
  const plan = approval(input);
  const digest = fingerprint(input);
  await active(tx, device);
  const prior = await tx.one("work_agent_runs", { request_id: plan.requestId });
  if (prior) {
    ensure(prior.scope.executionTarget === "device" && prior.fingerprint === digest, 409, "REQUEST_KEY_REUSED",
      "같은 요청 번호로 다른 작업을 접수할 수 없습니다.");
    await scopeInput(tx, prior.scope, "read");
    return { runId: prior.run_id, requestId: prior.request_id, status: prior.status, revision: prior.revision,
      executionTarget: "device" as const, repeated: true };
  }
  const approvalHash = hashValue(input.approvalHash);
  ensure(approvalHash === sha(approvalText(tx.owner, device, input.check, plan)), 409, "APPROVAL_MISMATCH",
    "PC와 승인한 입력이 달라졌습니다. 보낼 내용을 다시 확인해 주세요.");
  const { scope, draftRef } = await verifySelection(tx, input.check);
  await checkQueue(tx, queued);
  const now = Date.now();
  const deadline = Math.min(now + 45_000, tx.validUntil ?? Infinity);
  tx.before(deadline);
  const runId = randomUUID();
  const deviceScope: DeviceScope = {
    executionTarget: "device", channel: "web", resultMode: "document", deviceId: device.deviceId,
    deviceGeneration: device.generation, executor: plan.provider, model: plan.model, billingMode: "subscription",
    billingRevision: plan.billingRevision, accountGeneration: plan.accountGeneration, approvalHash,
    confirmUnknownRemaining: plan.confirmUnknownRemaining, bytes: plan.bytes, preparedHash: plan.executionHash,
    deadlineAt: new Date(deadline).toISOString(), ...(draftRef ? { draftRef } : {}),
  };
  tx.put("work_agent_runs", {
    run_id: runId, request_id: plan.requestId, task_id: scope.taskId, board_item_id: scope.boardItemId,
    thread_id: plan.requestId, agent_id: scope.agentId, operation: "create_document", fingerprint: digest,
    scope: { ...scope, threadId: plan.requestId, ...deviceScope }, grant_id: null, prompt: null, delivery: null,
    status: "queued", revision: 1, attempt: 0, available_at: new Date(now).toISOString(), lease_id: null,
    lease_until: null, started_at: null, cancel_requested_at: null, finished_at: null, reason: null,
  });
  return { runId, requestId: plan.requestId, status: "queued" as const, revision: 1, executionTarget: "device" as const, repeated: false };
}

async function readRun(tx: WorkStore, device: Device, runId: string) {
  const row = found(await tx.one("work_agent_runs", { run_id: runId }));
  const { scope } = row;
  ensure(tx.owner === device.owner && row.execution_target === "device" && scope.executionTarget === "device" &&
    scope.deviceId === device.deviceId && scope.deviceGeneration === device.generation && scope.channel === "web" &&
    scope.billingMode === "subscription" && scope.resultMode === "document" && row.operation === "create_document" &&
    scope.operation === row.operation && scope.taskId === row.task_id && scope.boardItemId === row.board_item_id &&
    scope.agentId === row.agent_id, 403, "DEVICE_MISMATCH", "지정된 PC의 업무가 아닙니다.");
  await active(tx, device);
  return row as DeviceRun;
}

async function verifyInput(tx: WorkStore, run: DeviceRun, beforeStart: boolean) {
  const { ctx, changed } = await scopeInput(tx, run.scope, beforeStart ? "before" : "read");
  ensure(!changed, 409, "SOURCE_CHANGED", "작성 근거가 바뀌었습니다.");
  if (run.scope.draftRef) { await previousDraft(tx, ctx, run.scope, run.scope.draftRef); }
  if (beforeStart) { tx.before(run.scope.deadlineAt); }
  return ctx.item.version === run.scope.expectedVersions.board;
}

const receiptKey = (runId: string) => ({ operation: "device_attempt", request_id: runId });
function record(tx: WorkStore, run: Run, attemptId: string, seq: number, event: string, digest: string, extra?: Data) {
  const key = receiptKey(run.run_id);
  tx.put("work_agent_runs", run);
  if (seq !== 1) { tx.delete("work_request_receipts", key); }
  tx.put("work_request_receipts", { ...key, target_id: run.run_id, revision: seq, fingerprint: digest,
    receipt: { taskId: run.task_id, attemptId, lastSeq: seq, lastEventHash: digest, lastEventStatus: event, ...extra } });
  return { runId: run.run_id, attemptId, seq, status: run.status, launch: event === "start" && run.status === "running" };
}

export async function claimDevice(tx: WorkStore, device: Device, runId: string, body: Data, activeId: string | null) {
  exact(body, [...fields, "approvalHash"]);
  const plan = approval(body);
  const run = await readRun(tx, device, runId);
  const { scope } = run;
  ensure(plan.requestId === run.request_id && plan.executionHash === scope.preparedHash && plan.provider === scope.executor &&
    plan.accountGeneration === scope.accountGeneration && plan.billingRevision === scope.billingRevision &&
    plan.model === scope.model && plan.bytes === scope.bytes && body.approvalHash === scope.approvalHash &&
    plan.confirmUnknownRemaining === scope.confirmUnknownRemaining, 409, "APPROVAL_MISMATCH", "승인한 PC 실행 정보가 다릅니다.");
  const digest = fingerprint(["claim", body]);
  if (run.status === "claimed" && run.lease_id && !run.cancel_requested_at && Date.parse(run.lease_until!) > Date.now()) {
    const prior = await tx.one("work_request_receipts", receiptKey(runId));
    ensure(prior?.fingerprint === digest && prior.revision === 1 && prior.receipt.attemptId === run.lease_id, 409);
    tx.before(scope.deadlineAt);
    return { runId, attemptId: run.lease_id, status: run.status, seq: 1, launch: false };
  }
  ensure(run.status === "queued" && !run.attempt && !run.cancel_requested_at, 409, "ALREADY_CLAIMED", "이미 처리한 PC 요청입니다.");
  if (activeId) {
    const other = await tx.one("work_agent_runs", { run_id: activeId });
    ensure(other && expireDevice(tx, other), 409, "BUSY", "진행 중인 업무가 있습니다. 작업함을 확인해 주세요.");
  }
  await verifyInput(tx, run, true);
  const attemptId = randomUUID();
  return record(tx, { ...run, status: "claimed", revision: run.revision + 1, attempt: 1,
    lease_id: attemptId, lease_until: new Date(Date.now() + lease).toISOString() }, attemptId, 1, "claim", digest);
}

function priorAttempt(receipt: Receipt | undefined, run: Run, attemptId: string) {
  ensure(receipt && receipt.target_id === run.run_id && receipt.receipt.taskId === run.task_id &&
    receipt.receipt.attemptId === attemptId && receipt.receipt.lastSeq === receipt.revision &&
    receipt.receipt.lastEventHash === receipt.fingerprint, 409, "INVALID_ATTEMPT", "실행 시도와 저장된 순번을 확인해 주세요.");
  return receipt;
}

export async function deviceEvent(tx: WorkStore, device: Device, runId: string, attemptId: string, body: Data) {
  const { kind } = body;
  ensure(kind === "start" || kind === "renew" || kind === "result" || kind === "unknown");
  exact(body, kind === "result" ? ["kind", "seq", "content", "responseModel"] : ["kind", "seq"]);
  const seq = integer(body.seq, 2);
  const run = await readRun(tx, device, runId);
  const prior = priorAttempt(await tx.one("work_request_receipts", receiptKey(runId)), run, attemptId);
  const digest = fingerprint([attemptId, body]);
  if (prior.revision === seq && prior.fingerprint === digest) {
    return { runId, attemptId, seq, status: run.status, launch: false };
  }
  ensure(seq === prior.revision + 1, 409, "EVENT_ORDER", "이미 처리했거나 순서가 다른 기기 요청입니다.");
  const late = run.status === "unknown" && kind === "result" && run.started_at &&
    Date.now() < Date.parse(run.started_at) + DAY;
  ensure(late || (run.lease_id === attemptId && run.lease_until && Date.parse(run.lease_until) > Date.now() &&
    run.status === (kind === "start" ? "claimed" : "running")), 409, "LEASE_LOST", "이 실행은 다시 시작할 수 없습니다.");
  const finish = (status: "discarded" | "unknown" | "cancelled", reason: string) =>
    record(tx, terminal(run, status, reason), attemptId, seq, kind, digest);
  if (run.cancel_requested_at) { return finish("discarded", "USER_CANCELLED"); }
  if (kind === "unknown") { return finish("unknown", "OUTCOME_UNKNOWN"); }
  let unchanged;
  try {
    unchanged = await verifyInput(tx, run, kind === "start");
  } catch (error) {
    if (!(error instanceof WorkError) || ![403, 404, 409, 410, 422].includes(error.status)) { throw error; }
    tx.discardInput();
    return finish(kind === "start" ? "cancelled" : "discarded", error.code);
  }
  if (!late) { tx.before(found(run.lease_until)); }
  const now = Date.now();
  if (kind === "start" || kind === "renew") {
    const startedAt = kind === "start" ? new Date(now).toISOString() : found(run.started_at);
    if (now >= Date.parse(startedAt) + 120_000) { return finish("unknown", "OUTCOME_UNKNOWN"); }
    return record(tx, { ...run, status: "running", revision: run.revision + 1, started_at: startedAt,
      lease_until: new Date(Math.min(now + lease, Date.parse(startedAt) + 120_000)).toISOString() }, attemptId, seq, kind, digest);
  }
  const content = literal(body.content, 210_000);
  const responseModel = body.responseModel;
  ensure(responseModel === undefined || (typeof responseModel === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,99}$/.test(responseModel)));
  const result = record(tx, terminal(run, "succeeded", unchanged ? null : "DOCUMENT_CHANGED"), attemptId, seq, kind, digest,
    { resultHash: sha(content), ...(responseModel ? { responseModel } : {}) });
  tx.put("work_agent_outputs", {
    run_id: runId, revision: 1, kind: "document", state: unchanged ? "pending" : "needs_review",
    provider: run.scope.executor, body: content, expires_at: new Date(now + DAY).toISOString(),
    evidence: run.scope.excerpts.map(({ id, revision, start, end }) => ({ id, revision, start, end })),
    applied_at: null, decision_id: null, read_at: null,
  });
  return result;
}

export async function handleDeviceRun(device: Device, parts: string[], body: Data) {
  const [runId, resource, attemptId, events] = parts;
  ensure(isDeviceId(runId) && resource === "attempts" && (parts.length === 2 ||
    (parts.length === 4 && isDeviceId(attemptId) && events === "events")), 404, "NOT_FOUND", "기기 요청 경로를 확인해 주세요.");
  if (!attemptId) {
    return (await transaction(device.owner, (tx, limits) => claimDevice(tx, device, runId, body, limits.active_run_id))).value;
  }
  if (body.kind === "result") {
    await transaction(device.owner, async tx => {
      const run = await readRun(tx, device, runId);
      if (run.status === "running" && run.lease_id === attemptId) { expireDevice(tx, run); }
    });
  }
  const { value } = await transaction(device.owner, tx => deviceEvent(tx, device, runId, attemptId, body));
  if (body.kind === "result" && value.status === "succeeded") {
    await attachDocument(device.owner, runId);
  }
  return value;
}
