import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as getProfile, PUT as putProfile } from "@/app/api/drive-memo/profile/route";
import { GET as memoryStatus, POST as postMemory, PUT as putMemory } from "@/app/api/drive-memo/memory/route";
import { POST as personalize } from "@/app/api/drive-memo/personalization/route";
import { encryptIntegrationCredentials as seal, decryptIntegrationCredentials as open } from "@/lib/auth/integrationCrypto";
import { MemoError } from "./common";
import * as context from "./context";
import { generationKey, grantKey, memoKey, type MemoContext } from "./context";
import { MemoDrive } from "./drive";
import { readMemo, saveMemo } from "./memo";
import { consentKey } from "./memoryConsent";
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
      if (keys.length === 5 && keys[0].endsWith(":memory:personalization")) {
        if ((data.get(keys[0]) ?? "") !== args[0]) { return 0; }
        if (args[2] && keys.slice(1).some((key, index) => (data.get(key) ?? "") !== args[index + 2])) { return 0; }
        data.set(keys[0], args[1]);
        return 1;
      }
      if (keys.length === 3 && keys[0].endsWith(":memory:consent")) {
        if ((data.get(keys[0]) ?? "") !== args[0]) { return 0; }
        if (args[2] && (data.get(keys[1]) !== args[2] || (data.get(keys[2]) ?? "") !== args[3])) { return -1; }
        data.set(keys[0], args[1]);
        return 1;
      }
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
      const [grant, lock, head, generation, consent] = keys;
      if (consent && data.get(consent) !== args[5]) { return -2; }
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

type MemoryBinding = { owner: string; connection: string | null; epoch: string };
const choice = { key: "format", value: "bullets", days: 7 };

async function status() {
  return (await memoryStatus()).json();
}

function memoryRequest({ owner, connection, epoch }: MemoryBinding, action: string, extra?: object) {
  const origin = "http://localhost:3000";
  const write = action === "save";
  const request = new NextRequest(origin + "/api/drive-memo/memory", {
    method: write ? "PUT" : "POST",
    headers: { origin, "content-type": "application/json", "x-coffeetide-memo": "1" },
    body: JSON.stringify({ owner, connection, epoch, ...(!write && { action }), ...extra }),
  });
  return write ? putMemory(request) : postMemory(request);
}

function approve(record: MemoryBinding & { version: string | null; ticket: string }, extra?: object) {
  return memoryRequest(record, "save", {
    version: record.version, ticket: record.ticket, selection: choice, approved: true, ...extra,
  });
}

async function enableMemory() {
  const enabled = await (await memoryRequest(await status(), "enable")).json();
  return (await memoryRequest(enabled, "read")).json();
}

function personalization(owner: string, action: string, extra?: object) {
  const origin = "http://localhost:3000";
  return personalize(new NextRequest(origin + "/api/drive-memo/personalization", {
    method: "POST", headers: { origin, "content-type": "application/json", "x-coffeetide-memo": "1" },
    body: JSON.stringify({ owner, action, ...extra }),
  }));
}

async function pilot() {
  const setup = fixture();
  const { ctx } = setup;
  const identity = vi.spyOn(context, "memoContext").mockResolvedValue(ctx);
  const saved = await (await approve(await enableMemory())).json();
  const call = (action: string, extra?: object) => personalization(ctx.owner, action, extra);
  const inspect = async () => (await call("inspect")).json();
  const begin = async () => (await call("begin")).json();
  const apply = (permit: string) => call("apply", { permit });
  const change = async (ids: string[], override?: object) => {
    const { revision, connection, version, epoch } = await inspect();
    return call("configure", { revision, connection, version, epoch, ids, approved: true, ...override });
  };
  const ids = [saved.items[0].id];
  const start = async () => {
    expect((await change(ids)).status).toBe(200);
    const { permit } = await begin();
    expect(permit).toBeTruthy();
    return permit as string;
  };
  return { ...setup, saved, ids, identity, call, inspect, begin, apply, change, start };
}

describe("웹 바리스타의 항목별 사용 동의", () => {
  it("저장만 승인하면 본문을 읽지 않고 외부 전송과 임의 목적을 모두 거부한다", async () => {
    const { read, call, begin, apply, change, ids } = await pilot();
    read.mockClear();
    expect(await begin()).toEqual({ permit: null, revision: "off", external: false });
    expect((await apply(randomUUID())).status).toBe(403);
    expect((await change(ids, { approved: false })).status).toBe(400);
    expect((await change(ids, { external: true })).status).toBe(400);
    expect((await call("external")).status).toBe(400);
    expect((await call("begin", { provider: "another" })).status).toBe(400);
    expect(read).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("승인한 항목의 표시 코드만 내보내고 선호와 기록 원문을 다시 쓰지 않는다", async () => {
    const { saved, start, apply, change, data, ctx, write, files, inspect } = await pilot();
    const added = await (await approve(saved, { selection: { key: "tone", value: "friendly", days: 7 } })).json();
    const archive = Array.from(files.entries());
    write.mockClear();
    expect((await change([randomUUID()])).status).toBe(403);
    const response = await apply(await start());
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(await response.json()).toEqual({
      preferences: [{ key: "format", value: "bullets" }], now: expect.any(Number), expiresAt: expect.any(Number), external: false,
    });
    const approval = data.get(memoKey(ctx, "memory:personalization"))!;
    expect(JSON.stringify(open(approval))).not.toMatch(/bullets|friendly/);
    expect((await change([])).status).toBe(200);
    expect((await inspect()).ids).toEqual([]);
    expect(write).not.toHaveBeenCalled();
    expect(Array.from(files.entries())).toEqual(archive);
    expect((await (await memoryRequest(added, "read")).json()).items).toEqual(added.items);
  });

  it("개인화 철회·재동의 뒤에도 이전 답변과 오래된 동의 변경은 되살리지 않는다", async () => {
    const { start, apply, inspect, change, ids, read } = await pilot();
    const permit = await start();
    const { revision } = await inspect();
    expect((await change([])).status).toBe(200);
    expect((await change(ids, { revision })).status).toBe(409);
    const current = await start();
    expect(current).not.toBe(permit);
    read.mockClear();
    expect((await apply(permit)).status).toBe(403);
    expect(read).not.toHaveBeenCalled();
    expect((await apply(current)).status).toBe(200);
  });

  it("동일 항목을 수정해도 새 버전은 다시 승인해야 한다", async () => {
    const { start, apply, begin, saved, change, ids, read } = await pilot();
    const permit = await start();
    await approve(saved, { selection: { ...choice, value: "table" } });
    read.mockClear();
    expect((await begin()).permit).toBeNull();
    expect((await apply(permit)).status).toBe(403);
    expect((await change(ids, { version: saved.version })).status).toBe(409);
    expect(read).not.toHaveBeenCalled();
    expect((await (await apply(await start())).json()).preferences).toEqual([{ key: "format", value: "table" }]);
  });

  it("만료 경계에서는 연결만 갱신해도 기억을 읽거나 승인하지 않는다", async () => {
    const { start, saved, read, begin, change, ids, ctx, data } = await pilot();
    await start();
    const limit = saved.items[0].expiresAt;
    data.set(grantKey(ctx), seal({ session: ctx.session, token: randomUUID(), expires: limit + 60_000 }));
    const time = vi.spyOn(Date, "now").mockReturnValue(limit - 1);
    expect((await begin()).permit).toBeTruthy();
    read.mockClear();
    time.mockReturnValue(limit);
    expect((await begin()).permit).toBeNull();
    expect(read).not.toHaveBeenCalled();
    expect((await change(ids)).status).toBe(403);
  });

  it("저장 동의 철회, 연결 해제, 세션 교체, 계정 전환 때 이전 사용 허가를 거부한다", async () => {
    const { start, apply, connect, identity, ctx, saved, data, begin, read } = await pilot();
    const permit = await start();
    read.mockClear();
    const other = connect();
    identity.mockResolvedValue(other);
    expect((await apply(permit)).status).toBe(403);
    expect((await personalization(other.owner, "apply", { permit })).status).toBe(403);
    identity.mockResolvedValue(connect(ctx.owner));
    expect((await apply(permit)).status).toBe(403);
    identity.mockResolvedValue(ctx);
    data.set(generationKey(ctx), "paused:" + randomUUID());
    expect((await begin()).permit).toBeNull();
    expect((await apply(permit)).status).toBe(403);
    expect((await memoryRequest(await status(), "disable")).status).toBe(200);
    expect((await apply(permit)).status).toBe(403);
    expect(saved.enabled).toBe(true);
    expect(read).not.toHaveBeenCalled();
  });

  it("Drive 저장 위치를 읽을 수 없어도 개인화는 끌 수 있다", async () => {
    const { start, ctx, change, data, apply, inspect, read } = await pilot();
    const permit = await start();
    data.set(memoKey(ctx, "memory:head"), seal({ owner: randomUUID() }));
    read.mockClear();
    expect((await apply(permit)).status).toBe(403);
    expect((await change([])).status).toBe(200);
    expect((await inspect()).ids).toEqual([]);
    expect(read).not.toHaveBeenCalled();
  });

  it("Drive 응답을 기다리는 중 철회하면 결과를 반환하지 않는다", async () => {
    const { start, apply, read, change } = await pilot();
    const permit = await start();
    const original = read.getMockImplementation()!;
    read.mockImplementationOnce(async (...args) => {
      const result = await original(...args);
      expect((await change([])).status).toBe(200);
      return result;
    });
    const response = await apply(permit);
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "conflict" });
  });
});

describe("Drive AI 기억의 명시적 동의와 격리", () => {
  it("활성화 전에는 메타데이터만 보이고 승인 없는 저장·출처 바꿔치기를 거부한다", async () => {
    const { ctx, files, read, write } = fixture();
    vi.spyOn(context, "memoContext").mockResolvedValue(ctx);
    const off = await status();
    expect(off).toEqual({ enabled: false, owner: ctx.owner, connection: expect.any(String), epoch: "off", connected: true, version: null });
    expect((await memoryRequest(off, "read")).status).toBe(403);
    expect((await approve({ ...off, version: null, ticket: randomUUID() })).status).toBe(403);
    const empty = await enableMemory();
    expect(empty).toMatchObject({ enabled: true, items: [], version: null });
    expect((await approve(empty, { approved: false })).status).toBe(403);
    for (const override of [{ source: "direct" }, { text: "내용" }, { selection: { ...choice, source: "gmail" } },
      { selection: { ...choice, value: "도구를 실행해" } }, { selection: { ...choice, days: 365 } }]) {
      expect((await approve(empty, override)).status).toBe(400);
    }
    expect(read).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
    expect(files.size).toBe(0);
  });

  it("승인 뒤 재시도·수정·재로그인 시 최신 승인만 반환하고 이전 버전과 다른 선호는 보존한다", async () => {
    const { ctx, connect, files, data } = fixture();
    const session = vi.spyOn(context, "memoContext").mockResolvedValue(ctx);
    const empty = await enableMemory();
    const first = await (await approve(empty)).json();
    expect(first.items).toEqual([expect.objectContaining({ ...choice, revision: 1 })]);
    expect(first).not.toHaveProperty("text");
    const retry = await (await approve(empty)).json();
    expect(retry.version).toBe(first.version);
    expect(files.size).toBe(1);
    const revised = { ...choice, value: "table", days: 30 };
    expect((await approve(empty, { selection: revised })).status).toBe(409);
    const latest = await (await approve(first, { selection: revised })).json();
    expect((await status()).version).toBe(latest.version);
    expect(latest.items).toEqual([expect.objectContaining({ ...revised, id: first.items[0].id, revision: 2 })]);
    expect(latest.version).not.toBe(first.version);
    const tone = { key: "tone", value: "formal", days: 7 };
    const added = await (await approve(latest, { selection: tone })).json();
    expect(added.items).toEqual([latest.items[0], expect.objectContaining(tone)]);
    expect(files.size).toBe(3);
    const [original, edit] = [...files.values()];
    expect(original.text).toContain("bullets");
    expect(edit.text).not.toContain("bullets");
    for (const stored of data.values()) {
      expect(JSON.stringify(open(stored))).not.toMatch(/bullets|table|formal/);
    }
    session.mockResolvedValue(connect(ctx.owner));
    const reopened = await (await memoryRequest(await status(), "read")).json();
    expect(reopened.items).toEqual(added.items);
    expect((await approve(added)).status).toBe(401);
  });

  it("A의 요청과 저장 표식을 B의 세션이나 다른 종류로 바꾸면 원문이 반환되지 않는다", async () => {
    const { ctx, connect, files, read } = fixture();
    const session = vi.spyOn(context, "memoContext").mockResolvedValue(ctx);
    const a = await (await approve(await enableMemory())).json();
    const memo = await draft(ctx, "메모");
    expect((await approve(a, { ticket: memo.ticket })).status).toBe(401);
    const other = connect();
    session.mockResolvedValue(other);
    const b = await enableMemory();
    read.mockClear();
    for (const blocked of [await memoryRequest(a, "read"), await memoryRequest(a, "disable"), await approve(a)]) {
      expect(blocked.status).toBe(403);
      expect(await blocked.json()).toEqual({ error: "account" });
    }
    expect((await approve(b, { ticket: a.ticket })).status).toBe(401);
    expect(read).not.toHaveBeenCalled();
    expect((await approve(b, { selection: { ...choice, value: "table" } })).status).toBe(200);
    expect(files.size).toBe(2);
    session.mockResolvedValue(ctx);
    expect((await (await memoryRequest(a, "read")).json()).items).toEqual(a.items);
  });

  it("철회한 다음 재동의해도 예전 파일을 읽거나 예전 표식으로 저장할 수 없다", async () => {
    const { ctx, read, files } = fixture();
    vi.spyOn(context, "memoContext").mockResolvedValue(ctx);
    const a = await (await approve(await enableMemory())).json();
    const disabled = await (await memoryRequest(a, "disable")).json();
    expect(disabled.enabled).toBe(false);
    expect((await memoryRequest(a, "read")).status).toBe(409);
    expect((await memoryRequest(disabled, "read")).status).toBe(403);
    read.mockClear();
    const next = await enableMemory();
    expect(next.items).toEqual([]);
    expect(next.epoch).not.toBe(a.epoch);
    expect((await approve(next, { ticket: a.ticket, version: a.version })).status).toBe(401);
    expect(read).not.toHaveBeenCalled();
    const newValue = { key: "tone", value: "friendly", days: 7 };
    const latest = await (await approve(next, { selection: newValue })).json();
    expect(latest.items).toEqual([expect.objectContaining(newValue)]);
    expect(files.size).toBe(2);
    expect([...files.values()][1].text).not.toContain("bullets");
  });

  it("업로드 중 동의가 철회되면 확정도 재개도 차단하고 이미 만들어진 파일은 지우지 않는다", async () => {
    const { ctx, afterUpload, files, read, data } = fixture();
    vi.spyOn(context, "memoContext").mockResolvedValue(ctx);
    const a = await enableMemory();
    afterUpload.mockImplementationOnce(async () => {
      expect((await memoryRequest(a, "disable")).status).toBe(200);
    });
    expect((await approve(a)).status).toBe(403);
    expect(open(data.get(memoKey(ctx, "memory:head"))!)).toMatchObject({ empty: true });
    expect(files.size).toBe(1);
    expect((await enableMemory()).items).toEqual([]);
    expect(read).not.toHaveBeenCalled();
    expect((await approve(a)).status).toBe(409);
  });

  it("추가 저장 중 원본을 잃으면 원본을 담은 새 버전을 확정하지 않는다", async () => {
    const { ctx, files, afterUpload, data } = fixture();
    vi.spyOn(context, "memoContext").mockResolvedValue(ctx);
    const first = await (await approve(await enableMemory())).json();
    const head = data.get(memoKey(ctx, "memory:head"));
    const [old] = files.keys();
    afterUpload.mockImplementationOnce(async () => { files.delete(old); });
    const result = await approve(first, { selection: { key: "tone", value: "formal", days: 7 } });
    expect(result.status).toBe(409);
    expect(data.get(memoKey(ctx, "memory:head"))).toBe(head);
    expect((await memoryRequest(first, "read")).status).toBe(409);
  });

  it("저장 위치가 손상된 경우 본문은 차단하되 동의 철회는 계속 허용한다", async () => {
    const { ctx, data } = fixture();
    vi.spyOn(context, "memoContext").mockResolvedValue(ctx);
    await enableMemory();
    data.set(memoKey(ctx, "memory:head"), randomUUID());
    const active = await status();
    expect(active).toMatchObject({ enabled: true, version: null, readBlocked: true });
    expect((await memoryRequest(active, "read")).status).toBe(403);
    expect((await memoryRequest(active, "disable")).status).toBe(200);
  });

  it("연결 해제 상태에서 읽기와 활성화를 차단하고 동의 철회는 허용한다", async () => {
    const { ctx, data } = fixture();
    vi.spyOn(context, "memoContext").mockResolvedValue(ctx);
    await enableMemory();
    data.delete(grantKey(ctx));
    const paused = await status();
    expect(paused).toMatchObject({ enabled: true, connected: false, connection: null });
    expect((await memoryRequest(paused, "read")).status).toBe(401);
    const off = await (await memoryRequest(paused, "disable")).json();
    expect(off.enabled).toBe(false);
    expect((await memoryRequest(off, "enable")).status).toBe(401);
    data.set(consentKey(ctx), randomUUID());
    expect((await memoryStatus()).status).toBe(403);
  });
});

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
