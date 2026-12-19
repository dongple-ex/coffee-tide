import { afterEach, describe, expect, it, vi } from "vitest";
import type { WorkRun } from "./client";
import { draftRequest } from "./draftClient";
import {
  changeTracker, checkChoices, directory, discardMemory, eligibleMemory, evidenceRefs,
  memories, saveMemory, validateChoices, type WorkAgent, type WorkMemory,
} from "./memoryClient";

const scope = { owner: "ownerA", taskId: "taskA", boardItemId: "boardA" };
const writer: WorkAgent = {
  name: "작성 담당", role: "writer", status: "active", bindingStatus: "active", available: true,
  agentId: "writer", agentRevision: 2, bindingRevision: 3, policyVersion: 1, executor: "kanana",
  sourceRefs: [], sourceIds: [], permissions: ["draft", "suggest", "use_memory"], memoryEnabled: true,
};
const reviewer: WorkAgent = { ...writer, role: "reviewer", agentId: "reviewer", permissions: ["review", "use_memory"] };
const decision: WorkMemory = {
  memoryId: "decision", taskId: "taskA", agentId: "writer", revision: 2, kind: "decision", decisionKey: "date",
  sourceRefs: [], sharedWithAgentIds: [], content: "확인된 일정", state: "confirmed", allowModelUse: true, usable: true,
};
const summary: WorkMemory = { ...decision, kind: "summary", memoryId: "summary", threadId: "thread1" };
const ref = { id: "decision", revision: 2 };
const signal = new AbortController().signal;

afterEach(() => { vi.unstubAllGlobals(); });

describe("업무 결정과 갈래별 요약", () => {
  it("담당의 업무 기억 참고 권한과 결정의 전송 동의를 각각 확인한다", () => {
    expect(eligibleMemory(decision, writer)).toBe(true);
    for (const state of ["candidate", "revoked", "stale", "expired", "discarded"] as const) {
      expect(eligibleMemory({ ...decision, state }, writer)).toBe(false);
    }
    expect(eligibleMemory(decision, { ...writer, permissions: ["draft"] })).toBe(false);
    expect(eligibleMemory({ ...decision, allowModelUse: false }, writer)).toBe(false);
    expect(eligibleMemory({ ...decision, usable: false }, writer)).toBe(false);
    expect(eligibleMemory(decision, reviewer)).toBe(false);
    expect(eligibleMemory({ ...decision, sharedWithAgentIds: ["reviewer"] }, reviewer)).toBe(true);
    expect(eligibleMemory({ ...summary, sharedWithAgentIds: ["reviewer"] }, reviewer, "thread1")).toBe(false);
  });

  it("기존 갈래를 선택한 작성 담당만 해당 요약을 선택하고 다른 갈래에서는 사용하지 않는다", async () => {
    const choice = { threadId: "thread1", refs: [{ id: "summary", revision: 2 }] };
    validateChoices([summary], writer, choice);
    expect(() => validateChoices([summary], writer, { refs: choice.refs })).toThrow();
    expect(() => validateChoices([summary], writer, { ...choice, threadId: "thread2" })).toThrow();
    const input = { prompt: "일정 문서" };
    const first = await draftRequest(scope, 4, writer, [], input, undefined, choice);
    expect(first.grant.threadId).toBe("thread1");
    expect(first.grant.memoryRefs).toEqual(choice.refs);
    expect(first.submit("grant").memoryRefs).toEqual(choice.refs);
    const next = await draftRequest(scope, 4, writer, [], { ...input, pending: first.identity });
    expect(next.identity.requestId).not.toEqual(first.identity.requestId);
    expect(next.grant.threadId).not.toEqual("thread1");
    expect(next.grant).not.toHaveProperty("memoryRefs");
  });

  it("선택 후에 개정이 달라진 결정, 중복, 결정 11건 또는 요약 2건을 거절한다", () => {
    expect(() => validateChoices([decision], writer, { refs: [ref, ref] })).toThrow();
    expect(() => validateChoices([{ ...decision, revision: 3 }], writer, { refs: [ref] })).toThrow();
    for (const rows of [
      Array.from({ length: 11 }, (_, index) => ({ ...decision, memoryId: String(index) })),
      [summary, { ...summary, memoryId: "summary2" }],
    ]) {
      const refs = rows.map(row => ({ id: row.memoryId, revision: row.revision }));
      expect(() => validateChoices(rows, writer, { refs, threadId: "thread1" })).toThrow();
    }
  });

  it("현재 업무와 담당으로 전체 페이지를 조회하고 다른 업무와 비공개 기억을 배제한다", async () => {
    const shared = { ...decision, sharedWithAgentIds: ["reviewer"] };
    const fetcher = vi.fn()
      .mockResolvedValueOnce(Response.json({ items: [decision, summary, { ...shared, taskId: "B" }], nextCursor: "next" }))
      .mockResolvedValueOnce(Response.json({ items: [shared] }))
      .mockResolvedValueOnce(Response.json({ items: [writer], nextCursor: "next", memoryEnabled: true }))
      .mockResolvedValueOnce(Response.json({ items: [reviewer], memoryEnabled: true, hasMemories: true }));
    vi.stubGlobal("fetch", fetcher);
    expect(await memories(scope, reviewer, signal)).toEqual([shared]);
    expect(fetcher.mock.calls[1][0]).toContain("taskId=taskA&agentId=reviewer&cursor=next");
    expect(await directory(scope, signal)).toEqual({ items: [writer, reviewer], memoryEnabled: true, hasMemories: true });
    for (const [, request] of fetcher.mock.calls) {
      expect(request).toMatchObject({ cache: "no-store", headers: { "x-ct-owner": scope.owner } });
    }
  });

  it("근거를 선택한 요청은 매번 다시 조회하며 일시 장애와 권한 철회를 무시하지 않는다", async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(Response.json({ items: [decision] }))
      .mockResolvedValueOnce(Response.json({ code: "UNAVAILABLE" }, { status: 503 }))
      .mockResolvedValueOnce(Response.json({ items: [] }));
    vi.stubGlobal("fetch", fetcher);
    await checkChoices(scope, writer, { refs: [ref] }, signal);
    await expect(checkChoices(scope, writer, { refs: [ref] }, signal)).rejects.toMatchObject({ status: 503 });
    await expect(checkChoices(scope, writer, { refs: [ref] }, signal)).rejects.toThrow();
    expect(fetcher.mock.calls.map(([, request]) => request.method)).toEqual(["GET", "GET", "GET"]);
  });

  it("같은 변경 재시도는 같은 번호를 쓰고 폐기는 현재 개정과 별도 키만 보낸다", async () => {
    const fetcher = vi.fn<(path: string, request: RequestInit) => Promise<Response>>(async () => Response.json(decision));
    vi.stubGlobal("fetch", fetcher);
    const identify = changeTracker();
    for (let i = 0; i < 2; i++) {
      await saveMemory(scope, "writer", 0, { action: "confirm", content: "직접 확인" }, signal, identify);
    }
    expect(fetcher.mock.calls[0]).toEqual(fetcher.mock.calls[1]);
    await discardMemory(scope, decision, signal, identify);
    await discardMemory(scope, decision, signal, identify);
    expect(fetcher.mock.calls[2]).toEqual(fetcher.mock.calls[3]);
    const [path, request] = fetcher.mock.calls[2];
    expect(path).toBe("/api/work-memories/decision");
    expect(request).toMatchObject({ method: "DELETE", headers: { "If-Match": "2", "Idempotency-Key": expect.any(String) } });
    expect(request.body).toBeUndefined();
  });

  it("발췌와 원본이 같은 자료면 같은 판만 합친다", () => {
    const first = { id: "quote", revision: 4, start: 3, end: 7 };
    const run = { output: { evidence: [first, { ...first, start: 1 }] } } as WorkRun;
    expect(evidenceRefs(run)).toEqual([{ id: "quote", revision: 4 }]);
    run.output!.evidence[1].revision = 5;
    expect(() => evidenceRefs(run)).toThrow();
  });
});
