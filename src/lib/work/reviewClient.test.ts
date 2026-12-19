import { afterEach, describe, expect, it, vi } from "vitest";
import type { WorkExcerpt, WorkRun } from "./client";
import { draftInBoard, draftPending } from "./draftClient";
import type { WorkAgent, WorkMemory } from "./memoryClient";
import { canReview, reviewDetail, reviewers, reviewInBoard, reviewRequest } from "./reviewClient";

const scope = { owner: "user", taskId: "task-A", boardItemId: "board-A" };
const parent: WorkRun = {
  runId: "parent", requestId: "original", agentId: "writer", operation: "create_document", threadId: "original-thread",
  taskId: scope.taskId, boardItemId: scope.boardItemId, status: "succeeded", revision: 3, createdAt: "", fallback: false,
  output: { kind: "document", state: "attached", revision: 1, evidence: [], provider: "kanana",
    body: "작성 결과", expiresAt: new Date(Date.now() + 60000).toISOString() },
};
const reviewer: WorkAgent = {
  agentId: "reviewer", name: "검토 담당", role: "reviewer", status: "active", bindingStatus: "active", available: true,
  agentRevision: 3, bindingRevision: 4, policyVersion: 1, executor: "kanana", permissions: ["review", "use_memory"],
  sourceIds: ["quote"], sourceRefs: [{ id: "quote", revision: 2 }],
};
const decision: WorkMemory = {
  memoryId: "decision", taskId: scope.taskId, agentId: "writer", kind: "decision", revision: 5, state: "confirmed", content: "결정",
  sharedWithAgentIds: ["reviewer"], sourceRefs: [], usable: true, allowModelUse: true,
};
const excerpt: WorkExcerpt = { id: "quote", title: "견적서", revision: 2, excerptId: "signed-review", start: 4, end: 7, preview: "원문" };
const choice = { refs: [{ id: "decision", revision: 5 }] };
const draft = { prompt: "일정을 검토해 주세요." };
const signal = new AbortController().signal;
const request = () => reviewRequest(scope, 2, parent, reviewer, [excerpt], choice, draft, signal);

function setup(candidate = parent, assignee = reviewer, memory = decision) {
  const fetcher = vi.fn()
    .mockResolvedValueOnce(Response.json({ memoryEnabled: true, items: [assignee] }))
    .mockResolvedValueOnce(Response.json(candidate))
    .mockResolvedValueOnce(Response.json({ items: [memory] }));
  vi.stubGlobal("fetch", fetcher);
  return fetcher;
}

afterEach(() => { vi.unstubAllGlobals(); });

describe("별도 담당의 읽기 전용 검토", () => {
  it("같은 업무의 완료 초안과 별도 활성 검토 담당만 허용한다", () => {
    expect(canReview(scope, parent)).toBe(true);
    for (const input of [{ ...parent, status: "running" }, { ...parent, operation: "revise_document" },
      { ...parent, boardItemId: "boardB" }, { ...parent, output: { ...parent.output!, state: "expired" } }]) {
      expect(canReview(scope, input)).toBeFalsy();
    }
    expect(reviewers([reviewer, { ...reviewer, permissions: ["review", "draft"] }, { ...reviewer, bindingStatus: "paused" },
      { ...reviewer, role: "writer" }, { ...reviewer, status: "paused" }])).toEqual([reviewer]);
  });

  it("계정과 현재 배정, 부모판과 선택한 공유 결정만 사용하며 새 갈래와 승인을 요청한다", async () => {
    const fetcher = setup();
    const value = await request();
    const { confirmed, ...common } = value.grant;
    expect(confirmed).toBe(true);
    expect(common).toEqual({
      operation: "review", parentRunId: parent.runId, parentOutputRevision: 1, taskId: scope.taskId, boardItemId: scope.boardItemId,
      requestId: value.identity.requestId, threadId: value.identity.threadId, memoryRefs: choice.refs, agentId: "reviewer",
      selectedRefs: [{ id: "quote", revision: 2, excerptId: "signed-review" }], expectedVersions: { board: 2, binding: 4, policy: 1 },
    });
    expect(value.submit("review-grant")).toEqual({ ...common, inputGrantId: "review-grant", prompt: draft.prompt });
    expect(common.threadId).not.toEqual(parent.threadId);
    expect(common.requestId).not.toEqual(parent.requestId);
    expect(fetcher.mock.calls.every(([, options]) => options.method === "GET" && options.headers["x-ct-owner"] === "user")).toBe(true);
  });

  it("배정 변경, 부모판 변경, 원본 변경, 공유 철회가 있으면 승인 전에 멈춘다", async () => {
    setup(parent, { ...reviewer, bindingRevision: 6 });
    await expect(request()).rejects.toThrow();
    setup({ ...parent, output: { ...parent.output!, revision: 2 } });
    await expect(request()).rejects.toThrow();
    setup({ ...parent, output: { ...parent.output!, body: "다른 문구" } });
    await expect(request()).rejects.toThrow();
    setup(parent, reviewer, { ...decision, sharedWithAgentIds: [] });
    await expect(request()).rejects.toThrow();
  });

  it("비공개 요약을 사용한 부모 결과를 다른 담당에게 보내지 않는다", async () => {
    const original = { ...parent, delivery: {
      provider: "kanana", model: "synthetic", bytes: 70, selectionBytes: 0, references: [], summary: { id: "s", revision: 1 },
    } };
    const fetcher = setup(original);
    await expect(reviewRequest(scope, 2, original, reviewer, [], choice, draft, signal)).rejects.toThrow();
    expect(fetcher).not.toHaveBeenCalled();
    await expect(request()).rejects.toThrow();
  });

  it("검토 결과는 연결 대기 문서가 아니며 다른 부모의 상세 응답은 표시하지 않는다", async () => {
    const row: WorkRun = { ...parent, runId: "review", agentId: "reviewer", operation: "review",
      parentRunId: "parent", parentOutputRevision: 1, output: { ...parent.output!, kind: "review", state: "pending" } };
    expect(reviewInBoard(row, scope)).toBe(true);
    expect(draftPending(row)).toBe(false);
    expect(draftInBoard(row, scope)).toBe(false);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(Response.json({ ...row, parentRunId: "other" })));
    await expect(reviewDetail(scope, row, signal)).rejects.toThrow();
  });
});
