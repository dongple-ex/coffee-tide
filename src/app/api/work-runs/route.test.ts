import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "./route";

const mocks = vi.hoisted(() => ({
  after: vi.fn(), auth: vi.fn(), transaction: vi.fn(), execute: vi.fn(), recover: vi.fn(), taskBoard: vi.fn(),
}));
vi.mock("server-only", () => ({}));
vi.mock("next/server", async original => ({ ...await original<typeof import("next/server")>(), after: mocks.after }));
vi.mock("@/lib/supabase/server", () => ({ requireSupabaseUser: mocks.auth }));
vi.mock("@/lib/work/store", async original => ({ ...await original<typeof import("@/lib/work/store")>(), transaction: mocks.transaction }));
vi.mock("@/lib/work/executor", () => ({ processRequests: mocks.execute }));
vi.mock("@/lib/work/attach", () => ({ recoverDocuments: mocks.recover }));
vi.mock("@/lib/work/access", () => ({ taskBoard: mocks.taskBoard }));
vi.mock("@/lib/work/context", () => ({ scopeInput: async () => ({ changed: false }) }));

const scope = "taskId=task&boardItemId=board&operation=create_document";
const filters = scope + "&agentId=writer";
const request = (query: string, owner = "test") => new Request("https://example.invalid/api/work-runs?" + query, {
  headers: { "x-ct-owner": owner },
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.auth.mockResolvedValue({ ok: true, user: { id: "test" } });
  mocks.taskBoard.mockResolvedValue({ item: {} });
  mocks.transaction.mockImplementation(async (owner, run) => {
    const base = { user_id: "test", task_id: "task", board_item_id: "board", agent_id: "writer",
      operation: "create_document", scope: { operation: "create_document" }, revision: 1, prompt: "private-prompt" };
    const queued = { ...base, run_id: "one", request_id: "first", status: "queued" };
    let rows = [queued, { ...base, run_id: "two", request_id: "second", status: "succeeded" },
      { ...queued, agent_id: "other" }, { ...queued, board_item_id: "other" }, { ...queued, task_id: "other" },
      { ...queued, operation: "review" }, { ...queued, user_id: "other" }];
    const db = {
      from() { return this; },
      select() { return this; },
      eq(key: keyof typeof queued, value: string) { rows = rows.filter(row => row[key] === value); return this; },
      order() { return this; },
      limit(count: number) { return { data: rows.slice(0, count), error: null }; },
    };
    const one = async () => ({ kind: "document", state: "pending", body: "private-output", revision: 1,
      expires_at: new Date(Date.now() + 60_000).toISOString() });
    return { value: await run({ owner, db, one }, { queued_count: 1 }) };
  });
});

describe("업무 실행 목록 조회", () => {
  it("statusOnly=1은 대기 작업과 미첨부 문서를 조회해도 실행이나 복구를 예약하지 않는다", async () => {
    const response = await GET(request(filters + "&statusOnly=1"));
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toContain("no-store");
    const result = await response.json();
    expect(result).toMatchObject({ items: [
      { runId: "one", requestId: "first", status: "queued" },
      { runId: "two", requestId: "second", output: { state: "pending" } },
    ], nextCursor: null });
    expect(JSON.stringify(result)).not.toMatch(/private-prompt|private-output/);
    expect(mocks.taskBoard).toHaveBeenCalledTimes(2);
    expect(mocks.after).not.toHaveBeenCalled();
    expect(mocks.execute).not.toHaveBeenCalled();
    expect(mocks.recover).not.toHaveBeenCalled();
  });

  it("담당자 조건 없이도 같은 업무와 보드의 문서 생성 요청만 조회한다", async () => {
    const response = await GET(request(scope + "&statusOnly=1"));
    expect(response.status).toBe(200);
    expect((await response.json()).items).toMatchObject([{ agentId: "writer" }, { agentId: "writer" }, { agentId: "other" }]);
    expect(mocks.after).not.toHaveBeenCalled();
  });

  it("기존 목록 조회는 서버 작업 실행과 문서 복구를 예약한다", async () => {
    expect((await GET(request(filters))).status).toBe(200);
    expect(mocks.after).toHaveBeenCalledTimes(2);
    for (const [callback] of mocks.after.mock.calls) { await callback(); }
    expect(mocks.execute).toHaveBeenCalledWith("test");
    expect(mocks.recover).toHaveBeenCalledWith("test", ["two"]);
  });

  it("다른 계정으로 조회하면 저장소 접근 전에 거부한다", async () => {
    expect((await GET(request(filters + "&statusOnly=1", "other"))).status).toBe(401);
    expect(mocks.transaction).not.toHaveBeenCalled();
    expect(mocks.after).not.toHaveBeenCalled();
  });

  it.each([["statusOnly=1&statusOnly=0", 400], ["statusOnly=0", 422], ["statusOnly=1&requestId=first", 422]] as const)(
    "잘못된 조건 %s은 실행 없이 거부한다", async (query, status) => {
      expect((await GET(request(filters + "&" + query))).status).toBe(status);
      expect(mocks.after).not.toHaveBeenCalled();
    });
});
