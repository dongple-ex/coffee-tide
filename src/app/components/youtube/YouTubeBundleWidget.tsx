"use client";

import Image from "next/image";
import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import type {
  YouTubeBundle,
  YouTubeVideo,
  YouTubeBundleApiResponse,
} from "@/lib/types/youtube";
import { DEFAULT_YOUTUBE_BUNDLES } from "@/lib/youtube/presets";
import {
  isSubscriptionBundle,
  removeSubscriptionBundle,
  YOUTUBE_SUBSCRIPTION_BUNDLE_NAME,
} from "@/lib/youtube/subscriptionBundle";
import {
  readSubscriptions,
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
import type { useYouTubeSubscriptions } from "./useYouTubeSubscriptions";

// 영상 선택 후에만 열리는 대형 플레이어 모달 — 초기 번들에서 제외
const SmartPlayerModal = dynamic(() => import("./SmartPlayerModal").then((m) => m.SmartPlayerModal), { ssr: false });
import styles from "./youTubeBundleWidget.module.css";

interface YouTubeBundleWidgetProps {
  subscriptionView?: ReturnType<typeof useYouTubeSubscriptions>;
  onNotify?: (msg: string) => void;
  userScope?: string;
  subscriptionKey?: string;
  googleStatus?: "checking" | "connected" | "disconnected" | "unavailable";
}

export function YouTubeBundleWidget({ onNotify, userScope, subscriptionKey, subscriptionView, googleStatus }: YouTubeBundleWidgetProps) {
  const tabPanelId = useId();
  const [bundles, setBundles] = useState<YouTubeBundle[]>(() =>
    loadLS<YouTubeBundle[]>(LS_YOUTUBE_BUNDLES, DEFAULT_YOUTUBE_BUNDLES).filter((bundle) => !isSubscriptionBundle(bundle))
  );
  const [subscriptions, setSubscriptions] = useState(() => readSubscriptions(subscriptionKey));
  const [activeBundleId, setActiveBundleId] = useState<string>(() =>
    loadLS<string>(LS_YOUTUBE_ACTIVE_BUNDLE, DEFAULT_YOUTUBE_BUNDLES[0]?.id || "bundle-finance")
  );
  const [channelId, setChannelId] = useState("");
  const [selectedChannel, setSelectedChannel] = useState("all");
  const [videos, setVideos] = useState<YouTubeVideo[]>([]);
  const [briefing, setBriefing] = useState<{ headline: string; keyPoints: string[] } | null>(null);
  const [loading, setLoading] = useState(() => !subscriptionView && bundles.some((bundle) => bundle.enabled));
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
  const isSubscriptionView = Boolean(subscriptionView);
  const connectionHint = googleStatus === "checking" ? "Google 계정 연동 상태를 확인하고 있습니다."
    : googleStatus === "disconnected" ? "Google 계정을 연동해 구독 채널을 가져오세요."
    : "Google 계정 연동 상태를 확인하지 못했습니다. 설정에서 연결 상태를 확인해 주세요.";
  const subscriptionBundle = subscriptions?.bundle;
  const channels = subscriptions?.channels ?? subscriptionBundle?.channels;
  const selected = subscriptionView && channelId ? channels?.find((channel) => channel.id === channelId) : undefined;
  const subscriptionFeed = useMemo(() => {
    if (!subscriptionBundle || !selected) {
      return subscriptionBundle;
    }
    return { ...subscriptionBundle, name: selected.name, channels: [selected] };
  }, [selected, subscriptionBundle]);
  const enabledBundles = bundles.filter((bundle) => bundle.enabled);
  if (subscriptionBundle?.enabled) {
    enabledBundles.push(subscriptionBundle);
  }
  const currentBundle = subscriptionView ? subscriptionFeed : enabledBundles.find((bundle) => bundle.id === activeBundleId) || enabledBundles[0];

  useEffect(() => {
    if (isSubscriptionView) {
      return;
    }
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
  }, [subscriptionKey, isSubscriptionView]);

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

  useEffect(() => {
    if (!subscriptionKey) {
      return;
    }
    const update = () => setSubscriptions(readSubscriptions(subscriptionKey));
    const onStorage = (event: StorageEvent) => {
      if (event.key === subscriptionKey || event.key === null) update();
    };
    window.addEventListener(YOUTUBE_SUBSCRIPTIONS_CHANGED_EVENT, update);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener(YOUTUBE_SUBSCRIPTIONS_CHANGED_EVENT, update);
      window.removeEventListener("storage", onStorage);
    };
  }, [subscriptionKey]);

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

  const selectSubscription = (id: string) => {
    if (id === (selected?.id ?? "")) {
      return;
    }
    setChannelId(id);
    setSelectedChannel("all");
    setVideos([]);
    setBriefing(null);
    setErrorMessage("");
  };
  const filterChannels = subscriptionView ? subscriptionBundle?.channels : currentBundle?.channels;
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
            <span>{subscriptionView ? YOUTUBE_SUBSCRIPTION_BUNDLE_NAME : "유튜브 테마 묶음 피드"}</span>
          </div>
          {(!subscriptionView || subscriptions) && (
            <span className={styles.titleBadge}>{subscriptionView ? `${channels?.length ?? 0}개` : "스마트 번들"}</span>
          )}
        </div>

        <div className={styles.headerActions}>
          {subscriptionView && (subscriptionKey ? (
            <button
              type="button"
              className={styles.refreshBtn}
              onClick={() => void subscriptionView.sync(true)}
              disabled={subscriptionView.syncing}
            >
              {subscriptionView.syncing ? "가져오는 중…" : "가져오기"}
            </button>
          ) : googleStatus === "disconnected" ? (
            <a className={styles.refreshBtn} href="/api/auth/google/signin">Google 연동</a>
          ) : null)}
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
            {loading ? "읽는 중..." : subscriptionView ? "영상 새로고침" : "↻ 새로고침"}
          </button>
        </div>
      </div>

      {subscriptionView ? (
        <>
          {subscriptionView.notice && (
            <div className={styles.syncHint} role="status">
              <span>{subscriptionView.notice.message}</span>
              {subscriptionView.notice.reconnect && <a href="/api/auth/google/signin">Google 다시 연동</a>}
              <button type="button" className={styles.syncHintClose} onClick={subscriptionView.dismiss}>닫기</button>
            </div>
          )}
          {channels && channels.length > 0 && (
            <select
              aria-label="구독 채널 선택"
              className={styles.subscriptionSelect}
              value={selected?.id ?? ""}
              onChange={(event) => selectSubscription(event.target.value)}
            >
              <option value="">모아보기 · {subscriptionBundle?.channels.length}개 채널 (개별 채널 선택)</option>
              {channels.map((channel) => <option key={channel.id} value={channel.id}>{channel.name}</option>)}
            </select>
          )}
        </>
      ) : (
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
      )}

      {subscriptions && (subscriptionView || (currentBundle && isSubscriptionBundle(currentBundle))) && (
        <div className={styles.syncTime}>
          {subscriptions.total > (channels?.length ?? 0) && `전체 ${subscriptions.total}개 중 ${channels?.length ?? 0}개 저장 · `}
          마지막 동기화 {new Date(subscriptions.at).toLocaleString("ko-KR")}
        </div>
      )}

      {!currentBundle && subscriptionView && (
        <div className={styles.loadingHint} role="status">
          {!subscriptionKey ? connectionHint
            : subscriptionView.syncing ? "구독 채널을 가져오는 중입니다."
            : subscriptions ? "이 계정에 구독 중인 채널이 없습니다."
            : "가져오기를 누르면 YouTube 구독 채널이 여기에 표시됩니다."}
        </div>
      )}

      {!currentBundle && !subscriptionView && (
        <div className={styles.loadingHint}>활성화된 유튜브 번들이 없습니다. 설정에서 번들을 켜 주세요.</div>
      )}

      <div
        id={tabPanelId}
        role={subscriptionView ? "region" : "tabpanel"}
        className={styles.tabPanel}
        aria-label={currentBundle ? `${currentBundle.name} 영상` : "유튜브 번들 영상"}
      >
      {currentBundle && filterChannels && filterChannels.length > 0 && (
        <div className={styles.channelFilters} aria-label="채널 필터">
          <button
            type="button"
            className={`${styles.channelChip} ${!selected && !selectedChannelExists ? styles.channelChipActive : ""}`}
            onClick={() => subscriptionView ? selectSubscription("") : setSelectedChannel("all")}
          >
            {selected ? "모아보기" : `전체 보기 (${videos.length})`}
          </button>
          {filterChannels.map((channel) => (
            <button
              key={channel.id}
              type="button"
              className={`${styles.channelChip} ${(selected?.id ?? selectedChannel) === channel.id ? styles.channelChipActive : ""}`}
              onClick={() => subscriptionView ? selectSubscription(channel.id) : setSelectedChannel(channel.id)}
            >
              {channel.name}
            </button>
          ))}
        </div>
      )}

      {currentBundle && briefing && (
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

      {currentBundle && errorMessage && <div className={styles.errorHint} role="status">{errorMessage}</div>}

      {!currentBundle || (errorMessage && !videos.length) ? null : loading && videos.length === 0 ? (
        <div className={styles.loadingHint}>{currentBundle?.name} 채널의 최신 영상을 모으는 중입니다...</div>
      ) : displayedVideos.length === 0 ? (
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
          activeWidgetId={subscriptionView ? "youtube-subscriptions" : "youtube"}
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
