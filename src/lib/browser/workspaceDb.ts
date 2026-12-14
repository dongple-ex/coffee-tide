import type { WorkspaceItem } from "../data/contracts";
import type { SyncConflict, SyncMutation } from "../sync/contracts";
import { guestCanvasIds } from "../sync/merge";
import { withSyncLock } from "../sync/lock";

const DB_NAME_PREFIX = "coffeeTide_workspace_db";
const DB_VERSION = 1;
const TRANSFER_STORES = ["items", "mutations", "conflicts"] as const;

interface LegacyRecords {
  items: WorkspaceItem[];
  mutations: SyncMutation[];
  conflicts: SyncConflict[];
}

const dbPromises = new Map<string, Promise<IDBDatabase>>();
const legacyClaimPromises = new Map<string, Promise<void>>();
const removedWorkspaces = new Set<string>();

export function workspaceDbName(ownerScope: string): string {
  const normalized = ownerScope.trim().replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 80);
  return !normalized || normalized === "guest"
    ? DB_NAME_PREFIX
    : `${DB_NAME_PREFIX}_${normalized}`;
}

function openIndexedDb(dbName: string): Promise<IDBDatabase> {
  if (typeof window === "undefined" || !window.indexedDB) {
    return Promise.reject(new Error("IndexedDB is not available in this environment"));
  }

  if (removedWorkspaces.has(dbName)) {
    return Promise.reject(new Error("삭제된 계정의 기기 저장소입니다. 현재 계정을 다시 확인해 주세요."));
  }
  const existingPromise = dbPromises.get(dbName);
  if (existingPromise) return existingPromise;

  const dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(dbName, DB_VERSION);

    request.onupgradeneeded = (event) => {
      const db = (event.target as IDBOpenDBRequest).result;

      if (!db.objectStoreNames.contains("items")) {
        db.createObjectStore("items", { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains("mutations")) {
        db.createObjectStore("mutations", { keyPath: "mutationId" });
      }
      if (!db.objectStoreNames.contains("conflicts")) {
        db.createObjectStore("conflicts", { keyPath: "itemId" });
      }
      if (!db.objectStoreNames.contains("sync_meta")) {
        db.createObjectStore("sync_meta", { keyPath: "name" });
      }
      if (!db.objectStoreNames.contains("local_assets")) {
        db.createObjectStore("local_assets", { keyPath: "assetId" });
      }
    };

    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = event => {
        if (event.newVersion === null) { removedWorkspaces.add(dbName); }
        db.close();
        dbPromises.delete(dbName);
        legacyClaimPromises.delete(dbName);
      };
      resolve(db);
    };

    request.onerror = () => {
      dbPromises.delete(dbName);
      reject(request.error);
    };
  });

  dbPromises.set(dbName, dbPromise);
  return dbPromise;
}

async function readLegacyRecords(db: IDBDatabase): Promise<LegacyRecords> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction([...TRANSFER_STORES], "readonly");
    const items = tx.objectStore("items").getAll();
    const mutations = tx.objectStore("mutations").getAll();
    const conflicts = tx.objectStore("conflicts").getAll();
    tx.oncomplete = () => resolve({ items: items.result, mutations: mutations.result, conflicts: conflicts.result });
    tx.onabort = () => reject(tx.error ?? new Error("기존 로컬 작업 읽기가 중단되었습니다."));
  });
}

async function claimLegacyWorkspace(targetDbName: string): Promise<void> {
  const sourceDb = await openIndexedDb(DB_NAME_PREFIX);
  const records = await readLegacyRecords(sourceDb);
  if (!TRANSFER_STORES.some((name) => records[name].length > 0)) { return; }

  const targetDb = await openIndexedDb(targetDbName);
  const account = await readLegacyRecords(targetDb);
  const excluded = guestCanvasIds([
    ...records.items,
    ...records.mutations.map((entry) => ({ ...entry.payload, id: entry.itemId })),
    ...records.conflicts.flatMap((entry) => [entry.localItem, entry.serverItem]),
  ]);
  for (const item of account.items) { excluded.add(item.id); }
  for (const entry of [...account.mutations, ...account.conflicts]) { excluded.add(entry.itemId); }
  const pendingKeys = new Set(account.mutations.map((entry) => entry.mutationId));
  for (const entry of records.mutations) {
    if (pendingKeys.has(entry.mutationId) || entry.itemId.startsWith("work-canvas:")) { excluded.add(entry.itemId); }
  }
  const transfer = {
    items: records.items.filter((item) => !excluded.has(item.id)),
    mutations: records.mutations.filter((entry) => !excluded.has(entry.itemId)),
    conflicts: records.conflicts.filter((entry) => !excluded.has(entry.itemId)),
  };
  if (!TRANSFER_STORES.some((name) => transfer[name].length > 0)) { return; }

  await new Promise<void>((resolve, reject) => {
    const tx = targetDb.transaction([...TRANSFER_STORES], "readwrite");
    for (const name of TRANSFER_STORES) {
      const store = tx.objectStore(name);
      for (const record of transfer[name]) { store.add(record); }
    }
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error("기존 로컬 작업 이전이 중단되었습니다."));
  });

  await new Promise<void>((resolve, reject) => {
    const tx = sourceDb.transaction([...TRANSFER_STORES], "readwrite");
    for (const name of TRANSFER_STORES) {
      const store = tx.objectStore(name);
      for (const record of transfer[name]) {
        const key = "mutationId" in record ? record.mutationId : "itemId" in record ? record.itemId : record.id;
        const current = store.get(key);
        current.onsuccess = () => {
          if (JSON.stringify(current.result) === JSON.stringify(record)) { store.delete(key); }
        };
      }
    }
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error("이전한 로컬 작업 정리가 중단되었습니다."));
  });
}

export async function getIndexedDb(ownerScope: string): Promise<IDBDatabase> {
  const dbName = workspaceDbName(ownerScope);
  if (dbName === DB_NAME_PREFIX || removedWorkspaces.has(dbName)) { return openIndexedDb(dbName); }

  let claimPromise = legacyClaimPromises.get(dbName);
  if (!claimPromise) {
    claimPromise = claimLegacyWorkspace(dbName).catch((error) => {
      legacyClaimPromises.delete(dbName);
      throw error;
    });
    legacyClaimPromises.set(dbName, claimPromise);
  }
  await claimPromise;
  return openIndexedDb(dbName);
}

export async function purgeWorkspaceDb(ownerScope: string): Promise<void> {
  const name = workspaceDbName(ownerScope);
  if (name === DB_NAME_PREFIX || name !== DB_NAME_PREFIX + "_" + ownerScope) {
    throw new Error("삭제할 계정의 저장소를 확인해 주세요.");
  }
  return withSyncLock(ownerScope, "storage", async () => {
    await legacyClaimPromises.get(name);
    const db = await dbPromises.get(name);
    db?.close();
    dbPromises.delete(name);
    legacyClaimPromises.delete(name);
    return new Promise<void>((resolve, reject) => {
      const request = indexedDB.deleteDatabase(name);
      request.onsuccess = () => {
        removedWorkspaces.add(name);
        resolve();
      };
      request.onerror = () => reject(request.error ?? new Error("계정의 기기 저장소를 삭제하지 못했습니다."));
      request.onblocked = () => reject(new Error("다른 탭에서 기기 저장소를 사용 중입니다. 해당 탭을 닫고 다시 시도해 주세요."));
    });
  });
}

export async function idbGetItems(ownerScope: string): Promise<WorkspaceItem[]> {
  try {
    const db = await getIndexedDb(ownerScope);
    return new Promise((resolve, reject) => {
      const tx = db.transaction("items", "readonly");
      const store = tx.objectStore("items");
      const req = store.getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return [];
  }
}

export async function idbSaveItems(ownerScope: string, items: WorkspaceItem[]): Promise<void> {
  try {
    const db = await getIndexedDb(ownerScope);
    return new Promise((resolve, reject) => {
      const tx = db.transaction("items", "readwrite");
      const store = tx.objectStore("items");
      for (const item of items) {
        store.put(item);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // IndexedDB 불가 환경 조용히 처리
  }
}

/**
 * 전달된 목록을 IndexedDB의 현재 업무 스냅샷으로 교체합니다.
 * 서버 tombstone이나 로컬 삭제가 재실행 후 부활하지 않도록 기존 키를 먼저 비웁니다.
 */
export async function idbReplaceItems(ownerScope: string, items: WorkspaceItem[]): Promise<void> {
  try {
    const db = await getIndexedDb(ownerScope);
    return new Promise((resolve, reject) => {
      const tx = db.transaction("items", "readwrite");
      const store = tx.objectStore("items");
      store.clear();
      for (const item of items) {
        store.put(item);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // IndexedDB 불가 환경에서는 localStorage 정본을 유지합니다.
  }
}

export async function idbDeleteItems(ownerScope: string, itemIds: string[]): Promise<void> {
  if (itemIds.length === 0) return;
  try {
    const db = await getIndexedDb(ownerScope);
    return new Promise((resolve, reject) => {
      const tx = db.transaction("items", "readwrite");
      const store = tx.objectStore("items");
      for (const id of itemIds) {
        store.delete(id);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // IndexedDB 불가 환경에서는 localStorage 정본을 유지합니다.
  }
}

export async function idbGetMutations(ownerScope: string): Promise<SyncMutation[]> {
  try {
    const db = await getIndexedDb(ownerScope);
    return new Promise((resolve, reject) => {
      const tx = db.transaction("mutations", "readonly");
      const store = tx.objectStore("mutations");
      const req = store.getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return [];
  }
}

export async function idbSaveMutation(
  ownerScope: string,
  mutation: SyncMutation,
  snapshot?: WorkspaceItem,
  remove: string[] = [],
): Promise<void> {
  const db = await getIndexedDb(ownerScope);
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction(snapshot ? ["mutations", "items"] : ["mutations"], "readwrite");
    const store = tx.objectStore("mutations");
    for (const key of remove) { store.delete(key); }
    store.put(mutation);
    if (snapshot) { tx.objectStore("items").put(snapshot); }
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error("변경을 이 기기의 동기화 대기열에 저장하지 못했습니다."));
  });
}

export async function idbRemoveMutations(ownerScope: string, mutationIds: string[]): Promise<void> {
  try {
    const db = await getIndexedDb(ownerScope);
    return new Promise((resolve, reject) => {
      const tx = db.transaction("mutations", "readwrite");
      const store = tx.objectStore("mutations");
      for (const id of mutationIds) {
        store.delete(id);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // ignore
  }
}

export async function idbGetConflicts(ownerScope: string): Promise<SyncConflict[]> {
  try {
    const db = await getIndexedDb(ownerScope);
    return new Promise((resolve, reject) => {
      const tx = db.transaction("conflicts", "readonly");
      const store = tx.objectStore("conflicts");
      const req = store.getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return [];
  }
}

export async function idbSaveConflict(ownerScope: string, conflict: SyncConflict): Promise<void> {
  try {
    const db = await getIndexedDb(ownerScope);
    return new Promise((resolve, reject) => {
      const tx = db.transaction("conflicts", "readwrite");
      const store = tx.objectStore("conflicts");
      store.put(conflict);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // ignore
  }
}

export async function idbRemoveConflict(ownerScope: string, itemId: string): Promise<void> {
  try {
    const db = await getIndexedDb(ownerScope);
    return new Promise((resolve, reject) => {
      const tx = db.transaction("conflicts", "readwrite");
      const store = tx.objectStore("conflicts");
      store.delete(itemId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // ignore
  }
}

export async function idbGetMeta(ownerScope: string, name: string): Promise<string | null> {
  try {
    const db = await getIndexedDb(ownerScope);
    return new Promise((resolve) => {
      const tx = db.transaction("sync_meta", "readonly");
      const store = tx.objectStore("sync_meta");
      const req = store.get(name);
      req.onsuccess = () => resolve(req.result ? req.result.value : null);
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
}

export async function idbSetMeta(ownerScope: string, name: string, value: string): Promise<void> {
  try {
    const db = await getIndexedDb(ownerScope);
    return new Promise((resolve) => {
      const tx = db.transaction("sync_meta", "readwrite");
      const store = tx.objectStore("sync_meta");
      store.put({ name, value });
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    // ignore
  }
}

/**
 * 충돌 선택 결과, 새 mutation, 기존 충돌 제거를 하나의 IndexedDB 트랜잭션으로 확정합니다.
 * 이 함수는 실패를 숨기지 않아 UI가 성공으로 오인하지 않도록 합니다.
 */
export async function idbCommitConflictResolution(
  ownerScope: string,
  itemId: string,
  items: WorkspaceItem[],
  mutation?: SyncMutation
): Promise<void> {
  const db = await getIndexedDb(ownerScope);
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(["items", "mutations", "conflicts"], "readwrite");
    const itemStore = tx.objectStore("items");
    const mutationStore = tx.objectStore("mutations");

    const original = items.find(item => item.id === itemId);
    if (original) { itemStore.put(original); } else { itemStore.delete(itemId); }
    if (mutation && mutation.itemId !== itemId) {
      const copy = items.find(item => item.id === mutation.itemId);
      if (copy) { itemStore.add(copy); }
    }
    tx.objectStore("conflicts").delete(itemId);

    const cursorRequest = mutationStore.openCursor();
    cursorRequest.onsuccess = () => {
      const cursor = cursorRequest.result;
      if (cursor) {
        const queued = cursor.value as SyncMutation;
        if (queued.itemId === itemId) cursor.delete();
        cursor.continue();
        return;
      }
      if (mutation) mutationStore.put(mutation);
    };

    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("충돌 해결 내용을 저장하지 못했습니다."));
    tx.onabort = () => reject(tx.error ?? new Error("충돌 해결 저장이 중단되었습니다."));
  });
}
