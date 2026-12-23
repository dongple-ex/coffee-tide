import { NextRequest, NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { computeUserScope } from "@/lib/youtube/continuity";
import { subscriptionStorageKey } from "@/lib/youtube/subscriptionStorage";

const mocks = vi.hoisted(() => ({
  identity: vi.fn(),
  readSession: vi.fn(),
  persist: vi.fn(),
  writeSession: vi.fn(),
  refreshChannel: vi.fn(),
  refreshIfExpiring: vi.fn(),
  fetchSubscriptions: vi.fn(),
}));
vi.mock("@/lib/auth/identity", () => ({ resolveIdentity: mocks.identity }));
vi.mock("@/lib/auth/integrationStore", () => ({
  readSessionWithIntegrations: mocks.readSession,
  persistRefreshedIntegration: mocks.persist,
  writeSessionForCurrentUser: mocks.writeSession,
}));
vi.mock("@/lib/auth/refresh", () => ({
  refreshChannel: mocks.refreshChannel,
  refreshGoogleIfExpiring: mocks.refreshIfExpiring,
}));
vi.mock("@/lib/google/youtube", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/google/youtube")>()),
  fetchYouTubeSubscriptions: mocks.fetchSubscriptions,
}));

const session = { userEmail: "user@example.com", googleEmail: "linked@example.com", createdAt: "2026-12-19T00:00:00.000Z", googleToken: "old-token", googleRefreshToken: "refresh" };
const channels = [{ id: "UCsJ6RuBiTVWRX156FVbeaGg", name: "채널 A", rssUrl: "https://www.youtube.com/feeds/videos.xml?channel_id=UCsJ6RuBiTVWRX156FVbeaGg" }];

function request() {
  return new NextRequest("http://localhost/api/youtube/subscriptions");
}

async function apiError(status: number, body: string) {
  const { GoogleYouTubeApiError } = await import("@/lib/google/youtube");
  return new GoogleYouTubeApiError(`YouTube Data API ${status}`, status, body);
}

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  mocks.identity.mockResolvedValue({ id: "user" });
  mocks.readSession.mockResolvedValue(session);
  mocks.refreshIfExpiring.mockResolvedValue(null);
  mocks.refreshChannel.mockResolvedValue(null);
  mocks.persist.mockResolvedValue(true);
  mocks.writeSession.mockImplementation(async (response: NextResponse) => response);
  mocks.fetchSubscriptions.mockResolvedValue({ channels, total: 42 });
});

describe("youtube subscriptions API", () => {
  it("requires a session", async () => {
    const { GET } = await import("./route");
    mocks.identity.mockResolvedValue(null);
    expect((await GET(request())).status).toBe(401);
    expect(mocks.fetchSubscriptions).not.toHaveBeenCalled();
  });

  it("reports not_connected without calling Google when no Google token exists", async () => {
    const { GET } = await import("./route");
    mocks.readSession.mockResolvedValue({ userEmail: "user@example.com", createdAt: session.createdAt });
    const response = await GET(request());
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ success: true, status: "not_connected", channels: [] });
    expect(mocks.fetchSubscriptions).not.toHaveBeenCalled();
  });

  it("returns subscribed channels without caching or rewriting the session", async () => {
    const { GET } = await import("./route");
    const account = subscriptionStorageKey(computeUserScope(session.userEmail), session.googleEmail)!;
    const response = await GET(new NextRequest("http://localhost/api/youtube/subscriptions", {
      headers: { "x-youtube-subscription-account": account },
    }));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toEqual({ success: true, status: "ok", channels, total: 42 });
    expect(mocks.fetchSubscriptions).toHaveBeenCalledWith("old-token", 8);
    expect(mocks.writeSession).not.toHaveBeenCalled();
  });

  it("keeps the complete import mode when retrying after a token refresh", async () => {
    const { GET } = await import("./route");
    mocks.refreshChannel.mockResolvedValue({ ...session, googleToken: "new-token" });
    mocks.fetchSubscriptions.mockRejectedValueOnce(await apiError(401, "expired"));
    const response = await GET(new NextRequest("http://localhost/api/youtube/subscriptions?all=1"));
    expect(response.status).toBe(200);
    expect(mocks.fetchSubscriptions.mock.calls).toEqual([["old-token", "all"], ["new-token", "all"]]);
  });

  it("rejects a request from a tab still showing a different linked account", async () => {
    const { GET } = await import("./route");
    const response = await GET(new NextRequest("http://localhost/api/youtube/subscriptions", {
      headers: { "x-youtube-subscription-account": "stale-account" },
    }));
    expect(response.status).toBe(409);
    expect(mocks.fetchSubscriptions).not.toHaveBeenCalled();
  });

  it("refreshes the token once on 401 and persists the refreshed credentials", async () => {
    const { GET } = await import("./route");
    const refreshed = { ...session, googleToken: "new-token" };
    mocks.fetchSubscriptions.mockRejectedValueOnce(await apiError(401, "expired")).mockResolvedValueOnce({ channels, total: 1 });
    mocks.refreshChannel.mockResolvedValue(refreshed);
    const response = await GET(request());
    expect(response.status).toBe(200);
    expect(mocks.fetchSubscriptions).toHaveBeenLastCalledWith("new-token", 8);
    expect(mocks.persist).toHaveBeenCalledWith("google", refreshed);
    expect(mocks.writeSession).toHaveBeenCalledWith(expect.anything(), refreshed, false);
  });

  it("asks for reconnection when the token cannot be refreshed or lacks the YouTube scope", async () => {
    const { GET } = await import("./route");
    mocks.fetchSubscriptions.mockRejectedValueOnce(await apiError(401, "expired"));
    const expired = await GET(request());
    expect(expired.status).toBe(403);
    expect(await expired.json()).toMatchObject({ success: false, status: "reconnect_required", reconnectRequired: true });

    mocks.fetchSubscriptions.mockRejectedValueOnce(
      await apiError(403, '{"error":{"errors":[{"reason":"insufficientPermissions"}]}}')
    );
    const scope = await GET(request());
    expect(scope.status).toBe(403);
    expect((await scope.json()).status).toBe("reconnect_required");
  });

  it("identifies a disabled Google Cloud API", async () => {
    const { GET } = await import("./route");
    mocks.fetchSubscriptions.mockRejectedValueOnce(
      await apiError(403, '{"error":{"errors":[{"reason":"accessNotConfigured"}]}}')
    );
    const response = await GET(request());
    expect(response.status).toBe(502);
    const body = await response.json();
    expect(body.success).toBe(false);
    expect(body.status).toBeUndefined();
    expect(body.reason).toContain("YouTube Data API v3");
  });

  it("surfaces other upstream failures as 502 instead of an empty list", async () => {
    const { GET } = await import("./route");
    mocks.fetchSubscriptions.mockRejectedValueOnce(await apiError(500, "backendError"));
    expect((await GET(request())).status).toBe(502);
    expect(console.error).toHaveBeenCalled();
  });

  it("limits repeated requests by identity", async () => {
    const { GET } = await import("./route");
    for (let i = 0; i < 10; i++) await GET(request());
    expect((await GET(request())).status).toBe(429);
  });
});
