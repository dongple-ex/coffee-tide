import { describe, expect, it } from "vitest";
import { isValidProfile, parseProfile, profileLimits, serializeProfile } from "./profile";

const empty = { displayName: "", role: "", bio: "", customInstructions: "" };

describe("개인 프로필 형식", () => {
  it("미작성·공백 상태는 편집할 수 있지만 저장할 수 없다", () => {
    expect(parseProfile("")).toEqual(empty);
    expect(serializeProfile(empty)).toBe("");
    const spaces = { ...empty, bio: " \r\n\t　" };
    expect(parseProfile(serializeProfile(spaces))).toEqual(spaces);
    expect(isValidProfile(empty)).toBe(false);
    expect(isValidProfile(spaces)).toBe(false);
  });

  it("정해진 네 필드만 고정한 순서로 직렬화하고 공백·줄바꿈·이모지를 보존한다", () => {
    const values = { customInstructions: "  간단히\n답변  ", bio: "☕\r\n🌊", role: "개발", displayName: "합성" };
    const extra = { ...values, setting: "내보내지 않음" };
    const text = serializeProfile(extra);
    expect(Object.keys(JSON.parse(text))).toEqual(["displayName", "role", "bio", "customInstructions"]);
    expect(parseProfile(text)).toEqual(values);
    expect(isValidProfile(values)).toBe(true);
  });

  it.each(Object.entries(profileLimits))("%s 길이 한도와 한도 초과 초안을 구분한다", (field, limit) => {
    const exact = { ...empty, [field]: "한".repeat(limit) };
    const over = { ...empty, [field]: "한".repeat(limit + 1) };
    expect(isValidProfile(exact)).toBe(true);
    expect(isValidProfile(over)).toBe(false);
    expect(parseProfile(serializeProfile(over))).toEqual(over);
  });

  it("자료 형태가 다르거나 깨진 글자·한 줄 필드의 줄바꿈이 있으면 거부한다", () => {
    for (const input of ["null", "[]", "{", "{}", '{"displayName":"합성"}',
      JSON.stringify({ ...empty, role: null }), JSON.stringify({ ...empty, another: "값" })]) {
      expect(parseProfile(input)).toBeNull();
    }
    expect(isValidProfile({ ...empty, bio: "\uD800" })).toBe(false);
    expect(isValidProfile({ ...empty, role: "역할\n다음 줄" })).toBe(false);
    expect(isValidProfile({ ...empty, displayName: "호칭\r다음 줄" })).toBe(false);
  });
});
