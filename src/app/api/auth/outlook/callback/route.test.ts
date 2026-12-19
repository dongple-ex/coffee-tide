import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";
import { OAUTH_STATE_COOKIE } from "@/lib/auth/cookieNames";

const mocks = vi.hoisted(() => ({
  exchange: vi.fn(),
  profile: vi.fn(),
  store: vi.fn(),
  writeForUser: vi.fn(),
  readSession: vi.fn(),
  writeSession: vi.fn(),
}));
vi.mock("@/lib/auth/msal", () => ({
  exchangeOutlookCode: mocks.exchange,
  fetchOutlookProfile: mocks.profile,
}));
vi.mock("@/lib/auth/integrationStore", () => ({
  storeIntegrationForCurrentUser: mocks.store,
  writeSessionForCurrentUser: mocks.writeForUser,
}));
vi.mock("@/lib/auth/cookies", () => ({
  readSession: mocks.readSession,
  writeSession: mocks.writeSession,
}));

import { GET } from "./route";

const CALLBACK = "http://localhost:3000/api/auth/outlook/callback";
const TOKENS = { accessToken: "access", refreshToken: "refresh", expiresAt: 1234 };

function callback(query: string, stateCookie?: string) {
  return new NextRequest(`${CALLBACK}?${query}`, {
    headers: stateCookie ? { cookie: `${OAUTH_STATE_COOKIE}=${stateCookie}` } : undefined,
  });
}

describe("GET /api/auth/outlook/callback", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", "");
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    mocks.readSession.mockResolvedValue({
      userEmail: "user@example.com",
      createdAt: "2026-12-19T00:00:00.000Z",
    });
    mocks.exchange.mockResolvedValue(TOKENS);
    mocks.profile.mockResolvedValue("user@outlook.com");
    mocks.writeForUser.mockImplementation(async (res: NextResponse) => res);
    mocks.writeSession.mockImplementation((res: NextResponse) => res);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("reports a cancelled consent as outlook_denied without exchanging a code", async () => {
    const res = await GET(
      callback("error=access_denied&error_description=The+user+denied&state=abc", "abc")
    );

    expect(res.headers.get("location")).toBe("http://localhost:3000/?error=outlook_denied");
    expect(res.cookies.get(OAUTH_STATE_COOKIE)?.value).toBe("");
    expect(mocks.exchange).not.toHaveBeenCalled();
  });

  it("reports other Microsoft sign-in errors as outlook_provider", async () => {
    const res = await GET(callback("error=invalid_client&state=abc", "abc"));

    expect(res.headers.get("location")).toBe("http://localhost:3000/?error=outlook_provider");
    expect(mocks.exchange).not.toHaveBeenCalled();
  });

  it("rejects a callback whose state does not match the cookie", async () => {
    const res = await GET(callback("code=auth-code&state=forged", "abc"));

    expect(res.headers.get("location")).toBe("http://localhost:3000/?error=outlook_auth");
    expect(mocks.exchange).not.toHaveBeenCalled();
  });

  it("stores the tokens for the signed-in user and returns to the app", async () => {
    mocks.store.mockResolvedValue(true);

    const res = await GET(callback("code=auth-code&state=abc", "abc"));

    expect(mocks.exchange).toHaveBeenCalledWith("auth-code", CALLBACK);
    expect(mocks.profile).toHaveBeenCalledWith("access");
    expect(mocks.store).toHaveBeenCalledWith("outlook", {
      outlookToken: "access",
      outlookRefreshToken: "refresh",
      outlookTokenExpiry: 1234,
      outlookEmail: "user@outlook.com",
    });
    expect(mocks.writeForUser).toHaveBeenCalledTimes(1);
    expect(mocks.writeSession).not.toHaveBeenCalled();
    expect(res.headers.get("location")).toBe("http://localhost:3000/");
    expect(res.cookies.get(OAUTH_STATE_COOKIE)?.value).toBe("");
  });

  it("keeps the tokens in the encrypted session cookie when no server store is available", async () => {
    mocks.store.mockResolvedValue(false);

    await GET(callback("code=auth-code&state=abc", "abc"));

    expect(mocks.writeForUser).not.toHaveBeenCalled();
    expect(mocks.writeSession.mock.calls[0][1]).toMatchObject({
      userEmail: "user@example.com",
      outlookToken: "access",
      outlookRefreshToken: "refresh",
      outlookTokenExpiry: 1234,
      outlookEmail: "user@outlook.com",
    });
  });

  it("reports a failed token exchange as outlook_token", async () => {
    mocks.exchange.mockRejectedValue(new Error("MS token endpoint 400"));

    const res = await GET(callback("code=bad-code&state=abc", "abc"));

    expect(res.headers.get("location")).toBe("http://localhost:3000/?error=outlook_token");
    expect(mocks.store).not.toHaveBeenCalled();
  });
});
