import { NextRequest } from "next/server";
import { afterEach, expect, it, vi } from "vitest";
import { YOUTUBE_SUBSCRIPTION_BUNDLE_ID } from "@/lib/youtube/subscriptionBundle";
import { summarizeSiteContent } from "@/lib/ai/gemini";
import { POST } from "./route";

vi.mock("@/lib/auth/apiGuard", () => ({
  requireValidSession: async () => ({ ok: true, isSignedIn: true }),
  rateLimitScopeKey: () => "test",
}));
vi.mock("@/lib/ai/gemini", () => ({ summarizeSiteContent: vi.fn() }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function request(count: number) {
  const channels = Array.from({ length: count }, (_, index) => {
    const id = "UC" + String(index).padStart(22, "0");
    return { id, name: String(index), rssUrl: `https://www.youtube.com/feeds/videos.xml?channel_id=${id}` };
  });
  return new NextRequest("http://localhost/api/youtube/bundle", {
    method: "POST",
    body: JSON.stringify({ bundleId: YOUTUBE_SUBSCRIPTION_BUNDLE_ID, channels, refresh: true }),
  });
}

function page(index: number) {
  const items = Array.from({ length: 8 }, (_, i) => ({
    videoRenderer: { videoId: String(index * 10 + i).padStart(11, "0"), title: { simpleText: "Video " + i } },
  }));
  return new Response("var ytInitialData = " + JSON.stringify({ items }));
}

it("loads subscription video pages and keeps every channel visible within the display limit", async () => {
  const fetchPage = vi.fn(async (url: string) => page(Number(url.split("/")[4].slice(-1))));
  vi.stubGlobal("fetch", fetchPage);
  const data = await (await POST(request(8))).json();
  expect(fetchPage.mock.calls.map(([url]) => url)).toEqual(
    Array.from({ length: 8 }, (_, i) => `https://www.youtube.com/channel/UC${String(i).padStart(22, "0")}/videos`)
  );
  expect(data.videos).toHaveLength(40);
  expect(new Set(data.videos.map((video: { sourceChannelId: string }) => video.sourceChannelId)).size).toBe(8);
  expect(data.briefing).toBeNull();
  expect(summarizeSiteContent).not.toHaveBeenCalled();
});

it("retains playable videos when another subscription page fails", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(new Response(null, { status: 503 })).mockResolvedValueOnce(page(1)));
  const data = await (await POST(request(2))).json();
  expect(data.partial).toBe(true);
  expect(data.videos).toHaveLength(8);
  expect(data.videos[0].sourceChannelName).toBe("1");
});
