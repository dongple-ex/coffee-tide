import { afterEach, describe, expect, it, vi } from "vitest";
import {
  fetchYouTubeSubscriptions,
  GoogleYouTubeApiError,
  isYouTubeScopeError,
  parseYouTubeSubscriptions,
} from "./youtube";

const CHANNEL_A = "UCsJ6RuBiTVWRX156FVbeaGg";
const CHANNEL_B = "UChlv4GSd7OQl3js-jkLOnFA";

function item(channelId: string, title: string, thumbnail?: string) {
  return {
    kind: "youtube#subscription",
    snippet: {
      title,
      resourceId: { kind: "youtube#channel", channelId },
      thumbnails: thumbnail ? { default: { url: thumbnail } } : undefined,
    },
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("parseYouTubeSubscriptions", () => {
  it("maps subscriptions to RSS-backed channel sources", () => {
    const result = parseYouTubeSubscriptions({
      pageInfo: { totalResults: 132, resultsPerPage: 8 },
      items: [item(CHANNEL_A, " 채널 A ", "https://yt3.ggpht.com/a.jpg"), item(CHANNEL_B, "채널 B")],
    });
    expect(result.total).toBe(132);
    expect(result.channels).toEqual([
      {
        id: CHANNEL_A,
        name: "채널 A",
        avatarUrl: "https://yt3.ggpht.com/a.jpg",
        rssUrl: `https://www.youtube.com/feeds/videos.xml?channel_id=${CHANNEL_A}`,
      },
      { id: CHANNEL_B, name: "채널 B", rssUrl: `https://www.youtube.com/feeds/videos.xml?channel_id=${CHANNEL_B}` },
    ]);
  });

  it("drops malformed, duplicated and non-https entries", () => {
    const result = parseYouTubeSubscriptions({
      items: [
        item("not-a-channel-id", "잘못된 ID"),
        item(CHANNEL_A, ""),
        item(CHANNEL_A, "채널 A", "http://insecure.example/a.jpg"),
        item(CHANNEL_A, "중복"),
        null,
        { snippet: {} },
      ],
    });
    expect(result.channels).toEqual([
      { id: CHANNEL_A, name: "채널 A", rssUrl: `https://www.youtube.com/feeds/videos.xml?channel_id=${CHANNEL_A}` },
    ]);
    expect(result.total).toBe(1);
  });

  it("fails loudly on an unexpected response shape", () => {
    expect(() => parseYouTubeSubscriptions({ error: "nope" })).toThrow("YouTube 구독 응답 형식");
  });
});

describe("fetchYouTubeSubscriptions", () => {
  it("requests the signed-in user's subscriptions with a bearer token", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ items: [item(CHANNEL_A, "채널 A")] }), { status: 200 })
    );
    vi.stubGlobal("fetch", fetchMock);

    const result = await fetchYouTubeSubscriptions("token-123", 8);
    expect(result.channels).toHaveLength(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const parsed = new URL(url);
    expect(parsed.origin + parsed.pathname).toBe("https://www.googleapis.com/youtube/v3/subscriptions");
    expect(Object.fromEntries(parsed.searchParams)).toEqual({
      part: "snippet",
      mine: "true",
      order: "relevance",
      maxResults: "8",
    });
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer token-123");
  });

  it("imports all pages and deduplicates channels across page boundaries", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json({ items: [item(CHANNEL_A, "A")], nextPageToken: "second", pageInfo: { totalResults: 2 } }))
      .mockResolvedValueOnce(Response.json({ items: [item(CHANNEL_A, "A"), item(CHANNEL_B, "B")] }));
    vi.stubGlobal("fetch", fetchMock);

    const result = await fetchYouTubeSubscriptions("token", "all");
    expect(result.channels.map((channel) => channel.id)).toEqual([CHANNEL_A, CHANNEL_B]);
    expect(result.total).toBe(2);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const params = new URL(fetchMock.mock.calls[1][0]).searchParams;
    expect(params.get("maxResults")).toBe("50");
    expect(params.get("pageToken")).toBe("second");
  });

  it("rejects a partial import when the next page fails", async () => {
    vi.stubGlobal("fetch", vi.fn()
      .mockResolvedValueOnce(Response.json({ items: [item(CHANNEL_A, "A")], nextPageToken: "second" }))
      .mockResolvedValueOnce(new Response("quotaExceeded", { status: 403 })));
    await expect(fetchYouTubeSubscriptions("token", "all")).rejects.toMatchObject({ status: 403 });
  });

  it("raises a typed error that distinguishes a missing scope", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({ error: { code: 403, errors: [{ reason: "insufficientPermissions" }] } }),
          { status: 403 }
        )
      )
    );
    const error = await fetchYouTubeSubscriptions("token", 8).catch((caught) => caught);
    expect(error).toBeInstanceOf(GoogleYouTubeApiError);
    expect(error.status).toBe(403);
    expect(isYouTubeScopeError(error)).toBe(true);
    expect(isYouTubeScopeError(new GoogleYouTubeApiError("x", 403, '{"reason":"quotaExceeded"}'))).toBe(false);
  });
});
