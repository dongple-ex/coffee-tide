import type { YouTubeBundle, YouTubeChannelSource } from "../types/youtube";

export const YOUTUBE_SUBSCRIPTION_BUNDLE_ID = "bundle-google-subscriptions";
export const YOUTUBE_SUBSCRIPTION_BUNDLE_NAME = "내 구독 채널";
export const YOUTUBE_SUBSCRIPTION_BUNDLE_MAX_CHANNELS = 8;
export const YOUTUBE_SUBSCRIPTION_SYNC_INTERVAL_MS = 30 * 60 * 1000;

export function isSubscriptionBundle(bundle: Pick<YouTubeBundle, "id">): boolean {
  return bundle.id === YOUTUBE_SUBSCRIPTION_BUNDLE_ID;
}

function sameChannels(a: YouTubeChannelSource[], b: YouTubeChannelSource[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((channel, index) => {
    const other = b[index];
    return (
      channel.id === other.id &&
      channel.name === other.name &&
      channel.rssUrl === other.rssUrl &&
      (channel.customUrl ?? "") === (other.customUrl ?? "") &&
      (channel.avatarUrl ?? "") === (other.avatarUrl ?? "")
    );
  });
}

export function shouldSyncSubscriptions(
  saved: { bundle?: YouTubeBundle; at: number } | null,
  now: number,
  force = false
): boolean {
  if (saved?.bundle?.enabled === false) return false;
  return force || !saved || now - saved.at >= YOUTUBE_SUBSCRIPTION_SYNC_INTERVAL_MS;
}

export function mergeSubscriptionBundle(
  bundles: YouTubeBundle[],
  channels: YouTubeChannelSource[],
  updatedAt: string
): { bundles: YouTubeBundle[]; changed: boolean } {
  const nextChannels = channels.slice(0, YOUTUBE_SUBSCRIPTION_BUNDLE_MAX_CHANNELS);
  const existing = bundles.find(isSubscriptionBundle);

  if (nextChannels.length === 0) {
    if (!existing) return { bundles, changed: false };
    return { bundles: bundles.filter((bundle) => !isSubscriptionBundle(bundle)), changed: true };
  }
  if (!existing) {
    return {
      bundles: [
        ...bundles,
        {
          id: YOUTUBE_SUBSCRIPTION_BUNDLE_ID,
          name: YOUTUBE_SUBSCRIPTION_BUNDLE_NAME,
          icon: "🔔",
          category: "subscriptions",
          isPreset: false,
          enabled: true,
          channels: nextChannels,
          updatedAt,
        },
      ],
      changed: true,
    };
  }
  if (sameChannels(existing.channels, nextChannels)) return { bundles, changed: false };
  return {
    bundles: bundles.map((bundle) =>
      isSubscriptionBundle(bundle) ? { ...bundle, channels: nextChannels, updatedAt } : bundle
    ),
    changed: true,
  };
}

export function removeSubscriptionBundle(bundles: YouTubeBundle[]): {
  bundles: YouTubeBundle[];
  changed: boolean;
} {
  return mergeSubscriptionBundle(bundles, [], "");
}
