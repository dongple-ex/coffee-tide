import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  clearDraft, disableDrafts, draftEnabled, enableDrafts, listDrafts, saveDraft, type DraftEntry, type DraftScope,
} from "./draftStore";

type Row = { scope: string; id: string; key?: CryptoKey; data?: ArrayBuffer; iv?: Uint8Array; updatedAt?: number };
type TestRequest = { result?: unknown; onsuccess?: () => void };

function fixture() {
  const rows = new Map<string, Row>();
  const name = ({ scope, id }: Row) => JSON.stringify([scope, id]);
  const writes = { abort: false };
  function ok(result?: unknown) {
    const req: TestRequest = { result: structuredClone(result) };
    queueMicrotask(() => req.onsuccess?.());
    return req;
  }
  function transaction(_name: string, mode: string, options: IDBTransactionOptions) {
    const tx = {
      oncomplete: vi.fn(), onabort: vi.fn(), error: new Error("저장 중단"),
      objectStore: () => ({
        get: (key: string[]) => ok(rows.get(JSON.stringify(key))),
        getAll: (scope: string) => ok([...rows.values()].filter(r => r.scope === scope).sort((a, b) => a.id.localeCompare(b.id))),
        add: (row: Row) => { rows.set(name(row), structuredClone(row)); return ok(); },
        put: (row: Row) => {
          if (!writes.abort) { rows.set(name(row), structuredClone(row)); }
          return ok();
        },
        delete: (range: string[] | string) => {
          if (Array.isArray(range)) {
            rows.delete(JSON.stringify(range));
          } else {
            for (const [key, row] of rows) {
              if (row.scope === range) { rows.delete(key); }
            }
          }
          return ok();
        },
      }),
    };
    if (mode === "readwrite") { expect(options.durability).toBe("strict"); }
    setImmediate(() => mode === "readwrite" && writes.abort ? tx.onabort() : tx.oncomplete());
    return tx;
  }
  vi.stubGlobal("indexedDB", {
    open() {
      const req = { result: { transaction, close: vi.fn() }, onsuccess: vi.fn() };
      queueMicrotask(() => req.onsuccess());
      return req;
    },
  });
  vi.stubGlobal("IDBKeyRange", {
    bound: (lower: string[], upper: [string, []]) => {
      expect(upper).toEqual([lower[0], []]);
      return lower[0];
    },
  });
  const scope: DraftScope = { kind: "memo", owner: randomUUID() };
  const secret = randomUUID();
  const entry: DraftEntry = { id: randomUUID(), draft: "보존할 합성 초안\r\n☕", version: randomUUID(), updatedAt: Date.now() };
  return { rows, writes, scope, secret, entry };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("기기별 암호화 초안", () => {
  it("별도 동의 전에는 기록을 남기지 않고 동의 후에는 비추출 키와 암호문만 보관한다", async () => {
    const { scope, entry, rows, secret } = fixture();
    expect(await draftEnabled(scope)).toBe(false);
    await expect(saveDraft(scope, secret, entry)).rejects.toThrow();
    expect(rows.size).toBe(0);
    await enableDrafts(scope);
    await saveDraft(scope, secret, { ...entry, ticket: randomUUID() } as DraftEntry);
    const records = [...rows.values()];
    const device = records.find(row => row.key)!;
    expect(device.key?.extractable).toBe(false);
    await expect(crypto.subtle.exportKey("raw", device.key!)).rejects.toThrow();
    const persisted = JSON.stringify(records);
    for (const value of [secret, entry.version!, entry.draft, "ticket", "draft"]) {
      expect(persisted.includes(value)).toBe(false);
    }
    await enableDrafts(scope);
    expect(await listDrafts(scope, secret)).toEqual([entry]);
    await expect(listDrafts(scope, randomUUID())).rejects.toThrow();
    await expect(saveDraft(scope, "", entry)).rejects.toThrow();
    expect(await listDrafts(scope, secret)).toEqual([entry]);
  });

  it.each(["id", "updatedAt", "data", "iv"] as const)("초안의 %s 변조 시 복호화를 거부한다", async field => {
    const { scope, secret, entry, rows } = fixture();
    await enableDrafts(scope);
    await saveDraft(scope, secret, entry);
    const row = [...rows.values()].find(value => value.id === entry.id)!;
    if (field === "data") { new Uint8Array(row.data!)[0] ^= 1; }
    else if (field === "iv") { row.iv![0] ^= 1; }
    else if (field === "id") { row.id = randomUUID(); }
    else { row.updatedAt = entry.updatedAt + 1; }
    await expect(listDrafts(scope, secret)).rejects.toThrow();
  });

  it("한 계정의 메모 복구를 꺼도 프로필과 다른 계정의 초안은 남는다", async () => {
    const { scope, secret, entry, rows } = fixture();
    const profile: DraftScope = { ...scope, kind: "profile" };
    const other = { ...scope, owner: randomUUID() };
    for (const target of [scope, profile, other]) {
      await enableDrafts(target);
      await saveDraft(target, secret, entry);
    }
    expect(rows.size).toBe(6);
    const old = [...rows.values()].find(row => row.id === entry.id)!;
    await disableDrafts(scope);
    expect(rows.size).toBe(4);
    expect(await draftEnabled(scope)).toBe(false);
    expect(await listDrafts(scope, secret)).toEqual([]);
    expect(await listDrafts(other, secret)).toEqual([entry]);
    expect(await listDrafts(profile, secret)).toEqual([entry]);
    await enableDrafts(scope);
    rows.set(JSON.stringify([old.scope, old.id]), old);
    await expect(listDrafts(scope, secret)).rejects.toThrow();
  });

  it("창마다 후보를 보존하고 다른 창이 수정한 복구 후보를 지우지 않는다", async () => {
    const { scope, entry, secret } = fixture();
    await enableDrafts(scope);
    const second = { ...entry, id: randomUUID(), draft: "두 번째 창", updatedAt: entry.updatedAt + 1 };
    const newer = { ...entry, draft: "첫 창에서 변경", updatedAt: entry.updatedAt + 2 };
    await Promise.all([saveDraft(scope, secret, entry), saveDraft(scope, secret, second)]);
    expect(await listDrafts(scope, secret)).toEqual([second, entry]);
    await saveDraft(scope, secret, newer);
    await clearDraft(scope, entry.id, entry.updatedAt);
    await expect(saveDraft(scope, secret, entry)).rejects.toThrow();
    expect(await listDrafts(scope, secret)).toEqual([newer, second]);
    await clearDraft(scope, entry.id, newer.updatedAt);
    expect(await listDrafts(scope, secret)).toEqual([second]);
    await expect(clearDraft(scope, "")).rejects.toThrow();
    expect(await draftEnabled(scope)).toBe(true);
  });

  it("두 번의 복구 후 저장하면 다른 탭에서 수정하지 않은 이전 복구본만 모두 정리한다", async () => {
    const { scope, entry, secret } = fixture();
    await enableDrafts(scope);
    await saveDraft(scope, secret, entry);
    let current = entry;
    for (const draft of ["처음 복구한 뒤 편집", "다음 복구 뒤 편집"]) {
      const [source] = await listDrafts(scope, secret);
      current = { id: randomUUID(), draft, version: entry.version, updatedAt: source.updatedAt + 1,
        recovered: [{ id: source.id, updatedAt: source.updatedAt }, ...source.recovered ?? []] };
      await saveDraft(scope, secret, current);
    }
    const [latest] = await listDrafts(scope, secret);
    expect(latest.recovered).toHaveLength(2);
    const active = { ...entry, updatedAt: latest.updatedAt + 1, draft: "첫 창의 새 내용" };
    await saveDraft(scope, secret, active);
    for (const row of [latest, ...latest.recovered!]) {
      await clearDraft(scope, row.id, row.updatedAt);
    }
    expect(await listDrafts(scope, secret)).toEqual([active]);
  });

  it("기록 요청 성공 뒤 트랜잭션이 중단되면 이전 초안을 그대로 두고 오류를 알린다", async () => {
    const { scope, entry, secret, writes } = fixture();
    await enableDrafts(scope);
    await saveDraft(scope, secret, entry);
    writes.abort = true;
    await expect(saveDraft(scope, secret, { ...entry, draft: "실패할 수정" })).rejects.toThrow("저장 중단");
    expect(await listDrafts(scope, secret)).toEqual([entry]);
  });

  it("암호화 도중 다른 탭에서 해제 후 재동의해도 이전 작업을 기록하지 않는다", async () => {
    const { scope, entry, secret } = fixture();
    await enableDrafts(scope);
    const encrypt = crypto.subtle.encrypt.bind(crypto.subtle);
    vi.spyOn(crypto.subtle, "encrypt").mockImplementationOnce(async (...args) => {
      await disableDrafts(scope);
      await enableDrafts(scope);
      return encrypt(...args);
    });
    await expect(saveDraft(scope, secret, entry)).rejects.toThrow("설정이 변경");
    expect(await listDrafts(scope, secret)).toEqual([]);
  });

  it("기록을 시작한 직후 저장 완료로 초안을 비우면 지연된 기록이 부활하지 않는다", async () => {
    const { scope, entry, secret } = fixture();
    await enableDrafts(scope);
    await Promise.all([saveDraft(scope, secret, entry), clearDraft(scope, entry.id)]);
    expect(await listDrafts(scope, secret)).toEqual([]);
  });

  it("빠르게 이어진 기록 중 하나가 실패해도 나중에 편집한 내용을 보관한다", async () => {
    const { scope, entry, secret } = fixture();
    await enableDrafts(scope);
    const last = { ...entry, draft: "마지막 편집", updatedAt: entry.updatedAt + 2 };
    const results = await Promise.allSettled([
      saveDraft(scope, secret, entry),
      saveDraft(scope, "", { ...entry, updatedAt: entry.updatedAt + 1 }),
      saveDraft(scope, secret, last),
    ]);
    expect(results.map(result => result.status)).toEqual(["fulfilled", "rejected", "fulfilled"]);
    expect(await listDrafts(scope, secret)).toEqual([last]);
  });

  it("복원 도중 다른 창에서 보관을 끄면 늦게 도착한 본문을 넘기지 않는다", async () => {
    const { scope, entry, secret } = fixture();
    await enableDrafts(scope);
    await saveDraft(scope, secret, entry);
    const decrypt = crypto.subtle.decrypt.bind(crypto.subtle);
    vi.spyOn(crypto.subtle, "decrypt").mockImplementationOnce(async (...args) => {
      await disableDrafts(scope);
      return decrypt(...args);
    });
    await expect(listDrafts(scope, secret)).rejects.toThrow("설정이 변경");
    expect(await listDrafts(scope, secret)).toEqual([]);
  });
});
