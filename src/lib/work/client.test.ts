import { afterEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import {
  byteLength, clearWorkPanelSession, decisionIdentity, originMatches, panelKey, readPanelDraft, requestIdentity,
  savePanelDraft, selectionPayload, targetsDocument, workHash, workList, workRequest,
  type WorkBinding, type WorkExcerpt, type WorkRun,
} from "./client";

const target = { ownerScope: "user-A", taskId: "task-A", boardItemId: "board-A", cardId: "card-C", documentId: "doc-D2" };
const binding: WorkBinding = {
  agentId: "writer-A", agentRevision: 8, bindingRevision: 2, policyVersion: 3,
  available: true, sourceIds: ["notice-A", "quote-A"], executor: "kanana",
};
const excerpt: WorkExcerpt = {
  id: "quote-A", revision: 4, excerptId: "excerpt-writer-4", start: 4, end: 17,
  title: "확정 견적서", preview: "2026년 12월 22일",
};
const selection = "2026년 12월 20일";
const digest = (text: string) => createHash("sha256").update(text).digest("hex");

afterEach(() => { vi.unstubAllGlobals(); });

describe("업무 바리스타 연결", () => {
  it("요청한 계정, 본문, 취소 신호를 전달하고 캐시와 리다이렉트를 막는다", async () => {
    const fetcher = vi.fn(async () => Response.json({ runId: "run-1" }));
    vi.stubGlobal("fetch", fetcher);
    const signal = new AbortController().signal;
    const body = { requestId: "request-1" };
    await expect(workRequest("owner", "/api/work-runs", { signal, body, method: "POST" })).resolves.toEqual({ runId: "run-1" });
    expect(fetcher).toHaveBeenCalledWith("/api/work-runs", {
      headers: { "x-ct-owner": "owner", "Content-Type": "application/json" }, cache: "no-store", redirect: "error",
      credentials: "same-origin", body: JSON.stringify(body), method: "POST", signal,
    });
  });

  it("게스트와 다른 주소의 요청은 차단한다", async () => {
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);
    for (const [owner, path] of [["guest", "/api/work-runs"], [" ", "/api/work-runs"], ["owner", "//example.invalid/api/work-runs"]]) {
      await expect(workRequest(owner, path)).rejects.toMatchObject({ status: 403, retryable: false });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("한도 초과, 응답 유실, 정상 취소를 구분한다", async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(Response.json(
      { code: "QUEUE_FULL", retryable: true, error: "대기 중입니다." }, { status: 429 },
    )).mockRejectedValueOnce(new Error("network")).mockRejectedValueOnce(new DOMException("취소", "AbortError"));
    vi.stubGlobal("fetch", fetcher);
    await expect(workRequest("owner", "/api/work-runs")).rejects.toMatchObject({
      status: 429, code: "QUEUE_FULL", message: "대기 중입니다.", retryable: true,
    });
    await expect(workRequest("owner", "/api/work-runs")).rejects.toMatchObject({ code: "NETWORK", retryable: true });
    await expect(workRequest("owner", "/api/work-runs", { signal: AbortSignal.abort() })).rejects.toMatchObject({ name: "AbortError" });
  });

  it("다음 페이지에서도 대상 필터와 커서를 유지한다", async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(Response.json({ items: ["a"], nextCursor: "a+b" }))
      .mockResolvedValueOnce(Response.json({ items: ["b"] }));
    vi.stubGlobal("fetch", fetcher);
    expect(await workList("owner", "/api/work-sources", { taskId: "a b" }, new AbortController().signal)).toEqual(["a", "b"]);
    expect(fetcher.mock.calls.map(args => args[0])).toEqual(["/api/work-sources?taskId=a+b", "/api/work-sources?taskId=a+b&cursor=a%2Bb"]);
  });
});

describe("선택 구간 요청과 복구", () => {
  it("서버의 UTF-8 지문과 일치하고 원문과 자료 본문을 전송하지 않는다", async () => {
    const raw = "한글👩‍💻\r\n" + selection;
    expect(byteLength(raw)).toBe(Buffer.byteLength(raw));
    expect(await workHash(raw)).toBe(digest(raw));
    const payload = selectionPayload(target, digest("doc"), { start: 5, end: 18 }, await workHash(selection), 12, binding, [excerpt]);
    expect(payload).toEqual({
      operation: "revise_document", taskId: "task-A", boardItemId: "board-A", agentId: "writer-A",
      expectedVersions: { board: 12, binding: 2, policy: 3 },
      selectedRefs: [{ id: "quote-A", revision: 4, excerptId: "excerpt-writer-4" }],
      target: { documentHash: digest("doc"), start: 5, end: 18, cardId: "card-C", documentId: "doc-D2", selectionHash: digest(selection) },
    });
  });

  it("동일 문구가 여러 곳이면 원본 위치를 직접 고를 수 있다", () => {
    const source = { id: "notice-A", revision: 7, title: "원본", content: "앞😀" + selection + "\r\n" + selection };
    expect(originMatches(source, selection)).toEqual([3, 18]);
    expect(originMatches(source, "")).toEqual([]);
    expect(originMatches(source, excerpt.preview)).toEqual([]);
  });

  it("다른 담당·업무·카드·문서·실행 종류의 결과는 섞지 않는다", () => {
    const row = { ...target, agentId: binding.agentId, operation: "revise_document", target } as unknown as WorkRun;
    expect(targetsDocument(row, target, binding.agentId)).toBe(true);
    for (const patch of [{ taskId: "B" }, { boardItemId: "B" }, { documentId: "B" }, { cardId: "B" }]) {
      expect(targetsDocument(row, { ...target, ...patch }, binding.agentId)).toBe(false);
    }
    expect(targetsDocument(row, target, "B")).toBe(false);
    expect(targetsDocument({ ...row, operation: "review" }, target, binding.agentId)).toBe(false);
  });

  it("같은 요청·결정은 같은 키를 유지하고 입력과 결과가 다르면 새 키를 사용한다", () => {
    const pending = requestIdentity(undefined, "scope", "prompt");
    expect(requestIdentity(pending, "scope", "prompt")).toEqual(pending);
    expect(requestIdentity(pending, "scope2", "prompt").requestId).not.toBe(pending.requestId);
    expect(requestIdentity(pending, "scope", "prompt2").requestId).not.toBe(pending.requestId);
    const decision = decisionIdentity(undefined, "run", 1, "accept");
    expect(decisionIdentity(decision, "run", 1, "accept")).toEqual(decision);
    expect(decisionIdentity(decision, "run", 1, "dismiss").decisionId).not.toBe(decision.decisionId);
    expect(decisionIdentity(decision, "run", 2, "accept").decisionId).not.toBe(decision.decisionId);
    expect(decisionIdentity(decision, "run2", 1, "accept").decisionId).not.toBe(decision.decisionId);
  });

  it("팝업 복귀용 요청문을 업무·문서·계정별로 보관하고 해당 계정만 지운다", () => {
    const store: Record<string, unknown> = {
      getItem: (key: string) => store[key] ?? null,
      setItem: (key: string, value: string) => { store[key] = value; },
      removeItem: (key: string) => { delete store[key]; },
    };
    vi.stubGlobal("sessionStorage", store);
    vi.stubGlobal("window", {});
    const other = panelKey({ ...target, ownerScope: "user-A2" });
    const draft = { prompt: "납품일 수정", pending: requestIdentity(undefined, "signature", "promptHash") };
    savePanelDraft(panelKey(target), draft);
    savePanelDraft(other, { prompt: "다른 계정" });
    expect(readPanelDraft(panelKey({ ...target, taskId: "다른 업무" }))).toEqual({ prompt: "" });
    expect(readPanelDraft(panelKey({ ...target, documentId: "다른 문서" }))).toEqual({ prompt: "" });
    expect(readPanelDraft(panelKey(target))).toEqual(draft);
    clearWorkPanelSession("user-A");
    expect(readPanelDraft(panelKey(target))).toEqual({ prompt: "" });
    expect(readPanelDraft(other)).toEqual({ prompt: "다른 계정" });
  });
});
