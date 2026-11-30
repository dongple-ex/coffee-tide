import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  getBaristaStory,
  getStorySceneChange,
  getUnlockedStoryEpisodes,
  parseStoryProgress,
  recordStoryCompletions,
  recordStoryChoice,
  STORY_EPISODES,
  STORY_PRESET_ID,
  storyPanelImage,
  type StoryProgress,
} from "./baristaStory";
import { markBaristaStoryRead, readBaristaStory, recordBaristaStoryCompletion } from "./baristaStoryStorage";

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

  it("에단의 여섯 회차에는 기존 스토리와 별개로 컷 세 장과 해금 조건이 있다", () => {
    const story = getBaristaStory("barista")!;
    expect(story.title).toBe("마지막 주문");
    expect(story.episodes.map(({ required }) => required)).toEqual([0, 1, 3, 6, 10, 16]);
    const images = story.episodes.flatMap(({ id, panels }) => {
      expect(panels).toHaveLength(3);
      return panels.map(({ imageAlt }, index) => {
        expect(imageAlt.trim()).not.toBe("");
        const path = storyPanelImage(id, index, story);
        expect(path).toMatch(/^\/barista\/story-ethan\//);
        expect(existsSync(resolve("public", `.${path}`)), path).toBe(true);
        return path;
      });
    });
    expect(new Set(images).size).toBe(18);
    expect(getBaristaStory("doggo")).toBeUndefined();
  });

  it("프리셋 없이 저장된 기존 기본 바리스타도 에단 스토리를 연다", () => {
    const ethan = getBaristaStory("barista");
    expect(getBaristaStory(undefined, "AI 바리스타")).toBe(ethan);
    expect(getBaristaStory(undefined, "에단")).toBe(ethan);
    expect(getBaristaStory(undefined, "카리나")).toBeUndefined();
    expect(getBaristaStory("doggo", "AI 바리스타")).toBeUndefined();
  });

  it("세 질문은 두 번째 컷에 나오고 선택에 따라 같은 회차와 다음 회차의 장면이 달라진다", () => {
    const story = getBaristaStory("barista")!;
    const decisions = story.episodes.filter((episode) => episode.decision);
    expect(decisions).toHaveLength(3);
    for (const episode of decisions) {
      const decision = episode.decision!;
      const next = story.episodes[story.episodes.indexOf(episode) + 1];
      const finalPanel = episode.panels.length - 1;
      expect(decision.afterPanel).toBe(1);
      expect(decision.afterPanel).toBeLessThan(finalPanel);
      expect(decision.options).toHaveLength(2);
      const selectedScenes = decision.options.map((option) => {
        expect(option.scenes).toHaveLength(2);
        const [immediate, later] = option.scenes;
        expect(immediate).toMatchObject({ episodeId: episode.id, panelIndex: finalPanel });
        expect(later.episodeId).toBe(next.id);
        expect(next.panels[later.panelIndex]).toBeDefined();
        expect(option.response.trim()).not.toBe("");
        const choices = { [episode.id]: option.id };
        expect(getStorySceneChange(story, choices, episode.id, finalPanel)).toEqual(immediate);
        expect(getStorySceneChange(story, choices, next.id, later.panelIndex)).toEqual(later);
        return { immediate, later };
      });
      expect(selectedScenes[0].immediate.caption).not.toBe(selectedScenes[1].immediate.caption);
      expect(selectedScenes[0].later.caption).not.toBe(selectedScenes[1].later.caption);
    }
  });

  it("해금한 회차의 첫 선택만 저장하며 잘못된 식별자는 복원하지 않는다", () => {
    const story = getBaristaStory("barista")!;
    const first = story.episodes[0];
    const second = story.episodes[1];
    const [option, otherOption] = first.decision!.options;
    expect(recordStoryChoice(newProgress, story, second.id, second.decision!.options[0].id)).toBe(newProgress);
    expect(recordStoryChoice(newProgress, story, first.id, "unknown")).toBe(newProgress);
    const picked = recordStoryChoice(newProgress, story, first.id, option.id);
    expect(picked.choices).toEqual({ [first.id]: option.id });
    expect(recordStoryChoice(picked, story, first.id, otherOption.id)).toBe(picked);
    const parsed = parseStoryProgress(JSON.stringify({
      ...picked,
      choices: { ...picked.choices, [second.id]: "unknown", ["__proto__"]: option.id },
    }), story);
    expect(parsed).toEqual(picked);
    expect(parseStoryProgress(JSON.stringify(newProgress), story)).toEqual(newProgress);
    expect(parseStoryProgress(JSON.stringify(picked), getBaristaStory(STORY_PRESET_ID))).toEqual(newProgress);
  });

  it("에단 장면에 기본 소재가 있고 모든 소재 자리에는 대체 단어가 들어갈 위치가 있다", () => {
    const story = getBaristaStory("barista")!;
    const kinds = new Set(story.episodes.flatMap((episode) => episode.panels.flatMap(({ caption, dialogue, material }) => {
      if (!material) {
        return [];
      }
      expect(caption + (dialogue ?? "")).toContain("{{material}}");
      expect(material.fallback.trim()).not.toBe("");
      return [material.kind];
    })));
    expect(kinds).toEqual(new Set(["tool", "person", "document", "food"]));
  });

  it("에단의 완료와 읽음은 같은 사용자의 기존 윤서진 저장값과 섞이지 않는다", () => {
    const seojin = getBaristaStory(STORY_PRESET_ID)!;
    const ethan = getBaristaStory("barista")!;
    const legacy = JSON.stringify({ ...newProgress, completedIds: ["old-task"], readEpisodeIds: ["the-recorder"] });
    const records = new Map([["ct_barista_story_v1:guest", legacy]]);
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => records.get(key) ?? null,
      setItem: (key: string, value: string) => records.set(key, value),
    });
    vi.stubGlobal("navigator", {});
    vi.stubGlobal("window", new EventTarget());
    try {
      expect(readBaristaStory("guest", ethan)).toBeNull();
      expect(readBaristaStory("guest", seojin)).toBe(legacy);
      recordBaristaStoryCompletion("guest", ethan, "new-task");
      recordBaristaStoryCompletion("guest", ethan, "new-task");
      markBaristaStoryRead("guest", ethan, "unfinished-order");
      markBaristaStoryRead("guest", ethan, "rush-hour");
      const progress = parseStoryProgress(readBaristaStory("guest", ethan), ethan)!;
      expect(progress.completedIds).toEqual(["new-task"]);
      expect(progress.readEpisodeIds).toEqual(["unfinished-order"]);
      expect(getUnlockedStoryEpisodes(progress, ethan).map(({ id }) => id)).toEqual(["first-cup", "unfinished-order"]);
      expect(readBaristaStory("guest", seojin)).toBe(legacy);
      expect(readBaristaStory("other-account", ethan)).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
