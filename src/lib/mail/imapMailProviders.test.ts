import { describe, expect, it } from "vitest";
import {
  IMAP_MAIL_PROVIDERS,
  imapLoginCandidates,
  isImapMailProviderId,
  normalizeMailAddress,
} from "./imapMailProviders";
import {
  imapMailSessionFields,
  readImapMailCredentials,
  withoutImapMailCredentials,
} from "./imapMailSession";

describe("IMAP 메일 서비스 기준표", () => {
  it("네이버와 카카오만 지원 서비스로 판정한다", () => {
    expect(isImapMailProviderId("naver")).toBe(true);
    expect(isImapMailProviderId("kakao")).toBe(true);
    expect(isImapMailProviderId("gmail")).toBe(false);
    expect(isImapMailProviderId(undefined)).toBe(false);
  });

  it("두 서비스 모두 TLS 포트 993으로 접속한다", () => {
    expect(IMAP_MAIL_PROVIDERS.naver).toMatchObject({ host: "imap.naver.com", port: 993 });
    expect(IMAP_MAIL_PROVIDERS.kakao).toMatchObject({ host: "imap.kakao.com", port: 993 });
  });
});

describe("normalizeMailAddress", () => {
  it("아이디만 입력하면 서비스 도메인을 붙인다", () => {
    expect(normalizeMailAddress("naver", "  Coffee.Tide ")).toEqual({
      ok: true,
      email: "coffee.tide@naver.com",
      localPart: "coffee.tide",
    });
  });

  it("전체 주소를 입력하면 그대로 받는다", () => {
    expect(normalizeMailAddress("kakao", "barista@kakao.com")).toEqual({
      ok: true,
      email: "barista@kakao.com",
      localPart: "barista",
    });
  });

  it("다른 도메인의 주소는 거절한다", () => {
    const result = normalizeMailAddress("naver", "barista@kakao.com");
    expect(result).toEqual({ ok: false, error: "네이버 메일은 @naver.com 주소만 연결할 수 있습니다" });
  });

  it.each(["", "   ", "a@b@naver.com", "@naver.com", "has space@naver.com", "evil\r\nA1 LOGOUT"])(
    "형식이 잘못된 입력 %j 을 거절한다",
    (input) => {
      expect(normalizeMailAddress("naver", input).ok).toBe(false);
    }
  );
});

describe("imapLoginCandidates", () => {
  const address = { email: "barista@naver.com", localPart: "barista" };

  it("네이버는 아이디를 먼저, 카카오는 전체 주소를 먼저 시도한다", () => {
    expect(imapLoginCandidates("naver", address)).toEqual(["barista", "barista@naver.com"]);
    expect(
      imapLoginCandidates("kakao", { email: "barista@kakao.com", localPart: "barista" })
    ).toEqual(["barista@kakao.com", "barista"]);
  });
});

describe("IMAP 메일 세션 필드", () => {
  const base = { userEmail: "user@example.com", createdAt: "2026-12-19T00:00:00.000Z" };
  const credentials = { email: "barista@naver.com", user: "barista", password: "app-password" };

  it("서비스별 필드에 저장하고 다시 읽는다", () => {
    const session = { ...base, ...imapMailSessionFields("naver", credentials) };
    expect(readImapMailCredentials(session, "naver")).toEqual(credentials);
    expect(readImapMailCredentials(session, "kakao")).toBeNull();
  });

  it("해제하면 해당 서비스의 필드만 지운다", () => {
    const session = {
      ...base,
      ...imapMailSessionFields("naver", credentials),
      ...imapMailSessionFields("kakao", { ...credentials, email: "barista@kakao.com" }),
    };
    const next = withoutImapMailCredentials(session, "naver");
    expect(readImapMailCredentials(next, "naver")).toBeNull();
    expect(readImapMailCredentials(next, "kakao")?.email).toBe("barista@kakao.com");
    expect(next.userEmail).toBe("user@example.com");
  });

  it("필드가 하나라도 비면 연결되지 않은 것으로 본다", () => {
    expect(
      readImapMailCredentials({ ...base, naverEmail: "barista@naver.com" }, "naver")
    ).toBeNull();
  });
});
