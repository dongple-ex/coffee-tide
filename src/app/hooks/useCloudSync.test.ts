import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createBoardItem, readBoard } from "@/lib/canvas/workCanvas";
import type { WorkspaceItem } from "@/lib/data/contracts";
import { idbGetItems, idbGetMutations, idbReplaceItems, idbSaveConflict } from "@/lib/browser/workspaceDb";
import { flushMutationQueue, queueMutation } from "@/lib/browser/mutationQueue";
import { useCloudSync } from "./useCloudSync";

const stateChanges = vi.hoisted(() => vi.fn());
vi.mock("react", async (importOriginal) => {
  const react = await importOriginal<typeof import("react")>();
  return {
    ...react,
    useState(initial: unknown) {
      const [state, update] = react.useState(initial);
      return [state, (next: unknown) => {
        stateChanges(next);
        update(next);
      }];
    },
  };
});

vi.mock("@/lib/browser/workspaceDb", () => ({
  idbGetItems: vi.fn(async () => []), idbReplaceItems: vi.fn(), idbGetMutations: vi.fn(async () => []),
  idbSaveConflict: vi.fn(), idbGetConflicts: vi.fn(async () => []),
}));
vi.mock("@/lib/browser/mutationQueue", () => ({
  queueMutation: vi.fn(), flushMutationQueue: vi.fn(async () => ({ conflictCount: 0, rejectedCount: 0 })),
}));

function syncFor(scope: string, ownerId?: string) {
  let sync!: ReturnType<typeof useCloudSync>;
  function Probe() {
    sync = useCloudSync(scope, ownerId);
    return null;
  }
  renderToStaticMarkup(createElement(Probe));
  return sync;
}

const task: WorkspaceItem = {
  id: "task", source: "manual", title: "업무", content: "", created_at: "2026-12-14T00:00:00Z",
  author: { name: "User" }, url: "", version: 1, itemType: "task", privacyScope: "cloud_private",
  aiPolicy: "cloud_allowed", updatedAt: "2026-12-14T00:00:00Z",
};
const board = createBoardItem(task, []);
const unknown = { ...board, attributes: { workCanvas: { schema: 42 } } };
const network = vi.fn();

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("navigator", { onLine: true });
  vi.stubGlobal("fetch", network);
  network.mockImplementation(async (url: string) => url.startsWith("/api/sync/changes")
    ? Response.json({changes: [board], tombstones: [], hasMore: false, nextCursor: ""})
    : Response.json({state: null}));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

describe("업무 캔버스 동기화", () => {
  it("게스트는 인증 쿠키가 먼저 생겨도 기기 저장만 수행한다", async () => {
    const sync = syncFor("guest");
    await sync.fetchUserData({ items: [task, board], widgets: [], rules: [], dismissedIds: [] });
    await sync.syncUserData([task, board]);
    await vi.advanceTimersByTimeAsync(1500);
    expect(network).not.toHaveBeenCalled();
    expect(idbReplaceItems).toHaveBeenCalledWith("guest", expect.arrayContaining([expect.objectContaining({ id: board.id })]));
  });

  it("계정 동기화는 항목·설정 요청마다 인증 당시의 소유자를 전달한다", async () => {
    const sync = syncFor("usr_a", "account-a");
    const data = await sync.fetchUserData();
    expect(readBoard(data!.items[0])?.taskId).toBe(task.id);
    await sync.syncUserData([board]);
    await vi.advanceTimersByTimeAsync(1500);
    expect(network.mock.calls.map(([url]) => url)).toEqual(["/api/sync/changes?limit=500", "/api/user/sync", "/api/user/sync"]);
    for (const [, options] of network.mock.calls) {
      expect(options?.headers?.["x-ct-owner"]).toBe("account-a");
    }
    expect(queueMutation).toHaveBeenCalledWith("usr_a", board.id, "create", undefined, expect.objectContaining({ attributes: board.attributes }));
  });

  it("새로운 미지원 스키마는 정상 보드와 강제로 병합하지 않는다", async () => {
    const sync = syncFor("usr_a", "account-a");
    network.mockResolvedValueOnce(Response.json({changes: [{ ...unknown, version: 2 }], tombstones: [], hasMore: false}));
    const merged = await sync.pullChanges([board]);
    expect(merged).toEqual([board]);
    expect(idbSaveConflict).toHaveBeenCalledWith("usr_a", expect.objectContaining({ localItem: board, serverItem: expect.objectContaining({ version: 2 }) }));
  });

  it("서로 다른 업무가 같은 상위 키를 가질 때 업데이트를 막는다", async () => {
    const sync = syncFor("usr_a", "account-a");
    vi.mocked(idbGetItems).mockResolvedValueOnce([board]);
    const other = createBoardItem({ ...task, id: "other" }, []);
    await sync.syncUserData([{ ...other, id: board.id }]);
    expect(queueMutation).not.toHaveBeenCalled();
    expect(idbReplaceItems).not.toHaveBeenCalled();
  });

  it("브라우저 저장소끼리 보드 소유 업무가 다를 때 강제 교체하지 않는다", async () => {
    const sync = syncFor("usr_a", "account-a");
    const idbItems = [structuredClone(board)];
    vi.mocked(idbGetItems).mockResolvedValueOnce(idbItems);
    const other = { ...createBoardItem({ ...task, id: "other" }, []), id: board.id };
    const localState = { items: [other], widgets: [], rules: [], dismissedIds: [] };
    const original = structuredClone(localState);
    const result = await sync.fetchUserData(localState);
    expect(result).toEqual(original);
    expect(localState).toEqual(original);
    expect(idbItems).toEqual([board]);
    expect(idbReplaceItems).not.toHaveBeenCalled();
    expect(network).not.toHaveBeenCalled();
    expect(idbSaveConflict).not.toHaveBeenCalled();
    expect(queueMutation).not.toHaveBeenCalled();
    expect(stateChanges).toHaveBeenCalledWith("error");
    expect(stateChanges).toHaveBeenCalledWith(expect.stringContaining("두 사본을 확인해 주세요"));
  });

  it("손상된 사본으로 정상 보드를 교체하지 않는다", async () => {
    const sync = syncFor("usr_a", "account-a");
    vi.mocked(idbGetItems).mockResolvedValueOnce([board]);
    await sync.syncUserData([unknown]);
    expect(queueMutation).not.toHaveBeenCalled();
    expect(idbReplaceItems).not.toHaveBeenCalled();
  });

  it("기존 보드는 일반 업무의 저장 목록에서 누락돼도 삭제하지 않는다", async () => {
    const sync = syncFor("usr_a", "account-a");
    vi.mocked(idbGetItems).mockResolvedValueOnce([board]);
    vi.mocked(idbGetMutations).mockResolvedValue([]);
    await sync.syncUserData([task]);
    expect(queueMutation).not.toHaveBeenCalledWith("usr_a", board.id, "delete", expect.anything());
    expect(idbReplaceItems).toHaveBeenCalledWith("usr_a", expect.arrayContaining([board]));
  });
});

describe("캔버스 저장 대기열 등록", () => {
  it("게스트는 명시 저장으로도 동기화 대기열을 만들지 않는다", async () => {
    const sync = syncFor("guest");
    const registered = vi.fn();
    expect((await sync.syncBoard(board, { ...board, title: "변경" }, registered)).status).toBe("rejected");
    expect(registered).not.toHaveBeenCalled();
    expect(queueMutation).not.toHaveBeenCalled();
    expect(network).not.toHaveBeenCalled();
  });

  it("저장소가 거부하면 등록 완료와 서버 전송을 알리지 않는다", async () => {
    const sync = syncFor("usr_a", "account-a");
    await sync.pullChanges([board]);
    vi.mocked(idbGetItems).mockResolvedValue([board]);
    vi.mocked(queueMutation).mockRejectedValueOnce(new Error("저장 공간 부족"));
    const registered = vi.fn();
    const result = await sync.syncBoard(board, { ...board, title: "수정" }, registered);
    expect(result).toEqual({ status: "rejected", error: "저장 공간 부족" });
    expect(registered).not.toHaveBeenCalled();
    expect(flushMutationQueue).not.toHaveBeenCalled();
  });

  it("서버에서 삭제된 보드는 남아 있는 화면 사본으로 다시 만들지 않는다", async () => {
    const sync = syncFor("usr_a", "account-a");
    network.mockResolvedValueOnce(Response.json({
      changes: [], tombstones: [{ id: board.id, version: 4, deletedAt: board.created_at }], hasMore: false,
    }));
    expect(await sync.pullChanges([board])).toEqual([]);
    await sync.syncUserData([board]);
    const registered = vi.fn();
    expect((await sync.syncBoard(board, board, registered)).status).toBe("rejected");
    expect(registered).not.toHaveBeenCalled();
    expect(queueMutation).not.toHaveBeenCalled();
    expect(idbReplaceItems).toHaveBeenLastCalledWith("usr_a", []);
  });

  it("대기 변경과 다른 서버 사본을 확인 없이 채택하지 않는다", async () => {
    const sync = syncFor("usr_a", "account-a");
    vi.mocked(idbGetItems).mockResolvedValue([board]);
    vi.mocked(idbGetMutations).mockResolvedValue([{
      mutationId: "pending", itemId: board.id, deviceId: "device", payload: board, operation: "update",
      baseVersion: 1, clientCreatedAt: board.created_at,
    }]);
    expect(await sync.acceptServerBoard({ ...board, version: 2, title: "서버 변경" })).toBe(false);
    expect(idbReplaceItems).not.toHaveBeenCalled();
    expect(queueMutation).not.toHaveBeenCalled();
  });
});

describe("같은 업무의 복구 사본", () => {
  it("보드 본문이 다른 같은 버전의 두 사본을 저장 시각만으로 덮어쓰지 않는다", async () => {
    const sync = syncFor("usr_a", "account-a");
    const latest = { ...board, title: "기기의 다른 원본", updatedAt: "2099-10-15T14:00:00.000Z" };
    vi.mocked(idbGetItems).mockResolvedValue([latest]);
    const initial = { items: [board], widgets: [], rules: [], dismissedIds: [] };
    expect(await sync.fetchUserData(initial)).toEqual(initial);
    await sync.syncUserData(initial);
    expect(network).not.toHaveBeenCalled();
    expect(idbReplaceItems).not.toHaveBeenCalled();
    expect(queueMutation).not.toHaveBeenCalled();
    expect(stateChanges).toHaveBeenCalledWith(expect.stringContaining("두 사본을 확인해 주세요"));
  });

  it("서버에서 한 항목의 복사본과 삭제 기록이 함께 오면 삭제 기록이 우선한다", async () => {
    const sync = syncFor("usr_a", "account-a");
    network.mockResolvedValueOnce(Response.json({
      changes: [board], tombstones: [{ id: board.id, version: 4, deletedAt: board.created_at }], hasMore: false,
    }));
    expect(await sync.pullChanges([])).toEqual([]);
    expect(idbReplaceItems).toHaveBeenCalledWith("usr_a", []);
    expect(queueMutation).not.toHaveBeenCalled();
  });
});

describe("네트워크 오류 후 명시적 문서 재시도", () => {
  const next = { ...board, title: "지연된 입력" };
  const pending = {
    mutationId: "same-change", deviceId: "device", itemId: board.id, operation: "update" as const,
    payload: next, baseVersion: board.version, clientCreatedAt: board.created_at, inputRevision: 1,
  };
  const accepted = { ...next, version: board.version + 1 };
  const failed = { sentCount: 1, appliedCount: 0, duplicateCount: 0, rejectedCount: 0, conflictCount: 0, conflicts: [], deferredCount: 1 };

  it("현재 서버 보드를 확인한 재시도는 같은 변경만 전송하고 일반 항목은 선 조회를 기다린다", async () => {
    const sync = syncFor("usr_a", "account-a");
    await sync.pullChanges([board]);
    vi.mocked(idbGetItems).mockResolvedValue([board]);
    vi.mocked(queueMutation).mockResolvedValue(pending);
    vi.mocked(flushMutationQueue).mockResolvedValueOnce(failed).mockResolvedValueOnce({
      ...failed, deferredCount: 0, appliedCount: 1,
      outcomes: [{ sent: pending, reply: { mutationId: pending.mutationId, status: "applied", serverItem: accepted }, newerPending: false }],
    });
    const registered = vi.fn();
    expect(await sync.syncBoard(board, next, registered)).toEqual({ status: "queued" });
    vi.mocked(idbGetItems).mockResolvedValue([next]);
    vi.mocked(idbGetMutations).mockResolvedValue([pending]);
    await sync.flushQueue([task, next]);
    expect(flushMutationQueue).toHaveBeenCalledTimes(1);
    expect(await sync.syncBoard(board, next, registered)).toEqual({ status: "applied", serverItem: accepted });
    expect(vi.mocked(flushMutationQueue).mock.calls.at(-1)?.[3]).toBe(board.id);
    await sync.flushQueue([task]);
    expect(flushMutationQueue).toHaveBeenCalledTimes(2);
  });

  it("재접속 조회가 먼저 같은 입력을 수락했으면 새 변경을 만들지 않는다", async () => {
    const sync = syncFor("usr_a", "account-a");
    await sync.pullChanges([board]);
    vi.mocked(idbGetItems).mockResolvedValue([accepted]);
    const registered = vi.fn();
    expect(await sync.syncBoard(board, next, registered)).toEqual({ status: "applied", serverItem: accepted });
    expect(registered).not.toHaveBeenCalled();
    expect(queueMutation).not.toHaveBeenCalled();
    expect(flushMutationQueue).not.toHaveBeenCalled();
  });
});
