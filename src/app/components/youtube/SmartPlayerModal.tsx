"use client";

import Image from "next/image";
import React, { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { YouTubeVideo, YouTubeChapter, YouTubeContinuityOwner } from "@/lib/types/youtube";
import { loadLS, saveLS, LS_YOUTUBE_HISTORY } from "@/lib/localStore";
import { saveYouTubeContinuitySession, clearYouTubeContinuitySession } from "@/lib/youtube/continuity";
import { youtubeEmbedUrl, youtubePiPUrl, youtubePlayerMessage, youtubeWatchUrl, YOUTUBE_EMBED_ORIGIN, type YouTubePlaybackSnapshot } from "@/lib/youtube/embed";
import { UiIcon } from "../UiIcon";
import styles from "./smartPlayerModal.module.css";

interface ChatMessage {
  role: "user" | "model";
  content: string;
  timestamps?: { time: string; seconds: number; label: string }[];
}

type PlayerState = "playing" | "paused" | "buffering" | "ended" | "unknown";

interface SmartPlayerModalProps {
  video: YouTubeVideo | null;
  onClose: () => void;
  onNotify?: (msg: string) => void;
  owner?: YouTubeContinuityOwner;
  initialSeekTime?: number;
  initialChatDraft?: string;
  initialIsMini?: boolean;
  initialPlayerState?: "playing" | "paused" | "buffering" | "ended" | "unknown";
  initialWasPlaying?: boolean;
  activeWidgetId?: string | null;
  userScope?: string;
}

interface DocumentPictureInPictureOptions {
  width?: number;
  height?: number;
  disallowReturnToOpener?: boolean;
  preferInitialWindowPlacement?: boolean;
}

interface DocumentPictureInPicture {
  requestWindow(options?: DocumentPictureInPictureOptions): Promise<Window>;
  window?: Window;
  onenter?: (event: Event) => void;
}

declare global {
  interface Window {
    documentPictureInPicture?: DocumentPictureInPicture;
  }
}

function extractYoutubeVideoId(video: YouTubeVideo | null): string {
  if (!video) return "";
  if (video.url) {
    const match = video.url.match(/(?:youtu\.be\/|youtube\.com\/(?:embed\/|v\/|watch\?v=|watch\?.+&v=))([a-zA-Z0-9_-]{11})/);
    if (match) return match[1];
  }
  if (/^[a-zA-Z0-9_-]{11}$/.test(video.id)) return video.id;
  return video.id;
}

function formatSecondsToMinute(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}분 ${s < 10 ? `0${s}` : s}초`;
}

function listenToPlayer(frame: HTMLIFrameElement | null) {
  frame?.contentWindow?.postMessage(JSON.stringify({ event: "listening", id: 1 }), YOUTUBE_EMBED_ORIGIN);
}

export function SmartPlayerModal({
  video,
  onClose,
  onNotify,
  owner = "bundle",
  initialSeekTime = 0,
  initialChatDraft = "",
  initialIsMini,
  initialPlayerState,
  initialWasPlaying,
  activeWidgetId = null,
  userScope,
}: SmartPlayerModalProps) {
  const isClientMounted = useSyncExternalStore(
    () => () => {},
    () => true,
    () => false
  );
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const pipIframeRef = useRef<HTMLIFrameElement>(null);
  const modalContainerRef = useRef<HTMLDivElement>(null);
  const viewButtonRef = useRef<HTMLButtonElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const chatRequestRef = useRef<AbortController | null>(null);
  const onCloseRef = useRef(onClose);
  const mountedRef = useRef(true);
  const isMiniRef = useRef(false);
  const audioOnlyRef = useRef(false);
  const modeMountedRef = useRef(false);
  const previousVideoMiniRef = useRef(false);
  const durationRef = useRef(0);
  const pendingSeekRef = useRef<{ position: number; expiresAt: number } | null>(null);
  const [elapsed, setElapsed] = useState(Math.floor(initialSeekTime || 0));
  const [playerReady, setPlayerReady] = useState(false);
  const [playerError, setPlayerError] = useState("");
  const [isFullscreen, setIsFullscreen] = useState(false);

  // 재생 모드 및 상태 확장
  const [audioOnly, setAudioOnly] = useState(false);
  const [playbackRate, setPlaybackRate] = useState<number>(1.0);
  const [isMuted, setIsMuted] = useState<boolean>(false);
  const [isPiPActive, setIsPiPActive] = useState<boolean>(false);
  const [nativePiPUnavailable, setNativePiPUnavailable] = useState(false);
  const [pipType, setPipType] = useState<"audio" | "video">("audio");
  const [pipWindow, setPipWindow] = useState<Window | null>(null);
  const [pipPlayback, setPipPlayback] = useState<YouTubePlaybackSnapshot>({ start: 0, autoplay: false, muted: false, rate: 1 });
  const pipWindowRef = useRef<Window | null>(null);
  const [isAudioCollapsed, setIsAudioCollapsed] = useState(false);
  const nativePiPSupported = !nativePiPUnavailable && typeof window !== "undefined" && typeof window.documentPictureInPicture?.requestWindow === "function";

  useEffect(() => {
    audioOnlyRef.current = audioOnly;
  }, [audioOnly]);

  // 복원 세션인 경우 직전 재생 여부(wasPlaying / playerState)에 따라 자동재생 결정, 신규는 항상 자동재생
  const isRestoredSession = Boolean(
    (initialSeekTime && initialSeekTime > 0) ||
    initialPlayerState !== undefined ||
    initialWasPlaying !== undefined
  );
  const shouldAutoplay = isRestoredSession
    ? Boolean(initialWasPlaying === true || initialPlayerState === "playing")
    : true;

  // 재생 위치 및 상태 추적용 Ref
  const currentTimeRef = useRef<number>(initialSeekTime || 0);
  const [mainPlayback, setMainPlayback] = useState({ start: initialSeekTime || 0, autoplay: shouldAutoplay });
  const initialRenderedPlayerState: PlayerState = shouldAutoplay ? "unknown" : initialPlayerState || "paused";
  const [playerState, setPlayerState] = useState<PlayerState>(initialRenderedPlayerState);
  const playerStateRef = useRef<PlayerState>(initialRenderedPlayerState);
  const wasPlayingRef = useRef<boolean>(shouldAutoplay);
  const ownerRef = useRef<YouTubeContinuityOwner>(owner);
  const activeWidgetIdRef = useRef<string | null>(activeWidgetId);
  const userScopeRef = useRef<string | undefined>(userScope);
  const chatInputRef = useRef<string>(initialChatDraft || "");

  const titleId = useId();
  const miniTitleId = useId();
  const audioFocusInstanceId = useId();

  useEffect(() => {
    const handleExpandAudioBar = (event: Event) => {
      const detail = (event as CustomEvent<{ instanceId?: string }>).detail;
      if (detail?.instanceId === audioFocusInstanceId) {
        setIsAudioCollapsed(false);
      }
    };

    window.addEventListener("coffeetide:audio-player-expand", handleExpandAudioBar);
    return () => window.removeEventListener("coffeetide:audio-player-expand", handleExpandAudioBar);
  }, [audioFocusInstanceId]);

  const ytVideoId = extractYoutubeVideoId(video);
  const needsDetails = Boolean(
    video && (!video.summary || !video.chapters || video.chapters.length === 0)
  );
  const [chapters, setChapters] = useState<YouTubeChapter[]>(video?.chapters || []);
  const [summary, setSummary] = useState<string>(video?.summary || "");
  const [points, setPoints] = useState<string[]>(video?.points || []);
  const [loadingDetails, setLoadingDetails] = useState(needsDetails);
  const [detailsError, setDetailsError] = useState("");

  // 이어서 재생 안내 배너 (초기 위치가 3초 이상이고 복원 세션인 경우 노출)
  const [showResumeNotice, setShowResumeNotice] = useState(() => initialSeekTime >= 3);

  // 미니 플레이어 (PIP) 모드 여부: 복원 세션의 initialIsMini 우선, 없으면 뷰포트 반응형 기본값
  const [isMini, setIsMini] = useState(() => {
    if (typeof initialIsMini === "boolean") {
      return initialIsMini;
    }
    return typeof window !== "undefined" && window.matchMedia("(max-width: 768px)").matches;
  });
  const [isMobileViewport, setIsMobileViewport] = useState(() => typeof window !== "undefined" && window.matchMedia("(max-width: 768px)").matches);

  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([
    { role: "model", content: "이 영상에 대해 궁금한 점을 질문해 보세요." },
  ]);
  const [chatInput, setChatInput] = useState(initialChatDraft || "");
  const [chatBusy, setChatBusy] = useState(false);

  useEffect(() => {
    onCloseRef.current = onClose;
    ownerRef.current = owner;
    activeWidgetIdRef.current = activeWidgetId;
    userScopeRef.current = userScope;
  }, [onClose, owner, activeWidgetId, userScope]);

  useEffect(() => {
    chatInputRef.current = chatInput;
  }, [chatInput]);

  // IFrame 명령 전송 헬퍼
  const postIframeCommand = useCallback((func: string, args: unknown[] = []) => {
    const pipPlayer = pipIframeRef.current?.contentWindow;
    const player = pipPlayer ?? iframeRef.current?.contentWindow;
    if (player) {
      player.postMessage(
        JSON.stringify({ event: "command", func, args }),
        pipPlayer ? window.location.origin : YOUTUBE_EMBED_ORIGIN
      );
    }
  }, []);

  const updatePlayerState = useCallback((nextState: PlayerState) => {
    playerStateRef.current = nextState;
    setPlayerState(nextState);
  }, []);

  const pauseForOriginal = useCallback(() => {
    wasPlayingRef.current = false;
    postIframeCommand("pauseVideo");
    updatePlayerState("paused");
  }, [postIframeCommand, updatePlayerState]);

  // IFrame 내부 특정 초로 이동 및 자동 재생
  const seekTo = useCallback((seconds: number, autoplay = true) => {
    const position = Math.max(0, Math.min(seconds, durationRef.current || Infinity));
    pendingSeekRef.current = { position, expiresAt: performance.now() + 1000 };
    postIframeCommand("seekTo", [position, true]);
    postIframeCommand(autoplay ? "playVideo" : "pauseVideo");
    onNotify?.(`⏱️ ${formatSecondsToMinute(position)} 시점으로 이동을 요청했습니다.`);
  }, [postIframeCommand, onNotify]);

  // 재생 / 일시정지 토글
  const togglePlayPause = useCallback(() => {
    if (playerStateRef.current === "playing") {
      postIframeCommand("pauseVideo");
      wasPlayingRef.current = false;
    } else {
      postIframeCommand("playVideo");
      if (playerStateRef.current === "unknown") {
        onNotify?.("재생을 요청했습니다. 시작되지 않으면 영상 안의 안내를 확인해 주세요.");
      }
    }
  }, [postIframeCommand, onNotify]);

  // 앞뒤 시간 스킵
  const skipSeconds = useCallback((delta: number) => {
    const pending = pendingSeekRef.current;
    const position = pending && performance.now() < pending.expiresAt ? pending.position : currentTimeRef.current;
    seekTo(position + delta, wasPlayingRef.current);
  }, [seekTo]);

  // 음소거 토글
  const toggleMute = useCallback(() => {
    postIframeCommand(isMuted ? "unMute" : "mute");
  }, [isMuted, postIframeCommand]);

  // 배속 변경
  const changePlaybackRate = useCallback((rate: number) => {
    postIframeCommand("setPlaybackRate", [rate]);
  }, [postIframeCommand]);


  const closeDocumentPiP = useCallback(() => {
    const activeWindow = pipWindowRef.current;
    if (activeWindow && pipIframeRef.current) {
      setPlayerReady(false);
      setMainPlayback({ start: currentTimeRef.current, autoplay: wasPlayingRef.current });
    }
    pipWindowRef.current = null;
    setPipWindow(null);
    setIsPiPActive(false);
    if (activeWindow && !activeWindow.closed) {
      activeWindow.close();
      window.focus();
    }
  }, []);

  const restoreFullView = useCallback(() => {
    closeDocumentPiP();
    setIsAudioCollapsed(false);
    setAudioOnly(false);
    setIsMini(false);
  }, [closeDocumentPiP]);

  const showMiniView = useCallback(() => {
    closeDocumentPiP();
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    setIsAudioCollapsed(false);
    setAudioOnly(false);
    setIsMini(true);
  }, [closeDocumentPiP]);

  const toggleListening = useCallback(() => {
    closeDocumentPiP();
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    setIsAudioCollapsed(false);
    if (audioOnlyRef.current) {
      setAudioOnly(false);
      setIsMini(previousVideoMiniRef.current);
    } else {
      previousVideoMiniRef.current = isMiniRef.current;
      setAudioOnly(true);
      setIsMini(true);
    }
  }, [closeDocumentPiP]);

  const toggleFullscreen = useCallback(async () => {
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else if (modalContainerRef.current?.requestFullscreen && document.fullscreenEnabled) {
        await modalContainerRef.current.requestFullscreen();
        restoreFullView();
      }
    } catch {
      onNotify?.("브라우저 전체화면을 열지 못했습니다. 영상 안의 전체화면 버튼을 이용해 주세요.");
    }
  }, [restoreFullView, onNotify]);

  useEffect(() => {
    const sync = () => setIsFullscreen(document.fullscreenElement === modalContainerRef.current);
    document.addEventListener("fullscreenchange", sync);
    return () => document.removeEventListener("fullscreenchange", sync);
  }, []);

  // 비디오 화면 전체를 OS 항상-위 Document PiP로 분리한다.
  const handleOpenVideoPiP = useCallback(async () => {
    if (typeof window === "undefined") return;

    if (pipWindowRef.current) {
      closeDocumentPiP();
      return;
    }

    if (!nativePiPUnavailable && window.documentPictureInPicture && typeof window.documentPictureInPicture.requestWindow === "function") {
      try {
        const snapshot = { start: currentTimeRef.current, autoplay: wasPlayingRef.current, muted: isMuted, rate: playbackRate };
        const width = 640;
        const height = 360;
        const pipWin = await window.documentPictureInPicture.requestWindow({
          width,
          height,
        });
        if (pipWin.closed) throw new Error("PiP window closed before initialization");
        pipWindowRef.current = pipWin;
        const openedAt = performance.now();

        // 본문 플레이어는 PiP 표시 시 언마운트된다. pause 이벤트로 재생 의도를 덮어쓰지 않는다.

        // 스타일 및 CSS 복사
        Array.from(document.styleSheets).forEach((sheet) => {
          try {
            const css = Array.from(sheet.cssRules).map((r) => r.cssText).join("");
            const style = pipWin.document.createElement("style");
            style.textContent = css;
            pipWin.document.head.appendChild(style);
          } catch {
            if (sheet.href) {
              const link = pipWin.document.createElement("link");
              link.rel = "stylesheet";
              link.href = sheet.href;
              pipWin.document.head.appendChild(link);
            }
          }
        });

        pipWin.document.body.style.margin = "0";
        pipWin.document.body.style.background = "#000";
        pipWin.document.body.style.overflow = "hidden";
        pipWin.document.body.style.padding = "0";
        pipWin.document.title = video?.title || "화면속 화면 (PiP)";

        setPipType("video");
        setPlayerReady(false);
        setPipPlayback(snapshot);
        setPipWindow(pipWin);
        setIsPiPActive(true);
        onNotify?.("동영상 PiP 창을 열었습니다.");

        pipWin.addEventListener("pagehide", () => {
          if (pipWindowRef.current === pipWin) {
            setPlayerReady(false);
            setMainPlayback({ start: currentTimeRef.current, autoplay: wasPlayingRef.current });
            pipWindowRef.current = null;
            setPipWindow(null);
            setIsPiPActive(false);
            if (performance.now() - openedAt < 500) {
              setNativePiPUnavailable(true);
              onNotify?.("브라우저가 PiP 창을 바로 닫아 이전 화면으로 돌아왔습니다.");
            }
          }
        });
        return;
      } catch (e) {
        console.warn("Document PiP failed:", e);
        setNativePiPUnavailable(true);
      }
    }

    // 미지원 브라우저 안내
    closeDocumentPiP();
    onNotify?.("PiP 창을 열지 못했습니다. YouTube 원본에서 브라우저의 PiP 기능을 확인해 주세요.");
  }, [video, onNotify, closeDocumentPiP, isMuted, playbackRate, nativePiPUnavailable]);

  // OS 항상 위 Document PiP에 오디오 조작 막대만 분리한다.
  const handleToggleDocumentPiP = useCallback(async () => {
    if (typeof window === "undefined") return;

    if (pipWindowRef.current) {
      closeDocumentPiP();
      return;
    }

    setAudioOnly(true);
    setIsMini(true);

    if (!nativePiPUnavailable && window.documentPictureInPicture && typeof window.documentPictureInPicture.requestWindow === "function") {
      try {
        const pipWin = await window.documentPictureInPicture.requestWindow({
          width: 420,
          height: 58,
        });
        pipWindowRef.current = pipWin;
        const openedAt = performance.now();

        // 스타일 복사
        Array.from(document.styleSheets).forEach((sheet) => {
          try {
            const css = Array.from(sheet.cssRules).map((r) => r.cssText).join("");
            const style = pipWin.document.createElement("style");
            style.textContent = css;
            pipWin.document.head.appendChild(style);
          } catch {
            if (sheet.href) {
              const link = pipWin.document.createElement("link");
              link.rel = "stylesheet";
              link.href = sheet.href;
              pipWin.document.head.appendChild(link);
            }
          }
        });

        pipWin.document.body.style.margin = "0";
        pipWin.document.body.style.background = "var(--card-hover, #121420)";
        pipWin.document.body.style.color = "var(--text, #fff)";
        pipWin.document.body.style.overflow = "hidden";
        pipWin.document.body.style.padding = "0";
        pipWin.document.title = video?.title || "CoffeeTide 오디오 집중 모드";

        const sourceStyle = window.getComputedStyle(document.body);
        ["--card", "--card-hover", "--border", "--text", "--text-dim", "--accent", "--accent-dim"].forEach((name) => {
          const value = sourceStyle.getPropertyValue(name);
          if (value) pipWin.document.documentElement.style.setProperty(name, value);
        });

        setPipType("audio");
        setPipWindow(pipWin);
        setIsPiPActive(true);
        onNotify?.("🎧 오디오 조작 막대만 항상 위에 남겼습니다.");

        pipWin.addEventListener("pagehide", () => {
          if (pipWindowRef.current === pipWin) {
            pipWindowRef.current = null;
            setPipWindow(null);
            setIsPiPActive(false);
            if (performance.now() - openedAt < 500) {
              setNativePiPUnavailable(true);
              onNotify?.("브라우저가 PiP 창을 바로 닫아 듣기 막대로 복원했습니다.");
            }
          }
        });
      } catch {
        setNativePiPUnavailable(true);
        onNotify?.("이 브라우저에서는 작은 항상-위 오디오 창을 열 수 없습니다.");
      }
    } else {
      onNotify?.("오디오 막대로 전환했습니다. 이 브라우저에서는 항상-위 분리를 지원하지 않습니다.");
    }
  }, [video, onNotify, closeDocumentPiP, nativePiPUnavailable]);

  // 현재 세션 즉시 저장 유틸
  const saveCurrentSession = useCallback(() => {
    if (!video) return;
    saveYouTubeContinuitySession({
      owner: ownerRef.current,
      video,
      videoId: ytVideoId || video.id,
      currentTime: currentTimeRef.current,
      playerState: playerStateRef.current,
      wasPlayingOnHide: wasPlayingRef.current || playerStateRef.current === "playing",
      isMini: isMiniRef.current,
      scrollY: typeof window !== "undefined" ? window.scrollY : 0,
      activeWidget: activeWidgetIdRef.current,
      chatDraft: chatInputRef.current,
      userScope: userScopeRef.current,
    });

    try {
      const history = loadLS<Array<{ videoId: string; title: string; url: string; watchedAt: string; lastPos: number }>>(
        LS_YOUTUBE_HISTORY,
        []
      );
      const targetId = ytVideoId || video.id;
      const idx = history.findIndex((item) => item.videoId === targetId);
      if (idx >= 0) {
        history[idx].lastPos = Math.floor(currentTimeRef.current);
        saveLS(LS_YOUTUBE_HISTORY, history);
      }
    } catch {
      // 무시
    }
  }, [video, ytVideoId]);

  // 사용자가 명시적으로 플레이어를 닫는 경우 세션 삭제
  const handleExplicitClose = useCallback(() => {
    closeDocumentPiP();
    if (document.fullscreenElement === modalContainerRef.current) void document.exitFullscreen().catch(() => {});
    clearYouTubeContinuitySession();
    onCloseRef.current();
  }, [closeDocumentPiP]);

  // MediaSession API 연동 (백그라운드 & OS 미디어 키 지원)
  useEffect(() => {
    if (typeof navigator === "undefined" || !("mediaSession" in navigator) || !video) return;

    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: video.title,
        artist: "CoffeeTide YouTube",
        album: "스마트 번들",
        artwork: video.thumbnailUrl
          ? [
              { src: video.thumbnailUrl, sizes: "96x96", type: "image/jpeg" },
              { src: video.thumbnailUrl, sizes: "256x256", type: "image/jpeg" },
              { src: video.thumbnailUrl, sizes: "512x512", type: "image/jpeg" },
            ]
          : [],
      });

      navigator.mediaSession.setActionHandler("play", () => togglePlayPause());
      navigator.mediaSession.setActionHandler("pause", () => togglePlayPause());
      navigator.mediaSession.setActionHandler("seekbackward", (details) => {
        const offset = details.seekOffset || 10;
        skipSeconds(-offset);
      });
      navigator.mediaSession.setActionHandler("seekforward", (details) => {
        const offset = details.seekOffset || 10;
        skipSeconds(offset);
      });
      navigator.mediaSession.setActionHandler("seekto", (details) => {
        if (typeof details.seekTime === "number") {
          seekTo(details.seekTime);
        }
      });
      // W3C MediaSession enterpictureinpicture 핸들러 연동 (Chrome/Edge 지원)
      try {
        navigator.mediaSession.setActionHandler("enterpictureinpicture" as MediaSessionAction, () => {
          if (audioOnly) {
            void handleToggleDocumentPiP();
          } else {
            void handleOpenVideoPiP();
          }
        });
      } catch {
        // 브라우저가 enterpictureinpicture 미지원 시 무시
      }
    } catch {
      // Ignore MediaSession error
    }
  }, [video, togglePlayPause, skipSeconds, seekTo, audioOnly, handleToggleDocumentPiP, handleOpenVideoPiP]);

  useEffect(() => {
    return () => {
      const activeWindow = pipWindowRef.current;
      pipWindowRef.current = null;
      if (activeWindow && !activeWindow.closed) activeWindow.close();
    };
  }, []);

  // visibilitychange 및 pagehide 생명주기 연동
  useEffect(() => {
    const handleVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        saveCurrentSession();
      } else if (document.visibilityState === "visible") {
        if (wasPlayingRef.current && iframeRef.current?.contentWindow) {
          postIframeCommand("playVideo");
        }
      }
    };

    const handlePageHide = () => {
      saveCurrentSession();
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("pagehide", handlePageHide);

    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("pagehide", handlePageHide);
    };
  }, [saveCurrentSession, postIframeCommand]);

  // YouTube IFrame postMessage 리스너 & listening 등록
  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      const data = youtubePlayerMessage(event, window.location.origin, iframeRef.current?.contentWindow ?? null, pipIframeRef.current?.contentWindow ?? null);
      if (!data) return;
      try {
        if (data.event === "onReady") {
          pendingSeekRef.current = null;
          setPlayerReady(true);
          setPlayerError("");
          listenToPlayer(iframeRef.current);
          // start는 iframe URL로 복원한다. 준비 직후 seekTo는 멈춘 영상을 재생시킬 수 있다.
          postIframeCommand("setPlaybackRate", [playbackRate]);
          postIframeCommand(isMuted ? "mute" : "unMute");
          postIframeCommand(wasPlayingRef.current ? "playVideo" : "pauseVideo");
        }

        if (data.event === "onError") {
          updatePlayerState("unknown");
          setPlayerReady(false);
          const message = `YouTube 재생 오류 ${data.info ?? ""}. YouTube 원본에서 재생 가능 여부를 확인해 주세요.`;
          setPlayerError(message);
          onNotify?.(message);
        }
        if (data.event === "onAutoplayBlocked") {
          wasPlayingRef.current = false;
          updatePlayerState("paused");
          onNotify?.(pipIframeRef.current ? "PiP 창의 재생 버튼을 눌러 영상을 시작해 주세요." : "자동 재생이 차단됐습니다. 재생 버튼을 눌러 주세요.");
        }

        if (data.event === "infoDelivery" && data.info && typeof data.info === "object") {
          const info = data.info as Record<string, unknown>;
          if (typeof info.duration === "number" && Number.isFinite(info.duration)) durationRef.current = info.duration;
          if (typeof info.muted === "boolean") setIsMuted(info.muted);
          if (typeof info.playbackRate === "number") setPlaybackRate(info.playbackRate);
          if (typeof info.currentTime === "number" && Number.isFinite(info.currentTime) && info.playerState !== -1 && info.playerState !== 5) {
            if (pendingSeekRef.current && Math.abs(pendingSeekRef.current.position - info.currentTime) < 1) {
              pendingSeekRef.current = null;
            }
            setPlayerReady(true);
            currentTimeRef.current = info.currentTime;
            setElapsed(Math.floor(info.currentTime));
          }
          if (typeof info.playerState !== "undefined") {
            const stateCode = info.playerState;
            let nextState: PlayerState = "unknown";
            if (stateCode === 1) nextState = "playing";
            else if (stateCode === 2) nextState = "paused";
            else if (stateCode === 3) nextState = "buffering";
            else if (stateCode === 0) nextState = "ended";

            updatePlayerState(nextState);
            if (nextState === "playing") {
              wasPlayingRef.current = true;
              setShowResumeNotice(false);
            } else if (nextState === "paused" || nextState === "ended") {
              wasPlayingRef.current = false;
            }
          }
        }
      } catch {
        // JSON 파싱 에러 무시
      }
    };

    window.addEventListener("message", handleMessage);

    const t1 = window.setTimeout(() => listenToPlayer(iframeRef.current), 600);
    const t2 = window.setTimeout(() => listenToPlayer(iframeRef.current), 1800);

    return () => {
      window.removeEventListener("message", handleMessage);
      window.clearTimeout(t1);
      window.clearTimeout(t2);
    };
  }, [postIframeCommand, updatePlayerState, playbackRate, isMuted, onNotify, pipWindow]);

  useEffect(() => {
    isMiniRef.current = isMini;
    if (!modeMountedRef.current) {
      modeMountedRef.current = true;
      return;
    }
    window.requestAnimationFrame(() => viewButtonRef.current?.focus({ preventScroll: true }));
  }, [isMini]);

  useEffect(() => {
    const mediaQuery = window.matchMedia("(max-width: 768px)");
    const syncViewport = () => {
      setIsMobileViewport(mediaQuery.matches);
    };
    syncViewport();
    mediaQuery.addEventListener("change", syncViewport);
    return () => mediaQuery.removeEventListener("change", syncViewport);
  }, []);

  // 글로벌 키보드 핫키 컨트롤
  useEffect(() => {
    mountedRef.current = true;
    previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    window.requestAnimationFrame(() => modalContainerRef.current?.focus({ preventScroll: true }));
    return () => {
      mountedRef.current = false;
      chatRequestRef.current?.abort();
      previousFocusRef.current?.focus();
    };
  }, []);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.key === "Escape") {
        if (document.fullscreenElement) return;
        event.preventDefault();
        if (pipWindowRef.current) closeDocumentPiP();
        else if (audioOnlyRef.current) toggleListening();
        else if (isMiniRef.current) restoreFullView();
        else handleExplicitClose();
        return;
      }

      // 입력창 포커스 중에는 단축키 비활성화
      const target = event.target as HTMLElement | null;
      if (target?.closest?.("input, textarea, select, [contenteditable='true']")) {
        return;
      }
      if (isMiniRef.current && !pipWindowRef.current && !modalContainerRef.current?.contains(target)) return;

      if (event.code === "Space" && target?.closest("button, a")) {
        return;
      }
      if (!playerReady && !["Tab", "p", "P"].includes(event.key)) {
        return;
      }
      if (event.code === "Space") {
        event.preventDefault();
        togglePlayPause();
      } else if (event.key === "j" || event.key === "J") {
        event.preventDefault();
        skipSeconds(-10);
      } else if (event.key === "l" || event.key === "L") {
        event.preventDefault();
        skipSeconds(10);
      } else if (event.key === "m" || event.key === "M") {
        event.preventDefault();
        toggleMute();
      } else if ((event.key === "p" || event.key === "P") && (nativePiPSupported || pipWindowRef.current)) {
        event.preventDefault();
        if (audioOnlyRef.current) void handleToggleDocumentPiP();
        else void handleOpenVideoPiP();
      } else if (event.key === ">" || (event.shiftKey && event.key === ".")) {
        event.preventDefault();
        const rates = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
        const next = rates.find((r) => r > playbackRate) || rates[rates.length - 1];
        changePlaybackRate(next);
      } else if (event.key === "<" || (event.shiftKey && event.key === ",")) {
        event.preventDefault();
        const rates = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
        const prev = [...rates].reverse().find((r) => r < playbackRate) || rates[0];
        changePlaybackRate(prev);
      } else if (
        event.key === "Tab" &&
        modalContainerRef.current &&
        !isMiniRef.current && !pipWindowRef.current
      ) {
        const focusable = Array.from(
          modalContainerRef.current.querySelectorAll<HTMLElement>(
            'button:not([disabled]), input:not([disabled]), select:not([disabled]), summary, iframe, [href], [tabindex]:not([tabindex="-1"])'
          )
        ).filter((element) => element.offsetParent !== null);
        if (focusable.length === 0) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    pipWindow?.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      pipWindow?.removeEventListener("keydown", handleKeyDown);
    };
  }, [handleExplicitClose, togglePlayPause, skipSeconds, toggleMute, handleToggleDocumentPiP, handleOpenVideoPiP, changePlaybackRate, playbackRate, closeDocumentPiP, toggleListening, restoreFullView, pipWindow, nativePiPSupported, playerReady]);

  useEffect(() => {
    if (isMini || isPiPActive) return;
    const previousBodyOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previousBodyOverflow;
    };
  }, [isMini, isPiPActive]);

  useEffect(() => {
    if (!video) return;
    const history = loadLS<Array<{ videoId: string; title: string; url: string; watchedAt: string; lastPos: number }>>(
      LS_YOUTUBE_HISTORY,
      []
    );
    const next = [
      { videoId: ytVideoId || video.id, title: video.title, url: video.url, watchedAt: new Date().toISOString(), lastPos: 0 },
      ...history.filter((item) => item.videoId !== (ytVideoId || video.id)),
    ].slice(0, 50);
    saveLS(LS_YOUTUBE_HISTORY, next);
  }, [video, ytVideoId]);

  // 영상 로딩 및 자막/메타데이터 분석
  useEffect(() => {
    if (!video) return;
    const controller = new AbortController();
    let active = true;
    let timedOut = false;
    const timeout = window.setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, 12_000);

    if (needsDetails) {
      fetch("/api/youtube/transcript-summary", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ videoId: ytVideoId || video.id, url: video.url }),
        signal: controller.signal,
      })
        .then((res) => (res.ok ? res.json() : null))
        .then((data) => {
          if (!active) return;
          if (data && data.success) {
            if (data.summary) setSummary(data.summary);
            if (Array.isArray(data.points)) setPoints(data.points);
            if (Array.isArray(data.chapters) && data.chapters.length > 0) {
              setChapters(data.chapters);
            }
          } else {
            setDetailsError("영상 자막을 가져오지 못해 등록된 정보만 표시합니다.");
          }
        })
        .catch(() => {
          if (active && timedOut) setDetailsError("영상 분석 시간이 초과되어 등록된 정보만 표시합니다.");
          else if (active && !controller.signal.aborted) setDetailsError("영상 정보를 가져오지 못해 등록된 정보만 표시합니다.");
        })
        .finally(() => {
          if (active) setLoadingDetails(false);
        });
    } else {
      window.clearTimeout(timeout);
    }

    return () => {
      active = false;
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, [video, ytVideoId, needsDetails]);

  const isAudioButtonCollapsed = isMini && audioOnly && isAudioCollapsed;
  const audioFocusTitle = video?.title?.trim() || "재생 중인 오디오";

  useEffect(() => {
    window.dispatchEvent(
      new CustomEvent("coffeetide:audio-player-collapsed-change", {
        detail: {
          instanceId: audioFocusInstanceId,
          collapsed: isAudioButtonCollapsed,
          title: audioFocusTitle,
          isPlaying: playerState === "playing",
        },
      })
    );
  }, [audioFocusInstanceId, audioFocusTitle, isAudioButtonCollapsed, playerState]);

  useEffect(
    () => () => {
      window.dispatchEvent(
        new CustomEvent("coffeetide:audio-player-collapsed-change", {
          detail: { instanceId: audioFocusInstanceId, collapsed: false },
        })
      );
    },
    [audioFocusInstanceId]
  );

  if (!video) return null;

  // AI 채팅 전송
  const handleSendChat = async (e: React.FormEvent) => {
    e.preventDefault();
    const text = chatInput.trim();
    if (!text || chatBusy) return;

    const newMsgs: ChatMessage[] = [...chatMessages, { role: "user", content: text }];
    setChatMessages(newMsgs);
    setChatInput("");
    setChatBusy(true);

    const controller = new AbortController();
    chatRequestRef.current?.abort();
    chatRequestRef.current = controller;
    const timeout = window.setTimeout(() => controller.abort(), 25_000);
    try {
      const res = await fetch("/api/ai/youtube-chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: video.url, messages: newMsgs }),
        signal: controller.signal,
      });
      const data = await res.json();
      if (data.reply) {
        setChatMessages([
          ...newMsgs,
          { role: "model", content: data.reply, timestamps: data.timestamps || [] },
        ]);
      } else {
        throw new Error(data.error || "답변을 가져오지 못했습니다.");
      }
    } catch (error) {
      if (!mountedRef.current) return;
      const message = error instanceof DOMException && error.name === "AbortError"
        ? "영상 질문 응답 시간이 초과되었습니다. 잠시 후 다시 시도해 주세요."
        : error instanceof Error && error.message
          ? error.message
          : "앗, 영상 질문을 처리하는 중 오류가 발생했습니다.";
      setChatMessages([
        ...newMsgs,
        { role: "model", content: message },
      ]);
    } finally {
      window.clearTimeout(timeout);
      if (chatRequestRef.current === controller) chatRequestRef.current = null;
      if (mountedRef.current) setChatBusy(false);
    }
  };

  const isCompact = isMini || isPiPActive;
  const isNonModalFloating = isCompact;

  if (!isClientMounted || typeof document === "undefined") {
    return null;
  }
  const fullscreenSupported = document.fullscreenEnabled && typeof document.documentElement.requestFullscreen === "function";

  return createPortal(
    <>
      <div
        className={isCompact ? styles.miniLayer : styles.modalBackdrop}
        onClick={isCompact ? undefined : handleExplicitClose}
      >
        <div
          ref={modalContainerRef}
          className={`${isCompact ? styles.miniContainer : styles.modalContent} ${
            isCompact && audioOnly ? styles.miniAudioContainer : ""
          } ${isAudioButtonCollapsed ? styles.miniAudioCollapsedContainer : ""}`}
          onClick={(event) => event.stopPropagation()}
          role={isAudioButtonCollapsed ? undefined : isNonModalFloating ? "region" : "dialog"}
          aria-modal={isAudioButtonCollapsed || isNonModalFloating ? undefined : true}
          aria-hidden={isAudioButtonCollapsed ? "true" : undefined}
          inert={isAudioButtonCollapsed}
          aria-labelledby={isAudioButtonCollapsed ? undefined : isCompact ? miniTitleId : titleId}
          tabIndex={isAudioButtonCollapsed ? undefined : -1}
        >
          <div className={isCompact ? styles.miniHeader : styles.modalHeader}>
            {isCompact ? (
              <>
                {audioOnly ? <UiIcon name="headphones" size={18} /> : <Image src="/icon-192.png" alt="" width={26} height={26} />}
                <div id={miniTitleId} className={styles.miniTitle} title={video.title}>
                  {video.title}
                  {audioOnly && <small>듣기 모드 · {playerState === "playing" ? "재생 중" : playerState === "buffering" ? "버퍼링 중" : playerState === "unknown" ? "연결 확인 중" : playerState === "ended" ? "재생 완료" : "일시정지"}</small>}
                </div>
              </>
            ) : (
              <div className={styles.modalTitle}>
                <UiIcon name="video" size={18} />
                <span id={titleId}>{video.title}</span>
              </div>
            )}

            <div className={styles.headerActions}>
              <a className={styles.headerActionBtn} href={youtubeWatchUrl(ytVideoId, elapsed)} target="_blank" rel="noopener noreferrer" aria-label="YouTube 원본 보기" data-tooltip="현재 위치의 YouTube 원본 보기" onClick={(event) => {
                event.currentTarget.href = youtubeWatchUrl(ytVideoId, currentTimeRef.current);
                pauseForOriginal();
              }}><span>YouTube</span><UiIcon name="external-link" size={14} /></a>
              {!audioOnly && !isPiPActive && (fullscreenSupported || isFullscreen) && (
                <button type="button" className={styles.headerActionBtn} onClick={() => void toggleFullscreen()} aria-label={isFullscreen ? "브라우저 전체화면 종료" : "브라우저 전체화면"} data-tooltip={isFullscreen ? "브라우저 전체화면 종료" : "브라우저 전체화면"}><UiIcon name="expand" size={16} /></button>
              )}

              {/* 닫기 */}
              <button
                type="button"
                className={styles.closeBtn}
                onClick={handleExplicitClose}
                aria-label="플레이어 닫기"
                data-tooltip="플레이어 닫기"
              >
                <UiIcon name="close" size={16} />
              </button>
            </div>
          </div>
          <div className={styles.modeToolbar} role="group" aria-label="플레이어 보기 모드">
            {!isPiPActive && (
              <>
                <button type="button" onClick={toggleListening} aria-label={audioOnly ? "영상 보기로 돌아가기" : "듣기 모드"}>
                  <UiIcon name={audioOnly ? "video" : "headphones"} size={16} />{audioOnly ? "영상 복귀" : "듣기"}
                </button>
                {audioOnly ? (
                  <button type="button" onClick={() => setIsAudioCollapsed(true)} aria-label="듣기 막대 숨기기"><UiIcon name="minimize" size={16} />막대 숨기기</button>
                ) : (
                  <button ref={viewButtonRef} type="button" onClick={isMini ? restoreFullView : showMiniView} aria-label={isMini ? "상세 보기" : "축소 보기"} title={isMini ? "영상과 함께 챕터, 요약, 질문 보기" : "작게 보기"}>
                    <UiIcon name={isMini ? "chapters" : "minimize"} size={16} />{isMini ? "상세 보기" : "작게"}
                  </button>
                )}
              </>
            )}
            {(nativePiPSupported || isPiPActive) && (
              <button type="button" onClick={() => void (audioOnly ? handleToggleDocumentPiP() : handleOpenVideoPiP())} aria-label={isPiPActive ? "PiP에서 돌아가기" : "PiP 보기"} title={isPiPActive ? "이 창으로 돌아가기" : "브라우저의 항상 위 PiP 창"}>
                <UiIcon name={isPiPActive ? "pip-restore" : "pip"} size={16} />{isPiPActive ? "이 창으로 복귀" : "PiP"}
              </button>
            )}
          </div>

          {showResumeNotice && initialSeekTime >= 3 && (
            <div className={styles.resumeNotice}>
              <div className={styles.resumeNoticeText}>
                <UiIcon name="timer" size={16} />
                <span>{formatSecondsToMinute(initialSeekTime)} 시점에서 복원됨</span>
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                <button
                  type="button"
                  className={styles.resumeBtn}
                  disabled={!playerReady}
                  onClick={() => {
                    seekTo(initialSeekTime);
                    setShowResumeNotice(false);
                  }}
                >
                  이어서 재생
                </button>
                <button
                  type="button"
                  className={styles.resumeDismissBtn}
                  onClick={() => setShowResumeNotice(false)}
                  aria-label="안내 닫기"
                >
                  ✕
                </button>
              </div>
            </div>
          )}

          <div className={isCompact ? styles.miniBody : styles.modalBody}>
            <div
              className={`${isCompact ? styles.miniVideoSection : styles.videoSection} ${
                audioOnly ? styles.audioModeActive : ""
              }`}
            >
              <div
                className={
                  audioOnly ? styles.audioOnlyIframeSlot : isCompact ? styles.miniIframeWrapper : styles.iframeWrapper
                }
                aria-hidden={audioOnly ? "true" : undefined}
                inert={audioOnly}
              >
                {isPiPActive && pipType === "video" ? (
                  <div className={styles.pipPlaceholder}>
                    <UiIcon name="pip" size={36} />
                    <div className={styles.pipPlaceholderTitle}>브라우저 PiP 창에서 {playerState === "playing" ? "재생 중" : "영상 확인 중"}</div>
                    <div className={styles.pipPlaceholderDesc}>
                      영상은 항상 위 창에 있습니다. 아래 조작 버튼을 그대로 사용할 수 있습니다.
                    </div>
                  </div>
                ) : (
                  <iframe
                    ref={iframeRef}
                    onLoad={(event) => listenToPlayer(event.currentTarget)}
                    src={youtubeEmbedUrl(ytVideoId, window.location.origin, mainPlayback)}
                    title={video.title}
                    referrerPolicy="strict-origin-when-cross-origin"
                    allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
                    allowFullScreen
                  />
                )}
              </div>

              <div className={styles.playerControlsStrip} role="group" aria-label="재생 조작">
                <button type="button" className={styles.ctrlBtn} onClick={togglePlayPause} disabled={!playerReady} aria-label={playerState === "playing" ? "일시정지" : "재생"} title="Space"><UiIcon name={playerState === "playing" ? "pause" : "play"} size={18} /><span>{playerState === "playing" ? "일시정지" : "재생"}</span></button>
                <button type="button" className={styles.ctrlBtn} onClick={() => skipSeconds(-10)} disabled={!playerReady} aria-label="10초 뒤로" title="J">−10초</button>
                <button type="button" className={styles.ctrlBtn} onClick={() => skipSeconds(10)} disabled={!playerReady} aria-label="10초 앞으로" title="L">+10초</button>
                <button type="button" className={styles.ctrlBtn} onClick={toggleMute} disabled={!playerReady} aria-label={isMuted ? "음소거 해제" : "음소거"} aria-pressed={isMuted} title="M"><UiIcon name={isMuted ? "volume-x" : "volume-2"} size={14} /></button>
                <select className={styles.speedSelect} aria-label="재생 속도" value={playbackRate} disabled={!playerReady} onChange={(e) => changePlaybackRate(Number(e.target.value))}>{[0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2].map((rate) => <option key={rate} value={rate}>{rate}×</option>)}</select>
                <output className={styles.elapsed} aria-label="재생 위치" aria-live="off" title={formatSecondsToMinute(elapsed)}>{String(Math.floor(elapsed / 60)).padStart(2, "0")}:{String(elapsed % 60).padStart(2, "0")}</output>
                {!isCompact && !isMobileViewport && <span className={styles.hotkeyHint}>Space 재생 · J/L 10초 · M 음소거{nativePiPSupported && " · P PiP"}</span>}
              </div>
              {playerError && <p className={styles.playerError} role="alert">{playerError}</p>}
              {process.env.NODE_ENV !== "production" && <details className={styles.debugPanel}><summary>재생 진단 · 개발 모드</summary><output aria-label="재생 진단">보기: {isPiPActive ? "OS PiP" : audioOnly ? "듣기" : isCompact ? "축소" : "전체"} · 기기: {isMobileViewport ? "모바일" : "PC"} · 상태: {playerState} · 위치: {elapsed}초 · 배속: {playbackRate} · OS PiP: {nativePiPSupported ? "지원" : "미지원"} · 전체화면: {isFullscreen ? "켜짐" : "꺼짐"}</output></details>}
              {!isCompact && !audioOnly && chapters.length > 0 && (
                <div className={styles.chapterSection}>
                  <div className={styles.sectionHeading}>
                    <UiIcon name="chapters" size={16} />
                    <span>주요 챕터 바로가기</span>
                  </div>
                  <div className={styles.chapterGrid}>
                    {chapters.map((ch, idx) => (
                      <button
                        key={idx}
                        type="button"
                        className={styles.chapterChip}
                        disabled={!playerReady}
                        onClick={() => seekTo(ch.seconds)}
                      >
                        <span className={styles.timeTag}>{ch.time}</span>
                        <span>{ch.label}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {!isCompact && !audioOnly && (
              <div className={styles.aiSection}>
                <div className={styles.summaryBox}>
                  <div className={styles.sectionHeading}>
                    <UiIcon name="assistant" size={16} />
                    <span>AI 핵심 3줄 브리핑</span>
                  </div>
                  {loadingDetails ? (
                    <div style={{ color: "var(--text-dim)", fontSize: "0.82rem" }}>
                      영상 자막과 목차를 읽고 요약 중입니다...
                    </div>
                  ) : (
                    <>
                      <div className={styles.summaryHeadline}>{summary || "요약 정보가 없습니다."}</div>
                      {points.length > 0 && (
                        <ul className={styles.pointList}>
                          {points.map((p, i) => (
                            <li key={i}>{p}</li>
                          ))}
                        </ul>
                      )}
                    </>
                  )}
                  {detailsError && <div className={styles.detailError}>{detailsError}</div>}
                </div>

                <div className={styles.chatContainer}>
                  <div className={styles.chatMessages}>
                    {chatMessages.map((msg, i) => (
                      <div
                        key={i}
                        className={msg.role === "user" ? styles.msgUser : styles.msgModel}
                      >
                        {msg.content}
                        {msg.timestamps && msg.timestamps.length > 0 && (
                          <div style={{ marginTop: 6, display: "flex", flexDirection: "column", gap: 4 }}>
                            {msg.timestamps.map((ts, tIdx) => (
                              <button
                                key={tIdx}
                                type="button"
                                className={styles.chapterChip}
                                disabled={!playerReady}
                                onClick={() => seekTo(ts.seconds)}
                                style={{ padding: "3px 6px", fontSize: "0.72rem" }}
                              >
                                <span className={styles.timeTag}>{ts.time}</span>
                                <span>{ts.label}</span>
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    ))}
                    {chatBusy && (
                      <div className={styles.msgModel} style={{ color: "var(--text-dim)" }}>
                        답변을 생각하는 중입니다...
                      </div>
                    )}
                  </div>

                  <form className={styles.chatInputForm} onSubmit={handleSendChat}>
                    <input
                      type="text"
                      className={styles.chatInput}
                      placeholder="영상 내용에 관해 질문하세요..."
                      value={chatInput}
                      onChange={(e) => setChatInput(e.target.value)}
                      disabled={chatBusy}
                      aria-label="영상 질문"
                    />
                    <button
                      type="submit"
                      className={styles.chatSendBtn}
                      disabled={chatBusy || !chatInput.trim()}
                      aria-label="전송"
                    >
                      ↑
                    </button>
                  </form>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
      {pipWindow && createPortal(
        pipType === "video" ? (
          <div className={styles.pipVideoContainer}>
            <div className={styles.pipVideoHeader}>
              <span title={video.title}>{video.title}</span>
              <a href={youtubeWatchUrl(ytVideoId, elapsed)} target="_blank" rel="noopener noreferrer" aria-label="YouTube 원본 보기" title="YouTube 원본 보기" onClick={pauseForOriginal}><UiIcon name="external-link" size={16} /></a>
              <button type="button" onClick={closeDocumentPiP} aria-label="CoffeeTide 화면으로 돌아가기" title="CoffeeTide 화면으로 돌아가기"><UiIcon name="pip-restore" size={16} /></button>
            </div>
            <iframe
              ref={pipIframeRef}
              src={youtubePiPUrl(ytVideoId, pipPlayback)}
              title={video.title}
              referrerPolicy="strict-origin-when-cross-origin"
              className={styles.pipIframe}
              allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
              allowFullScreen
            />
          </div>
        ) : (
          <div className={`${styles.audioModeCard} ${styles.pipAudioModeCard}`}>
            <div className={styles.audioModeLead} aria-hidden="true">
              <UiIcon name="headphones" size={14} />
            </div>
            <div className={styles.audioModeInfo} title={video.title}>
              <span className={styles.audioModeState}>
                {playerState === "playing" ? "재생 중" : "일시정지"} · 오디오 집중 모드
              </span>
              <span className={styles.audioTitle}>{video.title}</span>
            </div>
            <button
              type="button"
              className={styles.audioModeAction}
              onClick={togglePlayPause}
              aria-label={playerState === "playing" ? "오디오 일시정지" : "오디오 재생"}
              title={playerState === "playing" ? "일시정지" : "재생"}
            >
              <UiIcon name={playerState === "playing" ? "pause" : "play"} size={14} />
            </button>
            <button
              type="button"
              className={styles.audioModeAction}
              onClick={toggleMute}
              aria-label={isMuted ? "오디오 음소거 해제" : "오디오 음소거"}
              title={isMuted ? "음소거 해제" : "음소거"}
            >
              <UiIcon name={isMuted ? "volume-x" : "volume-2"} size={15} />
            </button>
            <button
              type="button"
              className={styles.audioModeAction}
              onClick={() => {
                pauseForOriginal();
                window.open(youtubeWatchUrl(ytVideoId, currentTimeRef.current), "_blank", "noopener,noreferrer");
              }}
              aria-label="YouTube 원본 보기"
              title="YouTube 원본 보기"
            ><UiIcon name="external-link" size={15} /></button>
            <button
              type="button"
              className={styles.audioModeAction}
              onClick={closeDocumentPiP}
              aria-label="CoffeeTide 화면으로 돌아가기"
              title="CoffeeTide 화면으로 돌아가기"
            >
              <UiIcon name="pip-restore" size={15} />
            </button>
            <button
              type="button"
              className={styles.audioModeAction}
              onClick={handleExplicitClose}
              aria-label="플레이어 닫기"
              title="플레이어 닫기"
            >
              <UiIcon name="close" size={15} />
            </button>
          </div>
        ),
        pipWindow.document.body
      )}
    </>,
    document.body
  );
}
