import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { UnifiedData } from "../types/unified";
import type { CanvasDocument, CanvasDocType } from "./types";
import {
  addWorkCard, connectWorkCards, createBoardItem, moveWorkCard, readBoard, removeWorkCard, withBoard,
} from "./workCanvas";
import {
  applyWorkChange, documentEqual, documentHash, documentLinks, findWorkDocument,
  isNewDocumentReady, type WorkChange, type WorkTarget,
} from "./workEditor";

const owner = "guest";
const created = "2026-12-14T00:00:00.000Z";
const task: UnifiedData = { id: "t", source: "manual", title: "같은 제목", content: "", author: { name: "나" }, created_at: created, url: "" };
const second = { ...task, id: "t2" };
const base: CanvasDocument = {
  id: "d", title: "  안내문 ", type: "doc", content: "배송 📦 20일\r\n20일  \n",
  createdAt: created, updatedAt: created, sourceQuestion: "원문 출처",
};
const draft: CanvasDocument = { ...base, title: "일정", type: "email", content: "배송 📦 20일\r\n22일  \n" };

function fixture(forTask: UnifiedData, doc: CanvasDocument = base) {
  const item = { ...createBoardItem(forTask, []), id: "복구 사본 " + forTask.id, version: 11 };
  const first = addWorkCard(readBoard(item)!, { id: "C", kind: "document", title: doc.title, document: doc, x: 34, y: 56 });
  const note = addWorkCard(first, { id: "N", kind: "note", title: "메모" });
  return withBoard(item, connectWorkCards(note, "C", "N"));
}

const parent = fixture(task);
const other = fixture(second, { ...base, id: "another" });
const board = readBoard(parent)!;
const source = [task, parent, second, other];
const target: WorkTarget = { ownerScope: owner, taskId: task.id, boardItemId: parent.id, cardId: "C", documentId: "d" };
const change: WorkChange = { target, baseVersion: 11, base, draft, action: "edit" };
const apply = (edits: Partial<WorkChange>, items = source) => applyWorkChange(items, owner, { ...change, ...edits });
const read = (items = source) => findWorkDocument(items, target, owner);

describe("업무 문서의 저장 기준", () => {
  it.each<CanvasDocType>(["doc", "email", "report", "meeting_note", "checklist", "code"])("%s 원본 그대로의 지문을 계산한다", async type => {
    const content = "  | 빈칸 | 배경 |\r\n| --: | :--- |\r\n| | a\\|b |\r\n```js\r\n  code\r\n```\r\n*지문*  ";
    const doc = { ...base, type, content };
    const expected = createHash("sha256").update(JSON.stringify([base.title, type, content])).digest("hex");
    const local = { ...doc, id: "different", history: ["기기 이력"], sourceQuestion: "질문", updatedAt: "2026-12-14T12:00:00Z" };
    expect(await documentHash(doc)).toBe(expected);
    expect(await documentHash(local)).toBe(expected);
    expect(documentEqual(local, doc)).toBe(true);
    for (const edit of [{ title: base.title.trim() }, { content: content.replaceAll("\r", "") }, { content: content.trimEnd() }]) {
      expect(await documentHash({ ...doc, ...edit })).not.toBe(expected);
      expect(documentEqual({ ...doc, ...edit }, doc)).toBe(false);
    }
  });

  it("실제 상위 키와 전체 대상이 일치해야만 열며 읽거나 그대로 닫아도 쓰기가 없다", () => {
    expect(read()?.document).toEqual(base);
    expect(read()?.item).toBe(parent);
    expect(apply({ draft: base })).toBe(parent);
    for (const key of Object.keys(target)) {
      const invalid = { ...target, [key]: "다른 대상" };
      expect(findWorkDocument(source, invalid, owner)).toBeNull();
      expect(() => apply({ target: invalid })).toThrow();
    }
    expect(findWorkDocument(source, target, "다른 계정")).toBeNull();
    expect(() => applyWorkChange(source, "다른 계정", change)).toThrow();
    const removed = withBoard(parent, removeWorkCard(board, target.cardId));
    const deletedTask = { ...task, deletedAt: created };
    const deletedBoard = { ...parent, deletedAt: created };
    for (const items of [[parent], [task], [task, parent, parent], [task, task, parent], [task, removed], [task, deletedBoard], [deletedTask, parent]]) {
      expect(read(items)).toBeNull();
      expect(() => apply({}, items)).toThrow();
    }
  });

  it("원본의 대상 문서와 카드 제목만 편집하고 출처와 다른 필드는 유지한다", () => {
    const before = structuredClone(source);
    const injected = { ...draft, createdAt: "2025-01-01T00:00:00Z", sourceQuestion: "다른 질문", history: ["불필요한 이력"] };
    const result = apply({ draft: injected });
    const next = readBoard(result)!;
    expect(result.version).toBe(11);
    expect(result.attributes?.workCanvas).toBe(next);
    expect(result.id).toBe(parent.id);
    expect(next.cards[0]).toEqual({
      ...board.cards[0], title: draft.title, document: { ...draft, updatedAt: next.updatedAt },
    });
    expect(next.cards[1]).toBe(board.cards[1]);
    expect(next.links).toBe(board.links);
    expect(next.events.slice(0, -1)).toEqual(board.events);
    expect(next.events.at(-1)).toMatchObject({ cardId: "C", actor: "user", label: "문서 수정" });
    expect(source).toEqual(before);
    expect(read()?.document).toEqual(base);
    expect(() => apply({ draft: { ...draft, id: "다른 문서" } })).toThrow();
  });

  it("같은 업무의 복구본, 다른 업무의 공유본, 손상된 목록과 미확인 연결을 구분한다", () => {
    expect(documentLinks(source, base.id).status).toBe("single");
    expect(documentLinks(source, "없는 ID").status).toBe("missing");
    expect(documentLinks(source, base.id, false).status).toBe("unknown");
    const damaged = { ...other, attributes: { workCanvas: { schema: 5 } } };
    expect(documentLinks([task, parent, damaged], base.id).status).toBe("unknown");
    expect(documentLinks([task, parent, parent], base.id).status).toBe("unknown");
    expect(() => apply({ complete: false })).toThrow("단일 연결");
    expect(() => apply({}, [task, parent, damaged])).toThrow("단일 연결");
    const copy = { ...parent, id: "같은 업무 복구 사본" };
    expect(documentLinks([...source, copy], base.id).status).toBe("shared");
    expect(() => apply({}, [...source, copy])).toThrow("단일 연결");
  });

  it("공유 문서를 확인 후 분리할 때 한 카드의 문서 ID만 바꾸고 재시도 시 재사용한다", () => {
    const shared = fixture(second);
    const rows = [task, parent, second, shared];
    const split: Partial<WorkChange> = { action: "split", confirmed: true, draft: { ...base, id: "d2" } };
    const linked = documentLinks(rows, base.id);
    expect(linked.links.map(link => link.taskId)).toEqual(["t", "t2"]);
    expect(linked.status).toBe("shared");
    expect(() => apply({}, rows)).toThrow("단일 연결");
    expect(() => apply({ ...split, confirmed: false }, rows)).toThrow("확인");
    expect(() => apply({ ...split, draft: base }, rows)).toThrow();
    expect(() => apply({ ...split, draft: { ...draft, id: "d2" } }, rows)).toThrow();
    expect(() => apply({ ...split, draft: { ...base, id: "another" } })).toThrow();
    const saved = apply(split, rows);
    const next = readBoard(saved)!;
    expect(next.cards[0]).toEqual({ ...board.cards[0], document: { ...base, id: "d2" } });
    expect(next.cards[1]).toBe(board.cards[1]);
    expect(next.links).toBe(board.links);
    expect(readBoard(shared)!.cards[0].document).toEqual(base);
    const after = [task, saved, second, shared];
    expect(apply(split, after)).toBe(saved);
    expect(() => apply({}, after)).toThrow();
    expect(read(after)).toBeNull();
    expect(documentLinks(after, base.id).links.map(link => link.taskId)).toEqual(["t2"]);
  });

  it("빈 초안은 쓰지 않고 실제 입력 후 같은 카드와 문서 ID로 한 번만 만든다", () => {
    const blank = { ...base, id: "new", title: "새 문서", content: "  \r\n\t" };
    const create: Partial<WorkChange> = {
      target: { ...target, cardId: "new-card", documentId: blank.id }, action: "create", base: null, draft: blank,
    };
    expect(isNewDocumentReady(blank)).toBe(false);
    expect(() => apply(create)).toThrow();
    expect(board.cards).toHaveLength(2);
    const added = { ...create, draft: { ...blank, title: "제목만 작성", history: ["기기 전용"] } };
    const saved = apply(added);
    expect(readBoard(saved)!.cards).toHaveLength(3);
    expect(readBoard(saved)!.cards.at(-1)?.document).toEqual({ ...blank, title: "제목만 작성" });
    expect(apply(added, [task, saved])).toBe(saved);
    expect(() => apply({ ...added, baseVersion: 10 })).toThrow();
    expect(() => apply({ ...added, target: { ...target, documentId: blank.id } })).toThrow();
    const written = apply({ ...create, draft: { ...blank, content: "첫 입력" } });
    expect(readBoard(written)!.cards.at(-1)?.document?.id).toBe(blank.id);
  });

  it("버전 충돌 시 이동된 위치를 한 번만 보존하고 본문 충돌은 원본 양쪽을 보존한다", () => {
    const moved = { ...withBoard(parent, moveWorkCard(board, target.cardId, 303, 500)), version: 12 };
    const movedRows = [task, moved];
    const merged = readBoard(apply({}, movedRows))!;
    expect(merged.cards[0]).toMatchObject({ x: 303, y: 500, document: { content: draft.content } });
    expect(merged.events.at(-2)?.label).toBe("카드 이동");
    expect(() => apply({ retry: true }, movedRows)).toThrow("비교");
    expect(() => apply({ baseVersion: 13 }, movedRows)).toThrow("비교");
    expect(() => apply({ baseVersion: 0 })).toThrow();
    expect(() => apply({ baseVersion: 11.5 })).toThrow();
    expect(() => apply({ action: "archive", draft: base }, movedRows)).toThrow("비교");
    const changed = fixture(task, { ...base, content: "다른 기기 변경" });
    expect(() => apply({}, [task, changed])).toThrow("비교");
    expect(readBoard(changed)?.cards[0].document?.content).toBe("다른 기기 변경");
    expect(draft.content).toContain("22일");
  });

  it("보관은 해당 카드에서만 가능하며, 보관·삭제·분리 후 늦게 도착한 수정은 거절한다", () => {
    const archived = apply({ action: "archive", draft: base });
    expect(readBoard(archived)!.cards[0]).toEqual({ ...board.cards[0], archived: true });
    expect(readBoard(archived)!.cards[1]).toBe(board.cards[1]);
    expect(() => apply({}, [task, archived])).toThrow("보관");
    expect(() => apply({ action: "archive" })).toThrow("먼저 저장");
    expect(() => apply({ action: "restore", draft: base })).toThrow("보관");
    expect(() => apply({ action: "restore", draft: base }, [task, archived, second, fixture(second)])).toThrow("단일 연결");
    const restored = apply({ action: "restore", draft: base }, [task, archived]);
    expect(readBoard(restored)!.cards[0]).toEqual({ ...board.cards[0], archived: false });
    const detached = withBoard(parent, removeWorkCard(board, target.cardId));
    expect(() => apply({ action: "restore", draft: base }, [task, detached])).toThrow();
  });

  it("이벤트를 포함한 보드 210,000바이트까지 허용하며 요청 한도는 별도로 검사한다", () => {
    const candidate = apply({});
    const bytes = new TextEncoder().encode(JSON.stringify(readBoard(candidate))).byteLength;
    const boundary = { ...draft, content: draft.content + "a".repeat(210_000 - bytes) };
    const exact = apply({ draft: boundary });
    expect(new TextEncoder().encode(JSON.stringify(readBoard(exact))).length).toBe(210_000);
    expect(() => apply({ draft: { ...boundary, content: boundary.content + "b" } })).toThrow("210,000");
    const payload = { ...parent, content: "x".repeat(262_144 - JSON.stringify(candidate).length) };
    expect(JSON.stringify(apply({}, [task, payload])).length).toBe(262_144);
    expect(() => apply({}, [task, { ...payload, content: payload.content + "x" }])).toThrow("262,144");
    expect(readBoard(parent)).toBe(board);
    expect(boundary.content).toHaveLength(draft.content.length + 210_000 - bytes);
  });
});
