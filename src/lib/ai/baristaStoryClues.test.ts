import { describe, expect, it } from "vitest";
import { STORY_EPISODES } from "./baristaStory";
import { getBaristaStoryClue } from "./baristaStoryClues";
import { ETHAN_STORY_EPISODES } from "./baristaStoryEthan";

describe("야간기록실 오늘의 업무 단서", () => {
  it("먼저 나온 일반 업무보다 해당 회차와 관련된 제목을 고른다", () => {
    const clue = getBaristaStoryClue("take-my-shift", ["매입 전표 처리", "운영팀 인수인계서 작성"]);
    expect(clue).toMatchObject({ title: "운영팀 인수인계서 작성", keyword: "인수인계", panelIndex: 1 });
    expect(getBaristaStoryClue("first-shift", ["주간 보고서 검토"])?.keyword).toBe("검토");
  });

  it("영문 핵심어는 단어 단위로 비교하고 원래 표기를 보존한다", () => {
    const clue = getBaristaStoryClue("trace-the-gap", ["Contest 안내", "운영 QA 준비"]);
    expect(clue).toMatchObject({ title: "운영 QA 준비", keyword: "QA" });
  });

  it("회차와 관련된 단어가 없으면 제목의 의미 있는 원문 단어를 사용한다", () => {
    const clue = getBaristaStoryClue("first-shift", [" \t오늘 · 2026년 11월", " 오전: 분기예산 조정 "]);
    expect(clue).toMatchObject({ title: "오전: 분기예산 조정", keyword: "분기예산" });
  });

  it("링크, 이메일과 제어문자를 제거하고 링크의 읽을 수 있는 이름은 남긴다", () => {
    const clue = getBaristaStoryClue("silent-archive", [
      "https://private.dev/장애 www.ops.dev/복구 담당자@example.com example.net/incident",
      "\u2067[복구 훈련](https://internal.example.dev/runbook)\t 담당자@example.com\n 확인",
    ]);
    expect(clue).toMatchObject({ title: "복구 훈련 확인", keyword: "복구" });
  });

  it("빈 제목, 주소뿐인 제목, 의미 없는 표기와 알 수 없는 회차에는 단서를 붙이지 않는다", () => {
    expect(getBaristaStoryClue("first-shift", [" ", "...", "2026 / 11", "오늘 업무", "ftp://internal.dev/logs", "메일@example.kr"])).toBeNull();
    expect(getBaristaStoryClue("__proto__", ["체크리스트 확인"])).toBeNull();
  });

  it("모든 기존 회차에 단서를 넣을 유효한 대사 컷이 있다", () => {
    for (const episode of [...STORY_EPISODES, ...ETHAN_STORY_EPISODES]) {
      const clue = getBaristaStoryClue(episode.id, ["분기예산 조정"]);
      expect(clue).not.toBeNull();
      expect(episode.panels[clue!.panelIndex]?.dialogue).toBeTruthy();
      expect(clue!.title).toContain(clue!.keyword);
    }
  });

  it("에단은 에단의 장면에 업무 마감 키워드를 넣는다", () => {
    expect(getBaristaStoryClue("unfinished-order", ["매입 요청", "주간 보고서 마감"])).toMatchObject({
      title: "주간 보고서 마감",
      keyword: "마감",
      before: "에단: 오늘 제목에서 ‘",
      panelIndex: 2,
    });
  });
});
