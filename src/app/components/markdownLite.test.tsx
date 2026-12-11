import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import MarkdownLite from "./markdownLite";

describe("MarkdownLite", () => {
  it("renders Markdown table syntax as an accessible HTML table", () => {
    const html = renderToStaticMarkup(
      <MarkdownLite
        text={[
          "| 항목 | 상태 |",
          "| :--- | ---: |",
          "| **보고서** | 완료 |",
        ].join("\n")}
      />
    );

    expect(html).toContain("<table");
    expect(html).toContain('<th scope="col" style="text-align:left">항목</th>');
    expect(html).toContain('<th scope="col" style="text-align:right">상태</th>');
    expect(html).toContain("<strong>보고서</strong>");
    expect(html).not.toContain("| :--- | ---: |");
  });

  it("renders divider copy button when markdown contains divider with body content", () => {
    const text = [
      "(지문) 메일 초안을 작성했습니다.",
      "---",
      "Subject: Bug Report",
      "Dear Team,",
      "Please fix the bug.",
      "---",
      "수정 사항이 있으면 말씀해주세요.",
    ].join("\n");

    const html = renderToStaticMarkup(<MarkdownLite text={text} />);

    expect(html).toContain('aria-label="본문 내용 복사"');
    expect(html).toContain("<svg");
    expect(html).toContain("Subject: Bug Report");
  });

  it("renders regular hr without copy button if no divider content exists", () => {
    const text = "---";
    const html = renderToStaticMarkup(<MarkdownLite text={text} />);
    expect(html).toContain("<hr");
    expect(html).not.toContain('aria-label="본문 내용 복사"');
  });

  it("groups flat briefing details under standalone bold topics", () => {
    const text = [
      "### 1. 오늘의 업무",
      "- **기기 및 계정 연동 완료**",
      "",
      "- **[메일: 계정 설정]**: 연동이 완료되었습니다.",
      "- 신규 로그인도 확인했습니다.",
      "- **참고 및 프로모션 확인**:",
      "- 약관 개정 공지가 도착했습니다.",
    ].join("\n");

    const html = renderToStaticMarkup(<MarkdownLite text={text} briefing />);

    expect(html).toMatch(/<strong class="[^"]+">기기 및 계정 연동 완료<\/strong><ul[^>]*><li><strong>\[메일: 계정 설정\]<\/strong>: 연동이 완료되었습니다\.<\/li><li>신규 로그인도 확인했습니다\.<\/li><\/ul>/);
    expect(html).toMatch(/<strong class="[^"]+">참고 및 프로모션 확인:<\/strong><ul[^>]*><li>약관 개정 공지가 도착했습니다\.<\/li><\/ul>/);
    expect(renderToStaticMarkup(<MarkdownLite text={text} />)).toContain("<li><strong>기기 및 계정 연동 완료</strong></li>");
  });

  it("keeps explicitly indented details and numbered sections distinct in a briefing", () => {
    const text = [
      "2. 내일 인수인계",
      "   - **보안 점검**",
      "     - 로그인 상태를 확인합니다.",
      "   - 별도 공지",
      "3. 회의 준비",
      "   - **준비 항목**",
      "   - 일정 조율",
      "     - 회의실 확인",
    ].join("\n");

    const html = renderToStaticMarkup(<MarkdownLite text={text} briefing />);

    expect(html).toMatch(/<ol[^>]* start="2">/);
    expect(html).toMatch(/<strong class="[^"]+">보안 점검<\/strong><ul[^>]*><li>로그인 상태를 확인합니다\.<\/li><\/ul><\/li><li>별도 공지<\/li>/);
    expect(html).toMatch(/<li value="3">회의 준비<ul[^>]*><li><strong>준비 항목<\/strong><\/li><li>일정 조율<ul[^>]*><li>회의실 확인<\/li>/);
  });
});

