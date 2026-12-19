import type { WorkspaceItem } from "../data/contracts";
import type {
  MutationOperation,
  SyncConflict,
  SyncMutation,
  SyncMutationResult,
  SyncMutationsResponse,
} from "../sync/contracts";
import {
  idbGetMeta,
  idbGetMutations,
  idbGetConflicts,
  idbGetItems,
  idbDeleteItems,
  idbRemoveMutations,
  idbSaveConflict,
  idbSaveItems,
  idbSaveMutation,
  idbSetMeta,
} from "./workspaceDb";
import { generateId } from "../ids";
import { assertBoardSize, isWorkCanvasItem, readBoard } from "../canvas/workCanvas";
import { getSyncConflictFields } from "../sync/merge";
import { withSyncLock } from "../sync/lock";

function generateUUID(): string {
  return generateId("mut");
}

export async function getOrCreateDeviceId(ownerScope: string): Promise<string> {
  const existing = await idbGetMeta(ownerScope, "deviceId");
  if (existing) { return existing; }

  const newId = "dev-" + generateUUID();
  await idbSetMeta(ownerScope, "deviceId", newId);
  return newId;
}

interface QueuedMutation extends SyncMutation {
  inputRevision?: number;
  dispatched?: boolean;
}

function byTime(a: SyncMutation, b: SyncMutation): number {
  return a.clientCreatedAt.localeCompare(b.clientCreatedAt);
}

function canvasPayload(entry: SyncMutation): WorkspaceItem | undefined {
  return entry.payload && isWorkCanvasItem(entry.payload) ? entry.payload as WorkspaceItem : undefined;
}

export async function queueMutation(
  ownerScope: string,
  itemId: string,
  operation: MutationOperation,
  baseVersion?: number,
  payload?: Partial<WorkspaceItem>,
): Promise<QueuedMutation> {
  return withSyncLock(ownerScope, "queue", async () => {
    const deviceId = await getOrCreateDeviceId(ownerScope);
    const existing: QueuedMutation[] = (await idbGetMutations(ownerScope))
      .filter(mutation => mutation.itemId === itemId).sort(byTime);
    const previous = existing.at(-1);
    const snapshot = payload && isWorkCanvasItem(payload) ? payload as WorkspaceItem : undefined;
    if (snapshot) {
      const board = readBoard(snapshot);
      if (!board || snapshot.id !== itemId || operation === "delete") {
        throw new Error("저장할 캔버스의 원본을 확인해 주세요.");
      }
      assertBoardSize(board, snapshot);
      if (previous) {
        const old = canvasPayload(previous);
        const base = old && readBoard(old);
        if (!base || board.taskId !== base.taskId || board.createdAt !== base.createdAt || previous.operation === "delete") {
          throw new Error("대기 중인 캔버스의 연결이 다릅니다. 원본을 비교해 주세요.");
        }
      }
    } else if (existing.some(canvasPayload)) {
      throw new Error("대기 중인 캔버스를 다른 항목으로 바꾸거나 삭제할 수 없습니다.");
    }
    if (operation === "delete" && previous?.operation === "delete") { return previous; }
    if (previous && previous.operation !== "delete" && operation !== "delete") {
      if (JSON.stringify(previous.payload) === JSON.stringify(payload)) { return previous; }
      if (!previous.dispatched) {
        const merged: QueuedMutation = {
          ...previous,
          payload: { ...previous.payload, ...payload },
          baseVersion: previous.operation === "create" ? undefined : previous.baseVersion ?? baseVersion,
          inputRevision: (previous.inputRevision ?? 1) + 1,
        };
        await idbSaveMutation(ownerScope, merged, snapshot);
        return merged;
      }
    }

    const created = Math.max(Date.now(), previous ? Date.parse(previous.clientCreatedAt) + 1 : 0);
    const mutation: QueuedMutation = {
      mutationId: generateUUID(),
      deviceId,
      itemId,
      operation: operation === "create" && previous?.dispatched ? "update" : operation,
      baseVersion,
      payload,
      clientCreatedAt: new Date(created).toISOString(),
      inputRevision: (previous?.inputRevision ?? 0) + 1,
    };
    const remove = operation === "delete" ? existing
      .filter(entry => entry.operation === "update" && !entry.dispatched)
      .map(entry => entry.mutationId) : [];
    await idbSaveMutation(ownerScope, mutation, snapshot, remove);
    return mutation;
  });
}

export interface FlushResult {
  sentCount: number;
  appliedCount: number;
  duplicateCount: number;
  conflictCount: number;
  rejectedCount: number;
  conflicts: SyncConflict[];
  outcomes?: Array<{ sent: QueuedMutation; reply: SyncMutationResult; newerPending: boolean }>;
  deferredCount?: number;
}

function emptyResult(): FlushResult {
  return { sentCount: 0, appliedCount: 0, duplicateCount: 0, conflictCount: 0, rejectedCount: 0, conflicts: [], outcomes: [], deferredCount: 0 };
}

function wireMutation(entry: SyncMutation): SyncMutation {
  const { mutationId, deviceId, itemId, operation, baseVersion, payload, clientCreatedAt } = entry;
  return { mutationId, deviceId, itemId, operation, baseVersion, payload, clientCreatedAt };
}

function queueTransaction<T>(scope: string, task: () => Promise<T>): Promise<T> {
  return withSyncLock(scope, "storage", () => withSyncLock(scope, "queue", task));
}

async function prepareBatch(
  ownerScope: string, ids: Set<string>, items: Map<string, WorkspaceItem>, result: FlushResult, confirmed?: SyncMutation,
): Promise<QueuedMutation[]> {
  const queue = (await idbGetMutations(ownerScope)).sort(byTime);
  const blocked = new Map((await idbGetConflicts(ownerScope)).filter(row => !row.resolved).map(row => [row.itemId, row]));
  const stored = new Map((await idbGetItems(ownerScope)).map(row => [row.id, row]));
  const mutations: QueuedMutation[] = [];
  const seen = new Set<string>();
  for (const entry of queue) {
    if (!ids.has(entry.itemId) || seen.has(entry.itemId)) { continue; }
    seen.add(entry.itemId);
    const conflict = blocked.get(entry.itemId);
    if (conflict) {
      result.conflictCount++;
      result.conflicts.push(conflict);
      continue;
    }
    if (confirmed && JSON.stringify(wireMutation(entry)) !== JSON.stringify(wireMutation(confirmed))) {
      result.deferredCount = (result.deferredCount ?? 0) + 1;
      continue;
    }
    const payload = canvasPayload(entry);
    const current = stored.get(entry.itemId) ?? items.get(entry.itemId);
    if (payload || (current && isWorkCanvasItem(current)) || (entry.operation === "delete" && entry.itemId.startsWith("work-canvas:"))) {
      const board = payload && readBoard(payload);
      const existing = current && readBoard(current);
      if (!board || !payload || payload.id !== entry.itemId || entry.operation === "delete" ||
          (current && (!existing || existing.taskId !== board.taskId || existing.createdAt !== board.createdAt ||
          (current.version > (entry.baseVersion ?? payload.version) && getSyncConflictFields(current, payload).length > 0)))) {
        result.rejectedCount++;
        continue;
      }
      assertBoardSize(board, payload);
    }
    const sent = { ...entry, dispatched: true };
    await idbSaveMutation(ownerScope, sent);
    mutations.push(sent);
  }
  return mutations;
}

async function applyReplies(
  ownerScope: string, mutations: QueuedMutation[], replies: SyncMutationResult[],
  items: Map<string, WorkspaceItem>, result: FlushResult,
): Promise<void> {
  const queued: QueuedMutation[] = (await idbGetMutations(ownerScope)).sort(byTime);
  const stored = new Map((await idbGetItems(ownerScope)).map(row => [row.id, row]));
  const completedReceipts: Array<{ itemId: string; mutationId: string }> = [];
  const resolvedIds: string[] = [];
  for (const sent of mutations) {
    const { itemId, mutationId } = sent;
    const [current, successor] = queued.filter(entry => entry.itemId === itemId);
    if (!current || current.inputRevision !== sent.inputRevision ||
        JSON.stringify(wireMutation(current)) !== JSON.stringify(wireMutation(sent))) {
      result.deferredCount = (result.deferredCount ?? 0) + 1;
      continue;
    }
    const matches = replies.filter(reply => reply.mutationId === mutationId);
    const reply = matches[0];
    const server = reply?.serverItem;
    const submitted = canvasPayload(sent);
    const local = stored.get(itemId) ?? items.get(itemId) ?? submitted;
    const accepted = reply?.status === "applied" || reply?.status === "duplicate";
    const snapshot = stored.get(itemId);
    const expected = successor ? canvasPayload(successor) : submitted;
    if (submitted && snapshot && (!expected || !readBoard(snapshot) ||
        (server && snapshot.version > server.version) || getSyncConflictFields(snapshot, expected).length)) {
      result.deferredCount = (result.deferredCount ?? 0) + 1;
      continue;
    }
    if (matches.length !== 1 || (server && server.id !== itemId) ||
        (accepted && submitted && (!server || (sent.operation === "update" && server.version !== (sent.baseVersion ?? 1) + 1))) ||
        (accepted && sent.operation !== "delete" && server?.deletedAt && !submitted)) {
      result.rejectedCount++;
      continue;
    }
    const differentBoard = accepted && (submitted || (server && isWorkCanvasItem(server))) &&
      (!submitted || !server || !readBoard(server) || getSyncConflictFields(submitted, server).length > 0);
    if ((reply.status === "conflict" || differentBoard) && server) {
      const localItem = local ?? {
        id: itemId, source: "manual", title: sent.payload?.title ?? "", content: sent.payload?.content ?? "",
        created_at: new Date().toISOString(), author: { name: "User" }, url: "", version: sent.baseVersion ?? 1,
        itemType: "task", privacyScope: "cloud_private", aiPolicy: "cloud_allowed", updatedAt: new Date().toISOString(),
      };
      const conflict: SyncConflict = { itemId, localItem, serverItem: server, detectedAt: new Date().toISOString(), resolved: false };
      await idbSaveConflict(ownerScope, conflict);
      result.conflicts.push(conflict);
      result.conflictCount++;
      result.outcomes?.push({ sent, reply: { ...reply, status: "conflict" }, newerPending: Boolean(successor) });
      continue;
    }
    if (!accepted) {
      result.rejectedCount++;
      result.outcomes?.push({ sent, reply, newerPending: Boolean(successor) });
      continue;
    }

    if (server && successor) {
      if (successor.dispatched || server.deletedAt || (submitted && !canvasPayload(successor))) {
        result.rejectedCount++;
        continue;
      }
      const payload = successor.payload ? { ...successor.payload, version: server.version } : undefined;
      const snapshot = payload?.id === itemId ? payload as WorkspaceItem : undefined;
      const advanced = { ...successor, baseVersion: server.version, payload };
      await idbSaveMutation(ownerScope, advanced, snapshot, [mutationId]);
    } else {
      if (server?.deletedAt) {
        await idbDeleteItems(ownerScope, [itemId]);
      } else if (server) {
        await idbSaveItems(ownerScope, [server]);
        if (server.status === "completed") { completedReceipts.push({ itemId, mutationId }); }
      }
      resolvedIds.push(mutationId);
    }
    if (reply.status === "applied") { result.appliedCount++; } else { result.duplicateCount++; }
    result.outcomes?.push({ sent, reply, newerPending: Boolean(successor) });
  }
  if (resolvedIds.length > 0) { await idbRemoveMutations(ownerScope, resolvedIds); }
  if (completedReceipts.length > 0 && typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("coffeetide:task-completed-synced", { detail: { receipts: completedReceipts } }));
  }
}

async function sendBatch(
  ownerScope: string, items: Map<string, WorkspaceItem>, ids: Set<string>, ownerId?: string, isCurrent?: () => boolean,
  confirmed?: SyncMutation,
): Promise<FlushResult> {
  const result = emptyResult();
  if (isCurrent && !isCurrent()) { return result; }
  const mutations = await queueTransaction(ownerScope, () => prepareBatch(ownerScope, ids, items, result, confirmed));
  if (isCurrent && !isCurrent()) { return result; }
  result.sentCount = mutations.length;
  if (mutations.length === 0) { return result; }
  let response: Response;
  try {
    response = await fetch("/api/sync/mutations", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(ownerId ? { "x-ct-owner": ownerId } : {}) },
      body: JSON.stringify({ mutations: mutations.map(wireMutation) }),
    });
  } catch {
    result.deferredCount = mutations.length;
    return result;
  }
  if (!response.ok) {
    result.rejectedCount += mutations.length;
    return result;
  }
  const data: SyncMutationsResponse = await response.json();
  if (isCurrent && !isCurrent()) { return result; }
  await queueTransaction(ownerScope, () => applyReplies(ownerScope, mutations, data.results, items, result));
  return result;
}

export async function flushMutationQueue(
  ownerScope: string,
  currentItems: WorkspaceItem[],
  ownerId?: string,
  onlyItemId?: string,
  isCurrent?: () => boolean,
  confirmed?: SyncMutation,
): Promise<FlushResult> {
  const result = emptyResult();
  if (ownerScope === "guest") { return result; }
  const items = new Map(currentItems.map(item => [item.id, item]));
  const queued = await idbGetMutations(ownerScope);
  const boards = new Set<string>();
  const ordinary = new Set<string>();
  for (const entry of queued) {
    if (onlyItemId && entry.itemId !== onlyItemId) { continue; }
    const current = items.get(entry.itemId);
    if (canvasPayload(entry) || (current && isWorkCanvasItem(current))) {
      boards.add(entry.itemId);
      ordinary.delete(entry.itemId);
    } else if (!boards.has(entry.itemId)) { ordinary.add(entry.itemId); }
  }
  const jobs = Array.from(boards, id => withSyncLock(ownerScope, "send:" + id,
    () => sendBatch(ownerScope, items, new Set([id]), ownerId, isCurrent, confirmed)));
  const ids = Array.from(ordinary);
  for (let index = 0; index < ids.length; index += 200) {
    const part = new Set(ids.slice(index, index + 200));
    jobs.push(withSyncLock(ownerScope, "batch", () => sendBatch(ownerScope, items, part, ownerId, isCurrent, confirmed)));
  }
  for (const batch of await Promise.all(jobs)) {
    result.sentCount += batch.sentCount;
    result.appliedCount += batch.appliedCount;
    result.duplicateCount += batch.duplicateCount;
    result.conflictCount += batch.conflictCount;
    result.rejectedCount += batch.rejectedCount;
    result.deferredCount = (result.deferredCount ?? 0) + (batch.deferredCount ?? 0);
    result.conflicts.push(...batch.conflicts);
    result.outcomes?.push(...(batch.outcomes ?? []));
  }
  return result;
}

export async function buildConflictResolutionMutation(
  ownerScope: string,
  itemId: string,
  operation: MutationOperation,
  baseVersion?: number,
  payload?: Partial<WorkspaceItem>
): Promise<SyncMutation> {
  return {
    mutationId: generateUUID(),
    deviceId: await getOrCreateDeviceId(ownerScope),
    itemId,
    operation,
    baseVersion,
    payload,
    clientCreatedAt: new Date().toISOString(),
  };
}
