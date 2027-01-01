import { describe, expect, it } from "vitest";
import { applySignupScan, linkedMailboxKeys, needsSignupScan, SIGNUP_SITES_STALE_MS, signupSitesScope } from "./storage";
import type { SignupMailAccount, SignupSite } from "./types";

const site: SignupSite = { id: "acme.com", name: "Acme", domain: "acme.com", mailCount: 1, firstAt: "2026-01-01", lastAt: "2026-01-01", evidence: [] };
const account = (patch: Partial<SignupMailAccount> = {}): SignupMailAccount => ({ provider: "google", email: "a@gmail.com", status: "ok", sites: [site], truncated: false, ...patch });

describe("applySignupScan", () => {
  const saved = { at: 1, accounts: [account(), account({ provider: "naver", email: "a@naver.com" })] };

  it("확인에 실패한 계정은 이전 목록을 유지하고 연동에서 빠진 계정은 지운다", () => {
    const next = applySignupScan(saved, [account({ status: "error", sites: [], reason: "실패" })], 2);
    expect(next).toEqual({ at: 2, accounts: [account({ status: "error", reason: "실패" })] });
  });

  it("다른 메일 계정으로 바뀌면 이전 계정의 목록을 섞지 않는다", () => {
    const next = applySignupScan(saved, [account({ email: "b@gmail.com", status: "error", sites: [] })], 2);
    expect(next.accounts[0].sites).toEqual([]);
  });

  it("성공한 확인 결과는 비어 있어도 그대로 반영한다", () => {
    expect(applySignupScan(saved, [account({ sites: [] })], 2).accounts[0].sites).toEqual([]);
  });
});

describe("needsSignupScan", () => {
  const saved = { at: 1_000, accounts: [account()] };
  const google = ["google:a@gmail.com"];

  it("연동한 메일을 모두 확인한 최근 결과만 다시 쓴다", () => {
    expect(needsSignupScan(saved, google, 2_000)).toBe(false);
    expect(needsSignupScan(saved, [], 2_000)).toBe(false);
    expect(needsSignupScan(null, google, 2_000)).toBe(true);
    expect(needsSignupScan(saved, google, 1_000 + SIGNUP_SITES_STALE_MS)).toBe(true);
  });

  it("메일을 새로 연동하거나 다른 계정으로 바꾸거나 이전 확인이 실패했으면 다시 확인한다", () => {
    expect(needsSignupScan({ at: 1_000, accounts: [] }, google, 2_000)).toBe(true);
    expect(needsSignupScan(saved, [...google, "naver:a@naver.com"], 2_000)).toBe(true);
    expect(needsSignupScan(saved, ["google:b@gmail.com"], 2_000)).toBe(true);
    expect(needsSignupScan({ at: 1_000, accounts: [account({ status: "reconnect_required" })] }, google, 2_000)).toBe(true);
  });

  it("연결 상태에서 메일 계정만 고른다", () => {
    expect(linkedMailboxKeys({ google: true, googleEmail: "a@gmail.com", outlook: false, outlookEmail: "a@outlook.com", naver: true })).toEqual(["google:a@gmail.com", "naver:"]);
    expect(linkedMailboxKeys(null)).toEqual([]);
  });
});

it("게스트와 로그인 계정의 저장 위치가 다르다", () => {
  expect(signupSitesScope()).toMatch(/^usr_/);
  expect(signupSitesScope("usr_x")).toBe("usr_x");
});
