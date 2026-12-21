"use client";

import Image from "next/image";
import React, { useCallback, useEffect, useId, useRef, useState } from "react";
import type {
  YouTubeBundle,
  YouTubeVideo,
  YouTubeBundleApiResponse,
  YouTubeSubscriptionsApiResponse,
} from "@/lib/types/youtube";
import { DEFAULT_YOUTUBE_BUNDLES } from "@/lib/youtube/presets";
import {
  isSubscriptionBundle,
  mergeSubscriptionBundle,
  removeSubscriptionBundle,
  shouldSyncSubscriptions,
  YOUTUBE_SUBSCRIPTION_BUNDLE_NAME,
  YOUTUBE_SUBSCRIPTION_SYNC_INTERVAL_MS,
} from "@/lib/youtube/subscriptionBundle";
import {
  readSubscriptions,
  saveSubscriptions,
  YOUTUBE_SUBSCRIPTIONS_CHANGED_EVENT,
} from "@/lib/youtube/subscriptionStorage";
import {
  loadLS,
  saveLS,
  LS_YOUTUBE_BUNDLES,
  LS_YOUTUBE_ACTIVE_BUNDLE,
  YOUTUBE_BUNDLES_CHANGED_EVENT,
} from "@/lib/localStore";
import { loadYouTubeContinuitySession } from "@/lib/youtube/continuity";
import dynamic from "next/dynamic";
import { UiIcon } from "../UiIcon";

// 영상 선택 후에만 열리는 대형 플레이어 모달 — 초기 번들에서 제외
const SmartPlayerModal = dynamic(() => import("./SmartPlayerModal").then((m) => m.SmartPlayerModal), { ssr: false });
import styles from "./youTubeBundleWidget.module.css";

interface YouTubeBundleWidgetProps {
  onNotify?: (msg: string) => void;
  userScope?: string;
  subscriptionKey?: string;
}

export function YouTubeBundleWidget({ onNotify, userScope, subscriptionKey }: YouTubeBundleWidgetProps) {
  const tabPanelId = useId();
  const [bundles, setBundles] = useState<YouTubeBundle[]>(() =>
    loadLS<YouTubeBundle[]>(LS_YOUTUBE_BUNDLES, DEFAULT_YOUTUBE_BUNDLES).filter((bundle) => !isSubscriptionBundle(bundle))
  );
  const [subscriptions, setSubscriptions] = useState(() => readSubscriptions(subscriptionKey));
  const [activeBundleId, setActiveBundleId] = useState<string>(() =>
    loadLS<string>(LS_YOUTUBE_ACTIVE_BUNDLE, DEFAULT_YOUTUBE_BUNDLES[0]?.id || "bundle-finance")
  );
  const [selectedChannel, setSelectedChannel] = useState("all");
  const [videos, setVideos] = useState<YouTubeVideo[]>([]);
  const [briefing, setBriefing] = useState<{ headline: string; keyPoints: string[] } | null>(null);
  const [loading, setLoading] = useState(() => bundles.some((bundle) => bundle.enabled));
  const [errorMessage, setErrorMessage] = useState("");

  const [continuitySession] = useState(() => {
    const session = loadYouTubeContinuitySession(userScope);
    return session && session.owner === "bundle" ? session : null;
  });
  const [selectedVideo, setSelectedVideo] = useState<YouTubeVideo | null>(
    () => continuitySession?.video ?? null
  );
  const [initialSeekTime, setInitialSeekTime] = useState<number>(
    () => continuitySession?.currentTime ?? 0
  );
  const [initialDraft, setInitialDraft] = useState<string>(
    () => continuitySession?.chatDraft ?? ""
  );
  const [initialIsMini, setInitialIsMini] = useState<boolean | undefined>(
    () => continuitySession?.isMini
  );
  const requestSequence = useRef(0);
  const activeRequest = useRef<AbortController | null>(null);
  const tabRefs = useRef(new Map<string, HTMLButtonElement>());
  const [subscriptionNotice, setSubscriptionNotice] = useState<{ message: string; reconnect: boolean } | null>(() =>
    subscriptions && !subscriptions.bundle
      ? { message: "연동된 YouTube 계정에 구독 채널이 없습니다.", reconnect: false }
      : null
  );
  const subscriptionRequest = useRef<AbortController | null>(null);
  const lastSubscriptionAttempt = useRef(0);
  const [syncingSubscriptions, setSyncingSubscriptions] = useState(false);

  const subscriptionBundle = subscriptions?.bundle;
  const enabledBundles = bundles.filter((bundle) => bundle.enabled);
  if (subscriptionBundle?.enabled) enabledBundles.push(subscriptionBundle);
  const currentBundle = enabledBundles.find((bundle) => bundle.id === activeBundleId) || enabledBundles[0];

  useEffect(() => {
    const syncBundles = () => {
      const next = removeSubscriptionBundle(loadLS<YouTubeBundle[]>(LS_YOUTUBE_BUNDLES, DEFAULT_YOUTUBE_BUNDLES)).bundles;
      setBundles(next);
      setSelectedChannel("all");
      const nextEnabled = next.filter((bundle) => bundle.enabled);
      setActiveBundleId((currentId) => {
        if (isSubscriptionBundle({ id: currentId })) return currentId;
        if (nextEnabled.some((bundle) => bundle.id === currentId)) return currentId;
        const fallbackId = nextEnabled[0]?.id ?? "";
        if (fallbackId) saveLS(LS_YOUTUBE_ACTIVE_BUNDLE, fallbackId);
        return fallbackId;
      });
      if (nextEnabled.length === 0 && !readSubscriptions(subscriptionKey)?.bundle?.enabled) {
        activeRequest.current?.abort();
        requestSequence.current += 1;
        setLoading(false);
        setVideos([]);
        setBriefing(null);
        setErrorMessage("");
      }
    };
    const handleStorage = (event: StorageEvent) => {
      if (event.key === LS_YOUTUBE_BUNDLES) syncBundles();
    };
    window.addEventListener(YOUTUBE_BUNDLES_CHANGED_EVENT, syncBundles);
    window.addEventListener("storage", handleStorage);
    return () => {
      window.removeEventListener(YOUTUBE_BUNDLES_CHANGED_EVENT, syncBundles);
      window.removeEventListener("storage", handleStorage);
    };
  }, [subscriptionKey]);

  const fetchBundleData = useCallback(
    async (bundle: YouTubeBundle, refresh = false) => {
      activeRequest.current?.abort();
      const controller = new AbortController();
      activeRequest.current = controller;
      const requestId = ++requestSequence.current;
      let timedOut = false;
      const timeout = window.setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, 15_000);
      setLoading(true);
      setErrorMessage("");
      try {
        const response = await fetch("/api/youtube/bundle", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            bundleId: bundle.id,
            bundleName: bundle.name,
            channels: bundle.channels,
            refresh,
          }),
          signal: controller.signal,
        });
        const data = (await response.json()) as YouTubeBundleApiResponse;
        if (!response.ok || !data.success) {
          throw new Error(data.reason || "유튜브 번들을 불러오지 못했습니다.");
        }
        if (requestId !== requestSequence.current) return;

        setVideos(Array.isArray(data.videos) ? data.videos : []);
        setBriefing(data.briefing || null);
        if (data.partial) onNotify?.("일부 YouTube 채널은 응답하지 않아 가져온 영상만 표시합니다.");
        if (data.reason) setErrorMessage(data.reason);
      } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError" && !timedOut) return;
        if (requestId !== requestSequence.current) return;
        const message = timedOut
          ? "유튜브 번들 요청 시간이 초과되었습니다. 잠시 후 다시 시도해 주세요."
          : error instanceof Error
            ? error.message
            : "유튜브 번들을 불러오지 못했습니다.";
        setVideos([]);
        setBriefing(null);
        setErrorMessage(message);
        onNotify?.(message);
      } finally {
        window.clearTimeout(timeout);
        if (activeRequest.current === controller) activeRequest.current = null;
        if (requestId === requestSequence.current) setLoading(false);
      }
    },
    [onNotify]
  );

  useEffect(() => {
    if (!currentBundle) {
      return;
    }
    const controller = new AbortController();
    const loadTimer = window.setTimeout(() => {
      if (!controller.signal.aborted) void fetchBundleData(currentBundle, false);
    }, 0);
    return () => {
      window.clearTimeout(loadTimer);
      controller.abort();
      activeRequest.current?.abort();
    };
  }, [currentBundle, fetchBundleData]);

  const syncSubscriptions = useCallback(async (force = false) => {
    if (!subscriptionKey || subscriptionRequest.current) return;
    const saved = readSubscriptions(subscriptionKey);
    const now = Date.now();
    if (!shouldSyncSubscriptions(saved, now, force)) return;
    if (!force && now - lastSubscriptionAttempt.current < YOUTUBE_SUBSCRIPTION_SYNC_INTERVAL_MS) return;

    const controller = new AbortController();
    subscriptionRequest.current = controller;
    lastSubscriptionAttempt.current = now;
    setSyncingSubscriptions(true);
    try {
      const response = await fetch("/api/youtube/subscriptions", {
        signal: controller.signal,
        headers: { "x-youtube-subscription-account": subscriptionKey },
      });
      const data = (await response.json()) as YouTubeSubscriptionsApiResponse;
      if (controller.signal.aborted) return;
      if (data.status === "reconnect_required" || data.status === "not_connected") {
        if (data.status === "not_connected") saveSubscriptions(subscriptionKey, null);
        setSubscriptionNotice({ message: data.reason || "YouTube 구독을 동기화하려면 Google을 연동해 주세요.", reconnect: true });
        return;
      }
      if (!response.ok || !data.success || data.status !== "ok") {
        throw new Error(data.reason || "YouTube 구독 채널을 가져오지 못했습니다.");
      }

      const latest = readSubscriptions(subscriptionKey)?.bundle;
      const { bundles: synced } = mergeSubscriptionBundle(latest ? [latest] : [], data.channels, new Date().toISOString());
      const bundle = synced[0];
      const imported = bundle?.channels.length ?? 0;
      const total = Math.max(data.total ?? imported, imported);
      if (!saveSubscriptions(subscriptionKey, { bundle, at: Date.now(), total })) {
        throw new Error("유튜브 구독 채널을 브라우저에 저장하지 못했습니다.");
      }
      setSubscriptionNotice(imported === 0
        ? { message: "연동된 YouTube 계정에 구독 채널이 없습니다.", reconnect: false }
        : null);
      if (imported > 0 && (force || !latest)) {
        onNotify?.(
          `YouTube 구독 ${total}개 중 ${imported}개를 [${YOUTUBE_SUBSCRIPTION_BUNDLE_NAME}]에 동기화했습니다.`
        );
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        setSubscriptionNotice({
          message: error instanceof Error ? error.message : "YouTube 구독 채널을 가져오지 못했습니다.",
          reconnect: false,
        });
      }
    } finally {
      if (subscriptionRequest.current === controller) {
        subscriptionRequest.current = null;
        setSyncingSubscriptions(false);
      }
    }
  }, [onNotify, subscriptionKey]);

  useEffect(() => {
    if (!subscriptionKey) return;
    const update = () => setSubscriptions(readSubscriptions(subscriptionKey));
    const onStorage = (event: StorageEvent) => {
      if (event.key === subscriptionKey || event.key === null) update();
    };
    window.addEventListener(YOUTUBE_SUBSCRIPTIONS_CHANGED_EVENT, update);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener(YOUTUBE_SUBSCRIPTIONS_CHANGED_EVENT, update);
      window.removeEventListener("storage", onStorage);
      subscriptionRequest.current?.abort();
      subscriptionRequest.current = null;
    };
  }, [subscriptionKey]);

  useEffect(() => {
    if (!subscriptionKey) return;
    const run = () => void syncSubscriptions();
    const initial = window.setTimeout(run, 0);
    const interval = window.setInterval(run, 60_000);
    return () => {
      window.clearTimeout(initial);
      window.clearInterval(interval);
    };
  }, [subscriptionKey, syncSubscriptions]);

  const handleSelectBundle = (id: string) => {
    if (id === currentBundle?.id) return;
    setVideos([]);
    setBriefing(null);
    setErrorMessage("");
    setSelectedChannel("all");
    setActiveBundleId(id);
    saveLS(LS_YOUTUBE_ACTIVE_BUNDLE, id);
  };

  const handleBundleTabKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>, id: string) => {
    const currentIndex = enabledBundles.findIndex((bundle) => bundle.id === id);
    if (currentIndex < 0) return;
    let nextIndex: number | null = null;
    if (event.key === "ArrowRight" || event.key === "ArrowDown") {
      nextIndex = (currentIndex + 1) % enabledBundles.length;
    } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
      nextIndex = (currentIndex - 1 + enabledBundles.length) % enabledBundles.length;
    } else if (event.key === "Home") {
      nextIndex = 0;
    } else if (event.key === "End") {
      nextIndex = enabledBundles.length - 1;
    }
    if (nextIndex === null) return;
    event.preventDefault();
    const nextId = enabledBundles[nextIndex]?.id;
    if (!nextId) return;
    handleSelectBundle(nextId);
    window.requestAnimationFrame(() => tabRefs.current.get(nextId)?.focus());
  };

  const selectedChannelExists = currentBundle?.channels.some((channel) => channel.id === selectedChannel);
  const displayedVideos = videos.filter((video) => {
    if (!selectedChannelExists) return true;
    return video.sourceChannelId === selectedChannel;
  });

  return (
    <div className={styles.container} aria-busy={loading}>
      <div className={styles.header}>
        <div className={styles.titleGroup}>
          <div className={styles.title}>
            <UiIcon name="video" size={18} />
            <span>유튜브 테마 묶음 피드</span>
          </div>
          <span className={styles.titleBadge}>스마트 번들</span>
        </div>

        <div className={styles.headerActions}>
          {subscriptionKey ? (
            <button
              type="button"
              className={styles.refreshBtn}
              onClick={() => void syncSubscriptions(true)}
              disabled={syncingSubscriptions || subscriptionBundle?.enabled === false}
            >
              {syncingSubscriptions ? "구독 동기화 중…" : "구독 동기화"}
            </button>
          ) : (
            <a className={styles.refreshBtn} href="/api/auth/google/signin">Google 연동</a>
          )}
          <button
            type="button"
            className={styles.refreshBtn}
            onClick={() => {
              if (!currentBundle) return;
              void fetchBundleData(currentBundle, true);
              onNotify?.(`[${currentBundle.name}] 최신 영상을 다시 확인합니다.`);
            }}
            disabled={loading || !currentBundle}
          >
            {loading ? "읽는 중..." : "↻ 새로고침"}
          </button>
        </div>
      </div>

      <div className={styles.bundleTabs} role="tablist" aria-label="유튜브 번들">
        {enabledBundles.map((bundle) => (
          <button
            key={bundle.id}
            type="button"
            role="tab"
            aria-selected={bundle.id === currentBundle?.id}
            aria-controls={tabPanelId}
            tabIndex={bundle.id === currentBundle?.id ? 0 : -1}
            ref={(element) => {
              if (element) tabRefs.current.set(bundle.id, element);
              else tabRefs.current.delete(bundle.id);
            }}
            className={`${styles.bundleTab} ${bundle.id === currentBundle?.id ? styles.bundleTabActive : ""}`}
            onClick={() => handleSelectBundle(bundle.id)}
            onKeyDown={(event) => handleBundleTabKeyDown(event, bundle.id)}
          >
            <span>{bundle.name}</span>
          </button>
        ))}
      </div>

      {subscriptionNotice && (
        <div className={styles.syncHint} role="status">
          <span>{subscriptionNotice.message}</span>
          {subscriptionNotice.reconnect && <a href="/api/auth/google/signin">Google 다시 연동</a>}
          <button type="button" className={styles.syncHintClose} onClick={() => setSubscriptionNotice(null)}>
            닫기
          </button>
        </div>
      )}

      {currentBundle && isSubscriptionBundle(currentBundle) && subscriptions && (
        <div className={styles.loadingHint}>
          YouTube 구독 {subscriptions.total}개 중 {currentBundle.channels.length}개
          {" · 마지막 동기화 "}
          {new Date(subscriptions.at).toLocaleString("ko-KR")}
        </div>
      )}

      {!currentBundle && (
        <div className={styles.loadingHint}>활성화된 유튜브 번들이 없습니다. 설정에서 번들을 켜 주세요.</div>
      )}

      <div
        id={tabPanelId}
        role="tabpanel"
        className={styles.tabPanel}
        aria-label={currentBundle ? `${currentBundle.name} 영상` : "유튜브 번들 영상"}
      >
      {currentBundle && currentBundle.channels.length > 0 && (
        <div className={styles.channelFilters} aria-label="채널 필터">
          <button
            type="button"
            className={`${styles.channelChip} ${!selectedChannelExists ? styles.channelChipActive : ""}`}
            onClick={() => setSelectedChannel("all")}
          >
            전체 보기 ({videos.length})
          </button>
          {currentBundle.channels.map((channel) => (
            <button
              key={channel.id}
              type="button"
              className={`${styles.channelChip} ${selectedChannel === channel.id ? styles.channelChipActive : ""}`}
              onClick={() => setSelectedChannel(channel.id)}
            >
              {channel.name}
            </button>
          ))}
        </div>
      )}

      {briefing && (
        <div className={styles.briefingCard}>
          <div className={styles.briefingHeader}>
            <span>{currentBundle?.name} AI 다이제스트</span>
          </div>
          <div className={styles.briefingHeadline}>{briefing.headline}</div>
          {briefing.keyPoints.length > 0 && (
            <ul className={styles.briefingPoints}>
              {briefing.keyPoints.map((point, index) => <li key={index}>{point}</li>)}
            </ul>
          )}
        </div>
      )}

      {errorMessage && <div className={styles.errorHint} role="status">{errorMessage}</div>}

      {loading && videos.length === 0 ? (
        <div className={styles.loadingHint}>{currentBundle?.name} 채널의 최신 영상을 모으는 중입니다...</div>
      ) : displayedVideos.length === 0 && currentBundle ? (
        <div className={styles.loadingHint}>표시할 영상이 없습니다.</div>
      ) : (
        <div className={styles.videoGrid}>
          {displayedVideos.map((video) => (
            <button
              key={`${video.sourceChannelId || video.channelId}:${video.id}`}
              type="button"
              className={styles.videoCard}
              onClick={() => {
                setInitialSeekTime(0);
                setInitialDraft("");
                setInitialIsMini(undefined);
                setSelectedVideo(video);
              }}
              title={`${video.title} - 스마트 플레이어로 시청`}
            >
              <div className={styles.thumbnailWrapper}>
                <Image
                  src={video.thumbnailUrl}
                  alt={video.title}
                  className={styles.thumbnailImg}
                  fill
                  sizes="(max-width: 600px) 100vw, 240px"
                />
                <div className={styles.playOverlay} aria-hidden="true">
                  <div className={styles.playBtnIcon}>▶</div>
                </div>
              </div>
              <div className={styles.videoInfo}>
                <div className={styles.channelMeta}>
                  <span className={styles.channelName}>{video.sourceChannelName || video.channelTitle}</span>
                  <span>{video.publishedAt}</span>
                </div>
                <div className={styles.videoTitle}>{video.title}</div>
              </div>
            </button>
          ))}
        </div>
      )}

      {selectedVideo && (
        <SmartPlayerModal
          key={selectedVideo.id}
          video={selectedVideo}
          owner="bundle"
          initialSeekTime={initialSeekTime}
          initialChatDraft={initialDraft}
          initialIsMini={initialIsMini}
          initialPlayerState={continuitySession?.playerState}
          initialWasPlaying={continuitySession?.wasPlayingOnHide}
          activeWidgetId="youtube"
          userScope={userScope}
          onClose={() => {
            setSelectedVideo(null);
            setInitialSeekTime(0);
            setInitialDraft("");
            setInitialIsMini(false);
          }}
          onNotify={onNotify}
        />
      )}
      </div>
    </div>
  );
}
