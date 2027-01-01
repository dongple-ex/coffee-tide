import { describe, expect, it } from "vitest";
import { classifySubject, collectSignupSites, mergeSignupSites, registrableDomain } from "./collect";
import type { MailHeader } from "./types";

const mail = (subject: string, fromEmail: string, receivedAt = "2026-06-01T00:00:00Z", fromName = "서비스"): MailHeader => ({
  subject, fromEmail, fromName, receivedAt, url: "https://mail.example/1",
});

describe("classifySubject", () => {
  it.each([
    ["[커피몰] 회원가입을 축하드립니다", "welcome"],
    ["회원가입이 완료되었습니다.", "welcome"],
    ["가입해 주셔서 감사합니다", "welcome"],
    ["노션에 오신 것을 환영합니다", "welcome"],
    ["홍길동님, 환영합니다!", "welcome"],
    ["Welcome to Notion!", "welcome"],
    ["Welcome, Sorin", "welcome"],
    ["Thanks for signing up", "welcome"],
    ["Your Acme account has been created", "welcome"],
    ["[네이버] 개인정보 이용내역 안내", "privacy_notice"],
    ["개인정보 수집·이용 및 제3자 제공 내역 통지", "privacy_notice"],
    ["휴면계정 전환 예정 안내", "privacy_notice"],
    ["휴면회원 탈퇴 처리 예정 안내", "privacy_notice"],
    ["개인정보처리방침 변경 안내", "policy_update"],
    ["[쿠팡] 개인정보 처리방침 개정 안내", "policy_update"],
    ["서비스 이용약관 개정 안내", "policy_update"],
    ["Updates to our Privacy Policy", "policy_update"],
    ["We're updating our Terms of Service", "policy_update"],
    ["Our Terms of Use are changing", "policy_update"],
    ["[샘플교육원] 회원가입을 축하합니다", "welcome"],
    ["[샘플채용] 개인정보 이용내역 안내", "privacy_notice"],
    ["한국샘플교육방송 회원가입이 완료되었습니다", "welcome"],
    ["샘플채용 이용약관 개정 안내", "policy_update"],
    ["회원탈퇴가 완료되었습니다", "withdrawal"],
    ["Your account has been deleted", "withdrawal"],
  ])("%s → %s", (subject, kind) => {
    expect(classifySubject(subject)).toBe(kind);
  });

  it.each([
    "(광고) 회원가입 축하 쿠폰이 도착했어요",
    "지금 회원가입하고 쿠폰 받으세요",
    "Re: 개인정보 처리방침 변경 안내",
    "FW: Welcome to Notion",
    "[필수] 임직원 개인정보 보호 교육 안내",
    "신규 입사자를 환영합니다",
    "Welcome back! 20% off",
    "Welcome to the team",
    "Welcome to our security webinar",
    "Thanks for registering for the AI Conference",
    "다음 주 회의 일정 안내",
    "주문이 완료되었습니다",
    "로그인 알림",
  ])("%s 은 근거로 쓰지 않는다", (subject) => {
    expect(classifySubject(subject)).toBeNull();
  });
});

describe("registrableDomain", () => {
  it.each([
    ["mail.notion.so", "notion.so"],
    ["em.shop.co.kr", "shop.co.kr"],
    ["shop.co.kr", "shop.co.kr"],
    ["co.kr", null],
    ["localhost", null],
    ["bad host.com", null],
    ["127.0.0.1", null],
  ])("%s → %s", (host, expected) => {
    expect(registrableDomain(host)).toBe(expected);
  });
});

describe("collectSignupSites", () => {
  it("같은 사이트의 하위 도메인을 묶고 근거 종류마다 최신 메일을 남긴다", () => {
    const sites = collectSignupSites([
      mail("Welcome to Acme", "hello@acme.com", "2020-01-01T00:00:00Z", "Acme"),
      mail("Updates to our Privacy Policy", "no-reply@mail.acme.com", "2025-01-01T00:00:00Z", "Acme"),
      mail("Updates to our Terms of Service", "no-reply@mail.acme.com", "2026-01-01T00:00:00Z", "Acme Legal"),
      mail("이번 주 소식", "news@other.com"),
    ], "google", "me@gmail.com");

    expect(sites).toHaveLength(1);
    expect(sites[0]).toMatchObject({
      id: "acme.com", name: "Acme", url: "https://acme.com", mailCount: 3,
      firstAt: "2020-01-01T00:00:00.000Z", lastAt: "2026-01-01T00:00:00.000Z",
    });
    expect(sites[0].evidence.map((item) => [item.kind, item.subject])).toEqual([
      ["policy_update", "Updates to our Terms of Service"],
      ["welcome", "Welcome to Acme"],
    ]);
  });

  it("개인 메일과 본인 회사 동료의 메일은 빼고 같은 도메인의 서비스 발신 주소는 남긴다", () => {
    const subject = "회원가입을 축하합니다";
    expect(collectSignupSites([mail(subject, "friend@gmail.com"), mail(subject, "me@company.com"), mail(subject, "peer@company.com")], "outlook", "me@company.com")).toEqual([]);
    expect(collectSignupSites([mail(subject, "account_noreply@naver.com"), mail(subject, "navermail_noreply@navercorp.com")], "naver", "me@naver.com").map((site) => [site.id, site.mailCount])).toEqual([["naver.com", 2]]);
  });

  it("대량 발송 서비스는 발신자 이름으로 나누고 사이트 링크를 만들지 않는다", () => {
    const sites = collectSignupSites([
      mail("회원가입을 환영합니다", "a@stibee.com", undefined, "가게 A"),
      mail("회원가입을 환영합니다", "b@stibee.com", undefined, "가게 B"),
      mail("회원가입을 환영합니다", "c@stibee.com", undefined, ""),
    ], "google", "me@gmail.com");
    expect(sites.map((site) => site.name)).toEqual(["가게 A", "가게 B"]);
    expect(sites.every((site) => site.url === undefined)).toBe(true);
  });

  it("탈퇴한 사이트는 빼고 탈퇴 뒤 다시 가입한 사이트는 남긴다", () => {
    const joined = mail("회원가입을 축하합니다", "no-reply@shop.com", "2020-01-01T00:00:00Z");
    const left = mail("회원탈퇴가 완료되었습니다", "no-reply@shop.com", "2021-01-01T00:00:00Z");
    const policy = mail("이용약관 개정 안내", "no-reply@shop.com", "2021-01-02T00:00:00Z");
    const rejoined = mail("회원가입을 축하합니다", "no-reply@shop.com", "2022-01-01T00:00:00Z");
    expect(collectSignupSites([joined, left, policy], "google", "me@gmail.com")).toEqual([]);
    expect(collectSignupSites([joined, left, policy, rejoined], "google", "me@gmail.com")).toHaveLength(1);
  });

  it("발신자 이름이 없거나 noreply이면 도메인을 이름으로 쓴다", () => {
    expect(collectSignupSites([mail("Welcome to Acme", "no-reply@acme.com", undefined, "noreply")], "google", "me@gmail.com")[0].name).toBe("acme.com");
  });
});

describe("mergeSignupSites", () => {
  it("여러 메일 계정에서 찾은 같은 사이트를 한 줄로 합친다", () => {
    const google = collectSignupSites([mail("Welcome to Acme", "hi@acme.com", "2020-01-01T00:00:00Z")], "google", "me@gmail.com");
    const naver = collectSignupSites([mail("이용약관 개정 안내", "hi@acme.com", "2026-01-01T00:00:00Z")], "naver", "me@naver.com");
    const merged = mergeSignupSites([{ sites: google }, { sites: naver }]);
    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({ mailCount: 2, firstAt: "2020-01-01T00:00:00.000Z", lastAt: "2026-01-01T00:00:00.000Z" });
    expect(merged[0].evidence.map((item) => item.provider)).toEqual(["naver", "google"]);
  });
});
