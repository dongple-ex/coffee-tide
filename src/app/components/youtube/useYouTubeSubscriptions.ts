"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { loadLS, saveLS } from "@/lib/localStore";
import type { YouTubeSubscriptionsApiResponse } from "@/lib/types/youtube";
import { mergeSubscriptionBundle, shouldSyncSubscriptions, YOUTUBE_SUBSCRIPTION_SYNC_INTERVAL_MS } from "@/lib/youtube/subscriptionBundle";
import { readSubscriptions, saveSubscriptions } from "@/lib/youtube/subscriptionStorage";

interface Notice {
  key: string;
  message: string;
  reconnect?: boolean;
}

export function useYouTubeSubscriptions(userScope: string | undefined, key: string | undefined, notify: (message: string) => void) {
  const preference = `ct_youtube_auto_sync:${userScope ?? "guest"}`;
  const [setting, setSetting] = useState(() => ({ preference, enabled: loadLS(preference, false) }));
  if (setting.preference !== preference) {
    setSetting({ preference, enabled: loadLS(preference, false) });
  }
  const enabled = setting.preference === preference && setting.enabled;
  const [notice, setNotice] = useState<Notice | null>(null);
  const [busyKey, setBusyKey] = useState<string>();
  const request = useRef<AbortController | null>(null);
  const refreshOnEnable = useRef(false);
  const cancel = useCallback(() => {
    request.current?.abort();
    request.current = null;
    setBusyKey(undefined);
  }, []);

  const sync = useCallback(async (force = false) => {
    if (!key || request.current) {
      return;
    }
    const saved = readSubscriptions(key);
    if (!force && saved?.channels && !shouldSyncSubscriptions({ at: saved.at }, Date.now())) {
      return;
    }
    const controller = new AbortController();
    request.current = controller;
    setBusyKey(key);
    setNotice(null);
    try {
      const response = await fetch("/api/youtube/subscriptions?all=1", {
        signal: controller.signal,
        headers: { "x-youtube-subscription-account": key },
      });
      const data = (await response.json()) as YouTubeSubscriptionsApiResponse;
      if (controller.signal.aborted) {
        return;
      }
      if (data.status === "reconnect_required" || data.status === "not_connected") {
        if (data.status === "not_connected" && !saveSubscriptions(key, null)) {
          throw new Error("연동 해제된 구독 목록을 지우지 못했습니다.");
        }
        const message = data.reason || "구독을 가져오려면 Google 계정을 연동해 주세요.";
        setNotice({ key, message, reconnect: true });
        notify(message);
        return;
      }
      if (!response.ok || !data.success || data.status !== "ok" || !Array.isArray(data.channels)) {
        throw new Error(data.reason || "YouTube 구독 채널을 가져오지 못했습니다.");
      }
      const latest = readSubscriptions(key);
      const previous = new Set((latest?.channels ?? latest?.bundle?.channels ?? []).map((channel) => channel.id));
      const added = data.channels.filter((channel) => !previous.has(channel.id));
      const channels = [...added, ...data.channels.filter((channel) => previous.has(channel.id))];
      const { bundles } = mergeSubscriptionBundle(latest?.bundle ? [latest.bundle] : [], channels, new Date().toISOString());
      const total = Math.max(data.total ?? 0, channels.length);
      if (!saveSubscriptions(key, { bundle: bundles[0], channels, at: Date.now(), total })) {
        throw new Error("YouTube 구독 목록을 브라우저에 저장하지 못했습니다.");
      }
      if (force || added.length > 0) {
        const message = added.length ? `구독 채널 ${added.length}개를 새로 가져왔습니다.` : "새로 추가된 구독 채널이 없습니다.";
        setNotice({ key, message });
        notify(message);
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        const message = error instanceof Error ? error.message : "YouTube 구독 채널을 가져오지 못했습니다.";
        setNotice({ key, message });
        notify(message);
      }
    } finally {
      if (request.current === controller) {
        request.current = null;
        setBusyKey(undefined);
      }
    }
  }, [key, notify]);

  useEffect(() => cancel, [key, cancel]);

  useEffect(() => {
    if (!enabled || !key) {
      return;
    }
    let disposed = false;
    let timer: number;
    const run = async () => {
      const force = refreshOnEnable.current;
      refreshOnEnable.current = false;
      await sync(force);
      if (!disposed) {
        const saved = readSubscriptions(key);
        const remaining = saved ? saved.at + YOUTUBE_SUBSCRIPTION_SYNC_INTERVAL_MS - Date.now() : 0;
        timer = window.setTimeout(run, remaining > 0 ? remaining : YOUTUBE_SUBSCRIPTION_SYNC_INTERVAL_MS);
      }
    };
    timer = window.setTimeout(run, 0);
    return () => {
      disposed = true;
      window.clearTimeout(timer);
    };
  }, [enabled, key, sync]);

  function changeEnabled(checked: boolean) {
    if (!saveLS(preference, checked)) {
      notify("YouTube 구독 동기화 설정을 저장하지 못했습니다.");
      return;
    }
    setSetting({ preference, enabled: checked });
    if (!checked) {
      cancel();
    }
    refreshOnEnable.current = checked;
  }

  return {
    enabled, changeEnabled, sync,
    syncing: Boolean(key && busyKey === key),
    notice: notice?.key === key ? notice : null,
    dismiss: () => setNotice(null),
  };
}
