import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as getProfile, PUT as putProfile } from "@/app/api/drive-memo/profile/route";
import { encryptIntegrationCredentials as seal, decryptIntegrationCredentials as open } from "@/lib/auth/integrationCrypto";
import { MemoError } from "./common";
import * as context from "./context";
import { generationKey, grantKey, memoKey, type MemoContext } from "./context";
import { MemoDrive } from "./drive";
import { readMemo, saveMemo } from "./memo";
import { serializeProfile } from "./profile";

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
      if (keys.length === 1 && args.length === 2) {
        if (data.get(keys[0]) !== args[0]) { return 0; }
        data.set(keys[0], args[1]);
        return 1;
      }
      if (keys.length === 1) {
        return data.get(keys[0]) === args[0] && data.delete(keys[0]) ? 1 : 0;
      }
      if (keys.length === 4 && args.length === 3) {
        if (data.get(keys[2]) !== args[1] || (data.get(keys[3]) ?? "") !== args[2]) { return 0; }
        const identity = keys.slice(0, 2);
        if (identity.some(key => data.has(key) && data.get(key) !== args[0])) { return -1; }
        identity.forEach(key => data.set(key, args[0]));
        return 1;
      }
      const [grant, lock, head, generation] = keys;
      if (generation && (data.get(generation) ?? "") !== args[4]) { return -1; }
      if (data.get(grant) !== args[0]) { return -1; }
      if (data.get(lock) !== args[1] || (data.get(head) ?? "") !== args[2]) { return 0; }
      data.set(head, args[3]);
      await afterCommit();
      return 1;
    },
  } as unknown as MemoContext["store"];

  function connect(owner: string = randomUUID()): MemoContext {
    const session = randomUUID();
    const ctx = { store, owner, session, subject: owner, account: owner };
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

async function draft(ctx: MemoContext, text: string, kind: "memo" | "profile" = "memo") {
  const response = await readMemo(ctx, kind);
  if (!("ticket" in response)) { throw new Error("Expected a connected memo"); }
  return { ticket: response.ticket, version: response.version, text };
}

describe("개인 Drive 프로필 저장", () => {
  const profile = { displayName: "합성 계정", role: "검증 담당", bio: "둘째 줄\n🌊", customInstructions: "짧은 답변" };
  const initial = serializeProfile(profile);
  const revised = serializeProfile({ ...profile, role: "수정한 직무" });

  it("시범 프로필 API에서 새 프로필을 저장해도 메모 API의 원본은 유지된다", async () => {
    const { ctx } = fixture();
    vi.spyOn(context, "memoContext").mockResolvedValue(ctx);
    await saveMemo(ctx, await draft(ctx, "메모 원본"));
    const empty = await (await getProfile()).json();
    expect(empty).toMatchObject({ connected: true, text: "", version: null });
    const origin = "http://localhost:3000";
    const result = await putProfile(new NextRequest(origin + "/api/drive-memo/profile", {
      method: "PUT",
      headers: { origin, "content-type": "application/json", "x-coffeetide-memo": "1" },
      body: JSON.stringify({ text: initial, version: empty.version, ticket: empty.ticket }),
    }));
    expect(result.status).toBe(200);
    const saved = await result.json();
    expect(saved.text).toBe(initial);
    expect(await (await getProfile()).json()).toMatchObject({ text: initial, version: saved.version });
    expect(await readMemo(ctx)).toMatchObject({ text: "메모 원본" });
  });

  it("메모와 프로필 간에 저장 표식이나 확정 위치를 바꿔 사용할 수 없다", async () => {
    const { ctx, data, files, write, read } = fixture();
    const memoDraft = await draft(ctx, "기존 메모");
    const newProfile = await draft(ctx, initial, "profile");
    await expect(saveMemo(ctx, newProfile)).rejects.toMatchObject({ code: "expired" });
    await expect(saveMemo(ctx, { ...memoDraft, text: initial }, "profile")).rejects.toMatchObject({ code: "expired" });
    expect(write).not.toHaveBeenCalled();
    const memo = await saveMemo(ctx, memoDraft);
    const added = await saveMemo(ctx, newProfile, "profile");
    expect(added.owner).toBe(memo.owner);
    expect(added.connection === memo.connection).toBe(true);
    expect(added.version).not.toBe(memo.version);
    const edited = await saveMemo(ctx, await draft(ctx, revised, "profile"), "profile");
    expect(edited.version).not.toBe(added.version);
    expect(await readMemo(ctx)).toMatchObject({ text: memoDraft.text, version: memo.version });
    const [memoFile, first, second] = [...files.values()];
    expect(memoFile.folder).not.toBe(first.folder);
    expect(first.folder).toBe(second.folder);
    expect([memoFile.text, first.text, second.text]).toEqual([memoDraft.text, initial, revised]);
    expect([...data.keys()].filter(key => key.includes(":profile:write:"))).toHaveLength(2);
    const profileHead = memoKey(ctx, "profile:head");
    const memoHead = memoKey(ctx, "head");
    const raw = data.get(profileHead)!;
    expect(JSON.stringify(open(raw))).not.toContain(profile.displayName);
    data.set(profileHead, data.get(memoHead)!);
    data.set(memoHead, raw);
    read.mockClear();
    await expect(readMemo(ctx, "profile")).rejects.toMatchObject({ code: "permission" });
    await expect(readMemo(ctx)).rejects.toMatchObject({ code: "permission" });
    expect(read).not.toHaveBeenCalled();
  });

  it("다른 계정과 세션의 표식은 거부하고 본인은 새 세션에서 같은 프로필을 다시 연다", async () => {
    const { ctx, connect, write } = fixture();
    const other = connect();
    const renewed = connect(ctx.owner);
    const input = await draft(ctx, initial, "profile");
    await expect(saveMemo(renewed, input, "profile")).rejects.toMatchObject({ code: "expired" });
    await expect(saveMemo(other, input, "profile")).rejects.toMatchObject({ code: "expired" });
    const result = await saveMemo(ctx, input, "profile");
    expect(await saveMemo(ctx, input, "profile")).toMatchObject({ version: result.version });
    expect(write).toHaveBeenCalledTimes(1);
    expect(await readMemo(renewed, "profile")).toMatchObject({ text: initial, version: result.version });
    expect(await readMemo(other, "profile")).toMatchObject({ text: "", version: null });
    await saveMemo(other, await draft(other, revised, "profile"), "profile");
    expect(await readMemo(ctx, "profile")).toMatchObject({ text: initial });
    expect(await readMemo(other, "profile")).toMatchObject({ text: revised });
  });

  it("동시 프로필 저장은 한 건만 확정하며 메모 저장은 독립적으로 진행한다", async () => {
    const { ctx, afterUpload, connect, files } = fixture();
    const other = connect(ctx.owner);
    const first = await draft(ctx, initial, "profile");
    const second = await draft(other, revised, "profile");
    const ready = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    afterUpload.mockImplementationOnce(async () => {
      ready.resolve();
      await resume.promise;
    });
    const saving = saveMemo(ctx, first, "profile");
    await ready.promise;
    try {
      await expect(saveMemo(other, second, "profile")).rejects.toMatchObject({ code: "retry" });
      await saveMemo(ctx, await draft(ctx, "동시 메모"));
    } finally {
      resume.resolve();
    }
    await saving;
    await expect(saveMemo(other, second, "profile")).rejects.toMatchObject({ code: "conflict" });
    expect(await readMemo(other, "profile")).toMatchObject({ text: initial });
    expect(await readMemo(other)).toMatchObject({ text: "동시 메모" });
    expect(files.size).toBe(2);
  });

  it("새 프로필에 빈 값, 허용 외 필드, 중복 키, 깨진 문자열을 쓰지 않는다", async () => {
    const { ctx, write, allocate } = fixture();
    const input = await draft(ctx, initial, "profile");
    for (const text of ["", "평문", "{}", JSON.stringify({ ...profile, settings: {} }),
      initial.replace("{", '{"role":"중복",'), serializeProfile({ ...profile, role: "\uD800" }),
      serializeProfile({ ...profile, bio: "가".repeat(1001) }),
      serializeProfile({ displayName: "", role: " ", bio: "\r\n", customInstructions: "\t" })]) {
      await expect(saveMemo(ctx, { ...input, text }, "profile")).rejects.toMatchObject({ code: "invalid" });
    }
    expect(allocate).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
  });

  it("손상된 기존 프로필을 표시하거나 덮어쓰지 않는다", async () => {
    const { ctx, files, write } = fixture();
    await saveMemo(ctx, await draft(ctx, initial, "profile"), "profile");
    const next = await draft(ctx, revised, "profile");
    const [file] = files.values();
    file.text = JSON.stringify({ ...profile, untrusted: true });
    await expect(readMemo(ctx, "profile")).rejects.toMatchObject({ code: "conflict" });
    await expect(saveMemo(ctx, next, "profile")).rejects.toMatchObject({ code: "conflict" });
    expect(write).toHaveBeenCalledTimes(1);
  });

  it("프로필 저장 도중 연결을 해제하면 이전 위치만 남고 메모와 함께 잠긴다", async () => {
    const { ctx, data, afterUpload } = fixture();
    await saveMemo(ctx, await draft(ctx, "메모"));
    await saveMemo(ctx, await draft(ctx, initial, "profile"), "profile");
    const key = memoKey(ctx, "profile:head");
    const original = data.get(key);
    afterUpload.mockImplementationOnce(async () => { data.set(generationKey(ctx), randomUUID()); });
    await expect(saveMemo(ctx, await draft(ctx, revised, "profile"), "profile")).rejects.toMatchObject({ code: "expired" });
    expect(data.get(key) === original).toBe(true);
    expect(await readMemo(ctx, "profile")).toEqual({ connected: false });
    expect(await readMemo(ctx)).toEqual({ connected: false });
  });
});

describe("개인 Drive 메모 저장", () => {
  it("다른 세션에서 연결 해제한 뒤 진행 중인 쓰기와 늦은 읽기를 거부한다", async () => {
    const { ctx, data, afterUpload, read, files } = fixture();
    const saved = await saveMemo(ctx, await draft(ctx, "변경 전"));
    const input = await draft(ctx, "중지한 저장");
    const generation = generationKey(ctx);
    const before = data.get(memoKey(ctx, "head"));
    afterUpload.mockImplementationOnce(async () => { data.set(generation, randomUUID()); });
    await expect(saveMemo(ctx, input)).rejects.toMatchObject({ code: "expired" });
    expect(data.get(memoKey(ctx, "head"))).toBe(before);
    data.delete(generation);
    read.mockImplementationOnce(async (_folder, id) => {
      data.set(generation, randomUUID());
      return { text: saved.text, version: files.get(id)!.version };
    });
    await expect(readMemo(ctx)).rejects.toMatchObject({ code: "expired" });
  });

  it("첫 업로드 도중 연결 해제 시 미확정 파일을 재연결 뒤 저장 완료로 표시하지 않는다", async () => {
    const { ctx, data, afterUpload, connect, files } = fixture();
    const input = await draft(ctx, "미확정");
    afterUpload.mockImplementationOnce(async () => { data.delete(grantKey(ctx)); });
    await expect(saveMemo(ctx, input)).rejects.toMatchObject({ code: "expired" });
    const [[id, file]] = files;
    vi.mocked(MemoDrive.prototype.pendingLocation).mockResolvedValue({ folder: file.folder, id, version: file.version });
    const other = connect(ctx.owner);
    expect(await readMemo(other)).toMatchObject({ connected: true, text: "", version: null });
    expect(files.size).toBe(1);
    await saveMemo(other, await draft(other, "내가 다시 저장한 메모"));
    expect(files.get(id)?.text).toBe("미확정");
    expect(new Set([...files.values()].map(row => row.folder)).size).toBe(1);
  });

  it("저장 전 잠금이 바뀌면 Drive 파일을 더 만들지 않는다", async () => {
    const { ctx, data, allocate, files } = fixture();
    await saveMemo(ctx, await draft(ctx, "원본"));
    const input = await draft(ctx, "새 수정본");
    allocate.mockImplementationOnce(async () => {
      data.set(memoKey(ctx, "lock"), randomUUID());
      return [randomUUID()];
    });
    await expect(saveMemo(ctx, input)).rejects.toMatchObject({ code: "conflict" });
    expect(files.size).toBe(1);
  });

  it("같은 요청을 열 번 재전달해도 파일과 버전은 하나다", async () => {
    const { ctx, files, write } = fixture();
    const input = await draft(ctx, "합성 메모 ☕\r\n재시도");
    const first = await saveMemo(ctx, input);
    for (let index = 0; index < 10; index++) {
      expect(await saveMemo(ctx, input)).toMatchObject({ text: input.text, version: first.version });
    }
    expect(files.size).toBe(1);
    expect(write).toHaveBeenCalledTimes(1);
  });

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

  it.each([true, false])("두 세션 중 먼저 저장한 쪽만 확정하고 두 초안을 수동 병합한다 (첫 기기 우선 %s)", async firstWins => {
    const { ctx, connect, files } = fixture();
    await saveMemo(ctx, await draft(ctx, "기존"));
    const other = connect(ctx.owner);
    const sessions = [ctx, other];
    const drafts = await Promise.all(sessions.map((session, index) => draft(session, "기기 " + index)));
    const [winner, loser] = firstWins ? [0, 1] : [1, 0];
    await saveMemo(sessions[winner], drafts[winner]);
    await expect(saveMemo(sessions[loser], drafts[loser])).rejects.toMatchObject({ code: "conflict" });
    expect(files.size).toBe(2);
    const latest = await readMemo(sessions[loser]);
    if (!("ticket" in latest)) { throw new Error("Expected a connected memo"); }
    expect(latest.text).toBe(drafts[winner].text);
    const merged = latest.text + "\n" + drafts[loser].text;
    await saveMemo(sessions[loser], { ...latest, text: merged });
    expect(await readMemo(sessions[winner])).toMatchObject({ text: merged });
    expect([...files.values()].map(row => row.text)).toEqual(["기존", drafts[winner].text, merged]);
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

  it("확정 직후 새 파일의 공유를 발견하면 이전 확정본을 유지하고 후보를 다시 열지 않는다", async () => {
    const { ctx, afterCommit, files, read, data } = fixture();
    const previous = await saveMemo(ctx, await draft(ctx, "비공개 원본"));
    const raw = data.get(memoKey(ctx, "head"));
    afterCommit.mockImplementationOnce(async () => {
      read.mockRejectedValueOnce(new MemoError("permission", 403, "sharing"));
    });
    await expect(saveMemo(ctx, await draft(ctx, "차단된 수정"))).rejects.toMatchObject({ code: "permission" });
    expect(data.get(memoKey(ctx, "head")) === raw).toBe(true);
    expect(await readMemo(ctx)).toMatchObject({ text: previous.text, version: previous.version });
    expect(files.size).toBe(2);
  });

  it("최종 검사 대기 중에는 새 본문을 반환하지 않고 뒤늦은 실패로 후속 확정본을 덮지 않는다", async () => {
    const { ctx, afterCommit, data, read } = fixture();
    await saveMemo(ctx, await draft(ctx, "원본"));
    const newer = randomUUID();
    afterCommit.mockImplementationOnce(async () => {
      await expect(readMemo(ctx)).rejects.toMatchObject({ code: "retry" });
      read.mockImplementationOnce(async () => {
        data.set(memoKey(ctx, "head"), newer);
        throw new MemoError("permission");
      });
    });
    await expect(saveMemo(ctx, await draft(ctx, "확인 중"))).rejects.toMatchObject({ code: "permission" });
    expect(data.get(memoKey(ctx, "head")) === newer).toBe(true);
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
