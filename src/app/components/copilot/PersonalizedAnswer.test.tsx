import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { Preference } from "@/lib/driveMemo/memoryPolicy";
import MarkdownLite from "../markdownLite";
import { PersonalizedAnswer } from "./PersonalizedAnswer";

const preview = "오늘 할 일을 정리했어요.\n\n- 오전에는 자료를 검토해요.\n- 오후에는 회의 내용을 정리해요.";

function render(text: string, ...preferences: { key: Preference; value: string }[]) {
  const renderOriginal = vi.fn((value: string) => <MarkdownLite text={value} briefing />);
  const html = renderToStaticMarkup(
    <PersonalizedAnswer text={text} preferences={preferences} renderOriginal={renderOriginal} />
  );
  return { html, renderOriginal };
}

describe("PersonalizedAnswer", () => {
  it("선호가 없으면 기존 렌더러에 답변 원문만 전달한다", () => {
    const { html, renderOriginal } = render(preview);
    expect(renderOriginal).toHaveBeenCalledExactlyOnceWith(preview);
    expect(html).toBe(renderToStaticMarkup(<MarkdownLite text={preview} briefing />));
  });

  it.each([
    ["formal", "요청하신 내용을 안내드립니다."],
    ["friendly", "같이 살펴볼까요?"],
  ])("말투 %s는 인사만 더하고 원문은 바꾸지 않는다", (value, intro) => {
    const { html, renderOriginal } = render(preview, { key: "tone", value });
    expect(renderOriginal).toHaveBeenCalledExactlyOnceWith(preview);
    expect(html).toContain(intro);
    expect(render(intro + "\n" + preview, { key: "tone", value }).html.split(intro)).toHaveLength(2);
  });

  it("목록형은 중복 기호 없이 각 줄에 목록 의미와 강조를 유지한다", () => {
    const { html } = render("**자료** 검토\n- 회의 정리", { key: "format", value: "bullets" });
    expect(html.match(/<li>/g)).toHaveLength(2);
    expect(html).toContain("<strong>자료</strong>");
    expect(html).not.toContain("- 회의");
  });

  it("문단형은 목록의 문장을 원래 순서대로 연결한다", () => {
    const { html } = render(preview, { key: "format", value: "paragraph" });
    expect(html).not.toContain("<ul");
    expect(html).toContain("오전에는 자료를 검토해요. 오후에는 회의 내용을 정리해요.");
  });

  it("한 줄로 쓴 한국어 답변도 문장 단위로 접고 숫자와 URL은 자르지 않는다", () => {
    const { html } = render("예상 시간은 1.5시간이에요. https://example.test/a.b 에서 확인해요.", { key: "length", value: "brief" });
    expect(html).toMatch(/1\.5시간이에요\..*<details>.*https:\/\/example\.test\/a\.b 에서 확인해요\./);
  });

  it("목록으로 시작하는 답변을 문단형으로 펼치면 첫 항목에도 목록 기호를 남기지 않는다", () => {
    const { html } = render("- 자료 검토\n- 회의 정리", { key: "format", value: "paragraph" }, { key: "length", value: "detailed" });
    expect(html).toContain("자료 검토");
    expect(html).not.toContain("<ul");
  });

  it.each(["brief", "detailed"])("%s는 세부 내용의 초기 펼침만 바꾸며 표와 말투를 함께 적용한다", value => {
    const { html } = render(preview, { key: "length", value }, { key: "tone", value: "friendly" },
      { key: "format", value: "table" });
    expect(html).toContain("같이 살펴볼까요?");
    expect(html.indexOf("같이 살펴볼까요?")).toBeLessThan(html.indexOf("오늘 할 일"));
    expect(html.indexOf("오늘 할 일")).toBeLessThan(html.indexOf("<details"));
    expect(html).toContain(value === "brief" ? "<details>" : '<details open="">');
    expect(html).toContain("세부 내용 2개</summary>");
    expect(html).toContain('<th scope="col">내용</th>');
    expect(html.match(/<th scope="row">/g)).toHaveLength(2);
    expect(html.match(/오전에는 자료를 검토해요\./g)).toHaveLength(1);
    expect(html.match(/오후에는 회의 내용을 정리해요\./g)).toHaveLength(1);
  });

  it("기본 미리보기에서 형식만 선택해도 원문 각 줄을 표 안에 한 번씩 표시한다", () => {
    const text = "오늘 할 일은 두 가지예요.\n\n오전에는 자료를 검토해요.\n오후에는 회의 내용을 정리해요.";
    const { html } = render(text, { key: "format", value: "table" });
    expect(html).toContain("<table");
    expect(html).not.toContain("<details");
    for (const line of text.split(/\n+/)) {
      expect(html.split(line)).toHaveLength(2);
    }
  });

  it.each(["[찻잔을 내려놓으며]", "*찻잔을 내려놓으며*", "(*찻잔을 내려놓으며*)", "(찻잔을 내려놓으며)"])(
    "%s 지문을 한 번만 표시하고 일반 문장에만 순번을 매긴다", action => {
      const text = action + "\r\n\r\n달빛차는 은은해요. 별빛차는 상큼해요.";
      const { html, renderOriginal } = render(text, { key: "format", value: "table" });
      expect(renderOriginal.mock.calls.flat()).toEqual([action, "달빛차는 은은해요.", "별빛차는 상큼해요."]);
      expect(html.indexOf("찻잔을")).toBeLessThan(html.indexOf("<table"));
      expect(html.match(/<th scope="row">/g)).toHaveLength(2);
    }
  );

  it.each(["[고개를 끄덕인다. 미소를 짓는다.]", "*고개를 끄덕인다. 미소를 짓는다.*"])(
    "같은 줄의 도입 지문 %s 안에서 문장을 자르지 않는다", action => {
      const text = action + " 달빛차는 은은해요. 별빛차는 상큼해요.";
      const { html, renderOriginal } = render(text, { key: "format", value: "table" });
      expect(renderOriginal.mock.calls.flat()).toEqual([action, "달빛차는 은은해요.", "별빛차는 상큼해요."]);
      expect(html.match(/<th scope="row">/g)).toHaveLength(2);
    }
  );

  it("문장 안의 대괄호와 강조를 지우거나 순서를 바꾸지 않는다", () => {
    const { html } = render("오늘은 [달빛차]가 좋아요.\n내일은 **별빛차**가 좋아요.", { key: "format", value: "table" });
    expect(html.match(/<th scope="row">/g)).toHaveLength(2);
    expect(html).toMatch(/<td>.*오늘은 \[달빛차\]가 좋아요\..*<\/td>.*<td>.*<strong>별빛차<\/strong>/);
  });

  it("중간 지문과 끝 지문은 원래 위치에 남기고 문장만 센다", () => {
    const text = "첫 차예요.\n[미소를 지으며]\n둘째 차예요.\n*손을 흔들며*";
    const { html, renderOriginal } = render(text, { key: "format", value: "table" });
    expect(renderOriginal.mock.calls.flat()).toEqual(text.split("\n"));
    expect(html.match(/<th scope="row">/g)).toHaveLength(2);
    expect(html).toContain('<th scope="row">2</th>');
    expect(html).toMatch(/첫 차예요.*미소를 지으며.*둘째 차예요.*손을 흔들며/);
  });

  it.each([
    "오늘은 [달빛차]가 좋아요. 별빛차도 있어요.",
    "오늘은 **달빛차**가 좋아요. 별빛차도 있어요.",
    "오늘은 달빛차가 좋아요. 별빛차도 있어요.  ",
    "(따뜻한) 달빛차가 좋아요. 별빛차도 있어요.",
    "오늘 [한 잔 어때요. 달빛차]가 좋아요. 별빛차도 있어요.",
  ])("지문 다음의 두 문장에 빈 행을 추가하거나 문장 안의 서식을 자르지 않는다 (%#)", body => {
    const { html } = render("[찻잔을 내려놓으며]\n" + body, { key: "format", value: "table" });
    expect(html.match(/<th scope="row">/g)).toHaveLength(2);
    expect(html).toContain("별빛차도 있어요.");
  });

  it("간결한 표에서도 첫 본문까지 보이고 나머지만 접는다", () => {
    const { html } = render("[찻잔을 내려놓으며]\n첫 차예요. 둘째 차예요.",
      { key: "format", value: "table" }, { key: "length", value: "brief" });
    expect(html).toMatch(/찻잔을.*첫 차예요.*<details>.*둘째 차예요/);
    expect(html).toContain("세부 내용 1개");
  });

  it("지문만 있으면 빈 표를 만들지 않는다", () => {
    const { html } = render("[조용히 웃으며]", { key: "format", value: "table" });
    expect(html).toContain("[조용히 웃으며]");
    expect(html).not.toContain("<table");
  });

  it.each(["bullets", "paragraph", undefined])("표 설정이 아니면 대괄호가 있는 답변을 그대로 둔다 (%s)", format => {
    const text = "[미소를 지으며]\n두 잔을 준비했어요.";
    const { renderOriginal } = render(text, format ? { key: "format", value: format } : { key: "length", value: "brief" });
    expect(renderOriginal).toHaveBeenCalledExactlyOnceWith(text);
  });

  it.each([
    "[미소를 지으며]\n[자세히 보기](https://example.test/)",
    "![찻잔](cup.png)\n오늘의 차",
    "[자료][id]\n[id]: https://example.test/",
    "메모\n[^1]: 출처",
    "할 일\n- [ ] 준비\n- [x] 정리",
    "[[노트]]\n내용",
    "[잘린 지문\n뒤에 오는 문장",
    "실행 내용\n```js\nconst answer = 42;\n```",
    "관련 링크\n[자료](https://example.test/page)",
    "## 보고서\n\n출처 [첨부](https://example.test/)",
    "| 항목 | 값 |\n| --- | --- |\n| 하나 | 둘 |",
    "초안입니다.\n---\n첫 줄\n둘째 줄\n---",
    "- **제목**\n  - 상세 정보\n- 다음 항목",
    "아래 코드를 확인하세요.\n~~~js\nconst x = 1;\n~~~",
    "메시지\n<script>bad()</script>",
  ])("구조가 있는 원문을 재조합하거나 숨기지 않는다 (%#)", text => {
    const { renderOriginal, html } = render(text, { key: "format", value: "table" }, { key: "length", value: "brief" });
    expect(renderOriginal).toHaveBeenCalledExactlyOnceWith(text);
    expect(html).not.toContain("<details");
    expect(html).not.toContain("<script>");
  });

  it.each(["⚠️ 삭제 주의", "승인 전입니다.", "샘플 데이터입니다.", "출처 목록"])("간결하게 설정해도 %s 안내는 접지 않는다", notice => {
    const { html } = render("첫 문장\n" + notice, { key: "length", value: "brief" });
    expect(html).toContain(notice);
    expect(html).not.toContain("<details");
  });
});
