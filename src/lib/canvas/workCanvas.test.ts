import { describe, expect, it } from "vitest";
import { mapUnifiedItemFromDb, mapUnifiedItemToDbRow } from "../data/mappers";
import { isWorkflowTask } from "../data/itemTypes";
import { canItemBeIndexed, canItemBeSentToCloudAi } from "../knowledge/policy";
import type { UnifiedData } from "../types/unified";
import type { CanvasDocument } from "./types";
import {
  addWorkCard, assertBoardSize, boardFits, connectWorkCards, createBoardItem, isWorkBoard,
  isWorkCanvasItem, moveWorkCard, readBoard, removeWorkCard, toggleWorkCheck, withBoard,
} from "./workCanvas";

const time = "2026-12-14T00:00:00Z";
const task: UnifiedData = {
  id: "task-a", title: "같은 이름", content: "업무 내용", source: "manual",
  created_at: time, author: { name: "나" }, url: "",
};
const document: CanvasDocument = {
  id: "d", title: "납품 안내", type: "email", content: "한글 📝\r\n\t  원문  \r\n",
  createdAt: time, updatedAt: time, sourceQuestion: "출처", history: ["수정 전"], historyIndex: 0,
};
const parent = createBoardItem(task, [task]);
const empty = readBoard(parent)!;
const attached = addWorkCard(empty, { kind: "document", title: document.title, document });

describe("업무 캔버스 저장과 연결", () => {
  it("빈 보드를 업무와 구분하고 업무 제목이 같아도 같은 항목에 쓰지 않는다", () => {
    const other = createBoardItem({ ...task, id: "task-b" }, [task, parent]);
    expect(parent).toMatchObject({
      id: "work-canvas:task-a", source: "manual", itemType: "note", sourceRef: task.id,
      aiPolicy: "disabled", privacyScope: "cloud_private",
    });
    expect(isWorkflowTask(parent)).toBe(false);
    expect(canItemBeIndexed(parent)).toBe(false);
    expect(canItemBeSentToCloudAi(parent)).toBe(false);
    expect(isWorkCanvasItem(task)).toBe(false);
    expect(empty.cards).toEqual([]);
    expect(readBoard(other)?.cards).toEqual([]);
    expect(other.id).not.toBe(parent.id);
    expect(() => createBoardItem(task, [parent])).toThrow("기존 캔버스");
    expect(() => withBoard(other, attached)).toThrow("일치하지");
  });

  it("일반 문서의 원문과 출처, 상위 속성과 실제 ID를 동기화 왕복 후에도 유지한다", () => {
    const copy = { ...parent, id: "recovery", version: 12, attributes: { ...parent.attributes, conflictSourceId: parent.id } };
    const updated = withBoard(copy, attached);
    const saved = mapUnifiedItemFromDb(JSON.parse(JSON.stringify(mapUnifiedItemToDbRow(updated, "account"))));
    expect(saved).toMatchObject({ id: "recovery", version: 12, attributes: { conflictSourceId: parent.id } });
    expect(readBoard(saved)).toEqual(attached);
    expect(attached.cards[0].document).toEqual({
      id: document.id, type: document.type, title: document.title, content: document.content,
      createdAt: time, updatedAt: time, sourceQuestion: "출처",
    });
    expect(document.history).toEqual(["수정 전"]);
    expect(readBoard(parent)?.cards).toEqual([]);
    expect(() => addWorkCard(attached, { kind: "document", title: document.title, document })).toThrow("이미");
  });

  it("상위 ID 길이가 240자를 넘거나 이미 쓰인 경우 다른 식별자를 사용한다", () => {
    const id = "a".repeat(240);
    const item = createBoardItem({ ...task, id }, []);
    expect(item.id.length).toBeLessThanOrEqual(240);
    expect(readBoard(item)?.taskId).toBe(id);
    const reserved = { ...task, id: parent.id };
    expect(createBoardItem(task, [reserved]).id).not.toBe(reserved.id);
    expect(() => createBoardItem({ ...task, id }, [item])).toThrow("기존 캔버스");
  });

  it.each([
    null, { ...empty, schema: 2 }, { ...empty, title: null }, { ...empty, events: [null] },
    { ...empty, links: [{ from: "missing", to: "missing" }] },
    { ...empty, cards: [...attached.cards, ...attached.cards] },
    { ...empty, cards: [{ ...attached.cards[0], x: -1 }] },
    { ...empty, cards: [{ ...attached.cards[0], document: { ...document, content: null } }] },
  ])("손상된 보드는 숨김 대상에 유지하고 빈 보드로 덮어쓰지 않는다 (%#)", (workCanvas) => {
    const damaged = { ...parent, attributes: { workCanvas } };
    expect(isWorkCanvasItem(damaged)).toBe(true);
    expect(readBoard(damaged)).toBeNull();
    expect(() => withBoard(damaged, empty)).toThrow("일치하지");
    expect(() => createBoardItem(task, [damaged])).toThrow("기존 캔버스");
  });

  it("삭제된 보드나 정책 및 대상이 변경된 보드에 저장하지 않는다", () => {
    for (const changes of [
      { deletedAt: time }, { sourceRef: "other" }, { aiPolicy: "cloud_allowed" as const }, { version: 0 },
    ]) {
      expect(() => withBoard({ ...parent, ...changes }, attached)).toThrow("일치하지");
    }
  });

  it("수정한 카드와 관련된 연결선만 변경한다", () => {
    const first = addWorkCard(empty, { kind: "note", title: "메모", id: "a" });
    const second = addWorkCard(first, { kind: "checklist", title: "확인", id: "b", x: 0, y: 0 });
    const third = addWorkCard(second, { kind: "link", title: "참고", url: "https://example.com", id: "c" });
    const linked = connectWorkCards(connectWorkCards(connectWorkCards(third, "a", "b"), "b", "a"), "b", "c");
    expect(() => connectWorkCards(linked, "a", "a")).toThrow("다른 카드");
    expect(() => connectWorkCards(linked, "a", "b")).toThrow("이미 연결");
    expect(() => connectWorkCards(linked, "a", "missing")).toThrow("찾을 수");
    expect(() => toggleWorkCheck(linked, "a")).toThrow("체크리스트");
    expect(() => moveWorkCard(linked, "a", Infinity, 0)).toThrow("위치");
    expect(() => moveWorkCard(linked, "a", 0, -1)).toThrow("위치");
    expect(moveWorkCard(linked, "b", 0, 0)).toBe(linked);
    const moved = moveWorkCard(toggleWorkCheck(linked, "b"), "b", 131, 255);
    expect(linked.cards[1]).toMatchObject({ x: 0, y: 0, checked: false });
    const removed = removeWorkCard(moved, "a");
    expect(removed.cards[0]).toMatchObject({ id: "b", x: 131, y: 255, checked: true });
    expect(removed.cards[1]).toEqual(third.cards[2]);
    expect(removed.links).toEqual([{ from: "b", to: "c" }]);
    expect(removed.events.at(-1)).toMatchObject({ cardId: "a", actor: "user" });
    expect(isWorkBoard(removed)).toBe(true);
  });

  it("먼저 넣은 카드를 지우고 새 카드를 더해도 다른 카드와 위치가 겹치지 않는다", () => {
    const pair = addWorkCard(attached, { kind: "note", title: "메모" });
    const single = removeWorkCard(pair, pair.cards[0].id);
    const result = addWorkCard(single, { kind: "note", title: "새 메모" });
    const positions = result.cards.map(({ x, y }) => [x, y]);
    expect(positions[0]).not.toEqual(positions[1]);
  });

  it("문서 이력이 포함된 보드와 잘못된 기기 첨부 메타데이터는 새로 저장하지 않는다", () => {
    const withHistory = { ...attached, cards: [{ ...attached.cards[0], document }] };
    expect(() => withBoard(parent, withHistory)).toThrow("일치하지");
    const asset = { id: "local", storage: "local" as const, name: "file", mimeType: "text/plain", size: -1 };
    expect(() => addWorkCard(empty, { kind: "asset", title: "첨부", asset })).toThrow("첨부");
  });

  it("다른 기기에서 인식할 수 없는 첨부 카드와 속성을 보존한다", () => {
    const card = { id: "legacy", kind: "asset" as const, title: "기존 첨부", body: "", x: 12, y: 32,
      asset: { dataVersion: "legacy", source: "other" }, unknownField: "preserved" };
    const original = { ...empty, cards: [card] };
    const result = withBoard(parent, addWorkCard(original, { kind: "note", title: "메모" }));
    expect(readBoard(result)?.cards[0]).toEqual(card);
  });

  it.each(["javascript:alert(0)", "data:text/html,hello", "file:///some", "//relative.test", "http://"])(
    "HTTP·HTTPS 외의 주소를 허용하지 않는다 (%s)", (url) => {
      expect(() => addWorkCard(empty, { kind: "link", title: "연결", url })).toThrow("HTTPS");
      expect(isWorkBoard({ ...attached, cards: [{ ...attached.cards[0], url }] })).toBe(false);
    }
  );

  it("보드 UTF-8 바이트 한도와 최종 요청 UTF-16 길이 한도를 따로 적용한다", () => {
    const bytes = new TextEncoder().encode(JSON.stringify(attached)).byteLength;
    const exact = { ...attached, title: attached.title + "a".repeat(210_000 - bytes) };
    const overflow = { ...exact, title: exact.title + "a" };
    expect(boardFits(exact)).toBe(true);
    expect(boardFits(overflow)).toBe(false);
    expect(() => withBoard(parent, overflow)).toThrow("210,000");
    const payload = { ...withBoard(parent, exact), workNote: "📝" };
    payload.workNote += "가".repeat(262_144 - JSON.stringify(payload).length);
    expect(() => assertBoardSize(exact, payload)).not.toThrow();
    expect(() => withBoard({ ...payload, workNote: payload.workNote + "1" }, exact)).toThrow("262,144");
    expect(readBoard(parent)).toEqual(empty);
  });
});
