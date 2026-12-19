import { describe, expect, it, vi } from "vitest";
import type { Assignment } from "./access";
import { assessMemory, authorizedMemories, canReadMemory, closeMemory, memoryDeadline, type Parts } from "./memoryAccess";
import { WorkError, versions } from "./protocol";
import type { MemoryRecord, MemorySource, RunScope } from "./records";
import type { WorkStore } from "./store";

vi.mock("server-only", () => ({}));
vi.mock("./access", () => ({
  allowedSource: vi.fn(),
  recoverableDenial(error: WorkError) {
    if (error.status >= 500) { throw error; }
    return error.code;
  },
}));

const draft: RunScope = {
  operation: "create_document", taskId: "task", boardItemId: "board", agentId: "writer", threadId: "thread",
  agentRevision: 1, expectedVersions: { board: 2, binding: 1, policy: 1 }, excerpts: [],
  memoryRefs: [{ id: "memory", revision: 1 }],
};
const memory: MemoryRecord = {
  memory_id: "memory", task_id: "task", agent_id: "writer", revision: 1, kind: "decision", state: "confirmed",
  content: "발표는 오후 2시", decision_key: "time", thread_id: null, confirmed_by: "member",
  confirmed_at: "2026-01-01T00:00:00.000Z", expires_at: null, allow_model_use: true, reason: null,
};
const source: MemorySource = {
  memory_id: "memory", memory_revision: 1, source_kind: "user", source_id: "memory", source_revision: 1, valid_until: null,
};
const parts: Parts = {
  sources: [source],
  shares: [{ memory_id: "memory", task_id: "task", memory_revision: 1, recipient_agent_id: "reviewer", binding_revision: 2 }],
};

function viewer(id = "writer", revision = 1, task = "task") {
  return { task: { id: task }, agent: { agent_id: id, role: id }, binding: { permissions: ["use_memory"], revision } } as Assignment;
}

function transaction(row = memory, sources = parts.sources) {
  return {
    owner: "member", before: vi.fn(), put: vi.fn(), delete: vi.fn(),
    one: vi.fn(async () => row),
    rows: vi.fn(async (table: string) => table === "work_memory_sources" ? sources : parts.shares),
  } as unknown as WorkStore;
}

describe("업무 기억의 수명과 전송 권한", () => {
  it("같은 업무 안에서 확인한 개정과 현재 공유 대상이 일치해야 한다", () => {
    expect(canReadMemory(memory, parts, viewer("reviewer", 2))).toBe(true);
    expect(canReadMemory(memory, parts, viewer("reviewer", 3))).toBe(false);
    expect(canReadMemory(memory, parts, viewer("reviewer", 2, "other"))).toBe(false);
    expect(canReadMemory({ ...memory, revision: 2 }, parts, viewer("reviewer", 2))).toBe(false);
    expect(canReadMemory({ ...memory, state: "candidate" }, parts, viewer("reviewer", 2))).toBe(false);
  });

  it("요약은 원 담당의 같은 갈래에서만 보인다", () => {
    const summary: MemoryRecord = { ...memory, kind: "summary", thread_id: "thread", decision_key: null };
    expect(canReadMemory(summary, parts, viewer(), "thread")).toBe(true);
    expect(canReadMemory(summary, parts, viewer(), "new")).toBe(false);
    expect(canReadMemory(summary, parts, viewer("reviewer", 2), "thread")).toBe(false);
  });

  it("사용자가 선택한 확인본만 전달한다", async () => {
    const store = transaction();
    const sent = await authorizedMemories(store, viewer(), draft);
    expect(sent.decisions).toEqual([{ id: memory.memory_id, revision: 1, text: memory.content }]);
    const unused = transaction();
    expect((await authorizedMemories(unused, viewer(), { ...draft, memoryRefs: [] })).decisions).toEqual([]);
    expect(unused.one).not.toHaveBeenCalled();
  });

  it.each([
    [{ state: "candidate" }, "MEMORY_FORBIDDEN"], [{ state: "discarded" }, "MEMORY_FORBIDDEN"],
    [{ state: "revoked" }, "MEMORY_FORBIDDEN"], [{ state: "stale" }, "EVIDENCE_CHANGED"],
    [{ allow_model_use: false }, "MEMORY_FORBIDDEN"], [{ confirmed_by: "another" }, "MEMORY_FORBIDDEN"],
    [{ confirmed_at: null }, "MEMORY_FORBIDDEN"], [{ revision: 2 }, "REVISION_CHANGED"],
    [{ expires_at: "2020-05-01T00:00:00Z" }, "MEMORY_EXPIRED"],
  ] as [Partial<MemoryRecord>, string][])("사용할 수 없는 기억 %j은 %s로 거절한다", async (patch, code) => {
    const store = transaction({ ...memory, ...patch });
    await expect(authorizedMemories(store, viewer(), draft)).rejects.toMatchObject({ code });
    expect(store.put).not.toHaveBeenCalled();
  });

  it("원본 변경은 재확인을 요구하고 저장소 장애는 원본 삭제로 처리하지 않는다", async () => {
    const { allowedSource } = await import("./access");
    const item: MemorySource = { ...source, source_kind: "item", source_id: "quote", source_revision: 4 };
    const evidence = { ...parts, sources: [item] };
    const store = transaction(memory, [item]);
    vi.mocked(allowedSource).mockResolvedValueOnce({ version: 5 } as Awaited<ReturnType<typeof allowedSource>>);
    expect((await assessMemory(store, memory, evidence, viewer())).state).toBe("stale");
    vi.mocked(allowedSource).mockRejectedValueOnce(new WorkError(503, "UNAVAILABLE", "잠시 후 재시도"));
    await expect(assessMemory(store, memory, evidence, viewer())).rejects.toMatchObject({ status: 503 });
    expect(store.put).not.toHaveBeenCalled();
    expect(store.delete).not.toHaveBeenCalled();
    vi.mocked(allowedSource).mockRejectedValueOnce(new WorkError(403, "SOURCE_FORBIDDEN", "확인 불가"));
    expect((await assessMemory(store, memory, evidence, viewer())).state).toBe("revoked");
  });

  it("근거가 먼저 만료되면 본문과 공유 정보를 함께 제거한다", () => {
    const deadline = "2026-05-01T12:00:00Z";
    const expiry = memoryDeadline({ ...memory, expires_at: "2026-05-04T12:00:00Z" }, [{ ...source, valid_until: deadline }]);
    expect(expiry).toBe(Date.parse(deadline));
    const store = transaction();
    const closed = closeMemory(store, memory, parts, "expired", "MEMORY_EXPIRED");
    expect(closed.row).toMatchObject({ content: null, allow_model_use: false, revision: 2, confirmed_by: null });
    expect(closed.parts).toEqual({ sources: [], shares: [] });
    expect(store.delete).toHaveBeenCalledTimes(2);
  });

  it("기억 목록은 정렬하고 반복 지정과 개수 초과는 차단한다", () => {
    const a = { id: "a", revision: 4 }, b = { id: "b", revision: 2 };
    expect(versions([b, a], 2)).toEqual([a, b]);
    expect(() => versions([a, a], 2)).toThrow("같은 항목");
    expect(() => versions([b, a], 1)).toThrow("1개 이하");
  });
});
