"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { WorkspaceItem } from "@/lib/data/contracts";
import type { UnifiedData } from "@/lib/types/unified";
import type { UserCloudState } from "@/lib/db/syncAdapter";
import type { MutationOperation, SyncChangesResponse, SyncConflict } from "@/lib/sync/contracts";
import {
  flushMutationQueue,
  queueMutation,
  buildConflictResolutionMutation,
  type FlushResult,
} from "@/lib/browser/mutationQueue";
import {
  idbGetConflicts,
  idbGetItems,
  idbGetMutations,
  idbCommitConflictResolution,
  idbReplaceItems,
  idbSaveConflict,
} from "@/lib/browser/workspaceDb";
import { getSyncConflictFields, guestCanvasIds, mergeItemChanges } from "@/lib/sync/merge";
import { isWorkCanvasItem, readBoard } from "@/lib/canvas/workCanvas";
import { buildConflictResolutionPlan } from "@/lib/sync/conflictResolution";
import { mergeUserCloudSettings } from "@/lib/sync/settingsMerge";
import { generateId } from "@/lib/ids";

export type SyncStatus = "idle" | "syncing" | "synced" | "error" | "guest" | "offline";

const EMPTY_FLUSH_RESULT: FlushResult = {
  sentCount: 0,
  appliedCount: 0,
  duplicateCount: 0,
  conflictCount: 0,
  rejectedCount: 0,
  conflicts: [],
};

function toWorkspaceItem(item: UnifiedData | WorkspaceItem): WorkspaceItem {
  const candidate = item as Partial<WorkspaceItem>;
  const baseAttributes =
    candidate.attributes && typeof candidate.attributes === "object" && !Array.isArray(candidate.attributes)
      ? { ...candidate.attributes }
      : {};
  if (item.completedAt) {
    baseAttributes.completedAt = item.completedAt;
  } else if (item.status && item.status !== "completed" && "completedAt" in baseAttributes) {
    delete baseAttributes.completedAt;
  }
  return {
    ...item,
    itemType: candidate.itemType ?? "task",
    attributes: baseAttributes,
    version: candidate.version ?? 1,
    privacyScope: candidate.privacyScope ?? "cloud_private",
    aiPolicy: candidate.aiPolicy ?? "cloud_allowed",
    updatedAt: candidate.updatedAt ?? item.created_at,
  };
}

function mergeLocalSnapshots(primary: WorkspaceItem[], secondary: WorkspaceItem[]): WorkspaceItem[] | null {
  const merged = new Map(secondary.map((item) => [item.id, item]));
  for (const item of primary) {
    const other = merged.get(item.id);
    if (!other) {
      merged.set(item.id, item);
      continue;
    }
    if (!canMergeBoard(item, other) && hasItemChanged(item, other)) { return null; }
    const itemTime = Date.parse(item.updatedAt || item.created_at) || 0;
    const otherTime = Date.parse(other.updatedAt || other.created_at) || 0;
    merged.set(item.id, itemTime >= otherTime ? item : other);
  }
  return Array.from(merged.values());
}

function canMergeBoard(previous: WorkspaceItem, next: WorkspaceItem): boolean {
  if (!isWorkCanvasItem(previous) && !isWorkCanvasItem(next)) { return true; }
  const a = readBoard(previous);
  const b = readBoard(next);
  return Boolean(a && b && a.taskId === b.taskId && a.createdAt === b.createdAt);
}

function hasItemChanged(previous: WorkspaceItem, next: WorkspaceItem): boolean {
  if (isWorkCanvasItem(previous) || isWorkCanvasItem(next)) {
    return getSyncConflictFields(previous, next).length > 0;
  }
  const comparable = (item: WorkspaceItem) => ({
    title: item.title,
    content: item.content,
    status: item.status,
    completedAt: item.completedAt,
    category: item.category,
    actionDirective: item.actionDirective,
    workNote: item.workNote,
    subTasks: item.subTasks,
    rawContent: item.rawContent,
    driveUrl: item.driveUrl,
    itemType: item.itemType,
    sourceRef: item.sourceRef,
    occurredAt: item.occurredAt,
    attributes: item.attributes,
    privacyScope: item.privacyScope,
    aiPolicy: item.aiPolicy,
  });
  return JSON.stringify(comparable(previous)) !== JSON.stringify(comparable(next));
}

function mergeByKey<T>(cloud: T[], local: T[], getKey: (item: T) => string): T[] {
  const merged = new Map(cloud.map((item) => [getKey(item), item]));
  for (const item of local) merged.set(getKey(item), item);
  return Array.from(merged.values());
}

export function useCloudSync(ownerScope: string = "guest", ownerId?: string) {
  const session = useMemo(() => ({
    scope: ownerScope,
    ownerId,
    headers: ownerId ? { "x-ct-owner": ownerId } : undefined,
  }), [ownerScope, ownerId]);
  const activeSession = useRef<typeof session | null>(session);
  const [displaySession, setDisplaySession] = useState(session);
  const [syncStatus, setSyncStatus] = useState<SyncStatus>("idle");
  const [provider, setProvider] = useState<"supabase" | "guest">("guest");
  const providerRef = useRef<"supabase" | "guest">("guest");
  const [lastSyncedAt, setLastSyncedAt] = useState<string>();
  const [pendingCount, setPendingCount] = useState(0);
  const [errorMessage, setErrorMessage] = useState<string>();
  const [conflicts, setConflicts] = useState<SyncConflict[]>([]);

  const flushTimerRef = useRef<NodeJS.Timeout | null>(null);
  const settingsTimerRef = useRef<NodeJS.Timeout | null>(null);
  const latestSettingsRef = useRef<UserCloudState | null>(null);

  if (displaySession !== session) {
    setDisplaySession(session);
    setSyncStatus("idle");
    setProvider("guest");
    setLastSyncedAt(undefined);
    setPendingCount(0);
    setErrorMessage(undefined);
    setConflicts([]);
  }

  useEffect(() => {
    activeSession.current = session;
    providerRef.current = "guest";
    latestSettingsRef.current = null;
    return () => { activeSession.current = null; };
  }, [session]);

  const updateProvider = useCallback((next: "supabase" | "guest") => {
    providerRef.current = next;
    setProvider(next);
  }, []);

  const refreshLocalSyncState = useCallback(async () => {
    const [mutations, storedConflicts] = await Promise.all([
      idbGetMutations(ownerScope),
      idbGetConflicts(ownerScope),
    ]);
    if (activeSession.current !== session) { return; }
    setPendingCount(mutations.length);
    setConflicts(storedConflicts.filter((conflict) => !conflict.resolved));
  }, [ownerScope, session]);

  const flushQueue = useCallback(async (currentItems: WorkspaceItem[]): Promise<FlushResult> => {
    if (activeSession.current !== session) { return EMPTY_FLUSH_RESULT; }
    const activeProvider = ownerScope === "guest" ? "guest" : providerRef.current;
    if (!navigator.onLine || activeProvider !== "supabase") {
      setSyncStatus(activeProvider === "guest" ? "guest" : "offline");
      await refreshLocalSyncState();
      return EMPTY_FLUSH_RESULT;
    }

    setSyncStatus("syncing");
    const result = await flushMutationQueue(ownerScope, currentItems, session.ownerId);
    await refreshLocalSyncState();
    if (activeSession.current !== session) { return result; }
    if (result.rejectedCount > 0) {
      setSyncStatus("error");
      setErrorMessage("일부 변경사항 전송이 거부되었습니다.");
    } else if (result.conflictCount > 0) {
      setSyncStatus("error");
      setErrorMessage("다른 기기와 충돌한 변경사항을 확인해 주세요.");
    } else {
      setSyncStatus("synced");
      setLastSyncedAt(new Date().toISOString());
      setErrorMessage(undefined);
    }
    return result;
  }, [ownerScope, refreshLocalSyncState, session]);

  const pullChanges = useCallback(async (currentLocalItems: WorkspaceItem[]): Promise<WorkspaceItem[]> => {
    if (activeSession.current !== session) { return []; }
    if (ownerScope === "guest") {
      setSyncStatus("guest");
      return currentLocalItems;
    }
    if (!navigator.onLine) {
      setSyncStatus("offline");
      return currentLocalItems;
    }

    try {
      const serverItems: WorkspaceItem[] = [];
      const tombstones: SyncChangesResponse["tombstones"] = [];
      let cursor = "";
      let hasMore = true;

      while (hasMore) {
        const params = new URLSearchParams({ limit: "500" });
        if (cursor) params.set("cursor", cursor);
        const res = await fetch(`/api/sync/changes?${params.toString()}`, { headers: session.headers });
        if (activeSession.current !== session) { return []; }
        if (res.status === 401) {
          updateProvider("guest");
          setSyncStatus("guest");
          return currentLocalItems;
        }
        if (!res.ok) throw new Error(`Sync pull failed: HTTP ${res.status}`);

        const page = (await res.json()) as SyncChangesResponse;
        if (activeSession.current !== session) { return []; }
        if (page.hasMore && (!page.nextCursor || page.nextCursor === cursor)) {
          throw new Error("이어서 동기화할 위치를 확인하지 못했습니다.");
        }
        serverItems.push(...(page.changes || []));
        tombstones.push(...(page.tombstones || []));
        hasMore = Boolean(page.hasMore && page.nextCursor && page.nextCursor !== cursor);
        cursor = page.nextCursor || "";
      }

      updateProvider("supabase");
      const pending = await idbGetMutations(ownerScope);
      const pendingIds = new Set(pending.map((mutation) => mutation.itemId));
      const pendingByItem = new Map<string, typeof pending>();
      for (const mutation of pending) {
        const itemMutations = pendingByItem.get(mutation.itemId) ?? [];
        itemMutations.push(mutation);
        pendingByItem.set(mutation.itemId, itemMutations);
      }
      const tombstoneMap = new Map(tombstones.map((item) => [item.id, item]));
      const serverMap = new Map(serverItems.map((item) => [item.id, item]));
      const mergedMap = new Map<string, WorkspaceItem>();
      const newConflicts: SyncConflict[] = [];
      let queuedDuringPull = false;

      for (const localItem of currentLocalItems) {
        const tombstone = tombstoneMap.get(localItem.id);
        if (tombstone) {
          if (pendingIds.has(localItem.id)) {
            const conflict: SyncConflict = {
              itemId: localItem.id,
              localItem,
              serverItem: {
                ...localItem,
                version: tombstone.version,
                deletedAt: tombstone.deletedAt,
                updatedAt: tombstone.deletedAt,
              },
              detectedAt: new Date().toISOString(),
              resolved: false,
            };
            mergedMap.set(localItem.id, localItem);
            newConflicts.push(conflict);
            await idbSaveConflict(ownerScope, conflict);
          }
          continue;
        }

        const serverItem = serverMap.get(localItem.id);
        if (!serverItem) {
          mergedMap.set(localItem.id, localItem);
          if (!pendingIds.has(localItem.id) && (!isWorkCanvasItem(localItem) || readBoard(localItem))) {
            await queueMutation(ownerScope, localItem.id, "create", undefined, localItem);
            queuedDuringPull = true;
          }
          continue;
        }

        serverMap.delete(localItem.id);
        const result = mergeItemChanges(localItem, serverItem);
        const itemMutations = pendingByItem.get(localItem.id) ?? [];
        if (result.hasConflict && result.conflict && !canMergeBoard(localItem, serverItem)) {
          mergedMap.set(localItem.id, localItem);
          newConflicts.push(result.conflict);
          await idbSaveConflict(ownerScope, result.conflict);
          continue;
        }
        if (itemMutations.length > 0) {
          const hasPendingCreate = itemMutations.some((mutation) => mutation.operation === "create");
          const baseVersions = itemMutations
            .map((mutation) => mutation.baseVersion)
            .filter((version): version is number => version !== undefined);
          const oldestBaseVersion = baseVersions.length > 0 ? Math.min(...baseVersions) : localItem.version;
          const serverAdvanced = serverItem.version > oldestBaseVersion;

          if (serverAdvanced || (hasPendingCreate && result.hasConflict)) {
            const conflict = result.conflict ?? {
              itemId: localItem.id,
              localItem,
              serverItem,
              detectedAt: new Date().toISOString(),
              resolved: false,
            };
            mergedMap.set(localItem.id, localItem);
            newConflicts.push(conflict);
            await idbSaveConflict(ownerScope, conflict);
          } else {
            // 아직 서버에 반영되지 않은 로컬 변경을 pull 결과로 덮어쓰지 않습니다.
            mergedMap.set(localItem.id, localItem);
          }
          continue;
        }

        if (result.hasConflict && result.conflict) {
          if (!pendingIds.has(localItem.id) && serverItem.version > localItem.version) {
            mergedMap.set(localItem.id, serverItem);
          } else {
            mergedMap.set(localItem.id, localItem);
            newConflicts.push(result.conflict);
            await idbSaveConflict(ownerScope, result.conflict);
          }
        } else {
          mergedMap.set(localItem.id, result.mergedItem ?? serverItem);
        }
      }

      for (const serverItem of serverMap.values()) {
        const itemMutations = pendingByItem.get(serverItem.id) ?? [];
        if (itemMutations.some((mutation) => mutation.operation === "delete")) continue;
        mergedMap.set(serverItem.id, serverItem);
      }

      if (activeSession.current !== session) { return []; }
      const mergedItems = Array.from(mergedMap.values());
      await idbReplaceItems(ownerScope, mergedItems);
      let flushFailed = false;
      if (queuedDuringPull || pending.length > 0) {
        const result = await flushQueue(mergedItems);
        flushFailed = result.conflictCount > 0 || result.rejectedCount > 0;
      } else {
        await refreshLocalSyncState();
      }
      if (activeSession.current !== session) { return []; }
      if (newConflicts.length > 0) {
        setConflicts((previous) => mergeByKey(previous, newConflicts, (conflict) => conflict.itemId));
        setSyncStatus("error");
        setErrorMessage("다른 기기와 충돌한 변경사항을 확인해 주세요.");
        return mergedItems;
      }
      if (flushFailed) { return mergedItems; }
      setSyncStatus("synced");
      setLastSyncedAt(new Date().toISOString());
      setErrorMessage(undefined);
      return mergedItems;
    } catch (error) {
      if (activeSession.current !== session) { return []; }
      setSyncStatus(navigator.onLine ? "error" : "offline");
      setErrorMessage(error instanceof Error ? error.message : "동기화에 실패했습니다.");
      return currentLocalItems;
    }
  }, [flushQueue, ownerScope, refreshLocalSyncState, session, updateProvider]);

  const recordMutation = useCallback(async (
    itemId: string,
    operation: MutationOperation,
    baseVersion?: number,
    payload?: Partial<WorkspaceItem>,
    currentItems: WorkspaceItem[] = []
  ) => {
    await queueMutation(ownerScope, itemId, operation, baseVersion, payload);
    await refreshLocalSyncState();
    if (flushTimerRef.current) clearTimeout(flushTimerRef.current);
    flushTimerRef.current = setTimeout(() => void flushQueue(currentItems), 800);
  }, [flushQueue, ownerScope, refreshLocalSyncState]);

  const fetchUserData = useCallback(async (localState?: UserCloudState): Promise<UserCloudState | null> => {
    const idbItems = await idbGetItems(ownerScope);
    const localItems = (localState?.items || []).map(toWorkspaceItem);
    if (activeSession.current !== session) { return null; }
    const baseItems = mergeLocalSnapshots(localItems, idbItems);
    if (!baseItems) {
      setSyncStatus("error");
      setErrorMessage("이 기기에 다른 업무의 캔버스가 같은 ID로 저장돼 있습니다. 두 사본을 확인해 주세요.");
      return localState ?? null;
    }
    const mergedItems = await pullChanges(baseItems);
    if (activeSession.current !== session) { return null; }

    let cloudSettings: UserCloudState | null = null;
    try {
      const response = ownerScope === "guest" ? null : await fetch("/api/user/sync", { headers: session.headers });
      if (response?.ok) {
        const data = (await response.json()) as { state?: UserCloudState | null };
        cloudSettings = data.state ?? null;
      }
    } catch {
      // 설정 동기화 실패는 업무 병합을 막지 않습니다.
    }

    if (activeSession.current !== session) { return null; }
    const mergedSettingsBundle = mergeUserCloudSettings({
      cloud: cloudSettings
        ? {
            widgets: cloudSettings.widgets || [],
            rules: cloudSettings.rules || [],
            dismissedIds: cloudSettings.dismissedIds || [],
            settings: cloudSettings.settings,
          }
        : null,
      local: {
        widgets: localState?.widgets || [],
        rules: localState?.rules || [],
        dismissedIds: localState?.dismissedIds || [],
        settings: localState?.settings,
      },
    });

    return {
      items: mergedItems,
      widgets: mergedSettingsBundle.widgets,
      rules: mergedSettingsBundle.rules,
      dismissedIds: mergedSettingsBundle.dismissedIds,
      ...(mergedSettingsBundle.settings ? { settings: mergedSettingsBundle.settings } : {}),
    };
  }, [ownerScope, pullChanges, session]);

  const scheduleSettingsSave = useCallback((state: UserCloudState) => {
    latestSettingsRef.current = state;
    if (settingsTimerRef.current) clearTimeout(settingsTimerRef.current);
    settingsTimerRef.current = setTimeout(() => {
      const latest = latestSettingsRef.current;
      if (!latest || activeSession.current !== session || session.scope === "guest") { return; }
      if (!navigator.onLine || providerRef.current !== "supabase") return;
      void fetch("/api/user/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...session.headers },
        body: JSON.stringify({ state: { ...latest, items: latest.items.filter((item) => !isWorkCanvasItem(item)) } }),
      })
        .then((res) => {
          if (activeSession.current !== session) { return; }
          if (res.status === 401) {
            updateProvider("guest");
            setSyncStatus("guest");
            return;
          }
          if (!res.ok) {
            setSyncStatus("error");
            setErrorMessage("사용자 설정 동기화 저장에 실패했습니다.");
          }
        })
        .catch(() => {
          if (activeSession.current !== session) { return; }
          setSyncStatus(navigator.onLine ? "error" : "offline");
          setErrorMessage("사용자 설정 동기화 저장에 실패했습니다.");
        });
    }, 1000);
  }, [session, updateProvider]);

  const syncUserData = useCallback(async (data: UserCloudState | WorkspaceItem[]) => {
    const state: UserCloudState = Array.isArray(data)
      ? { items: data, widgets: [], rules: [], dismissedIds: [] }
      : data;
    const nextItems = state.items.map(toWorkspaceItem);
    const previousItems = await idbGetItems(ownerScope);
    const previousMap = new Map(previousItems.map((item) => [item.id, item]));
    if (activeSession.current !== session) { return; }
    const nextMap = new Map<string, WorkspaceItem>();
    for (const item of nextItems) {
      const previous = previousMap.get(item.id);
      const duplicate = nextMap.get(item.id);
      if ((duplicate && (isWorkCanvasItem(item) || isWorkCanvasItem(duplicate))) ||
        (previous && !canMergeBoard(previous, item) && hasItemChanged(previous, item))) {
        setSyncStatus("error");
        setErrorMessage("캔버스 원본과 저장 대상을 확인해 주세요. 이전 보드는 유지했습니다.");
        return;
      }
      nextMap.set(item.id, item);
    }
    for (const previous of previousItems) {
      if (isWorkCanvasItem(previous) && !nextMap.has(previous.id)) {
        nextItems.push(previous);
        nextMap.set(previous.id, previous);
      }
    }
    if (ownerScope === "guest") {
      await idbReplaceItems(ownerScope, nextItems);
      return;
    }
    const pending = await idbGetMutations(ownerScope);
    const pendingIds = new Set(pending.map((mutation) => mutation.itemId));

    for (const item of nextItems) {
      if (isWorkCanvasItem(item) && !readBoard(item)) { continue; }
      const previous = previousMap.get(item.id);
      if (!previous) {
        if (!pendingIds.has(item.id)) await queueMutation(ownerScope, item.id, "create", undefined, item);
      } else if (hasItemChanged(previous, item)) {
        await queueMutation(ownerScope, item.id, "update", previous.version || 1, item);
      }
    }
    for (const previous of previousItems) {
      if (!nextMap.has(previous.id)) {
        await queueMutation(ownerScope, previous.id, "delete", previous.version || 1);
      }
    }

    await idbReplaceItems(ownerScope, nextItems);
    await refreshLocalSyncState();
    if (activeSession.current !== session) { return; }
    scheduleSettingsSave(state);
    if (flushTimerRef.current) clearTimeout(flushTimerRef.current);
    flushTimerRef.current = setTimeout(() => void flushQueue(nextItems), 800);
  }, [flushQueue, ownerScope, refreshLocalSyncState, scheduleSettingsSave, session]);

  const mergeOnSignIn = useCallback(async (guestItems: WorkspaceItem[]) => {
    const excluded = guestCanvasIds(guestItems);
    const transferable = guestItems.filter((item) => !excluded.has(item.id));
    const state = await fetchUserData({ items: transferable, widgets: [], rules: [], dismissedIds: [] });
    if (state) void flushQueue(state.items.map(toWorkspaceItem));
    return (state?.items || transferable).map(toWorkspaceItem);
  }, [fetchUserData, flushQueue]);

  const retrySync = useCallback(async (items: WorkspaceItem[] = []) => {
    const local = items.length > 0 ? items : await idbGetItems(ownerScope);
    await flushQueue(local);
    return pullChanges(local);
  }, [flushQueue, ownerScope, pullChanges]);

  const resolveConflict = useCallback(async (
    choice: "keep_local" | "keep_server" | "keep_both",
    conflict: SyncConflict
  ): Promise<WorkspaceItem[]> => {
    const currentItems = await idbGetItems(ownerScope);
    const plan = buildConflictResolutionPlan(currentItems, choice, conflict, {
      now: new Date().toISOString(),
      copyId: generateId("sync-copy"),
    });
    const mutation = plan.mutation
      ? await buildConflictResolutionMutation(
          ownerScope,
          plan.mutation.itemId,
          plan.mutation.operation,
          plan.mutation.baseVersion,
          plan.mutation.payload
        )
      : undefined;

    await idbCommitConflictResolution(
      ownerScope,
      conflict.itemId,
      plan.items,
      mutation
    );
    await refreshLocalSyncState();
    await flushQueue(plan.items);
    return idbGetItems(ownerScope);
  }, [flushQueue, ownerScope, refreshLocalSyncState]);

  const dismissConflict = useCallback((itemId: string) => {
    setConflicts((previous) => previous.filter((conflict) => conflict.itemId !== itemId));
  }, []);

  useEffect(() => {
    const handleOnline = () => {
      setSyncStatus("syncing");
      void idbGetItems(ownerScope).then((items) => flushQueue(items));
    };
    const handleOffline = () => setSyncStatus("offline");
    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    void Promise.all([
      idbGetMutations(ownerScope),
      idbGetConflicts(ownerScope),
    ]).then(([mutations, storedConflicts]) => {
      if (activeSession.current !== session) { return; }
      setPendingCount(mutations.length);
      setConflicts(storedConflicts.filter((conflict) => !conflict.resolved));
    });
    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
      if (flushTimerRef.current) clearTimeout(flushTimerRef.current);
      if (settingsTimerRef.current) clearTimeout(settingsTimerRef.current);
    };
  }, [flushQueue, ownerScope, session]);

  return {
    syncStatus,
    provider,
    lastSyncedAt,
    pendingCount,
    errorMessage,
    conflicts,
    pullChanges,
    flushQueue,
    recordMutation,
    mergeOnSignIn,
    refreshLocalSyncState,
    fetchUserData,
    syncUserData,
    retrySync,
    resolveConflict,
    dismissConflict,
  };
}
