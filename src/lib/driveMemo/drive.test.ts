import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { digest, MemoError } from "./common";
import { MemoDrive } from "./drive";
import { serializeProfile } from "./profile";

const token = randomUUID();
const owner = randomUUID();
const root = "my-root";
const folder = "folder-id";
const file = "file-id";
const text = "\uFEFF개인 메모\r\n☕\n";
const permission = { id: "me", role: "owner", type: "user", permissionDetails: [{ inherited: false }] };

beforeEach(() => {
  vi.stubEnv("INTEGRATION_ENCRYPTION_SECRET", randomUUID());
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

function mockDrive() {
  const drive = new MemoDrive(token, owner);
  const items = new Map<string, Record<string, unknown>>();
  const contents = new Map<string, BodyInit>();
  const calls: { url: URL; init: RequestInit }[] = [];
  const mode = { dropUpload: false, dropMove: false, extraPermission: "", inherited: "", shareOnMove: false, omitVersion: false,
    rootHidden: false, rootOwner: permission.id, rootId: root, sameOwner: false, advanced: false };
  const moves = () => calls.filter(({ init }) => init.method === "PATCH");
  const reads = () => calls.filter(({ url }) => url.searchParams.has("alt"));

  vi.stubGlobal("fetch", vi.fn(async (address: string, init: RequestInit) => {
    const url = new URL(address);
    calls.push({ url, init });
    const query = url.searchParams;
    const path = url.pathname.replace(/^\/(upload\/)?drive\/v3\//, "");
    if (path === "about") { return Response.json({ user: { permissionId: permission.id } }); }
    if (path === "files/root") {
      return mode.rootHidden ? new Response(null, { status: 404 }) : Response.json({ id: root });
    }
    if (path === "/drive/v2/about") {
      return Response.json({ permissionId: mode.rootOwner, rootFolderId: mode.rootId });
    }
    if (path === "files/generateIds") { return Response.json({ ids: [folder, file] }); }
    if (path === "files" && !init.method && query.has("q")) {
      const children = query.get("q")!.includes("in parents");
      return Response.json({ files: [...items.values()].filter(row =>
        children ? Array.isArray(row.parents) && row.parents[0] === folder : row.mimeType === "application/vnd.google-apps.folder") });
    }
    if (path === "files" && init.method === "POST") {
      const body = String(init.body);
      const multipart = query.get("uploadType") === "multipart";
      const metadata = JSON.parse(multipart ? body.split("\r\n")[3] : body);
      if (items.has(metadata.id)) { return new Response(null, { status: 409 }); }
      const item = {
        ...metadata, ownedByMe: true, version: "1", shared: false, trashed: false,
        parents: metadata.parents ?? [root],
        owners: [{ permissionId: permission.id }],
      };
      items.set(item.id, item);
      if (multipart) {
        const content = body.split("\r\n").slice(7, -2).join("\r\n");
        contents.set(item.id, content);
        item.size = String(Buffer.byteLength(content));
        item.sha256Checksum = digest(content);
        if (mode.dropUpload) { throw new TypeError("connection closed"); }
      }
      return Response.json(item);
    }
    const [, id, sub] = path.split("/");
    const item = items.get(id);
    if (!item) { return new Response(null, { status: 404 }); }
    if (sub === "permissions") {
      if (query.get("pageToken") === "page+2") {
        return Response.json({ permissions: [{ type: "anyone", role: "reader" }] });
      }
      if (mode.inherited === id) {
        return Response.json({ permissions: [{ ...permission, permissionDetails: [{ inherited: true }] }] });
      }
      if (mode.sameOwner) {
        return Response.json({ permissions: [{ ...permission, permissionDetails: [
          { role: "owner", inherited: false }, { role: "writer", inherited: true },
        ] }] });
      }
      return Response.json({ permissions: [permission], nextPageToken: mode.extraPermission === id ? "page+2" : undefined });
    }
    if (init.method === "PATCH") {
      item.parents = [query.get("addParents")];
      item.version = mode.advanced ? "3" : "2";
      if (mode.shareOnMove) { items.get(folder)!.shared = true; }
      if (mode.dropMove) { throw new TypeError("connection closed"); }
      return Response.json(mode.omitVersion ? {} : { version: "2" });
    }
    if (query.get("alt") === "media") { return new Response(contents.get(id)); }
    return Response.json(item);
  }));

  return { drive, items, contents, calls, mode, moves, reads };
}

async function saved() {
  const mock = mockDrive();
  await mock.drive.ensureFolder(folder);
  await mock.drive.write(folder, file, text);
  mock.calls.length = 0;
  return mock;
}

describe("MemoDrive", () => {
  it("AI 기억은 별도 서명의 JSON으로 저장하고 확인되지 않은 파일을 가져오지 않는다", async () => {
    const { drive, items, reads } = mockDrive();
    const memory = new MemoDrive(token, owner, undefined, "memory");
    const content = JSON.stringify({ approved: true });
    await memory.ensureFolder(folder);
    const version = await memory.write(folder, file, content);
    expect(items.get(folder)?.name).toBe("CoffeeTide · AI 기억");
    expect(items.get(file)).toMatchObject({
      name: "memory-file-id.json", mimeType: "application/json", appProperties: { ctMemo: expect.any(String) },
    });
    expect(await memory.readCommitted(folder, file, version)).toEqual({ text: content, version });
    const count = reads().length;
    await expect(drive.read(folder, file)).rejects.toMatchObject({ code: "permission" });
    await expect(new MemoDrive(token, owner, undefined, "profile").read(folder, file)).rejects.toMatchObject({ code: "permission" });
    await expect(memory.pendingLocation(false, true)).rejects.toMatchObject({ code: "conflict" });
    items.get(folder)!.shared = true;
    await expect(memory.readCommitted(folder, file, version)).rejects.toMatchObject({ code: "permission" });
    expect(reads()).toHaveLength(count);
  });

  it("프로필은 전용 폴더에 JSON으로 쓰고 메모와 파일·폴더 서명을 공유하지 않는다", async () => {
    const { drive, items, calls, reads } = mockDrive();
    const profile = new MemoDrive(token, owner, undefined, "profile");
    const content = serializeProfile({ displayName: "시범", role: "", bio: "🌊", customInstructions: "" });
    expect(await profile.pendingFolder()).toBeNull();
    expect(calls[0].url.searchParams.get("q")).toContain("CoffeeTide · 개인 프로필");
    await profile.ensureFolder(folder);
    expect(items.get(folder)?.name).toBe("CoffeeTide · 개인 프로필");
    const version = await profile.write(folder, file, content);
    expect(items.get(file)).toMatchObject({
      name: "profile-file-id.json", mimeType: "application/json", appProperties: { ctMemo: expect.any(String) },
    });
    const upload = calls.find(call => call.url.pathname.startsWith("/upload/"));
    expect(upload?.init.body).toContain("Content-Type: application/json; charset=UTF-8\r\n\r\n" + content);
    expect(await profile.readCommitted(folder, file, version)).toEqual({ text: content, version });
    const count = reads().length;
    await expect(drive.read(folder, file)).rejects.toMatchObject({ code: "permission", detail: "signature" });
    await expect(new MemoDrive(token, randomUUID(), undefined, "profile").read(folder, file))
      .rejects.toMatchObject({ code: "permission" });
    await expect(profile.pendingLocation(false, true)).rejects.toMatchObject({ code: "conflict" });
    items.get(file)!.mimeType = "text/plain";
    await expect(profile.read(folder, file)).rejects.toMatchObject({ code: "permission" });
    expect(reads()).toHaveLength(count);
  });

  it("기존 메모 폴더를 프로필 폴더로 사용할 수 없다", async () => {
    const { items } = await saved();
    const profile = new MemoDrive(token, owner, undefined, "profile");
    await expect(profile.read(folder, file)).rejects.toMatchObject({ code: "permission", detail: "signature" });
    expect(items.get(folder)?.name).toBe("CoffeeTide · 개인 메모");
    expect(items.get(file)).toMatchObject({ name: "memo-file-id.txt", mimeType: "text/plain" });
  });

  it("저장 후 Drive 버전만 증가한 경우 동일한 서명과 본문을 다시 확인한다", async () => {
    const { drive, items, contents } = await saved();
    const memo = items.get(file)!;
    memo.version = "4";
    await expect(drive.read(folder, file, "2")).rejects.toMatchObject({ code: "conflict" });
    expect(await drive.readCommitted(folder, file, "2")).toEqual({ text, version: "4" });
    await expect(drive.readCommitted(folder, file, "5")).rejects.toMatchObject({ code: "conflict" });
    memo.sha256Checksum = digest("외부 수정");
    await expect(drive.readCommitted(folder, file, "2")).rejects.toMatchObject({ code: "conflict" });
    memo.sha256Checksum = digest(text);
    contents.set(file, text.replace("개인", "변경"));
    await expect(drive.readCommitted(folder, file, "2")).rejects.toMatchObject({ code: "conflict" });
    memo.shared = true;
    await expect(drive.readCommitted(folder, file, "2")).rejects.toMatchObject({ code: "permission" });
  });

  it("확정 위치가 필요한 새 파일은 기록 유실 시 이전 방식으로 자동 승계하지 않는다", async () => {
    const { drive, reads } = await saved();
    await expect(drive.pendingLocation(false, true)).rejects.toMatchObject({ code: "conflict" });
    expect(reads()).toHaveLength(0);
  });

  it("파일 이동과 다운로드 직전 권한이 사라지면 본문을 전송하지 않는다", async () => {
    const { drive, moves, reads, contents } = mockDrive();
    await drive.ensureFolder(folder);
    const expired = async (): Promise<void> => { throw new MemoError("expired"); };
    const guard = vi.fn(expired).mockResolvedValueOnce(undefined);
    const interrupted = new MemoDrive(token, owner, guard);
    await expect(interrupted.write(folder, file, text)).rejects.toMatchObject({ code: "expired" });
    expect(moves()).toHaveLength(0);
    expect(contents.size).toBe(1);
    const version = await drive.write(folder, file, text);
    const count = reads().length;
    await expect(interrupted.read(folder, file, version)).rejects.toMatchObject({ code: "expired" });
    expect(reads()).toHaveLength(count);
    expect(moves()).toHaveLength(1);
  });

  it("이동 응답보다 최신 버전은 재검증하고 중단된 첫 파일 한 개만 복구한다", async () => {
    const { drive, mode, items, contents } = mockDrive();
    await drive.ensureFolder(folder);
    mode.advanced = true;
    expect(await drive.write(folder, file, text)).toBe("3");
    expect(await drive.pendingLocation()).toEqual({ folder, id: file, version: "3" });
    await expect(drive.pendingFolder()).rejects.toMatchObject({ code: "conflict" });
    items.set("other", { id: "other", parents: [folder] });
    await expect(drive.pendingLocation()).rejects.toMatchObject({ code: "conflict" });
    items.delete("other");
    contents.set(file, "변경됨");
    await expect(drive.read(folder, file, "3")).rejects.toMatchObject({ code: "conflict" });
    items.get(file)!.appProperties = {};
    await expect(drive.pendingLocation()).rejects.toMatchObject({ code: "permission" });
  });

  it("첫 저장이 중단되면 같은 계정 서명이 붙은 빈 폴더만 복구한다", async () => {
    const { drive, calls, items, mode } = mockDrive();
    expect(await drive.pendingFolder()).toBeNull();
    await drive.ensureFolder(folder);
    calls.length = 0;
    expect(await drive.pendingFolder()).toBe(folder);
    await expect(new MemoDrive(token, randomUUID()).pendingFolder()).rejects.toMatchObject({ code: "permission" });
    mode.extraPermission = folder;
    await expect(drive.pendingFolder()).rejects.toMatchObject({ code: "permission" });
    mode.extraPermission = "";
    mode.sameOwner = true;
    expect(await drive.pendingFolder()).toBe(folder);
    mode.inherited = folder;
    await expect(drive.pendingFolder()).rejects.toMatchObject({ code: "permission", detail: "inherited" });
    mode.inherited = "";
    items.set(file, { id: file, parents: [folder] });
    await expect(drive.pendingFolder()).rejects.toMatchObject({ code: "conflict" });
    expect(calls.every(call => !call.init.method)).toBe(true);
  });

  it("루트 항목이 404인 최소 권한에서 같은 계정의 루트 ID를 확인해 저장하고 재개한다", async () => {
    const { drive, calls, mode, items } = mockDrive();
    mode.rootHidden = true;
    await drive.ensureFolder(folder);
    const version = await drive.write(folder, file, text);
    expect(await new MemoDrive(token, owner).read(folder, file, version)).toEqual({ text, version });
    const roots = calls.filter(({ url }) => url.pathname === "/drive/v2/about");
    expect(roots).toHaveLength(2);
    expect(roots[0].url.searchParams.get("fields")).toBe("rootFolderId,permissionId");
    for (const { init } of calls.filter(entry => entry.init.method === "POST")) {
      expect(String(init.body)).not.toContain('"parents"');
    }
    items.get(folder)!.parents = ["other"];
    await expect(drive.read(folder, file, version)).rejects.toMatchObject({ code: "permission" });
  });

  it.each(["rootOwner", "rootId"] as const)("루트 대체 조회에서 계정이나 ID가 잘못되면 생성하지 않는다 (%s)", async field => {
    const { drive, calls, mode } = mockDrive();
    mode.rootHidden = true;
    mode[field] = field === "rootOwner" ? "other" : "";
    await expect(drive.ensureFolder(folder)).rejects.toMatchObject({ code: "account" });
    expect(calls.filter(({ init }) => init.method === "POST")).toHaveLength(0);
  });

  it("사전 발급 ID로 비공개 생성하고 메타데이터만 이동한 뒤 새 버전을 별도 파일로 읽는다", async () => {
    const { drive, calls, moves, contents } = mockDrive();
    expect(await drive.allocate(2)).toEqual([folder, file]);
    await drive.ensureFolder(folder);
    await drive.ensureFolder(folder);
    const version = await drive.write(folder, file, text);
    expect(version).toBe("2");
    const next = "한".repeat(21_333) + "!";
    await drive.write(folder, "next-id", next);
    expect(contents.get(file)).toBe(text);
    expect(calls.filter(({ url }) => url.pathname.endsWith("/about"))).toHaveLength(1);
    expect(calls.filter(({ url }) => url.pathname.endsWith("/root"))).toHaveLength(1);
    expect(await new MemoDrive(token, owner).read(folder, "next-id", "2")).toEqual({ text: next, version: "2" });
    expect(await drive.read(folder, file, version)).toEqual({ text, version });

    for (const { url, init } of calls) {
      expect(url.origin).toBe("https://www.googleapis.com");
      expect(init).toMatchObject({
        redirect: "error", cache: "no-store", signal: expect.any(AbortSignal),
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(url.searchParams.has("q")).toBe(false);
      expect(["GET", "POST", "PATCH"]).toContain(init.method ?? "GET");
      if (init.method === "POST") {
        expect(url.searchParams.get("ignoreDefaultVisibility")).toBe("true");
        expect(String(init.body)).toContain(`"parents":["${root}"]`);
      }
      if (url.pathname.startsWith("/upload/")) {
        expect(url.pathname).toBe("/upload/drive/v3/files");
        expect(init.method).toBe("POST");
        const header = new Headers(init.headers).get("Content-Type")!;
        expect(header).toMatch(/^multipart\/related; boundary=/);
        expect(String(init.body).endsWith(`\r\n--${header.split("=")[1]}--\r\n`)).toBe(true);
      }
    }
    expect(moves()).toHaveLength(2);
    for (const { url, init } of moves()) {
      expect(url.searchParams.get("removeParents")).toBe(root);
      expect(url.searchParams.get("addParents")).toBe(folder);
      expect(init.body).toBe("{}");
    }
  });

  it.each(["dropUpload", "dropMove"] as const)("응답이 유실되면 같은 ID로 복구한다 (%s)", async key => {
    const { drive, mode, moves, items, contents } = mockDrive();
    await drive.ensureFolder(folder);
    mode[key] = true;
    await expect(drive.write(folder, file, text)).rejects.toMatchObject({ code: "retry" });
    mode[key] = false;
    expect(await drive.write(folder, file, text)).toBe("2");
    await expect(drive.write(folder, file, "다른 내용")).rejects.toMatchObject({ code: "conflict" });
    expect(moves()).toHaveLength(1);
    expect(contents.get(file)).toBe(text);
    expect(items.size).toBe(2);
  });

  it("동일 ID여도 다른 사용자의 폴더와 파일은 재사용하지 않는다", async () => {
    const { drive, items, moves } = await saved();
    await expect(new MemoDrive(token, randomUUID()).ensureFolder(folder)).rejects.toMatchObject({ code: "permission" });
    items.get(file)!.owners = [{ permissionId: "other" }];
    await expect(drive.write(folder, file, text)).rejects.toMatchObject({ code: "permission" });
    expect(moves()).toHaveLength(0);
  });

  it("업로드 응답 유실 후 Drive 본문이 달라지면 폴더로 이동하지 않는다", async () => {
    const { drive, contents, moves, mode } = mockDrive();
    await drive.ensureFolder(folder);
    mode.dropUpload = true;
    await expect(drive.write(folder, file, text)).rejects.toMatchObject({ code: "retry" });
    contents.set(file, text.replace("개인", "다름"));
    await expect(drive.write(folder, file, text)).rejects.toMatchObject({ code: "conflict" });
    expect(moves()).toHaveLength(0);
  });

  it("이동 결과에 버전이 누락되면 재시도가 필요하다", async () => {
    const { drive, mode } = mockDrive();
    await drive.ensureFolder(folder);
    mode.omitVersion = true;
    await expect(drive.write(folder, file, text)).rejects.toMatchObject({ code: "retry" });
  });

  it("손상된 UTF-8 바이트를 대체 문자로 바꿔 원문과 같다고 판단하지 않는다", async () => {
    const { drive, contents } = mockDrive();
    await drive.ensureFolder(folder);
    const version = await drive.write(folder, file, "\ufffd");
    contents.set(file, new Uint8Array([0xf0, 0x90, 0x80]));
    await expect(drive.read(folder, file, version)).rejects.toMatchObject({ code: "conflict" });
  });

  it.each([
    [folder, { shared: true }], [folder, { parents: ["elsewhere"] }], [folder, { appProperties: {} }],
    [file, { parents: [root] }], [file, { driveId: "shared" }], [file, { trashed: true }],
    [file, { shortcutDetails: { targetId: "other" } }], [file, { mimeType: "application/vnd.google-apps.shortcut" }],
    [file, { owners: [{ permissionId: "other" }] }], [file, { ownedByMe: false }], [file, { appProperties: {} }],
  ] as const)("비공개 소유권이나 앱 서명이 다르면 본문 전에 중단한다 (%s %j)", async (id, change) => {
    const { drive, items, reads } = await saved();
    Object.assign(items.get(id)!, change);
    await expect(drive.read(folder, file)).rejects.toMatchObject({ code: "permission" });
    expect(reads()).toHaveLength(0);
  });

  it.each([folder, file])("권한의 다음 페이지와 상속 여부를 검사한다 (%s)", async id => {
    const { drive, mode, reads, calls } = await saved();
    mode.extraPermission = id;
    await expect(drive.read(folder, file)).rejects.toMatchObject({ code: "permission" });
    expect(calls.some(({ url }) => url.searchParams.get("pageToken") === "page+2")).toBe(true);
    mode.extraPermission = "";
    mode.inherited = id;
    await expect(drive.read(folder, file)).rejects.toMatchObject({ code: "permission" });
    expect(reads()).toHaveLength(0);
  });

  it("폴더가 공유되면 이동 전후 모두 저장 성공을 반환하지 않는다", async () => {
    const { drive, items, mode, moves } = await saved();
    items.get(folder)!.shared = true;
    await expect(drive.write(folder, "next-id", text)).rejects.toMatchObject({ code: "permission" });
    expect(moves()).toHaveLength(0);
    items.get(folder)!.shared = false;
    mode.shareOnMove = true;
    await expect(drive.write(folder, "next-id", text)).rejects.toMatchObject({ code: "permission" });
    expect(moves()).toHaveLength(1);
  });

  it("직접 수정한 버전과 본문, 잘못된 크기를 거부한다", async () => {
    const { drive, items, contents, reads } = await saved();
    const memo = items.get(file)!;
    await expect(drive.read(folder, file, "1")).rejects.toMatchObject({ code: "conflict" });
    memo.size = "64001";
    await expect(drive.read(folder, file)).rejects.toMatchObject({ code: "conflict" });
    expect(reads()).toHaveLength(0);
    memo.size = String(Buffer.byteLength(text));
    for (const altered of [text.replace("개인", "수정"), text + "!", ""]) {
      contents.set(file, altered);
      await expect(drive.read(folder, file)).rejects.toMatchObject({ code: "conflict" });
    }
  });

  it("잘못된 ID와 64,000바이트가 넘는 본문을 전송하지 않는다", async () => {
    const { drive, calls } = mockDrive();
    await expect(drive.read(folder, "../root")).rejects.toMatchObject({ code: "invalid" });
    await expect(drive.write(folder, file, "한".repeat(21_334))).rejects.toMatchObject({ code: "invalid" });
    expect(calls).toHaveLength(0);
  });

  it.each([
    [401, "", "expired", 401], [403, "", "permission", 403], [404, "", "permission", 404],
    [403, "storageQuotaExceeded", "quota", 507], [403, "userRateLimitExceeded", "retry", 429],
    [429, "", "retry", 429], [503, "", "retry", 503],
  ] as const)("Drive 상태 %i %s를 구분하고 응답 원문을 노출하지 않는다", async (status, reason, code, expected) => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error: { message: text, errors: [{ reason }] } }, { status })));
    await expect(new MemoDrive(token, owner).allocate(1)).rejects.toMatchObject({ code, status: expected, message: code });
  });
});
