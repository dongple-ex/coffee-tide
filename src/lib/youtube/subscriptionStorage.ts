import { loadLS, LS_YOUTUBE_SUBSCRIPTION_SYNC, saveLS } from "@/lib/localStore";
import type { YouTubeBundle, YouTubeChannelSource } from "@/lib/types/youtube";
import { computeUserScope } from "./continuity";

export const YOUTUBE_SUBSCRIPTIONS_CHANGED_EVENT = "ct:youtube-subscriptions-changed";

interface SavedSubscriptions {
  bundle?: YouTubeBundle;
  channels?: YouTubeChannelSource[];
  at: number;
  total: number;
}

export function subscriptionStorageKey(userScope = computeUserScope("guest@coffeetide.dongple.kr"), googleEmail?: string) {
  const googleScope = computeUserScope(googleEmail);
  return userScope && googleScope ? `${LS_YOUTUBE_SUBSCRIPTION_SYNC}:${userScope}:${googleScope}` : undefined;
}

export function readSubscriptions(key?: string): SavedSubscriptions | null {
  return key ? loadLS<SavedSubscriptions | null>(key, null) : null;
}

export function saveSubscriptions(key: string, value: SavedSubscriptions | null): boolean {
  if (!saveLS(key, value)) return false;
  window.dispatchEvent(new Event(YOUTUBE_SUBSCRIPTIONS_CHANGED_EVENT));
  return true;
}
