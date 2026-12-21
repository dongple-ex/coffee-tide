import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseProfile, profileLimits, serializeProfile } from "@/lib/driveMemo/profile";
import ProfileFields from "./ProfileFields";

const example = { displayName: "합성 호칭", role: "합성 직무", bio: "첫 줄\n둘째 줄", customInstructions: "  간단히 ☕  " };
const text = serializeProfile(example);

afterEach(() => {
  vi.restoreAllMocks();
});

describe("Drive 개인 프로필 편집과 비교", () => {
  it("빈 입력란에 레이블과 글자 수를 연결하고 자동 완성을 끈다", () => {
    const html = renderToStaticMarkup(<ProfileFields text="" onChange={vi.fn()} />);
    const labels = [...html.matchAll(/<label for="([^"]+)">([^<]+)<\/label>/g)];
    expect(labels.map(entry => entry[2])).toEqual(["호칭", "직무", "자기소개", "맞춤 지시"]);
    for (const [, id] of labels) {
      expect(html).toContain(`id="${id}"`);
      expect(html).toContain(`aria-describedby="${id}-count"`);
      expect(html).toContain(`id="${id}-count"`);
    }
    expect(html.match(/autocomplete="off"/gi)).toHaveLength(4);
    expect(html).not.toContain("disabled");
    expect(html).toContain("AI에 전달되지 않습니다");
  });

  it("한도를 넘은 내용을 자르지 않고 초과 글자 수와 수정할 항목을 알린다", () => {
    const bio = "한".repeat(profileLimits.bio + 2);
    const html = renderToStaticMarkup(<ProfileFields text={serializeProfile({ ...example, bio })} onChange={vi.fn()} />);
    expect(html).toContain(bio);
    expect(html).toContain("2자 초과");
    expect(html.match(/aria-invalid="true"/g)).toHaveLength(1);
    expect(html).not.toMatch(/maxlength/i);
  });

  it("자기소개 수정 시 줄바꿈 및 앞뒤 공백과 나머지 값을 보존한다", () => {
    vi.spyOn(React, "useId").mockReturnValue("profile");
    const onChange = vi.fn();
    const page = ProfileFields({ text, onChange });
    type Input = { children?: React.ReactNode; id?: string; onChange?: (event: { target: { value: string } }) => void };
    const bio = "  수정\n한 줄 더 ☕  ";
    function updateBio(node: React.ReactNode) {
      React.Children.forEach(node, child => {
        if (!React.isValidElement<Input>(child)) { return; }
        if (child.type === "textarea" && child.props.id === "profile-bio") {
          child.props.onChange?.({ target: { value: bio } });
        } else if (child.props.children) {
          updateBio(child.props.children);
        }
      });
    }
    updateBio(page);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(parseProfile(onChange.mock.calls[0][0])).toEqual({ ...example, bio });
  });

  it("처리 중에는 모든 입력란을 잠근다", () => {
    const html = renderToStaticMarkup(<ProfileFields text={text} disabled onChange={vi.fn()} />);
    expect(html.match(/disabled=""/g)).toHaveLength(4);
    expect(html).toContain(example.bio);
  });

  it("비교 화면에는 저장된 값만 텍스트로 표시하고 빈 항목을 구분한다", () => {
    const saved = serializeProfile({ ...example, role: "", displayName: "<b>합성</b>" });
    const html = renderToStaticMarkup(<ProfileFields text={saved} readOnly />);
    expect(html).not.toMatch(/<input|<textarea|<b>/);
    expect(html).toContain("&lt;b&gt;합성&lt;/b&gt;");
    expect(html).toContain("입력하지 않음");
    expect(html).toContain(example.customInstructions);
    expect(html).toContain(example.bio);
  });

  it("잘못된 원문은 빈 프로필로 덮어쓸 수 없게 한다", () => {
    const html = renderToStaticMarkup(<ProfileFields text="잘못된 합성 자료" onChange={vi.fn()} />);
    expect(html).toContain('role="alert"');
    expect(html).not.toMatch(/<input|<textarea|잘못된 합성 자료/);
  });
});
