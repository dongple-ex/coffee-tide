import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createBoardItem, readBoard } from "@/lib/canvas/workCanvas";
import type { WorkspaceItem } from "@/lib/data/contracts";
import { idbGetItems, idbGetMutations, idbReplaceItems, idbSaveConflict } from "@/lib/browser/workspaceDb";
import { queueMutation } from "@/lib/browser/mutationQueue";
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
