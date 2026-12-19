import { expect, it } from "vitest";
import { applyRules } from "../automation/rules";
import { parseRuleFallback } from "./fallbackEngine";

it.each([
  ['"네이버" 메일 숨겨', "naver"],
  ["‘네이버 메일’ 숨겨", "naver"],
  ["“카카오메일” 숨겨", "kakao"],
  ["'카카오' 메일 숨겨", "kakao"],
  ["카카오 메일 숨겨", "kakao"],
  ['"NAVER 메일" 숨겨', "naver"],
])("%s 명령이 해당 출처만 숨긴다", (command, source) => {
  const rule = parseRuleFallback(command);
  expect(rule).toMatchObject({ field: "source", value: source, action: "hide" });
  if (!rule) {
    throw new Error("expected source rule");
  }
  const items = (["naver", "kakao"] as const).map(id => ({
    id, source: id, title: "제목", content: "본문", created_at: "", author: { name: "보낸이" }, url: "",
  }));
  const label = source === "naver" ? "네이버" : "카카오";
  expect(applyRules(items, [{ ...rule, value: label }])).toEqual(applyRules(items, [rule]));
  expect(applyRules(items, [rule]).map(item => item.source)).toEqual([source === "naver" ? "kakao" : "naver"]);
});

it("제목에 인용한 서비스명은 검색어로 유지한다", () => {
  expect(parseRuleFallback('제목에 "네이버" 포함되면 숨겨')).toMatchObject({ field: "title", value: "네이버" });
});
