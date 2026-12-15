import "server-only";
import { randomUUID } from "node:crypto";
import { approvedRequest, scopeInput } from "./context";
import { DAY, requireEnabled, WorkError, workEnabled } from "./protocol";
import { WorkProviderError } from "./provider";
import type { Reference, Run } from "./records";
import { expireDevice, runDetail, serverRun, terminal } from "./runs";
import { recoverDocuments } from "./attach";
import { notifyWork } from "./notify";
import { transaction, type WorkStore } from "./store";

const LEASE = 60_000;
const RETRY = [5_000, 30_000];

function current(run: Run | undefined, worker: Run, status: "claimed" | "running"): run is Run {
  return !!run && serverRun(run) && serverRun(worker) && run.status === status && run.lease_id === worker.lease_id && run.attempt === worker.attempt &&
    !!run.lease_until && Date.parse(run.lease_until) > Date.now();
}

function retry(row: Run, reason: string, queued: number): Run {
  if (row.attempt > RETRY.length || queued >= 5) { return terminal(row, "failed", reason); }
  return { ...row, status: "queued", revision: row.revision + 1, reason, lease_id: null, lease_until: null,
    available_at: new Date(Date.now() + RETRY[row.attempt - 1]).toISOString() };
}

export async function claim(owner: string) {
  return (await transaction(owner, async (tx, limits) => {
    if (limits.active_run_id) {
      const row = await tx.one("work_agent_runs", { run_id: limits.active_run_id });
      if (row && expireDevice(tx, row)) { return "released" as const; }
      if (!row || !serverRun(row) || !row.lease_until || Date.parse(row.lease_until) > Date.now()) { return null; }
      const value = row.status === "running" ? terminal(row, "unknown", "OUTCOME_UNKNOWN") :
        retry(row, "LEASE_EXPIRED", limits.queued_count);
      tx.put("work_agent_runs", value);
      return "released" as const;
    }
    const queue = await tx.serverQueue();
    queue.sort((a, b) => a.available_at.localeCompare(b.available_at) || a.created_at.localeCompare(b.created_at) || a.run_id.localeCompare(b.run_id));
    const row = queue[0];
    if (!row || !serverRun(row)) { return null; }
    if (Date.parse(row.created_at) + DAY <= Date.now() || !workEnabled(owner)) {
      tx.put("work_agent_runs", terminal(row, "cancelled", workEnabled(owner) ? "EXPIRED" : "WORK_DISABLED"));
      return "released" as const;
    }
    if (Date.parse(row.available_at) > Date.now()) { return null; }
    const claimed: Run = { ...row, status: "claimed", revision: row.revision + 1, lease_id: randomUUID(),
      lease_until: new Date(Date.now() + LEASE).toISOString(), attempt: row.attempt + 1, reason: null };
    tx.put("work_agent_runs", claimed);
    return claimed;
  })).value;
}

function failure(error: unknown) {
  if (error instanceof WorkProviderError || error instanceof WorkError) { return error.code; }
  return "UNAVAILABLE";
}

async function beforeSend(tx: WorkStore, worker: Run, queued: number) {
  const row = await tx.one("work_agent_runs", { run_id: worker.run_id });
  if (!current(row, worker, "claimed")) { return null; }
  try {
    requireEnabled(tx.owner);
    tx.before(row.lease_until!);
    tx.before(Date.parse(row.created_at) + DAY);
    const prepared = await approvedRequest(tx, row.scope, row.prompt!, true);
    const running: Run = {
      ...row, status: "running", started_at: new Date().toISOString(), delivery: prepared.delivery,
      lease_until: new Date(Date.now() + LEASE).toISOString(), revision: row.revision + 1,
    };
    tx.put("work_agent_runs", running);
    return { running, prepared };
  } catch (error) {
    tx.discardInput();
    const code = failure(error);
    const transient = code === "UNAVAILABLE" || code === "PROVIDER_UNAVAILABLE";
    tx.put("work_agent_runs", transient ? retry(row, code, queued) : terminal(row, "cancelled", code));
    return null;
  }
}

export async function renew(owner: string, worker: Run) {
  return (await transaction(owner, async tx => {
    const row = await tx.one("work_agent_runs", { run_id: worker.run_id });
    if (!current(row, worker, "running")) { return false; }
    tx.before(row.lease_until!);
    tx.put("work_agent_runs", { ...row, lease_until: new Date(Date.now() + LEASE).toISOString() });
    return true;
  })).value;
}

export async function finish(owner: string, worker: Run, reply: { text: string } | { failure: string; unknown: boolean }) {
  return (await transaction(owner, async tx => {
    const row = await tx.one("work_agent_runs", { run_id: worker.run_id });
    if (!current(row, worker, "running")) { return false; }
    let changed = false;
    let discard = row.cancel_requested_at ? "CANCELLED_AFTER_SEND" : "";
    if (!discard) {
      try {
        requireEnabled(owner);
        changed = (await scopeInput(tx, row.scope, "finish")).changed;
      } catch (error) {
        discard = failure(error);
        tx.discardInput();
      }
    }
    tx.before(row.lease_until!);
    if (discard) {
      tx.put("work_agent_runs", terminal(row, "discarded", discard));
      return false;
    }
    if ("failure" in reply) {
      tx.put("work_agent_runs", terminal(row, reply.unknown ? "unknown" : "failed", reply.failure));
      return false;
    }
    const evidence: Reference[] = [...(row.scope.origin ? [row.scope.origin] : []), ...row.scope.excerpts.map(({ id, revision, start, end }) => ({ id, revision, start, end }))];
    tx.put("work_agent_runs", terminal(row, "succeeded", changed ? "SOURCE_CHANGED" : null));
    tx.put("work_agent_outputs", {
      run_id: row.run_id, revision: 1, kind: row.operation === "create_document" ? "document" : row.operation === "review" ? "review" : "proposal", expires_at: new Date(Date.now() + DAY).toISOString(),
      provider: row.delivery!.provider, body: reply.text, evidence, state: changed ? "needs_review" : "pending", decision_id: null, applied_at: null, read_at: null,
    });
    return true;
  })).value;
}

export async function execute(owner: string, worker: Run) {
  const bundle = (await transaction(owner, (tx, limits) => beforeSend(tx, worker, limits.queued_count))).value;
  if (!bundle) { return false; }
  const { running, prepared } = bundle;
  const heartbeat = setInterval(() => {
    void renew(owner, running).then(active => { if (!active) { clearInterval(heartbeat); } }).catch(error => {
      clearInterval(heartbeat);
      console.warn("[work-runs] lease", failure(error));
    });
  }, 20_000);
  try {
    let reply;
    try {
      reply = { text: await prepared.send() };
    } catch (error) {
      reply = { failure: failure(error), unknown: !(error instanceof WorkProviderError) || error.unknownOutcome };
    }
    const stored = await finish(owner, running, reply);
    clearInterval(heartbeat);
    if (stored) {
      if (running.operation === "create_document") { await recoverDocuments(owner, [running.run_id]); }
      await notifyWork(owner, running, async () => {
        const { value } = await transaction(owner, tx => runDetail(tx, running.run_id));
        const output = value.output;
        if (value.status !== "succeeded" || !output || output.readAt) { return false; }
        return output.kind === "document" ? output.state === "attached" || output.state === "needs_review" : output.state === "pending";
      });
    }
    return stored;
  } finally {
    clearInterval(heartbeat);
  }
}

export async function processRequests(owner: string) {
  const until = Date.now() + 240_000;
  try {
    while (Date.now() + 180_000 < until) {
      const worker = await claim(owner);
      if (!worker) { return; }
      if (worker !== "released") { await execute(owner, worker); }
    }
  } catch (error) {
    console.warn("[work-runs] processing", failure(error));
  }
}
