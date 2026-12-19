import { afterEach, describe, expect, it, vi } from "vitest";
import { changeTracker, type WorkAgent } from "./memoryClient";
import {
  canWatch, checkWatch, observing, previewWatch, saveWatch, updateAlert, watchAlerts, watchDrafts,
  watchSnapshot, watchSources, type WatchAlert, type WatchRule, type WatchTarget,
} from "./watchClient";

const scope = { owner: "owner", taskId: "task", boardItemId: "board" };
const agent: WorkAgent = {
  agentId: "writer", role: "writer", name: "작성 담당", agentRevision: 1, bindingRevision: 2, permissions: ["observe"],
  sourceIds: ["source"], sourceRefs: [{ id: "source", revision: 4 }], executor: "kanana", available: false,
  policyVersion: 1, bindingStatus: "active", status: "active",
};
const target: WatchTarget = { agentId: "writer", sourceId: "source", selector: ["content"] };
const rule: WatchRule = {
  ...target, ruleId: "w", taskId: scope.taskId, boardItemId: scope.boardItemId, status: "active", revision: 2,
  type: "source_revision", action: "notify", lastSourceVersion: 4, lastSuccessAt: null, lastAttemptAt: null,
  lastError: null, gap: false, sourceTitle: "견적서",
};
const alert: WatchAlert = {
  alertId: "alert", taskId: scope.taskId, ruleId: "w", ruleRevision: 2, sourceId: "source", state: "unread",
  revision: 1, fromVersion: 4, toVersion: 5, gap: false, createdAt: "", reason: "FIELDS_CHANGED", affectedMemoryIds: [],
};
const signal = new AbortController().signal;
function mock(...responses: unknown[]) {
  const fetcher = vi.fn();
  for (const response of responses) { fetcher.mockResolvedValueOnce(Response.json(response)); }
  vi.stubGlobal("fetch", fetcher);
  return fetcher;
}
afterEach(() => { vi.unstubAllGlobals(); });

describe("자료 변경 알림", () => {
  it("시범 계정과 기존 규칙 보유자만 감시를 열고 담당 권한과 모델 상태를 분리한다", () => {
    expect(canWatch(scope, {})).toBe(false);
    expect(canWatch({ ...scope, owner: "guest" }, { watchEnabled: true })).toBe(false);
    expect(canWatch(scope, { hasWatches: true, watchEnabled: false })).toBe(true);
    expect(canWatch(scope, { watchEnabled: true })).toBe(true);
    expect(observing(agent)).toBe(true);
    expect(observing({ ...agent, role: "reviewer" })).toBe(true);
    expect(observing({ ...agent, permissions: ["review"] })).toBe(false);
    expect(observing({ ...agent, bindingStatus: "paused" })).toBe(false);
    expect(observing({ ...agent, status: "paused" })).toBe(false);
  });

  it("허용되고 배정된 자료만 제시하며 미리보기는 판정과 모델 요청을 만들지 않는다", async () => {
    const source = { id: "source", title: "원본", revision: 4, allowed: true, assigned: true };
    const fetcher = mock({ items: [source, { ...source, id: "device" }, { ...source, allowed: false }, { ...source, assigned: false }] },
      { allowed: true, sourceVersion: 4 }, { allowed: false, reason: "NOT_ASSIGNED", sourceTitle: "금지 원문" });
    expect(await watchSources(scope, agent, signal)).toEqual([source]);
    expect(await previewWatch(scope, target, signal)).toMatchObject({ allowed: true, sourceVersion: 4 });
    expect(await previewWatch(scope, target, signal)).toEqual({ allowed: false, reason: "NOT_ASSIGNED" });
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(fetcher.mock.calls[1][0]).toBe("/api/work-watches/preview");
    expect(JSON.parse(fetcher.mock.calls[1][1].body)).toEqual({
      taskId: "task", boardItemId: "board", ...target, type: "source_revision", action: "notify",
    });
  });

  it("재개·대상 변경은 새 판을 지정하며 같은 변경 재시도만 같은 키를 쓴다", async () => {
    const fetcher = mock(rule, rule, rule);
    const identify = changeTracker();
    const input = { status: "active" as const, rule: { ...rule, status: "paused" as const }, target, expectedSourceVersion: 8 };
    await saveWatch(scope, input, identify, signal);
    await saveWatch(scope, input, identify, signal);
    await saveWatch(scope, { ...input, target: { ...target, sourceId: "new" }, expectedSourceVersion: 1 }, identify, signal);
    expect(fetcher.mock.calls[0]).toEqual(fetcher.mock.calls[1]);
    const bodies = fetcher.mock.calls.map(([, options]) => JSON.parse(options.body));
    expect(bodies[0]).toMatchObject({ status: "active", expectedRevision: 2, expectedSourceVersion: 8 });
    expect(bodies[2]).toMatchObject({ expectedRevision: 2, sourceId: "new", expectedSourceVersion: 1 });
    expect(bodies[2].requestId).not.toBe(bodies[0].requestId);
    await expect(saveWatch(scope, { ...input, expectedSourceVersion: 0 }, identify, signal)).rejects.toThrow();
    await expect(saveWatch(scope, { ...input, rule: { ...rule, status: "revoked" } }, identify, signal)).rejects.toThrow();
    await expect(saveWatch(scope, { ...input, rule: { ...rule, status: "retired" } }, identify, signal)).rejects.toThrow();
  });

  it("원본 읽기 없이 현재 규칙의 개정과 범위만 지정해 중지하거나 종료한다", async () => {
    const paused = { ...rule, status: "paused" as const, revision: 3 };
    const fetcher = mock(paused, { ...paused, status: "retired", revision: 4 });
    const identify = changeTracker();
    await saveWatch(scope, { status: "paused", rule }, identify, signal);
    await saveWatch(scope, { status: "retired", rule: paused }, identify, signal);
    expect(fetcher.mock.calls.map(([path]) => path)).toEqual(["/api/work-watches/w", "/api/work-watches/w"]);
    const bodies = fetcher.mock.calls.map(([, options]) => JSON.parse(options.body));
    expect(bodies[0]).toMatchObject({ ...target, expectedRevision: 2, status: "paused" });
    expect(bodies[1]).toMatchObject({ ...target, expectedRevision: 3, status: "retired" });
    expect(bodies[0]).not.toHaveProperty("expectedSourceVersion");
    expect(bodies[1]).not.toHaveProperty("sourceTitle");
  });

  it("수동 확인은 규칙 개정만 전송하고 실행 번호를 반환하는 응답을 거절한다", async () => {
    const item = { ruleId: rule.ruleId, decision: "notified", runId: null };
    const fetcher = mock({ items: [item] }, { items: [{ ...item, runId: "bad" }] });
    await checkWatch(scope, rule, signal);
    await expect(checkWatch(scope, rule, signal)).rejects.toThrow();
    await expect(checkWatch(scope, { ...rule, status: "paused" }, signal)).rejects.toThrow();
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(JSON.parse(fetcher.mock.calls[0][1].body)).toEqual({ reason: "sync", ruleId: "w", expectedRevision: 2 });
    expect(fetcher.mock.calls[0][0]).toBe("/api/work-watches/check");
  });

  it("현재 업무와 담당만 조회하고 회수된 원본의 제목과 다른 업무 알림을 표시하지 않는다", async () => {
    const fetcher = mock({ items: [agent, { ...agent, agentId: "unbound", bindingRevision: 0 }], watchEnabled: true },
      { items: [{ ...rule, status: "revoked" }, { ...rule, boardItemId: "other" }] },
      { items: [{ ...alert, taskId: "other" }, { ...alert, state: "dismissed" }] });
    const snapshot = await watchSnapshot(scope, signal);
    expect(snapshot.rules).toHaveLength(1);
    expect(snapshot.rules[0].sourceTitle).toBeUndefined();
    expect(snapshot.alerts).toEqual([]);
    expect(fetcher.mock.calls[1][0]).toBe("/api/work-watches?taskId=task&agentId=writer");
    for (const [, options] of fetcher.mock.calls) {
      expect(options).toMatchObject({ method: "GET", cache: "no-store", headers: { "x-ct-owner": scope.owner } });
    }
  });

  it("페이지를 전부 읽고 닫힌 알림을 늦게 도착한 읽음 요청으로 복원하지 않는다", async () => {
    const dismissed = { ...alert, revision: 2, state: "dismissed" as const };
    const next = { ...alert, alertId: "next" };
    const fetcher = mock({ items: [alert], nextCursor: "cursor" }, { items: [next, dismissed] }, dismissed);
    expect(await watchAlerts(scope, signal)).toEqual([next]);
    const identify = changeTracker();
    await updateAlert(scope, alert, "read", identify, signal);
    await updateAlert(scope, dismissed, "read", identify, signal);
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(fetcher.mock.calls[1][0]).toContain("cursor=cursor");
    expect(JSON.parse(fetcher.mock.calls[2][1].body)).toEqual({ state: "read", expectedRevision: 1, requestId: expect.any(String) });
  });

  it("사용자가 선택할 검토 대상은 같은 업무의 유효한 작성 결과로 한정한다", async () => {
    const parent = { ...scope, status: "succeeded", operation: "create_document", output: {
      kind: "document", state: "attached", expiresAt: new Date(Date.now() + 60000).toISOString(),
    } };
    const fetcher = mock({ items: [parent, { ...parent, taskId: "other" }, { ...parent, operation: "review" },
      { ...parent, output: { ...parent.output, state: "stale" } }, { ...parent, delivery: { summary: { id: "private" } } }] });
    expect(await watchDrafts(scope, signal)).toEqual([parent]);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0][1].method).toBe("GET");
  });
});
