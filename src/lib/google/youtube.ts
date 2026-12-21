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
  maxResults: number
): Promise<{ channels: YouTubeChannelSource[]; total: number }> {
  const params = new URLSearchParams({
    part: "snippet",
    mine: "true",
    order: "relevance",
    maxResults: String(Math.min(Math.max(1, Math.trunc(maxResults)), MAX_PAGE_SIZE)),
  });
  const response = await fetch(`${SUBSCRIPTIONS_URL}?${params}`, {
    headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
    cache: "no-store",
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new GoogleYouTubeApiError(
      `YouTube Data API ${response.status}`,
      response.status,
      (await response.text()).slice(0, 2_000)
    );
  }
  return parseYouTubeSubscriptions(await response.json());
}
