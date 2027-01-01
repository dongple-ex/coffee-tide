// coffeeTide 대시보드 — 정본 요구사항 반영:
// G1 manual/paste 1급 소스, G2 무연동 빈 화면 안내, G3 무연동 Copilot,
// G4 서버측 날짜/출처 근거, G6 MarkdownLite 렌더링, E1 aria-label,
// 팔로업 에스컬레이션·dismiss(D3 정리)·규칙 빌더(as-built §5), 폴링 visibility 일시정지(8-mobile §5).

"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import dynamic from "next/dynamic";
import { AiJobRecovery } from "./components/copilot/AiJobRecovery";
import { AiJobPendingError, requestAiJob } from "@/lib/ai/jobs/client";
import { askTerminalAi, buildTerminalAiPrompt, cancelTerminalAi, terminalAiConnected } from "@/lib/ai/desktopAi";
import { AiProviderNotice } from "./components/settings/TerminalAiSection";
import { AutomationRule, ProcessedData } from "@/lib/automation/rules";
import {
  BROWSER_ID_PREFIX,
  BrowserFolderInfo,
  BrowserFolderKind,
  captureBrowserObsidian,
  completeBrowserObsidianTask,
  pickBrowserFolder,
  removeBrowserFolder,
  requestBrowserPermissions,
  scanBrowserFolders,
  supportsFsAccess,
} from "@/lib/browser/localFolders";
import {
  triggerTaskNotifications,
} from "@/lib/push/browserNotification";
import {
  ConnectionState,
  MailsResponse,
  UnifiedCategory,
  UnifiedData,
} from "@/lib/types/unified";
import type { KnowledgeEvidence } from "@/lib/knowledge/contracts";
import { isCompletedToday, isWorkflowTask } from "@/lib/data/itemTypes";
import { getBaristaStory } from "@/lib/ai/baristaStory";
import { recordBaristaStoryCompletion } from "@/lib/ai/baristaStoryStorage";
import { ACTION_LABEL, ERROR_SOURCE_LABELS, FIELD_LABEL } from "@/lib/labels";
import { IMAP_MAIL_PROVIDER_IDS, IMAP_MAIL_PROVIDERS, ImapMailProviderId } from "@/lib/mail/imapMailProviders";
import {
  isWithinCollectWindow,
  normalizeViewWindow,
  ViewWindowSetting,
} from "@/lib/collectWindow";
import { buildMergedView, getWorkflowSection } from "@/lib/mergeView";
import {
  loadLS,
  saveLS,
  LS_APP_SHORTCUTS,
  LS_BROWSER_CAT,
  LS_COMMUTE_CONFIG,
  LS_COMMUTE_TIMETABLES,
  LS_DISMISSED,
  LS_FETCH_LIMIT,
  LS_FOLLOWUP,
  LS_HANDOFF_STATE,
  LS_COMPACT_MODE,
  LS_VIEW_WINDOW,
  LS_RULES,
  LS_SCRATCHPAD_BACKUP,
  LS_SCRATCHPAD_CONTENT,
  LS_SETTINGS_META,
  LS_SETTINGS_SYNCED,
  LS_SUB_TASKS,
  LS_THEME,
  LS_THREADS_CHANNELS,
  LS_WORK_NOTES,
  LS_YOUTUBE_BUNDLES,
  DEFAULT_COMMUTE_TIMETABLES,
  SCRATCHPAD_CHANGED_EVENT,
  THREADS_CHANNELS_CHANGED_EVENT,
  YOUTUBE_BUNDLES_CHANGED_EVENT,
} from "@/lib/localStore";
import { DEFAULT_YOUTUBE_BUNDLES } from "@/lib/youtube/presets";
import type { YouTubeBundle } from "@/lib/types/youtube";
import {
  applySyncedCopilotConfig,
  buildSettingsEnvelopesFromSnapshot,
  clampScratchpadContent,
  extractSettingsMetaFromEnvelopes,
  normalizeThreadsChannels,
  refreshSettingsMeta,
  stripCopilotDeviceFields,
  type SettingsMetaMap,
  type SyncedSettingsSnapshot,
  type UserSettingsEnvelopeMap,
} from "@/lib/sync/settingsMerge";
import { useModalA11y } from "./hooks/useModalA11y";
import { manualItemsStorageKey, useManualItems } from "./hooks/useManualItems";
import { useWeather } from "./hooks/useWeather";
import { usePushSubscription } from "./hooks/usePushSubscription";
import { HeaderControls, Theme } from "./components/HeaderControls";
import { UiIcon } from "./components/UiIcon";
import { QuickAddBar } from "./components/QuickAddBar";
import NewYearLoading from "./components/NewYearLoading";
import { TaskItemCard } from "./components/TaskItemCard";
import { CopilotComposer } from "./components/copilot/CopilotComposer";
import { CopilotConversation } from "./components/copilot/CopilotConversation";
import { CalendarDraftCard } from "./components/copilot/CalendarDraftCard";
import { CloudDraftReviewCard } from "./components/copilot/CloudDraftReviewCard";
import { CloudWriteApprovalCard } from "./components/copilot/CloudWriteApprovalCard";
import { buildQaPairs, CopilotMessage } from "@/lib/copilotPairs";
import { attachTurn, startBaristaTurn } from "./drive-memo/memory/personalizationClient";
import IcedAmericano from "./components/icedAmericano";
import { WelcomeCard } from "./components/WelcomeCard";
import { WeatherWidget } from "./components/WeatherWidget";
import {
  CHROME_CANARY_AI_ATTRIBUTION,
  buildChromeCanaryConversationPrompt,
  checkChromeCanaryAiStatus,
  prepareChromeCanaryAi,
  runChromeCanaryPrompt,
  type ChromeCanaryConversationTurn,
  type ChromeCanaryAiStatus,
} from "@/lib/ai/chromeCanaryAi";
import type { CustomWidgetConfig } from "./components/CustomNewsWidget";
import { ContextualRecStrip } from "./components/youtube/ContextualRecStrip";
import { useYouTubeSubscriptions } from "./components/youtube/useYouTubeSubscriptions";
import { useSignupSites } from "./components/signupSites/useSignupSites";
import { WidgetLibrary } from "./components/widgets/WidgetLibrary";
import { useWidgetReveal } from "./components/widgets/useWidgetReveal";
import {
  addAffectionExp,
  calculateLevelInfo,
  getAffectionState,
  reportServerAffectionInteraction,
  syncAffectionProfilesFromServer,
} from "@/lib/ai/affectionManager";
import type { ConversationTurnMode } from "@/lib/ai/conversation";
import {
  buildChromeCanaryCopilotSystemPrompt,
  shouldUseChromeCanaryAfterServer,
} from "@/lib/ai/copilotFallback";
import { executeTaskAction, appendTaskNote, type TaskMutationResult } from "@/lib/ai/taskActionExecution";
import { parseTaskActionIntent, type TaskActionAmbiguous } from "@/lib/ai/taskActions";

// 초기 화면에 렌더링되지 않는 모달·위젯 패널은 지연 로딩으로 초기 번들에서 제외
const SettingsModal = dynamic(() => import("./components/SettingsModal").then((m) => m.SettingsModal), { ssr: false });
const SyncConflictModal = dynamic(() => import("./components/SyncConflictModal").then((m) => m.SyncConflictModal), { ssr: false });
const AiCanvasPanel = dynamic(() => import("./components/canvas/AiCanvasPanel").then((m) => m.AiCanvasPanel), { ssr: false });
const CanvasWindowPortal = dynamic(() => import("./components/canvas/CanvasWindowPortal").then((m) => m.CanvasWindowPortal), { ssr: false });
const KnowledgeArchiveModal = dynamic(() => import("./components/archive/KnowledgeArchiveModal").then((m) => m.KnowledgeArchiveModal), { ssr: false });
const BaristaIdleCompanion = dynamic(() => import("./components/barista/BaristaIdleCompanion").then((m) => m.BaristaIdleCompanion), { ssr: false });
const DailyReflectionReportModal = dynamic(() => import("./components/companion/DailyReflectionReportModal").then((m) => m.DailyReflectionReportModal), { ssr: false });
const CommuteCard = dynamic(() => import("./components/CommuteCard").then((m) => m.CommuteCard), { ssr: false });
const TimerWidget = dynamic(() => import("./components/TimerWidget").then((m) => m.TimerWidget), { ssr: false });
const CalculatorWidget = dynamic(() => import("./components/CalculatorWidget").then((m) => m.CalculatorWidget), { ssr: false });
const ShortcutsWidget = dynamic(() => import("./components/ShortcutsWidget").then((m) => m.ShortcutsWidget), { ssr: false });
const FinanceWidget = dynamic(() => import("./components/FinanceWidget").then((m) => m.FinanceWidget), { ssr: false });
const CustomNewsWidget = dynamic(() => import("./components/CustomNewsWidget").then((m) => m.CustomNewsWidget), { ssr: false });
const YouTubeBundleWidget = dynamic(() => import("./components/youtube/YouTubeBundleWidget").then((m) => m.YouTubeBundleWidget), { ssr: false });
const SocialBundleWidget = dynamic(() => import("./components/social/SocialBundleWidget").then((m) => m.SocialBundleWidget), { ssr: false });
const SignupSitesWidget = dynamic(() => import("./components/signupSites/SignupSitesWidget").then((m) => m.SignupSitesWidget), { ssr: false });
const ThreadsBundleWidget = dynamic(() => import("./components/threads/ThreadsBundleWidget").then((m) => m.ThreadsBundleWidget), { ssr: false });
import type { CanvasDocument, CanvasDocType, CanvasExtractedTask } from "@/lib/canvas/types";
import { loadCanvasDocsFromLS, saveCanvasDocsToLS } from "@/lib/ai/canvasAi";
import { archiveCanvasDocument } from "@/lib/knowledge/archiveClient";
import type { KnowledgeArchiveDocument } from "@/lib/knowledge/archive";
import { generateId } from "@/lib/ids";
import { loadYouTubeContinuitySession, clearYouTubeContinuitySession, computeUserScope } from "@/lib/youtube/continuity";
import { isSubscriptionBundle } from "@/lib/youtube/subscriptionBundle";
import { saveSubscriptions, subscriptionStorageKey } from "@/lib/youtube/subscriptionStorage";
import type { CustomSitePreview } from "@/lib/news/types";
import { CommuteConfig, CommuteStop, CommuteTimetable } from "@/lib/types/commute";
import { AppShortcut } from "@/lib/types/appShortcut";
import type { FinanceApiResponse, FinanceSnapshot } from "@/lib/types/finance";
import {
  hasCrossedWorkspaceTabDragThreshold,
  isWorkspaceTab,
  type WorkspaceTab,
  WORKSPACE_TABS,
} from "@/lib/ui/workspaceTabs";
import { saveRawContent, getRawContent } from "@/lib/browser/rawStore";
import styles from "./page.module.css";

import { SubTask } from "@/lib/types/unified";
import { CopilotUserConfig, DEFAULT_COPILOT_CONFIG } from "@/lib/ai/harness";
import { createBrowserSupabaseClient } from "@/lib/supabase/client";
import { useCloudSync } from "./hooks/useCloudSync";
import { isDesktopMainManaged, restoreConnectedMain } from "@/lib/ui/desktopWindowControl";
import { useGlobalShortcuts } from "./hooks/useGlobalShortcuts";
import { usePersonaVoiceChat } from "./hooks/usePersonaVoiceChat";
import type { ExtractTasksResponse } from "@/lib/types/storage";
import type { CalendarEventDraft } from "@/lib/calendar/types";
import type { CloudDraftPayload } from "@/lib/cloudTools/drafts";
import {
  calendarWriteRequest,
  draftWriteRequest,
  type CloudWriteApproval,
  type CloudWriteRequest,
} from "@/lib/cloudTools/externalWrites";
import { GoogleIdentityButton } from "./components/auth/GoogleIdentityButton";

const LS_GUEST_INTRO_SEEN = "ct_guest_intro_seen";
const LS_RAW_ENABLED = "ct_raw_enabled";
const LS_DRIVE_BACKUP_ENABLED = "ct_drive_backup_enabled";
const LS_SPARK_ENABLED = "ct_spark_enabled";
const LS_CUSTOM_WIDGETS = "ct_custom_widgets";
const LS_COPILOT_CONFIG = "ct_copilot_config";
const LS_CANVAS_ENABLED = "ct_exp_canvas_enabled";
const LS_CONVERSATION_ENABLED = "ct_exp_natural_conversation_enabled";
const LS_DESKTOP_PIP_ENABLED = "ct_exp_desktop_pip_enabled";
const GOOGLE_IDENTITY_CLIENT_ID = process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID ?? "";

const POLL_MS = 30_000;
const TICK_MS = 60_000;
const subscribeHydration = () => () => {};
const getClientHydrated = () => true;
const getServerHydrated = () => false;

// 퇴근 핸드오프는 **UI 스냅샷 전용**이다. 업무 데이터의 정본은 ct_manual_items / ct_dismissed_ids이며,
// 여기에 복제하면 localStorage(약 5MB)를 이중으로 먹고 어느 쪽이 최신인지도 모호해진다.
export interface HandoffState {
  savedAt: string;
  pendingCount: number;
  todoSectionCollapsed: boolean;
  llmSectionCollapsed: boolean;
  restSectionCollapsed: boolean;
  welcomeCardCollapsed: boolean;
  compactMode?: boolean;
  copilotMessages: CopilotMessage[];
  /** 복원 안내 배너를 사용자가 확인했는지 — 스냅샷은 유지하되 배너만 1회로 제한 */
  acknowledged?: boolean;
}

const DEFAULT_APP_SHORTCUTS: AppShortcut[] = [
  {
    id: "preset-google-anti",
    keyword: "구글안티",
    target: "%LOCALAPPDATA%\\Programs\\Antigravity\\Antigravity.exe",
    enabled: true,
  },
  {
    id: "preset-kakaotalk",
    keyword: "카카오톡",
    target: "kakaotalk://",
    enabled: true,
  },
  {
    id: "preset-notion",
    keyword: "노션",
    target: "notion://",
    enabled: true,
  },
];

const DEFAULT_CUSTOM_WIDGETS: CustomWidgetConfig[] = [
  {
    id: "preset-yozm-it",
    name: "요즘IT",
    url: "https://yozm.wishket.com/",
    createdAt: "2026-08-21T00:00:00.000Z",
  },
];

export interface DynamicCafeContext {
  taskCount?: number;
  urgentCount?: number;
  type?: "loading" | "copilot" | "paste";
}

export function getDynamicCafeSteps(ctx: DynamicCafeContext): string[] {
  const { taskCount = 0, urgentCount = 0, type = "loading" } = ctx;
  const hours = new Date().getHours();

  // 1. 작업량이 폭발적으로 많은 경우 (할 일 8건 이상 또는 긴급 2건 이상)
  if (taskCount >= 8 || urgentCount >= 2) {
    if (type === "copilot") {
      return [
        "업무량과 긴급도를 확인하고 있습니다",
        "마감과 우선순위를 비교하고 있습니다",
        "오늘 가능한 실행 순서를 계산하고 있습니다",
        "관련 메모와 일정을 함께 확인하고 있습니다",
        "실행 가능한 브리핑을 정리했습니다",
      ];
    }
    if (type === "paste") {
      return [
        "붙여넣은 내용을 읽고 있습니다",
        "업무와 참고 내용을 구분하고 있습니다",
        "담당자와 기한을 확인하고 있습니다",
        "중복 항목을 정리하고 있습니다",
        "추출한 업무를 준비했습니다",
      ];
    }
    return [
      "오늘 업무를 불러오고 있습니다",
      "긴급 업무를 먼저 확인하고 있습니다",
      "연결된 소스를 병합하고 있습니다",
      "업무 상태를 최신으로 맞추고 있습니다",
      "오늘 업무를 준비했습니다",
    ];
  }

  // 2. 시간대별 & 대기 타입별 재미있고 유쾌한 카페 멘트
  if (hours >= 5 && hours < 12) {
    if (type === "copilot") {
      return [
        "아침 업무 흐름을 확인하고 있습니다",
        "오늘의 첫 우선순위를 찾고 있습니다",
        "일정과 남은 업무를 비교하고 있습니다",
        "집중할 순서를 정리하고 있습니다",
        "아침 브리핑을 준비했습니다",
      ];
    }
    return [
      "아침 업무를 불러오고 있습니다",
      "연결된 내용을 확인하고 있습니다",
      "업무 상태를 정리하고 있습니다",
      "오늘 화면을 준비했습니다",
    ];
  }

  if (hours >= 12 && hours < 18) {
    if (type === "copilot") {
      return [
        "오후 진행 상황을 확인하고 있습니다",
        "남은 시간과 업무량을 비교하고 있습니다",
        "미완료 업무의 위험도를 계산하고 있습니다",
        "실행 순서를 다시 정리하고 있습니다",
        "오후 브리핑을 준비했습니다",
      ];
    }
    return [
      "오후 업무를 불러오고 있습니다",
      "변경된 일정을 확인하고 있습니다",
      "남은 업무를 정리하고 있습니다",
      "업무 화면을 준비했습니다",
    ];
  }

  // 저녁/밤
  if (type === "copilot") {
    return [
      "오늘 완료한 업무를 확인하고 있습니다",
      "미완료 업무와 진행 메모를 모으고 있습니다",
      "내일 이어갈 항목을 구분하고 있습니다",
      "핸드오프 내용을 정리하고 있습니다",
      "마무리 브리핑을 준비했습니다",
    ];
  }

  return [
    "오늘 기록을 불러오고 있습니다",
    "완료 상태를 확인하고 있습니다",
    "내일 이어갈 내용을 정리하고 있습니다",
    "마무리 화면을 준비했습니다",
  ];
}


type Phase = "loading" | "landing" | "ready";

export default function Home() {
  const isHydrated = useSyncExternalStore(
    subscribeHydration,
    getClientHydrated,
    getServerHydrated
  );
  const [phase, setPhase] = useState<Phase>("loading");
  const [showGuestIntro, setShowGuestIntro] = useState(false);
  const [authUserEmail, setAuthUserEmail] = useState<string>();
  const [driveOwner, setDriveOwner] = useState<string>();
  const userScope = useMemo(() => computeUserScope(authUserEmail), [authUserEmail]);
  const terminalScopeRef = useRef(userScope);
  useEffect(() => {
    terminalScopeRef.current = userScope;
    return () => cancelTerminalAi();
  }, [userScope]);
  const manualStorageKey = useMemo(
    () => manualItemsStorageKey(userScope ?? "guest"),
    [userScope]
  );
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState<string>();
  const [integrationError, setIntegrationError] = useState<string | null>(null);

  const [toast, setToast] = useState("");
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showToast = useCallback((message: string) => {
    setToast(message);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(""), 3500);
  }, []);

  const {
    manualItems,
    setManualItems,
    registerManualTask,
    addManualItem,
    setLocalStatus: setLocalStatusHook,
    deleteLocal,
    classifyManualItem,
  } = useManualItems({ showToast, storageScope: userScope ?? "guest" });

  const {
    weatherEnabled,
    weatherCoords,
    weatherData,
    weatherBusy,
    setWeatherData,
    fetchWeatherData,
    enableWeatherLocation,
    disableWeatherLocation,
  } = useWeather({ showToast });

  const {
    pushSupported,
    pushEndpoint,
    pushBusy,
    notifPerm,
    briefTime,
    toggleNotification,
    testPush,
    saveBriefTime,
  } = usePushSubscription({ phase, userScope, showToast });

  const [serverMails, setServerMails] = useState<UnifiedData[]>([]);
  const [mailLoaded, setMailLoaded] = useState(false);
  const [connections, setConnections] = useState<ConnectionState | null>(null);
  const [connectingMail, setConnectingMail] = useState<ImapMailProviderId | null>(null);
  const [disconnectingMail, setDisconnectingMail] = useState<string | null>(null);
  const youtubeSubscriptionKey = connections?.google
    ? subscriptionStorageKey(userScope, connections.googleEmail)
    : undefined;
  const youtubeSync = useYouTubeSubscriptions(userScope, phase === "ready" ? youtubeSubscriptionKey : undefined, showToast);
  const signupSites = useSignupSites(userScope, connections, showToast);
  const [errors, setErrors] = useState<MailsResponse["errors"]>();
  const [aiError, setAiError] = useState(false);
  // 원칙 4(부분 실패 허용): 수집 API 실패·세션 만료는 화면을 막지 않고 배너로 안내
  const [fetchFailed, setFetchFailed] = useState(false);
  const [sessionExpired, setSessionExpired] = useState(false);
  // 빠른 위젯 도구함 한눈에 전체보기 토글 state
  const [rules, setRules] = useState<AutomationRule[]>(() =>
    loadLS<AutomationRule[]>(LS_RULES, [])
  );
  const [dismissed, setDismissed] = useState<string[]>(() => loadLS<string[]>(LS_DISMISSED, []));
  const {
    fetchUserData,
    syncUserData,
    syncStatus,
    provider: cloudProvider,
    lastSyncedAt,
    pendingCount: syncPendingCount,
    errorMessage: syncErrorMessage,
    conflicts: syncConflicts,
    retrySync,
    resolveConflict,
    dismissConflict,
  } = useCloudSync(userScope ?? "guest");
  const activeHydrationScope = userScope ?? "guest";
  const cloudHydratedScopeRef = useRef<string | null>(null);
  // 하이드레이션 요청의 단일 비행 보장 (StrictMode 이중 실행·리렌더 재발사 방지)
  const cloudHydrationStartedScopeRef = useRef<string | null>(null);
  const [followupHours, setFollowupHours] = useState(() => loadLS<number>(LS_FOLLOWUP, 24));
  const [viewWindow, setViewWindow] = useState<ViewWindowSetting>(() =>
    normalizeViewWindow(loadLS<unknown>(LS_VIEW_WINDOW, "auto"))
  );
  const [fetchLimit, setFetchLimit] = useState<number>(() => loadLS<number>(LS_FETCH_LIMIT, 20));
  const [visibleTodoCount, setVisibleTodoCount] = useState<number>(10);
  const [visibleRestCount, setVisibleRestCount] = useState<number>(10);
  const [nowTick, setNowTick] = useState(() => Date.now());

  // 🔍 오늘 업무 검색 및 필터 상태
  const [taskFilterQuery, setTaskFilterQuery] = useState("");
  const [taskFilterStatus, setTaskFilterStatus] = useState<"all" | "active" | "completed">("all");

  const [quickTitle, setQuickTitle] = useState("");
  const [showPaste, setShowPaste] = useState(false);
  const [pasteText, setPasteText] = useState("");
  const [pasteBusy, setPasteBusy] = useState(false);

  // 지난 퇴근(handoff) 스냅샷은 마운트 시 1회만 읽어 각 state의 lazy 초기값으로 쓴다.
  // effect에서 setState로 복원하면 cascading render가 발생한다(react-hooks/set-state-in-effect).
  const [handoffSnapshot] = useState<HandoffState | null>(() =>
    loadLS<HandoffState | null>(LS_HANDOFF_STATE, null)
  );

  const [copilotMessages, setCopilotMessages] = useState<CopilotMessage[]>(
    () => handoffSnapshot?.copilotMessages ?? []
  );
  const [copilotConfig, setCopilotConfig] = useState<CopilotUserConfig>(
    () => loadLS<CopilotUserConfig>(LS_COPILOT_CONFIG, DEFAULT_COPILOT_CONFIG)
  );
  const taskActionBusyRef = useRef(false);
  const pendingTaskActions = useRef(new Map<string, { scope: string | undefined; at: number; action: TaskActionAmbiguous }>());
  const [copilotInput, setCopilotInput] = useState("");
  const [copilotBusy, setCopilotBusy] = useState(false);
  const [copilotFocusTick, setCopilotFocusTick] = useState(0);
  const voiceChatActiveRef = useRef(false);
  const askCopilotRef = useRef<((preset?: string) => Promise<string | undefined>) | null>(null);

  const {
    isListening: isVoiceListening,
    isSpeaking: isVoiceSpeaking,
    interimText: voiceInterimText,
    startListening: startVoiceListening,
    stopListening: stopVoiceListening,
    speak: speakPersonaVoice,
    stopSpeaking: stopPersonaVoice,
  } = usePersonaVoiceChat({
    presetId: copilotConfig.presetId,
    onTranscriptComplete: (text) => {
      const trimmed = text.trim();
      if (trimmed) {
        voiceChatActiveRef.current = true;
        setCopilotInput(trimmed);
        if (askCopilotRef.current) {
          void askCopilotRef.current(trimmed);
        }
      }
    },
  });

  // 음성 인식 중 실시간 텍스트를 입력창에 동기화
  useEffect(() => {
    if (isVoiceListening && voiceInterimText) {
      setCopilotInput(voiceInterimText);
    }
  }, [isVoiceListening, voiceInterimText]);

  const handleToggleVoice = useCallback(() => {
    if (isVoiceSpeaking) {
      stopPersonaVoice();
      voiceChatActiveRef.current = false;
      return;
    }
    if (isVoiceListening) {
      stopVoiceListening();
      return;
    }
    voiceChatActiveRef.current = false;
    const started = startVoiceListening();
    if (!started) {
      showToast("마이크 권한을 확인해 주세요.");
    }
  }, [isVoiceSpeaking, isVoiceListening, stopPersonaVoice, stopVoiceListening, startVoiceListening, showToast]);
  const [calendarDraft, setCalendarDraft] = useState<CalendarEventDraft | null>(null);
  const [cloudToolDraft, setCloudToolDraft] = useState<CloudDraftPayload | null>(null);
  const [cloudWriteApproval, setCloudWriteApproval] = useState<CloudWriteApproval | null>(null);
  const [cloudWriteBusy, setCloudWriteBusy] = useState(false);
  const [calendarReconnectRequired, setCalendarReconnectRequired] = useState(false);
  const [sparkEnabled, setSparkEnabled] = useState<boolean>(() => loadLS<boolean>(LS_SPARK_ENABLED, false));
  const [canvasEnabled, setCanvasEnabled] = useState<boolean>(() => loadLS<boolean>(LS_CANVAS_ENABLED, true));
  const [conversationEnabled, setConversationEnabled] = useState<boolean>(
    () => loadLS<boolean>(LS_CONVERSATION_ENABLED, true)
  );
  const [desktopPipEnabled, setDesktopPipEnabled] = useState<boolean>(
    () => loadLS<boolean>(LS_DESKTOP_PIP_ENABLED, true)
  );
  const [conversationRuntimeActive, setConversationRuntimeActive] = useState<boolean | null>(null);
  const [sparkBriefing, setSparkBriefing] = useState<string | null>(null);
  const [sparkBriefingLoading, setSparkBriefingLoading] = useState(false);
  const [welcomeCardCollapsed, setWelcomeCardCollapsed] = useState(
    () => handoffSnapshot?.welcomeCardCollapsed ?? false
  );
  const [compactMode, setCompactMode] = useState<boolean>(() => {
    const stored = loadLS<boolean | null>(LS_COMPACT_MODE, null);
    if (stored !== null) return stored;
    if (handoffSnapshot?.compactMode !== undefined) return handoffSnapshot.compactMode;
    if (typeof window !== "undefined") {
      return window.innerWidth <= 768;
    }
    return false;
  });
  // 업무, AI, 휴식 도구를 항상 분리해 사용자가 현재 모드를 명확히 인지하게 한다.
  const isWorkspaceTabMode = true;
  const [activeCompactTab, setActiveCompactTab] = useState<WorkspaceTab>("todo");
  const activeCompactTabRef = useRef<WorkspaceTab>("todo");
  const [dragHoverWorkspaceTab, setDragHoverWorkspaceTab] = useState<WorkspaceTab | null>(null);
  const workspaceTabBarRef = useRef<HTMLElement>(null);
  const workspaceTabGestureRef = useRef<{
    pointerId: number | null;
    startX: number;
    startY: number;
    dragging: boolean;
    hoveredTab: WorkspaceTab | null;
  }>({ pointerId: null, startX: 0, startY: 0, dragging: false, hoveredTab: null });
  const suppressWorkspaceTabClickRef = useRef(false);
  const suppressWorkspaceTabClickTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [todoTabSignal, setTodoTabSignal] = useState(false);
  const [sparkTabSignal, setSparkTabSignal] = useState(false);
  const [widgetTabSignal, setWidgetTabSignal] = useState(false);
  const [collapsedAudioPlayers, setCollapsedAudioPlayers] = useState<
    { instanceId: string; title: string; isPlaying: boolean }[]
  >([]);
  const activeCollapsedAudioPlayer = collapsedAudioPlayers[collapsedAudioPlayers.length - 1];
  const todoTabSignalTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastSignaledSparkBriefing = useRef<string | null>(null);
  const [canaryStatus, setCanaryStatus] = useState<ChromeCanaryAiStatus | null>(null);
  const [canaryPreparing, setCanaryPreparing] = useState(false);

  useEffect(() => {
    void checkChromeCanaryAiStatus().then(setCanaryStatus);
  }, []);

  useEffect(() => {
    const handleCollapsedAudioPlayerChange = (event: Event) => {
      const detail = (
        event as CustomEvent<{
          instanceId?: string;
          collapsed?: boolean;
          title?: string;
          isPlaying?: boolean;
        }>
      ).detail;
      if (!detail?.instanceId) return;
      const instanceId = detail.instanceId;
      const title = detail.title?.trim() || "재생 중인 오디오";
      const isPlaying = detail.isPlaying === true;

      setCollapsedAudioPlayers((current) => {
        const withoutCurrent = current.filter((player) => player.instanceId !== instanceId);
        return detail.collapsed
          ? [...withoutCurrent, { instanceId, title, isPlaying }]
          : withoutCurrent;
      });
    };

    window.addEventListener("coffeetide:audio-player-collapsed-change", handleCollapsedAudioPlayerChange);
    return () =>
      window.removeEventListener("coffeetide:audio-player-collapsed-change", handleCollapsedAudioPlayerChange);
  }, []);

  const [expandedQaKeys, setExpandedQaKeys] = useState<Set<string>>(new Set());
  const [unreadQaKeys, setUnreadQaKeys] = useState<Set<string>>(new Set());

  // 🖌️ AI Canvas 상태
  const [isCanvasOpen, setIsCanvasOpen] = useState(false);
  // 캔버스를 별도 창으로 띄울지 여부. PC에서는 기본으로 별도 창을 쓰고,
  // 캔버스 헤더의 전환 버튼이나 팝업 차단에 따라 현재 창 안의 오버레이로 되돌린다.
  const [canvasPopout, setCanvasPopout] = useState(true);
  const [canvasDocs, setCanvasDocs] = useState<CanvasDocument[]>([]);
  const [activeCanvasDoc, setActiveCanvasDoc] = useState<CanvasDocument | null>(null);
  const [isArchiveOpen, setIsArchiveOpen] = useState(false);
  const [showReflectionModal, setShowReflectionModal] = useState(false);
  const [archiveBusy, setArchiveBusy] = useState(false);
  const [archiveRefreshToken, setArchiveRefreshToken] = useState(0);

  // 👑 Lv.5 소울메이트 전용 일일 회고 & 정시 퇴근 리포트 모달 수신 리스너
  useEffect(() => {
    const handleOpenReflection = () => {
      setShowReflectionModal(true);
    };
    window.addEventListener("coffeetide:open-reflection-report", handleOpenReflection);
    return () => {
      window.removeEventListener("coffeetide:open-reflection-report", handleOpenReflection);
    };
  }, []);
  const [driveBackupEnabled, setDriveBackupEnabled] = useState<boolean>(() =>
    loadLS<boolean>(LS_DRIVE_BACKUP_ENABLED, true)
  );

  // 로컬 스토리지에서 캔버스 문서 로딩
  useEffect(() => {
    const { docs, activeId } = loadCanvasDocsFromLS();
    if (docs.length > 0) {
      setCanvasDocs(docs);
      const matched = docs.find((d) => d.id === activeId) || docs[0];
      setActiveCanvasDoc(matched);
    }
  }, []);

  // 캔버스 문서 업데이트 및 로컬 저장
  const handleUpdateCanvasDoc = useCallback((updatedDoc: CanvasDocument) => {
    setActiveCanvasDoc(updatedDoc);
    setCanvasDocs((prev) => {
      const exists = prev.some((d) => d.id === updatedDoc.id);
      const next = exists
        ? prev.map((d) => (d.id === updatedDoc.id ? updatedDoc : d))
        : [updatedDoc, ...prev];
      saveCanvasDocsToLS(next, updatedDoc.id);
      return next;
    });
  }, []);

  const handleArchiveCanvasDoc = useCallback(async (document: CanvasDocument) => {
    if (archiveBusy) return;
    setArchiveBusy(true);
    try {
      const result = await archiveCanvasDocument(document, {
        saveToDrive: driveBackupEnabled,
        ownerScope: userScope ?? "guest",
      });
      const remaining = canvasDocs.filter((candidate) => candidate.id !== document.id);
      setCanvasDocs(remaining);
      setActiveCanvasDoc(remaining[0] ?? null);
      saveCanvasDocsToLS(remaining, remaining[0]?.id ?? null);
      setIsCanvasOpen(false);
      setArchiveRefreshToken((current) => current + 1);
      showToast(
        result.locations.drive
          ? "완료 문서 원문을 Google Drive에 보관하고 검색 인덱스를 동기화했습니다."
          : result.locations.cloud
          ? result.driveStatus === "not_connected"
            ? "검색 인덱스는 클라우드에 저장했습니다. Google Drive를 연결하면 다음 완료 문서부터 원문도 Drive에 보관합니다."
            : result.driveStatus === "auth_expired"
            ? "검색 인덱스는 저장했습니다. Drive 원문 보관을 다시 사용하려면 Google을 재연결해 주세요."
            : result.driveStatus === "failed"
            ? "검색 인덱스는 저장했지만 Drive 원문 보관은 실패했습니다. 잠시 후 다시 완료 처리해 주세요."
            : "완료 문서를 이 기기와 클라우드 아카이브에 저장했습니다."
          : "완료 문서를 이 기기의 아카이브에 저장했습니다. 클라우드 연결 전까지 이 기기에서 검색할 수 있습니다."
      );
    } catch (error) {
      showToast(error instanceof Error ? error.message : "문서를 아카이브하지 못했습니다.");
    } finally {
      setArchiveBusy(false);
    }
  }, [archiveBusy, canvasDocs, driveBackupEnabled, showToast, userScope]);

  const handleOpenArchivedDocument = useCallback((archive: KnowledgeArchiveDocument) => {
    const restored: CanvasDocument = {
      id: archive.sourceKind === "canvas" ? archive.sourceId : generateId("cdoc"),
      title: archive.title,
      type: archive.docType,
      content: archive.content,
      createdAt: archive.createdAt,
      updatedAt: new Date().toISOString(),
      history: [archive.content],
      historyIndex: 0,
    };
    const next = [restored, ...canvasDocs.filter((document) => document.id !== restored.id)];
    setCanvasDocs(next);
    setActiveCanvasDoc(restored);
    saveCanvasDocsToLS(next, restored.id);
    setIsArchiveOpen(false);
    setCanvasPopout(false);
    setIsCanvasOpen(true);
    showToast("아카이브 문서를 캔버스에서 다시 열었습니다.");
  }, [canvasDocs, showToast]);

  const handleOpenArchive = useCallback(() => {
    setCanvasPopout(false);
    setIsCanvasOpen(false);
    setIsArchiveOpen(true);
  }, []);

  const openWorkspaceTab = useCallback((tab: WorkspaceTab) => {
    activeCompactTabRef.current = tab;
    setActiveCompactTab(tab);
    if (tab === "todo") setTodoTabSignal(false);
    if (tab === "copilot") {
      setSparkTabSignal(false);
      setUnreadQaKeys(new Set());
    }
    if (tab === "widgets") setWidgetTabSignal(false);
  }, []);

  useEffect(() => {
    const openFromDesktop = () => {
      if (window.location.hash === "#copilot") openWorkspaceTab("copilot");
    };
    openFromDesktop();
    window.addEventListener("hashchange", openFromDesktop);
    return () => window.removeEventListener("hashchange", openFromDesktop);
  }, [openWorkspaceTab]);

  const handleTabKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLElement>) => {
      const currentIndex = WORKSPACE_TABS.indexOf(activeCompactTab);
      if (e.key === "ArrowRight") {
        e.preventDefault();
        const nextTab = WORKSPACE_TABS[(currentIndex + 1) % WORKSPACE_TABS.length];
        openWorkspaceTab(nextTab);
        document.getElementById(`tab-${nextTab}`)?.focus();
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        const previousTab = WORKSPACE_TABS[(currentIndex - 1 + WORKSPACE_TABS.length) % WORKSPACE_TABS.length];
        openWorkspaceTab(previousTab);
        document.getElementById(`tab-${previousTab}`)?.focus();
      } else if (e.key === "Home") {
        e.preventDefault();
        openWorkspaceTab("todo");
        document.getElementById("tab-todo")?.focus();
      } else if (e.key === "End") {
        e.preventDefault();
        openWorkspaceTab("widgets");
        document.getElementById("tab-widgets")?.focus();
      }
    },
    [activeCompactTab, openWorkspaceTab]
  );

  const findWorkspaceTabAtPoint = useCallback((clientX: number, clientY: number): WorkspaceTab | null => {
    if (typeof document === "undefined") return null;
    const tabButton = document.elementFromPoint(clientX, clientY)?.closest<HTMLElement>("[data-workspace-tab]");
    if (!tabButton || !workspaceTabBarRef.current?.contains(tabButton)) return null;
    const tab = tabButton.dataset.workspaceTab;
    return isWorkspaceTab(tab) ? tab : null;
  }, []);

  const resetWorkspaceTabGesture = useCallback(() => {
    workspaceTabGestureRef.current = {
      pointerId: null,
      startX: 0,
      startY: 0,
      dragging: false,
      hoveredTab: null,
    };
    setDragHoverWorkspaceTab(null);
  }, []);

  const handleWorkspaceTabPointerDown = useCallback((e: React.PointerEvent<HTMLElement>) => {
    if (!e.isPrimary || (e.pointerType === "mouse" && e.button !== 0)) return;
    workspaceTabGestureRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      dragging: false,
      hoveredTab: null,
    };
  }, []);

  const handleWorkspaceTabPointerMove = useCallback(
    (e: React.PointerEvent<HTMLElement>) => {
      const gesture = workspaceTabGestureRef.current;
      if (gesture.pointerId !== e.pointerId) return;

      if (
        !gesture.dragging &&
        !hasCrossedWorkspaceTabDragThreshold(gesture.startX, gesture.startY, e.clientX, e.clientY)
      ) {
        return;
      }

      if (!gesture.dragging) {
        gesture.dragging = true;
        try {
          e.currentTarget.setPointerCapture(e.pointerId);
        } catch {}
      }
      const hoveredTab = findWorkspaceTabAtPoint(e.clientX, e.clientY);
      if (hoveredTab !== gesture.hoveredTab) {
        gesture.hoveredTab = hoveredTab;
        setDragHoverWorkspaceTab(hoveredTab);
      }
      if (e.cancelable) e.preventDefault();
    },
    [findWorkspaceTabAtPoint]
  );

  const handleWorkspaceTabPointerUp = useCallback(
    (e: React.PointerEvent<HTMLElement>) => {
      const gesture = workspaceTabGestureRef.current;
      if (gesture.pointerId !== e.pointerId) return;

      if (gesture.dragging) {
        const hoveredTab = findWorkspaceTabAtPoint(e.clientX, e.clientY) ?? gesture.hoveredTab;
        if (hoveredTab) {
          suppressWorkspaceTabClickRef.current = true;
          if (suppressWorkspaceTabClickTimerRef.current) {
            clearTimeout(suppressWorkspaceTabClickTimerRef.current);
          }
          suppressWorkspaceTabClickTimerRef.current = setTimeout(() => {
            suppressWorkspaceTabClickRef.current = false;
          }, 0);
          openWorkspaceTab(hoveredTab);
        }
        if (e.cancelable) e.preventDefault();
      }

      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
      resetWorkspaceTabGesture();
    },
    [findWorkspaceTabAtPoint, openWorkspaceTab, resetWorkspaceTabGesture]
  );

  const handleWorkspaceTabClickCapture = useCallback((e: React.MouseEvent<HTMLElement>) => {
    if (!suppressWorkspaceTabClickRef.current) return;
    suppressWorkspaceTabClickRef.current = false;
    if (suppressWorkspaceTabClickTimerRef.current) {
      clearTimeout(suppressWorkspaceTabClickTimerRef.current);
      suppressWorkspaceTabClickTimerRef.current = null;
    }
    e.preventDefault();
    e.stopPropagation();
  }, []);

  useEffect(() => {
    return () => {
      if (suppressWorkspaceTabClickTimerRef.current) {
        clearTimeout(suppressWorkspaceTabClickTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!compactMode) return;

    let startX: number | null = null;
    let isDragging = false;

    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement;
      // 드래그 금지 영역 (버튼, 링크, 입력창)
      if (
        ["BUTTON", "INPUT", "TEXTAREA", "A", "SELECT"].includes(target.tagName) ||
        target.closest("button") ||
        target.closest("a")
      ) {
        return;
      }
      startX = e.clientX;
      isDragging = true;
    };

    const onPointerUp = (e: PointerEvent) => {
      if (startX === null || !isDragging) return;
      const diff = startX - e.clientX;

      if (Math.abs(diff) > 100) {
        // 사용자가 텍스트를 드래그(블록 지정)한 경우 스와이프 취소
        if (window.getSelection()?.toString().length) {
          startX = null;
          isDragging = false;
          return;
        }
        
        const currentIndex = WORKSPACE_TABS.indexOf(activeCompactTabRef.current);
        if (diff > 0 && currentIndex < WORKSPACE_TABS.length - 1) {
          openWorkspaceTab(WORKSPACE_TABS[currentIndex + 1]);
        } else if (diff < 0 && currentIndex > 0) {
          openWorkspaceTab(WORKSPACE_TABS[currentIndex - 1]);
        }
      }
      startX = null;
      isDragging = false;
    };

    const onPointerCancel = () => {
      startX = null;
      isDragging = false;
    };

    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerCancel);

    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerCancel);
    };
  }, [compactMode, openWorkspaceTab]);

  // Q&A 답변 도착 시 접혀있는 카드가 있으면 깜빡이는 알림(unreadQaKeys) 등록.
  // 쌍 묶기는 CopilotConversation과 반드시 같은 결과여야 해서 buildQaPairs를 공유한다.
  useEffect(() => {
    if (copilotMessages.length === 0) return;
    buildQaPairs(copilotMessages).forEach((pair) => {
      if (pair.aiText && !expandedQaKeys.has(pair.id)) {
        setUnreadQaKeys((prev) => {
          if (prev.has(pair.id)) return prev;
          const next = new Set(prev);
          next.add(pair.id);
          return next;
        });
      }
    });
  }, [copilotMessages, expandedQaKeys]);

  // Spark는 질문 없이도 최신 수신 리포트를 브리핑 맨 위에 노출한다.
  useEffect(() => {
    if (phase !== "ready" || !sparkEnabled) return;
    let cancelled = false;

    void (async () => {
      await Promise.resolve();
      if (!cancelled) setSparkBriefingLoading(true);
      try {
        const res = await fetch("/api/copilot?includeSpark=1");
        if (!res.ok) return;
        const data = (await res.json()) as { answer?: string | null; spark_autonomous?: boolean };
        const nextBriefing = data.spark_autonomous ? data.answer ?? null : null;
        if (!cancelled) {
          if (nextBriefing && lastSignaledSparkBriefing.current !== nextBriefing) {
            lastSignaledSparkBriefing.current = nextBriefing;
            if (activeCompactTabRef.current !== "copilot") setSparkTabSignal(true);
          }
          setSparkBriefing(nextBriefing);
        }
      } catch {
        if (!cancelled) setSparkBriefing(null);
      } finally {
        if (!cancelled) setSparkBriefingLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [phase, sparkEnabled]);

  /** 답변 펼침 토글 — 펼치면 미읽음 표시도 해제한다 */
  const toggleQaPair = useCallback((pairId: string) => {
    setExpandedQaKeys((prev) => {
      const next = new Set(prev);
      if (next.has(pairId)) next.delete(pairId);
      else next.add(pairId);
      return next;
    });
    setUnreadQaKeys((prev) => {
      if (!prev.has(pairId)) return prev;
      const next = new Set(prev);
      next.delete(pairId);
      return next;
    });
  }, []);
  const [todoSectionCollapsed, setTodoSectionCollapsed] = useState(
    () => handoffSnapshot?.todoSectionCollapsed ?? false
  );
  const [llmSectionCollapsed, setLlmSectionCollapsed] = useState(
    () => handoffSnapshot?.llmSectionCollapsed ?? false
  );
  const [restSectionCollapsed, setRestSectionCollapsed] = useState(
    () => handoffSnapshot?.restSectionCollapsed ?? false
  );
  // 복원 안내는 스냅샷당 1회만 — 확인을 누르면 acknowledged로 표시해 재출현을 막는다
  const [handoffRestoredInfo, setHandoffRestoredInfo] = useState<{
    savedAt: string;
    pendingCount: number;
  } | null>(() =>
    handoffSnapshot && !handoffSnapshot.acknowledged
      ? { savedAt: handoffSnapshot.savedAt, pendingCount: handoffSnapshot.pendingCount }
      : null
  );

  const acknowledgeHandoff = useCallback(() => {
    setHandoffRestoredInfo(null);
    const stored = loadLS<HandoffState | null>(LS_HANDOFF_STATE, null);
    if (stored) saveLS(LS_HANDOFF_STATE, { ...stored, acknowledged: true });
  }, []);

  const [saveToDrive, setSaveToDrive] = useState(false);
  const [uploadBusy, setUploadBusy] = useState(false);
  const [plusOpen, setPlusOpen] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const plusBtnRef = useRef<HTMLButtonElement>(null);
  const plusFirstItemRef = useRef<HTMLButtonElement>(null);
  const copilotBodyRef = useRef<HTMLDivElement>(null);

  const [ruleInput, setRuleInput] = useState("");
  const [ruleBusy, setRuleBusy] = useState(false);

  const [theme, setTheme] = useState<Theme>(() => loadLS<Theme>(LS_THEME, "notebook"));
  const [showConn, setShowConn] = useState<boolean | "mailbox">(false);

  useGlobalShortcuts({
    onTriggerBarista: useCallback(() => {
      if (isDesktopMainManaged()) { void restoreConnectedMain(); return; }
      if (desktopPipEnabled && window.documentPictureInPicture) {
        window.dispatchEvent(new Event("coffeetide:toggle-web-barista"));
        return;
      }
      openWorkspaceTab("copilot");
      setCopilotFocusTick((prev) => prev + 1);
    }, [desktopPipEnabled, openWorkspaceTab]),
    onQuoteText: useCallback((text: string) => {
      openWorkspaceTab("copilot");
      if (text) {
        setCopilotInput((prev) => (prev ? `${prev}\n> ${text}\n` : `> ${text}\n`));
      }
      setCopilotFocusTick((prev) => prev + 1);
    }, [openWorkspaceTab]),
    onEscape: useCallback(() => {
      if (showConn) setShowConn(false);
      if (plusOpen) setPlusOpen(false);
    }, [showConn, plusOpen]),
  });


  // 브라우저 로컬 폴더 (File System Access API) — 원격 배포에서도 폴더 연동
  const [fsaSupported, setFsaSupported] = useState(false);
  const [browserFolders, setBrowserFolders] = useState<BrowserFolderInfo[]>([]);
  const [browserItems, setBrowserItems] = useState<UnifiedData[]>([]);

  const [financeData, setFinanceData] = useState<FinanceSnapshot | null>(null);
  const [financeBusy, setFinanceBusy] = useState(false);
  const [financeLoaded, setFinanceLoaded] = useState(false);
  const [financeMeta, setFinanceMeta] = useState<{
    stale?: boolean;
    missing?: string[];
    warnings?: string[];
  }>({});

  const [commuteConfig, setCommuteConfig] = useState<CommuteConfig>(() =>
    loadLS<CommuteConfig>(LS_COMMUTE_CONFIG, {
      enabled: false,
      homeStation: "서울역",
      workStation: "수원역",
      transportType: "public",
    })
  );
  const [commuteTimetables, setCommuteTimetables] = useState<CommuteTimetable[]>(() =>
    loadLS<CommuteTimetable[]>(LS_COMMUTE_TIMETABLES, DEFAULT_COMMUTE_TIMETABLES)
  );
  const [activeWidget, setActiveWidget] = useState<string | null>(() => {
    const session = loadYouTubeContinuitySession();
    if (session) {
      if (session.activeWidget) return session.activeWidget;
      if (session.owner === "bundle") return "youtube";
    }
    return null;
  });
  const widgetBarRef = useRef<HTMLDivElement>(null);
  const revealWidget = useWidgetReveal(widgetBarRef, styles.widgetPanel, activeWidget, activeCompactTab === "widgets");

  // 모바일 앱 전환 연속성: 저장된 스크롤 복원 (userScope 연계 및 렌더 완료 후 안전하게 위치 복원)
  useEffect(() => {
    const session = loadYouTubeContinuitySession(userScope);
    if (!session) return;
    if (session.scrollY > 0) {
      const timer = window.setTimeout(() => {
        window.scrollTo({ top: session.scrollY, behavior: "auto" });
      }, 50);
      return () => window.clearTimeout(timer);
    }
  }, [userScope]);

  const [customWidgets, setCustomWidgets] = useState<CustomWidgetConfig[]>(() =>
    loadLS<CustomWidgetConfig[]>(LS_CUSTOM_WIDGETS, DEFAULT_CUSTOM_WIDGETS)
  );
  const [showAddCustomModal, setShowAddCustomModal] = useState(false);
  const [newWidgetName, setNewWidgetName] = useState("");
  const [newWidgetUrl, setNewWidgetUrl] = useState("");
  const [addChecking, setAddChecking] = useState(false);
  const [addFeedback, setAddFeedback] = useState<{
    kind: "ok" | "error";
    message: string;
    samples?: string[];
    /** 검증에 실패해도 사용자가 직접 등록을 강행할 수 있는 상태 */
    allowForce?: boolean;
  } | null>(null);

  const closeAddCustomModal = () => {
    setShowAddCustomModal(false);
    setNewWidgetName("");
    setNewWidgetUrl("");
    setAddFeedback(null);
    setAddChecking(false);
  };

  /** 프로토콜 보정 + 형식 검증. 실패 시 사유 문자열을 돌려준다. */
  const parseWidgetUrl = (raw: string): { url: URL } | { error: string } => {
    const trimmed = raw.trim();
    if (!trimmed) return { error: "사이트 주소를 입력해 주세요." };
    let url: URL;
    try {
      url = new URL(/^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`);
    } catch {
      return { error: "주소 형식이 올바르지 않습니다. 예) news.naver.com" };
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return { error: "http/https 주소만 등록할 수 있습니다." };
    }
    if (!url.hostname.includes(".")) {
      return { error: "도메인이 올바르지 않습니다. 예) www.example.com" };
    }
    return { url };
  };

  const pickWidgetIcon = (href: string): string => {
    const lower = href.toLowerCase();
    if (lower.includes("youtube.com") || lower.includes("youtu.be")) return "▶️";
    if (/(blog|tistory|velog|brunch|medium|substack|note)/.test(lower)) return "✍️";
    if (/(news|press|times|daily|economy|herald)/.test(lower)) return "📰";
    return "🌐";
  };

  const handleAddCustomWidget = async (force = false) => {
    const parsed = parseWidgetUrl(newWidgetUrl);
    if ("error" in parsed) {
      setAddFeedback({ kind: "error", message: parsed.error });
      return;
    }
    const target = parsed.url;

    // 같은 사이트를 두 번 등록해 칩이 중복되는 것을 막는다.
    const normalize = (u: string) =>
      u.trim().replace(/^https?:\/\//i, "").replace(/\/+$/, "").toLowerCase();
    const duplicate = customWidgets.find((w) => normalize(w.url) === normalize(target.href));
    if (duplicate) {
      setAddFeedback({
        kind: "error",
        message: `이미 등록된 사이트입니다 — [${duplicate.icon || "🌐"} ${duplicate.name}] 칩을 사용해 주세요.`,
      });
      return;
    }

    let resolvedName = newWidgetName.trim();
    let checkedCount = 0;

    // 등록 전에 실제로 최신 글을 읽을 수 있는지 확인한다 (동작 안 하는 칩 방지).
    if (!force) {
      setAddChecking(true);
      setAddFeedback(null);
      try {
        const res = await fetch("/api/news/custom/preview", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ url: target.href }),
        });
        const data = (await res.json()) as CustomSitePreview;

        if (!data.success) {
          setAddFeedback({
            kind: "error",
            message: data.hint ? `${data.reason} ${data.hint}` : data.reason || "최신 글을 찾지 못했습니다.",
            allowForce: true,
          });
          return;
        }

        checkedCount = data.count;
        if (!resolvedName) resolvedName = data.siteName;
      } catch {
        setAddFeedback({
          kind: "error",
          message: "연결 확인에 실패했습니다. 네트워크를 확인해 주세요.",
          allowForce: true,
        });
        return;
      } finally {
        setAddChecking(false);
      }
    }

    if (!resolvedName) {
      const host = target.hostname.replace(/^www\./, "");
      const head = host.split(".")[0];
      resolvedName = head.charAt(0).toUpperCase() + head.slice(1);
    }

    const newWidget: CustomWidgetConfig = {
      id: `custom-${Date.now()}`,
      name: resolvedName,
      url: target.href,
      icon: pickWidgetIcon(target.href),
      createdAt: new Date().toISOString(),
    };

    setCustomWidgets((prev) => {
      const next = [...prev, newWidget];
      saveLS(LS_CUSTOM_WIDGETS, next);
      return next;
    });

    closeAddCustomModal();
    revealWidget();
    setActiveWidget(newWidget.id);
    showToast(
      checkedCount > 0
        ? `[${newWidget.icon} ${resolvedName}] 위젯 추가 완료 — 최신 글 ${checkedCount}건을 확인했습니다!`
        : `[${newWidget.icon} ${resolvedName}] 위젯을 추가했습니다.`
    );
  };

  const handleDeleteCustomWidget = (id: string) => {
    setCustomWidgets((prev) => {
      const next = prev.filter((w) => w.id !== id);
      saveLS(LS_CUSTOM_WIDGETS, next);
      return next;
    });
    if (activeWidget === id) setActiveWidget(null);
    showToast("커스텀 위젯이 삭제되었습니다.");
  };

  const handleUpdateCustomWidgetName = (id: string, newName: string) => {
    setCustomWidgets((prev) => {
      const next = prev.map((w) => (w.id === id ? { ...w, name: newName } : w));
      saveLS(LS_CUSTOM_WIDGETS, next);
      return next;
    });
  };

  const [appShortcuts, setAppShortcuts] = useState<AppShortcut[]>(() =>
    loadLS<AppShortcut[]>(LS_APP_SHORTCUTS, DEFAULT_APP_SHORTCUTS)
  );

  const [workNotes, setWorkNotes] = useState<Record<string, string>>(() => loadLS(LS_WORK_NOTES, {}));
  const [subTasksMap, setSubTasksMap] = useState<Record<string, SubTask[]>>(() => loadLS(LS_SUB_TASKS, {}));
  const [openWorkNoteId, setOpenWorkNoteId] = useState<string | null>(null);

  const [openRawContentId, setOpenRawContentId] = useState<string | null>(null);
  const [loadedRawTexts, setLoadedRawTexts] = useState<Record<string, string>>({});

  const handleToggleRawContent = async (itemId: string, defaultRaw?: string) => {
    if (openRawContentId === itemId) {
      setOpenRawContentId(null);
      return;
    }
    setOpenRawContentId(itemId);
    if (!loadedRawTexts[itemId]) {
      if (defaultRaw) {
        setLoadedRawTexts((prev) => ({ ...prev, [itemId]: defaultRaw }));
      } else {
        const dbRaw = await getRawContent(itemId);
        if (dbRaw) {
          setLoadedRawTexts((prev) => ({ ...prev, [itemId]: dbRaw }));
        }
      }
    }
  };

  const [rawEnabled, setRawEnabled] = useState<boolean>(() => loadLS<boolean>(LS_RAW_ENABLED, true));

  const handleSaveWorkNote = (taskId: string, note: string) => {
    setWorkNotes((prev) => {
      const next = { ...prev, [taskId]: note };
      saveLS(LS_WORK_NOTES, next);
      return next;
    });
    setManualItems((previous) =>
      previous.map((item) => (item.id === taskId ? { ...item, workNote: note } : item))
    );
  };

  const handleAddSubTask = (taskId: string, title: string) => {
    const text = title.trim();
    if (!text) return;
    const newSub: SubTask = {
      id: `sub-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      title: text,
      completed: false,
    };
    setSubTasksMap((prev) => {
      const list = prev[taskId] || [];
      const next = { ...prev, [taskId]: [...list, newSub] };
      saveLS(LS_SUB_TASKS, next);
      return next;
    });
    setManualItems((previous) =>
      previous.map((item) =>
        item.id === taskId
          ? { ...item, subTasks: [...(item.subTasks || []), newSub] }
          : item
      )
    );
  };

  const handleToggleSubTask = (taskId: string, subId: string) => {
    setSubTasksMap((prev) => {
      const list = prev[taskId] || [];
      const nextList = list.map((s) => (s.id === subId ? { ...s, completed: !s.completed } : s));
      const next = { ...prev, [taskId]: nextList };
      saveLS(LS_SUB_TASKS, next);
      return next;
    });
    setManualItems((previous) =>
      previous.map((item) =>
        item.id === taskId
          ? {
              ...item,
              subTasks: (item.subTasks || []).map((subTask) =>
                subTask.id === subId ? { ...subTask, completed: !subTask.completed } : subTask
              ),
            }
          : item
      )
    );
  };

  const handleRemoveSubTask = (taskId: string, subId: string) => {
    setSubTasksMap((prev) => {
      const list = prev[taskId] || [];
      const nextList = list.filter((s) => s.id !== subId);
      const next = { ...prev, [taskId]: nextList };
      saveLS(LS_SUB_TASKS, next);
      return next;
    });
    setManualItems((previous) =>
      previous.map((item) =>
        item.id === taskId
          ? { ...item, subTasks: (item.subTasks || []).filter((subTask) => subTask.id !== subId) }
          : item
      )
    );
  };

  const [draft, setDraft] = useState<{ title: string; text: string; message: string } | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [busyIds, setBusyIds] = useState<Set<string>>(new Set());

  const handleCanaryStatusClick = useCallback(() => {
    if (canaryPreparing) {
      showToast(canaryStatus?.message || "온디바이스 AI 모델을 준비하고 있습니다.");
      return;
    }

    const startingMessage =
      canaryStatus?.status === "ready"
        ? "온디바이스 AI와 한국어 번역 상태를 다시 확인하고 있습니다."
        : canaryStatus?.status === "downloading"
        ? "온디바이스 AI 모델과 한국어 번역 언어팩 다운로드를 시작합니다."
        : canaryStatus?.message ||
          "Built-in AI가 비활성 상태입니다. chrome://flags/#prompt-api-for-gemini-nano 및 chrome://flags/#optimization-guide-on-device-model을 확인해 주세요.";
    showToast(startingMessage);
    setCanaryPreparing(true);

    // create()는 사용자 활성화가 남아 있는 클릭 핸들러 안에서 즉시 호출해야 다운로드를 시작할 수 있다.
    void prepareChromeCanaryAi((progress) => {
      const percent = Math.round(progress * 100);
      setCanaryStatus({
        supported: true,
        status: "downloading",
        message: `온디바이스 AI 모델 다운로드 중 ${percent}%`,
      });
    })
      .then((nextStatus) => {
        setCanaryStatus(nextStatus);
        if (nextStatus.status === "ready") {
          showToast("✨ Chrome Canary 온디바이스 AI 활성 (0ms 즉시 응답)");
        } else if (nextStatus.message !== startingMessage) {
          showToast(nextStatus.message);
        }
      })
      .finally(() => setCanaryPreparing(false));
  }, [canaryPreparing, canaryStatus, showToast]);

  const signalTodoCompletion = useCallback(() => {
    setTodoTabSignal(true);
    if (todoTabSignalTimer.current) clearTimeout(todoTabSignalTimer.current);
    todoTabSignalTimer.current = setTimeout(() => setTodoTabSignal(false), 4200);
  }, []);

  const notifyFromWidget = useCallback(
    (message: string) => {
      showToast(message);
      if (activeCompactTab !== "widgets") setWidgetTabSignal(true);
    },
    [activeCompactTab, showToast]
  );

  // 대화 답변이나 외부 액션에서 캔버스 열기
  const handleOpenInCanvas = useCallback(
    (content: string, title?: string, type: CanvasDocType = "doc") => {
      const newDoc: CanvasDocument = {
        id: generateId("cdoc"),
        title: title ? `[브리핑] ${title.slice(0, 24)}` : "AI 브리핑 문서",
        type,
        content,
        updatedAt: new Date().toISOString(),
        createdAt: new Date().toISOString(),
        sourceQuestion: title,
        history: [content],
        historyIndex: 0,
      };
      setActiveCanvasDoc(newDoc);
      setCanvasDocs((prev) => {
        const next = [newDoc, ...prev];
        saveCanvasDocsToLS(next, newDoc.id);
        return next;
      });
      setIsCanvasOpen(true);
      showToast("AI 캔버스 작업 공간을 열었습니다.");
    },
    [showToast]
  );

  // 상단 헤더 토글 버튼
  const handleToggleCanvas = useCallback(() => {
    if (!isCanvasOpen) {
      if (!activeCanvasDoc) {
        const defaultDoc: CanvasDocument = {
          id: generateId("cdoc"),
          title: "새 캔버스 문서",
          type: "doc",
          content: `# 새 캔버스 문서\n\nAI 바리스타와 함께 아이디어를 작성하거나, AI 빠른 다듬기(어조 변경/요약/표 변환/할 일 추출)를 실행해 보세요!`,
          updatedAt: new Date().toISOString(),
          createdAt: new Date().toISOString(),
          history: [],
          historyIndex: 0,
        };
        setActiveCanvasDoc(defaultDoc);
        setCanvasDocs([defaultDoc]);
        saveCanvasDocsToLS([defaultDoc], defaultDoc.id);
      }
      setIsCanvasOpen(true);
    } else {
      setIsCanvasOpen(false);
    }
  }, [activeCanvasDoc, isCanvasOpen]);

  // 캔버스에서 추출된 할 일들을 메인 '오늘의 행동 지침'에 추가
  const handleRegisterCanvasTasks = useCallback(
    (tasks: CanvasExtractedTask[]) => {
      const nowIso = new Date().toISOString();
      const newItems: UnifiedData[] = tasks.map((t) => ({
        id: generateId("ctask_item"),
        source: "manual",
        sourceApp: "AI 캔버스",
        title: t.title,
        content: `AI 캔버스 문서(${activeCanvasDoc?.title || "문서"})에서 추출된 실행 과제 (예상 ${t.estimatedMinutes || 30}분)`,
        url: "#",
        category: t.category,
        status: "pending",
        created_at: nowIso,
        author: {
          name: copilotConfig.baristaName || "AI 바리스타",
          email: "canvas@coffeetide.local",
        },
      }));

      setManualItems((prev) => [...newItems, ...prev]);
      showToast(`캔버스에서 추출된 할 일 ${newItems.length}건을 '오늘의 행동 지침'에 등록했습니다.`);
    },
    [activeCanvasDoc?.title, copilotConfig.baristaName, setManualItems, showToast]
  );

  useEffect(() => {
    return () => {
      if (todoTabSignalTimer.current) clearTimeout(todoTabSignalTimer.current);
    };
  }, []);

  const markBusy = (id: string, busy: boolean) =>
    setBusyIds((prev) => {
      const next = new Set(prev);
      if (busy) next.add(id);
      else next.delete(id);
      return next;
    });


  const fetchFinanceData = useCallback(async (force = false): Promise<boolean> => {
    setFinanceBusy(true);
    try {
      const res = await fetch(`/api/finance${force ? "?refresh=1" : ""}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as FinanceApiResponse;
      setFinanceData(data.finance);
      setFinanceMeta({
        stale: data.stale,
        missing: data.missing,
        warnings: data.warnings,
      });
      return data.success;
    } catch (err) {
      console.warn("[coffeeTide] Finance fetch failed:", err);
      setFinanceMeta({ warnings: ["환율·금리 정보를 불러오지 못했습니다. 잠시 후 다시 시도해 주세요."] });
      return false;
    } finally {
      setFinanceLoaded(true);
      setFinanceBusy(false);
    }
  }, []);

  const toggleFinanceWidget = useCallback(() => {
    const willOpen = activeWidget !== "finance";
    setActiveWidget(willOpen ? "finance" : null);
    if (willOpen && !financeLoaded && !financeBusy) void fetchFinanceData();
  }, [activeWidget, financeBusy, financeLoaded, fetchFinanceData]);

  const handleSelectWidget = useCallback((widgetId: string) => {
    if (widgetId !== "add-custom" && widgetId !== activeWidget) {
      revealWidget();
    }
    if (widgetId === "finance") {
      toggleFinanceWidget();
    } else if (widgetId === "add-custom") {
      setShowAddCustomModal(true);
    } else {
      setActiveWidget((prev) => (prev === widgetId ? null : widgetId));
    }
  }, [activeWidget, revealWidget, toggleFinanceWidget]);


  // 지도 앱 딥링크(카카오 kakaomap://route, 네이버 nmap://route/*)는 좌표가 필수다.
  // 별도 지오코딩 키 없이 좌표를 확보하는 가장 확실한 방법 — 그 자리에서 현재 위치를 찍어 저장한다.
  const captureCommuteCoords = useCallback(
    (which: "home" | "work") => {
      if (typeof window === "undefined" || !("geolocation" in navigator)) {
        showToast("이 브라우저는 위치 정보를 지원하지 않아요.");
        return;
      }
      navigator.geolocation.getCurrentPosition(
        (position) => {
          const coords = {
            lat: Number(position.coords.latitude.toFixed(5)),
            lng: Number(position.coords.longitude.toFixed(5)),
          };
          const label = which === "home" ? "집" : "회사";
          setCommuteConfig((prev) => {
            const next: CommuteConfig =
              which === "home" ? { ...prev, homeCoords: coords } : { ...prev, workCoords: coords };
            saveLS(LS_COMMUTE_CONFIG, next);
            return next;
          });
          showToast(`현재 위치를 '${label}'로 저장했어요. 가까운 정류소를 찾는 중…`);

          // 좌표는 여기서 한 번만 서버로 보내 정류소 코드로 바꾼다.
          // 이후 출퇴근 카드 폴링에는 코드만 오간다(K2·K12).
          void (async () => {
            try {
              const res = await fetch(`/api/commute/stops?lat=${coords.lat}&lng=${coords.lng}`);
              const data = (await res.json()) as {
                success?: boolean;
                stops?: CommuteStop[];
                reason?: string;
              };
              const nearest = data.success ? data.stops?.[0] : undefined;
              if (!nearest) {
                showToast(
                  `'${label}' 위치는 저장했어요. 다만 가까운 정류소는 못 찾았어요${data.reason ? ` (${data.reason})` : ""} — 지도 앱 길찾기는 정상 동작합니다.`
                );
                return;
              }
              setCommuteConfig((prev) => {
                const next: CommuteConfig =
                  which === "home" ? { ...prev, homeStop: nearest } : { ...prev, workStop: nearest };
                saveLS(LS_COMMUTE_CONFIG, next);
                return next;
              });
              showToast(
                `'${label}' 근처 정류소 '${nearest.name}'${nearest.distanceM !== undefined ? ` (약 ${nearest.distanceM}m)` : ""}를 등록했어요.`
              );
            } catch {
              showToast(`'${label}' 위치는 저장했어요. 정류소 조회는 잠시 후 다시 시도해 주세요.`);
            }
          })();
        },
        (error) => showToast(`위치 권한 오류: ${error.message}`),
        { timeout: 10000 }
      );
    },
    [showToast]
  );


  // ── 서버 동기화 ──────────────────────────────
  const mailRequestIdRef = useRef(0);
  const mailChangeRef = useRef(0);
  const mailDisconnectRef = useRef(false);
  const lastDiagnosedMailRequestRef = useRef(0);
  const mailLimitRef = useRef(fetchLimit);
  const pendingMailRef = useRef<{
    limit: number;
    generation: number;
    controller: AbortController;
    result: Promise<MailsResponse | null>;
  } | null>(null);

  const stopMailSync = useCallback(() => {
    mailRequestIdRef.current++;
    pendingMailRef.current?.controller.abort();
    pendingMailRef.current = null;
  }, []);

  const collectMails = useCallback(async (silent: boolean, limit: number, signal: AbortSignal): Promise<MailsResponse | null> => {
    const requestId = ++mailRequestIdRef.current;
    try {
      const res = await fetch(`/api/mails?limit=${limit}`, { signal });
      if (requestId !== mailRequestIdRef.current) {
        return null;
      }
      if (res.status === 401) {
        // 사용 중(silent 폴링) 세션 만료는 화면을 유지한 채 배너로 안내 — 작성 중인 내용을 지키기 위함
        if (silent) {
          setSessionExpired(true);
          setPhase((phase) => phase === "loading" ? "landing" : phase);
        } else {
          setPhase("landing");
        }
        return null;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as MailsResponse;
      if (requestId !== mailRequestIdRef.current) {
        return null;
      }
      setServerMails(data.mails);
      setMailLoaded(true);
      if (requestId > lastDiagnosedMailRequestRef.current) {
        setConnections(data.connections);
        setErrors(data.errors);
      } else if (data.connections?.mock) {
        setConnections((previous) => ({ ...(previous ?? data.connections), mock: true }));
      }
      setAiError(Boolean(data.ai_error));
      setSessionExpired(false);
      setFetchFailed(false);

      // D3: dismissed 배열을 현재 존재하는 외부 id로만 정리 (로컬 항목은 dismiss 대상이 아님,
      // 브라우저 폴더 항목(bfs-)은 scanBrowser에서 별도 정리)
      const validIds = new Set(data.mails.map((m) => m.id));
      setDismissed((prev) => {
        const next = prev.filter((id) => validIds.has(id) || id.startsWith(BROWSER_ID_PREFIX) || /^(naver|kakao)-\d+-\d+$/.test(id));
        if (next.length === prev.length) {
          return prev;
        }
        saveLS(LS_DISMISSED, next);
        return next;
      });
      return data;
    } catch {
      if (requestId !== mailRequestIdRef.current) {
        return null;
      }
      // 원칙 4(부분 실패 허용): 수집 API가 죽어도 무연동 기능(직접 추가·붙여넣기·바리스타)은 막지 않는다.
      // 401은 위에서 처리 — 여기 오는 실패는 네트워크/서버 오류이므로 대시보드로 진입시키고 배너로 알린다.
      setFetchFailed(true);
      setPhase((p) => (p === "loading" ? "ready" : p));
      return null;
    }
  }, []);

  const fetchMails = useCallback((silent = false, limit = mailLimitRef.current) => {
    const pending = pendingMailRef.current;
    const generation = mailChangeRef.current;
    if (silent && pending && pending.limit === limit && pending.generation === generation) {
      return pending.result;
    }
    pending?.controller.abort();
    const controller = new AbortController();
    const result = collectMails(silent, limit, controller.signal).finally(() => {
      if (pendingMailRef.current?.controller === controller) {
        pendingMailRef.current = null;
      }
    });
    pendingMailRef.current = { limit, generation, controller, result };
    return result;
  }, [collectMails]);

  const enterDashboard = useCallback(() => {
    stopMailSync();
    mailChangeRef.current++;
    setServerMails([]);
    setMailLoaded(false);
    setConnections(null);
    setErrors(undefined);
    setSessionExpired(false);
    setFetchFailed(false);
    setAiError(false);
    setPhase("ready");
    void fetchMails(true);
  }, [fetchMails, stopMailSync]);

  useEffect(() => {
    let active = true;
    let owner: string | null | undefined;
    const startup = new AbortController();
    const start = async (signedIn: boolean) => {
      if (!active || startup.signal.aborted) {
        return;
      }
      try {
        const response = await fetch("/api/auth/bootstrap", {
          method: signedIn ? "POST" : "GET",
          cache: "no-store",
          signal: startup.signal,
        });
        if (!active || startup.signal.aborted) {
          return;
        }
        const guest = response.status === 401 || (response.ok && response.headers.get("X-CoffeeTide-Guest") === "1");
        if (!signedIn && guest && !loadLS(LS_GUEST_INTRO_SEEN, false)) {
          setShowGuestIntro(true);
        }
        if (response.ok) {
          enterDashboard();
          return;
        }
        owner = undefined;
        if (response.status !== 401) {
          setAuthError("로그인 상태를 확인하지 못했습니다. 잠시 후 다시 시도해 주세요.");
        }
      } catch {
        if (!active || startup.signal.aborted) {
          return;
        }
        owner = undefined;
        setAuthError("서버에 연결하지 못했습니다. 네트워크를 확인한 후 다시 시도해 주세요.");
      }
      setPhase("landing");
    };
    try {
      const supabase = createBrowserSupabaseClient();
      void supabase.auth.getUser().then(({ data }) => {
        if (!active || startup.signal.aborted) {
          return;
        }
        if (owner !== undefined && owner !== (data.user?.id ?? null)) {
          startup.abort();
          setPhase("landing");
          return;
        }
        owner = data.user?.id ?? null;
        setAuthUserEmail(data.user?.email);
        void start(Boolean(data.user));
        const searchParams = new URLSearchParams(window.location.search);
        const authErrorCode = searchParams.get("authError");
        if (authErrorCode) {
          setAuthError("Google 로그인 처리에 실패했습니다. 잠시 후 다시 시도해 주세요.");
        }
        const errorParam = searchParams.get("error");
        if (errorParam) {
          let errorMsg = "";
          if (errorParam === "google_token") {
            errorMsg = "Google 연동 중 오류가 발생했습니다 (토큰 발급 실패). Google Cloud 설정 또는 권한을 확인해 주세요.";
          } else if (errorParam === "google_auth") {
            errorMsg = "Google 연동 보안 확인(OAuth State)에 실패했습니다. 다시 시도해 주세요.";
          } else if (errorParam === "outlook_token") {
            errorMsg = "Outlook 연동 중 오류가 발생했습니다 (토큰 발급 실패).";
          } else if (errorParam === "outlook_auth") {
            errorMsg = "Outlook 연동 보안 확인(OAuth State)에 실패했습니다. 다시 시도해 주세요.";
          } else if (errorParam === "outlook_denied") {
            errorMsg = "Microsoft 계정의 권한 동의가 취소되어 Outlook을 연동하지 않았습니다.";
          } else if (errorParam === "outlook_provider") {
            errorMsg = "Microsoft 로그인 단계에서 오류가 발생해 Outlook을 연동하지 못했습니다. 잠시 후 다시 시도해 주세요.";
          } else if (errorParam === "outlook_not_configured") {
            errorMsg = "Outlook 연동이 아직 이 서버에 설정되지 않았습니다. 서버 관리자가 Microsoft 앱 등록 정보를 설정한 뒤에 사용할 수 있습니다.";
          } else {
            errorMsg = `외부 서비스 연동에 실패했습니다 (${errorParam}).`;
          }
          setIntegrationError(errorMsg);
          setAuthError(errorMsg);
          try {
            window.history.replaceState({}, document.title, window.location.pathname);
          } catch {
            // URL 교체 실패 무시
          }
        }
      }, () => start(false));
      const { data: listener } = supabase.auth.onAuthStateChange((event, session) => {
        if (!active || event === "INITIAL_SESSION") {
          return;
        }
        const nextOwner = session?.user.id;
        if (event === "SIGNED_OUT" || (owner !== undefined && nextOwner !== owner)) {
          startup.abort();
          stopMailSync();
          mailChangeRef.current++;
          setMailLoaded(false);
          setServerMails([]);
          setConnections(null);
          setErrors(undefined);
          setShowConn(false);
          setAuthBusy(false);
          setPhase("landing");
        }
        owner = nextOwner;
        setAuthUserEmail(session?.user.email);
      });

      return () => {
        active = false;
        startup.abort();
        stopMailSync();
        listener.subscription.unsubscribe();
      };
    } catch {
      queueMicrotask(() => {
        if (active) {
          setAuthError("Supabase 인증 환경변수가 설정되지 않았습니다.");
          void start(false);
        }
      });
      return () => {
        active = false;
        startup.abort();
        stopMailSync();
      };
    }
  }, [enterDashboard, stopMailSync]);

  const finishGoogleIdSignIn = useCallback(async (email: string) => {
    const generation = mailChangeRef.current;
    const bootstrap = await fetch("/api/auth/bootstrap", { method: "POST" });
    if (generation !== mailChangeRef.current) {
      return;
    }
    if (!bootstrap.ok) {
      const detail = (await bootstrap.json().catch(() => ({}))) as { error?: string };
      throw new Error(detail.error ?? "CoffeeTide 로그인 세션을 만들지 못했습니다.");
    }
    setAuthUserEmail(email);
    enterDashboard();
    setAuthBusy(false);
  }, [enterDashboard]);

  // ── 브라우저 폴더 스캔 — 서버 /api/mails 파이프라인(수집→AI 분류→C1 캐시) 미러 ──
  const scanBrowser = useCallback(async () => {
    if (!supportsFsAccess()) return;
    const { items: scanned, complete, folders } = await scanBrowserFolders();
    // 서버 수집과 동일한 시간 윈도우 적용 (collectWindow.ts 단일 기준)
    const items = scanned.filter((i) => isWithinCollectWindow(i.created_at));
    setBrowserFolders(folders);

    // 분류 캐시 적용 (llm 항목은 reference 고정이라 캐시 불필요)
    const cache = loadLS<Record<string, { category?: UnifiedCategory; actionDirective?: string }>>(
      LS_BROWSER_CAT,
      {}
    );
    const withCat = items.map((i) =>
      i.category || !cache[i.id] ? i : { ...i, ...cache[i.id] }
    );
    setBrowserItems(withCat);

    // D3: 완전 스캔일 때만 사라진 브라우저 항목의 dismiss 정리
    if (complete) {
      const ids = new Set(items.map((i) => i.id));
      setDismissed((prev) => {
        const next = prev.filter((id) => !id.startsWith(BROWSER_ID_PREFIX) || ids.has(id));
        if (next.length === prev.length) {
          return prev;
        }
        saveLS(LS_DISMISSED, next);
        return next;
      });
    }

    // 캐시에 없는 신규 항목만 AI 분류 (실패 시 다음 폴링에서 재시도)
    const fresh = withCat.filter((i) => !i.category).slice(0, 20);
    if (fresh.length === 0) return;
    try {
      const res = await fetch("/api/tasks/classify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ items: fresh }),
      });
      if (!res.ok) return;
      const { items: classified } = (await res.json()) as { items: UnifiedData[] };
      const nextCache: typeof cache = complete ? {} : { ...cache };
      if (complete) {
        for (const i of withCat) if (cache[i.id]) nextCache[i.id] = cache[i.id]; // 현재 항목으로 프루닝
      }
      for (const c of classified) {
        nextCache[c.id] = { category: c.category, actionDirective: c.actionDirective };
      }
      saveLS(LS_BROWSER_CAT, nextCache);
      setBrowserItems((prev) =>
        prev.map((i) => (!i.category && nextCache[i.id] ? { ...i, ...nextCache[i.id] } : i))
      );
    } catch {
      // 분류 실패해도 항목은 유지 (부분 실패 허용)
    }
  }, []);

  // 하이드레이션 응답 적용 시점에 최신 로컬 상태를 읽기 위한 스냅숏 — 이펙트를 상태에
  // 의존시키지 않으므로, 하이드레이션 진행 중 상태가 바뀌어도 요청이 재발사되지 않는다.
  const [stage2Revision, setStage2Revision] = useState(0);
  const pendingCompletedAffectionRef = useRef<Map<string, string>>(new Map());

  useEffect(() => {
    const onTaskCompletedSynced = (event: Event) => {
      const receipts = (
        event as CustomEvent<{ receipts?: Array<{ itemId: string; mutationId: string }> }>
      ).detail?.receipts;
      if (!Array.isArray(receipts)) return;
      for (const { itemId, mutationId } of receipts) {
        const personaId = pendingCompletedAffectionRef.current.get(itemId);
        if (!personaId) continue;
        pendingCompletedAffectionRef.current.delete(itemId);
        void reportServerAffectionInteraction({
          personaId,
          interactionType: "task_completed",
          sourceItemId: itemId,
          receiptId: mutationId,
        });
      }
    };
    window.addEventListener("coffeetide:task-completed-synced", onTaskCompletedSynced);
    return () =>
      window.removeEventListener("coffeetide:task-completed-synced", onTaskCompletedSynced);
  }, []);

  useEffect(() => {
    const onLocalStage2Change = (event: Event) => {
      const detail = (event as CustomEvent<{ source?: string }>).detail;
      if (detail?.source === "cloud") return;
      setStage2Revision((prev) => prev + 1);
    };
    window.addEventListener(YOUTUBE_BUNDLES_CHANGED_EVENT, onLocalStage2Change);
    window.addEventListener(THREADS_CHANNELS_CHANGED_EVENT, onLocalStage2Change);
    window.addEventListener(SCRATCHPAD_CHANGED_EVENT, onLocalStage2Change);
    return () => {
      window.removeEventListener(YOUTUBE_BUNDLES_CHANGED_EVENT, onLocalStage2Change);
      window.removeEventListener(THREADS_CHANNELS_CHANGED_EVENT, onLocalStage2Change);
      window.removeEventListener(SCRATCHPAD_CHANGED_EVENT, onLocalStage2Change);
    };
  }, []);

  const readStage2LocalValues = useCallback(() => {
    const youtubeBundles = loadLS<YouTubeBundle[]>(LS_YOUTUBE_BUNDLES, DEFAULT_YOUTUBE_BUNDLES)
      .filter((bundle) => !isSubscriptionBundle(bundle));
    const savedThreads = loadLS<string[] | null>(LS_THREADS_CHANNELS, null);
    const threadsChannels =
      savedThreads !== null ? normalizeThreadsChannels(savedThreads) : ["zuck", "openai"];
    let rawScratchpad = "";
    if (typeof window !== "undefined") {
      try {
        rawScratchpad = localStorage.getItem(LS_SCRATCHPAD_CONTENT) || "";
      } catch {
        rawScratchpad = "";
      }
    }
    return {
      youtubeBundles,
      threadsChannels,
      scratchpadContent: clampScratchpadContent(rawScratchpad),
    };
  }, []);

  const buildCurrentSettingsSnapshot = useCallback(
    (params: {
      copilotConfig: CopilotUserConfig;
      followupHours: number;
      viewWindow: ViewWindowSetting;
      commuteConfig: CommuteConfig;
      briefTime: string;
      customWidgets: CustomWidgetConfig[];
      rules: AutomationRule[];
      youtubeBundles?: YouTubeBundle[];
      threadsChannels?: string[];
      scratchpadContent?: string;
    }): SyncedSettingsSnapshot => {
      const stage2 = readStage2LocalValues();
      return {
        copilot: stripCopilotDeviceFields(params.copilotConfig),
        followupHours: params.followupHours,
        viewWindow: params.viewWindow,
        commuteConfig: params.commuteConfig,
        briefTime: params.briefTime,
        youtubeBundles: params.youtubeBundles ?? stage2.youtubeBundles,
        threadsChannels: params.threadsChannels ?? stage2.threadsChannels,
        scratchpadContent: params.scratchpadContent ?? stage2.scratchpadContent,
        widgets: params.customWidgets,
        rules: params.rules,
      };
    },
    [readStage2LocalValues]
  );

  const buildLocalSettingsPayload = useCallback(
    (snapshot: {
      copilotConfig: CopilotUserConfig;
      followupHours: number;
      viewWindow: ViewWindowSetting;
      commuteConfig: CommuteConfig;
      briefTime: string;
      customWidgets: CustomWidgetConfig[];
      rules: AutomationRule[];
    }): UserSettingsEnvelopeMap => {
      const currentSettingsSnapshot = buildCurrentSettingsSnapshot(snapshot);
      const prevMeta = loadLS<SettingsMetaMap>(LS_SETTINGS_META, {});
      const prevSynced = loadLS<SyncedSettingsSnapshot | null>(LS_SETTINGS_SYNCED, null);
      const { meta: nextMeta, changedKeys } = refreshSettingsMeta(
        prevMeta,
        prevSynced,
        currentSettingsSnapshot
      );
      const missingStage2InPrev =
        prevSynced !== null &&
        (!("youtubeBundles" in prevSynced) ||
          !("threadsChannels" in prevSynced) ||
          !("scratchpadContent" in prevSynced));
      if (changedKeys.length > 0 || !prevSynced || missingStage2InPrev) {
        saveLS(LS_SETTINGS_META, nextMeta);
        saveLS(LS_SETTINGS_SYNCED, currentSettingsSnapshot);
      }
      return buildSettingsEnvelopesFromSnapshot(currentSettingsSnapshot, nextMeta);
    },
    [buildCurrentSettingsSnapshot]
  );

  const cloudLocalStateRef = useRef({
    manualItems,
    customWidgets,
    rules,
    dismissed,
    workNotes,
    subTasksMap,
    copilotConfig,
    followupHours,
    viewWindow,
    commuteConfig,
    briefTime,
    stage2Revision,
  });
  useEffect(() => {
    cloudLocalStateRef.current = {
      manualItems,
      customWidgets,
      rules,
      dismissed,
      workNotes,
      subTasksMap,
      copilotConfig,
      followupHours,
      viewWindow,
      commuteConfig,
      briefTime,
      stage2Revision,
    };
  }, [
    manualItems,
    customWidgets,
    rules,
    dismissed,
    workNotes,
    subTasksMap,
    copilotConfig,
    followupHours,
    viewWindow,
    commuteConfig,
    briefTime,
    stage2Revision,
  ]);

  const applyCloudState = useCallback(
    (
      cloudState: {
        items: UnifiedData[];
        widgets: CustomWidgetConfig[];
        rules: AutomationRule[];
        dismissedIds: string[];
        settings?: UserSettingsEnvelopeMap;
      },
      baseWorkNotes: Record<string, string>,
      baseSubTasks: Record<string, SubTask[]>
    ) => {
      const snapshot = cloudLocalStateRef.current;
      const localStage2 = readStage2LocalValues();
      const nextCopilotConfig = applySyncedCopilotConfig(
        snapshot.copilotConfig,
        cloudState.settings?.copilot?.value
      );
      const nextFollowupHours =
        typeof cloudState.settings?.followupHours?.value === "number"
          ? cloudState.settings.followupHours.value
          : snapshot.followupHours;
      const nextViewWindow =
        cloudState.settings?.viewWindow?.value !== undefined
          ? normalizeViewWindow(cloudState.settings.viewWindow.value)
          : snapshot.viewWindow;
      const nextCommuteConfig =
        cloudState.settings?.commuteConfig?.value ?? snapshot.commuteConfig;
      const nextBriefTime =
        typeof cloudState.settings?.briefTime?.value === "string"
          ? cloudState.settings.briefTime.value
          : snapshot.briefTime;
      const nextYoutubeBundles = Array.isArray(cloudState.settings?.youtubeBundles?.value)
        ? cloudState.settings.youtubeBundles.value.filter((bundle) => !isSubscriptionBundle(bundle))
        : localStage2.youtubeBundles;
      const nextThreadsChannels = Array.isArray(cloudState.settings?.threadsChannels?.value)
        ? normalizeThreadsChannels(cloudState.settings.threadsChannels.value)
        : localStage2.threadsChannels;
      const nextScratchpadContent =
        typeof cloudState.settings?.scratchpadContent?.value === "string"
          ? clampScratchpadContent(cloudState.settings.scratchpadContent.value)
          : localStage2.scratchpadContent;

      const nextSyncedSnapshot = buildCurrentSettingsSnapshot({
        copilotConfig: nextCopilotConfig,
        followupHours: nextFollowupHours,
        viewWindow: nextViewWindow,
        commuteConfig: nextCommuteConfig,
        briefTime: nextBriefTime,
        youtubeBundles: nextYoutubeBundles,
        threadsChannels: nextThreadsChannels,
        scratchpadContent: nextScratchpadContent,
        customWidgets: cloudState.widgets,
        rules: cloudState.rules,
      });
      const prevMeta = loadLS<SettingsMetaMap>(LS_SETTINGS_META, {});
      const mergedMeta = extractSettingsMetaFromEnvelopes(cloudState.settings, prevMeta);
      saveLS(LS_SETTINGS_META, mergedMeta);
      saveLS(LS_SETTINGS_SYNCED, nextSyncedSnapshot);

      setManualItems(cloudState.items);
      setCustomWidgets(cloudState.widgets);
      setRules(cloudState.rules);
      setDismissed(cloudState.dismissedIds);
      setCopilotConfig(nextCopilotConfig);
      setFollowupHours(nextFollowupHours);
      setViewWindow(nextViewWindow);
      setCommuteConfig(nextCommuteConfig);
      if (nextBriefTime !== snapshot.briefTime) {
        void saveBriefTime(nextBriefTime, { silent: true });
      }
      if (JSON.stringify(nextYoutubeBundles) !== JSON.stringify(localStage2.youtubeBundles)) {
        saveLS(LS_YOUTUBE_BUNDLES, nextYoutubeBundles);
        window.dispatchEvent(
          new CustomEvent(YOUTUBE_BUNDLES_CHANGED_EVENT, { detail: { source: "cloud" } })
        );
      }
      if (JSON.stringify(nextThreadsChannels) !== JSON.stringify(localStage2.threadsChannels)) {
        saveLS(LS_THREADS_CHANNELS, nextThreadsChannels);
        window.dispatchEvent(
          new CustomEvent(THREADS_CHANNELS_CHANGED_EVENT, { detail: { source: "cloud" } })
        );
      }
      if (nextScratchpadContent !== localStage2.scratchpadContent) {
        try {
          if (localStage2.scratchpadContent.trim().length > 0) {
            localStorage.setItem(LS_SCRATCHPAD_BACKUP, localStage2.scratchpadContent);
          }
          localStorage.setItem(LS_SCRATCHPAD_CONTENT, nextScratchpadContent);
          window.dispatchEvent(
            new CustomEvent(SCRATCHPAD_CHANGED_EVENT, { detail: { source: "cloud" } })
          );
        } catch {
          // ignore
        }
      }
      const restoredWorkNotes = { ...baseWorkNotes };
      const restoredSubTasks = { ...baseSubTasks };
      for (const item of cloudState.items) {
        if (item.workNote) restoredWorkNotes[item.id] = item.workNote;
        if (item.subTasks?.length) restoredSubTasks[item.id] = item.subTasks;
      }
      setWorkNotes(restoredWorkNotes);
      setSubTasksMap(restoredSubTasks);
      saveLS(manualStorageKey, cloudState.items);
      saveLS(LS_CUSTOM_WIDGETS, cloudState.widgets);
      saveLS(LS_RULES, cloudState.rules);
      saveLS(LS_DISMISSED, cloudState.dismissedIds);
      saveLS(LS_COPILOT_CONFIG, nextCopilotConfig);
      saveLS(LS_FOLLOWUP, nextFollowupHours);
      saveLS(LS_VIEW_WINDOW, nextViewWindow);
      saveLS(LS_COMMUTE_CONFIG, nextCommuteConfig);
      saveLS(LS_WORK_NOTES, restoredWorkNotes);
      saveLS(LS_SUB_TASKS, restoredSubTasks);
    },
    [
      buildCurrentSettingsSnapshot,
      manualStorageKey,
      readStage2LocalValues,
      saveBriefTime,
      setCustomWidgets,
      setManualItems,
    ]
  );

  const pullAndApplyCloudData = useCallback(async () => {
    const snapshot = cloudLocalStateRef.current;
    const localItemsWithDetails = snapshot.manualItems.map((item) => ({
      ...item,
      workNote: item.workNote ?? snapshot.workNotes[item.id],
      subTasks: item.subTasks ?? snapshot.subTasksMap[item.id],
    }));
    const localSettings = buildLocalSettingsPayload(snapshot);
    const cloudState = await fetchUserData({
      items: localItemsWithDetails,
      widgets: snapshot.customWidgets,
      rules: snapshot.rules,
      dismissedIds: snapshot.dismissed,
      settings: localSettings,
    });
    if (cloudState) {
      applyCloudState(cloudState, snapshot.workNotes, snapshot.subTasksMap);
    }
    void syncAffectionProfilesFromServer();
    return cloudState;
  }, [applyCloudState, buildLocalSettingsPayload, fetchUserData]);

  useEffect(() => {
    if (
      phase !== "ready" ||
      cloudHydratedScopeRef.current === activeHydrationScope ||
      cloudHydrationStartedScopeRef.current === activeHydrationScope
    ) {
      return;
    }
    const targetScope = activeHydrationScope;
    cloudHydrationStartedScopeRef.current = targetScope;
    let cancelled = false;

    // 단일 비행(single-flight) 하이드레이션: 요청이 나는 동안 로컬 편집이 있었으면 그 응답은
    // 버리고 최신 스냅숏으로 한 번 더 요청한다. 종전의 의존성 재발화 방식과 결과("마지막 완료
    // 응답만 적용, 진행 중 편집은 유실되지 않음")는 같고, 키 입력마다 요청을 새로 발사하지 않는다.
    const attempt = () => {
      const snapshot = cloudLocalStateRef.current;
      const localItemsWithDetails = snapshot.manualItems.map((item) => ({
        ...item,
        workNote: item.workNote ?? snapshot.workNotes[item.id],
        subTasks: item.subTasks ?? snapshot.subTasksMap[item.id],
      }));
      const localSettings = buildLocalSettingsPayload(snapshot);

      void fetchUserData({
        items: localItemsWithDetails,
        widgets: snapshot.customWidgets,
        rules: snapshot.rules,
        dismissedIds: snapshot.dismissed,
        settings: localSettings,
      }).then((cloudState) => {
        if (cancelled) return;
        const latest = cloudLocalStateRef.current;
        const changedDuringFlight =
          latest.manualItems !== snapshot.manualItems ||
          latest.customWidgets !== snapshot.customWidgets ||
          latest.rules !== snapshot.rules ||
          latest.dismissed !== snapshot.dismissed ||
          latest.workNotes !== snapshot.workNotes ||
          latest.subTasksMap !== snapshot.subTasksMap ||
          latest.copilotConfig !== snapshot.copilotConfig ||
          latest.followupHours !== snapshot.followupHours ||
          latest.viewWindow !== snapshot.viewWindow ||
          latest.commuteConfig !== snapshot.commuteConfig ||
          latest.briefTime !== snapshot.briefTime ||
          latest.stage2Revision !== snapshot.stage2Revision;
        if (changedDuringFlight) {
          attempt();
          return;
        }
        if (cloudState) {
          applyCloudState(cloudState, snapshot.workNotes, snapshot.subTasksMap);
        } else {
          syncUserData({
            items: localItemsWithDetails,
            widgets: snapshot.customWidgets,
            rules: snapshot.rules,
            dismissedIds: snapshot.dismissed,
            settings: localSettings,
          });
        }
        cloudHydratedScopeRef.current = targetScope;
        void syncAffectionProfilesFromServer();
      });
    };

    attempt();

    return () => {
      cancelled = true;
      // 완료 전에 이펙트가 정리되면(로그아웃·스코프 전환 등) 다시 시도할 수 있게 되돌린다
      if (cloudHydratedScopeRef.current !== targetScope) {
        cloudHydrationStartedScopeRef.current = null;
      }
    };
  }, [activeHydrationScope, applyCloudState, buildLocalSettingsPayload, phase, fetchUserData, syncUserData]);

  useEffect(() => {
    if (phase !== "ready" || cloudHydratedScopeRef.current !== activeHydrationScope) return;
    const itemsWithDetails = manualItems.map((item) => ({
      ...item,
      workNote: item.workNote ?? workNotes[item.id],
      subTasks: item.subTasks ?? subTasksMap[item.id],
    }));
    const settings = buildLocalSettingsPayload({
      copilotConfig,
      followupHours,
      viewWindow,
      commuteConfig,
      briefTime,
      customWidgets,
      rules,
    });
    syncUserData({
      items: itemsWithDetails,
      widgets: customWidgets,
      rules,
      dismissedIds: dismissed,
      settings,
    });
  }, [
    activeHydrationScope,
    phase,
    manualItems,
    customWidgets,
    rules,
    dismissed,
    workNotes,
    subTasksMap,
    copilotConfig,
    followupHours,
    viewWindow,
    commuteConfig,
    briefTime,
    stage2Revision,
    buildLocalSettingsPayload,
    syncUserData,
  ]);

  const [isDataRefreshing, setIsDataRefreshing] = useState(false);

  const handleRefreshAll = useCallback(async () => {
    if (isDataRefreshing) return;
    setIsDataRefreshing(true);
    try {
      // 사용자가 새로고침 버튼을 누르면 AI 쿨다운을 즉시 리셋 후 재시도
      await fetch("/api/util/reset-ai-cooldown", { method: "POST" }).catch(() => {});
      const [data] = await Promise.all([fetchMails(true), pullAndApplyCloudData()]);
      void scanBrowser();

      if (weatherEnabled && weatherCoords) {
        const weather = await fetchWeatherData(weatherCoords.lat, weatherCoords.lon);
        if (weather) setWeatherData(weather);
      }

      const fetchedCount = data?.mails?.length ?? 0;
      const aiError = Boolean(data?.ai_error);

      if (fetchedCount > 0) {
        showToast(
          aiError
            ? `최신 수집 데이터 ${fetchedCount}건 동기화 완료 (AI는 로컬 규칙 대체)`
            : `최신 수집 데이터 ${fetchedCount}건 동기화 완료`
        );
      } else {
        showToast(
          aiError
            ? "외부 동기화 항목 없음 — 현재 수동/로컬 데이터만 유지 중입니다 (AI 쿼터 대기)"
            : "새로 들어온 외부 동기화 항목이 없습니다 (현재 데이터 최신 상태)"
        );
      }
    } catch {
      showToast("동기화 확인 중 오류가 발생했습니다.");
    } finally {
      setIsDataRefreshing(false);
    }
  }, [isDataRefreshing, fetchMails, pullAndApplyCloudData, scanBrowser, weatherEnabled, weatherCoords, fetchWeatherData, setWeatherData, showToast]);

  // 브라우저 폴더 연동 복원 — FSA 지원 감지 + 저장 핸들 스캔 (권한 상태 포함)
  useEffect(() => {
    if (phase !== "ready") return;
    setFsaSupported(supportsFsAccess());
    void scanBrowser();
  }, [phase, scanBrowser]);

  // 영속화 — 외부 시스템(localStorage) 쓰기.
  useEffect(() => {
    saveLS(LS_RULES, rules);
  }, [rules]);
  useEffect(() => {
    saveLS(LS_COPILOT_CONFIG, copilotConfig);
  }, [copilotConfig]);
  useEffect(() => {
    saveLS(LS_DISMISSED, dismissed);
  }, [dismissed]);
  useEffect(() => {
    saveLS(LS_FOLLOWUP, followupHours);
  }, [followupHours]);
  useEffect(() => {
    saveLS(LS_VIEW_WINDOW, viewWindow);
  }, [viewWindow]);

  // 테마 적용 — html[data-theme] + localStorage 영속
  useEffect(() => {
    if (theme === "dark") document.documentElement.removeAttribute("data-theme");
    else document.documentElement.setAttribute("data-theme", theme);
    saveLS(LS_THEME, theme);
  }, [theme]);

  // 모달 접근성 — 설정 패널·답장 초안 모달 (포커스 이동/트랩/복원 + ESC 닫기)
  const connPanelRef = useRef<HTMLDivElement>(null);
  const draftModalRef = useRef<HTMLDivElement>(null);
  useModalA11y(Boolean(showConn), connPanelRef, () => setShowConn(false));
  useModalA11y(Boolean(draft), draftModalRef, () => setDraft(null));

  // 탭 간 동기화 — 다른 탭이 저장한 localStorage 변경을 반영 (storage 이벤트는 다른 탭에서만 발생.
  // 반영값을 persist effect가 동일 문자열로 재저장하므로 이벤트 루프는 생기지 않는다)
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.newValue === null) return;
      try {
        if (e.key === manualStorageKey) setManualItems(JSON.parse(e.newValue));
        else if (e.key === LS_RULES) setRules(JSON.parse(e.newValue));
        else if (e.key === LS_DISMISSED) setDismissed(JSON.parse(e.newValue));
        else if (e.key === LS_FOLLOWUP) setFollowupHours(JSON.parse(e.newValue));
        else if (e.key === LS_VIEW_WINDOW) setViewWindow(normalizeViewWindow(JSON.parse(e.newValue)));
      } catch {
        // 손상된 값은 무시 — 다음 정상 저장에서 수렴
      }
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [manualStorageKey, setManualItems]);

  // 드라이브 영구 저장은 Google 연동 시에만 기본 ON (정본 원칙 3: 연동은 증강 기능 —
  // 무연동 사용자의 기본 업로드 경로가 '연동하라'는 에러로 시작되면 안 된다).
  // 연동 상태가 바뀔 때만 기본값을 재동기화 (렌더 중 상태 조정 패턴).
  // 단, 사용자가 직접 토글한 뒤에는 폴링 중 일시적 연동 오류(플랩)가 선택을 덮어쓰지 않게 한다.
  const googleConnected = connections?.google === true;
  const userSetDriveRef = useRef(false);
  const [prevGoogleConnected, setPrevGoogleConnected] = useState(googleConnected);
  if (prevGoogleConnected !== googleConnected) {
    setPrevGoogleConnected(googleConnected);
    if (!googleConnected) setSaveToDrive(false);
    else if (!userSetDriveRef.current) setSaveToDrive(true);
  }

  // + 메뉴 — ESC로 닫기 + 열릴 때 첫 항목으로 포커스 이동 (키보드 접근성)
  useEffect(() => {
    if (!plusOpen) return;
    plusFirstItemRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setPlusOpen(false);
        plusBtnRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [plusOpen]);

  // 바리스타 대화 — 새 메시지가 접히지 않게 항상 맨 아래로 스크롤
  useEffect(() => {
    const el = copilotBodyRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [copilotMessages, copilotBusy]);


  // 웹 푸시 — 업무 스냅샷 동기화 (스케줄 발송의 데이터 소스, 2초 디바운스)
  useEffect(() => {
    if (!pushEndpoint || phase !== "ready" || !mailLoaded || sessionExpired) {
      return;
    }
    const timer = setTimeout(() => {
      const items = buildMergedView(
        manualItems,
        [...serverMails, ...browserItems],
        dismissed,
        rules,
        followupHours,
        undefined,
        viewWindow
      )
        .filter((i) => i.status !== "completed")
        .slice(0, 50);
      void fetch("/api/push/state", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ endpoint: pushEndpoint, items }),
      });
    }, 2000);
    return () => clearTimeout(timer);
  }, [manualItems, serverMails, browserItems, dismissed, rules, followupHours, viewWindow, pushEndpoint, phase, mailLoaded, sessionExpired]);

  // 30초 폴링 — 백그라운드 탭에서는 중단, 복귀 시 즉시 갱신 (C2: 콜백 identity 안정화)
  useEffect(() => {
    if (phase !== "ready") return;
    const interval = setInterval(() => {
      if (!document.hidden) {
        void fetchMails(true);
        void scanBrowser();
      }
    }, POLL_MS);
    const onVisible = () => {
      if (!document.hidden) {
        void fetchMails(true);
        void pullAndApplyCloudData();
        void scanBrowser();
      }
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [phase, fetchMails, pullAndApplyCloudData, scanBrowser]);

  // 1분 틱 타이머 — 새로고침 없이 팔로업 초과 판정·시간 텍스트·긴급 알림·대기/긴급 카운트를
  // 1분마다 자동 갱신한다. 백그라운드 탭에서는 중단하고 복귀 시 즉시 따라잡는다.
  useEffect(() => {
    if (phase !== "ready") return;
    const interval = setInterval(() => {
      if (!document.hidden) setNowTick(Date.now());
    }, TICK_MS);
    const onVisible = () => {
      if (!document.hidden) setNowTick(Date.now());
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [phase]);

  // 병합 파이프라인은 규칙 적용+정렬이 있어 키 입력마다 재계산하지 않도록 메모이제이션
  // (overdue 시각은 1분 틱 타이머(nowTick) 갱신 시마다 재계산돼 실시간으로 유지된다)
  const merged = useMemo(
    () =>
      buildMergedView(manualItems, [...serverMails, ...browserItems], dismissed, rules, followupHours, nowTick, viewWindow),
    [manualItems, serverMails, browserItems, dismissed, rules, followupHours, nowTick, viewWindow]
  );
  const workflowItems = useMemo(() => merged.filter(isWorkflowTask), [merged]);

  const saveCurrentHandoffSnapshot = useCallback(() => {
    const pendingItems = workflowItems.filter((i) => i.status !== "completed");
    const now = new Date();
    const formattedDate = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(
      2,
      "0"
    )}-${String(now.getDate()).padStart(2, "0")} ${String(now.getHours()).padStart(
      2,
      "0"
    )}:${String(now.getMinutes()).padStart(2, "0")}`;

    // 업무 데이터(manualItems/dismissed)는 각자의 키가 정본이므로 스냅샷에 복제하지 않는다
    const handoffData: HandoffState = {
      savedAt: formattedDate,
      pendingCount: pendingItems.length,
      todoSectionCollapsed,
      llmSectionCollapsed,
      restSectionCollapsed,
      welcomeCardCollapsed,
      compactMode,
      copilotMessages,
      acknowledged: false,
    };

    saveLS(LS_HANDOFF_STATE, handoffData);
  }, [
    workflowItems,
    todoSectionCollapsed,
    llmSectionCollapsed,
    restSectionCollapsed,
    welcomeCardCollapsed,
    compactMode,
    copilotMessages,
  ]);

  const handleLogoutHandoff = useCallback(async () => {
    saveCurrentHandoffSnapshot();

    const pendingItems = workflowItems.filter((i) => i.status !== "completed");
    const summary = pendingItems.map((i) => `- [ ] ${i.title}`).join("\n");
    const text = `# ☕ coffeeTide Hand-off\n\n## 🚧 내일 이어서 할 일\n${summary}`;

    // 👑 Lv.5 소울메이트 특전: 원클릭 일일 회고 & 정시 퇴근 리포트 자동 생성 모달 실행
    const presetId = copilotConfig.presetId || "barista";
    const relationshipLevel = calculateLevelInfo(getAffectionState(presetId).exp).levelInfo.level;
    if (relationshipLevel >= 5) {
      setShowReflectionModal(true);
      return;
    }

    try {
      await navigator.clipboard.writeText(text);
      showToast(`퇴근 처리가 완료되어 업무 ${pendingItems.length}건의 상태를 기록했습니다.`);
    } catch {
      showToast(`퇴근 처리가 완료되어 업무 ${pendingItems.length}건의 상태를 저장했습니다.`);
    }
  }, [
    saveCurrentHandoffSnapshot,
    workflowItems,
    copilotConfig.presetId,
    showToast,
  ]);

  // 이벤트 핸들러에서만 호출되므로 메모이제이션하지 않는다 —
  // askCopilot(비메모)을 참조해 useCallback을 걸면 매 렌더 identity가 바뀌어 의미가 없다.
  async function handleReorderRemainingWithAI() {
    const pendingItems = workflowItems.filter((i) => i.status !== "completed");
    if (pendingItems.length === 0) {
      showToast("현재 처리할 미완료 업무가 없습니다.");
      return;
    }

    const itemsSummary = pendingItems
      .map((i) => {
        const note = workNotes[i.id] ? ` [진행 메모: ${workNotes[i.id]}]` : "";
        const subs = subTasksMap[i.id] && subTasksMap[i.id].length > 0
          ? ` (하위작업: ${subTasksMap[i.id].filter(s => s.completed).length}/${subTasksMap[i.id].length} 완료)`
          : "";
        return `- ${i.title}${note}${subs}`;
      })
      .join("\n");

    const prompt = `오늘 아직 다 완료하지 못한 남은 업무들이야. 진행 상황과 워크노트를 바탕으로 남은 오후/오늘 일정에 맞춰 핵심 우선순위와 실천 가이드를 브리핑해줘:\n\n${itemsSummary}`;

    setWelcomeCardCollapsed(true);
    void askCopilot(prompt);
    showToast("남은 업무와 진행 메모를 바탕으로 일정 재배치 브리핑을 작성합니다.");
  }

  // H4: 데스크톱 브라우저 알림 (긴급/팔로업 초과 업무 발생 시)
  useEffect(() => {
    if (workflowItems.length > 0 && notifPerm === "granted") {
      triggerTaskNotifications(workflowItems, followupHours);
    }
  }, [workflowItems, followupHours, notifPerm]);

  // 파생 목록·카운트는 원본 목록이 바뀔 때만 재계산 — 무관한 입력 상태 변경 시 전체 스캔 방지
  const { todoItems, restItems, llmItems, activeCount, urgentCount, doneCount } = useMemo(() => {
    const todo = workflowItems.filter((i) => getWorkflowSection(i) === "todo");
    const rest = workflowItems.filter((i) => getWorkflowSection(i) === "rest");

    // 정렬 규칙: 1) 핀 고정 우선 -> 2) 미완료 상태 우선 -> 3) 시간 최신순(내림차순)
    const sortedTodo = [...todo].sort((a, b) => {
      const aPinned = Boolean(a.pinned);
      const bPinned = Boolean(b.pinned);
      if (aPinned !== bPinned) return aPinned ? -1 : 1;

      const aDone = a.status === "completed";
      const bDone = b.status === "completed";
      if (aDone !== bDone) return aDone ? 1 : -1;

      const timeA = a.created_at ? new Date(a.created_at).getTime() : 0;
      const timeB = b.created_at ? new Date(b.created_at).getTime() : 0;
      return timeB - timeA;
    });

    return {
      todoItems: sortedTodo,
      restItems: rest,
      llmItems: workflowItems.filter((i) => i.source === "llm"),
      activeCount: workflowItems.filter((i) => i.status !== "completed").length,
      urgentCount: workflowItems.filter(
        (i) => i.category === "urgent" && i.status !== "completed"
      ).length,
      doneCount: manualItems.filter((i) => isCompletedToday(i, nowTick)).length,
    };
  }, [workflowItems, manualItems, nowTick]);

  const baristaStory = getBaristaStory(copilotConfig.presetId, copilotConfig.baristaName ?? DEFAULT_COPILOT_CONFIG.baristaName);
  const storyTaskTitles = useMemo(() => {
    if (!baristaStory) {
      return [];
    }
    const today = new Date(nowTick).toDateString();
    const isPending = (item: UnifiedData) => !item.status || item.status === "pending";
    const todayManualTasks = restItems.filter((item) =>
      (item.source === "manual" || item.source === "paste") && isPending(item)
      && new Date(item.created_at).toDateString() === today,
    );
    return [...new Set([...todoItems.filter(isPending), ...todayManualTasks].map(({ title }) => title))].slice(0, 24);
  }, [baristaStory, nowTick, restItems, todoItems]);

  const storyCompletedTaskTitles = useMemo(() => {
    if (!baristaStory?.episodes.some((episode) => episode.panels.some(({ material }) => material))) {
      return [];
    }
    return workflowItems
      .filter(({ status }) => status === "completed")
      .sort((a, b) => (Date.parse(b.completedAt ?? b.created_at) || 0) - (Date.parse(a.completedAt ?? a.created_at) || 0))
      .slice(0, 24)
      .map(({ title }) => title);
  }, [baristaStory, workflowItems]);

  // 🔍 검색어 및 상태 필터가 적용된 파생 목록
  const { filteredTodoItems, filteredRestItems } = useMemo(() => {
    const q = taskFilterQuery.trim().toLowerCase();
    function matches(item: UnifiedData) {
      if (taskFilterStatus === "active" && item.status === "completed") return false;
      if (taskFilterStatus === "completed" && item.status !== "completed") return false;
      if (q) {
        const inTitle = (item.title || "").toLowerCase().includes(q);
        const inContent = (item.content || "").toLowerCase().includes(q);
        const inAuthor =
          (item.author?.name || "").toLowerCase().includes(q) ||
          (item.author?.email || "").toLowerCase().includes(q);
        if (!inTitle && !inContent && !inAuthor) return false;
      }
      return true;
    }
    return {
      filteredTodoItems: todoItems.filter(matches),
      filteredRestItems: restItems.filter(matches),
    };
  }, [todoItems, restItems, taskFilterQuery, taskFilterStatus]);

  // ── G1: 수동 입력 / 붙여넣기 ────────────────
  async function addManual() {
    const title = quickTitle.trim();
    if (!title) return;
    setQuickTitle("");
    addManualItem(title);
  }

  async function saveExpense(expense: {
    itemId?: string;
    title: string;
    amount: string;
    currency: string;
    category?: string;
    paymentMethod?: string;
    merchant?: string;
    occurredAt?: string;
  }) {
    try {
      const res = await fetch("/api/expenses", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(expense),
      });
      if (res.ok) {
        const saved = (await res.json()) as { item?: UnifiedData };
        if (saved.item) {
          setManualItems((previous) => [saved.item!, ...previous.filter((item) => item.id !== saved.item!.id)]);
        }
        showToast(`${expense.amount} ${expense.currency} 비용이 기록되었어요!`);
      } else {
        throw new Error("Expense save failed");
      }
    } catch {
      showToast("비용을 기록하지 못했어요. 로그인과 네트워크 상태를 확인해 주세요.");
      throw new Error("Expense save failed");
    }
  }


  async function importPaste() {
    const text = pasteText.trim();
    if (!text) return;
    setPasteBusy(true);
    try {
      const res = await fetch("/api/tasks/extract", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text, saveToDrive: driveBackupEnabled }),
      });
      if (!res.ok) throw new Error();
      const { tasks, drive } = (await res.json()) as ExtractTasksResponse;
      // PC IndexedDB 대용량 DB에도 옵션 켜짐 시 원문 보관
      if (rawEnabled) {
        tasks.forEach((t) => {
          if (text) void saveRawContent(t.id, text);
        });
      }
      setManualItems((prev) => [...tasks, ...prev]);
      setPasteText("");
      setShowPaste(false);
      if (drive?.requested && drive.saved) {
        showToast(`할 일 ${tasks.length}건을 골라내고 Drive에도 백업했어요!`);
      } else {
        showToast(`할 일 ${tasks.length}건을 쏙 골라냈어요!`);
      }
    } catch {
      showToast("앗, 골라내다 놓쳤어요. 한 번만 다시 시도해 주세요.");
    } finally {
      setPasteBusy(false);
    }
  }

  function recordStoryTask(item: UnifiedData | undefined) {
    if (baristaStory && item && item.status !== "completed" && isWorkflowTask(item)) {
      recordBaristaStoryCompletion(userScope ?? "guest", baristaStory, item.id);
    }
  }

  function setLocalStatus(id: string, status: UnifiedData["status"]) {
    const externalItems = [...serverMails, ...browserItems];
    setLocalStatusHook(id, status, externalItems);
    if (status === "completed") {
      if (baristaStory) {
        recordStoryTask(manualItems.find((item) => item.id === id) ?? externalItems.find((item) => item.id === id));
      }
      signalTodoCompletion();
      const activePersonaId = copilotConfig.presetId || "karina";
      pendingCompletedAffectionRef.current.set(id, activePersonaId);
      addAffectionExp(activePersonaId, "complete_task");
    }
  }

  function dismissItem(id: string) {
    setDismissed((prev) => {
      if (prev.includes(id)) return prev;
      const next = [...prev, id];
      saveLS(LS_DISMISSED, next);
      return next;
    });
  }

  // ── write-back 액션 (phase5) ────────────────
  async function completeExternal(item: UnifiedData): Promise<TaskMutationResult> {
    // 브라우저 연동(FSA) 항목은 서버를 거치지 않고 클라이언트에서 직접 노트 수정
    if (item.id.startsWith(BROWSER_ID_PREFIX)) {
      markBusy(item.id, true);
      try {
        await completeBrowserObsidianTask(item.id);
        recordStoryTask(item);
        signalTodoCompletion();
        showToast("완료 도장 꾹 찍어뒀어요! (노트 체크박스도 갱신)");
        void scanBrowser();
        return { ok: true, message: "노트 체크박스도 완료로 갱신했습니다." };
      } catch (err) {
        const message = err instanceof Error && err.message ? err.message : "완료 처리에 실패했습니다.";
        showToast(message);
        return { ok: false, message };
      } finally {
        markBusy(item.id, false);
      }
    }
    markBusy(item.id, true);
    try {
      const res = await fetch("/api/tasks/update", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: item.id, source: item.source }),
      });
      const json = (await res.json()) as { message?: string; error?: string };
      if (!res.ok) throw new Error(json.error);
      recordStoryTask(item);
      signalTodoCompletion();
      showToast(json.message ?? "완료 도장 꾹 찍어뒀어요!");
      dismissItem(item.id);
      mailChangeRef.current++;
      void fetchMails(true);
      return { ok: true, message: json.message ?? "완료 처리했습니다." };
    } catch (err) {
      const message = err instanceof Error && err.message ? err.message : "완료 처리에 실패했습니다.";
      showToast(message);
      return { ok: false, message };
    } finally {
      markBusy(item.id, false);
    }
  }

  async function replyDraft(item: UnifiedData, instruction?: string): Promise<TaskMutationResult> {
    markBusy(item.id, true);
    try {
      const res = await fetch("/api/mails/reply-draft", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: item.id, bodyContent: item.content, source: item.source, instruction }),
      });
      const json = (await res.json()) as {
        draftText?: string;
        message?: string;
        error?: string;
      };
      if (!res.ok || !json.draftText) throw new Error(json.error || "초안 생성에 실패했습니다.");
      setDraft({ title: item.title, text: json.draftText, message: json.message ?? "" });
      return { ok: true, message: json.message ?? "답장 초안을 열었습니다. 내용을 검토해 주세요." };
    } catch (err) {
      const message = err instanceof Error && err.message ? err.message : "답장 초안 생성에 실패했습니다.";
      showToast(message);
      return { ok: false, message };
    } finally {
      markBusy(item.id, false);
    }
  }

  async function capture(item: UnifiedData, target: "notion" | "obsidian") {
    // 서버 볼트 미연동 + 브라우저 볼트 연동 상태면 클라이언트에서 직접 캡처
    if (target === "obsidian" && !connections?.obsidian) {
      markBusy(item.id, true);
      try {
        const note = await captureBrowserObsidian(item.title, item.content);
        showToast(`Obsidian '${note}'에 담아뒀어요!`);
      } catch (err) {
        showToast(err instanceof Error && err.message ? err.message : "앗, 담다가 흘렸어요. 한 번만 다시 눌러주세요.");
      } finally {
        markBusy(item.id, false);
      }
      return;
    }
    markBusy(item.id, true);
    try {
      const res = await fetch("/api/tasks/capture", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ target, title: item.title, content: item.content }),
      });
      const json = (await res.json()) as { message?: string; error?: string };
      if (!res.ok) throw new Error(json.error);
      showToast(json.message ?? "잘 담아뒀어요!");
    } catch (err) {
      showToast(err instanceof Error && err.message ? err.message : "앗, 담다가 흘렸어요. 한 번만 다시 눌러주세요.");
    } finally {
      markBusy(item.id, false);
    }
  }

  const handleSlashCommand = (cmdText: string): boolean => {
    const trimmed = cmdText.trim().toLowerCase();
    if (!trimmed.startsWith("/")) return false;

    const cmd = trimmed.split(" ")[0];

    if (cmd === "/clear" || cmd === "/clean") {
      setCopilotMessages([]);
      setCalendarDraft(null);
      setCalendarReconnectRequired(false);
      setCopilotInput("");
      showToast("AI 바리스타 대화 내역을 정리했습니다.");
      return true;
    }

    if (cmd === "/status" || cmd === "/stats") {
      setCopilotInput("");
      const activeCount = workflowItems.filter((i) => i.status !== "completed").length;
      const urgentCount = workflowItems.filter((i) => i.category === "urgent" && i.status !== "completed").length;
      const doneCount = manualItems.filter((i) => isCompletedToday(i, nowTick)).length;
      const text = `**현재 업무 처리 상태**:\n\n- 대기 및 진행 중: **${activeCount}건**\n- 긴급 처리 필요: **${urgentCount}건**\n- 오늘 처리 완료: **${doneCount}건**\n\n언제든 질문이나 추가 지시를 말씀해주세요.`;
      setCopilotMessages((prev) => [...prev, { role: "ai", text }]);
      return true;
    }

    if (cmd === "/handoff") {
      setCopilotInput("");
      void handleLogoutHandoff();
      return true;
    }

    if (cmd === "/reorder") {
      setCopilotInput("");
      void handleReorderRemainingWithAI();
      return true;
    }

    if (cmd === "/help" || cmd === "/?") {
      setCopilotInput("");
      const text = `**AI 바리스타 슬래시 커맨드 안내**:\n\n- \`/connect\` : 서비스 연동 저장정보와 실제 API 권한 진단\n- \`/tools\` : 모든 기기에서 사용하는 Cloud Tool 목록\n- \`/tool finance\` : 한국은행 환율·금리 조회\n- \`/tool tasks\` : 현재 업무 현황 집계\n- \`/clear\` : 대화 내역 초기화\n- \`/status\` : 업무 처리 현황 요약\n- \`/handoff\` : 남은 업무 퇴근 보존 및 정리\n- \`/reorder\` : 남은 업무 AI 일정 재배치\n- \`/help\` : 커맨드 도움말 출력\n\n**단어-앱 바로가기**: 등록한 키워드만 단독으로(또는 \`@키워드\`) 입력하면 해당 앱이 실행돼요. 문장 속에 키워드가 있으면 실행 대신 평소처럼 답변해 드립니다.`;
      setCopilotMessages((prev) => [...prev, { role: "ai", text }]);
      return true;
    }

    return false;
  };

  // ── Copilot (G3: 무연동에서도 동작) ──────────
  async function tryChromeCanaryFallback(
    question: string,
    history: ChromeCanaryConversationTurn[],
    localItems: UnifiedData[],
    mode: ConversationTurnMode = "work"
  ): Promise<string | null> {
    try {
      const status = await checkChromeCanaryAiStatus();
      setCanaryStatus(status);
      if (status.status !== "ready") return null;

      const presetId = copilotConfig.presetId || "barista";
      const relationshipLevel = calculateLevelInfo(getAffectionState(presetId).exp).levelInfo.level;
      const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || "Asia/Seoul";
      const dateLabel = new Date().toLocaleDateString("ko-KR", {
        timeZone: timezone,
        year: "numeric",
        month: "long",
        day: "numeric",
        weekday: "long",
      });
      const systemPrompt = buildChromeCanaryCopilotSystemPrompt({
        config: copilotConfig,
        relationshipLevel,
        dateLabel,
        timezone,
        mode,
      });
      const localWorkContext = localItems
        .filter((item) => item.status !== "completed" && item.status !== "dismissed")
        .slice(0, 8)
        .map((item) => ({
          source: item.source,
          title: item.title.slice(0, 120),
          content: item.content.slice(0, 180),
          category: item.category,
          status: item.status,
          actionDirective: item.actionDirective?.slice(0, 120),
        }));
      const groundedQuestion = localWorkContext.length > 0
        ? [
            `현재 사용자 질문: ${question}`,
            "아래는 이 브라우저 안에서만 사용하는 현재 CoffeeTide 업무 데이터입니다. 질문과 관련된 항목만 근거로 사용하고, 없는 사실은 추측하지 마세요.",
            JSON.stringify(localWorkContext),
          ].join("\n\n")
        : question;
      const conversationPrompt = buildChromeCanaryConversationPrompt(groundedQuestion, history);
      const localAnswer = await runChromeCanaryPrompt(systemPrompt, conversationPrompt);
      return `${localAnswer}\n\n${CHROME_CANARY_AI_ATTRIBUTION}`;
    } catch (error) {
      console.warn("[askCopilot] Chrome on-device fallback failed:", error);
      return null;
    }
  }

  async function askCopilot(
    preset?: string,
    options?: {
      explicitMode?: "talk" | "work";
      persistToFeed?: boolean;
      localHistory?: ChromeCanaryConversationTurn[];
      isolatedHistory?: boolean;
      trackGlobalBusy?: boolean;
      actionChannel?: "desktop";
    }
  ): Promise<string | undefined> {
    const persistToFeed = options?.persistToFeed ?? true;
    const trackGlobalBusy = options?.trackGlobalBusy ?? true;
    if (persistToFeed) {
      setWelcomeCardCollapsed(true);
    }
    const question = (preset ?? copilotInput).trim();
    if (!question || taskActionBusyRef.current || (trackGlobalBusy && copilotBusy)) {
      voiceChatActiveRef.current = false;
      return;
    }
    const voiceResponseRequested = voiceChatActiveRef.current;
    voiceChatActiveRef.current = false;
    const speakVoiceResponse = (answer: string) => {
      if (voiceResponseRequested && answer) void speakPersonaVoice(answer, copilotConfig.presetId);
    };
    // 후보는 사용자와 대화 창별로 분리하고, 다른 요청/5분 경과 시 폐기한다.
    const actionChannel = options?.actionChannel ?? (persistToFeed ? "copilot" : options?.isolatedHistory ? "mini" : "companion");
    const pending = pendingTaskActions.current.get(actionChannel);
    pendingTaskActions.current.delete(actionChannel);
    const conversationHistory: ChromeCanaryConversationTurn[] = options?.isolatedHistory
      ? (options.localHistory ?? []).slice(-20)
      : [
      ...copilotMessages.slice(-8).map((message) => ({
        role: message.role === "ai" ? "assistant" as const : "user" as const,
        text: message.text,
      })),
      ...(options?.localHistory ?? []),
    ].slice(-8);

    if (handleSlashCommand(question)) {
      return;
    }

    if ((copilotConfig.aiProvider === "claude_cli" || copilotConfig.aiProvider === "codex_cli") && !terminalAiConnected()) {
      const message = "선택한 데스크톱 AI가 연결되지 않았습니다. 앱 없이 사용하려면 대화창의 '기본 AI로 전환' 버튼이나 설정 → AI·자동화에서 기본 AI를 선택해 주세요.";
      showToast(message);
      return message;
    }

    if (persistToFeed) {
      setCopilotInput("");
      setCopilotMessages((prev) => [...prev, { role: "user", text: question }]);
    }

    if (copilotConfig.aiProvider === "claude_cli" || copilotConfig.aiProvider === "codex_cli") {
      if (trackGlobalBusy) setCopilotBusy(true);
      try {
        const turn = persistToFeed && driveOwner ? await startBaristaTurn(driveOwner) : null;
        if (terminalScopeRef.current !== userScope) { return; }
        const reply = await askTerminalAi(copilotConfig.aiProvider, buildTerminalAiPrompt(question, copilotConfig, conversationHistory, options?.explicitMode));
        if (terminalScopeRef.current !== userScope) return;
        if (persistToFeed) {
          const message = attachTurn({ role: "ai", text: reply.answer, fallback: false }, turn);
          setCopilotMessages(previous => [...previous, message]);
        }
        speakVoiceResponse(reply.answer);
        return reply.answer;
      } catch (error) {
        if (terminalScopeRef.current !== userScope) return;
        const message = error instanceof Error ? error.message : "터미널 AI 요청에 실패했습니다.";
        if (persistToFeed) setCopilotMessages(previous => [...previous, { role: "ai", text: message }]);
        return message;
      } finally { if (trackGlobalBusy) setCopilotBusy(false); }
    }

    // 단어-앱 바로가기 레시피 — 질문 전체가 키워드(또는 @키워드)와 일치할 때만 실행한다.
    // 부분 일치로 잡으면 "노션에 정리한 업무 알려줘" 같은 정상 질문이 실행에 가로채여 답변을 못 받는다.
    const normalizedQuestion = question.trim().toLowerCase().replace(/^@/, "");
    const matchedShortcut = appShortcuts.find(
      (s) => s.enabled && s.keyword.trim().toLowerCase() === normalizedQuestion
    );

    if (matchedShortcut) {
      if (trackGlobalBusy) setCopilotBusy(true);
      try {
        const res = await fetch("/api/util/exec-app", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ target: matchedShortcut.target }),
        });
        const json = (await res.json().catch(() => ({}))) as { error?: string };
        const shortcutAnswer = res.ok
          ? `**'${matchedShortcut.keyword}'** 명령을 확인하여 **[${matchedShortcut.target}]**을 실행했습니다.`
          : `앗, **'${matchedShortcut.keyword}'** 실행에 실패했어요 — ${json.error ?? `HTTP ${res.status}`}`;
        if (persistToFeed) {
          setCopilotMessages((prev) => [
            ...prev,
            {
              role: "ai",
              text: shortcutAnswer,
            },
          ]);
        }
        return shortcutAnswer;
      } catch {
        const failShortcut = `앗, **'${matchedShortcut.keyword}'** 실행 요청을 보내지 못했어요. 잠시 후 다시 시도해 주세요.`;
        if (persistToFeed) {
          setCopilotMessages((prev) => [
            ...prev,
            { role: "ai", text: failShortcut },
          ]);
        }
        return failShortcut;
      } finally {
        if (trackGlobalBusy) setCopilotBusy(false);
      }
    }

    const taskAction = parseTaskActionIntent(question, merged,
      pending && pending.scope === userScope && Date.now() - pending.at < 300000 ? pending.action : null);
    if (taskAction) {
      let actionAnswer = taskAction.replyText;
      if (taskAction.status === "ambiguous") {
        pendingTaskActions.current.set(actionChannel, { scope: userScope, at: Date.now(), action: taskAction });
      } else if (taskAction.status === "success") {
        taskActionBusyRef.current = true;
        if (trackGlobalBusy) setCopilotBusy(true);
        try {
          actionAnswer = await executeTaskAction(taskAction, {
            completeExternal,
            completeLocal: item => setLocalStatus(item.id, "completed"),
            appendNote: (item, note) => handleSaveWorkNote(item.id, appendTaskNote(workNotes[item.id] ?? item.workNote, note)),
            search: keyword => { setTaskFilterQuery(keyword); setTaskFilterStatus("all"); },
            replyDraft,
          });
        } finally {
          taskActionBusyRef.current = false;
          if (trackGlobalBusy) setCopilotBusy(false);
        }
      }
      if (persistToFeed) setCopilotMessages(prev => [...prev, { role: "ai", text: actionAnswer }]);
      speakVoiceResponse(actionAnswer);
      return actionAnswer;
    }

    if (trackGlobalBusy) setCopilotBusy(true);
    const mailChange = mailChangeRef.current;
    const turn = persistToFeed && driveOwner ? await startBaristaTurn(driveOwner) : null;
    try {
      if (mailChange !== mailChangeRef.current) { return; }
      const res = await requestAiJob("/api/copilot", {
            question,
            items: merged.filter((i) => i.status !== "completed"),
            timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
            copilotConfig,
            includeSpark: sparkEnabled,
            conversationEnabled: true,
            explicitMode: options?.explicitMode,
            history: conversationHistory,
      }, { scope: userScope ?? "guest", pushEndpoint });
      const json = (await res.json()) as {
        answer?: string;
        error?: string;
        ai_fallback?: boolean;
        evidences?: KnowledgeEvidence[];
        calendar_draft?: CalendarEventDraft;
        cloud_tool_draft?: CloudDraftPayload;
        connections?: ConnectionState;
        connection_errors?: MailsResponse["errors"];
        custom_widget?: { name: string; url: string };
        app_shortcut?: { keyword: string; target: string };
        mode?: ConversationTurnMode;
        conversation_feature_active?: boolean;
      };
      if (!res.ok) throw new Error(json.error ?? `Copilot HTTP ${res.status}`);
      if (typeof json.conversation_feature_active === "boolean") {
        setConversationRuntimeActive(json.conversation_feature_active);
      }
      if (json.connections && mailChange === mailChangeRef.current) {
        lastDiagnosedMailRequestRef.current = mailRequestIdRef.current;
        const diagnosed = json.connections;
        setConnections((previous) => previous?.mock ? { ...diagnosed, mock: true } : diagnosed);
        setErrors((previous) => {
          const next = { ...previous };
          delete next.google;
          delete next.outlook;
          delete next.naver;
          delete next.kakao;
          delete next.notion;
          Object.assign(next, json.connection_errors);
          return Object.keys(next).length ? next : undefined;
        });
      }
      if (json.calendar_draft) {
        setCalendarDraft(json.calendar_draft);
        setCloudWriteApproval(null);
        setCalendarReconnectRequired(false);
      }
      if (json.cloud_tool_draft) {
        setCloudToolDraft(json.cloud_tool_draft);
        setCloudWriteApproval(null);
      }
      if (json.custom_widget) {
        const newW: CustomWidgetConfig = {
          id: `cw-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          name: json.custom_widget.name,
          url: json.custom_widget.url,
          createdAt: new Date().toISOString(),
        };
        setCustomWidgets((prev) => {
          const next = [...prev.filter((w) => w.url !== newW.url && w.name !== newW.name), newW];
          saveLS(LS_CUSTOM_WIDGETS, next);
          return next;
        });
        showToast(`'${newW.name}' 사이트가 [휴식·도구] 위젯으로 등록되었습니다.`);
      }
      if (json.app_shortcut) {
        const newS: AppShortcut = {
          id: `sc-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          keyword: json.app_shortcut.keyword,
          target: json.app_shortcut.target,
          enabled: true,
        };
        setAppShortcuts((prev) => {
          const next = [...prev.filter((s) => s.keyword !== newS.keyword), newS];
          saveLS(LS_APP_SHORTCUTS, next);
          return next;
        });
        showToast(`'${newS.keyword}' 바로가기 레시피가 등록되었습니다.`);
      }
      let finalAnswer = json.answer ?? "응답이 지연되고 있습니다. 잠시 후 다시 물어봐 주세요.";
      let isFallback = json.ai_fallback;
      let finalEvidences = json.evidences;

      // 업무 데이터로 만든 서버 규칙 브리핑은 보존한다. 대화 폴백이나 빈 답변만 로컬 모델로 보강한다.
      if (shouldUseChromeCanaryAfterServer({
        aiFallback: json.ai_fallback,
        answer: json.answer,
        mode: json.mode,
      })) {
        const localAnswer = await tryChromeCanaryFallback(
          question,
          conversationHistory,
          merged,
          json.mode
        );
        if (localAnswer) {
          finalAnswer = localAnswer;
          isFallback = false;
          // 서버 RAG 근거는 온디바이스 모델이 실제로 소비하지 않았으므로 함께 표시하지 않는다.
          finalEvidences = undefined;
        }
      }

      if (persistToFeed) {
        const message = attachTurn({
          role: "ai", text: finalAnswer, fallback: isFallback, evidences: finalEvidences, mode: json.mode,
        }, turn);
        setCopilotMessages((prev) => [...prev, message]);
      }
      speakVoiceResponse(finalAnswer);
      return finalAnswer;
    } catch (error) {
      if (error instanceof AiJobPendingError) {
        if (persistToFeed) setCopilotMessages((previous) => [...previous, { role: "ai", text: error.message }]);
        return error.message;
      }
      // 네트워크·서버 오류에서도 정적 메시지보다 브라우저 로컬 모델을 우선한다.
      const localAnswer = await tryChromeCanaryFallback(
        question,
        conversationHistory,
        merged,
        options?.explicitMode === "talk" ? "social" : "work"
      );
      if (localAnswer) {
        if (persistToFeed) {
          const message = attachTurn({ role: "ai", text: localAnswer, fallback: false }, turn);
          setCopilotMessages((prev) => [...prev, message]);
        }
        speakVoiceResponse(localAnswer);
        return localAnswer;
      }
      const failMsg = "앗, 대답을 놓쳤어요. 잠시 후 다시 물어봐 주세요.";
      if (persistToFeed) {
        setCopilotMessages((prev) => [
          ...prev,
          { role: "ai", text: failMsg },
        ]);
      }
      speakVoiceResponse(failMsg);
      return failMsg;
    } finally {
      if (trackGlobalBusy) setCopilotBusy(false);
    }
  }
  askCopilotRef.current = askCopilot;

  async function prepareCloudWrite(request: CloudWriteRequest) {
    if (cloudWriteBusy) return;
    setCloudWriteBusy(true);
    try {
      const idempotencyKey = globalThis.crypto.randomUUID();
      const response = await fetch("/api/cloud-tools/approvals", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...request,
          idempotencyKey,
          timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "Asia/Seoul",
        }),
      });
      const result = (await response.json().catch(() => ({}))) as {
        error?: string;
        approval?: Omit<CloudWriteApproval, "input">;
      };
      if (!response.ok || !result.approval) throw new Error(result.error ?? `HTTP ${response.status}`);
      setCloudWriteApproval({ ...request, ...result.approval });
      showToast("외부 변경 내용을 확인한 뒤 최종 승인해 주세요.");
    } catch (error) {
      const message = error instanceof Error ? error.message : "외부 쓰기 승인을 준비하지 못했습니다.";
      showToast(message);
    } finally {
      setCloudWriteBusy(false);
    }
  }

  async function executeCloudWrite() {
    if (!cloudWriteApproval || cloudWriteBusy) return;
    setCloudWriteBusy(true);
    try {
      const response = await fetch("/api/cloud-tools", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          toolId: cloudWriteApproval.toolId,
          input: cloudWriteApproval.input,
          approvalToken: cloudWriteApproval.token,
          idempotencyKey: cloudWriteApproval.idempotencyKey,
          timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "Asia/Seoul",
        }),
      });
      const result = (await response.json().catch(() => ({}))) as {
        error?: string;
        reconnectRequired?: boolean;
        execution?: {
          result?: {
            summary?: string;
            sources?: Array<{ label: string; url?: string }>;
          };
        };
      };
      if (!response.ok) {
        if (result.reconnectRequired) setCalendarReconnectRequired(true);
        throw new Error(result.error ?? `HTTP ${response.status}`);
      }
      const summary = result.execution?.result?.summary ?? "외부 서비스 변경을 완료했습니다.";
      const links = (result.execution?.result?.sources ?? [])
        .filter((source) => source.url)
        .map((source) => `[${source.label}](${source.url})`)
        .join(" · ");
      setCopilotMessages((previous) => [
        ...previous,
        { role: "ai", text: `${summary}${links ? `\n\n${links}` : ""}` },
      ]);
      if (cloudWriteApproval.toolId === "calendar.event_create") {
        setCalendarDraft(null);
        if (cloudToolDraft?.kind === "calendar_event") setCloudToolDraft(null);
      } else if (cloudWriteApproval.toolId === "drive.report_save") {
        if (cloudToolDraft?.kind === "report") setCloudToolDraft(null);
      }
      setCloudWriteApproval(null);
      setCalendarReconnectRequired(false);
      showToast("승인한 외부 변경을 완료했습니다.");
    } catch (error) {
      const message = error instanceof Error ? error.message : "외부 서비스 변경에 실패했습니다.";
      setCopilotMessages((previous) => [...previous, { role: "ai", text: `오류: ${message}` }]);
      showToast(message);
    } finally {
      setCloudWriteBusy(false);
    }
  }

  async function handleFileUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;

    if (file.size > 2 * 1024 * 1024) {
      showToast("모바일 데이터와 저장 공간을 위해 2MB 이하 문서만 업로드할 수 있어요.");
      e.target.value = "";
      return;
    }

    setUploadBusy(true);
    try {
      const form = new FormData();
      form.append("file", file);
      form.append("saveToDrive", saveToDrive.toString());

      const res = await fetch("/api/upload", {
        method: "POST",
        body: form,
      });

      if (!res.ok) {
        const error = await res.json();
        showToast("앗, 파일을 받다가 놓쳤어요 (" + (error.error || "원인을 알 수 없어요") + "). 다시 한 번 건네주세요!");
        return;
      }

      // 원칙 4(부분 실패 허용): Drive 저장이 안 돼도 항목 등록은 성공 — driveNotice로 상황만 알린다
      const json = (await res.json()) as {
        doc: UnifiedData;
        driveSaved?: boolean;
        driveNotice?: string;
      };
      setManualItems((prev) => [json.doc, ...prev]);
      showToast(json.driveNotice ?? `'${file.name}' 잘 받았어요! 금방 살펴볼게요.`);
      classifyManualItem(json.doc);
    } catch (err) {
      const message = err instanceof Error && err.message ? err.message : "원인은 아직 찾는 중이에요";
      showToast(`앗, 파일을 옮기다 살짝 엎질렀어요 (${message}). 한 번만 다시 부탁드려요!`);
    } finally {
      setUploadBusy(false);
      if (fileInputRef.current) {
        fileInputRef.current.value = "";
      }
    }
  }

  // ── 자동화 규칙 ─────────────────────────────
  async function addRule() {
    const text = ruleInput.trim();
    if (!text) return;
    setRuleBusy(true);
    try {
      const res = await fetch("/api/rules/parse", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text }),
      });
      const json = (await res.json()) as { rule?: AutomationRule; error?: string };
      if (!json.rule) throw new Error(json.error);
      setRules((prev) => [
        ...prev,
        { ...json.rule!, id: json.rule!.id ?? `rule-${Date.now()}-${Math.random().toString(36).slice(2, 7)}` },
      ]);
      setRuleInput("");
      showToast(`규칙 접수! ${FIELD_LABEL[json.rule.field]}에 '${json.rule.value}' → ${ACTION_LABEL[json.rule.action]}`);
    } catch (err) {
      showToast(err instanceof Error && err.message ? err.message : "앗, 레시피를 못 알아들었어요. 조금 다르게 말씀해 주실래요?");
    } finally {
      setRuleBusy(false);
    }
  }

  // ── 연동 관리 ───────────────────────────────
  async function connectPath(route: string, path: string) {
    if (!path.trim()) {
      showToast("폴더 경로를 입력해 주세요");
      return;
    }
    const res = await fetch(`/api/auth/${route}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "connect", path: path.trim() }),
    });
    const json = (await res.json()) as { error?: string };
    if (!res.ok) {
      showToast(json.error ?? "앗, 연결이 잘 안 됐어요. 잠시 후 다시 시도해 주세요.");
      return;
    }
    showToast("연결 완료! 이제 여기 소식도 챙겨올게요.");
    mailChangeRef.current++;
    void fetchMails(true);
  }

  async function disconnect(route: string, method: "POST" | "DELETE" = "POST") {
    const mailbox = route.startsWith("mail/") || route === "google/signin" || route === "outlook";
    if (mailbox) {
      if (mailDisconnectRef.current) {
        return;
      }
      mailDisconnectRef.current = true;
      setDisconnectingMail(route);
    }
    try {
      const res = await fetch(`/api/auth/${route}`, {
        method,
        headers: { "Content-Type": "application/json" },
        body: method === "POST" ? JSON.stringify({ action: "disconnect" }) : undefined,
      });
      if (!res.ok) {
        showToast("연결을 해제하지 못했습니다. 잠시 후 다시 시도해 주세요.");
        return;
      }
      if (route === "google/signin") {
        if (youtubeSubscriptionKey) {
          saveSubscriptions(youtubeSubscriptionKey, null);
        }
        setConnections((current) => current ? { ...current, google: false, googleEmail: undefined } : current);
        signupSites.forget("google");
      } else if (route === "outlook") {
        signupSites.forget("outlook");
      } else {
        const mailProvider = IMAP_MAIL_PROVIDER_IDS.find((id) => route === `mail/${id}`);
        if (mailProvider) {
          signupSites.forget(mailProvider);
        }
      }
      mailChangeRef.current++;
      showToast("연결을 풀어뒀어요. 언제든 다시 부르세요.");
      await fetchMails(true);
    } catch {
      showToast("연결 해제 결과를 확인하지 못했습니다. 네트워크를 확인하고 다시 시도해 주세요.");
    } finally {
      if (mailbox) {
        mailDisconnectRef.current = false;
        setDisconnectingMail(null);
      }
    }
  }

  /** @returns 성공 여부 — 호출부(ConnectionsSection)가 입력값 초기화를 결정한다 */
  async function connectNotion(token: string, dbId: string): Promise<boolean> {
    const res = await fetch("/api/auth/notion", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "connect", token, dbId }),
    });
    const json = (await res.json()) as { error?: string };
    if (!res.ok) {
      showToast(json.error ?? "앗, Notion과 연결이 잘 안 됐어요 — 토큰과 Database ID를 한 번만 확인해 주세요.");
      return false;
    }
    showToast("Notion 연결 완료! 태스크 모시러 갑니다.");
    mailChangeRef.current++;
    void fetchMails(true);
    return true;
  }

  /** @returns 성공 여부 — 호출부(MailAccountCard)가 입력값 초기화를 결정한다 */
  async function connectMail(
    provider: ImapMailProviderId,
    email: string,
    password: string
  ): Promise<boolean> {
    const label = IMAP_MAIL_PROVIDERS[provider].label;
    let result: { success?: boolean; email?: string; error?: string };
    setConnectingMail(provider);
    try {
      const res = await fetch(`/api/auth/mail/${provider}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "connect", email, password }),
      });
      result = await res.json();
      if (!res.ok || result?.success !== true || typeof result.email !== "string" || !result.email.trim()) {
        showToast(typeof result?.error === "string" && result.error ? result.error : `${label} 연결 결과를 확인하지 못했습니다. 다시 시도해 주세요.`);
        return false;
      }
    } catch {
      showToast(`${label} 연결 결과를 확인하지 못했습니다. 네트워크를 확인하고 다시 시도해 주세요.`);
      return false;
    } finally {
      setConnectingMail(null);
    }
    mailChangeRef.current++;
    setConnections((current) => current ? { ...current, [provider]: true, [`${provider}Email`]: result.email } : current);
    setErrors((previous) => {
      if (!previous?.[provider]) {
        return previous;
      }
      const next = { ...previous };
      delete next[provider];
      return Object.keys(next).length ? next : undefined;
    });
    showToast(`${label} 연결 완료! 받은 메일을 챙겨올게요.`);
    void fetchMails(true);
    return true;
  }

  async function addLocalDocFolder(path: string): Promise<boolean> {
    if (!path.trim()) {
      showToast("폴더 경로를 알려주세요");
      return false;
    }
    const res = await fetch("/api/auth/local-doc", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "connect", path: path.trim() }),
    });
    const json = (await res.json()) as { error?: string };
    if (!res.ok) {
      showToast(json.error ?? "앗, 폴더를 못 담았어요. 경로를 확인해 주세요.");
      return false;
    }
    showToast("폴더 추가 완료! 이 폴더도 챙겨볼게요.");
    mailChangeRef.current++;
    void fetchMails(true);
    return true;
  }

  async function removeLocalDocFolder(path: string) {
    await fetch("/api/auth/local-doc", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "disconnect", path }),
    });
    showToast("폴더 연결을 풀어뒀어요.");
    mailChangeRef.current++;
    void fetchMails(true);
  }

  // ── 브라우저 폴더 연동 (File System Access API) ──
  async function connectBrowserFolder(kind: BrowserFolderKind) {
    try {
      const name = await pickBrowserFolder(kind);
      if (!name) return; // 사용자가 선택 취소
      showToast(`'${name}' 폴더를 이 브라우저에서 챙겨볼게요!`);
      void scanBrowser();
    } catch (err) {
      showToast(err instanceof Error && err.message ? err.message : "앗, 폴더가 안 열리네요. 다시 시도해 주세요.");
    }
  }

  async function disconnectBrowserFolder(key: string) {
    await removeBrowserFolder(key);
    showToast("브라우저 폴더 연결을 풀어뒀어요.");
    void scanBrowser();
  }

  async function regrantBrowserFolders() {
    await requestBrowserPermissions();
    void scanBrowser();
  }

  /** 네이티브 폴더 선택 (Windows 전용) — @returns 선택한 경로, 취소/실패 시 null */
  async function pickFolder(): Promise<string | null> {
    try {
      const res = await fetch("/api/util/select-folder");
      const json = (await res.json()) as { path?: string; error?: string };
      if (json.path) return json.path;
      if (json.error) showToast(json.error);
      return null;
    } catch {
      showToast("폴더 선택 창이 안 열리네요. 경로를 직접 적어 주시면 챙겨볼게요.");
      return null;
    }
  }


  async function exportLlmDigest() {
    const res = await fetch("/api/tasks/llm-digest", { method: "POST" });
    const json = (await res.json().catch(() => ({}))) as { message?: string; error?: string };
    showToast(json.message ?? json.error ?? `서버가 잠시 말이 없네요 (HTTP ${res.status}). 조금 뒤 다시 시도해 주세요.`);
  }

  function toggleExpand(id: string) {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  const dynamicLoadingSteps = useMemo(
    () =>
      isHydrated
        ? getDynamicCafeSteps({ taskCount: merged.length, urgentCount, type: "loading" })
        : ["coffeeTide를 준비하고 있어요…"],
    [isHydrated, merged.length, urgentCount]
  );
  const dynamicCopilotSteps = useMemo(
    () => getDynamicCafeSteps({ taskCount: merged.length, urgentCount, type: "copilot" }),
    [merged.length, urgentCount]
  );
  const dynamicPasteSteps = useMemo(
    () => getDynamicCafeSteps({ taskCount: merged.length, urgentCount, type: "paste" }),
    [merged.length, urgentCount]
  );

  // ── 렌더링 ─────────────────────────────────
  if (phase === "loading") {
    return <NewYearLoading steps={dynamicLoadingSteps} />;
  }

  if (showGuestIntro && !authUserEmail) {
    const finishIntro = () => {
      if (!saveLS(LS_GUEST_INTRO_SEEN, true)) {
        console.warn("소개 영상 시청 여부를 저장하지 못했습니다.");
      }
      setShowGuestIntro(false);
    };
    return (
      <main className={styles.guestIntro}>
        <video
          src="/coffeeTide.mp4"
          aria-label="coffeeTide 소개 영상"
          autoPlay
          muted
          playsInline
          controls
          onEnded={finishIntro}
          onError={() => setShowGuestIntro(false)}
        />
        <button type="button" onClick={finishIntro}>건너뛰기</button>
      </main>
    );
  }

  if (phase === "landing") {
    return (
      <main className={styles.landing}>
        <div className={styles.landingCard}>
          <div className={styles.landingEmoji}>
            <IcedAmericano size={72} />
          </div>
          <h1 className={styles.landingTitle}>
            coffee<span>Tide</span>
          </h1>
          <p className={styles.landingDesc}>
            커피 한 잔 하면서 오늘을 정리하는 AI 업무 비서예요.
            <br />
            Google 계정으로 동기화하거나, 게스트로 가볍게 시작할 수 있어요.
          </p>
          <div className={styles.landingActions}>
            <GoogleIdentityButton
              clientId={GOOGLE_IDENTITY_CLIENT_ID}
              busy={authBusy}
              onBusyChange={setAuthBusy}
              onSuccess={finishGoogleIdSignIn}
              onError={(message) => setAuthError(message || undefined)}
            />
            <a className={styles.landingGuestBtn} href="/api/auth/signin">
              게스트로 입장
            </a>
          </div>
          {authError && <p className={styles.authError}>{authError}</p>}
          <p className={styles.landingHint}>
            Google 로그인은 CoffeeTide 화면에서 안전하게 처리돼요. Gmail·Calendar·Drive는 입장 후 별도로 연결할 수 있어요.
          </p>
          <p className={styles.landingPrivacy}>
            로그인 전에 계정 정보 처리에 관한 <a href="/privacy">개인정보처리방침</a>을 확인해 주세요.
          </p>
        </div>
      </main>
    );
  }

  const loadingMails = !mailLoaded && !fetchFailed && !sessionExpired;
  const googleStatus = !connections ? (loadingMails ? "checking" : "unavailable")
    : connections.google ? "connected"
    : errors?.google ? "unavailable"
    : "disconnected";
  const isAnyConnected =
    (connections ? Object.values(connections).some((v) => v === true) : false) ||
    browserFolders.length > 0;
  const browserObsidian = browserFolders.find((f) => f.kind === "obsidian");
  const browserDocs = browserFolders.filter((f) => f.kind === "local_doc");
  const browserLlm = browserFolders.find((f) => f.kind === "llm");
  const browserNeedsPermission = browserFolders.some((f) => f.permission === "prompt");

  function renderItem(item: ProcessedData & { overdue: number }) {
    return (
      <TaskItemCard
        key={item.id}
        item={item}
        busy={busyIds.has(item.id)}
        contentExpanded={expanded.has(item.id)}
        onToggleContent={() => toggleExpand(item.id)}
        workNoteOpen={openWorkNoteId === item.id}
        onToggleWorkNote={() => setOpenWorkNoteId((prev) => (prev === item.id ? null : item.id))}
        workNote={workNotes[item.id] || ""}
        onChangeWorkNote={(note) => handleSaveWorkNote(item.id, note)}
        subTasks={subTasksMap[item.id] ?? []}
        onAddSubTask={(title) => handleAddSubTask(item.id, title)}
        onToggleSubTask={(subId) => handleToggleSubTask(item.id, subId)}
        onRemoveSubTask={(subId) => handleRemoveSubTask(item.id, subId)}
        canCaptureObsidian={Boolean(connections?.obsidian || browserObsidian)}
        canCaptureNotion={Boolean(connections?.notion)}
        onSetStatus={(status) => setLocalStatus(item.id, status)}
        onDelete={() => deleteLocal(item.id)}
        onReplyDraft={() => void replyDraft(item)}
        onCompleteExternal={() => void completeExternal(item)}
        onCapture={(target) => void capture(item, target)}
        onDismiss={() => dismissItem(item.id)}
        rawContentOpen={openRawContentId === item.id}
        onToggleRawContent={() => void handleToggleRawContent(item.id, item.rawContent)}
        rawText={loadedRawTexts[item.id]}
      />
    );
  }

  return (
    <main
      className={`${styles.page} ${compactMode ? styles.pageCompact : ""}`}
      data-compact-tab={activeCompactTab}
    >
      <HeaderControls
        key={userScope ?? "guest"}
        onDriveOwner={setDriveOwner}
        theme={theme}
        onLogoutHandoff={() => void handleLogoutHandoff()}
        showConn={Boolean(showConn)}
        onToggleConn={() => setShowConn((v) => !v)}
        onToggleCanvas={handleToggleCanvas}
        isCanvasOpen={isCanvasOpen}
        canvasEnabled={canvasEnabled}
        onOpenArchive={handleOpenArchive}
      />

      {handoffRestoredInfo && (
        <div className={styles.handoffBanner}>
          <div className={styles.handoffBannerContent}>
            <span>
              <b>지난 퇴근 보존 상태 복원:</b> {handoffRestoredInfo.savedAt} 퇴근 시 기록된 업무 ({handoffRestoredInfo.pendingCount}건) 및 UI 상태가 그대로 유지되었습니다.
            </span>
          </div>
          <button
            type="button"
            className={styles.handoffBannerBtn}
            onClick={acknowledgeHandoff}
          >
            확인 ✕
          </button>
        </div>
      )}

      {phase === "ready" && <AiJobRecovery key={userScope} scope={userScope ?? "guest"} canOpenCanvas={canvasEnabled} onOpen={(job) => {
        const result = job.result || {};
        if (job.kind === "canvas") {
          setCanvasPopout(false);
          const tasks = Array.isArray(result.extractedTasks)
            ? result.extractedTasks.map((task) => `- [ ] ${String((task as { title?: string }).title || "할 일")}`).join("\n")
            : "";
          handleOpenInCanvas(String(result.content || "") + (tasks ? `\n\n## 추출된 할 일\n${tasks}` : ""), job.question);
          return;
        }
        openWorkspaceTab("copilot");
        setWelcomeCardCollapsed(true);
        setCopilotMessages((previous) => [...previous,
          { role: "user", text: job.question },
          { role: "ai", text: String(result.answer || "응답을 불러오지 못했습니다."),
            fallback: result.ai_fallback === true,
            evidences: result.evidences as KnowledgeEvidence[] | undefined,
            mode: result.mode as ConversationTurnMode | undefined },
        ]);
        if (result.calendar_draft) {
          setCalendarDraft(result.calendar_draft as CalendarEventDraft);
          setCloudWriteApproval(null);
          setCalendarReconnectRequired(false);
        }
        if (result.cloud_tool_draft) {
          setCloudToolDraft(result.cloud_tool_draft as CloudDraftPayload);
          setCloudWriteApproval(null);
        }
        showToast("저장된 답변을 AI 대화에 불러왔습니다.");
      }} />}

      {integrationError && (
        <div
          className={styles.errorBanner}
          style={{ borderColor: "var(--err)", color: "var(--err)", background: "rgba(255,80,80,0.08)" }}
        >
          {integrationError}{" "}
          <button
            className={styles.btn}
            style={{ padding: "2px 10px", fontSize: "0.76rem" }}
            onClick={() => {
              setIntegrationError(null);
              setShowConn(true);
            }}
          >
            설정 열기
          </button>
          <button
            className={styles.btn}
            style={{ padding: "2px 10px", fontSize: "0.76rem", marginLeft: "6px" }}
            onClick={() => setIntegrationError(null)}
          >
            닫기
          </button>
        </div>
      )}

      {loadingMails && (
        <div className={styles.connNote} role="status">
          연동한 서비스의 소식을 가져오는 중입니다. 먼저 업무를 추가할 수 있어요.
        </div>
      )}
      {sessionExpired && (
        <div
          className={styles.errorBanner}
          style={{ borderColor: "var(--warn)", color: "var(--warn)", background: "rgba(255,180,84,0.08)" }}
        >
          자리를 오래 비우셨네요 — 세션이 만료됐어요. 화면의 내용은 그대로 있으니, 준비되시면 다시
          입장해 주세요.{" "}
          <button
            className={styles.btn}
            style={{ padding: "2px 10px", fontSize: "0.76rem" }}
            onClick={() => {
              stopMailSync();
              setPhase("landing");
            }}
          >
            다시 입장하기
          </button>
        </div>
      )}
      {fetchFailed && !sessionExpired && (
        <div
          className={styles.errorBanner}
          style={{ borderColor: "var(--warn)", color: "var(--warn)", background: "rgba(255,180,84,0.08)" }}
        >
          외부 소식은 잠시 못 가져왔어요. 직접 추가·붙여넣기·바리스타는 그대로 쓸 수 있어요.{" "}
          <button
            className={styles.btn}
            style={{ padding: "2px 10px", fontSize: "0.76rem" }}
            onClick={() => void fetchMails(true)}
          >
            다시 가져오기
          </button>
        </div>
      )}
      {errors && Object.keys(errors).length > 0 && (
        <div className={styles.errorBanner}>
          몇 군데서 소식을 못 받아왔어요 (나머지는 멀쩡해요):{" "}
          {Object.entries(errors)
            .map(([k, v]) => `${ERROR_SOURCE_LABELS[k] ?? k}: ${v}`)
            .join(" · ")}{" "}
          <button
            className={styles.btn}
            style={{ padding: "2px 10px", fontSize: "0.76rem" }}
            onClick={() => setShowConn(true)}
          >
            설정에서 재연동
          </button>{" "}
          그동안 직접 추가·붙여넣기는 계속 쓸 수 있어요.
        </div>
      )}
      {aiError && (
        <div className={styles.errorBanner} style={{ borderColor: "var(--warn)", color: "var(--warn)", background: "rgba(255,180,84,0.08)" }}>
          AI가 잠깐 자리를 비워서, 제 감(로컬 규칙)으로 분류해뒀어요.
        </div>
      )}
      {browserNeedsPermission && (
        <div
          className={styles.errorBanner}
          style={{ borderColor: "var(--accent)", color: "var(--text)", background: "var(--accent-dim)" }}
        >
          연동해둔 로컬 폴더의 브라우저 접근 권한이 만료됐어요.{" "}
          <button
            className={styles.btn}
            style={{ padding: "2px 10px", fontSize: "0.76rem" }}
            onClick={regrantBrowserFolders}
          >
            다시 허용
          </button>
        </div>
      )}

      {/* 업무 흐름과 휴식 도구를 분리하는 주 탐색 */}
      {isWorkspaceTabMode && (
        <div
          className={`${styles.compactTabDock} ${plusOpen ? styles.compactTabDockBehindComposerMenu : ""}`}
        >
          <nav
            ref={workspaceTabBarRef}
            className={styles.compactTabBar}
            role="tablist"
            aria-label="CoffeeTide 작업 공간"
            onKeyDown={handleTabKeyDown}
            onPointerDown={handleWorkspaceTabPointerDown}
            onPointerMove={handleWorkspaceTabPointerMove}
            onPointerUp={handleWorkspaceTabPointerUp}
            onPointerCancel={resetWorkspaceTabGesture}
            onLostPointerCapture={resetWorkspaceTabGesture}
            onClickCapture={handleWorkspaceTabClickCapture}
          >
          <button
            id="tab-todo"
            type="button"
            role="tab"
            aria-selected={activeCompactTab === "todo"}
            aria-controls="panel-todo"
            tabIndex={activeCompactTab === "todo" ? 0 : -1}
            aria-label={`오늘 업무${todoTabSignal ? ", 새 완료 알림 있음" : ""}`}
            data-workspace-tab="todo"
            className={`${styles.compactTabBtn} ${activeCompactTab === "todo" ? styles.compactTabBtnActive : ""} ${
              dragHoverWorkspaceTab === "todo" ? styles.compactTabBtnDragHover : ""
            }`}
            onClick={() => openWorkspaceTab("todo")}
          >
            <UiIcon name="tasks" />
            <span className={todoTabSignal ? styles.compactTabLabelSignal : undefined}>오늘 업무</span>
            {activeCount > 0 && <span className={styles.compactTabBadge}>{activeCount}</span>}
          </button>
          <button
            id="tab-copilot"
            type="button"
            role="tab"
            aria-selected={activeCompactTab === "copilot"}
            aria-controls="panel-copilot"
            tabIndex={activeCompactTab === "copilot" ? 0 : -1}
            aria-label={`AI 바리스타${unreadQaKeys.size > 0 || sparkTabSignal ? ", 새 응답 있음" : ""}`}
            data-workspace-tab="copilot"
            className={`${styles.compactTabBtn} ${activeCompactTab === "copilot" ? styles.compactTabBtnActive : ""} ${
              dragHoverWorkspaceTab === "copilot" ? styles.compactTabBtnDragHover : ""
            }`}
            onClick={() => openWorkspaceTab("copilot")}
            style={{ position: "relative" }}
          >
            <UiIcon name="coffee" />
            <span
              className={unreadQaKeys.size > 0 || sparkTabSignal ? styles.compactTabLabelSignal : undefined}
            >
              {copilotConfig.baristaName || "AI 바리스타"}
            </span>
            {unreadQaKeys.size + (sparkTabSignal ? 1 : 0) > 0 && (
              <span className={styles.compactTabBadge}>{unreadQaKeys.size + (sparkTabSignal ? 1 : 0)}</span>
            )}
            <BaristaIdleCompanion
              key={userScope ?? "guest"}
              showLauncher={activeCompactTab === "copilot"}
              storyScope={userScope ?? "guest"}
              storyTaskTitles={storyTaskTitles}
              storyCompletedTaskTitles={storyCompletedTaskTitles}
              aiProvider={copilotConfig.aiProvider}
              presetId={baristaStory?.presetId ?? copilotConfig.presetId}
              baristaName={copilotConfig.baristaName || "AI 바리스타"}
              onOpenCopilot={() => {
                openWorkspaceTab("copilot");
                setTimeout(() => {
                  const composer = document.querySelector<HTMLTextAreaElement>('textarea[aria-label*="질문 입력"]');
                  composer?.focus();
                }, 200);
              }}
              onSendMessage={async (msg, previousTurn, history, desktopOptions) => {
                return await askCopilot(msg, {
                  explicitMode: desktopOptions?.mode ?? "talk",
                  actionChannel: desktopOptions?.source,
                  persistToFeed: false,
                  trackGlobalBusy: false,
                  isolatedHistory: history !== undefined,
                  localHistory: history ?? (previousTurn
                    ? [
                        { role: "user", text: previousTurn.userText },
                        { role: "assistant", text: previousTurn.aiText },
                      ]
                    : undefined),
                });
              }}
              enabled={true}
              desktopPipEnabled={desktopPipEnabled}
            />
          </button>
          <button
            id="tab-widgets"
            type="button"
            role="tab"
            aria-selected={activeCompactTab === "widgets"}
            aria-controls="panel-widgets"
            tabIndex={activeCompactTab === "widgets" ? 0 : -1}
            aria-label={`휴식·도구${widgetTabSignal ? ", 새 알림 있음" : ""}`}
            data-workspace-tab="widgets"
            className={`${styles.compactTabBtn} ${activeCompactTab === "widgets" ? styles.compactTabBtnActive : ""} ${
              dragHoverWorkspaceTab === "widgets" ? styles.compactTabBtnDragHover : ""
            }`}
            onClick={() => openWorkspaceTab("widgets")}
          >
            <UiIcon name="widgets" />
            <span className={widgetTabSignal ? styles.compactTabLabelSignal : undefined}>휴식·도구</span>
            {activeWidget && <span className={styles.compactTabDot} title="열린 도구가 있음" />}
          </button>
          </nav>
          {activeCollapsedAudioPlayer && (
            <button
              type="button"
              className={styles.compactAudioFocusBtn}
              onClick={() => {
                window.dispatchEvent(
                  new CustomEvent("coffeetide:audio-player-expand", {
                    detail: { instanceId: activeCollapsedAudioPlayer.instanceId },
                  })
                );
              }}
              aria-label="오디오 조작 막대 펼치기"
            >
              <UiIcon name="headphones" size={18} />
              <span
                className={`${styles.compactAudioFocusPulse} ${
                  activeCollapsedAudioPlayer.isPlaying ? styles.compactAudioFocusPulsePlaying : ""
                }`}
                aria-hidden="true"
              />
              <span className={styles.compactAudioFocusTitle} role="tooltip">
                {activeCollapsedAudioPlayer.title}
              </span>
            </button>
          )}
        </div>
      )}

      <div className={`${styles.grid} ${styles.dashboardGrid}`}>
        {/* 🧩 widgets 패널 (KST 맞춤 추천 스트립 + 확장형 빠른 위젯 도구함) */}
        <div
          id="panel-widgets"
          role="tabpanel"
          aria-labelledby="tab-widgets"
          hidden={activeCompactTab !== "widgets"}
          className={`${styles.widgetsPanelWrapper} ${styles.areaWidgets} ${
            activeCompactTab !== "widgets" ? styles.compactPanelHidden : ""
          }`}
        >
          {/* 💡 KST 시간대별 맞춤 추천 스트립 */}
          <div style={{ marginBottom: compactMode ? 4 : 12 }}>
            <ContextualRecStrip onNotify={notifyFromWidget} userScope={userScope} />
          </div>

          {/* 🧩 확장형 빠른 위젯 바 (Widget Toolbar) */}
          <div ref={widgetBarRef} className={styles.widgetBarSection}>
            <WidgetLibrary
              key={userScope ?? "guest"}
              activeWidget={activeWidget}
              customWidgets={customWidgets}
              commuteEnabled={commuteConfig.enabled}
              userScope={userScope}
              onSelect={handleSelectWidget}
            />
            {activeWidget === "weather" && (
              <div className={styles.widgetPanel}>
                <WeatherWidget
                  weather={weatherData}
                  enabled={weatherEnabled}
                  onEnableLocation={enableWeatherLocation}
                  onRefreshWeather={() => {
                    if (!weatherCoords) return;
                    void fetchWeatherData(weatherCoords.lat, weatherCoords.lon).then((weather) => {
                      if (weather) {
                        setWeatherData(weather);
                        showToast("실시간 날씨 정보가 갱신되었습니다.");
                      } else {
                        showToast("날씨 정보를 갱신하지 못했어요. 잠시 후 다시 시도해 주세요.");
                      }
                    });
                  }}
                />
              </div>
            )}
            {activeWidget === "finance" && (
              <div className={styles.widgetPanel}>
                <FinanceWidget
                  finance={financeData}
                  loading={financeBusy}
                  stale={financeMeta.stale}
                  missing={financeMeta.missing}
                  warnings={financeMeta.warnings}
                  onRefresh={() => {
                    void fetchFinanceData(true).then((success) => {
                      showToast(
                        success
                          ? "환율·금리 정보가 갱신되었습니다."
                          : "환율·금리 정보를 확인하지 못했어요. API 설정을 확인해 주세요."
                      );
                    });
                  }}
                />
              </div>
            )}
            {activeWidget === "commute" && commuteConfig.enabled && (
              <div className={styles.widgetPanel}>
                <CommuteCard
                  homeStation={commuteConfig.homeStation || "서울역"}
                  workStation={commuteConfig.workStation || "수원역"}
                  transportType={commuteConfig.transportType || "public"}
                  homeCoords={commuteConfig.homeCoords}
                  workCoords={commuteConfig.workCoords}
                  homeStop={commuteConfig.homeStop}
                  workStop={commuteConfig.workStop}
                  timetables={commuteTimetables}
                  onOpenSettings={() => setShowConn(true)}
                />
              </div>
            )}
            <div className={styles.widgetPanel} hidden={activeWidget !== "timer"}>
              <TimerWidget
                onCompleteToast={notifyFromWidget}
                isExpanded={activeCompactTab === "widgets" && activeWidget === "timer"}
                onRequestExpand={() => {
                  revealWidget();
                  setActiveWidget("timer");
                  openWorkspaceTab("widgets");
                }}
              />
            </div>
            {activeWidget === "calc" && (
              <div className={styles.widgetPanel}>
                <CalculatorWidget />
              </div>
            )}
            {activeWidget === "shortcuts" && (
              <div className={styles.widgetPanel}>
                <ShortcutsWidget
                  shortcuts={appShortcuts}
                  onError={showToast}
                  onOpenYouTubeBundle={() => {
                    revealWidget();
                    setActiveWidget("youtube");
                  }}
                />
              </div>
            )}
            {(activeWidget === "youtube" || activeWidget === "youtube-subscriptions") && (
              <div className={styles.widgetPanel}>
                <YouTubeBundleWidget
                  key={`${activeWidget}:${youtubeSubscriptionKey ?? userScope ?? "guest"}`}
                  subscriptionView={activeWidget === "youtube-subscriptions" ? youtubeSync : undefined}
                  onNotify={notifyFromWidget}
                  userScope={userScope}
                  subscriptionKey={youtubeSubscriptionKey}
                  googleStatus={googleStatus}
                />
              </div>
            )}
            {activeWidget === "social" && (
              <div className={styles.widgetPanel}>
                <SocialBundleWidget key={userScope ?? "guest"} userScope={userScope} customWidgets={customWidgets} onNotify={notifyFromWidget} />
              </div>
            )}
            {activeWidget === "signup-sites" && (
              <div className={styles.widgetPanel}>
                <SignupSitesWidget view={signupSites} onOpenSettings={() => setShowConn("mailbox")} />
              </div>
            )}
            {activeWidget === "threads" && (
              <div className={styles.widgetPanel}>
                <ThreadsBundleWidget />
              </div>
            )}
            {/* 커스텀 위젯 패널 */}
            {customWidgets.map((w) => {
              if (activeWidget !== w.id) return null;
              return (
                <div key={w.id} className={styles.widgetPanel}>
                  <CustomNewsWidget
                    widget={w}
                    onNotify={notifyFromWidget}
                    onDelete={(id) => handleDeleteCustomWidget(id)}
                    onUpdateName={(id, newName) => handleUpdateCustomWidgetName(id, newName)}
                  />
                </div>
              );
            })}
          </div>
        </div>

        {/* 📋 todo 패널 래퍼 (QuickAdd + 오늘의 행동 지침 + 오늘의 LLM 작업 + 받은 항목 전체) */}
        <div
          id="panel-todo"
          role="tabpanel"
          aria-labelledby="tab-todo"
          hidden={activeCompactTab !== "todo"}
          className={`${styles.todoPanelWrapper} ${
            activeCompactTab !== "todo" ? styles.compactPanelHidden : ""
          }`}
        >
          {/* G1: 빠른 업무 추가 + 붙여넣기 — 입력 경로가 최우선 (00-product-spec §4.1) */}
          <section className={`${styles.card} ${styles.colInput} ${styles.areaInput}`}>
            <QuickAddBar
              quickTitle={quickTitle}
              onQuickTitleChange={setQuickTitle}
              onAddManual={addManual}
              showPaste={showPaste}
              onToggleShowPaste={() => setShowPaste((v) => !v)}
              pasteText={pasteText}
              onPasteTextChange={setPasteText}
              pasteBusy={pasteBusy}
              onImportPaste={importPaste}
              dynamicPasteSteps={dynamicPasteSteps}
              onSaveExpense={saveExpense}
              onStoredVoiceItem={(item, warnings) => {
                setManualItems((previous) => [item, ...previous.filter((current) => current.id !== item.id)]);
                showToast(warnings[0] ?? "음성 원본과 전사 내용을 비공개 저장소에 보관했습니다.");
              }}
              onSaveTaskItem={registerManualTask}
            />
          </section>

          {/* 🔍 심플 검색 및 상태 필터 바 (아이콘 없이 미니멀) */}
          <div className={`${styles.taskFilterBar} ${styles.colFull}`}>
            <input
              type="text"
              className={styles.taskFilterInput}
              placeholder="업무 및 메일 검색..."
              value={taskFilterQuery}
              onChange={(e) => setTaskFilterQuery(e.target.value)}
            />
            <div className={styles.taskFilterChips}>
              <button
                type="button"
                className={`${styles.taskFilterChip} ${taskFilterStatus === "all" ? styles.taskFilterChipActive : ""}`}
                onClick={() => setTaskFilterStatus("all")}
              >
                전체 {workflowItems.length}
              </button>
              <button
                type="button"
                className={`${styles.taskFilterChip} ${taskFilterStatus === "active" ? styles.taskFilterChipActive : ""}`}
                onClick={() => setTaskFilterStatus("active")}
              >
                미완료 {activeCount}
              </button>
              <button
                type="button"
                className={`${styles.taskFilterChip} ${taskFilterStatus === "completed" ? styles.taskFilterChipActive : ""}`}
                onClick={() => setTaskFilterStatus("completed")}
              >
                완료 {workflowItems.filter((i) => i.status === "completed").length}
              </button>
              {(taskFilterQuery.trim() || taskFilterStatus !== "all") && (
                <button
                  type="button"
                  className={styles.taskFilterResetBtn}
                  onClick={() => {
                    setTaskFilterQuery("");
                    setTaskFilterStatus("all");
                  }}
                >
                  초기화
                </button>
              )}
            </div>
          </div>

          {/* 오늘의 행동 지침 */}
          <section className={`${styles.card} ${styles.colFull} ${styles.colUrgent} ${styles.areaTodo}`}>
            <div
              className={`${styles.cardTitle} ${styles.cardTitleToggleable}`}
              onClick={() => setTodoSectionCollapsed((prev) => !prev)}
            >
              <span className={styles.sectionTitleLabel}><UiIcon name="tasks" size={17} />오늘의 행동 지침</span>
              <small>
                {taskFilterQuery.trim() || taskFilterStatus !== "all"
                  ? `${filteredTodoItems.length}건 / 전체 ${todoItems.length}건`
                  : `${todoItems.length}건`}
              </small>
              <button
                type="button"
                className={styles.btnReorder}
                onClick={(e) => {
                  e.stopPropagation();
                  void handleReorderRemainingWithAI();
                }}
                title="미완료 및 진행 중 업무들을 AI 바리스타가 일정 재배치 브리핑으로 정리합니다"
              >
                <UiIcon name="refresh" size={15} /> 남은 업무 재배치
              </button>
              <span className={styles.folderToggleIcon} title={todoSectionCollapsed ? "섹션 펼치기" : "섹션 접기"}>
                <svg
                  width="16"
                  height="16"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  style={{
                    transform: todoSectionCollapsed ? "rotate(180deg)" : "rotate(0deg)",
                    transition: "transform 0.2s ease",
                  }}
                >
                  <polyline points="18 15 12 9 6 15" />
                </svg>
              </span>
            </div>
            {!todoSectionCollapsed && (
              loadingMails && todoItems.length === 0 ? (
                <div className={styles.emptyState}>오늘의 업무를 확인하고 있어요.</div>
              ) : todoItems.length === 0 ? (
                <div className={styles.emptyState}>
                  {/* G2: 연동 전제가 아닌 입력 우선 안내 */}
                  <p style={{ margin: 0 }}>오늘은 아직 조용하네요.</p>
                  <p style={{ margin: "4px 0 0" }}>
                    <b>위에서 업무를 추가하거나 메모를 붙여넣어
                    보세요.</b>
                  </p>
                  {connections && !isAnyConnected && (
                    <p style={{ margin: "4px 0 0" }}>
                      Outlook/Notion 연동은 나중에 해도 충분해요.
                    </p>
                  )}
                </div>
              ) : filteredTodoItems.length === 0 ? (
                <div className={styles.emptyState}>
                  <p style={{ margin: 0 }}>조건에 맞는 업무가 없습니다.</p>
                </div>
              ) : (
                <>
                  <div className={styles.list}>
                    {filteredTodoItems.slice(0, visibleTodoCount).map(renderItem)}
                  </div>
                  {filteredTodoItems.length > 10 && (
                    <div style={{ display: "flex", justifyContent: "center", marginTop: 12 }}>
                      {visibleTodoCount < filteredTodoItems.length ? (
                        <button
                          type="button"
                          className={styles.connMenuBtn}
                          onClick={() =>
                            setVisibleTodoCount((prev) => Math.min(prev + 10, filteredTodoItems.length))
                          }
                        >
                          ▼ 더 보기 ({filteredTodoItems.length - visibleTodoCount}건 남음)
                        </button>
                      ) : (
                        <button
                          type="button"
                          className={styles.connMenuBtn}
                          onClick={() => setVisibleTodoCount(10)}
                        >
                          ▲ 접기 (처음 10건만 보기)
                        </button>
                      )}
                    </div>
                  )}
                </>
              )
            )}
          </section>

          {/* 🧠 오늘의 LLM 작업 (phase6 §7) */}
          {(llmItems.length > 0 || connections?.llm || browserLlm) && (
            <section className={`${styles.card} ${styles.colFull} ${styles.colSubTask} ${styles.areaLlm}`}>
              <div
                className={`${styles.cardTitle} ${styles.cardTitleToggleable}`}
                onClick={() => setLlmSectionCollapsed((prev) => !prev)}
              >
                <span className={styles.sectionTitleLabel}><UiIcon name="brain" size={17} />AI 작업 결과</span>
                <small>{llmItems.length}건</small>
                {connections?.obsidian && (
                  <button
                    className={`${styles.btn} ${styles.cardTitleBtn}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      exportLlmDigest();
                    }}
                  >
                    Obsidian으로 내보내기
                  </button>
                )}
                <span className={styles.folderToggleIcon} title={llmSectionCollapsed ? "섹션 펼치기" : "섹션 접기"}>
                  <svg
                    width="16"
                    height="16"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    style={{
                      transform: llmSectionCollapsed ? "rotate(180deg)" : "rotate(0deg)",
                      transition: "transform 0.2s ease",
                    }}
                  >
                    <polyline points="18 15 12 9 6 15" />
                  </svg>
                </span>
              </div>
              {!llmSectionCollapsed && (
                llmItems.length === 0 ? (
                  <div className={styles.emptyState}>
                    <p style={{ margin: 0 }}>오늘은 AI 동료들이 조용하네요.</p>
                    <p style={{ margin: "4px 0 0" }}>산출물이 생기면 여기 모아드릴게요.</p>
                  </div>
                ) : (
                  <div className={styles.list}>{llmItems.map(renderItem)}</div>
                )
              )}
            </section>
          )}

          {/* 전체 목록 */}
          <section className={`${styles.card} ${styles.colFull} ${styles.colTasks} ${styles.areaRest}`}>
            <div
              className={`${styles.cardTitle} ${styles.cardTitleToggleable}`}
              onClick={() => setRestSectionCollapsed((prev) => !prev)}
            >
              <span className={styles.sectionTitleLabel}><UiIcon name="inbox" size={17} />받은 항목</span>
              <small>
                {taskFilterQuery.trim() || taskFilterStatus !== "all"
                  ? `${filteredRestItems.length}건 / 전체 ${restItems.length}건`
                  : `${restItems.length}건`}
              </small>
              <span className={styles.folderToggleIcon} title={restSectionCollapsed ? "섹션 펼치기" : "섹션 접기"}>
                <svg
                  width="16"
                  height="16"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  style={{
                    transform: restSectionCollapsed ? "rotate(180deg)" : "rotate(0deg)",
                    transition: "transform 0.2s ease",
                  }}
                >
                  <polyline points="18 15 12 9 6 15" />
                </svg>
              </span>
            </div>
            {!restSectionCollapsed && (
              loadingMails && restItems.length === 0 ? (
                <div className={styles.emptyState}>받은 항목을 확인하고 있어요.</div>
              ) : restItems.length === 0 ? (
                <div className={styles.emptyState}>
                  <p style={{ margin: 0 }}>참고용 소식이 모이는 자리예요.</p>
                  <p style={{ margin: "4px 0 0" }}>
                    아직은 텅 — 업무를 추가하거나 문서를
                    가져오면 채워드릴게요.
                  </p>
                </div>
              ) : filteredRestItems.length === 0 ? (
                <div className={styles.emptyState}>
                  <p style={{ margin: 0 }}>조건에 맞는 항목이 없습니다.</p>
                </div>
              ) : (
                <>
                  <div className={styles.list}>
                    {filteredRestItems.slice(0, visibleRestCount).map(renderItem)}
                  </div>
                  {filteredRestItems.length > 10 && (
                    <div style={{ display: "flex", justifyContent: "center", marginTop: 12 }}>
                      {visibleRestCount < filteredRestItems.length ? (
                        <button
                          type="button"
                          className={styles.connMenuBtn}
                          onClick={() =>
                            setVisibleRestCount((prev) => Math.min(prev + 10, filteredRestItems.length))
                          }
                        >
                          ▼ 더 보기 ({filteredRestItems.length - visibleRestCount}건 남음)
                        </button>
                      ) : (
                        <button
                          type="button"
                          className={styles.connMenuBtn}
                          onClick={() => setVisibleRestCount(10)}
                        >
                          ▲ 접기 (처음 10건만 보기)
                        </button>
                      )}
                    </div>
                  )}
                </>
              )
            )}
          </section>
        </div>

        {/* ☕ copilot 패널 래퍼 (AI 바리스타) */}
        <div
          id="panel-copilot"
          role="tabpanel"
          aria-labelledby="tab-copilot"
          hidden={activeCompactTab !== "copilot"}
          className={`${styles.copilotPanelWrapper} ${
            activeCompactTab !== "copilot" ? styles.compactPanelHidden : ""
          }`}
        >
          {/* G3/G6: Copilot — 무연동에서도 활성, MarkdownLite 렌더링 */}
          <section className={`${styles.card} ${styles.colCopilot} ${styles.areaCopilot}`}>
            <div className={`${styles.cardTitle} ${styles.copilotCardTitle}`}>
              <span className={`${styles.copilotTitleLabel} ${styles.sectionTitleLabel}`}><UiIcon name="assistant" size={17} />{copilotConfig.baristaName || "AI 바리스타"}</span>
              <div className={styles.copilotStatus} aria-label="현재 업무 상태">
                <button
                  type="button"
                  className={`${styles.statChip} ${
                    conversationEnabled && conversationRuntimeActive !== false
                      ? styles.conversationStatusActive
                      : styles.conversationStatusInactive
                  }`}
                  onClick={() => setShowConn(true)}
                  title="설정의 실험실 기능에서 자연 대화를 켜거나 끌 수 있습니다."
                  aria-label={`자연 대화 실험 ${
                    !conversationEnabled
                      ? "사용자 설정 비활성"
                      : conversationRuntimeActive === false
                        ? "서버 비활성"
                        : "사용자 설정 활성"
                  }, 설정 열기`}
                >
                  대화 <b>{
                    !conversationEnabled ? "OFF" : conversationRuntimeActive === false ? "SERVER OFF" : "ON"
                  }</b>
                </button>
                <button
                  type="button"
                  className={`${styles.statChip} ${
                    canaryStatus?.supported && canaryStatus.status === "ready"
                      ? styles.conversationStatusActive
                      : styles.conversationStatusInactive
                  }`}
                  onClick={handleCanaryStatusClick}
                  title={
                    canaryPreparing
                      ? canaryStatus?.message || "온디바이스 AI 모델 준비 중"
                      : canaryStatus?.supported && canaryStatus.status === "ready"
                      ? "Chrome Gemma 4와 한국어 Translator API 활성 (클릭하여 상태 확인)"
                      : `${canaryStatus?.message || "Chrome Canary 온디바이스 AI 미지원"} (클릭하여 다운로드 또는 상태 재확인)`
                  }
                  aria-busy={canaryPreparing}
                  aria-label={`브라우저 온디바이스 AI 상태: ${
                    canaryStatus?.supported && canaryStatus.status === "ready" ? "AI ON" : "AI OFF"
                  }`}
                >
                  AI <b>{canaryStatus?.supported && canaryStatus.status === "ready" ? "ON" : "OFF"}</b>
                </button>
                {connections && !isAnyConnected && (
                  <button
                    type="button"
                    className={styles.unlinkedChip}
                    onClick={() => setShowConn(true)}
                    title="외부 서비스가 연동되지 않았습니다. 클릭하여 설정에서 연동하세요."
                    aria-label="외부 서비스 미연동 상태, 설정 열기"
                  >
                    <span className={styles.unlinkedDot} />
                    미연동
                  </button>
                )}
                <span className={styles.statChip}>
                  대기 <b>{activeCount}</b>
                </span>
                <span className={styles.statChip}>
                  긴급 <b>{urgentCount}</b>
                </span>
                <span className={styles.statChip}>
                  오늘 완료 <b>{doneCount}</b>
                </span>
                <button
                  className={styles.refreshBtn}
                  onClick={() => void handleRefreshAll()}
                  disabled={isDataRefreshing}
                  aria-label="연결 데이터 새로고침"
                  title="연결 데이터 새로고침"
                >
                  <svg
                    className={isDataRefreshing ? styles.spinIcon : ""}
                    width="14"
                    height="14"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.4"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <path d="M23 4v6h-6" />
                    <path d="M1 20v-6h6" />
                    <path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15" />
                  </svg>
                </button>
              </div>
            </div>
            <WelcomeCard
              compact
              weather={weatherData}
              collapsed={welcomeCardCollapsed}
              onToggleCollapsed={setWelcomeCardCollapsed}
              taskCount={workflowItems.filter((i) => i.status !== "completed" && i.status !== "dismissed").length}
              urgentCount={workflowItems.filter((i) => i.category === "urgent" && i.status !== "completed" && i.status !== "dismissed").length}
            />
            <CopilotConversation
              bodyRef={copilotBodyRef}
              messages={copilotMessages}
              busy={copilotBusy}
              waitSteps={dynamicCopilotSteps}
              sparkEnabled={sparkEnabled}
              sparkLoading={sparkBriefingLoading}
              sparkBriefing={sparkEnabled ? sparkBriefing : null}
              hasItems={merged.length > 0}
              baristaName={copilotConfig.baristaName || "AI 바리스타"}
              expandedKeys={expandedQaKeys}
              unreadKeys={unreadQaKeys}
              onToggleExpand={toggleQaPair}
              onCompleteItem={(id) => setLocalStatus(id, "completed")}
              onOpenInCanvas={handleOpenInCanvas}
              canvasEnabled={canvasEnabled}
            />
            {calendarDraft && (
              <CalendarDraftCard
                draft={calendarDraft}
                busy={cloudWriteBusy}
                googleConnected={googleConnected && !calendarReconnectRequired}
                onConfirm={() => void prepareCloudWrite(calendarWriteRequest(calendarDraft))}
                onCancel={() => {
                  setCalendarDraft(null);
                  setCloudWriteApproval(null);
                  setCalendarReconnectRequired(false);
                  showToast("캘린더 등록을 취소했습니다.");
                }}
              />
            )}
            {cloudToolDraft && (
              <CloudDraftReviewCard
                draft={cloudToolDraft}
                busy={cloudWriteBusy}
                googleConnected={googleConnected && !calendarReconnectRequired}
                onChange={(nextDraft) => {
                  setCloudToolDraft(nextDraft);
                  setCloudWriteApproval(null);
                }}
                onCancel={() => {
                  setCloudToolDraft(null);
                  setCloudWriteApproval(null);
                  showToast("초안을 취소했습니다.");
                }}
                onNotify={showToast}
                onExternalWrite={() => {
                  const request = draftWriteRequest(cloudToolDraft);
                  if (request) void prepareCloudWrite(request);
                }}
              />
            )}
            {cloudWriteApproval && (
              <CloudWriteApprovalCard
                approval={cloudWriteApproval}
                busy={cloudWriteBusy}
                onConfirm={() => void executeCloudWrite()}
                onCancel={() => {
                  setCloudWriteApproval(null);
                  showToast("외부 변경 승인을 취소했습니다.");
                }}
              />
            )}
            <AiProviderNotice config={copilotConfig} onChangeConfig={setCopilotConfig} busy={copilotBusy} />
            <CopilotComposer
              focusRequest={copilotFocusTick}
              value={copilotInput}
              onChange={setCopilotInput}
              onSubmit={() => void askCopilot()}
              onFocus={() => setWelcomeCardCollapsed(true)}
              busy={copilotBusy}
              baristaName={copilotConfig.baristaName || "AI 바리스타"}
              onCancel={copilotConfig.aiProvider === "claude_cli" || copilotConfig.aiProvider === "codex_cli" ? cancelTerminalAi : undefined}
              presetId={copilotConfig.presetId}
              hasUrgentTasks={workflowItems.some((i) => i.category === "urgent" && i.status !== "completed" && i.status !== "dismissed")}
              taskCount={workflowItems.filter((i) => i.status !== "completed" && i.status !== "dismissed").length}
              onSelectQuickReply={(query) => void askCopilot(query)}
              onRunSlashCommand={(cmd) => {
                if (!handleSlashCommand(cmd)) void askCopilot(cmd);
              }}
              onQuickBriefing={() => void askCopilot("오늘 해야 할 일을 브리핑해줘")}
              fileInputRef={fileInputRef}
              onFileChange={handleFileUpload}
              uploadBusy={uploadBusy}
              plusOpen={plusOpen}
              onTogglePlus={setPlusOpen}
              plusBtnRef={plusBtnRef}
              plusFirstItemRef={plusFirstItemRef}
              saveToDrive={saveToDrive}
              onToggleSaveToDrive={() => {
                userSetDriveRef.current = true;
                setSaveToDrive(!saveToDrive);
              }}
              googleConnected={googleConnected}
              isVoiceListening={isVoiceListening}
              isVoiceSpeaking={isVoiceSpeaking}
              onToggleVoice={handleToggleVoice}
            />
          </section>
        </div>
      </div>

      {/* 설정 — 상단 메뉴로 여닫는 오버레이 패널 */}
      {showConn && (
        <SettingsModal
          connPanelRef={connPanelRef}
          initialTab={showConn === "mailbox" ? "mailbox" : undefined}
          onClose={() => setShowConn(false)}
          onSignout={async () => {
            stopMailSync();
            try {
              const result = await fetch("/api/auth/signout", { method: "POST" });
              if (!result.ok) {
                throw new Error(`HTTP ${result.status}`);
              }
            } catch {
              showToast("로그아웃을 확인하지 못했습니다. 다시 시도해 주세요.");
              void fetchMails(true);
              return;
            }
            if (typeof BroadcastChannel !== "undefined") {
              const channel = new BroadcastChannel("ct-drive-memo");
              channel.postMessage("logout");
              channel.close();
            }
            clearYouTubeContinuitySession();
            mailChangeRef.current++;
            stopMailSync();
            setShowConn(false);
            setAuthUserEmail(undefined);
            cloudHydratedScopeRef.current = null;
            cloudHydrationStartedScopeRef.current = null;
            setPhase("landing");
          }}
          accountEmail={authUserEmail}
          youtubeSubscriptionKey={youtubeSubscriptionKey}
          theme={theme}
          onChangeTheme={(nextTheme) => {
            setTheme(nextTheme);
            saveLS(LS_THEME, nextTheme);
          }}
          followupHours={followupHours}
          onChangeFollowupHours={(hours) => {
            setFollowupHours(hours);
            saveLS(LS_FOLLOWUP, hours);
          }}
          viewWindow={viewWindow}
          onChangeViewWindow={(val) => {
            setViewWindow(val);
            saveLS(LS_VIEW_WINDOW, val);
          }}
          fetchLimit={fetchLimit}
          onChangeFetchLimit={(limit) => {
            mailLimitRef.current = limit;
            setFetchLimit(limit);
            saveLS(LS_FETCH_LIMIT, limit);
            void fetchMails(true, limit);
          }}
          onDeleteAccount={async () => {
            clearYouTubeContinuitySession();
            const response = await fetch("/api/account", { method: "DELETE" });
            const result = (await response.json().catch(() => ({}))) as { error?: string };
            if (!response.ok) throw new Error(result.error || "계정을 삭제하지 못했습니다.");
            stopMailSync();
            signupSites.forget();
            await createBrowserSupabaseClient().auth.signOut({ scope: "local" }).catch(() => undefined);
            setAuthUserEmail(undefined);
            cloudHydratedScopeRef.current = null;
            cloudHydrationStartedScopeRef.current = null;
            window.location.replace("/");
          }}
          rules={rules}
          onChangeRules={setRules}
          copilotConfig={copilotConfig}
          onChangeCopilotConfig={setCopilotConfig}
          ruleInput={ruleInput}
          onChangeRuleInput={setRuleInput}
          ruleBusy={ruleBusy}
          onAddRule={addRule}
          pushSupported={Boolean(pushSupported)}
          pushEndpoint={pushEndpoint}
          pushBusy={pushBusy}
          notifPerm={notifPerm}
          briefTime={briefTime}
          onChangeBriefTime={(v) => void saveBriefTime(v)}
          onToggleNotification={(enable) => void toggleNotification(enable)}
          onTestPush={() => void testPush()}
          weatherEnabled={weatherEnabled}
          weatherBusy={weatherBusy}
          weatherData={weatherData}
          onEnableWeatherLocation={enableWeatherLocation}
          onDisableWeatherLocation={disableWeatherLocation}
          commuteConfig={commuteConfig}
          onChangeCommuteConfig={(next) => {
            setCommuteConfig(next);
            saveLS(LS_COMMUTE_CONFIG, next);
          }}
          commuteTimetables={commuteTimetables}
          onChangeCommuteTimetables={(next) => {
            setCommuteTimetables(next);
            saveLS(LS_COMMUTE_TIMETABLES, next);
          }}
          onCaptureCommuteCoords={captureCommuteCoords}
          appShortcuts={appShortcuts}
          onChangeAppShortcuts={(next) => {
            setAppShortcuts(next);
            saveLS(LS_APP_SHORTCUTS, next);
          }}
          onNotify={showToast}
          rawEnabled={rawEnabled}
          onChangeRawEnabled={(checked) => {
            setRawEnabled(checked);
            saveLS(LS_RAW_ENABLED, checked);
            showToast(checked ? "PC 원문 보관 기능이 켜졌습니다." : "PC 원문 보관 기능이 꺼졌습니다.");
          }}
          compactMode={compactMode}
          onChangeCompactMode={(next) => {
            setCompactMode(next);
            saveLS(LS_COMPACT_MODE, next);
            showToast(next ? "축소(컴팩트) 뷰가 적용되었습니다." : "일반 뷰가 적용되었습니다.");
          }}
          driveBackupEnabled={driveBackupEnabled}
          onChangeDriveBackupEnabled={(checked) => {
            setDriveBackupEnabled(checked);
            saveLS(LS_DRIVE_BACKUP_ENABLED, checked);
            showToast(checked ? "Google Drive 일자별 백업 기능이 켜졌습니다." : "Google Drive 일자별 백업 기능이 꺼졌습니다.");
          }}
          sparkEnabled={sparkEnabled}
          youtubeSyncEnabled={youtubeSync.enabled}
          onChangeYoutubeSyncEnabled={youtubeSync.changeEnabled}
          onChangeSparkEnabled={(checked) => {
            setSparkEnabled(checked);
            saveLS(LS_SPARK_ENABLED, checked);
            if (!checked) {
              setSparkBriefing(null);
              setSparkBriefingLoading(false);
            }
            showToast(checked ? "Gemini Spark 24시간 클라우드 수신이 켜졌습니다." : "Gemini Spark 수신이 꺼졌습니다.");
          }}
          canvasEnabled={canvasEnabled}
          onChangeCanvasEnabled={(checked) => {
            setCanvasEnabled(checked);
            saveLS(LS_CANVAS_ENABLED, checked);
            if (!checked) setIsCanvasOpen(false);
            showToast(checked ? "실험실 기능: AI 캔버스 작업 공간이 켜졌습니다." : "AI 캔버스 작업 공간이 꺼졌습니다.");
          }}
          conversationEnabled={conversationEnabled}
          onChangeConversationEnabled={(checked) => {
            setConversationEnabled(checked);
            setConversationRuntimeActive(null);
            saveLS(LS_CONVERSATION_ENABLED, checked);
            showToast(
              checked
                ? "실험실 기능: 자연스러운 캐릭터 대화가 켜졌습니다."
                : "자연 대화 실험이 꺼져 기존 업무 Copilot 방식으로 돌아갑니다."
            );
          }}
          desktopPipEnabled={desktopPipEnabled}
          onChangeDesktopPipEnabled={(checked) => {
            setDesktopPipEnabled(checked);
            saveLS(LS_DESKTOP_PIP_ENABLED, checked);
            showToast(
              checked
                ? "실험실 기능: 데스크톱 플로팅 바리스타가 켜졌습니다."
                : "데스크톱 플로팅 바리스타 기능이 꺼졌습니다."
            );
          }}
          storageStatus={{
            cloudProvider: (cloudProvider as "supabase" | "upstash" | "guest") || "guest",
            syncState: syncStatus,
            lastSyncedAt,
            pendingChanges: syncPendingCount,
            driveConnected: Boolean(connections?.google),
            driveBackupEnabled,
            rawLocalStorageEnabled: rawEnabled,
            errorMessage: syncErrorMessage,
          }}
          onRetrySync={retrySync}
          connections={connections}
          loadingMails={loadingMails}
          connectingMail={connectingMail}
          disconnectingMail={disconnectingMail}
          errors={errors}
          fsaSupported={fsaSupported}
          browserObsidian={browserObsidian}
          browserDocs={browserDocs}
          browserLlm={browserLlm}
          browserNeedsPermission={browserNeedsPermission}
          onDisconnect={disconnect}
          onConnectPath={(route, path) => void connectPath(route, path)}
          onConnectNotion={connectNotion}
          onConnectMail={connectMail}
          onAddLocalDocFolder={addLocalDocFolder}
          onRemoveLocalDocFolder={(path) => void removeLocalDocFolder(path)}
          onConnectBrowserFolder={(kind) => void connectBrowserFolder(kind)}
          onDisconnectBrowserFolder={(key) => void disconnectBrowserFolder(key)}
          onRegrantBrowserFolders={() => void regrantBrowserFolders()}
          onPickFolder={pickFolder}
        />
      )}

      {/* 답장 초안 모달 (phase5 §3) */}
      {draft && (
        <div className={styles.overlay} onClick={() => setDraft(null)}>
          <div
            ref={draftModalRef}
            tabIndex={-1}
            className={styles.modal}
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-modal="true"
            aria-label={`답장 초안 — ${draft.title}`}
          >
            <div className={styles.cardTitle}>답장 초안 — {draft.title}</div>
            {draft.message && <p className={styles.connNote}>{draft.message}</p>}
            <div className={styles.draftText}>{draft.text}</div>
            <div className={styles.formRow}>
              <button
                className={`${styles.btn} ${styles.btnPrimary}`}
                onClick={() => {
                  void navigator.clipboard?.writeText(draft.text);
                  showToast("초안 복사 완료! 붙여넣기만 하면 돼요.");
                }}
              >
                복사
              </button>
              <button className={styles.btn} onClick={() => setDraft(null)}>
                닫기
              </button>
            </div>
          </div>
        </div>
      )}

      {toast && <div className={styles.toast}>{toast}</div>}

      {syncConflicts.length > 0 && (
        <SyncConflictModal
          key={syncConflicts[0]?.itemId}
          conflict={syncConflicts[0] ?? null}
          onClose={() => {
            const conflict = syncConflicts[0];
            if (conflict) dismissConflict(conflict.itemId);
            showToast("동기화 충돌은 다음 동기화 때 다시 안내할게요.");
          }}
          onResolve={async (choice, conflict) => {
            const items = await resolveConflict(choice, conflict);
            const unifiedItems = items as UnifiedData[];
            setManualItems(unifiedItems);
            saveLS(manualStorageKey, unifiedItems);
          }}
        />
      )}

      {/* 🌐 사이트 추가 모달 */}
      {showAddCustomModal && (
        <div className={`${styles.overlay} ${styles.overlayTop}`} onClick={closeAddCustomModal}>
          <div
            className={`${styles.modal}`}
            style={{ maxWidth: 460 }}
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-modal="true"
            aria-label="나만의 사이트 위젯 추가"
          >
            <div className={styles.cardTitle} style={{ marginBottom: 12, display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <span>뉴스·블로그 사이트 추가</span>
              <button className={styles.iconBtn} onClick={closeAddCustomModal}>✕</button>
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 12, fontSize: "0.82rem" }}>
              <div>
                <label style={{ fontWeight: 600, display: "block", marginBottom: 4 }}>
                  사이트/유튜브 웹주소 (URL) <span style={{ color: "var(--accent)", fontWeight: 700 }}>*필수</span>
                </label>
                <input
                  className={styles.input}
                  type="url"
                  autoFocus
                  placeholder="예: news.naver.com, 블로그주소/rss, youtube.com/@3protv"
                  value={newWidgetUrl}
                  onChange={(e) => {
                    setNewWidgetUrl(e.target.value);
                    if (addFeedback) setAddFeedback(null);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !addChecking) void handleAddCustomWidget();
                  }}
                  style={{ width: "100%" }}
                />
                <div style={{ color: "var(--text-dim)", fontSize: "0.72rem", marginTop: 4, lineHeight: 1.5 }}>
                  RSS 주소(/rss, /feed)를 넣으면 본문까지 가장 정확하게 읽어옵니다.
                </div>
              </div>
              <div>
                <label style={{ fontWeight: 600, display: "block", marginBottom: 4 }}>
                  사이트 이름 <span style={{ color: "var(--text-dim)", fontWeight: 400 }}>(선택 - 비워두면 사이트에서 자동 인식)</span>
                </label>
                <input
                  className={styles.input}
                  type="text"
                  placeholder="미입력 시 사이트 제목에서 자동으로 가져옵니다"
                  value={newWidgetName}
                  onChange={(e) => setNewWidgetName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !addChecking) void handleAddCustomWidget();
                  }}
                  style={{ width: "100%" }}
                />
              </div>

              {addChecking && (
                <div style={{ color: "var(--text-dim)", fontSize: "0.76rem" }}>
                  사이트에 연결해 최신 글을 읽을 수 있는지 확인하는 중입니다...
                </div>
              )}

              {addFeedback && !addChecking && (
                <div
                  style={{
                    border: `1px solid ${addFeedback.kind === "ok" ? "rgba(43,91,238,0.35)" : "rgba(255,77,77,0.35)"}`,
                    background: addFeedback.kind === "ok" ? "rgba(43,91,238,0.08)" : "rgba(255,77,77,0.07)",
                    borderRadius: 8,
                    padding: "10px 12px",
                    fontSize: "0.76rem",
                    lineHeight: 1.55,
                    display: "flex",
                    flexDirection: "column",
                    gap: 6,
                  }}
                >
                  <span>
                    {addFeedback.kind === "ok" ? "완료: " : "확인 필요: "}
                    {addFeedback.message}
                  </span>
                  {addFeedback.allowForce && (
                    <button
                      className={styles.btn}
                      style={{ alignSelf: "flex-start" }}
                      onClick={() => void handleAddCustomWidget(true)}
                    >
                      그래도 등록하기
                    </button>
                  )}
                </div>
              )}

              <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 8 }}>
                <button className={styles.btn} onClick={closeAddCustomModal}>취소</button>
                <button
                  className={`${styles.btn} ${styles.btnPrimary}`}
                  onClick={() => void handleAddCustomWidget()}
                  disabled={addChecking || !newWidgetUrl.trim()}
                >
                  {addChecking ? "확인 중..." : "연결 확인 후 추가"}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 🖌️ AI 캔버스 작업 공간 — PC(일반 뷰)는 별도 창, 모바일(축소 모드)은 상하 배치 오버레이 */}
      {canvasEnabled && isCanvasOpen && activeCanvasDoc &&
        (canvasPopout ? (
          <CanvasWindowPortal
            title={`${activeCanvasDoc.title || "AI 캔버스"} · coffee Tide 캔버스`}
            onClose={() => setCanvasPopout(false)}
            onBlocked={() => {
              setCanvasPopout(false);
              showToast(
                "브라우저가 팝업을 차단해 캔버스를 현재 창 안에서 열었습니다. 팝업을 허용하신 뒤 헤더의 '새 창' 버튼을 누르시면 별도 창으로 띄울 수 있습니다."
              );
            }}
          >
            <AiCanvasPanel
              jobScope={userScope ?? "guest"}
              pushEndpoint={pushEndpoint}
              document={activeCanvasDoc}
              onChangeDocument={handleUpdateCanvasDoc}
              onClose={() => setIsCanvasOpen(false)}
              onRegisterTasks={handleRegisterCanvasTasks}
              onArchive={handleArchiveCanvasDoc}
              onOpenArchive={handleOpenArchive}
              archiveBusy={archiveBusy}
              personaName={copilotConfig.baristaName || "AI 바리스타"}
              popout
              onTogglePopout={() => setCanvasPopout(false)}
            />
          </CanvasWindowPortal>
        ) : (
          <div
            className={styles.canvasModalBackdrop}
            style={{
              zIndex: 900,
              background: "rgba(0, 0, 0, 0.65)",
              padding: compactMode ? "12px 8px" : "20px 16px",
            }}
            onClick={() => setIsCanvasOpen(false)}
          >
            <div
              style={{
                width: "100%",
                maxWidth: compactMode ? "100%" : 1160,
                height: compactMode ? "94vh" : "90vh",
                display: "flex",
                flexDirection: "column",
              }}
              onClick={(e) => e.stopPropagation()}
            >
              <AiCanvasPanel
                jobScope={userScope ?? "guest"}
                pushEndpoint={pushEndpoint}
                document={activeCanvasDoc}
                onChangeDocument={handleUpdateCanvasDoc}
                onClose={() => setIsCanvasOpen(false)}
                onRegisterTasks={handleRegisterCanvasTasks}
                onArchive={handleArchiveCanvasDoc}
                onOpenArchive={handleOpenArchive}
                archiveBusy={archiveBusy}
                personaName={copilotConfig.baristaName || "AI 바리스타"}
                stacked={compactMode}
                onTogglePopout={() => setCanvasPopout(true)}
              />
            </div>
          </div>
        ))}

      {isArchiveOpen && (
        <KnowledgeArchiveModal
          onClose={() => setIsArchiveOpen(false)}
          onOpenDocument={handleOpenArchivedDocument}
          ownerScope={userScope ?? "guest"}
          refreshToken={archiveRefreshToken}
        />
      )}

      {showReflectionModal && (
        <DailyReflectionReportModal
          isOpen={showReflectionModal}
          onClose={() => setShowReflectionModal(false)}
          personaId={copilotConfig.presetId || "karina"}
          baristaName={copilotConfig.baristaName || "AI 바리스타"}
          completedTasks={merged
            .filter((i) => isCompletedToday(i, nowTick))
            .map((i) => ({ title: i.title, category: i.category, source: i.source }))}
          pendingTasks={workflowItems
            .filter((i) => i.status !== "completed")
            .map((i) => ({ title: i.title, category: i.category, source: i.source }))}
          onSaveHandoff={saveCurrentHandoffSnapshot}
          onToast={showToast}
        />
      )}

    </main>
  );
}
