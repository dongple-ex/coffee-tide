import { describe, it, expect } from "vitest";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { STORY_PRESET_ID } from "./baristaStory";
import {
  resolvePersonaKind,
  getPersonaEffect,
  getPersonaAvatar,
  PersonaKind,
} from "./personaEffects";

const ALL_KINDS: PersonaKind[] = [
  "karina",
  "barista",
  "secretary",
  "pm",
  "chaerin",
  "ropan",
  "senior_dev",
  "fantasy_mage",
  "detective",
  "cheerleader",
  "doggo",
  "cat_master",
  STORY_PRESET_ID,
  "custom",
];

describe("페르소나 효과 판별", () => {
  it("presetId를 이름보다 우선 기준으로 삼는다", () => {
    expect(resolvePersonaKind("chaerin", "미나")).toBe("chaerin");
    expect(resolvePersonaKind("secretary", "이대리")).toBe("secretary");
    expect(resolvePersonaKind("pm", "커피요정")).toBe("pm");
    expect(resolvePersonaKind("karina", "우리 비서")).toBe("karina");
    expect(resolvePersonaKind("doggo", "댕댕")).toBe("doggo");
    expect(resolvePersonaKind("cat_master", "야옹이")).toBe("cat_master");
    expect(resolvePersonaKind(STORY_PRESET_ID, "카리나")).toBe(STORY_PRESET_ID);
  });

  it("이름에 다른 페르소나 키워드가 섞여 있어도 presetId가 이긴다", () => {
    expect(resolvePersonaKind("karina", "칼찌장인 채린이")).toBe("karina");
    expect(resolvePersonaKind("barista", "김부장")).toBe("barista");
    expect(resolvePersonaKind("doggo", "김부장")).toBe("doggo");
  });

  it("custom 프리셋은 독립된 캐릭터를 쓰고 presetId가 없을 때만 이름으로 추정한다", () => {
    expect(resolvePersonaKind("custom", "칼찌장인 채린이")).toBe("custom");
    expect(resolvePersonaKind("custom", "김부장")).toBe("custom");
    expect(resolvePersonaKind(undefined, "칼퇴봇")).toBe("pm");
    expect(resolvePersonaKind(undefined, "카리나")).toBe("karina");
    expect(resolvePersonaKind(undefined, "뽀삐")).toBe("doggo");
  });

  it("알 수 없는 이름은 클래식 바리스타로 되돌린다", () => {
    expect(resolvePersonaKind("custom", "나만의 비서")).toBe("custom");
    expect(resolvePersonaKind(undefined, undefined)).toBe("barista");
  });
});

describe("페르소나별 효과 정의", () => {
  it("모든 페르소나가 유효한 파티클 연출과 강조색을 갖는다", () => {
    for (const kind of ALL_KINDS) {
      const effect = getPersonaEffect(kind);
      expect(effect.ambient.colors.length).toBeGreaterThan(0);
      expect(effect.accent).toBeDefined();
    }
  });

  it("모든 페르소나가 고유한 메뉴를 갖는다", () => {
    for (const kind of ALL_KINDS) {
      const effect = getPersonaEffect(kind);
      expect(effect.menu.length).toBeGreaterThanOrEqual(4);
    }
  });

  it("벨 대사와 말풍선이 페르소나마다 채워져 있다", () => {
    for (const kind of ALL_KINDS) {
      const effect = getPersonaEffect(kind);
      expect(effect.brewingMessage("테스터", "아메리카노")).toContain("아메리카노");
      expect(effect.servedMessage("테스터", "아메리카노")).toContain("아메리카노");
      expect(effect.brewBubbles.length).toBeGreaterThanOrEqual(2);
      expect(effect.hoverBubble("테스터").length).toBeGreaterThan(0);
    }
  });

  it("브루잉 상태에 따라 아바타 경로를 돌려준다", () => {
    const classic = getPersonaEffect("barista");
    expect(getPersonaAvatar(classic, true)).toBe(classic.avatarBrewing);
    expect(getPersonaAvatar(classic, false)).toBe(classic.avatarIdle);
  });

  it("모든 페르소나가 서로 겹치지 않는 고유한 아바타 이미지를 갖는다", () => {
    const avatarList = ALL_KINDS.map((kind) => getPersonaEffect(kind).avatarIdle);
    const uniqueAvatars = new Set(avatarList);
    // 중복이 전혀 없어야 하므로 전체 개수와 Set의 크기가 같아야 함
    expect(uniqueAvatars.size).toBe(ALL_KINDS.length);
    for (const avatar of avatarList) {
      expect(existsSync(join(process.cwd(), "public", avatar.slice(1)))).toBe(true);
    }
  });
});
