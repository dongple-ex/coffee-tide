import { afterEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceItem } from "../data/contracts";
import type { SyncMutation } from "../sync/contracts";
import { flushMutationQueue, queueMutation } from "./mutationQueue";
import {
  idbGetMutations, idbSaveItems, idbSaveConflict, idbRemoveMutations, idbDeleteItems,
  idbGetItems, idbGetConflicts, idbSaveMutation,
} from "./workspaceDb";

vi.mock("./workspaceDb", () => ({
  idbGetMutations: vi.fn(), idbSaveItems: vi.fn(), idbSaveConflict: vi.fn(),
  idbGetItems: vi.fn(async () => []), idbGetConflicts: vi.fn(async () => []), idbSaveMutation: vi.fn(),
  idbRemoveMutations: vi.fn(), idbDeleteItems: vi.fn(), idbGetMeta: vi.fn(async () => "device"),
}));

const timestamp = "2026-12-14T00:00:00.000Z";
const board: WorkspaceItem = {
  id: "board", source: "manual", sourceRef: "task", title: "같은 제목", content: "", created_at: timestamp,
  author: { name: "User" }, url: "", version: 1, itemType: "note", privacyScope: "cloud_private",
  aiPolicy: "disabled", updatedAt: timestamp,
  attributes: {
    workCanvas: { schema: 1, taskId: "task", title: "같은 제목", createdAt: timestamp, updatedAt: timestamp,
      cards: [], events: [], links: [] },
  },
};
const pending: SyncMutation = {
  mutationId: "first", itemId: board.id, operation: "create", deviceId: "tab", clientCreatedAt: timestamp, payload: board,
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

describe("업무 캔버스 응답 대조", () => {
  it.each([
    { ...board, attributes: { workCanvas: null } },
    { ...board, sourceRef: "other" },
    { ...board, deletedAt: timestamp },
    { ...board, attributes: { workCanvas: { ...board.attributes!.workCanvas as object, title: "다른 내용" } } },
  ])("같은 키의 다른 복사본은 충돌로 보존한다 (%#)", async serverItem => {
    vi.mocked(idbGetMutations).mockResolvedValue([pending]);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({
      results: [{ mutationId: pending.mutationId, status: "duplicate", serverItem }],
    })));
    const result = await flushMutationQueue("usr_a", [board]);
    expect(result.conflictCount).toBe(1);
    expect(idbSaveConflict).toHaveBeenCalledWith("usr_a", expect.objectContaining({ localItem: board, serverItem }));
    expect(idbSaveItems).not.toHaveBeenCalled();
    expect(idbDeleteItems).not.toHaveBeenCalled();
    expect(idbRemoveMutations).not.toHaveBeenCalled();
  });

  it("서버가 필드 순서만 바꾼 같은 보드는 중복 등록 성공으로 처리한다", async () => {
    const original = board.attributes!.workCanvas as Record<string, unknown>;
    const serverItem = { ...board, attributes: { workCanvas: Object.fromEntries(Object.entries(original).reverse()) } };
    vi.mocked(idbGetMutations).mockResolvedValue([pending]);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({
      results: [{ mutationId: pending.mutationId, status: "duplicate", serverItem }],
    })));
    const result = await flushMutationQueue("usr_a", [board]);
    expect(result.duplicateCount).toBe(1);
    expect(idbSaveItems).toHaveBeenCalledWith("usr_a", [serverItem]);
    expect(idbRemoveMutations).toHaveBeenCalledWith("usr_a", ["first"]);
  });

  it("전송을 시작한 계정을 명시하고 다른 항목 응답을 무시한다", async () => {
    vi.mocked(idbGetMutations).mockResolvedValue([pending]);
    const network = vi.fn().mockResolvedValue(Response.json({
      results: [{ mutationId: pending.mutationId, status: "applied", serverItem: { ...board, id: "elsewhere" } }],
    }));
    vi.stubGlobal("fetch", network);
    const result = await flushMutationQueue("usr_a", [board], "account-a");
    expect(network.mock.calls[0][1].headers["x-ct-owner"]).toBe("account-a");
    expect(result.rejectedCount).toBe(1);
    expect(idbSaveItems).not.toHaveBeenCalled();
    expect(idbRemoveMutations).not.toHaveBeenCalled();
  });

  it("손상된 보드의 기존 대기 항목은 보내거나 제거하지 않는다", async () => {
    vi.mocked(idbGetMutations).mockResolvedValue([{ ...pending, payload: { ...board, attributes: { workCanvas: null } } }]);
    const network = vi.fn();
    vi.stubGlobal("fetch", network);
    const result = await flushMutationQueue("usr_a", [board], "account-a");
    expect(network).not.toHaveBeenCalled();
    expect(result.rejectedCount).toBe(1);
    expect(idbRemoveMutations).not.toHaveBeenCalled();
  });

  it("기존 업무 항목의 동일 ID 처리를 유지한다", async () => {
    const task = { ...board, itemType: "task" as const, attributes: {} };
    const serverItem = { ...task, version: 2 };
    vi.mocked(idbGetMutations).mockResolvedValue([{ ...pending, payload: task }]);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({
      results: [{ mutationId: pending.mutationId, status: "duplicate", serverItem }],
    })));
    const result = await flushMutationQueue("usr_a", [task]);
    expect(result.duplicateCount).toBe(1);
    expect(idbSaveItems).toHaveBeenCalledWith("usr_a", [serverItem]);
  });
});

describe("보드의 전송과 늦은 응답", () => {
  const edited = { ...board, title: "최신 입력" };
  const update: SyncMutation = { ...pending, operation: "update", baseVersion: 1 };

  it("대기 변경을 합칠 때 최신 입력과 최초 버전을 보존한다", async () => {
    vi.mocked(idbGetMutations).mockResolvedValue([update]);
    const merged = await queueMutation("usr_a", board.id, "update", 9, edited);
    expect(merged).toMatchObject({ inputRevision: 2, baseVersion: 1, payload: edited });
    expect(idbSaveMutation).toHaveBeenCalledWith("usr_a", merged, edited);
  });

  it("응답이 도착할 때 같은 변경 ID의 입력이 바뀌었으면 새 입력을 지우지 않는다", async () => {
    vi.mocked(idbGetMutations).mockResolvedValue([update]);
    vi.stubGlobal("fetch", async () => {
      vi.mocked(idbGetMutations).mockResolvedValue([{ ...update, payload: edited }]);
      return Response.json({ results: [{ mutationId: pending.mutationId, status: "applied", serverItem: { ...board, version: 2 } }] });
    });
    const result = await flushMutationQueue("usr_a", [board]);
    expect(result.appliedCount).toBe(0);
    expect(idbRemoveMutations).not.toHaveBeenCalled();
    expect(idbSaveItems).not.toHaveBeenCalled();
  });

  it("대기열보다 최근에 저장된 별도 보드 사본을 이전 응답으로 교체하지 않는다", async () => {
    vi.mocked(idbGetMutations).mockResolvedValue([update]);
    vi.mocked(idbGetItems).mockResolvedValue([{ ...edited, version: 3 }]);
    vi.stubGlobal("fetch", async () => Response.json({
      results: [{ mutationId: pending.mutationId, status: "applied", serverItem: { ...board, version: 2 } }],
    }));
    const result = await flushMutationQueue("usr_a", [board]);
    expect(result.appliedCount).toBe(0);
    expect(idbSaveItems).not.toHaveBeenCalled();
    expect(idbRemoveMutations).not.toHaveBeenCalled();
  });

  it("저장소에만 남은 기존 업무 보드의 삭제 요청도 전송하지 않는다", async () => {
    vi.mocked(idbGetMutations).mockResolvedValue([{ ...update, operation: "delete", payload: undefined }]);
    vi.mocked(idbGetItems).mockResolvedValue([board]);
    const network = vi.fn();
    vi.stubGlobal("fetch", network);
    const result = await flushMutationQueue("usr_a", []);
    expect(result.rejectedCount).toBe(1);
    expect(network).not.toHaveBeenCalled();
    expect(idbDeleteItems).not.toHaveBeenCalled();
  });

  it("재접속 중 충돌한 감시 원본은 후속 편집이 있어도 해결 전까지 전송하지 않는다", async () => {
    const localItem: WorkspaceItem = { ...board, id: "ref", itemType: "reference", sourceRef: undefined,
      attributes: {}, version: 4, content: "원래 기기의 편집" };
    const serverItem = { ...localItem, version: 5, content: "다른 기기의 편집" };
    const next = { ...localItem, content: "후속 편집" };
    vi.mocked(idbGetMutations).mockResolvedValue([{ ...update, itemId: next.id, payload: next, baseVersion: 4 }]);
    vi.mocked(idbGetConflicts).mockResolvedValue([{ itemId: next.id, localItem, serverItem, detectedAt: timestamp, resolved: false }]);
    const network = vi.fn();
    vi.stubGlobal("fetch", network);
    const result = await flushMutationQueue("usr_a", [next]);
    expect(result).toMatchObject({ conflictCount: 1, sentCount: 0, conflicts: [{ localItem, serverItem }] });
    expect(network).not.toHaveBeenCalled();
    expect(idbRemoveMutations).not.toHaveBeenCalled();
  });

  it("이미 충돌한 보드는 서버에 다시 보내지 않는다", async () => {
    vi.mocked(idbGetMutations).mockResolvedValue([update]);
    vi.mocked(idbGetConflicts).mockResolvedValue([{ itemId: board.id, localItem: board, serverItem: edited, detectedAt: timestamp, resolved: false }]);
    const network = vi.fn();
    vi.stubGlobal("fetch", network);
    const result = await flushMutationQueue("usr_a", [board]);
    expect(result.conflictCount).toBe(1);
    expect(network).not.toHaveBeenCalled();
    expect(idbRemoveMutations).not.toHaveBeenCalled();
  });

  it("응답 유실 후 전송을 시작한 입력과 변경 번호를 유지한다", async () => {
    vi.mocked(idbGetMutations).mockResolvedValue([update]);
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("network")));
    const result = await flushMutationQueue("usr_a", [board]);
    expect(result.deferredCount).toBe(1);
    expect(idbSaveMutation).toHaveBeenCalledWith("usr_a", { ...update, dispatched: true });
    expect(idbRemoveMutations).not.toHaveBeenCalled();
    expect(idbSaveItems).not.toHaveBeenCalled();
  });
});

describe("확인된 보드만 재전송", () => {
  const checked: SyncMutation = { ...pending, operation: "update", baseVersion: 1 };
  it.each([
    { ...checked, mutationId: "newer-change" },
    { ...checked, payload: { ...board, title: "추가 입력" } },
    { ...checked, baseVersion: 2 },
  ])("전송 직전 변경 번호·본문·기준 버전이 달라지면 보류한다 (%#)", async changed => {
    vi.mocked(idbGetMutations).mockResolvedValue([changed]);
    const network = vi.fn();
    vi.stubGlobal("fetch", network);
    const result = await flushMutationQueue("usr_a", [board], "a", board.id, () => true, checked);
    expect(result.deferredCount).toBe(1);
    expect(network).not.toHaveBeenCalled();
    expect(idbSaveMutation).not.toHaveBeenCalled();
    expect(idbRemoveMutations).not.toHaveBeenCalled();
  });
});
