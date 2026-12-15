import { afterEach, describe, expect, it, vi } from "vitest";
import { addWorkCard, createBoardItem, readBoard, withBoard } from "@/lib/canvas/workCanvas";
import { readPanelDraft, savePanelDraft } from "./client";
import type { WorkBinding, WorkExcerpt, WorkRun } from "./client";
import { draftDetail, draftInBoard, draftKey, draftPending, draftRequest, draftReceipts, matchesDraftCard } from "./draftClient";

const task = { id: "a", title: "비공개 업무", content: "업무 본문", source: "manual" as const,
  created_at: "2026-12-14T00:00:00Z", author: { name: "나" }, url: "" };
const parent = createBoardItem(task, [task]);
const scope = { owner: "A", taskId: task.id, boardItemId: parent.id };
const agent: WorkBinding = {
  agentId: "writer", agentRevision: 1, bindingRevision: 2, policyVersion: 3,
  available: true, executor: "kanana", sourceIds: ["quote"],
};
const excerpt: WorkExcerpt = {
  id: "quote", title: "견적서", revision: 4, excerptId: "signed", preview: "12월 22일", start: 3, end: 10,
};
const draft = { prompt: "납품 안내를 작성해 주세요." };
const run: WorkRun = {
  runId: "run", requestId: "request", taskId: task.id, boardItemId: parent.id, agentId: agent.agentId, threadId: "thread",
  operation: "create_document", status: "succeeded", createdAt: task.created_at, revision: 3, fallback: false,
  output: { kind: "document", state: "pending", provider: "kanana", revision: 1, expiresAt: "2026-12-15T00:00:00Z", evidence: [] },
};

afterEach(() => { vi.unstubAllGlobals(); });

describe("새 문서 초안", () => {
  it("이전 키와 담당별 초안 키를 분리하고 본문이 비어도 PC 전송 상태를 보존한다", () => {
    const key = draftKey(scope, agent.agentId);
    expect(new Set([key, draftKey(scope), draftKey(scope, ""), draftKey(scope, "other")]).size).toBe(4);
    expect(key).toContain("create_document");
    const data = new Map<string, string>();
    vi.stubGlobal("sessionStorage", {
      getItem: (k: string) => data.get(k), setItem: (k: string, v: string) => data.set(k, v), removeItem: (k: string) => data.delete(k),
    });
    const pcPending = { workInputVersion: 1, provider: "codex_cli", requestId: crypto.randomUUID(), executionHash: "8".repeat(64) } as const;
    savePanelDraft(key, { prompt: "", pcPending });
    expect(readPanelDraft(key).pcPending).toEqual(pcPending);
    expect(readPanelDraft(draftKey(scope, "other")).pcPending).toBeUndefined();
    savePanelDraft(key, { prompt: "" });
    expect(data.size).toBe(0);
  });

  it("접수 확인은 담당과 원래 업무의 목록만 읽고 실행을 요청하지 않는다", async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(Response.json({ items: [run, { ...run, agentId: "other" }, { ...run, taskId: "b" }] }));
    vi.stubGlobal("fetch", fetcher);
    expect(await draftReceipts(scope, agent.agentId, new AbortController().signal)).toEqual([run]);
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0];
    expect(init.method).toBe("GET");
    expect(Object.fromEntries(new URLSearchParams(url.split("?")[1]))).toEqual({
      taskId: task.id, boardItemId: parent.id, operation: run.operation, agentId: agent.agentId, statusOnly: "1",
    });
  });

  it("자료가 없으면 요청문만 보내고 소유자·업무 본문·선택 구간·원본·푸시를 포함하지 않는다", async () => {
    const { identity, grant, submit } = await draftRequest(scope, 4, agent, [], draft);
    const keys = {
      operation: "create_document", taskId: task.id, boardItemId: parent.id, agentId: agent.agentId,
      requestId: identity.requestId, threadId: identity.threadId, selectedRefs: [],
      expectedVersions: { board: 4, binding: 2, policy: 3 },
    };
    expect(grant).toEqual({ ...keys, confirmed: true });
    expect(submit("grant")).toEqual({ ...keys, prompt: draft.prompt, inputGrantId: "grant" });
  });

  it("미리 본 발췌 참조만 사용하고 사용자 선택이 있을 때만 접수에 알림을 포함한다", async () => {
    const request = await draftRequest(scope, 4, agent, [excerpt], draft, "synthetic");
    expect(request.grant.selectedRefs).toEqual([{ id: excerpt.id, revision: 4, excerptId: "signed" }]);
    expect(request.grant).not.toHaveProperty("pushEndpoint");
    expect(request.submit("grant")).toMatchObject({ selectedRefs: request.grant.selectedRefs, pushEndpoint: "synthetic" });
    expect(JSON.stringify(request.identity)).not.toContain("synthetic");
    expect(JSON.stringify(request.submit("grant"))).not.toContain(excerpt.preview);
  });

  it("동일 입력은 접수 키를 유지하고 배정·업무·보드·프롬프트가 바뀌면 재사용하지 않는다", async () => {
    const first = await draftRequest(scope, 4, agent, [], draft);
    const retry = { ...draft, pending: first.identity };
    expect((await draftRequest(scope, 4, agent, [], retry)).identity).toEqual(first.identity);
    for (const other of [
      draftRequest(scope, 5, agent, [], retry),
      draftRequest({ ...scope, taskId: "b" }, 4, agent, [], retry),
      draftRequest(scope, 4, { ...agent, bindingRevision: 3 }, [], retry),
      draftRequest(scope, 4, agent, [], { ...retry, prompt: "비교" }),
    ]) {
      expect((await other).identity.requestId).not.toBe(first.identity.requestId);
    }
    for (const field of ["owner", "taskId", "boardItemId"]) {
      expect(draftKey({ ...scope, [field]: "다른 값" })).not.toBe(draftKey(scope));
    }
  });

  it("한도 초과, 담당 비활성, 배정 밖 자료, 발췌 중복은 승인 전에 차단한다", async () => {
    await expect(draftRequest(scope, 1, agent, [], { prompt: "가".repeat(667) })).rejects.toThrow();
    await expect(draftRequest(scope, 1, { ...agent, available: false }, [], draft)).rejects.toThrow();
    await expect(draftRequest(scope, 1, agent, [{ ...excerpt, id: "other" }], draft)).rejects.toThrow();
    await expect(draftRequest(scope, 1, agent, [excerpt, excerpt], draft)).rejects.toThrow();
  });

  it("해당 업무의 새 문서만 복구하고 전송 여부가 불명확하면 자동 재시도하지 않는다", () => {
    expect(draftInBoard(run, scope)).toBe(true);
    expect(draftInBoard({ ...run, taskId: "b" }, scope)).toBe(false);
    expect(draftInBoard({ ...run, boardItemId: "b" }, scope)).toBe(false);
    expect(draftInBoard({ ...run, operation: "revise_document" }, scope)).toBe(false);
    expect(draftPending(run)).toBe(true);
    expect(draftPending({ ...run, status: "unknown" })).toBe(false);
    expect(draftPending({ ...run, output: { ...run.output!, state: "needs_review" } })).toBe(false);
  });

  it("상세 응답이 다른 업무이면 보드와 결과를 표시하지 않는다", async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(Response.json({ ...run, taskId: "b" }));
    vi.stubGlobal("fetch", fetcher);
    await expect(draftDetail(scope, run.runId, new AbortController().signal)).rejects.toThrow();
    expect(fetcher.mock.calls[0][0]).toBe("/api/work-runs/run?includeBoard=1");
  });

  it("서버 영수증보다 오래된 보드와 삭제·보관 카드, 다른 문서를 열지 않는다", () => {
    const link = { cardId: "card", documentId: "doc", boardVersion: 2 };
    const doc = { id: "doc", type: "doc" as const, title: "새 초안", content: "본문", createdAt: task.created_at, updatedAt: task.created_at };
    const board = addWorkCard(readBoard(parent)!, { id: "card", kind: "document", title: doc.title, document: doc });
    const saved = { ...withBoard(parent, board), version: 3 };
    expect(matchesDraftCard(saved, scope, link)).toBe(true);
    expect(matchesDraftCard({ ...saved, version: 1 }, scope, link)).toBe(false);
    expect(matchesDraftCard({ ...saved, deletedAt: task.created_at }, scope, link)).toBe(false);
    expect(matchesDraftCard({ ...parent, version: 4 }, scope, link)).toBe(false);
    expect(matchesDraftCard(saved, scope, { ...link, documentId: "changed" })).toBe(false);
    const archived = withBoard(saved, { ...board, cards: board.cards.map(card => ({ ...card, archived: true })) });
    expect(matchesDraftCard(archived, scope, link)).toBe(false);
  });
});
