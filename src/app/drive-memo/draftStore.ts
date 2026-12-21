export type DraftScope = { owner: string; kind: "memo" | "profile" };
type DraftRef = { id: string; updatedAt: number };
export type DraftEntry = DraftRef & { draft: string; version: string | null; recovered?: DraftRef[] };

type Device = { scope: string; id: ""; generation: string; key: CryptoKey };
type Encrypted = { scope: string; id: string; updatedAt: number; iv: Uint8Array<ArrayBuffer>; data: ArrayBuffer };

const STORE = "drafts";
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
const pending = new Map<string, Promise<void>>();

function scopeKey({ owner, kind }: DraftScope) {
  if (!owner || typeof owner !== "string" || (kind !== "memo" && kind !== "profile")) {
    throw new Error("초안 소유자와 종류를 확인할 수 없습니다.");
  }
  return JSON.stringify([owner, kind]);
}

function checkedId(id: string) {
  if (!id || typeof id !== "string") {
    throw new Error("초안 식별자를 확인할 수 없습니다.");
  }
  return id;
}

function allRecords(scope: string) {
  return IDBKeyRange.bound([scope], [scope, []], false, true);
}

function open() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open("coffeeTide_drive_drafts", 1);
    let blocked = false;
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: ["scope", "id"] });
    req.onblocked = () => {
      blocked = true;
      reject(new Error("다른 창의 초안 저장소를 닫은 뒤 다시 시도해 주세요."));
    };
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      if (blocked) { req.result.close(); }
      else { resolve(req.result); }
    };
  });
}

function request<T>(req: IDBRequest<T>) {
  return new Promise<T>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function transaction<T>(mode: "readonly" | "readwrite", work: (store: IDBObjectStore) => Promise<T>) {
  const db = await open();
  try {
    const tx = db.transaction(STORE, mode, { durability: mode === "readwrite" ? "strict" : "default" });
    const done = new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error ?? new Error("기기 초안 저장소 작업이 중단되었습니다."));
    });
    const [result] = await Promise.all([work(tx.objectStore(STORE)), done]);
    return result;
  } finally {
    db.close();
  }
}

function device(scope: string): Promise<Device | undefined> {
  return transaction("readonly", store => request(store.get([scope, ""])));
}

async function encryptionKey(device: Device, secret: string) {
  if (typeof secret !== "string" || secret.length < 32) {
    throw new Error("초안을 보호할 본인 확인 정보가 없습니다.");
  }
  return crypto.subtle.deriveKey({
    name: "HKDF", hash: "SHA-256", salt: encoder.encode(secret),
    info: encoder.encode(JSON.stringify(["CoffeeTide/drive-draft/v1", device.scope, device.generation])),
  }, device.key, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

function cipher({ scope, id, updatedAt, iv }: Omit<Encrypted, "data">) {
  return { name: "AES-GCM", iv, additionalData: encoder.encode(JSON.stringify([scope, id, updatedAt])) };
}

export async function draftEnabled(scope: DraftScope): Promise<boolean> {
  return !!await device(scopeKey(scope));
}

export async function enableDrafts(scope: DraftScope): Promise<void> {
  const name = scopeKey(scope);
  const key = await crypto.subtle.importKey("raw", crypto.getRandomValues(new Uint8Array(32)), "HKDF", false, ["deriveKey"]);
  const record: Device = { scope: name, id: "", generation: crypto.randomUUID(), key };
  await transaction("readwrite", async store => {
    if (!await request(store.get([name, ""]))) {
      await request(store.add(record));
    }
  });
}

export async function disableDrafts(scope: DraftScope): Promise<void> {
  const name = scopeKey(scope);
  await transaction("readwrite", store => request(store.delete(allRecords(name))));
}

async function ordered(name: string, id: string, work: (original: Device | undefined) => Promise<void>) {
  const slot = JSON.stringify([name, id]);
  const task = Promise.allSettled([device(name), pending.get(slot)]).then(([snapshot]) => {
    if (snapshot.status === "rejected") { throw snapshot.reason; }
    return work(snapshot.value);
  });
  pending.set(slot, task);
  try {
    await task;
  } finally {
    if (pending.get(slot) === task) { pending.delete(slot); }
  }
}

export async function saveDraft(scope: DraftScope, secret: string, entry: DraftEntry): Promise<void> {
  const name = scopeKey(scope);
  const { id, draft, version, updatedAt } = entry;
  checkedId(id);
  if (typeof draft !== "string" || (version !== null && typeof version !== "string") || !Number.isSafeInteger(updatedAt)) {
    throw new Error("기기 초안의 형식을 확인할 수 없습니다.");
  }
  await ordered(name, id, async original => {
    if (!original) { throw new Error("이 기기의 초안 보관이 꺼져 있습니다."); }
    const key = await encryptionKey(original, secret);
    const row = { scope: name, id, updatedAt, iv: crypto.getRandomValues(new Uint8Array(12)) };
    const payload = JSON.stringify({ draft, version, recovered: entry.recovered });
    const data = await crypto.subtle.encrypt(cipher(row), key, encoder.encode(payload));
    await transaction("readwrite", async store => {
      const [current, existing] = await Promise.all([
        request(store.get([name, ""])), request(store.get([name, id])),
      ]);
      if (current?.generation !== original.generation) {
        throw new Error("기기의 초안 보관 설정이 변경되었습니다.");
      }
      if (existing && existing.updatedAt > updatedAt) {
        throw new Error("더 최근에 기록한 초안이 있습니다.");
      }
      await request(store.put({ ...row, data } satisfies Encrypted));
    });
  });
}

export async function listDrafts(scope: DraftScope, secret: string): Promise<DraftEntry[]> {
  const name = scopeKey(scope);
  const [original, ...records] = await transaction("readonly", store => request(store.getAll(allRecords(name))));
  if (!original) { return []; }
  if (original.id !== "" || original.scope !== name) { throw new Error("초안 보호 정보를 찾을 수 없습니다."); }
  const key = await encryptionKey(original, secret);
  const entries: DraftEntry[] = [];
  for (const row of records as Encrypted[]) {
    const data = await crypto.subtle.decrypt(cipher(row), key, row.data);
    const { draft, version, recovered } = JSON.parse(decoder.decode(data));
    if (row.scope !== name || typeof draft !== "string" || (version !== null && typeof version !== "string") ||
        (recovered !== undefined && (!Array.isArray(recovered) || !recovered.every(source =>
          typeof source?.id === "string" && source.id && Number.isSafeInteger(source.updatedAt))))) {
      throw new Error("기기 초안을 확인할 수 없습니다.");
    }
    entries.push({ id: row.id, updatedAt: row.updatedAt, draft, version, recovered });
  }
  if ((await device(name))?.generation !== original.generation) {
    throw new Error("기기의 초안 보관 설정이 변경되었습니다.");
  }
  return entries.sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function clearDraft(scope: DraftScope, id: string, expectedUpdatedAt?: number): Promise<void> {
  const name = scopeKey(scope);
  await ordered(name, checkedId(id), async original => {
    if (!original) { return; }
    await transaction("readwrite", async store => {
      const [current, row] = await Promise.all([
        request(store.get([name, ""])), request(store.get([name, id])),
      ]);
      if (row && current?.generation === original.generation &&
          (expectedUpdatedAt === undefined || row.updatedAt === expectedUpdatedAt)) {
        await request(store.delete([name, id]));
      }
    });
  });
}
