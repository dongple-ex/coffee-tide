import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MailAccountCard } from "./MailAccountCard";

function render(props: Partial<React.ComponentProps<typeof MailAccountCard>> = {}) {
  return renderToStaticMarkup(
    <MailAccountCard
      provider="naver"
      connected={false}
      onConnect={async () => false}
      onDisconnect={() => undefined}
      {...props}
    />
  );
}

describe("MailAccountCard", () => {
  it("연결 전에는 주소와 앱 비밀번호 입력 칸, 준비 안내를 보여 준다", () => {
    const html = render();

    expect(html).toContain("네이버 메일");
    expect(html).toContain("네이버 메일 IMAP 설정");
    expect(html).toContain("imap.naver.com");
    expect(html).toContain("993");
    expect(html).not.toContain("카카오메일");
    expect(html).toContain("미연동");
    expect(html).toContain('aria-label="네이버 메일 주소"');
    expect(html).toContain('type="password"');
    expect(html).toContain("아이디 또는 아이디@naver.com");
    expect(html).toContain("IMAP/SMTP");
    expect(html).toContain("2단계 인증을 켜고");
    expect(html).toContain("애플리케이션 비밀번호");
    expect(html).not.toContain("해제");
  });

  it("카카오메일은 카카오 주소 형식과 안내를 쓴다", () => {
    const html = render({ provider: "kakao" });

    expect(html).toContain("카카오메일");
    expect(html).toContain("카카오메일 IMAP 설정");
    expect(html).toContain("imap.kakao.com");
    expect(html).not.toContain("네이버 메일");
    expect(html).toContain("아이디 또는 아이디@kakao.com");
    expect(html).toContain("2단계 인증을 켜고");
    expect(html).toContain("앱 비밀번호");
  });

  it("연결된 뒤에는 계정 주소와 해제 버튼만 보여 준다", () => {
    const html = render({ connected: true, email: "barista@naver.com" });

    expect(html).toContain("연동됨");
    expect(html).toContain("barista@naver.com");
    expect(html).toContain("해제");
    expect(html).not.toContain('type="password"');
  });

  it("인증이 거절된 저장 계정은 해제하거나 다시 연결할 수 있다", () => {
    const html = render({ email: "saved@example.invalid", error: "로그인에 실패했습니다" });

    expect(html).toContain("확인 필요");
    expect(html).toContain("saved@example.invalid");
    expect(html).toContain('value="saved@example.invalid"');
    expect(html).toContain("해제");
    expect(html).toContain('type="password"');
    expect(html).toContain("재연동");
  });

  it.each([true, false])("샘플 카드는 연결 상태(%s)와 관계없이 조작할 수 없다", connected => {
    const html = render({ mock: true, connected, email: "sample@example.invalid" });

    expect(html).toContain("샘플 데이터");
    expect(html).not.toContain("연동됨");
    expect(html).not.toContain("해제");
    expect(html).not.toContain("<button");
    expect(html).not.toContain("<input");
  });

  it("로그인 오류가 나면 오류 문구와 함께 다시 입력할 수 있게 한다", () => {
    const html = render({ connected: false, error: "로그인에 실패했습니다" });

    expect(html).toContain("확인 필요");
    expect(html).toContain("로그인에 실패했습니다");
    expect(html).toContain('type="password"');
  });
});
