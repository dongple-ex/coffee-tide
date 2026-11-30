import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  getUnlockedStoryEpisodes,
  parseStoryProgress,
  recordStoryCompletions,
  STORY_EPISODES,
  storyPanelImage,
  type StoryProgress,
} from "./baristaStory";

const newProgress: StoryProgress = {
  startedAt: 100,
  completedIds: [],
  readEpisodeIds: [],
};

describe("바리스타 스토리 진행", () => {
  it("모든 회차의 세 컷에 서로 다른 삽화 파일과 대체 텍스트가 있다", () => {
    const paths = STORY_EPISODES.flatMap((episode) => {
      expect(episode.panels).toHaveLength(3);
      return episode.panels.map(({ imageAlt }, index) => {
        expect(imageAlt.trim()).not.toBe("");
        const path = storyPanelImage(episode.id, index);
        expect(existsSync(resolve("public", `.${path}`)), path).toBe(true);
        return path;
      });
    });
    expect(paths).toHaveLength(18);
    expect(new Set(paths).size).toBe(paths.length);
  });

  it("첫 회를 바로 열고 이후에는 완료 업무 수 묶음으로 회차를 해금한다", () => {
    for (const [count, unlocked] of [[0, 1], [1, 2], [2, 2], [3, 3], [6, 4], [9, 4], [10, 5], [15, 5], [16, 6]]) {
      const progress = recordStoryCompletions(newProgress, Array.from({ length: count }, (_, index) => ({
        id: `task-${index}`,
        completedAt: 101 + index,
      })));
      expect(getUnlockedStoryEpisodes(progress)).toEqual(STORY_EPISODES.slice(0, unlocked));
    }
  });

  it("시작 이전에 끝낸 업무, 중복 업무, 날짜가 없는 업무는 다시 세지 않는다", () => {
    const progress = { ...newProgress, completedIds: ["already-counted"] };
    const completed = [
      { id: "before-story", completedAt: 99 },
      { id: "at-start", completedAt: 100 },
      { id: "already-counted", completedAt: 101 },
      { id: "invalid-date", completedAt: Number.NaN },
    ];
    expect(recordStoryCompletions(progress, completed)).toBe(progress);

    const newTask = { id: "new-task", completedAt: 102 };
    const updated = recordStoryCompletions(progress, [...completed, newTask, newTask]);
    expect(updated.completedIds).toEqual(["already-counted", "new-task"]);
    expect(recordStoryCompletions(updated, [])).toBe(updated);
    expect(progress.completedIds).toEqual(["already-counted"]);
  });

  it("마지막 회차 이후에 완료한 업무는 추가로 저장하지 않는다", () => {
    const completed = Array.from({ length: 30 }, (_, index) => ({ id: `task-${index}`, completedAt: 101 + index }));
    const finished = recordStoryCompletions(newProgress, completed);
    expect(finished.completedIds).toEqual(completed.slice(0, 16).map(({ id }) => id));
    expect(recordStoryCompletions(finished, completed)).toBe(finished);
  });

  it("저장된 진행도를 복원하고 중복, 잘못된 업무와 해금하지 않은 읽음 표시를 제외한다", () => {
    const saved = {
      startedAt: 100,
      completedIds: ["first", "first", 42, " ", "second"],
      readEpisodeIds: ["the-recorder", "first-shift", "the-recorder", "trace-the-gap", "unknown"],
    };
    const parsed = parseStoryProgress(JSON.stringify(saved));
    expect(parsed).toEqual({
      startedAt: 100,
      completedIds: ["first", "second"],
      readEpisodeIds: ["first-shift", "the-recorder"],
    });
    expect(parseStoryProgress(JSON.stringify(parsed))).toEqual(parsed);
  });

  it("잘못된 저장값은 복원하지 않는다", () => {
    for (const raw of [null, "{", "null", "[]", "{}", '{"startedAt":-1}', '{"startedAt":"100"}']) {
      expect(parseStoryProgress(raw)).toBeNull();
    }
  });
});
