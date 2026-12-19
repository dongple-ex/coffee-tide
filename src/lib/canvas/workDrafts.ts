import { withSyncLock } from "../sync/lock";
import type { CanvasDocument } from "./types";
import { snapshotDocument, validDocument } from "./workCanvas";
import { documentHash, type WorkTarget } from "./workEditor";

export interface WorkDraft extends WorkTarget {
  writerId: string;
  localSeq: number;
  baseVersion: number;
  documentHash: string;
  document: CanvasDocument;
  baseDocument?: CanvasDocument;
  savedAt: string;
  isNew: boolean;
}

export interface WorkArchive extends WorkTarget {
  document: CanvasDocument;
  documentHash: string;
  archivedAt: string;
}

type Filter = Pick<WorkTarget, "ownerScope"> & Partial<WorkTarget>;
type DraftInput = Omit<WorkDraft, "savedAt"> & { savedAt?: string };
const fields = ["ownerScope", "taskId", "boardItemId", "cardId", "documentId"] as const;
const drafts = "editor_drafts";
const cleared = "editor_cleared";
const reviews = "editor_reviews";
const archives = "editor_archives";
const sha256 = /^[a-f0-9]{64}$/;

function identifier(value: string): string {
  if (typeof value !== "string" || !value.trim()) { throw new Error("저장할 계정과 문서의 식별자를 확인해 주세요."); }
  return value;
}

function targetKey(target: WorkTarget) {
  return fields.map((field) => identifier(target[field]));
}

function targetData(target: WorkTarget): WorkTarget {
  const [ownerScope, taskId, boardItemId, cardId, documentId] = targetKey(target);
  return { ownerScope, taskId, boardItemId, cardId, documentId };
}

function validateDocument(target: WorkTarget, doc: CanvasDocument) {
  if (!validDocument(doc) || doc.id !== target.documentId) {
    throw new Error("문서가 편집 대상과 일치하지 않습니다.");
  }
}

function openEditorData(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("이 브라우저에서 기기 저장소에 접근할 수 없습니다."));
      return;
    }
    const open = indexedDB.open("coffeeTide_work_editor", 1);
    open.onupgradeneeded = () => {
      for (const name of [drafts, cleared]) {
        open.result.createObjectStore(name, { keyPath: [...fields, "writerId"] });
      }
      open.result.createObjectStore(reviews, { keyPath: [...fields] });
      open.result.createObjectStore(archives, { keyPath: [...fields, "documentHash"] });
    };
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
}

function read<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function transaction<T>(
  stores: string[], mode: IDBTransactionMode, work: (tx: IDBTransaction) => Promise<T>
): Promise<T> {
  const db = await openEditorData();
  try {
    const tx = db.transaction(stores, mode);
    const committed = new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error ?? new Error("기기 저장 중 작업이 중단되었습니다."));
    });
    const [result] = await Promise.all([work(tx).catch((error) => {
      if (!tx.error) { tx.abort(); }
      throw error;
    }), committed]);
    return result;
  } finally {
    db.close();
  }
}

async function storeAndCheck<T>(store: IDBObjectStore, value: T): Promise<T> {
  const key = await read(store.put(value));
  const saved = await read(store.get(key));
  if (JSON.stringify(saved) !== JSON.stringify(value)) {
    throw new Error("기기에 기록한 문서가 원본과 다릅니다. 다시 저장해 주세요.");
  }
  return saved;
}

function prefixRange(prefix: string[]) {
  return IDBKeyRange.bound(prefix, [...prefix, []], false, true);
}

async function list<T extends WorkTarget>(store: string, filter: Filter): Promise<T[]> {
  const prefix = [identifier(filter.ownerScope)];
  for (const field of fields.slice(1)) {
    if (filter[field] === undefined) { break; }
    prefix.push(identifier(filter[field]));
  }
  return transaction([store], "readonly", async (tx) => {
    const rows: T[] = await read(tx.objectStore(store).getAll(prefixRange(prefix)));
    return rows.filter((row) => fields.every((field) => filter[field] === undefined || row[field] === filter[field]));
  });
}

export async function saveWorkDraft(input: DraftInput): Promise<WorkDraft> {
  const target = targetData(input);
  const writerId = identifier(input.writerId);
  if (!Number.isSafeInteger(input.localSeq) || input.localSeq < 1 ||
      !Number.isSafeInteger(input.baseVersion) || input.baseVersion < (input.isNew ? 0 : 1) ||
      (!sha256.test(input.documentHash) && !(input.isNew && input.documentHash === ""))) {
    throw new Error("초안의 편집 순번과 기준 버전을 확인해 주세요.");
  }
  validateDocument(target, input.document);
  if (input.baseDocument) { validateDocument(target, input.baseDocument); }
  const next: WorkDraft = {
    ...target, writerId, localSeq: input.localSeq, baseVersion: input.baseVersion,
    documentHash: input.documentHash, document: snapshotDocument(input.document),
    ...(input.baseDocument ? { baseDocument: snapshotDocument(input.baseDocument) } : {}),
    savedAt: new Date().toISOString(), isNew: input.isNew,
  };
  return withSyncLock(next.ownerScope, "editor", async () => {
    if (next.baseDocument && await documentHash(next.baseDocument) !== next.documentHash) {
      throw new Error("초안의 기준 원문과 지문이 다릅니다. 다시 확인해 주세요.");
    }
    return writeDraft(next);
  });
}

function writeDraft(next: WorkDraft): Promise<WorkDraft> {
  const key = [...targetKey(next), next.writerId];
  return transaction([drafts, cleared], "readwrite", async (tx) => {
    const store = tx.objectStore(drafts);
    const current: WorkDraft | undefined = await read(store.get(key));
    const receipt = await read(tx.objectStore(cleared).get(key));
    if ((receipt && receipt.localSeq >= next.localSeq) || (current && current.localSeq > next.localSeq)) {
      throw new Error("이 순번의 초안은 이미 정리되었거나 더 최근에 작성한 초안이 있습니다.");
    }
    if (current && current.localSeq === next.localSeq) {
      if (JSON.stringify({ ...current, savedAt: next.savedAt }) !== JSON.stringify(next)) {
        throw new Error("같은 순번에 내용이 다른 초안이 있습니다. 두 문서를 비교해 주세요.");
      }
      return current;
    }
    return storeAndCheck(store, next);
  });
}

export async function listWorkDrafts(filter: Filter): Promise<WorkDraft[]> {
  const rows = await list<WorkDraft>(drafts, filter);
  for (const row of rows) {
    validateDocument(row, row.document);
    if (row.baseDocument && (row.baseDocument.id !== row.documentId || await documentHash(row.baseDocument) !== row.documentHash)) {
      throw new Error("기기 초안의 기준 원문을 확인하지 못했습니다. 저장본을 보존했습니다.");
    }
  }
  return rows.sort((a, b) => b.savedAt.localeCompare(a.savedAt) || b.localSeq - a.localSeq);
}

export async function clearWorkDraft(
  target: WorkTarget, writerId: string, throughSeq: number, accepted?: { document: CanvasDocument; version: number },
): Promise<void> {
  const key = [...targetKey(target), identifier(writerId)];
  if (!Number.isSafeInteger(throughSeq) || throughSeq < 0) {
    throw new Error("정리할 초안의 순번을 확인해 주세요.");
  }
  if (accepted) {
    validateDocument(target, accepted.document);
    if (!Number.isSafeInteger(accepted.version) || accepted.version < 1) { throw new Error("확인한 원문의 버전이 없습니다."); }
  }
  const base = accepted && {
    baseDocument: snapshotDocument(accepted.document), documentHash: await documentHash(accepted.document),
    baseVersion: accepted.version, isNew: false,
  };
  const receipt = { ...targetData(target), writerId, localSeq: throughSeq };
  await withSyncLock(receipt.ownerScope, "editor", () => transaction([drafts, cleared], "readwrite", async (tx) => {
    const store = tx.objectStore(drafts);
    const receipts = tx.objectStore(cleared);
    const prior = await read(receipts.get(key));
    if (prior && prior.localSeq >= throughSeq) { return; }
    const current: WorkDraft | undefined = await read(store.get(key));
    if (current && current.localSeq <= throughSeq) { await read(store.delete(key)); }
    else if (current && base && current.baseVersion <= base.baseVersion) {
      await storeAndCheck(store, { ...current, ...base });
    }
    await storeAndCheck(receipts, receipt);
  }));
}

export async function setWorkReviewed(target: WorkTarget, hash: string, reviewed = true): Promise<void> {
  const key = targetKey(target);
  if (!sha256.test(hash)) { throw new Error("검토한 문서의 기준 지문을 확인해 주세요."); }
  const review = { ...targetData(target), documentHash: hash };
  await withSyncLock(review.ownerScope, "editor", () => transaction([reviews], "readwrite", async (tx) => {
    const store = tx.objectStore(reviews);
    if (reviewed) {
      await storeAndCheck(store, review);
    } else if ((await read(store.get(key)))?.documentHash === hash) {
      await read(store.delete(key));
    }
  }));
}

export async function isWorkReviewed(target: WorkTarget, hash: string): Promise<boolean> {
  const key = targetKey(target);
  return transaction([reviews], "readonly", async (tx) =>
    sha256.test(hash) && (await read(tx.objectStore(reviews).get(key)))?.documentHash === hash);
}

export async function archiveWorkDocument(target: WorkTarget, document: CanvasDocument): Promise<WorkArchive> {
  validateDocument(target, document);
  const scope = targetData(target);
  const snapshot = snapshotDocument(document);
  return withSyncLock(scope.ownerScope, "editor", () => writeArchive(scope, snapshot));
}

async function writeArchive(target: WorkTarget, snapshot: CanvasDocument): Promise<WorkArchive> {
  const entry: WorkArchive = {
    ...target, document: snapshot, documentHash: await documentHash(snapshot),
    archivedAt: new Date().toISOString(),
  };
  const saved = await transaction([archives], "readwrite", async (tx) => {
    const store = tx.objectStore(archives);
    const current: WorkArchive | undefined = await read(store.get([...targetKey(entry), entry.documentHash]));
    return current ?? storeAndCheck(store, entry);
  });
  validateDocument(saved, saved.document);
  if (await documentHash(saved.document) !== entry.documentHash) {
    throw new Error("기기 보관본을 확인하지 못했습니다. 원래 카드와 문서를 유지해 주세요.");
  }
  return saved;
}

export async function listWorkArchives(filter: Filter): Promise<WorkArchive[]> {
  const rows = await list<WorkArchive>(archives, filter);
  for (const row of rows) {
    validateDocument(row, row.document);
    if (await documentHash(row.document) !== row.documentHash) {
      throw new Error("기기 보관본의 원문이 저장한 지문과 일치하지 않습니다.");
    }
  }
  return rows.sort((a, b) => b.archivedAt.localeCompare(a.archivedAt));
}

export async function purgeWorkData(ownerScope: string, taskId?: string): Promise<void> {
  const prefix = [identifier(ownerScope)];
  if (taskId !== undefined) { prefix.push(identifier(taskId)); }
  const stores = [drafts, cleared, reviews, archives];
  await withSyncLock(ownerScope, "editor", () => transaction(stores, "readwrite", async (tx) => {
    await Promise.all(stores.map((name) => read(tx.objectStore(name).delete(prefixRange(prefix)))));
  }));
}
