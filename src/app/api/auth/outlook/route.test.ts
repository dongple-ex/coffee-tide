import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";
import { OAUTH_STATE_COOKIE } from "@/lib/auth/cookieNames";

const mocks = vi.hoisted(() => ({ session: vi.fn(), remove: vi.fn(), write: vi.fn() }));
vi.mock("@/lib/auth/integrationStore", () => ({
  readSessionWithIntegrations: mocks.session,
  deleteIntegrationForCurrentUser: mocks.remove,
  writeSessionForCurrentUser: mocks.write,
}));
vi.mock("@/lib/auth/cookies", () => ({
  unauthorized: () => NextResponse.json({ error: "unauthorized" }, { status: 401 }),
}));

import { DELETE, GET } from "./route";

const LOCAL_START = "http://localhost:3000/api/auth/outlook";

describe("GET /api/auth/outlook", () => {
  beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", "");
    vi.stubEnv("MS_TENANT_ID", "");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("returns to the app with outlook_not_configured when the Microsoft app is not set up", async () => {
    vi.stubEnv("NEXT_PUBLIC_MS_CLIENT_ID", "");
    vi.stubEnv("MS_CLIENT_SECRET", "");

    const res = await GET(new NextRequest(LOCAL_START));

    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe(
      "http://localhost:3000/?error=outlook_not_configured"
    );
    expect(res.cookies.get(OAUTH_STATE_COOKIE)).toBeUndefined();
  });

  it("redirects to the Microsoft authorize endpoint and stores the state in a cookie", async () => {
    vi.stubEnv("NEXT_PUBLIC_MS_CLIENT_ID", "test-client-id");
    vi.stubEnv("MS_CLIENT_SECRET", "test-client-secret");

    const res = await GET(new NextRequest(LOCAL_START));

    expect(res.status).toBe(307);
    const location = new URL(res.headers.get("location") ?? "");
    expect(location.origin + location.pathname).toBe(
      "https://login.microsoftonline.com/common/oauth2/v2.0/authorize"
    );
    expect(location.searchParams.get("client_id")).toBe("test-client-id");
    expect(location.searchParams.get("response_type")).toBe("code");
    expect(location.searchParams.get("redirect_uri")).toBe(
      "http://localhost:3000/api/auth/outlook/callback"
    );
    expect(location.searchParams.get("scope")?.split(" ")).toEqual(
      expect.arrayContaining(["User.Read", "Mail.Read", "Mail.ReadWrite", "offline_access"])
    );
    expect(location.search).not.toContain("test-client-secret");

    const state = res.cookies.get(OAUTH_STATE_COOKIE);
    expect(state?.value).toMatch(/^[0-9a-f]{32}$/);
    expect(state?.httpOnly).toBe(true);
    expect(location.searchParams.get("state")).toBe(state?.value);
  });

  it("moves the start request to the canonical auth origin first", async () => {
    vi.stubEnv("NEXT_PUBLIC_MS_CLIENT_ID", "test-client-id");
    vi.stubEnv("MS_CLIENT_SECRET", "test-client-secret");

    const res = await GET(new NextRequest("https://preview.example.com/api/auth/outlook"));

    expect(res.headers.get("location")).toBe("https://coffee-tide.dongple.kr/api/auth/outlook");
    expect(res.cookies.get(OAUTH_STATE_COOKIE)).toBeUndefined();
  });
});

describe("DELETE /api/auth/outlook", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.write.mockImplementation(async (res: NextResponse) => res);
  });

  it("rejects a request without a session", async () => {
    mocks.session.mockResolvedValue(null);

    const res = await DELETE();

    expect(res.status).toBe(401);
    expect(mocks.remove).not.toHaveBeenCalled();
  });

  it("removes the stored integration and drops every Outlook field from the session", async () => {
    mocks.session.mockResolvedValue({
      userEmail: "user@example.com",
      createdAt: "2026-12-19T00:00:00.000Z",
      outlookToken: "access",
      outlookRefreshToken: "refresh",
      outlookTokenExpiry: 1,
      outlookEmail: "user@outlook.com",
      googleToken: "google-access",
    });

    const res = await DELETE();

    expect(res.status).toBe(200);
    expect(mocks.remove).toHaveBeenCalledWith("outlook");
    expect(mocks.write.mock.calls[0][1]).toEqual({
      userEmail: "user@example.com",
      createdAt: "2026-12-19T00:00:00.000Z",
      googleToken: "google-access",
    });
  });
});
