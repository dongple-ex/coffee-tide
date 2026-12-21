import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { inspectMemory, loadMemory, type Action, type MemoryView } from "./memoryClient";

function fixture() {
  const status = { owner: randomUUID(), connected: true, connection: randomUUID(), enabled: true, epoch: randomUUID() };
  const { owner, connection, epoch } = status;
  const selection = { key: "format", value: "table", days: 7 } as const;
  const approvedAt = Date.now();
  const item = { ...selection, id: randomUUID(), revision: 1, approvedAt, expiresAt: approvedAt + 7 * 86400000 };
  const result = { ...status, ticket: randomUUID(), version: randomUUID(), items: [item], now: approvedAt };
  const old = { ...item, value: "bullets" };
  const records = { ticket: randomUUID(), version: randomUUID(), items: [old], expires: item.expiresAt };
  const view = { status, records };
  const action = { selection, approved: true } as const;
  const api = vi.fn(async (_url: string, init: RequestInit) =>
    Response.json(init.method === "GET" ? { ...status, version: result.version } : result));
  vi.stubGlobal("fetch", api);
  const controller = new AbortController();
  const run = (previous: MemoryView = view, operation: Action = "open") => loadMemory(previous, operation, controller.signal);
  return { status, api, action, view, result, run, controller, binding: { owner, connection, epoch } };
}

afterEach(() => { vi.unstubAllGlobals(); });

describe("AI 기억의 동의와 세션 보호", () => {
  it("기억이 꺼져 있으면 상태 외에 Drive 조회를 요청하지 않는다", async () => {
    const { run, status, api } = fixture();
    status.enabled = false;
    expect(await run({})).toEqual({ status });
    expect(api).toHaveBeenCalledTimes(1);
    expect(api.mock.calls[0][1]).toMatchObject({ cache: "no-store", method: "GET" });
  });

  it("활성화 후 새 동의 순번으로만 읽는다", async () => {
    const { status, binding, api, run, result } = fixture();
    const disabled = { ...status, epoch: "off", enabled: false };
    api.mockResolvedValueOnce(Response.json(disabled)).mockResolvedValueOnce(Response.json(status));
    const response = await run({ status: disabled }, "enable");
    expect(response.records?.items).toEqual(result.items);
    const writes = api.mock.calls.filter(([, init]) => init.method === "POST");
    expect(writes.map(([, init]) => JSON.parse(String(init.body)))).toEqual([
      { ...binding, epoch: "off", action: "enable" }, { ...binding, action: "read" },
    ]);
  });

  it("Drive가 끊겨도 기억 동의를 철회할 수 있으며 이전 목록은 지운다", async () => {
    const { status, api, run } = fixture();
    const paused = { ...status, connected: false, connection: null };
    const off = { ...paused, enabled: false, epoch: randomUUID() };
    api.mockResolvedValueOnce(Response.json(paused)).mockResolvedValueOnce(Response.json(off));
    expect(await run({ status: paused }, "disable")).toEqual({ status: off });
    expect(api).toHaveBeenCalledTimes(2);
    expect(JSON.parse(String(api.mock.calls[1][1].body))).toMatchObject({ action: "disable", connection: null });
  });

  it.each(["owner", "connection", "epoch"] as const)("저장 전 %s 불일치 시 요청을 차단한다", async key => {
    const { status, view, api, action, run } = fixture();
    api.mockResolvedValueOnce(Response.json({ ...status, [key]: randomUUID() }));
    const result = await run(view, action);
    expect(result.issue).toBeDefined();
    expect(result.records).toBeUndefined();
    expect(api.mock.calls.every(([, init]) => init.method === "GET")).toBe(true);
  });

  it("읽은 직후 다른 계정으로 전환되면 본문을 표시하지 않는다", async () => {
    const { status, api, run, result } = fixture();
    api.mockResolvedValueOnce(Response.json(status)).mockResolvedValueOnce(Response.json(result))
      .mockResolvedValueOnce(Response.json({ ...status, owner: randomUUID() }));
    expect(await run()).toEqual({ issue: "account" });
  });

  it("만료한 항목은 서버가 응답해도 표시하지 않는다", async () => {
    const { run, result } = fixture();
    result.now = result.items[0].expiresAt;
    const loaded = await run();
    expect(loaded.records?.items).toEqual([]);
    expect(loaded.records?.expires).toBeNull();
  });

  it("승인하기 전에는 PUT을 보내지 않는다", async () => {
    const { run, action, view, api } = fixture();
    const result = await run(view, { ...action, approved: false } as unknown as Action);
    expect(result.issue).toBe("invalid");
    expect(api.mock.calls.every(([, init]) => init.method === "GET")).toBe(true);
  });

  it("선택한 한 항목만 전송하고 새 버전과 실제 결과를 확인한다", async () => {
    const { run, action, view, api, binding, result, status } = fixture();
    api.mockResolvedValueOnce(Response.json({ ...status, version: view.records.version }));
    const response = await run(view, action);
    expect(response.saved).toBe(true);
    expect(response.records?.items).toEqual(result.items);
    const puts = api.mock.calls.filter(([, init]) => init.method === "PUT");
    expect(puts).toHaveLength(1);
    const [url, init] = puts[0];
    expect(url).toBe("/api/drive-memo/memory");
    expect(init.headers).toEqual({ "Content-Type": "application/json", "X-CoffeeTide-Memo": "1" });
    expect(JSON.parse(String(init.body))).toEqual({ ...binding, ...action, ticket: view.records.ticket, version: view.records.version });
  });

  it("경합하면 이전 저장 표식을 버리고 새 확인을 요구한다", async () => {
    const { status, api, view, action, run } = fixture();
    api.mockResolvedValueOnce(Response.json({ ...status, version: view.records.version }))
      .mockResolvedValueOnce(Response.json({ error: "conflict" }, { status: 409 }));
    expect(await run(view, action)).toEqual({ status, issue: "conflict" });
    expect(api.mock.calls.filter(([, init]) => init.method === "PUT")).toHaveLength(1);
  });

  it("다른 기기에서 철회한 동의는 상태 확인으로 감지하고 추가 조회하지 않는다", async () => {
    const { status, api, controller } = fixture();
    api.mockResolvedValueOnce(Response.json({ ...status, epoch: randomUUID(), enabled: false }));
    expect(await inspectMemory(status, controller.signal)).toBe("changed");
    expect(api).toHaveBeenCalledTimes(1);
  });

  it("수정 직전에 다른 기기가 먼저 저장하면 이전 승인으로 전송하지 않는다", async () => {
    const { run, view, action, api } = fixture();
    const response = await run(view, action);
    expect(response.issue).toBe("conflict");
    expect(response.records).toBeUndefined();
    expect(api.mock.calls.every(([, init]) => init.method === "GET")).toBe(true);
  });

  it.each(["조회", "저장"])("%s 직후 다른 기기가 저장한 경우 응답 본문을 노출하지 않는다", async operation => {
    const { run, view, action, api, status, result } = fixture();
    api.mockResolvedValueOnce(Response.json({ ...status, version: view.records.version }))
      .mockResolvedValueOnce(Response.json(result))
      .mockResolvedValueOnce(Response.json({ ...status, version: randomUUID() }));
    const response = await run(view, operation === "조회" ? "open" : action);
    expect(response.issue).toBe("conflict");
    expect(response.records).toBeUndefined();
    expect(response.saved).toBeUndefined();
  });

  it("주기 및 포커스 확인에서 현재 버전이 바뀌거나 사라지면 다시 열도록 요청한다", async () => {
    const { status, controller, api, result } = fixture();
    const inspect = (version: string | null) => inspectMemory(status, controller.signal, version);
    expect(await inspect(result.version)).toBeUndefined();
    expect(await inspect(null)).toBe("conflict");
    api.mockResolvedValueOnce(Response.json({ ...status, version: null }));
    expect(await inspect(result.version)).toBe("conflict");
    api.mockResolvedValueOnce(Response.json(status));
    expect(await inspect(null)).toBe("conflict");
    expect(api.mock.calls.every(([, init]) => init.method === "GET")).toBe(true);
  });
});
