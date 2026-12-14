import type { WorkspaceItem } from "../data/contracts";
import type {
  MutationOperation,
  SyncConflict,
  SyncMutation,
  SyncMutationsResponse,
} from "../sync/contracts";
import {
  idbGetMeta,
  idbGetMutations,
  idbDeleteItems,
  idbRemoveMutations,
  idbSaveConflict,
  idbSaveItems,
  idbSaveMutation,
  idbSetMeta,
} from "./workspaceDb";
import { generateId } from "../ids";
import { isWorkCanvasItem, readBoard } from "../canvas/workCanvas";
import { getSyncConflictFields } from "../sync/merge";

function generateUUID(): string {
  return generateId("mut");
}

export async function getOrCreateDeviceId(ownerScope: string): Promise<string> {
  const existing = await idbGetMeta(ownerScope, "deviceId");
  if (existing) return existing;

  const newId = "dev-" + generateUUID();
  await idbSetMeta(ownerScope, "deviceId", newId);
  return newId;
}

export async function queueMutation(
  ownerScope: string,
  itemId: string,
  operation: MutationOperation,
  baseVersion?: number,
  payload?: Partial<WorkspaceItem>
): Promise<SyncMutation> {
  const deviceId = await getOrCreateDeviceId(ownerScope);
  const existing = (await idbGetMutations(ownerScope))
    .filter((mutation) => mutation.itemId === itemId)
    .sort((a, b) => a.clientCreatedAt.localeCompare(b.clientCreatedAt));

  const pendingCreate = existing.find((mutation) => mutation.operation === "create");
  if (operation === "update" && pendingCreate) {
    const mergedCreate: SyncMutation = {
      ...pendingCreate,
      payload: { ...(pendingCreate.payload || {}), ...(payload || {}) },
    };
    await idbSaveMutation(ownerScope, mergedCreate);
    return mergedCreate;
  }

  const pendingUpdate = [...existing].reverse().find((mutation) => mutation.operation === "update");
  if (operation === "update" && pendingUpdate) {
    const mergedUpdate: SyncMutation = {
      ...pendingUpdate,
      baseVersion: pendingUpdate.baseVersion ?? baseVersion,
      payload: { ...(pendingUpdate.payload || {}), ...(payload || {}) },
    };
    await idbSaveMutation(ownerScope, mergedUpdate);
    return mergedUpdate;
  }

  const pendingDelete = existing.find((mutation) => mutation.operation === "delete");
  if (operation === "delete" && pendingDelete) return pendingDelete;

  if (operation === "delete" && existing.length > 0) {
    const obsoleteUpdates = existing
      .filter((mutation) => mutation.operation === "update")
      .map((mutation) => mutation.mutationId);
    if (obsoleteUpdates.length > 0) await idbRemoveMutations(ownerScope, obsoleteUpdates);
  }

  const mutation: SyncMutation = {
    mutationId: generateUUID(),
    deviceId,
    itemId,
    operation,
    baseVersion,
    payload,
    clientCreatedAt: new Date().toISOString(),
  };

  await idbSaveMutation(ownerScope, mutation);
  return mutation;
}

export interface FlushResult {
  sentCount: number;
  appliedCount: number;
  duplicateCount: number;
  conflictCount: number;
  rejectedCount: number;
  conflicts: SyncConflict[];
}

export async function flushMutationQueue(
  ownerScope: string,
  currentItems: WorkspaceItem[],
  ownerId?: string
): Promise<FlushResult> {
  const queued = ownerScope === "guest" ? [] : await idbGetMutations(ownerScope);
  const mutations = queued.filter((mutation) => {
    const payload = mutation.payload;
    if (!payload || !isWorkCanvasItem(payload)) { return true; }
    return payload.id === mutation.itemId && readBoard(payload as WorkspaceItem) !== null;
  }).sort((a, b) =>
    a.clientCreatedAt.localeCompare(b.clientCreatedAt)
  );
  if (mutations.length === 0) {
    return {
      sentCount: 0,
      appliedCount: 0,
      duplicateCount: 0,
      conflictCount: 0,
      rejectedCount: queued.length,
      conflicts: [],
    };
  }

  const itemsMap = new Map(currentItems.map((i) => [i.id, i]));
  const conflictsFound: SyncConflict[] = [];

  try {
    const res = await fetch("/api/sync/mutations", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(ownerId ? { "x-ct-owner": ownerId } : {}) },
      body: JSON.stringify({ mutations }),
    });

    if (!res.ok) {
      throw new Error(`Sync mutations HTTP error: ${res.status}`);
    }

    const data: SyncMutationsResponse = await res.json();
    const appliedIds: string[] = [];
    const completedReceipts: Array<{ itemId: string; mutationId: string }> = [];
    let appliedCount = 0;
    let duplicateCount = 0;
    let conflictCount = 0;
    let rejectedCount = queued.length - mutations.length;
    const replies = new Map(data.results.map((result) => [result.mutationId, result]));

    for (const mutation of mutations) {
      const result = replies.get(mutation.mutationId);
      if (!result || (result.serverItem && result.serverItem.id !== mutation.itemId)) {
        rejectedCount++;
        continue;
      }
      const local = itemsMap.get(mutation.itemId)
        ?? (mutation.payload && isWorkCanvasItem(mutation.payload) ? mutation.payload as WorkspaceItem : undefined);
      if (mutation.operation !== "delete" && (result.status === "applied" || result.status === "duplicate") &&
          ((local && isWorkCanvasItem(local)) || (result.serverItem && isWorkCanvasItem(result.serverItem)))) {
        if (!result.serverItem || !local) {
          rejectedCount++;
          continue;
        }
        if (!readBoard(local) || !readBoard(result.serverItem) || getSyncConflictFields(local, result.serverItem).length) {
          const conflict: SyncConflict = {
            itemId: mutation.itemId, localItem: local, serverItem: result.serverItem,
            detectedAt: new Date().toISOString(), resolved: false,
          };
          conflictsFound.push(conflict);
          await idbSaveConflict(ownerScope, conflict);
          conflictCount++;
          continue;
        }
      }
      if (result.status === "applied" || result.status === "duplicate") {
        appliedIds.push(result.mutationId);
        if (result.status === "applied") appliedCount++;
        if (result.status === "duplicate") duplicateCount++;
        if (result.serverItem?.deletedAt) {
          await idbDeleteItems(ownerScope, [result.serverItem.id]);
        } else if (result.serverItem) {
          await idbSaveItems(ownerScope, [result.serverItem]);
          if (result.serverItem.status === "completed") {
            completedReceipts.push({
              itemId: result.serverItem.id,
              mutationId: result.mutationId,
            });
          }
        }
      } else if (result.status === "conflict" && result.serverItem) {
        conflictCount++;
        const localItem = local || {
          id: mutation.itemId,
          source: "manual",
          title: mutation.payload?.title || "",
          content: mutation.payload?.content || "",
          created_at: new Date().toISOString(),
          author: { name: "User" },
          url: "",
          version: mutation.baseVersion || 1,
          itemType: "task",
          privacyScope: "cloud_private",
          aiPolicy: "cloud_allowed",
          updatedAt: new Date().toISOString(),
        };

        const conflict: SyncConflict = {
          itemId: mutation.itemId,
          localItem,
          serverItem: result.serverItem,
          detectedAt: new Date().toISOString(),
          resolved: false,
        };
        conflictsFound.push(conflict);
        await idbSaveConflict(ownerScope, conflict);
      } else {
        rejectedCount++;
      }
    }

    if (appliedIds.length > 0) {
      await idbRemoveMutations(ownerScope, appliedIds);
    }

    if (completedReceipts.length > 0 && typeof window !== "undefined") {
      window.dispatchEvent(
        new CustomEvent("coffeetide:task-completed-synced", {
          detail: { receipts: completedReceipts },
        })
      );
    }

    return {
      sentCount: mutations.length,
      appliedCount,
      duplicateCount,
      conflictCount,
      rejectedCount,
      conflicts: conflictsFound,
    };
  } catch {
    return {
      sentCount: mutations.length,
      appliedCount: 0,
      duplicateCount: 0,
      conflictCount: 0,
      rejectedCount: queued.length,
      conflicts: [],
    };
  }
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
