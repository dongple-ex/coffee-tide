import { describe, expect, it } from "vitest";
import type { CanvasDocument } from "./types";
import {
  formatWorkText, pushHistory, rawRange, redoHistory, safeRange, textareaRange, textareaText,
  undoHistory, updateTextarea, type WorkHistory,
} from "./workEditorText";

const stamp = "2026-12-14T11:00:00.000Z";
const doc: CanvasDocument = { id: "d", title: "문서", content: "처음", type: "doc", createdAt: stamp, updatedAt: stamp };
const empty: WorkHistory = { undo: [], redo: [] };
const range = (start: number, end: number) => ({ start, end });
function locate(text: string, part: string) {
  const start = text.lastIndexOf(part);
  if (start < 0) { throw new Error("시험 문자열이 없습니다."); }
  return range(start, start + part.length);
}

describe("줄바꿈과 편집 구간", () => {
  it("혼합 줄바꿈과 UTF-16 위치를 원문과 화면 사이에서 왕복한다", () => {
    const source = "\r\n👩‍💻 20일\r\n한글\r20일\n\r\n";
    const displayed = "\n👩‍💻 20일\n한글\n20일\n\n";
    expect(textareaText(source)).toBe(displayed);
    expect(updateTextarea(source, displayed)).toBe(source);
    for (let i = 0; i <= displayed.length; i++) {
      for (let j = i; j <= displayed.length; j++) {
        const selection = range(i, j);
        const raw = rawRange(source, selection);
        expect(textareaRange(source, raw)).toEqual(selection);
        expect(textareaText(source.slice(raw.start, raw.end))).toBe(displayed.slice(i, j));
      }
    }
    expect(() => rawRange(source, range(-1, 3))).toThrow();
    expect(() => textareaRange(source, range(1, 2))).toThrow("줄바꿈");
    expect(() => textareaRange(source, range(0, source.length + 1))).toThrow();
  });

  it("이모지 뒤의 두 번째 날짜에서 한 글자만 바꾸며 구간 밖의 표, 코드, 들여쓰기와 공백을 유지한다", () => {
    const prefix = "납품 20일\n|A||\r\n|---|:---:|\r\n|a\\|b| |\r\n```ts\r\n\tconst a=1;\r\n```\r\n🇰🇷 ";
    const suffix = "  \r\n*확인*  \n";
    const raw = prefix + "20일" + suffix;
    const displayed = textareaText(raw);
    const selected = locate(displayed, "20일");
    expect(rawRange(raw, selected)).toEqual(locate(raw, "20일"));
    expect(safeRange(raw, rawRange(raw, selected))).toBe(true);
    expect(updateTextarea(raw, displayed.slice(0, selected.start) + "22일" + displayed.slice(selected.end))).toBe(prefix + "22일" + suffix);
    expect(updateTextarea("안녕\r\n", "안녕\n추가\n")).toBe("안녕\r\n추가\r\n");
  });

  it("기존 단독 CR과 LF 사이의 문단을 삭제해도 새 화면의 두 줄바꿈을 보존한다", () => {
    const raw = "A\rB\nC";
    expect(textareaText(updateTextarea(raw, "A\n\nC"))).toBe("A\n\nC");
  });

  it("조합 중 입력과 불연속 선택, 빈 범위, 뒤집힌 위치는 처리하지 않는다", () => {
    const raw = "한글";
    expect(safeRange(raw, range(0, 2), true)).toBe(false);
    expect(safeRange(raw, range(0, 2), false, 2)).toBe(false);
    for (const invalid of [range(1, 1), range(2, 1), range(1, 3), range(-1, 1), range(0.5, 2), range(0, NaN)]) {
      expect(safeRange(raw, invalid)).toBe(false);
    }
  });

  it.each(["👩‍👩‍👧‍👧", "🙂", "🇰🇷", "e\u0301", "👍🏽", "한", "1️⃣", "\r\n"])("%s 묶음 내부를 자르지 않는다", cluster => {
    const raw = "가" + cluster + "나";
    expect(safeRange(raw, range(1, 1 + cluster.length))).toBe(true);
    for (let i = 2; i < 1 + cluster.length; i++) {
      expect(safeRange(raw, range(1, i))).toBe(false);
      expect(safeRange(raw, range(i, raw.length))).toBe(false);
      expect(() => formatWorkText(raw, range(1, i), "bold")).toThrow();
    }
  });

  it("깨진 UTF-16 문자와 들여쓴 코드, 괄호가 있는 링크의 주소를 거절한다", () => {
    expect(safeRange("a\udc00x", range(1, 2))).toBe(false);
    const code = "    const x = 3";
    expect(safeRange(code, locate(code, "const"))).toBe(false);
    const link = "[안내](https://example.test/a(b)c)";
    expect(safeRange(link, locate(link, "c"))).toBe(false);
    expect(safeRange(link, locate(link, "안내"))).toBe(true);
  });

  it("표의 빈 셀과 정렬 행, 이스케이프한 파이프와 여러 셀의 경계를 구분한다", () => {
    const table = "| 제목 | 다음 | 빈 칸 |\r\n| :--- | ---: | --- |\r\n| A\\|B | C ||\r\n| 한 칸 | 두 칸 | |";
    expect(safeRange(table, locate(table, "A\\|B"))).toBe(true);
    expect(safeRange(table, locate(table, "한 칸"))).toBe(true);
    for (const invalid of ["한 칸 | 두 칸", "A\\|B | C", "|B", "---:", "||", "빈 칸 |\r\n| :---"]) {
      expect(safeRange(table, locate(table, invalid))).toBe(false);
    }
  });

  it("굵게·기울임·링크·목록·코드 구문 한쪽만 포함하는 선택을 거절한다", () => {
    const raw = "## 소제목\n- [ ] **마감** _문장_ [원본](https://example.test)\n```ts\n코드\n```\n끝";
    for (const part of ["소제목", "마감", "**마감**", "문장", "원본", "끝"]) {
      expect(safeRange(raw, locate(raw, part))).toBe(true);
    }
    for (const invalid of ["# 소제목", "- [ ]", "*마감", "마감**", "_문장", "문장_", "[원본", "https:", "코드", "```"]) {
      expect(safeRange(raw, locate(raw, invalid))).toBe(false);
    }
  });
});

describe("마크다운 서식만 변경", () => {
  it.each([
    ["heading", "## "], ["bullet", "- "], ["bold", "**"], ["italic", "_"],
  ] as const)("%s 서식을 같은 문구에 두 번 적용하면 원래 본문과 선택이 돌아온다", (format, marker) => {
    const source = "앞\r\n납품 안내\r\n*지문*";
    const selection = locate(source, "납품 안내");
    const first = formatWorkText(source, selection, format);
    const endMark = format === "heading" || format === "bullet" ? "" : marker;
    expect(first.content).toBe("앞\r\n" + marker + "납품 안내" + endMark + "\r\n*지문*");
    expect(first.content.slice(first.selection.start, first.selection.end)).toBe("납품 안내");
    expect(formatWorkText(first.content, first.selection, format)).toEqual({ content: source, selection });
  });

  it.each(["heading", "bullet"] as const)("%s 서식의 구분 공백만 제거하고 원래 들여쓰기와 줄바꿈은 지킨다", format => {
    const content = "\r\n  납품 안내  \r\n";
    const selection = locate(content, "납품 안내");
    const formatted = formatWorkText(content, selection, format);
    expect(formatWorkText(formatted.content, formatted.selection, format)).toEqual({ content, selection });
  });

  it("이스케이프된 밑줄과 별표를 서식 구분자로 제거하지 않는다", () => {
    const escaped = "\\_원문_";
    const bold = "\\**원문**";
    expect(() => formatWorkText(escaped, locate(escaped, "원문"), "italic")).toThrow();
    expect(() => formatWorkText(bold, locate(bold, "원문"), "bold")).toThrow();
  });

  it("빈 문단과 기존 제목의 글머리를 바꾸고 복잡한 표와 코드는 원문으로 안내한다", () => {
    expect(formatWorkText("", range(0, 0), "heading")).toEqual({ content: "## ", selection: range(3, 3) });
    expect(formatWorkText("## 제목", range(3, 5), "bullet")).toEqual({ content: "- 제목", selection: range(2, 4) });
    expect(() => formatWorkText("가\n나", range(0, 3), "bold")).toThrow();
    expect(() => formatWorkText("| 표 |", range(2, 3), "heading")).toThrow();
    const code = "```js\n코드\n```";
    expect(() => formatWorkText(code, locate(code, "코드"), "bullet")).toThrow();
    expect(() => formatWorkText("`코드`", range(1, 3), "italic")).toThrow();
    expect(() => formatWorkText("__원문__", range(2, 4), "italic")).toThrow();
  });
});

describe("기기 편집 이력", () => {
  it("조합이 끝난 한 번의 변경을 한 단계로 되돌리고, 다시 입력하면 이전 재실행을 비운다", () => {
    const typed = { ...doc, title: "바뀐 제목", type: "meeting_note" as const, content: "한글" };
    const history = pushHistory(empty, doc, typed);
    expect(pushHistory(history, typed, { ...typed })).toBe(history);
    const undone = undoHistory(history, typed);
    expect(undone.document).toEqual(doc);
    expect(redoHistory(undone.history, undone.document)).toEqual({ history, document: typed });
    const next = { ...doc, content: "새 입력" };
    const changed = pushHistory(undone.history, doc, next);
    expect(changed.redo).toEqual([]);
    expect(redoHistory(changed, next).document).toBe(next);
    const separated = { ...typed, id: "새 문서" };
    expect(undoHistory(history, separated)).toEqual({ history: empty, document: separated });
    expect(pushHistory(history, typed, separated)).toEqual(empty);
  });

  it("최근 30단계까지 보존하고 원본 문서의 기존 이력은 건드리지 않는다", () => {
    let history = empty;
    let current: CanvasDocument = { ...doc, history: ["원본 이력"], historyIndex: 0 };
    for (let i = 1; i <= 35; i++) {
      const next = { ...current, content: String(i) };
      history = pushHistory(history, current, next);
      current = next;
    }
    expect(history.undo).toHaveLength(30);
    expect(history.undo[0].content).toBe("5");
    expect(history.undo[0].history).toBeUndefined();
    expect(history.undo.at(-1)?.content).toBe("34");
    expect(current.history).toEqual(["원본 이력"]);
  });

  it("2MiB를 넘는 이전 단계부터 비우며 현재 입력은 그대로 둔다", () => {
    let history = empty;
    let current = doc;
    for (let i = 1; i <= 15; i++) {
      const next = { ...doc, content: "한".repeat(65_000) + i };
      history = pushHistory(history, current, next);
      current = next;
    }
    expect(history.undo).toHaveLength(10);
    expect(history.undo.at(-1)?.content.endsWith("14")).toBe(true);
    expect(new TextEncoder().encode(JSON.stringify(history)).length).toBeLessThanOrEqual(2 * 1024 * 1024);
    expect(current.content).toBe("한".repeat(65_000) + "15");
  });
});
