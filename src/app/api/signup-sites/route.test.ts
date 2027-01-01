import { NextRequest, NextResponse } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isImapRetryPaused, setImapRetryPaused } from "@/lib/auth/imapRetry";
import type { SessionData } from "@/lib/auth/session";
import { computeUserScope } from "@/lib/youtube/continuity";

const mocks = vi.hoisted(() => ({
  identity: vi.fn(), readSession: vi.fn(), persist: vi.fn(), writeSession: vi.fn(), refresh: vi.fn(),
  gmail: vi.fn(), outlook: vi.fn(), imap: vi.fn(),
}));
vi.mock("@/lib/auth/identity", () => ({ resolveIdentity: mocks.identity }));
vi.mock("@/lib/auth/integrationStore", () => ({
  readSessionWithIntegrations: mocks.readSession,
  persistRefreshedIntegration: mocks.persist,
  writeSessionForCurrentUser: mocks.writeSession,
}));
vi.mock("@/lib/auth/refresh", () => ({ REFRESH_WINDOW_MS: 60_000, refreshChannel: mocks.refresh }));
vi.mock("@/lib/adapters/gmail", () => ({
  GmailAdapter: class { constructor(private token: string) {} scanHeaders = () => mocks.gmail(this.token); },
}));
vi.mock("@/lib/adapters/outlook", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/adapters/outlook")>()),
  OutlookAdapter: class { constructor(private token: string) {} scanHeaders = () => mocks.outlook(this.token); },
}));
vi.mock("@/lib/adapters/imapMail", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/adapters/imapMail")>()),
  ImapMailAdapter: class { constructor(private provider: string) {} scanHeaders = () => mocks.imap(this.provider); },
}));

import { ImapAuthError } from "@/lib/adapters/imapMail";
import { AuthExpiredError } from "@/lib/adapters/outlook";
import { GET } from "./route";

const session: SessionData = {
  userEmail: "user@example.com", createdAt: "2026-12-19T00:00:00.000Z",
  googleToken: "g-old", googleRefreshToken: "g-refresh", googleEmail: "me@gmail.com",
  outlookToken: "o-old", outlookRefreshToken: "o-refresh", outlookEmail: "me@outlook.com",
  naverEmail: "me@naver.com", naverImapUser: "me", naverImapPassword: "app-password",
};
const scan = (subject: string, fromEmail: string) => ({
  headers: [{ subject, fromEmail, fromName: "서비스", receivedAt: "2026-01-01T00:00:00Z", url: "https://mail.example/1" }],
  truncated: false,
});
let user = 0;
const request = (headers?: HeadersInit) => new NextRequest("http://localhost/api/signup-sites", { headers });

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("MOCK_MODE", "false");
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  mocks.identity.mockResolvedValue({ id: `user-${user += 1}`, supabase: {} });
  mocks.readSession.mockResolvedValue(session);
  mocks.persist.mockResolvedValue(true);
  mocks.writeSession.mockImplementation(async (response: NextResponse) => response);
  mocks.gmail.mockResolvedValue(scan("Welcome to Acme", "hi@acme.com"));
  mocks.outlook.mockResolvedValue(scan("이용약관 개정 안내", "no-reply@shop.co.kr"));
  mocks.imap.mockResolvedValue(scan("개인정보 이용내역 안내", "privacy@bank.co.kr"));
});

afterEach(() => vi.unstubAllEnvs());

describe("GET /api/signup-sites", () => {
  it("세션이 없으면 401로 거절한다", async () => {
    mocks.identity.mockResolvedValue(null);
    expect((await GET(request())).status).toBe(401);
    expect(mocks.gmail).not.toHaveBeenCalled();
  });

  it("샘플 모드에서는 가짜 목록 대신 샘플 모드임을 알린다", async () => {
    vi.stubEnv("MOCK_MODE", "true");
    const response = await GET(request());
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ success: false, accounts: [], reason: expect.stringContaining("샘플 모드") });
  });

  it("연동한 메일마다 찾은 사이트를 돌려주고 자격정보는 내려보내지 않는다", async () => {
    const response = await GET(request({ "x-signup-sites-scope": computeUserScope(session.userEmail)! }));
    const text = await response.text();
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(JSON.parse(text).accounts.map((account: { provider: string; sites: { id: string }[] }) => [account.provider, account.sites.map((site) => site.id)]))
      .toEqual([["google", ["acme.com"]], ["outlook", ["shop.co.kr"]], ["naver", ["bank.co.kr"]]]);
    expect(text).not.toMatch(/g-old|g-refresh|o-old|o-refresh|app-password/);
    expect(mocks.writeSession).not.toHaveBeenCalled();
  });

  it("한 메일이 실패해도 나머지 결과를 돌려준다", async () => {
    mocks.gmail.mockRejectedValue(new Error("secret upstream detail"));
    mocks.imap.mockRejectedValue(new ImapAuthError("naver"));
    const text = await (await GET(request())).text();
    expect(JSON.parse(text).accounts.map((account: { status: string }) => account.status)).toEqual(["error", "ok", "reconnect_required"]);
    expect(text).not.toContain("secret upstream detail");
  });

  it("IMAP 로그인이 실패하면 메일 수집과 같은 재시도 중지 표시를 남긴다", async () => {
    mocks.imap.mockRejectedValue(new ImapAuthError("naver"));
    const response = await GET(request());
    const cookie = response.cookies.getAll().map(({ name, value }) => `${name}=${value}`).join("; ");
    expect(isImapRetryPaused(request({ cookie }), session, "naver")).toBe(true);
  });

  it("IMAP 재시도가 중지된 동안에는 로그인하지 않고 다른 메일만 확인한다", async () => {
    const marker = NextResponse.json({});
    setImapRetryPaused(request(), marker, session, "naver", true);
    const cookie = marker.cookies.getAll().map(({ name, value }) => `${name}=${value}`).join("; ");
    const body = await (await GET(request({ cookie }))).json();
    expect(body.accounts.map((account: { status: string }) => account.status)).toEqual(["ok", "ok", "reconnect_required"]);
    expect(mocks.imap).not.toHaveBeenCalled();
  });

  it("두 토큰을 동시에 갱신해도 서로의 새 토큰을 덮어쓰지 않는다", async () => {
    mocks.gmail.mockImplementation(async (token) => { if (token === "g-old") { throw new AuthExpiredError("google"); } return scan("Welcome to Acme", "hi@acme.com"); });
    mocks.outlook.mockImplementation(async (token) => { if (token === "o-old") { throw new AuthExpiredError("outlook"); } return scan("이용약관 개정 안내", "no-reply@shop.co.kr"); });
    mocks.refresh.mockImplementation(async (channel, snapshot) => {
      await Promise.resolve();
      return channel === "google"
        ? { ...snapshot, googleToken: "g-new", googleRefreshToken: "g-rotated" }
        : { ...snapshot, outlookToken: "o-new", outlookRefreshToken: "o-rotated" };
    });
    const body = await (await GET(request())).json();
    expect(body.accounts.map((account: { status: string }) => account.status)).toEqual(["ok", "ok", "ok"]);
    expect(mocks.writeSession.mock.calls[0][1]).toMatchObject({
      googleToken: "g-new", googleRefreshToken: "g-rotated", outlookToken: "o-new", outlookRefreshToken: "o-rotated",
    });
    expect(mocks.persist).toHaveBeenCalledTimes(2);
  });

  it("갱신할 수 없으면 재연동을 안내한다", async () => {
    mocks.gmail.mockRejectedValue(new AuthExpiredError("google"));
    mocks.refresh.mockResolvedValue(null);
    expect((await (await GET(request())).json()).accounts[0]).toMatchObject({ provider: "google", status: "reconnect_required", sites: [] });
  });

  it("연동한 메일이 없으면 빈 계정 목록을 돌려준다", async () => {
    mocks.readSession.mockResolvedValue({ userEmail: "user@example.com", createdAt: session.createdAt });
    expect(await (await GET(request())).json()).toEqual({ success: true, accounts: [] });
  });

  it("화면의 로그인 계정과 세션이 다르면 결과를 주지 않는다", async () => {
    expect((await GET(request({ "x-signup-sites-scope": "usr_other" }))).status).toBe(409);
    expect(mocks.gmail).not.toHaveBeenCalled();
  });

  it("짧은 시간에 반복 요청하면 429로 막는다", async () => {
    mocks.identity.mockResolvedValue({ id: "repeat", supabase: {} });
    const statuses = [];
    for (let index = 0; index < 6; index += 1) {
      statuses.push((await GET(request())).status);
    }
    expect(statuses).toEqual([200, 200, 200, 200, 200, 429]);
  });
});
