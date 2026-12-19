import { describe, expect, it } from "vitest";
import type { WorkspaceItem } from "../data/contracts";
import { addWorkCard, createBoardItem, readBoard, withBoard } from "../canvas/workCanvas";
import { workspaceDbName } from "../browser/workspaceDb";
import type { SyncConflict } from "./contracts";
import { buildConflictResolutionPlan } from "./conflictResolution";

const baseItem: WorkspaceItem = {
  id: "task-1",
  source: "manual",
  title: "업무 기획서",
  content: "로컬 내용",
  created_at: "2026-08-14T08:00:00.000Z",
  author: { name: "User" },
  url: "",
  status: "pending",
  version: 1,
  itemType: "task",
  privacyScope: "cloud_private",
  aiPolicy: "cloud_allowed",
  updatedAt: "2026-08-14T08:00:00.000Z",
};

function conflict(serverPatch: Partial<WorkspaceItem> = {}): SyncConflict {
  return {
    itemId: baseItem.id,
    localItem: { ...baseItem, content: "이 기기 수정 내용" },
    serverItem: { ...baseItem, content: "클라우드 수정 내용", ...serverPatch },
    detectedAt: "2026-08-14T09:00:00.000Z",
    resolved: false,
  };
}

describe("sync conflict resolution", () => {
  const now = "2026-08-14T10:00:00.000Z";

  it("keeps the local item at the next optimistic version", () => {
    const result = buildConflictResolutionPlan(
      [baseItem],
      "keep_local",
      conflict({ version: 4 }),
      { now, copyId: "unused" }
    );

    expect(result.items[0]).toMatchObject({ version: 5, updatedAt: now, deletedAt: undefined });
    expect(result.mutation).toMatchObject({ operation: "update", baseVersion: 4 });
  });

  it("applies a cloud tombstone when the server version is selected", () => {
    const result = buildConflictResolutionPlan(
      [baseItem],
      "keep_server",
      conflict({ version: 2, deletedAt: now }),
      { now, copyId: "unused" }
    );

    expect(result.items).toHaveLength(0);
    expect(result.mutation).toBeUndefined();
  });

  it("keeps the cloud item and creates one bounded local copy", () => {
    const result = buildConflictResolutionPlan(
      [baseItem],
      "keep_both",
      conflict({ version: 3 }),
      { now, copyId: "sync-copy-safe-id" }
    );

    expect(result.items.map((item) => item.id)).toEqual(
      expect.arrayContaining([baseItem.id, "sync-copy-safe-id"])
    );
    expect(result.mutation).toMatchObject({ itemId: "sync-copy-safe-id", operation: "create" });
    expect(result.items.find((item) => item.id === "sync-copy-safe-id")?.attributes).toMatchObject({
      conflictSourceId: baseItem.id,
    });
  });

  it("isolates guest and signed-in IndexedDB databases", () => {
    expect(workspaceDbName("guest")).toBe("coffeeTide_workspace_db");
    expect(workspaceDbName("guest")).not.toBe(workspaceDbName("usr_alice"));
    expect(workspaceDbName("usr_alice")).not.toBe(workspaceDbName("usr_bob"));
  });
});

describe("캔버스 충돌 보호", () => {
  const now = "2026-12-14T10:00:00.000Z";
  const options = { now, copyId: "board-copy" };
  const item = createBoardItem(baseItem, []);
  const first = addWorkCard(readBoard(item)!, {
    id: "card", kind: "document", title: "원본",
    document: { id: "doc", type: "doc", title: "원본", content: "변경", createdAt: now, updatedAt: now },
  });
  const original = addWorkCard(first, { id: "note", kind: "note", title: "참고" });
  const local = withBoard(item, { ...original, links: [{ from: "card", to: "note" }] });
  const collision = (other: WorkspaceItem): SyncConflict => ({
    itemId: item.id, localItem: local, serverItem: { ...other, version: 3 }, detectedAt: now, resolved: false,
  });
  it.each([
    { ...local, deletedAt: now },
    withBoard(local, { ...original, cards: original.cards.slice(1) }),
    withBoard(local, { ...original, cards: original.cards.map(card => ({ ...card, archived: true })) }),
    withBoard(local, { ...original, cards: original.cards.map(card => card.document ?
      { ...card, document: { ...card.document, id: "different" } } : card) }),
    withBoard(local, { ...original, cards: original.cards.map(card => card.document ?
      { ...card, document: { ...card.document, content: "다른 본문" } } : card) }),
  ])("일반 충돌 선택으로 삭제·보관·분리·변경을 되돌릴 수 없다 (%#)", server => {
    expect(() => buildConflictResolutionPlan([local], "keep_local", collision(server), options)).toThrow();
  });

  it("사본에서 내부 문서와 카드 ID를 새로 연결하고 원래 보드는 그대로 둔다", () => {
    const before = structuredClone(local);
    const result = buildConflictResolutionPlan([local], "keep_both", collision(local), options);
    const copy = result.items.find(row => row.id === options.copyId)!;
    const copied = readBoard(copy)!;
    expect(copied.cards[0].id).not.toBe("card");
    expect(copied.cards[1].id).not.toBe("note");
    expect(copied.cards[0].document?.id).not.toBe("doc");
    expect(copied.cards[0].document?.content).toBe("변경");
    expect(copied.links).toEqual([{ from: copied.cards[0].id, to: copied.cards[1].id }]);
    expect(copied.events[0].cardId).toBe(copied.cards[0].id);
    expect(result.mutation?.payload).toEqual(copy);
    expect(local).toEqual(before);
    expect(result.items.find(row => row.id === local.id)).toEqual({ ...local, version: 3 });
  });
});
