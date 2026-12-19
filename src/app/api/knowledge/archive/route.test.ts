import { randomBytes, randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CanvasDocument } from "@/lib/canvas/types";
import { createCanvasArchive, type KnowledgeArchiveDocument } from "@/lib/knowledge/archive";
import { archiveCanvasDocument } from "@/lib/knowledge/archiveClient";
import { POST } from "./route";

const mocks = vi.hoisted(() => ({
  auth: vi.fn(), rpc: vi.fn(), drive: vi.fn(), write: vi.fn(), persist: vi.fn(),
  local: new Map<string, KnowledgeArchiveDocument>(),
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/server", () => ({ requireSupabaseUser: mocks.auth }));
vi.mock("@/lib/knowledge/archiveDrive", () => ({
  runGoogleDriveCall: mocks.drive, persistDriveSession: mocks.persist,
}));
vi.mock("@/lib/knowledge/archiveDb", () => ({
  getArchiveDocument: async (scope: string, id: string) => structuredClone(mocks.local.get(scope + "/" + id) ?? null),
  saveArchiveToIndexedDb: async (scope: string, doc: KnowledgeArchiveDocument) => {
    mocks.local.set(scope + "/" + doc.id, structuredClone(doc));
  },
}));

const owner = randomUUID();
const options = { ownerScope: "archive-user", ownerId: owner, saveToDrive: true };
const file = { id: randomUUID(), webViewLink: "https://drive.example.invalid/" + randomUUID() };
const document: CanvasDocument = {
  id: "canvas-test", title: "일반 문서", type: "doc", content: "보관할 본문",
  createdAt: "2026-12-14T01:00:00.000Z", updatedAt: "2026-12-14T02:00:00.000Z",
};
const request = (body: string) => new NextRequest("https://test.invalid/api/knowledge/archive", { method: "POST", body });
const login = (id: string) => mocks.auth.mockResolvedValue({ ok: true, user: { id }, supabase: { rpc: mocks.rpc } });
const failCloud = () => mocks.rpc.mockResolvedValueOnce({ error: { message: "temporary" } });
const failDrive = () => mocks.drive.mockResolvedValueOnce({ status: "failed", sessionChanged: false });
const deliver = vi.fn(async (url: string, init: RequestInit) => {
  if (url !== "/api/knowledge/archive" || typeof init.body !== "string") { throw new Error("외부 요청 차단"); }
  return POST(request(init.body));
});

describe("일반 문서 외부 보관 재시도", () => {
  beforeEach(() => {
    vi.stubEnv("SESSION_ENCRYPTION_SECRET", randomBytes(32).toString("hex"));
    vi.stubEnv("INTEGRATION_ENCRYPTION_SECRET", "");
    vi.stubGlobal("fetch", deliver);
    login(owner);
    mocks.rpc.mockResolvedValue({ error: null, data: { version: 1 } });
    mocks.drive.mockImplementation(async operation => ({
      status: "ok", value: await operation({ saveArchiveMarkdown: mocks.write }), sessionChanged: false,
    }));
    mocks.write.mockResolvedValue(file);
    mocks.persist.mockResolvedValue(false);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
    mocks.local.clear();
  });

  it("Drive 성공 뒤 색인 실패는 검색 색인만 다시 저장한다", async () => {
    failCloud();
    const first = await archiveCanvasDocument(document, options);
    expect(first.locations).toEqual({ local: true, cloud: false, drive: true });
    const retry = await archiveCanvasDocument(document, options);
    expect(retry.locations).toEqual({ local: true, cloud: true, drive: true });
    expect(mocks.write).toHaveBeenCalledTimes(1);
    expect(mocks.rpc).toHaveBeenCalledTimes(2);
    expect(mocks.rpc.mock.calls[1][1].p_archive).toMatchObject({
      contentProvider: "google_drive", driveFileId: file.id, driveUrl: file.webViewLink, content: "",
    });
    expect(retry.archive.content).toBe(document.content);
  });

  it("색인 성공 뒤 Drive 실패는 기존 색인을 재등록하지 않는다", async () => {
    failDrive();
    const first = await archiveCanvasDocument(document, options);
    expect(first.locations).toEqual({ local: true, cloud: true, drive: false });
    const retry = await archiveCanvasDocument(document, options);
    expect(retry.locations).toEqual({ local: true, cloud: true, drive: true });
    expect(mocks.drive).toHaveBeenCalledTimes(2);
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
    expect(mocks.rpc.mock.calls[0][1].p_archive).toMatchObject({ contentProvider: "supabase", content: document.content });
  });

  it("색인 장애가 이어지고 연결이 끊겨도 Drive 성공 기록을 유지한다", async () => {
    mocks.rpc.mockRejectedValueOnce(new Error("offline"));
    await archiveCanvasDocument(document, options);
    deliver.mockRejectedValueOnce(new Error("offline"));
    expect((await archiveCanvasDocument(document, options)).locations.local).toBe(true);
    failCloud();
    expect((await archiveCanvasDocument(document, options)).locations.drive).toBe(true);
    const result = await archiveCanvasDocument(document, options);
    expect(result.locations).toEqual({ local: true, cloud: true, drive: true });
    expect(mocks.write).toHaveBeenCalledTimes(1);
    expect(mocks.rpc).toHaveBeenCalledTimes(3);
    expect(mocks.local.values().next().value).not.toHaveProperty("archiveRetry");
  });

  it("Drive 인증이 만료되어도 검색 저장 성공을 다음 시도에서 유지한다", async () => {
    mocks.drive.mockResolvedValueOnce({ status: "auth_expired", sessionChanged: false });
    expect((await archiveCanvasDocument(document, options)).driveStatus).toBe("auth_expired");
    failDrive();
    expect((await archiveCanvasDocument(document, options)).locations.cloud).toBe(true);
    const result = await archiveCanvasDocument(document, options);
    expect(result.locations).toEqual({ local: true, cloud: true, drive: true });
    expect(mocks.drive).toHaveBeenCalledTimes(3);
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
  });

  it.each([{ content: "변경한 본문" }, { title: "새 제목" }, { type: "report" as const }])(
    "내용이 변경된 문서는 재시도 기록을 사용하지 않는다 %j", async change => {
      failCloud();
      await archiveCanvasDocument(document, options);
      await archiveCanvasDocument({ ...document, ...change }, options);
      expect(mocks.write).toHaveBeenCalledTimes(2);
      expect(mocks.rpc).toHaveBeenCalledTimes(2);
      expect(JSON.parse(String(deliver.mock.calls[1][1].body))).not.toHaveProperty("retryReceipt");
    });

  it("같은 로컬 범위라도 로그인 사용자가 다르면 이전 영수증을 전달하지 않는다", async () => {
    failDrive();
    await archiveCanvasDocument(document, options);
    const another = randomUUID();
    login(another);
    await archiveCanvasDocument(document, { ...options, ownerId: another });
    expect(mocks.rpc).toHaveBeenCalledTimes(2);
    expect(JSON.parse(String(deliver.mock.calls[1][1].body))).not.toHaveProperty("retryReceipt");
  });

  it("로그인 계정이 바뀌었으면 외부 쓰기 전에 중단한다", async () => {
    login(randomUUID());
    await expect(archiveCanvasDocument(document, options)).rejects.toThrow("계정이 변경");
    expect(mocks.drive).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("게스트는 외부 요청을 보내지 않는다", async () => {
    const guest = await archiveCanvasDocument(document, { ownerId: "guest", ownerScope: "guest", saveToDrive: true });
    expect(guest.locations).toEqual({ local: true, cloud: false, drive: false });
    expect(deliver).not.toHaveBeenCalled();
    expect(mocks.local.size).toBe(1);
  });

  it("다른 계정·문서·본문·변조 영수증에 대해 성공으로 건너뛰지 않는다", async () => {
    const source = createCanvasArchive(document).document;
    const input = { document: source, saveToDrive: true, ownerId: owner };
    failCloud();
    const first = await POST(request(JSON.stringify(input)));
    const { retryReceipt } = await first.json();
    expect(typeof retryReceipt).toBe("string");
    expect(retryReceipt).not.toContain(file.id);
    expect(retryReceipt).not.toContain(source.content);
    const damaged = (retryReceipt.startsWith("a") ? "b" : "a") + retryReceipt.slice(1);
    const different = createCanvasArchive({ ...document, id: "other" }).document;
    for (const body of [
      { ...input, retryReceipt: damaged },
      { ...input, retryReceipt, document: different },
      { ...input, retryReceipt, document: { ...source, content: "변경", contentHash: source.contentHash } },
      { ...input, retryReceipt, document: { ...source, version: source.version + 1 } },
    ]) {
      const response = await POST(request(JSON.stringify(body)));
      expect(response.status).toBe(409);
      expect((await response.json()).code).toBe("INVALID_ARCHIVE_RETRY");
    }
    const other = randomUUID();
    login(other);
    const response = await POST(request(JSON.stringify({ ...input, ownerId: other, retryReceipt })));
    expect(response.status).toBe(409);
    expect(mocks.write).toHaveBeenCalledTimes(1);
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
  });

  it("재시도에서 Client쪽 파일 ID와 주소를 버리고 서버가 확인한 Drive 정보만 사용한다", async () => {
    const source = createCanvasArchive(document).document;
    const input = { document: source, saveToDrive: true, ownerId: owner };
    failCloud();
    const { retryReceipt } = await (await POST(request(JSON.stringify(input)))).json();
    const edited = { ...source, driveFileId: "forged", driveUrl: "https://other.invalid/untrusted" };
    const retry = await POST(request(JSON.stringify({ ...input, document: edited, retryReceipt })));
    expect(retry.status).toBe(200);
    expect(mocks.rpc.mock.calls[1][1].p_archive).toMatchObject({
      driveFileId: file.id, driveUrl: file.webViewLink, contentProvider: "google_drive",
    });
    expect(mocks.write).toHaveBeenCalledTimes(1);
    const clean = await POST(request(JSON.stringify({ ...input, document: edited, saveToDrive: false })));
    expect(clean.status).toBe(200);
    const stored = mocks.rpc.mock.calls[2][1].p_archive;
    expect(stored.contentProvider).toBe("supabase");
    expect(stored.driveFileId).toBeUndefined();
    expect(stored.driveUrl).toBeUndefined();
  });
});
