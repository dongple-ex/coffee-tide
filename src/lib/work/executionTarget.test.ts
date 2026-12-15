import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET, POST } from "@/app/api/work-runs/[...parts]/route";
import { GET as list } from "@/app/api/work-runs/route";
import { claim, execute, finish, renew } from "./executor";
import { WorkStore } from "./store";
import type { Run } from "./records";

const mocks = vi.hoisted(() => ({
  schedule: vi.fn(), prepare: vi.fn(), board: vi.fn(), write: vi.fn(), filter: vi.fn(), auth: vi.fn(),
}));
vi.mock("server-only", () => ({}));
vi.mock("next/server", async importOriginal => ({ ...await importOriginal<typeof import("next/server")>(), after: mocks.schedule }));
vi.mock("../supabase/server", () => ({ requireSupabaseUser: mocks.auth }));
vi.mock("./access", () => ({ taskBoard: mocks.board }));
vi.mock("./context", () => ({ approvedRequest: mocks.prepare }));
vi.mock("./store", async importOriginal => ({
  ...await importOriginal<typeof import("./store")>(),
  transaction: async (_owner: string, handler: (store: WorkStore, limits: object) => unknown) =>
    ({ value: await handler(tx, { active_run_id: active, queued_count: rows.length }) }),
}));

function fake(id: string, device = false) {
  return {
    run_id: id, request_id: "request-" + id, task_id: "task", board_item_id: "board", agent_id: "writer",
    scope: { operation: "create_document", ...(device ? { executionTarget: "device" } : {}) },
    operation: "create_document", status: "queued", revision: 1, attempt: 0,
    created_at: new Date().toISOString(), available_at: new Date(device ? 0 : 1).toISOString(),
    prompt: "do-not-return", lease_id: null, lease_until: null,
  };
}

let rows: ReturnType<typeof fake>[];
let tx: WorkStore;
let active: string | null;
const params = (...parts: string[]) => ({ params: Promise.resolve({ parts }) });
const request = (path: string, method = "GET") => new Request("https://example.invalid/api/work-runs/" + path, {
  method, headers: { "x-ct-owner": "test", "Content-Type": "application/json" }, body: method === "POST" ? "{}" : undefined,
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("WORK_CANVAS_USERS", "test");
  mocks.auth.mockResolvedValue({ ok: true, user: { id: "test" } });
  mocks.board.mockResolvedValue({ item: {} });
  rows = [fake("pc", true), fake("server")];
  active = null;
  const db = {
    from() {
      let selected = rows;
      return {
        select() { return this; },
        eq(key: string, value: unknown) { return this.match({ [key]: value }); },
        match(filter: Record<string, unknown>) {
          selected = selected.filter(row => Object.entries(filter).every(([key, value]) =>
            key === "user_id" ? value === "test" : row[key as keyof typeof row] === value));
          return this;
        },
        or(condition: string) {
          mocks.filter(condition);
          selected = selected.filter(row => !row.scope.executionTarget);
          return this;
        },
        order() { return this; },
        limit(count: number) { return { data: selected.slice(0, count), error: null }; },
      };
    },
  };
  tx = new WorkStore("test", db as never);
  vi.spyOn(tx, "put").mockImplementation(mocks.write);
});

afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe("서버와 PC의 실행 범위", () => {
  it("먼저 들어온 PC 대기를 건너뛰고 서버 요청만 선점한다", async () => {
    expect(await claim("test")).toMatchObject({ run_id: "server", status: "claimed", attempt: 1 });
    expect(mocks.filter).toHaveBeenCalledWith("scope->executionTarget.is.null,scope->>executionTarget.eq.server");
    expect(mocks.write).toHaveBeenCalledTimes(1);
  });

  it("서버 요청이 없으면 기기 대기 상태를 변경하지 않는다", async () => {
    rows = [fake("pc", true)];
    expect(await claim("test")).toBeNull();
    expect(mocks.write).not.toHaveBeenCalled();
  });

  it.each(["claimed", "running"])("기기의 만료된 %s 처리를 서버가 인수하지 않는다", async status => {
    active = "pc";
    Object.assign(rows[0], { status, attempt: 1, lease_id: "lease", lease_until: new Date(0).toISOString() });
    expect(await claim("test")).toBeNull();
    expect(mocks.write).not.toHaveBeenCalled();
  });

  it("기기 처리권이 같아도 서버 전송과 갱신, 결과 확정을 거부한다", async () => {
    const worker = Object.assign(rows[0], { status: "claimed", attempt: 1, lease_id: "lease",
      lease_until: new Date(Date.now() + 60000).toISOString() }) as unknown as Run;
    expect(await execute("test", worker)).toBe(false);
    worker.status = "running";
    expect(await renew("test", worker)).toBe(false);
    expect(await finish("test", worker, { failure: "OFFLINE", unknown: true })).toBe(false);
    expect(mocks.prepare).not.toHaveBeenCalled();
    expect(mocks.write).not.toHaveBeenCalled();
  });

  it("기존 서버 실행 중 임대 만료는 미확인으로 남긴다", async () => {
    active = "server";
    Object.assign(rows[1], { status: "running", lease_id: "lease", lease_until: new Date(0).toISOString() });
    expect(await claim("test")).toBe("released");
    expect(mocks.write).toHaveBeenCalledWith("work_agent_runs", expect.objectContaining({ status: "unknown" }));
  });

  it("목록·상세에서 PC 대기만 보이면 실행 예약 없이 조회한다", async () => {
    rows = [fake("pc", true)];
    const results = await Promise.all([list(request("?taskId=task")), GET(request("pc"), params("pc"))]);
    expect(results.map(r => r.status)).toEqual([200, 200]);
    expect(mocks.schedule).not.toHaveBeenCalled();
  });

  it("재개와 기존 서버 상세 조회의 예약은 보존한다", async () => {
    expect((await GET(request("server"), params("server"))).status).toBe(200);
    expect((await POST(request("resume", "POST"), params("resume"))).status).toBe(200);
    expect(mocks.schedule).toHaveBeenCalledTimes(2);
  });

  it.each(["pc", "server"])("상태만 조회하면 %s 요청을 재개하거나 본문을 노출하지 않는다", async id => {
    const result = await GET(request(id + "/status"), params(id, "status"));
    expect(result.status).toBe(200);
    expect(result.headers.get("Cache-Control")).toContain("no-store");
    expect(await result.json()).toEqual({ runId: id, requestId: "request-" + id, revision: 1,
      executionTarget: id === "pc" ? "device" : "server", status: "queued", cancelRequestedAt: null });
    expect(mocks.board).toHaveBeenCalledWith(tx, "task", "board");
    expect(mocks.schedule).not.toHaveBeenCalled();
    expect(mocks.write).not.toHaveBeenCalled();
  });

  it("다른 계정, 알 수 없는 실행, 본문 요청을 거부한다", async () => {
    const status = (id: string, query = "") => GET(request(id + "/status" + query), params(id, "status"));
    expect((await status("missing")).status).toBe(404);
    expect((await status("pc", "?includeBoard=1")).status).toBe(422);
    mocks.auth.mockResolvedValue({ ok: true, user: { id: "other" } });
    expect((await status("pc")).status).toBe(401);
    expect(mocks.schedule).not.toHaveBeenCalled();
  });
});
