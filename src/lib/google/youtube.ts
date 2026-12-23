import type { YouTubeChannelSource } from "../types/youtube";

const SUBSCRIPTIONS_URL = "https://www.googleapis.com/youtube/v3/subscriptions";
const FETCH_TIMEOUT_MS = 8_000;
const MAX_PAGE_SIZE = 50;
const CHANNEL_ID_RE = /^UC[a-zA-Z0-9_-]{22}$/;

export class GoogleYouTubeApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly responseBody: string
  ) {
    super(message);
    this.name = "GoogleYouTubeApiError";
  }
}

export function isYouTubeScopeError(error: GoogleYouTubeApiError): boolean {
  return (
    error.status === 403 &&
    /insufficientPermissions|insufficient authentication scopes|ACCESS_TOKEN_SCOPE_INSUFFICIENT/i.test(
      error.responseBody
    )
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function parseYouTubeSubscriptions(payload: unknown): {
  channels: YouTubeChannelSource[];
  total: number;
} {
  if (!isRecord(payload) || !Array.isArray(payload.items)) {
    throw new Error("YouTube 구독 응답 형식이 올바르지 않습니다.");
  }

  const channels: YouTubeChannelSource[] = [];
  for (const item of payload.items) {
    const snippet = isRecord(item) && isRecord(item.snippet) ? item.snippet : null;
    if (!snippet) continue;
    const resourceId = isRecord(snippet.resourceId) ? snippet.resourceId : null;
    const channelId = typeof resourceId?.channelId === "string" ? resourceId.channelId : "";
    const name = typeof snippet.title === "string" ? snippet.title.trim().slice(0, 80) : "";
    if (!CHANNEL_ID_RE.test(channelId) || !name) continue;
    if (channels.some((channel) => channel.id === channelId)) continue;

    const thumbnails = isRecord(snippet.thumbnails) ? snippet.thumbnails : null;
    const thumbnail = isRecord(thumbnails?.default) ? thumbnails.default : null;
    const avatarUrl = typeof thumbnail?.url === "string" ? thumbnail.url : "";
    channels.push({
      id: channelId,
      name,
      ...(avatarUrl.startsWith("https://") ? { avatarUrl } : {}),
      rssUrl: `https://www.youtube.com/feeds/videos.xml?channel_id=${channelId}`,
    });
  }

  const pageInfo = isRecord(payload.pageInfo) ? payload.pageInfo : null;
  const totalResults = Number(pageInfo?.totalResults);
  return {
    channels,
    total: Number.isFinite(totalResults) && totalResults >= channels.length ? totalResults : channels.length,
  };
}

export async function fetchYouTubeSubscriptions(
  token: string,
  maxResults: number | "all"
): Promise<{ channels: YouTubeChannelSource[]; total: number }> {
  const channels = new Map<string, YouTubeChannelSource>();
  const seenPages = new Set<string>();
  const signal = AbortSignal.timeout(maxResults === "all" ? 30_000 : FETCH_TIMEOUT_MS);
  const size = maxResults === "all" ? MAX_PAGE_SIZE : Math.min(Math.max(1, Math.trunc(maxResults)), MAX_PAGE_SIZE);
  const params = new URLSearchParams({
    part: "snippet",
    mine: "true",
    order: "relevance",
    maxResults: String(size),
  });
  let total = 0;
  while (true) {
    const response = await fetch(`${SUBSCRIPTIONS_URL}?${params}`, {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      cache: "no-store",
      signal,
    });
    if (!response.ok) {
      throw new GoogleYouTubeApiError(
        `YouTube Data API ${response.status}`,
        response.status,
        (await response.text()).slice(0, 2_000)
      );
    }
    const payload: unknown = await response.json();
    const page = parseYouTubeSubscriptions(payload);
    for (const channel of page.channels) {
      channels.set(channel.id, channel);
    }
    total = Math.max(total, page.total, channels.size);
    const next = isRecord(payload) && payload.nextPageToken;
    if (maxResults !== "all" || !next) {
      return { channels: [...channels.values()], total };
    }
    if (typeof next !== "string" || seenPages.has(next)) {
      throw new Error("YouTube 구독 목록의 다음 페이지를 확인할 수 없습니다.");
    }
    seenPages.add(next);
    params.set("pageToken", next);
  }
}
