import { workList, workRequest, type WorkRun, type WorkSource } from "./client";
import { draftInBoard, type DraftScope } from "./draftClient";
import { directory, type changeTracker, type WorkAgent } from "./memoryClient";
import type { WatchSelector } from "./watchCompare";

type Identify = ReturnType<typeof changeTracker>;
export interface WatchFeatures { watchEnabled?: boolean; hasWatches?: boolean }
export interface WatchTarget { agentId: string; sourceId: string; selector: WatchSelector }
export interface WatchRule extends WatchTarget {
  ruleId: string;
  taskId: string;
  boardItemId: string;
  type: "source_revision";
  action: "notify";
  status: "active" | "paused" | "revoked" | "retired";
  revision: number;
  lastSourceVersion: number;
  lastSuccessAt: string | null;
  lastAttemptAt: string | null;
  lastError: string | null;
  gap: boolean;
  sourceTitle?: string;
}
export interface WatchAlert {
  alertId: string;
  ruleId: string;
  ruleRevision: number;
  taskId: string;
  sourceId: string;
  sourceTitle?: string;
  state: "unread" | "read" | "dismissed";
  revision: number;
  fromVersion: number;
  toVersion: number;
  reason: string;
  affectedMemoryIds: string[];
  createdAt: string;
  gap: boolean;
}
export interface WatchPreview {
  allowed: boolean;
  sourceVersion?: number;
  sourceTitle?: string;
  reason?: string;
}
export interface WatchCheck {
  checked: number;
  ignored: number;
  failed: number;
  items: { ruleId: string; decision: string; runId: null }[];
}
export interface WatchSnapshot { agents: WorkAgent[]; rules: WatchRule[]; alerts: WatchAlert[]; enabled: boolean }

export function observing(agent: WorkAgent) {
  return agent.status === "active" && agent.bindingStatus === "active" && agent.permissions.includes("observe");
}

export function canWatch(scope: DraftScope, state?: WatchFeatures) {
  return !!scope.owner.trim() && scope.owner !== "guest" && !!(state?.watchEnabled || state?.hasWatches);
}

export async function watchAlerts({ owner, taskId }: DraftScope, signal: AbortSignal) {
  const rows = await workList<WatchAlert>(owner, "/api/work-alerts", { taskId }, signal);
  signal.throwIfAborted();
  const latest = new Map<string, WatchAlert>();
  for (const row of rows) {
    if (row.taskId !== taskId || !row.alertId || !row.sourceId || !row.ruleId) { continue; }
    const existing = latest.get(row.alertId);
    if (!existing || (existing.state !== "dismissed" && existing.revision < row.revision)) { latest.set(row.alertId, row); }
  }
  return Array.from(latest.values()).filter(row => row.state === "unread" || row.state === "read")
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
}

export async function watchSnapshot(scope: DraftScope, signal: AbortSignal): Promise<WatchSnapshot> {
  const settings = await directory(scope, signal);
  const { taskId, owner, boardItemId } = scope;
  const enabled = !!settings.watchEnabled;
  if (!canWatch(scope, settings)) { return { enabled: false, agents: [], rules: [], alerts: [] }; }
  const rules: WatchRule[] = [];
  for (const agent of settings.items) {
    if (!agent.bindingRevision) { continue; }
    const rows = await workList<WatchRule>(owner, "/api/work-watches", { taskId, agentId: agent.agentId }, signal);
    signal.throwIfAborted();
    for (const rule of rows) {
      if (rule.taskId !== taskId || rule.boardItemId !== boardItemId || rule.agentId !== agent.agentId ||
        rule.action !== "notify" || rule.type !== "source_revision") { continue; }
      const visible = observing(agent) && agent.sourceIds.includes(rule.sourceId) &&
        agent.sourceRefs.some(item => item.id === rule.sourceId) && !["revoked", "retired"].includes(rule.status);
      rules.push(visible ? rule : { ...rule, sourceTitle: undefined });
    }
  }
  const alerts = await watchAlerts(scope, signal);
  return { enabled, agents: settings.items, rules, alerts };
}

export async function watchSources({ taskId, boardItemId, owner }: DraftScope, agent: WorkAgent, signal: AbortSignal) {
  if (!observing(agent)) { return []; }
  const rows = await workList<WorkSource>(owner, "/api/work-sources", { taskId, boardItemId, agentId: agent.agentId }, signal);
  signal.throwIfAborted();
  return rows.filter(row => row.allowed && row.assigned && row.id !== boardItemId && agent.sourceIds.includes(row.id));
}

function ruleBody(scope: DraftScope, target: WatchTarget) {
  return { taskId: scope.taskId, boardItemId: scope.boardItemId, agentId: target.agentId, sourceId: target.sourceId,
    type: "source_revision", selector: target.selector, action: "notify" };
}

export async function previewWatch(scope: DraftScope, target: WatchTarget, signal: AbortSignal) {
  const result = await workRequest<WatchPreview>(scope.owner, "/api/work-watches/preview",
    { method: "POST", signal, body: ruleBody(scope, target) });
  signal.throwIfAborted();
  if (!result.allowed) { return { allowed: false, reason: result.reason } as WatchPreview; }
  if (!Number.isSafeInteger(result.sourceVersion) || !result.sourceVersion || result.sourceVersion < 1) {
    throw new Error("원본의 최신 판을 확인할 수 없습니다. 다시 미리 보세요.");
  }
  return result;
}

function belongs(scope: DraftScope, rule: WatchRule) {
  return rule.taskId === scope.taskId && rule.boardItemId === scope.boardItemId &&
    (rule.status === "active" || rule.status === "paused");
}

type WatchChange = { status: "active"; target: WatchTarget; expectedSourceVersion: number; rule?: WatchRule } |
  { status: "paused" | "retired"; rule: WatchRule };
export async function saveWatch(scope: DraftScope, change: WatchChange, identify: Identify, signal: AbortSignal) {
  const { status, rule } = change;
  if ((rule && !belongs(scope, rule)) || (status === "paused" && rule?.status !== "active") ||
    (status === "active" && (!Number.isSafeInteger(change.expectedSourceVersion) || change.expectedSourceVersion < 1))) {
    throw new Error("규칙 상태와 원본 판을 다시 확인하세요.");
  }
  const body = { ...ruleBody(scope, status === "active" ? change.target : change.rule),
    expectedRevision: rule?.revision ?? 0, status,
    ...(status === "active" ? { expectedSourceVersion: change.expectedSourceVersion } : {}) };
  const { requestId, id } = await identify("watch", body, rule?.ruleId);
  signal.throwIfAborted();
  const updated = await workRequest<WatchRule>(scope.owner, "/api/work-watches/" + encodeURIComponent(id),
    { method: "PUT", signal, body: { ...body, requestId } });
  signal.throwIfAborted();
  if (updated.ruleId !== id || updated.status !== status) { throw new Error("변경된 규칙 상태를 다시 확인하세요."); }
  return updated;
}

export async function checkWatch(scope: DraftScope, rule: WatchRule, signal: AbortSignal) {
  if (!belongs(scope, rule) || rule.status !== "active") { throw new Error("활성 규칙만 다시 확인할 수 있습니다."); }
  const result = await workRequest<WatchCheck>(scope.owner, "/api/work-watches/check", {
    method: "POST", signal, body: { reason: "sync", ruleId: rule.ruleId, expectedRevision: rule.revision },
  });
  signal.throwIfAborted();
  if (result.items.some(row => row.ruleId !== rule.ruleId || row.runId != null)) {
    throw new Error("예상과 다른 확인 결과입니다. 감시 규칙을 다시 확인하세요.");
  }
  return result;
}

export async function updateAlert(scope: DraftScope, alert: WatchAlert, state: "read" | "dismissed",
  identify: Identify, signal: AbortSignal) {
  if (scope.taskId !== alert.taskId || alert.state === "dismissed" || alert.state === state) { return; }
  const body = { expectedRevision: alert.revision, state };
  const { requestId } = await identify("alert", body, alert.alertId);
  signal.throwIfAborted();
  const result = await workRequest<Pick<WatchAlert, "alertId" | "revision" | "state">>(scope.owner,
    "/api/work-alerts/" + encodeURIComponent(alert.alertId), { method: "PUT", signal, body: { ...body, requestId } });
  signal.throwIfAborted();
  if (result.alertId !== alert.alertId || result.revision < alert.revision ||
    (result.state !== state && result.state !== "dismissed")) { throw new Error("최신 알림 상태를 다시 확인하세요."); }
}

export async function watchDrafts(scope: DraftScope, signal: AbortSignal) {
  const rows = await workList<WorkRun>(scope.owner, "/api/work-runs",
    { taskId: scope.taskId, boardItemId: scope.boardItemId, operation: "create_document" }, signal);
  signal.throwIfAborted();
  return rows.filter(run => draftInBoard(run, scope) && run.status === "succeeded" && run.output &&
    !run.delivery?.summary && Date.parse(run.output.expiresAt) > Date.now() &&
    ["attached", "pending", "needs_review"].includes(run.output.state));
}
