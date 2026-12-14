import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { manualItemsStorageKey } from "@/app/hooks/useManualItems";
import type { UnifiedData } from "../types/unified";
import { importGuestBoard } from "./guestBoardImport";
import type { CanvasDocument } from "./types";
import {
  addWorkCard, connectWorkCards, createBoardItem, readBoard, removeWorkCard, withBoard,
} from "./workCanvas";

const time = "2026-12-14T03:00:00Z";
const guest: UnifiedData = {
  id: "guest-task", source: "manual", title: "자료", content: "게스트 본문",
  created_at: time, author: { name: "나" }, url: "",
};
const account = { ...guest, id: "user-task", title: "대상", content: "계정 본문" };
const doc: CanvasDocument = {
  id: "constructor", title: "원문", type: "email", content: "  한글 ☕️\r\n", createdAt: time, updatedAt: time,
};
const parent = createBoardItem(guest, [guest]);
const first = addWorkCard(readBoard(parent)!, { kind: "document", id: "__proto__", title: doc.title, document: doc });
const second = addWorkCard(first, { kind: "task", id: "toString", title: guest.title, itemId: guest.id });
const linked = connectWorkCards(second, "__proto__", "toString");
const board = removeWorkCard(addWorkCard(linked, { kind: "note", id: "removed", title: "메모" }), "removed");
const source = withBoard(parent, board);
const original = JSON.stringify([guest, source]);
const options = {
  guestBoardItemId: source.id, targetTask: account, ownerScope: "A", confirmed: true, items: [account],
};
const readGuest = vi.fn((key: string) => key === manualItemsStorageKey("guest") ? original : null);
const write = vi.fn();
const commit = vi.fn();

beforeEach(() => {
  vi.stubGlobal("window", {});
  vi.stubGlobal("localStorage", { getItem: readGuest, setItem: write, removeItem: write });
});
afterEach(() => {
  expect(write).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("명시적 게스트 캔버스 복사", () => {
  it.each([{ ownerScope: "" }, { ownerScope: "guest" }, { ownerScope: " guest " }, { confirmed: false }])(
    "계정 확인 전에 게스트 원문을 읽지 않는다 (%#)", async (change) => {
      await expect(importGuestBoard({ ...options, ...change, commit })).rejects.toThrow("계정과 대상 업무");
      expect(readGuest).not.toHaveBeenCalled();
      expect(commit).not.toHaveBeenCalled();
    }
  );

  it("같은 제목의 다른 업무나 기존 계정 보드에 덮어쓰지 않는다", async () => {
    const conflict = createBoardItem(account, [account]);
    for (const items of [[], [guest], [account, account], [account, conflict]]) {
      await expect(importGuestBoard({ ...options, items, commit })).rejects.toThrow();
    }
    expect(commit).not.toHaveBeenCalled();
  });

  it("원본과 같은 ID의 계정 업무라도 사본에 새 ID를 부여하고 연결선과 이력을 다시 매핑한다", async () => {
    const selected = { ...account, id: guest.id };
    const { item, map } = await importGuestBoard({ ...options, targetTask: selected, items: [selected], commit });
    const copy = readBoard(item)!;
    expect(commit).toHaveBeenCalledExactlyOnceWith(item);
    expect(map.boards[source.id]).toBe(item.id);
    expect(item.id).not.toBe(source.id);
    expect(item).toMatchObject({ sourceRef: selected.id, title: selected.title, aiPolicy: "disabled" });
    expect(copy.cards[0].id).toBe(map.cards["__proto__"]);
    expect(copy.cards[0].id).not.toBe(board.cards[0].id);
    expect(copy.cards[0].document).toEqual({ ...doc, id: map.documents[doc.id] });
    expect(copy.cards[0].document?.id).not.toBe(doc.id);
    expect(copy.links).toEqual([{ from: copy.cards[0].id, to: map.cards["toString"] }]);
    expect(copy.events.at(-1)?.cardId).toBe(map.cards.removed);
    expect(copy.events.at(-1)?.id).not.toBe(board.events.at(-1)?.id);
    expect(JSON.stringify([guest, source])).toBe(original);
  });

  it("다른 계정 업무를 고르면 기존 업무로 연결된 카드도 해당 업무로 복사한다", async () => {
    const { item, map } = await importGuestBoard(options);
    expect(map.tasks[guest.id]).toBe(account.id);
    expect(readBoard(item)).toMatchObject({ taskId: account.id, title: account.title });
    expect(readBoard(item)?.cards[1].itemId).toBe(account.id);
  });

  it("계정에 같은 ID가 있어도 다른 게스트 자료에 임의 연결하지 않는다", async () => {
    const foreign = addWorkCard(linked, { kind: "link", title: "다른 자료", itemId: account.id });
    readGuest.mockReturnValueOnce(JSON.stringify([guest, withBoard(parent, foreign)]));
    await expect(importGuestBoard({ ...options, commit })).rejects.toThrow("자동 연결하지 않습니다");
    expect(commit).not.toHaveBeenCalled();
  });

  it("게스트 보드가 없거나 중복 또는 손상 상태면 복사하지 않는다", async () => {
    for (const bad of ["{", "[]", JSON.stringify([guest, source, source]), JSON.stringify([guest, { ...source, version: 0 }])]) {
      readGuest.mockReturnValueOnce(bad);
      await expect(importGuestBoard({ ...options, commit })).rejects.toThrow();
    }
    expect(commit).not.toHaveBeenCalled();
  });

  it("게스트 원본 업무가 없거나 중복·삭제 상태면 복사하지 않는다", async () => {
    for (const rows of [[source], [guest, guest, source], [{ ...guest, deletedAt: time }, source]]) {
      readGuest.mockReturnValueOnce(JSON.stringify(rows));
      await expect(importGuestBoard({ ...options, commit })).rejects.toThrow("게스트 업무");
    }
    expect(commit).not.toHaveBeenCalled();
  });

  it("복사 중 게스트 상위 버전만 바뀌어도 계정에 기록하지 않는다", async () => {
    const changed = JSON.stringify([guest, { ...source, version: source.version + 1 }]);
    readGuest.mockReturnValueOnce(original).mockReturnValueOnce(changed);
    await expect(importGuestBoard({ ...options, commit })).rejects.toThrow("변경되었습니다");
    expect(commit).not.toHaveBeenCalled();
  });

  it("복사 도중 원본이 바뀌면 해당 계정에 기록하지 않는다", async () => {
    readGuest.mockReturnValueOnce(original).mockReturnValueOnce(JSON.stringify([guest, parent]));
    await expect(importGuestBoard({ ...options, commit })).rejects.toThrow("변경되었습니다");
    expect(commit).not.toHaveBeenCalled();
  });

  it("알 수 없는 첨부는 원본에 남기고 일부 카드만 가져오지 않는다", async () => {
    const card = { ...board.cards[1], kind: "asset" as const, asset: { storage: "unknown" } };
    const legacy = withBoard(parent, { ...board, cards: [board.cards[0], card] });
    readGuest.mockReturnValueOnce(JSON.stringify([guest, legacy]));
    await expect(importGuestBoard({ ...options, commit })).rejects.toThrow("첨부 형식");
    expect(commit).not.toHaveBeenCalled();
  });
});
