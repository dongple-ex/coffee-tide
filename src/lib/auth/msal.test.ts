import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildOutlookAuthUrl,
  exchangeOutlookCode,
  fetchOutlookProfile,
  isOutlookConfigured,
  refreshAccessToken,
} from "./msal";

const REDIRECT = "http://localhost:3000/api/auth/outlook/callback";

function tokenResponse(body: object, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("Microsoft OAuth helpers", () => {
  const fetchMock = vi.fn<typeof fetch>();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv("NEXT_PUBLIC_MS_CLIENT_ID", "test-client-id");
    vi.stubEnv("MS_CLIENT_SECRET", "test-client-secret");
    vi.stubEnv("MS_TENANT_ID", "");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("is configured only when both the client id and the secret are present", () => {
    expect(isOutlookConfigured()).toBe(true);
    vi.stubEnv("MS_CLIENT_SECRET", "");
    expect(isOutlookConfigured()).toBe(false);
    vi.stubEnv("MS_CLIENT_SECRET", "test-client-secret");
    vi.stubEnv("NEXT_PUBLIC_MS_CLIENT_ID", "");
    expect(isOutlookConfigured()).toBe(false);
  });

  it("builds the authorize URL for the configured tenant", () => {
    vi.stubEnv("MS_TENANT_ID", "contoso-tenant");

    const url = new URL(buildOutlookAuthUrl("state-1", REDIRECT));

    expect(url.origin + url.pathname).toBe(
      "https://login.microsoftonline.com/contoso-tenant/oauth2/v2.0/authorize"
    );
    expect(url.searchParams.get("state")).toBe("state-1");
    expect(url.searchParams.get("redirect_uri")).toBe(REDIRECT);
    expect(url.searchParams.get("scope")).toBe("User.Read Mail.Read Mail.ReadWrite offline_access");
  });

  it("exchanges an authorization code and converts expires_in to an absolute time", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-19T00:00:00.000Z"));
    fetchMock.mockResolvedValue(
      tokenResponse({ access_token: "access", refresh_token: "refresh", expires_in: 3600 })
    );

    const tokens = await exchangeOutlookCode("auth-code", REDIRECT);

    expect(tokens).toEqual({
      accessToken: "access",
      refreshToken: "refresh",
      expiresAt: Date.parse("2026-12-19T01:00:00.000Z"),
    });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://login.microsoftonline.com/common/oauth2/v2.0/token");
    expect(init?.method).toBe("POST");
    const body = init?.body as URLSearchParams;
    expect(body.get("grant_type")).toBe("authorization_code");
    expect(body.get("code")).toBe("auth-code");
    expect(body.get("redirect_uri")).toBe(REDIRECT);
    expect(body.get("client_id")).toBe("test-client-id");
    expect(body.get("client_secret")).toBe("test-client-secret");
  });

  it("refreshes an access token with the refresh_token grant", async () => {
    fetchMock.mockResolvedValue(tokenResponse({ access_token: "access-2", expires_in: 60 }));

    const tokens = await refreshAccessToken("refresh-1");

    expect(tokens.accessToken).toBe("access-2");
    expect(tokens.refreshToken).toBeUndefined();
    const body = fetchMock.mock.calls[0][1]?.body as URLSearchParams;
    expect(body.get("grant_type")).toBe("refresh_token");
    expect(body.get("refresh_token")).toBe("refresh-1");
  });

  it("throws when the token endpoint rejects the request", async () => {
    fetchMock.mockResolvedValue(tokenResponse({ error: "invalid_grant" }, 400));

    await expect(refreshAccessToken("revoked")).rejects.toThrow("MS token endpoint 400");
  });

  it("reads the mailbox address and falls back to userPrincipalName", async () => {
    fetchMock.mockResolvedValueOnce(tokenResponse({ mail: "user@contoso.com" }));
    expect(await fetchOutlookProfile("access")).toBe("user@contoso.com");

    fetchMock.mockResolvedValueOnce(
      tokenResponse({ mail: null, userPrincipalName: "user@outlook.com" })
    );
    expect(await fetchOutlookProfile("access")).toBe("user@outlook.com");

    fetchMock.mockResolvedValueOnce(tokenResponse({}, 403));
    expect(await fetchOutlookProfile("access")).toBe("");
  });
});
