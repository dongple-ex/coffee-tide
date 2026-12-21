import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { encryptIntegrationCredentials as seal, decryptIntegrationCredentials as open } from "@/lib/auth/integrationCrypto";
import { MemoError } from "./common";
import { grantKey, memoKey, type MemoContext } from "./context";
import { MemoDrive } from "./drive";
import { readMemo, saveMemo } from "./memo";

vi.mock("@/lib/auth/apiGuard", () => ({ requireSignedInUser: vi.fn() }));
vi.mock("@/lib/auth/google", () => ({ isGoogleConfigured: vi.fn() }));

beforeEach(() => {
  vi.stubEnv("INTEGRATION_ENCRYPTION_SECRET", randomUUID());
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("Unexpected network request"); }));
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

function fixture() {
  const data = new Map<string, string>();
  const afterCommit = vi.fn(async () => {});
  const store = {
    async get(key: string) { return data.get(key) ?? null; },
    async set(key: string, value: string, options: { nx: boolean }) {
      if (options.nx && data.has(key)) { return null; }
      data.set(key, value);
      return "OK";
    },
    async eval(_script: string, keys: string[], args: string[]) {
      if (keys.length === 1) {
        return data.get(keys[0]) === args[0] && data.delete(keys[0]) ? 1 : 0;
      }
      const [grant, lock, head] = keys;
      if (data.get(grant) !== args[0]) { return -1; }
      if (data.get(lock) !== args[1] || (data.get(head) ?? "") !== args[2]) { return 0; }
      data.set(head, args[3]);
      await afterCommit();
      return 1;
    },
  } as unknown as MemoContext["store"];

  function connect(owner: string = randomUUID()): MemoContext {
    const session = randomUUID();
    const ctx = { store, owner, session, subject: owner };
    data.set(grantKey(ctx), seal({ session, token: randomUUID(), expires: Date.now() + 60_000 }));
    return ctx;
  }

  const files = new Map<string, { folder: string; version: string; text: string }>();
  const allocate = vi.spyOn(MemoDrive.prototype, "allocate").mockImplementation(async count =>
    Array.from({ length: count }, () => randomUUID()));
  const ensureFolder = vi.spyOn(MemoDrive.prototype, "ensureFolder").mockResolvedValue(undefined);
  vi.spyOn(MemoDrive.prototype, "pendingFolder").mockResolvedValue(null);
  vi.spyOn(MemoDrive.prototype, "pendingLocation").mockResolvedValue(null);
  const read = vi.spyOn(MemoDrive.prototype, "read").mockImplementation(async (folder, id, version) => {
    const file = files.get(id);
    if (!file || file.folder !== folder || file.version !== version) { throw new MemoError("conflict"); }
    return { text: file.text, version: file.version };
  });
  const afterUpload = vi.fn(async () => {});
  const write = vi.spyOn(MemoDrive.prototype, "write").mockImplementation(async (folder, id, text) => {
    const existing = files.get(id);
    if (existing && (text !== existing.text || folder !== existing.folder)) { throw new MemoError("conflict"); }
    files.set(id, { folder, version: "2", text });
    await afterUpload();
    return "2";
  });
  const ctx = connect();
  return { ctx, connect, data, files, allocate, ensureFolder, read, write, afterUpload, afterCommit };
}

async function draft(ctx: MemoContext, text: string) {
  const response = await readMemo(ctx);
  if (!("ticket" in response)) { throw new Error("Expected a connected memo"); }
  return { ticket: response.ticket, version: response.version, text };
}

describe("개인 Drive 메모 저장", () => {
  it("첫 파일 업로드 후 위치 기록이 빠진 경우 기존 파일을 읽고 같은 폴더에서 수정한다", async () => {
    const { ctx, files, ensureFolder, write, data } = fixture();
    const folder = randomUUID();
    const id = randomUUID();
    files.set(id, { folder, version: "3", text: "첫 파일" });
    vi.mocked(MemoDrive.prototype.pendingLocation).mockResolvedValue({ folder, id, version: "3" });
    const reopened = await readMemo(ctx);
    expect(reopened).toMatchObject({ text: "첫 파일", version: expect.any(String) });
    expect(data.has(memoKey(ctx, "head"))).toBe(false);
    expect(write).not.toHaveBeenCalled();
    const edit = await draft(ctx, "수정본");
    expect(await saveMemo(ctx, edit)).toMatchObject({ text: "수정본" });
    expect(ensureFolder).not.toHaveBeenCalled();
    expect(write).toHaveBeenCalledTimes(1);
    expect(files.get(id)?.text).toBe("첫 파일");
    expect(await readMemo(ctx)).toMatchObject({ text: "수정본" });
  });

  it("같은 계정으로 실패 후 다시 열면 기존의 검증된 빈 폴더에서 첫 저장만 완료한다", async () => {
    const { ctx, allocate, ensureFolder, write } = fixture();
    const folder = randomUUID();
    vi.mocked(MemoDrive.prototype.pendingFolder).mockResolvedValue(folder);
    const input = await draft(ctx, "재개");
    await saveMemo(ctx, input);
    expect(ensureFolder).not.toHaveBeenCalled();
    expect(allocate.mock.calls).toEqual([[1]]);
    expect(write.mock.calls[0][0]).toBe(folder);
    expect(await readMemo(ctx)).toMatchObject({ text: "재개" });
  });

  it("처음 저장한 메모를 조회·수정하고 같은 계정의 새 세션에서 다시 연다", async () => {
    const { ctx, connect, data, files, allocate, ensureFolder } = fixture();
    expect(await readMemo(ctx)).toMatchObject({ text: "", version: null });
    const initial = await saveMemo(ctx, await draft(ctx, "첫 번째 메모"));
    expect(await readMemo(ctx)).toMatchObject({ text: "첫 번째 메모", version: initial.version });
    const revised = await saveMemo(ctx, await draft(ctx, "수정한 메모"));
    expect(revised.version).not.toBe(initial.version);
    expect(await readMemo(connect(ctx.owner))).toMatchObject({ text: "수정한 메모", version: revised.version });
    expect(allocate.mock.calls).toEqual([[2], [1]]);
    expect(ensureFolder).toHaveBeenCalledTimes(1);
    expect([...files.values()].map(file => file.text)).toEqual(["첫 번째 메모", "수정한 메모"]);
    expect(new Set([...files.values()].map(file => file.folder)).size).toBe(1);
    for (const [key, raw] of data) {
      if (key.includes(":write:") || key.endsWith(":head")) {
        const metadata = open<Record<string, unknown>>(raw);
        expect(metadata).toBeTruthy();
        expect(JSON.stringify(metadata)).not.toContain("메모");
      }
    }
  });

  it("업로드 응답이 유실돼도 같은 내용과 예약 ID로 한 번만 저장한다", async () => {
    const { ctx, files, write, allocate, afterUpload } = fixture();
    const input = await draft(ctx, "응답 유실");
    afterUpload.mockRejectedValueOnce(new MemoError("retry"));
    await expect(saveMemo(ctx, input)).rejects.toMatchObject({ code: "retry" });
    expect(await readMemo(ctx)).toMatchObject({ text: "", version: null });
    await expect(saveMemo(ctx, { ...input, text: "다른 요청" })).rejects.toMatchObject({ code: "conflict" });
    const result = await saveMemo(ctx, input);
    expect(await saveMemo(ctx, input)).toMatchObject({ text: input.text, version: result.version });
    await expect(saveMemo(ctx, { ...input, text: "다시 변경" })).rejects.toMatchObject({ code: "conflict" });
    expect(allocate).toHaveBeenCalledTimes(1);
    expect(write).toHaveBeenCalledTimes(2);
    expect(write.mock.calls[0]).toEqual(write.mock.calls[1]);
    expect(files.size).toBe(1);
  });

  it("저장 완료 후 응답만 유실되면 재시도 시 파일을 더 만들지 않는다", async () => {
    const { ctx, files, write, afterCommit } = fixture();
    await saveMemo(ctx, await draft(ctx, "첫 메모"));
    const input = await draft(ctx, "수정한 메모");
    afterCommit.mockRejectedValueOnce(new Error("Response lost"));
    await expect(saveMemo(ctx, input)).rejects.toThrow("Response lost");
    const reopened = await readMemo(ctx);
    expect(reopened).toMatchObject({ text: input.text });
    const result = await saveMemo(ctx, input);
    expect(reopened).toMatchObject({ version: result.version });
    expect(write).toHaveBeenCalledTimes(2);
    expect([...files.values()].map(item => item.text)).toEqual(["첫 메모", input.text]);
  });

  it("다른 계정·다른 세션의 저장 요청과 다른 계정의 메타데이터를 거부한다", async () => {
    const { ctx, connect, data, write, read } = fixture();
    const other = connect();
    const input = await draft(ctx, "한 계정의 메모");
    await expect(saveMemo(other, input)).rejects.toMatchObject({ code: "expired" });
    await expect(saveMemo(connect(ctx.owner), input)).rejects.toMatchObject({ code: "expired" });
    expect(write).not.toHaveBeenCalled();
    await saveMemo(ctx, input);
    expect(await readMemo(other)).toMatchObject({ text: "", version: null });
    read.mockClear();
    data.set(memoKey(other, "head"), data.get(memoKey(ctx, "head"))!);
    await expect(readMemo(other)).rejects.toMatchObject({ code: "permission" });
    expect(read).not.toHaveBeenCalled();
  });

  it("동시 저장을 잠금으로 막고 잠금 해제 후에도 이전 버전은 거부한다", async () => {
    const { ctx, connect, files, afterUpload } = fixture();
    await saveMemo(ctx, await draft(ctx, "원문"));
    const other = connect(ctx.owner);
    const first = await draft(ctx, "먼저 저장");
    const second = await draft(other, "늦게 저장");
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    afterUpload.mockImplementationOnce(async () => {
      started.resolve();
      await release.promise;
    });
    const saving = saveMemo(ctx, first);
    await started.promise;
    try {
      await expect(saveMemo(other, second)).rejects.toMatchObject({ code: "retry" });
    } finally {
      release.resolve();
    }
    await saving;
    await expect(saveMemo(other, second)).rejects.toMatchObject({ code: "conflict" });
    expect(await readMemo(other)).toMatchObject({ text: first.text });
    expect(files.size).toBe(2);
  });

  it.each(["quota", "permission", "retry"] as const)("수정 실패 시 기존 메모와 버전을 보존한다 (%s)", async code => {
    const { ctx, write, data, files } = fixture();
    const previous = await saveMemo(ctx, await draft(ctx, "기존 메모"));
    write.mockRejectedValueOnce(new MemoError(code));
    await expect(saveMemo(ctx, await draft(ctx, "새 메모"))).rejects.toMatchObject({ code });
    expect(await readMemo(ctx)).toMatchObject({ text: previous.text, version: previous.version });
    expect(data.has(memoKey(ctx, "lock"))).toBe(false);
    expect(files.size).toBe(1);
  });

  it.each(["grant", "lock"] as const)("업로드 중 권한 또는 잠금이 바뀌면 기존 포인터를 유지한다 (%s)", async change => {
    const { ctx, data, afterUpload, connect } = fixture();
    const original = await saveMemo(ctx, await draft(ctx, "기존"));
    const lock = memoKey(ctx, "lock");
    const lease = randomUUID();
    afterUpload.mockImplementationOnce(async () => {
      if (change === "grant") { data.delete(grantKey(ctx)); }
      else { data.set(lock, lease); }
    });
    await expect(saveMemo(ctx, await draft(ctx, "변경"))).rejects.toMatchObject({
      code: change === "grant" ? "expired" : "conflict",
    });
    if (change === "grant") { expect(await readMemo(ctx)).toEqual({ connected: false }); }
    else { expect(data.get(lock)).toBe(lease); }
    expect(await readMemo(connect(ctx.owner))).toMatchObject({ text: original.text, version: original.version });
  });

  it("Drive에서 현재 버전이 바뀌었으면 새 파일 생성을 중단한다", async () => {
    const { ctx, files, write } = fixture();
    await saveMemo(ctx, await draft(ctx, "원문"));
    const input = await draft(ctx, "새 메모");
    for (const item of files.values()) { item.version = "3"; }
    await expect(saveMemo(ctx, input)).rejects.toMatchObject({ code: "conflict" });
    expect(write).toHaveBeenCalledTimes(1);
  });
});
