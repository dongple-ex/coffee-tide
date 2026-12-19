import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mocks = vi.hoisted(() => ({
  session: vi.fn(),
  remove: vi.fn(),
  store: vi.fn(),
  writeForUser: vi.fn(),
  writeCookie: vi.fn(),
  verify: vi.fn(),
  rateLimited: vi.fn(),
}));

vi.mock("@/lib/auth/integrationStore", () => ({
  readSessionWithIntegrations: mocks.session,
  deleteIntegrationWithStatus: mocks.remove,
  storeIntegrationWithStatus: mocks.store,
  writeSessionForCurrentUser: mocks.writeForUser,
}));
vi.mock("@/lib/auth/cookies", () => ({
  unauthorized: () => NextResponse.json({ error: "unauthorized" }, { status: 401 }),
  writeSession: mocks.writeCookie,
}));
vi.mock("@/lib/youtube/rateLimit", () => ({ isApiRateLimited: mocks.rateLimited }));
vi.mock("@/lib/adapters/imapMail", () => {
  class ImapAuthError extends Error {
    constructor(public provider: string) {
      super("auth failed");
    }
  }
  class ImapMailAdapter {
    constructor(
      private provider: string,
      private credentials: { user: string; password: string }
    ) {}
    verify() {
      return mocks.verify(this.provider, this.credentials.user, this.credentials.password);
    }
  }
  return { ImapAuthError, ImapMailAdapter };
});

import { ImapAuthError } from "@/lib/adapters/imapMail";
import { POST } from "./route";

const SESSION = { userEmail: "user@example.com", createdAt: "2026-12-19T00:00:00.000Z" };

function call(provider: string, body: unknown) {
  return POST(
    new NextRequest(`http://localhost:3000/api/auth/mail/${provider}`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ provider }) }
  );
}

describe("POST /api/auth/mail/[provider]", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("MOCK_MODE", "false");
    mocks.session.mockResolvedValue(SESSION);
    mocks.rateLimited.mockReturnValue(false);
    mocks.verify.mockResolvedValue(undefined);
    mocks.store.mockResolvedValue("stored");
    mocks.remove.mockResolvedValue("deleted");
    mocks.writeForUser.mockImplementation(async (res: NextResponse) => res);
    mocks.writeCookie.mockImplementation((res: NextResponse) => res);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("세션이 없으면 401을 돌려준다", async () => {
    mocks.session.mockResolvedValue(null);
    const res = await call("naver", { action: "connect", email: "a", password: "b" });
    expect(res.status).toBe(401);
    expect(mocks.verify).not.toHaveBeenCalled();
  });

  it("기준표에 없는 메일 서비스는 404로 거절한다", async () => {
    const res = await call("gmail", { action: "connect", email: "a", password: "b" });
    expect(res.status).toBe(404);
    expect(mocks.verify).not.toHaveBeenCalled();
  });

  it("다른 도메인의 주소는 로그인 시도 없이 400으로 거절한다", async () => {
    const res = await call("naver", { action: "connect", email: "a@kakao.com", password: "pw" });
    expect(res.status).toBe(400);
    expect(mocks.verify).not.toHaveBeenCalled();
  });

  it("비밀번호가 비어 있으면 400으로 거절한다", async () => {
    const res = await call("kakao", { action: "connect", email: "a@kakao.com", password: "  " });
    expect(res.status).toBe(400);
    expect(mocks.verify).not.toHaveBeenCalled();
  });

  it("로그인을 확인한 뒤 서버 저장소에 저장한다", async () => {
    const res = await call("naver", {
      action: "connect",
      email: "Barista",
      password: "abcd efgh ijkl",
    });

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ success: true, email: "barista@naver.com" });
    expect(mocks.verify).toHaveBeenCalledTimes(1);
    expect(mocks.verify).toHaveBeenCalledWith("naver", "barista", "abcdefghijkl");
    const fields = {
      naverEmail: "barista@naver.com",
      naverImapUser: "barista",
      naverImapPassword: "abcdefghijkl",
    };
    expect(mocks.store).toHaveBeenCalledWith("naver", fields);
    expect(mocks.writeForUser).toHaveBeenCalledWith(expect.anything(), { ...SESSION, ...fields });
    expect(mocks.writeCookie).not.toHaveBeenCalled();
  });

  it("첫 번째 아이디 형식이 거절되면 다음 형식으로 로그인한다", async () => {
    mocks.verify.mockRejectedValueOnce(new ImapAuthError("kakao"));

    const res = await call("kakao", { action: "connect", email: "barista", password: "pw" });

    expect(res.status).toBe(200);
    expect(mocks.verify.mock.calls.map((c) => c[1])).toEqual(["barista@kakao.com", "barista"]);
    expect(mocks.store).toHaveBeenCalledWith(
      "kakao",
      expect.objectContaining({ kakaoImapUser: "barista" })
    );
  });

  it("모든 아이디 형식이 거절되면 401을 돌려주고 저장하지 않는다", async () => {
    mocks.verify.mockRejectedValue(new ImapAuthError("naver"));

    const res = await call("naver", { action: "connect", email: "barista", password: "wrong" });

    expect(res.status).toBe(401);
    expect(mocks.verify).toHaveBeenCalledTimes(2);
    expect(mocks.store).not.toHaveBeenCalled();
  });

  it("메일 서버 접속 오류는 502로 알리고 다른 아이디 형식을 시도하지 않는다", async () => {
    mocks.verify.mockRejectedValue(new Error("ECONNREFUSED"));

    const res = await call("naver", { action: "connect", email: "barista", password: "pw" });

    expect(res.status).toBe(502);
    expect(mocks.verify).toHaveBeenCalledTimes(1);
    expect(mocks.store).not.toHaveBeenCalled();
  });

  it("서버 저장소가 저장을 거절하면 503을 돌려주고 쿠키에도 쓰지 않는다", async () => {
    mocks.store.mockResolvedValue("rejected");

    const res = await call("naver", { action: "connect", email: "barista", password: "pw" });

    expect(res.status).toBe(503);
    expect(mocks.writeForUser).not.toHaveBeenCalled();
    expect(mocks.writeCookie).not.toHaveBeenCalled();
  });

  it("서버 저장소가 없는 환경에서는 암호화 쿠키 세션에 저장한다", async () => {
    mocks.store.mockResolvedValue("unavailable");

    const res = await call("naver", { action: "connect", email: "barista", password: "pw" });

    expect(res.status).toBe(200);
    expect(mocks.writeCookie).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ naverImapPassword: "pw" })
    );
  });

  it("연결 시도가 한도를 넘으면 429를 돌려준다", async () => {
    mocks.rateLimited.mockReturnValue(true);

    const res = await call("naver", { action: "connect", email: "barista", password: "pw" });

    expect(res.status).toBe(429);
    expect(mocks.verify).not.toHaveBeenCalled();
  });

  it("Mock 모드에서는 실제 계정을 연결하지 않는다", async () => {
    vi.stubEnv("MOCK_MODE", "true");

    const res = await call("naver", { action: "connect", email: "barista", password: "pw" });

    expect(res.status).toBe(409);
    expect(mocks.verify).not.toHaveBeenCalled();
  });

  it("Mock 모드에서는 실제 계정을 해제하지 않는다", async () => {
    vi.stubEnv("MOCK_MODE", "true");
    const res = await call("naver", { action: "disconnect" });

    expect(res.status).toBe(409);
    expect(mocks.remove).not.toHaveBeenCalled();
    expect(mocks.writeForUser).not.toHaveBeenCalled();
  });

  it("삭제 거절 시 해제 성공이나 세션 쿠키를 보내지 않는다", async () => {
    mocks.remove.mockResolvedValue("rejected");
    const res = await call("kakao", { action: "disconnect" });

    expect(res.status).toBe(503);
    expect((await res.json()).error).toContain("다시 시도");
    expect(mocks.writeForUser).not.toHaveBeenCalled();
    expect(mocks.writeCookie).not.toHaveBeenCalled();
  });

  it("해제하면 저장소 행과 세션의 해당 서비스 필드만 지운다", async () => {
    mocks.session.mockResolvedValue({
      ...SESSION,
      naverEmail: "barista@naver.com",
      naverImapUser: "barista",
      naverImapPassword: "pw",
      kakaoEmail: "barista@kakao.com",
      kakaoImapUser: "barista@kakao.com",
      kakaoImapPassword: "pw2",
    });

    const res = await call("naver", { action: "disconnect" });

    expect(res.status).toBe(200);
    expect(mocks.remove).toHaveBeenCalledWith("naver", expect.objectContaining({ naverEmail: "barista@naver.com" }));
    expect(mocks.writeForUser).toHaveBeenCalledWith(expect.anything(), {
      ...SESSION,
      kakaoEmail: "barista@kakao.com",
      kakaoImapUser: "barista@kakao.com",
      kakaoImapPassword: "pw2",
    });
  });

  it("알 수 없는 action은 400으로 거절한다", async () => {
    const res = await call("naver", { action: "peek" });
    expect(res.status).toBe(400);
  });
});
