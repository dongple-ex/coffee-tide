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

function syncFor(scope: string, ownerId?: string, applyRefresh?: Parameters<typeof useCloudSync>[3]) {
  let sync!: ReturnType<typeof useCloudSync>;
  function Probe() {
    sync = useCloudSync(scope, ownerId, undefined, applyRefresh);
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
  it("PC 저장 실패가 일반 오프라인 동기화 대기열에 남지 않는다", async () => {
    const sync = syncFor("usr_a", "account-a");
    const write = vi.fn(async () => { throw new Error("기기 응답 저장 중단"); });
    const registered = vi.fn();
    vi.mocked(idbGetItems).mockResolvedValue([board]);
    await expect(sync.syncBoard(board, board, registered, write)).rejects.toThrow("기기 응답 저장 중단");
    expect(write).toHaveBeenCalledTimes(1);
    expect(registered).not.toHaveBeenCalled();
    expect(queueMutation).not.toHaveBeenCalled();
    expect(flushMutationQueue).not.toHaveBeenCalled();
    expect(idbReplaceItems).not.toHaveBeenCalled();
  });

  it("기기의 미전송 변경이 있으면 PC 결과를 쓰지 않는다", async () => {
    const sync = syncFor("usr_a", "account-a");
    const write = vi.fn();
    vi.mocked(idbGetItems).mockResolvedValue([board]);
    vi.mocked(idbGetMutations).mockResolvedValue([{ itemId: board.id } as Awaited<ReturnType<typeof idbGetMutations>>[number]]);
    await expect(sync.syncBoard(board, board, vi.fn(), write)).resolves.toMatchObject({ status: "rejected" });
    expect(write).not.toHaveBeenCalled();
    expect(queueMutation).not.toHaveBeenCalled();
  });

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

describe("전경 감시 권한", () => {
  it("두 번째 동기화에서 권한이 사라지면 전송 대기 변경이 있어도 감시 요청을 보내지 않는다", async () => {
    const sync = syncFor("usr_a", "account-a");
    const sent = { mutationId: "source-change", itemId: "source", deviceId: "device", operation: "update" as const,
      payload: { ...task, id: "source", itemType: "note" as const }, baseVersion: 1, clientCreatedAt: board.created_at };
    vi.stubGlobal("window", { dispatchEvent: vi.fn() });
    vi.stubGlobal("document", { hidden: false });
    const seen: unknown[] = [];
    let enabled = true;
    network.mockImplementation(async (url: string, init: RequestInit) => {
      if (url === "/api/work-watches/check") {
        seen.push(JSON.parse(String(init.body)));
        return Response.json({ items: [], failed: 0, nextCursor: null });
      }
      return Response.json({ changes: [sent.payload], tombstones: [], hasMore: false },
        { headers: enabled ? { "x-ct-work-watches": "1" } : {} });
    });
    await sync.pullChanges([sent.payload]);
    await vi.advanceTimersByTimeAsync(0);
    expect(seen).toEqual([{ reason: "resume" }]);
    enabled = false;
    vi.mocked(idbGetMutations).mockResolvedValue([sent]);
    vi.mocked(flushMutationQueue).mockResolvedValueOnce({
      sentCount: 2, appliedCount: 1, duplicateCount: 0, rejectedCount: 1, conflictCount: 0, conflicts: [],
      outcomes: [{ sent, reply: { mutationId: sent.mutationId, status: "applied" }, newerPending: false }],
    });
    await sync.pullChanges([sent.payload]);
    await vi.advanceTimersByTimeAsync(0);
    expect(flushMutationQueue).toHaveBeenCalledTimes(1);
    expect(seen).toEqual([{ reason: "resume" }]);
  });
});

describe("재접속 뒤 감시 대상 원본 보존", () => {
  const source: WorkspaceItem = { ...task, id: "ref", itemType: "reference", attributes: {}, version: 4, content: "4판" };
  const server = { ...source, version: 5, content: "5판" };
  const removed = { ...source, id: "removed" };
  const added = { ...server, id: "added" };

  function reconnect() {
    const local = [source, removed];
    vi.mocked(idbGetItems).mockResolvedValue(local);
    network.mockResolvedValueOnce(Response.json({
      changes: [server, added], tombstones: [{ id: removed.id, version: 5, deletedAt: source.created_at }], hasMore: false,
    }));
    return local;
  }

  it("다른 설정 저장이 복귀 전 화면을 다시 보내도 서버에서 추가·수정·삭제한 원본을 되돌리지 않는다", async () => {
    const sync = syncFor("usr_a", "account-a");
    const local = reconnect();
    const latest = await sync.retrySync();
    expect(latest).toEqual([server, added]);
    vi.mocked(idbGetItems).mockResolvedValue(latest);
    await sync.syncUserData(local);
    expect(queueMutation).not.toHaveBeenCalled();
    expect(idbReplaceItems).toHaveBeenLastCalledWith("usr_a", [server, added]);
    await sync.syncUserData(latest);
    await sync.syncUserData([{ ...server, content: "직접 편집" }, added]);
    expect(queueMutation).toHaveBeenCalledExactlyOnceWith("usr_a", source.id, "update", 5, expect.objectContaining({ content: "직접 편집" }));
  });

  it("일반 동기화 조회 후 화면 반영보다 설정 저장이 빠른 경우에도 원본을 보호한다", async () => {
    const sync = syncFor("usr_a", "account-a");
    const local = reconnect();
    const latest = await sync.pullChanges(local);
    vi.mocked(idbGetItems).mockResolvedValue(latest);
    await sync.syncUserData(local);
    expect(queueMutation).not.toHaveBeenCalled();
    expect(idbReplaceItems).toHaveBeenLastCalledWith("usr_a", [server, added]);
  });

  it("화면 반영 전에 두 번 연속 동기화해도 처음 읽은 판을 덮어쓰기 요청으로 보지 않는다", async () => {
    const sync = syncFor("usr_a", "account-a");
    const local = reconnect();
    const first = await sync.retrySync();
    vi.mocked(idbGetItems).mockResolvedValue(first);
    const second = first.map(row => ({ ...row, version: 6, content: "6판" }));
    network.mockResolvedValueOnce(Response.json({ changes: second, tombstones: [], hasMore: false }));
    expect(await sync.retrySync()).toEqual(second);
    vi.mocked(idbGetItems).mockResolvedValue(second);
    await sync.syncUserData(local);
    expect(queueMutation).not.toHaveBeenCalled();
    expect(idbSaveConflict).not.toHaveBeenCalled();
    expect(idbReplaceItems).toHaveBeenLastCalledWith("usr_a", second);
  });

  it("다른 기기가 바꾼 판을 보지 못한 상태의 로컬 삭제는 서버로 보내지 않는다", async () => {
    const sync = syncFor("usr_a", "account-a");
    reconnect();
    const latest = await sync.retrySync();
    vi.mocked(idbGetItems).mockResolvedValue(latest);
    await sync.syncUserData([removed]);
    expect(queueMutation).not.toHaveBeenCalled();
    expect(idbReplaceItems).toHaveBeenLastCalledWith("usr_a", expect.arrayContaining([server, added]));
    expect(stateChanges).toHaveBeenCalledWith(expect.stringContaining("삭제"));
  });

  it("일반 동기화 응답을 화면에 적용하기 전에 복귀해도 첫 화면에 마지막 판을 표시한다", async () => {
    const local = reconnect();
    let screen = local;
    const sync = syncFor("usr_a", "account-a", update => { screen = update(screen) as WorkspaceItem[]; });
    const first = await sync.pullChanges(local);
    vi.mocked(idbGetItems).mockResolvedValue(first);
    const second = first.map(row => ({ ...row, version: 6, content: "6판" }));
    network.mockResolvedValueOnce(Response.json({ changes: second, tombstones: [], hasMore: false }));
    await sync.retrySync();
    expect(screen).toEqual(second);
  });

  it("처음 받았거나 복원한 자료도 화면 반영을 저장한 뒤에는 직접 삭제할 수 있다", async () => {
    let screen = [removed];
    const sync = syncFor("usr_a", "account-a", update => { screen = update(screen) as WorkspaceItem[]; });
    reconnect();
    const latest = await sync.retrySync();
    vi.mocked(idbGetItems).mockResolvedValue(latest);
    await sync.syncUserData(screen);
    expect(screen).toEqual(expect.arrayContaining(latest));
    expect(queueMutation).not.toHaveBeenCalled();
    await sync.syncUserData(screen);
    await sync.syncUserData([]);
    expect(queueMutation).toHaveBeenCalledTimes(2);
    expect(queueMutation).toHaveBeenNthCalledWith(1, "usr_a", source.id, "delete", 5);
    expect(queueMutation).toHaveBeenNthCalledWith(2, "usr_a", added.id, "delete", 5);
  });

  it("복귀 중 같은 자료를 직접 바꾸면 서버의 새 판을 덮지 않고 양쪽 사본으로 충돌을 남긴다", async () => {
    const sync = syncFor("usr_a", "account-a");
    reconnect();
    const latest = await sync.retrySync();
    vi.mocked(idbGetItems).mockResolvedValue(latest);
    const edited = { ...source, content: "동시 편집" };
    await sync.syncUserData([edited, removed]);
    expect(queueMutation).not.toHaveBeenCalled();
    expect(idbSaveConflict).toHaveBeenCalledWith("usr_a", expect.objectContaining({ localItem: edited, serverItem: server }));
    expect(idbReplaceItems).toHaveBeenLastCalledWith("usr_a", [edited, added]);
  });
});
