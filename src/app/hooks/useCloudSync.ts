"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { WorkspaceItem } from "@/lib/data/contracts";
import type { UnifiedData } from "@/lib/types/unified";
import type { UserCloudState } from "@/lib/db/syncAdapter";
import type { MutationOperation, SyncChangesResponse, SyncConflict, SyncMutation } from "@/lib/sync/contracts";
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
import { assertBoardSize, isWorkCanvasItem, readBoard } from "@/lib/canvas/workCanvas";
import { buildConflictResolutionPlan } from "@/lib/sync/conflictResolution";
import { mergeUserCloudSettings } from "@/lib/sync/settingsMerge";
import { generateId } from "@/lib/ids";
import { watchSync } from "@/lib/work/watchSync";
import { withSyncLock } from "@/lib/sync/lock";

export type BoardSyncResult = {
  status: "applied" | "conflict" | "queued" | "rejected";
  serverItem?: WorkspaceItem;
  error?: string;
};
export type BoardApplied = (sent: WorkspaceItem, serverItem: WorkspaceItem) => void;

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

function mergeLocalSnapshots(
  primary: WorkspaceItem[], secondary: WorkspaceItem[], pending: SyncMutation[],
): WorkspaceItem[] | null {
  const merged = new Map(secondary.map((item) => [item.id, item]));
  for (const item of primary) {
    const other = merged.get(item.id);
    if (!other) {
      merged.set(item.id, item);
      continue;
    }
    if (isWorkCanvasItem(item) || isWorkCanvasItem(other)) {
      if (hasItemChanged(item, other)) {
        if (!canMergeBoard(item, other)) { return null; }
        if (item.version === other.version) {
          const latest = pending.filter(entry => entry.itemId === item.id)
            .sort((a, b) => b.clientCreatedAt.localeCompare(a.clientCreatedAt))[0]?.payload;
          if (!latest || !isWorkCanvasItem(latest) || hasItemChanged(other, latest as WorkspaceItem)) { return null; }
          continue;
        }
      }
      merged.set(item.id, item.version > other.version ? item : other);
      continue;
    }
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

type Received = { before?: WorkspaceItem; server: WorkspaceItem };
type ApplyRefresh = (update: (items: UnifiedData[]) => UnifiedData[]) => void;

function applyReceived(items: UnifiedData[], changes: ReadonlyMap<string, Received>): UnifiedData[] {
  if (!changes.size) { return items; }
  const missing = new Map(changes);
  const rows = items.flatMap(row => {
    const change = changes.get(row.id);
    if (!change) { return [row]; }
    missing.delete(row.id);
    const { before, server } = change;
    const current = toWorkspaceItem(row);
    if (!before || current.version > before.version || hasItemChanged(before, current)) { return [row]; }
    return server.deletedAt ? [] : [server];
  });
  for (const { before, server } of missing.values()) {
    if (!before && !server.deletedAt) { rows.push(server); }
  }
  return rows;
}

export function useCloudSync(ownerScope: string = "guest", ownerId?: string, onBoardApplied?: BoardApplied, applyRefresh?: ApplyRefresh) {
  const session = useMemo(() => ({
    scope: ownerScope,
    ownerId,
    watches: watchSync(ownerId),
    received: new Map<string, Received>(),
    explicit: new Map<string, { previous: WorkspaceItem; next: WorkspaceItem }>(),
    deleted: new Set<string>(),
    headers: ownerId ? { "x-ct-owner": ownerId } : undefined,
  }), [ownerScope, ownerId]);
  const activeSession = useRef<typeof session | null>(session);
  const onApplied = useRef(onBoardApplied);
  const needsPull = useRef(true);
  const localCollision = useRef(false);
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

  useEffect(() => { onApplied.current = onBoardApplied; }, [onBoardApplied]);

  useEffect(() => {
    activeSession.current = session;
    needsPull.current = true;
    localCollision.current = false;
    providerRef.current = "guest";
    latestSettingsRef.current = null;
    return () => { session.watches.stop(); activeSession.current = null; };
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
    setConflicts(storedConflicts.filter(conflict => !conflict.resolved && !session.explicit.has(conflict.itemId)));
  }, [ownerScope, session]);

  const flushQueue = useCallback(async (currentItems: WorkspaceItem[], confirmed?: SyncMutation): Promise<FlushResult> => {
    if (activeSession.current !== session || localCollision.current) { return EMPTY_FLUSH_RESULT; }
    const activeProvider = ownerScope === "guest" ? "guest" : providerRef.current;
    const onlyItemId = confirmed?.itemId;
    const explicit = onlyItemId && session.explicit.get(onlyItemId);
    const verified = Boolean(session.ownerId && confirmed?.operation === "update" && explicit &&
      confirmed.payload && confirmed.baseVersion === explicit.previous.version && confirmed.payload.id === explicit.next.id &&
      !hasItemChanged(confirmed.payload as WorkspaceItem, explicit.next));
    const canSend = () => activeSession.current === session && navigator.onLine && !localCollision.current &&
      (!needsPull.current || (verified && onlyItemId && !session.deleted.has(onlyItemId) &&
        session.explicit.get(onlyItemId) === explicit));
    if (activeProvider !== "supabase" || !canSend()) {
      setSyncStatus(activeProvider === "guest" ? "guest" : "offline");
      await refreshLocalSyncState();
      return EMPTY_FLUSH_RESULT;
    }

    setSyncStatus("syncing");
    let result: FlushResult;
    try {
      result = await flushMutationQueue(ownerScope, currentItems, session.ownerId, onlyItemId,
        () => Boolean(canSend()), confirmed);
      await refreshLocalSyncState();
    } catch (error) {
      if (activeSession.current === session) {
        setSyncStatus("error");
        setErrorMessage(error instanceof Error ? error.message : "동기화 결과를 저장하지 못했습니다.");
      }
      return { ...EMPTY_FLUSH_RESULT, rejectedCount: 1 };
    }
    if (activeSession.current !== session) { return result; }
    if (!result.deferredCount && !result.rejectedCount && !result.conflictCount) {
      session.watches.changed((result.outcomes ?? []).flatMap(({ sent, reply }) =>
        reply.status === "applied" || reply.status === "duplicate" ? [sent.itemId] : []));
    }
    for (const { sent, reply, newerPending } of result.outcomes ?? []) {
      if (onlyItemId || newerPending || session.explicit.has(sent.itemId) || !reply.serverItem ||
          !sent.payload || !isWorkCanvasItem(sent.payload) || !readBoard(reply.serverItem) ||
          (reply.status !== "applied" && reply.status !== "duplicate")) { continue; }
      onApplied.current?.(sent.payload as WorkspaceItem, reply.serverItem);
    }
    if (result.deferredCount) {
      needsPull.current = true;
      setSyncStatus("offline");
      setErrorMessage("변경을 이 기기에 보관했습니다. 다시 연결한 후 서버 상태를 확인해 주세요.");
    } else if (result.rejectedCount > 0) {
      setSyncStatus("error");
      setErrorMessage("일부 변경사항 전송이 거부되었습니다.");
    } else if (result.conflictCount > 0) {
      setSyncStatus("error");
      setErrorMessage("다른 기기와 충돌한 변경사항을 확인해 주세요.");
    } else if (result.outcomes?.some(row => row.newerPending)) {
      setSyncStatus("syncing");
    } else {
      setSyncStatus("synced");
      setLastSyncedAt(new Date().toISOString());
      setErrorMessage(undefined);
    }
    return result;
  }, [ownerScope, refreshLocalSyncState, session]);

  const pullChanges = useCallback(async (currentLocalItems: WorkspaceItem[], retry = false): Promise<WorkspaceItem[]> => {
    if (activeSession.current !== session || localCollision.current) { return []; }
    if (ownerScope === "guest") {
      setSyncStatus("guest");
      return currentLocalItems;
    }
    if (!navigator.onLine) {
      setSyncStatus("offline");
      return currentLocalItems;
    }

    needsPull.current = true;
    try {
      const serverItems: WorkspaceItem[] = [];
      const tombstones: SyncChangesResponse["tombstones"] = [];
      let cursor = "";
      let hasMore = true;
      let watchesEnabled = true;

      while (hasMore) {
        const params = new URLSearchParams({ limit: "500" });
        if (cursor) params.set("cursor", cursor);
        const res = await fetch(`/api/sync/changes?${params.toString()}`, { headers: session.headers });
        if (activeSession.current !== session) { return []; }
        if (res.status === 401) {
          session.watches.stop();
          updateProvider("guest");
          setSyncStatus("guest");
          return currentLocalItems;
        }
        if (!res.ok) throw new Error(`Sync pull failed: HTTP ${res.status}`);

        if (res.headers.get("x-ct-work-watches") !== "1") {
          watchesEnabled = false;
          session.watches.stop();
        }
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
      const merged = await withSyncLock(ownerScope, "storage", async () => {
        if (activeSession.current !== session) { return null; }
        const pending = (await idbGetMutations(ownerScope)).sort((a, b) => a.clientCreatedAt.localeCompare(b.clientCreatedAt));
        const localMap = new Map(currentLocalItems.map(item => [item.id, item]));
        for (const item of await idbGetItems(ownerScope)) {
          const original = localMap.get(item.id);
          if (!original || (isWorkCanvasItem(item) && item.version > original.version && canMergeBoard(original, item))) {
            localMap.set(item.id, item);
          }
        }
        for (const mutation of pending) {
          if (mutation.payload && isWorkCanvasItem(mutation.payload) && readBoard(mutation.payload as WorkspaceItem)) {
            const current = localMap.get(mutation.itemId);
            if (!current || (canMergeBoard(current, mutation.payload as WorkspaceItem) && current.version <= (mutation.payload.version ?? 0))) {
              localMap.set(mutation.itemId, mutation.payload as WorkspaceItem);
            }
          }
        }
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

        for (const tombstone of tombstones) {
          session.deleted.add(tombstone.id);
          serverMap.delete(tombstone.id);
        }
        for (const item of serverItems) {
          if (!tombstoneMap.has(item.id)) { session.deleted.delete(item.id); }
        }
        for (const localItem of localMap.values()) {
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
            if (!pendingIds.has(localItem.id) && (!isWorkCanvasItem(localItem) || (readBoard(localItem) && localItem.version === 1 && !session.deleted.has(localItem.id)))) {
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

            const first = itemMutations[0];
            const sameSubmission = first.payload && isWorkCanvasItem(first.payload) && readBoard(serverItem) &&
              !hasItemChanged(first.payload as WorkspaceItem, serverItem) &&
              (first.operation === "create" || serverItem.version === (first.baseVersion ?? 1) + 1);
            if (!sameSubmission && (serverAdvanced || (hasPendingCreate && result.hasConflict))) {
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

        if (activeSession.current !== session) { return null; }
        const mergedItems = Array.from(mergedMap.values());
        await idbReplaceItems(ownerScope, mergedItems);
        if (activeSession.current === session) {
          const changes = new Map<string, Received>();
          for (const server of mergedItems) {
            const before = localMap.get(server.id);
            if (!before || server.version > before.version) { changes.set(server.id, { before, server }); }
          }
          for (const marker of tombstones) {
            const before = localMap.get(marker.id);
            if (before && !mergedMap.has(marker.id)) {
              changes.set(marker.id, { before, server: { ...before, ...marker, updatedAt: marker.deletedAt } });
            }
          }
          for (const [id, change] of changes) {
            const prior = session.received.get(id);
            session.received.set(id, prior ? { before: prior.before, server: change.server } : change);
          }
          if (retry && session.received.size) {
            const outstanding = new Map(session.received);
            applyRefresh?.(items => applyReceived(applyReceived(items, changes), outstanding));
          }
        }
        return { mergedItems, newConflicts, shouldFlush: queuedDuringPull || pending.length > 0 };
      });
      if (!merged || activeSession.current !== session) { return []; }
      needsPull.current = false;
      const { newConflicts, shouldFlush } = merged;
      let { mergedItems } = merged;
      let flushFailed = false;
      if (shouldFlush) {
        const result = await flushQueue(mergedItems);
        flushFailed = result.conflictCount > 0 || result.rejectedCount > 0 || Boolean(result.deferredCount);
        if (result.appliedCount || result.duplicateCount) {
          const latest = new Map((await idbGetItems(ownerScope)).map(row => [row.id, row]));
          mergedItems = mergedItems.map(row => latest.get(row.id) ?? row);
        }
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
      const priorVersions = new Map(currentLocalItems.map(item => [item.id, item.version]));
      session.watches.synced(watchesEnabled, [...serverItems, ...tombstones]
        .filter(row => row.version !== priorVersions.get(row.id)).map(row => row.id));
      setSyncStatus("synced");
      setLastSyncedAt(new Date().toISOString());
      setErrorMessage(undefined);
      return mergedItems;
    } catch (error) {
      if (activeSession.current !== session) { return []; }
      session.watches.stop();
      setSyncStatus(navigator.onLine ? "error" : "offline");
      setErrorMessage(error instanceof Error ? error.message : "동기화에 실패했습니다.");
      return currentLocalItems;
    }
  }, [applyRefresh, flushQueue, ownerScope, refreshLocalSyncState, session, updateProvider]);

  const recordMutation = useCallback(async (
    itemId: string,
    operation: MutationOperation,
    baseVersion?: number,
    payload?: Partial<WorkspaceItem>,
    currentItems: WorkspaceItem[] = []
  ) => {
    if (activeSession.current !== session) { return; }
    await withSyncLock(ownerScope, "storage", () => queueMutation(ownerScope, itemId, operation, baseVersion, payload));
    await refreshLocalSyncState();
    if (activeSession.current !== session) { return; }
    if (flushTimerRef.current) clearTimeout(flushTimerRef.current);
    flushTimerRef.current = setTimeout(() => void flushQueue(currentItems), 800);
  }, [flushQueue, ownerScope, refreshLocalSyncState, session]);

  const fetchUserData = useCallback(async (localState?: UserCloudState): Promise<UserCloudState | null> => {
    const [idbItems, pending] = await Promise.all([idbGetItems(ownerScope), idbGetMutations(ownerScope)]);
    const localItems = (localState?.items || []).map(toWorkspaceItem);
    if (activeSession.current !== session) { return null; }
    const baseItems = mergeLocalSnapshots(localItems, idbItems, pending);
    localCollision.current = !baseItems;
    if (!baseItems) {
      setSyncStatus("error");
      setErrorMessage("이 기기에 내용이 다른 캔버스가 같은 ID로 저장돼 있습니다. 두 사본을 확인해 주세요.");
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

  const syncBoard = useCallback(async (
    previous: WorkspaceItem, next: WorkspaceItem, onQueued: () => void, confirmedWrite?: () => Promise<WorkspaceItem>,
  ): Promise<BoardSyncResult> => {
    const changedAccount = "계정이 변경되었습니다. 현재 계정에서 문서를 다시 열어 주세요.";
    const id = next.id;
    const board = readBoard(next);
    if (ownerScope === "guest" || activeSession.current !== session || localCollision.current || id !== previous.id ||
        !board || !canMergeBoard(previous, next) || session.deleted.has(id)) {
      return { status: "rejected", error: "계정과 원래 캔버스의 연결 및 삭제 여부를 확인해 주세요." };
    }
    if (confirmedWrite) {
      assertBoardSize(board, next);
      const clean = await withSyncLock(ownerScope, "storage", async () => {
        const [items, mutations, conflicts] = await Promise.all([
          idbGetItems(ownerScope), idbGetMutations(ownerScope), idbGetConflicts(ownerScope),
        ]);
        const local = items.find(row => row.id === id);
        return !mutations.some(row => row.itemId === id) && !conflicts.some(row => row.itemId === id && !row.resolved) &&
          (!local || (local.version === previous.version && !hasItemChanged(local, previous)));
      });
      if (!clean || activeSession.current !== session || session.explicit.has(id) || session.deleted.has(id) || localCollision.current) {
        return { status: "rejected", error: "보드 동기화와 기기의 변경을 확인한 뒤 다시 저장해 주세요." };
      }
      session.explicit.set(id, { previous, next });
      try {
        const serverItem = await confirmedWrite();
        if (activeSession.current !== session || session.deleted.has(id)) { return { status: "rejected", error: changedAccount }; }
        if (serverItem.id !== id || serverItem.version !== previous.version + 1 || !canMergeBoard(previous, serverItem)) {
          return { status: "rejected", error: "서버의 저장 결과를 확인해 주세요." };
        }
        return { status: "applied", serverItem };
      } finally {
        if (session.explicit.get(id)?.next === next) { session.explicit.delete(id); }
      }
    }
    session.explicit.set(id, { previous, next });
    try {
      assertBoardSize(board, next);
      const pending = await withSyncLock(ownerScope, "storage", async () => {
        if (activeSession.current !== session) { throw new Error(changedAccount); }
        const [items, mutations, conflicts] = await Promise.all([
          idbGetItems(ownerScope), idbGetMutations(ownerScope), idbGetConflicts(ownerScope),
        ]);
        const local = items.find(row => row.id === id);
        const queued = mutations.filter(row => row.itemId === id).sort((a, b) => a.clientCreatedAt.localeCompare(b.clientCreatedAt));
        const conflict = conflicts.find(row => row.itemId === id && !row.resolved);
        if (activeSession.current !== session || session.deleted.has(id) || (local && !canMergeBoard(local, next))) {
          throw new Error("기기의 캔버스가 변경됐습니다. 최신본을 다시 확인해 주세요.");
        }
        if (local && local.version > previous.version) {
          if (!conflict && !queued.length && !hasItemChanged(local, next)) { return { accepted: local }; }
          throw new Error("기기의 캔버스가 변경됐습니다. 최신본을 다시 확인해 주세요.");
        }
        if (conflict) {
          if (conflict.serverItem.version !== previous.version || hasItemChanged(conflict.serverItem, previous) ||
              !local || hasItemChanged(local, conflict.localItem) || queued.length > 1) {
            throw new Error("다른 변경이 있습니다. 내 초안과 최신본을 비교해 주세요.");
          }
          const retry = await buildConflictResolutionMutation(ownerScope, id, "update", previous.version, next);
          await idbCommitConflictResolution(ownerScope, id, [next], retry);
          return retry;
        }
        if (queued.length && (!local || (hasItemChanged(local, previous) && hasItemChanged(local, next)))) {
          throw new Error("아직 전송되지 않은 수정이 있습니다. 저장한 내용을 먼저 확인해 주세요.");
        }
        return queueMutation(ownerScope, id, "update", previous.version, next);
      });
      if (activeSession.current !== session) { return { status: "rejected", error: changedAccount }; }
      if ("accepted" in pending) { return { status: "applied", serverItem: pending.accepted }; }
      onQueued();
      const result = await flushQueue([next], pending);
      if (activeSession.current !== session) { return { status: "rejected", error: changedAccount }; }
      const outcome = result.outcomes?.find(row => row.sent.mutationId === pending.mutationId);
      if (outcome?.newerPending || (outcome && "inputRevision" in pending && pending.inputRevision !== outcome.sent.inputRevision)) {
        return { status: "queued" };
      }
      const conflict = result.conflicts.find(row => row.itemId === id);
      if (conflict) { return { status: "conflict", serverItem: conflict.serverItem }; }
      if (result.rejectedCount) {
        return { status: "rejected", error: "서버가 변경을 수락하지 않았습니다. 기기 사본을 확인해 주세요." };
      }
      const serverItem = outcome?.reply.serverItem;
      if (serverItem && serverItem.version > previous.version && !hasItemChanged(next, serverItem) &&
          (outcome.reply.status === "applied" || outcome.reply.status === "duplicate")) {
        return { status: "applied", serverItem };
      }
      if (!outcome && !result.deferredCount) {
        const stored = (await idbGetItems(ownerScope)).find(row => row.id === id);
        const outstanding = (await idbGetMutations(ownerScope)).some(row => row.itemId === id);
        if (activeSession.current === session && !outstanding && stored && stored.version > previous.version &&
            canMergeBoard(stored, next) && !hasItemChanged(stored, next)) {
          return { status: "applied", serverItem: stored };
        }
      }
      return { status: "queued" };
    } catch (error) {
      return { status: "rejected", error: error instanceof Error ? error.message : "기기에 동기화 요청을 저장하지 못했습니다." };
    } finally {
      if (session.explicit.get(id)?.next === next) { session.explicit.delete(id); }
    }
  }, [ownerScope, flushQueue, session]);

  const acceptServerBoard = useCallback(async (item: WorkspaceItem, resolve = false): Promise<boolean> => {
    if (ownerScope === "guest" || activeSession.current !== session || localCollision.current || !readBoard(item)) { return false; }
    const accepted = await withSyncLock(ownerScope, "storage", async () => {
      const [items, pending, conflicts] = await Promise.all([
        idbGetItems(ownerScope), idbGetMutations(ownerScope), idbGetConflicts(ownerScope),
      ]);
      const local = items.find(row => row.id === item.id);
      const conflict = conflicts.find(row => row.itemId === item.id && !row.resolved);
      const queued = pending.filter(row => row.itemId === item.id);
      if (activeSession.current !== session || session.deleted.has(item.id) || session.explicit.has(item.id) ||
          (local && (!canMergeBoard(local, item) || local.version > item.version)) ||
          (conflict && (!resolve || conflict.serverItem.version > item.version ||
            !canMergeBoard(conflict.serverItem, item) || !local || hasItemChanged(local, conflict.localItem)))) {
        return false;
      }
      if (queued.length && !(resolve && conflict) && queued.some(row => !row.payload ||
          !canMergeBoard(row.payload as WorkspaceItem, item) || hasItemChanged(row.payload as WorkspaceItem, item))) {
        return false;
      }
      await idbCommitConflictResolution(ownerScope, item.id, [item]);
      return true;
    });
    if (accepted) { await refreshLocalSyncState(); }
    return accepted && activeSession.current === session;
  }, [ownerScope, refreshLocalSyncState, session]);

  const persistSnapshot = useCallback(async (data: UserCloudState | WorkspaceItem[]) => {
    const state: UserCloudState = Array.isArray(data)
      ? { items: data, widgets: [], rules: [], dismissedIds: [] }
      : data;
    if (activeSession.current !== session || localCollision.current) { return; }
    const previousItems = await idbGetItems(ownerScope);
    const previousMap = new Map(previousItems.map((item) => [item.id, item]));
    if (activeSession.current !== session) { return; }
    const nextMap = new Map<string, WorkspaceItem>();
    const blocked = new Set<string>();
    const incoming = applyReceived(state.items, session.received);
    const snapshot = new Map(state.items.map(row => [row.id, row]));
    for (const [id, { server }] of session.received) {
      const row = snapshot.get(id);
      if (server.deletedAt ? !row : row && toWorkspaceItem(row).version >= server.version) {
        session.received.delete(id);
      }
    }
    for (const item of incoming.map(toWorkspaceItem)) {
      const previous = previousMap.get(item.id);
      const duplicate = nextMap.get(item.id);
      if ((duplicate && (isWorkCanvasItem(item) || isWorkCanvasItem(duplicate))) ||
        (previous && !canMergeBoard(previous, item) && hasItemChanged(previous, item))) {
        setSyncStatus("error");
        setErrorMessage("캔버스 원본과 저장 대상을 확인해 주세요. 이전 보드는 유지했습니다.");
        return;
      }
      const received = session.received.get(item.id);
      if (received && item.version < received.server.version && (received.server.deletedAt || hasItemChanged(received.server, item))) {
        await idbSaveConflict(ownerScope, { itemId: item.id, localItem: item, serverItem: received.server,
          detectedAt: new Date().toISOString(), resolved: false });
        blocked.add(item.id);
        nextMap.set(item.id, item);
        session.received.delete(item.id);
        continue;
      }
      if (isWorkCanvasItem(item)) {
        const active = session.explicit.get(item.id);
        if (session.deleted.has(item.id) || (active && (!hasItemChanged(active.previous, item) || !hasItemChanged(active.next, item)))) {
          continue;
        }
        if (previous && (previous.version > item.version || !hasItemChanged(previous, item))) {
          nextMap.set(item.id, previous);
          continue;
        }
      } else if (previous && previous.version > item.version) {
        item.version = previous.version;
      }
      nextMap.set(item.id, item);
    }
    const restored: WorkspaceItem[] = [];
    for (const previous of previousItems) {
      if (nextMap.has(previous.id)) { continue; }
      if (isWorkCanvasItem(previous)) { nextMap.set(previous.id, previous); }
      else if (session.received.has(previous.id)) {
        nextMap.set(previous.id, previous);
        restored.push(previous);
      }
    }
    if (restored.length) {
      setSyncStatus("error");
      setErrorMessage("다른 기기에서 바뀐 자료를 다시 불러왔습니다. 내용을 확인한 뒤 삭제해 주세요.");
      applyRefresh?.(items => {
        const keys = new Set(items.map(item => item.id));
        return [...items, ...restored.filter(item => !keys.has(item.id))];
      });
    }
    const nextItems = Array.from(nextMap.values());
    if (ownerScope === "guest") {
      await idbReplaceItems(ownerScope, nextItems);
      return;
    }
    const pending = await idbGetMutations(ownerScope);
    const pendingIds = new Set(pending.map((mutation) => mutation.itemId));

    for (const item of nextItems) {
      if (blocked.has(item.id) || (isWorkCanvasItem(item) && !readBoard(item))) { continue; }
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
  }, [applyRefresh, flushQueue, ownerScope, refreshLocalSyncState, scheduleSettingsSave, session]);

  const syncUserData = useCallback(async (data: UserCloudState | WorkspaceItem[]) => {
    try {
      await withSyncLock(ownerScope, "storage", () => persistSnapshot(data));
    } catch (error) {
      if (activeSession.current !== session) { return; }
      setSyncStatus("error");
      setErrorMessage(error instanceof Error ? error.message : "변경을 동기화 대기열에 저장하지 못했습니다.");
    }
  }, [ownerScope, persistSnapshot, session]);

  const mergeOnSignIn = useCallback(async (guestItems: WorkspaceItem[]) => {
    const excluded = guestCanvasIds(guestItems);
    const transferable = guestItems.filter((item) => !excluded.has(item.id));
    const state = await fetchUserData({ items: transferable, widgets: [], rules: [], dismissedIds: [] });
    return (state?.items || transferable).map(toWorkspaceItem);
  }, [fetchUserData]);

  const retrySync = useCallback(async (items: WorkspaceItem[] = []) => {
    const local = items.length > 0 ? items : await idbGetItems(ownerScope);
    return pullChanges(local, true);
  }, [ownerScope, pullChanges]);

  const resolveConflict = useCallback(async (
    choice: "keep_local" | "keep_server" | "keep_both",
    conflict: SyncConflict
  ): Promise<WorkspaceItem[]> => {
    const plan = await withSyncLock(ownerScope, "storage", async () => {
      if (activeSession.current !== session || localCollision.current || session.explicit.has(conflict.itemId)) {
        throw new Error("현재 계정과 저장 중인 자료를 다시 확인해 주세요.");
      }
      const saved = (await idbGetConflicts(ownerScope)).find(row => row.itemId === conflict.itemId && !row.resolved);
      if (!saved || saved.detectedAt !== conflict.detectedAt || saved.serverItem.version !== conflict.serverItem.version) {
        throw new Error("충돌 상태가 바뀌었습니다. 최신본을 다시 비교해 주세요.");
      }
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
      if (conflict.serverItem.deletedAt && isWorkCanvasItem(conflict.localItem)) {
        session.deleted.add(conflict.itemId);
      }
      return plan;
    });
    await refreshLocalSyncState();
    await flushQueue(plan.items);
    return idbGetItems(ownerScope);
  }, [flushQueue, ownerScope, refreshLocalSyncState, session]);

  const dismissConflict = useCallback((itemId: string) => {
    setConflicts((previous) => previous.filter((conflict) => conflict.itemId !== itemId));
  }, []);

  useEffect(() => {
    const handleOnline = () => {
      setSyncStatus("syncing");
      needsPull.current = true;
      void retrySync();
    };
    const handleOffline = () => {
      session.watches.stop();
      needsPull.current = true;
      setSyncStatus("offline");
    };
    document.addEventListener("visibilitychange", session.watches.visibility);
    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    void Promise.all([
      idbGetMutations(ownerScope),
      idbGetConflicts(ownerScope),
    ]).then(([mutations, storedConflicts]) => {
      if (activeSession.current !== session) { return; }
      setPendingCount(mutations.length);
      setConflicts(storedConflicts.filter(conflict => !conflict.resolved && !session.explicit.has(conflict.itemId)));
    });
    return () => {
      document.removeEventListener("visibilitychange", session.watches.visibility);
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
      if (flushTimerRef.current) clearTimeout(flushTimerRef.current);
      if (settingsTimerRef.current) clearTimeout(settingsTimerRef.current);
    };
  }, [ownerScope, retrySync, session]);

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
    syncBoard,
    acceptServerBoard,
    retrySync,
    resolveConflict,
    dismissConflict,
  };
}
