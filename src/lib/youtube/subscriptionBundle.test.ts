import { describe, expect, it } from "vitest";
import type { YouTubeBundle, YouTubeChannelSource } from "../types/youtube";
import {
  mergeSubscriptionBundle,
  removeSubscriptionBundle,
  shouldSyncSubscriptions,
  YOUTUBE_SUBSCRIPTION_BUNDLE_ID,
  YOUTUBE_SUBSCRIPTION_BUNDLE_MAX_CHANNELS,
  YOUTUBE_SUBSCRIPTION_SYNC_INTERVAL_MS,
} from "./subscriptionBundle";

function channel(index: number): YouTubeChannelSource {
  const id = `UC${String(index).padStart(22, "0")}`;
  return { id, name: `채널 ${index}`, rssUrl: `https://www.youtube.com/feeds/videos.xml?channel_id=${id}` };
}

const custom: YouTubeBundle = {
  id: "bundle-custom-1",
  name: "직접 만든 번들",
  icon: "📺",
  category: "custom",
  enabled: true,
  channels: [channel(99)],
  updatedAt: "2026-12-01T00:00:00.000Z",
};
const NOW = "2026-12-19T00:00:00.000Z";

describe("mergeSubscriptionBundle", () => {
  it("appends a dedicated bundle and leaves existing bundles untouched", () => {
    const result = mergeSubscriptionBundle([custom], [channel(1), channel(2)], NOW);
    expect(result.changed).toBe(true);
    expect(result.bundles[0]).toBe(custom);
    expect(result.bundles[1]).toMatchObject({
      id: YOUTUBE_SUBSCRIPTION_BUNDLE_ID,
      enabled: true,
      isPreset: false,
      updatedAt: NOW,
    });
    expect(result.bundles[1].channels.map((item) => item.id)).toEqual([channel(1).id, channel(2).id]);
  });

  it("caps channels at the bundle limit", () => {
    const many = Array.from({ length: 20 }, (_, index) => channel(index));
    const result = mergeSubscriptionBundle([], many, NOW);
    expect(result.bundles[0].channels).toHaveLength(YOUTUBE_SUBSCRIPTION_BUNDLE_MAX_CHANNELS);
  });

  it("reports no change when the subscribed channels are identical", () => {
    const first = mergeSubscriptionBundle([custom], [channel(1)], NOW).bundles;
    const second = mergeSubscriptionBundle(first, [channel(1)], "2026-12-20T00:00:00.000Z");
    expect(second.changed).toBe(false);
    expect(second.bundles).toBe(first);
  });

  it("replaces channels but keeps the user's disabled state", () => {
    const first = mergeSubscriptionBundle([custom], [channel(1)], NOW).bundles.map((bundle) =>
      bundle.id === YOUTUBE_SUBSCRIPTION_BUNDLE_ID ? { ...bundle, enabled: false } : bundle
    );
    const second = mergeSubscriptionBundle(first, [channel(2), channel(1)], "2026-12-20T00:00:00.000Z");
    expect(second.changed).toBe(true);
    expect(second.bundles[1].enabled).toBe(false);
    expect(second.bundles[1].channels.map((item) => item.id)).toEqual([channel(2).id, channel(1).id]);
    expect(second.bundles[1].updatedAt).toBe("2026-12-20T00:00:00.000Z");
  });

  it("removes the bundle when there are no subscriptions or Google is disconnected", () => {
    const first = mergeSubscriptionBundle([custom], [channel(1)], NOW).bundles;
    expect(mergeSubscriptionBundle(first, [], NOW)).toEqual({ bundles: [custom], changed: true });
    expect(removeSubscriptionBundle(first)).toEqual({ bundles: [custom], changed: true });
    expect(removeSubscriptionBundle([custom])).toEqual({ bundles: [custom], changed: false });
  });
});

describe("shouldSyncSubscriptions", () => {
  const bundle = mergeSubscriptionBundle([], [channel(1)], NOW).bundles[0];
  const now = Date.parse(NOW);

  it("syncs when the bundle does not exist yet", () => {
    expect(shouldSyncSubscriptions(null, now)).toBe(true);
  });

  it("throttles repeated syncs, including a successful empty result", () => {
    const saved = { at: now, bundle };
    expect(shouldSyncSubscriptions(saved, now + 1_000)).toBe(false);
    expect(shouldSyncSubscriptions({ at: now }, now + 1_000)).toBe(false);
    expect(
      shouldSyncSubscriptions(saved, now + YOUTUBE_SUBSCRIPTION_SYNC_INTERVAL_MS)
    ).toBe(true);
  });

  it("syncs immediately on a forced refresh", () => {
    expect(shouldSyncSubscriptions({ at: now, bundle }, now + 1_000, true)).toBe(true);
  });

  it("never syncs while the user has turned the bundle off", () => {
    expect(shouldSyncSubscriptions({ at: now, bundle: { ...bundle, enabled: false } }, now, true)).toBe(false);
  });
});
