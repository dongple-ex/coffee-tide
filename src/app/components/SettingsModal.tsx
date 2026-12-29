"use client";

import React, { RefObject, useCallback, useEffect, useRef, useState } from "react";
import { AutomationRule } from "@/lib/automation/rules";
import { AppShortcut } from "@/lib/types/appShortcut";
import { CommuteConfig, CommuteTimetable } from "@/lib/types/commute";
import { ConnectionState } from "@/lib/types/unified";
import { BrowserFolderInfo, BrowserFolderKind } from "@/lib/browser/localFolders";
import { IMAP_MAIL_PROVIDERS, type ImapMailProviderId } from "@/lib/mail/imapMailProviders";
import { CopilotUserConfig } from "@/lib/ai/harness";
import type { DataStorageStatus } from "@/lib/types/storage";
import { CopilotCustomSection } from "./settings/CopilotCustomSection";
import { AutomationRulesSection } from "./settings/AutomationRulesSection";
import { ConnectionsSection } from "./settings/ConnectionsSection";
import { MailboxSection } from "./settings/MailboxSection";
import { MailAccountCard } from "./settings/MailAccountCard";
import { CommuteSection } from "./settings/CommuteSection";
import { NotificationSection } from "./settings/NotificationSection";
import { ShortcutsSection } from "./settings/ShortcutsSection";
import { YouTubeBundleSection } from "./settings/YouTubeBundleSection";
import { WeatherSection } from "./settings/WeatherSection";
import { LocalToolsSection } from "./settings/LocalToolsSection";
import { DataStorageSection } from "./settings/DataStorageSection";
import { WeatherData } from "./WelcomeCard";
import { APP_VERSION, setLastSeenVersion, useHasUnseenUpdate } from "@/lib/appVersion";
import { WhatsNewModal } from "./version/WhatsNewModal";
import { ViewWindowSetting, WINDOW_TIERS_DAYS } from "@/lib/collectWindow";
import type { Theme } from "./HeaderControls";
import { UiIcon } from "./UiIcon";
import styles from "../page.module.css";

export interface SettingsModalProps {
  connPanelRef: RefObject<HTMLDivElement | null>;
  onClose: () => void;
  onSignout: () => void;
  accountEmail?: string;
  youtubeSubscriptionKey?: string;
  onDeleteAccount: () => Promise<void>;
  theme?: Theme;
  onChangeTheme?: (theme: Theme) => void;
  followupHours?: number;
  onChangeFollowupHours?: (hours: number) => void;
  viewWindow?: ViewWindowSetting;
  onChangeViewWindow?: (val: ViewWindowSetting) => void;
  fetchLimit?: number;
  onChangeFetchLimit?: (limit: number) => void;
  copilotConfig: CopilotUserConfig;
  onChangeCopilotConfig: (next: CopilotUserConfig) => void;
  rules: AutomationRule[];
  onChangeRules: (rules: AutomationRule[]) => void;
  ruleInput: string;
  onChangeRuleInput: (val: string) => void;
  ruleBusy: boolean;
  onAddRule: () => void;
  pushSupported: boolean;
  pushEndpoint: string | null;
  pushBusy: boolean;
  notifPerm: NotificationPermission;
  briefTime: string;
  onChangeBriefTime: (val: string) => void;
  onToggleNotification: (enable: boolean) => void;
  onTestPush: () => void;
  weatherEnabled: boolean;
  weatherBusy: boolean;
  weatherData: WeatherData | null;
  onEnableWeatherLocation: () => void;
  onDisableWeatherLocation: () => void;
  commuteConfig: CommuteConfig;
  onChangeCommuteConfig: (next: CommuteConfig) => void;
  commuteTimetables: CommuteTimetable[];
  onChangeCommuteTimetables: (next: CommuteTimetable[]) => void;
  onCaptureCommuteCoords: (type: "home" | "work") => void;
  appShortcuts: AppShortcut[];
  onChangeAppShortcuts: (next: AppShortcut[]) => void;
  onNotify: (msg: string) => void;
  rawEnabled: boolean;
  onChangeRawEnabled: (enabled: boolean) => void;
  compactMode: boolean;
  onChangeCompactMode: (enabled: boolean) => void;
  driveBackupEnabled: boolean;
  onChangeDriveBackupEnabled: (enabled: boolean) => void;
  youtubeSyncEnabled: boolean;
  onChangeYoutubeSyncEnabled: (enabled: boolean) => void;
  sparkEnabled: boolean;
  onChangeSparkEnabled: (enabled: boolean) => void;
  canvasEnabled?: boolean;
  onChangeCanvasEnabled?: (enabled: boolean) => void;
  conversationEnabled?: boolean;
  onChangeConversationEnabled?: (enabled: boolean) => void;
  desktopPipEnabled?: boolean;
  onChangeDesktopPipEnabled?: (enabled: boolean) => void;
  storageStatus?: DataStorageStatus;
  onRetrySync?: () => void;
  connections: ConnectionState | null;
  loadingMails?: boolean;
  connectingMail?: ImapMailProviderId | null;
  disconnectingMail?: string | null;
  errors?: Partial<Record<string, string>>;
  fsaSupported: boolean;
  browserObsidian?: BrowserFolderInfo;
  browserDocs: BrowserFolderInfo[];
  browserLlm?: BrowserFolderInfo;
  browserNeedsPermission: boolean;
  onDisconnect: (route: string, method?: "POST" | "DELETE") => void | Promise<void>;
  onConnectPath: (route: string, path: string) => void;
  onConnectNotion: (token: string, dbId: string) => Promise<boolean>;
  onConnectMail: (provider: ImapMailProviderId, email: string, password: string) => Promise<boolean>;
  onAddLocalDocFolder: (path: string) => Promise<boolean>;
  onRemoveLocalDocFolder: (path: string) => void;
  onConnectBrowserFolder: (kind: BrowserFolderKind) => void;
  onDisconnectBrowserFolder: (key: string) => void;
  onRegrantBrowserFolders: () => void;
  onPickFolder: () => Promise<string | null>;
  initialTab?: SettingsTab;
}

type SettingsTab = "general" | "mailbox" | "connections" | "ai" | "lifestyle" | "tools";

const SETTINGS_TABS: Array<{ id: SettingsTab; label: string; icon: string }> = [
  { id: "general", label: "일반", icon: "⚙️" },
  { id: "mailbox", label: "메일함", icon: "📬" },
  { id: "connections", label: "서비스 연동", icon: "🔌" },
  { id: "ai", label: "AI·자동화", icon: "🤖" },
  { id: "lifestyle", label: "알림·일상", icon: "🌤️" },
  { id: "tools", label: "휴식·도구", icon: "🧩" },
];

export function SettingsModal({
  connPanelRef,
  onClose,
  onSignout,
  accountEmail,
  youtubeSubscriptionKey,
  onDeleteAccount,
  theme = "dark",
  onChangeTheme,
  followupHours = 24,
  onChangeFollowupHours,
  viewWindow = "auto",
  onChangeViewWindow,
  fetchLimit = 20,
  onChangeFetchLimit,
  copilotConfig,
  onChangeCopilotConfig,
  rules,
  onChangeRules,
  ruleInput,
  onChangeRuleInput,
  ruleBusy,
  onAddRule,
  pushSupported,
  pushEndpoint,
  pushBusy,
  notifPerm,
  briefTime,
  onChangeBriefTime,
  onToggleNotification,
  onTestPush,
  weatherEnabled,
  weatherBusy,
  weatherData,
  onEnableWeatherLocation,
  onDisableWeatherLocation,
  commuteConfig,
  onChangeCommuteConfig,
  commuteTimetables,
  onChangeCommuteTimetables,
  onCaptureCommuteCoords,
  appShortcuts,
  onChangeAppShortcuts,
  onNotify,
  rawEnabled,
  onChangeRawEnabled,
  compactMode,
  onChangeCompactMode,
  driveBackupEnabled,
  onChangeDriveBackupEnabled,
  youtubeSyncEnabled,
  onChangeYoutubeSyncEnabled,
  sparkEnabled,
  onChangeSparkEnabled,
  canvasEnabled = true,
  onChangeCanvasEnabled,
  conversationEnabled = false,
  onChangeConversationEnabled,
  desktopPipEnabled = false,
  onChangeDesktopPipEnabled,
  storageStatus,
  onRetrySync,
  connections,
  loadingMails,
  connectingMail,
  disconnectingMail,
  errors,
  fsaSupported,
  browserObsidian,
  browserDocs,
  browserLlm,
  browserNeedsPermission,
  onDisconnect,
  onConnectPath,
  onConnectNotion,
  onConnectMail,
  onAddLocalDocFolder,
  onRemoveLocalDocFolder,
  onConnectBrowserFolder,
  onDisconnectBrowserFolder,
  onRegrantBrowserFolders,
  onPickFolder,
  initialTab = "general",
}: SettingsModalProps) {
  const [activeTab, setActiveTab] = useState<SettingsTab>(initialTab);
  const [imapProvider, setImapProvider] = useState<ImapMailProviderId | null>(null);
  const previousImap = useRef<ImapMailProviderId | null>(null);
  const settingsTabBarRef = useRef<HTMLDivElement>(null);
  const [accountDeleteBusy, setAccountDeleteBusy] = useState(false);
  const [showWhatsNew, setShowWhatsNew] = useState(false);
  const hasUpdate = useHasUnseenUpdate();
  const [showShortcutsGuide, setShowShortcutsGuide] = useState(false);

  const selectSettingsTab = useCallback((tab: SettingsTab) => {
    setActiveTab(tab);
    connPanelRef.current?.scrollTo({ top: 0 });
  }, [connPanelRef]);

  useEffect(() => {
    const panel = connPanelRef.current;
    const previous = previousImap.current;
    previousImap.current = imapProvider;
    if (imapProvider) {
      panel?.focus();
      const handleImapKeyDown = (event: KeyboardEvent) => {
        if (event.key === "Escape" && !event.isComposing) {
          event.preventDefault();
          event.stopPropagation();
          setImapProvider(null);
        } else if (event.key === "Tab" && panel && !panel.contains(document.activeElement)) {
          event.preventDefault();
          event.stopPropagation();
          const controls = panel.querySelectorAll<HTMLElement>("button:enabled, input:enabled");
          controls[event.shiftKey ? controls.length - 1 : 0]?.focus();
        }
      };
      window.addEventListener("keydown", handleImapKeyDown, true);
      return () => window.removeEventListener("keydown", handleImapKeyDown, true);
    }
    if (previous) {
      const action = panel?.querySelector<HTMLElement>(`[data-mailbox="${previous}"] button:enabled`);
      (action ?? panel?.querySelector<HTMLElement>("#settings-tab-mailbox"))?.focus();
    }
  }, [connPanelRef, imapProvider]);

  const handlePrevTab = useCallback(() => {
    const currentIndex = SETTINGS_TABS.findIndex((tab) => tab.id === activeTab);
    const nextIndex = (currentIndex - 1 + SETTINGS_TABS.length) % SETTINGS_TABS.length;
    selectSettingsTab(SETTINGS_TABS[nextIndex].id);
  }, [activeTab, selectSettingsTab]);

  const handleNextTab = useCallback(() => {
    const currentIndex = SETTINGS_TABS.findIndex((tab) => tab.id === activeTab);
    const nextIndex = (currentIndex + 1) % SETTINGS_TABS.length;
    selectSettingsTab(SETTINGS_TABS[nextIndex].id);
  }, [activeTab, selectSettingsTab]);

  useEffect(() => {
    const tabBar = settingsTabBarRef.current;
    const activeButton = tabBar?.querySelector<HTMLElement>(`[data-settings-tab="${activeTab}"]`);
    if (!tabBar || !activeButton) return;

    const centeredLeft = activeButton.offsetLeft - (tabBar.clientWidth - activeButton.offsetWidth) / 2;
    tabBar.scrollTo({ left: Math.max(0, centeredLeft), behavior: "smooth" });
  }, [activeTab, imapProvider]);

  const handleSettingsTabWheel = useCallback((e: React.WheelEvent<HTMLDivElement>) => {
    const tabBar = settingsTabBarRef.current;
    if (!tabBar || tabBar.scrollWidth <= tabBar.clientWidth) return;

    const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
    if (delta === 0) return;

    tabBar.scrollLeft += delta;
    e.preventDefault();
  }, []);

  const handleSettingsTabKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      const currentIndex = SETTINGS_TABS.findIndex((tab) => tab.id === activeTab);
      let nextIndex: number | null = null;
      if (e.key === "ArrowRight") nextIndex = (currentIndex + 1) % SETTINGS_TABS.length;
      if (e.key === "ArrowLeft") nextIndex = (currentIndex - 1 + SETTINGS_TABS.length) % SETTINGS_TABS.length;
      if (e.key === "Home") nextIndex = 0;
      if (e.key === "End") nextIndex = SETTINGS_TABS.length - 1;
      if (nextIndex === null) return;

      e.preventDefault();
      const nextTab = SETTINGS_TABS[nextIndex].id;
      selectSettingsTab(nextTab);
      document.getElementById(`settings-tab-${nextTab}`)?.focus();
    },
    [activeTab, selectSettingsTab]
  );

  async function confirmAccountDeletion() {
    if (!accountEmail || accountDeleteBusy) return;
    const confirmation = window.prompt(
      `계정과 서버 데이터를 영구 삭제합니다. 계속하려면 "계정 삭제"를 입력하세요.\n\n대상: ${accountEmail}`
    );
    if (confirmation !== "계정 삭제") return;
    setAccountDeleteBusy(true);
    try {
      await onDeleteAccount();
    } catch (error) {
      onNotify(error instanceof Error ? error.message : "계정을 삭제하지 못했습니다.");
    } finally {
      setAccountDeleteBusy(false);
    }
  }

  const defaultStorageStatus: DataStorageStatus = storageStatus ?? {
    cloudProvider: "guest",
    syncState: "guest",
    pendingChanges: 0,
    driveConnected: Boolean(connections?.google),
    driveBackupEnabled,
    rawLocalStorageEnabled: rawEnabled,
  };

  const displayEmail = accountEmail || (connections?.mock ? "샘플 모드" : connections?.googleEmail || connections?.outlookEmail || "게스트");

  if (imapProvider && connections && !connections.mock) {
    const backToMailbox = () => setImapProvider(null);
    return (
      <div className={styles.overlay} onClick={backToMailbox}>
        <div
          ref={connPanelRef}
          tabIndex={-1}
          className={`${styles.modal} ${styles.imapPanel}`}
          onClick={(event) => event.stopPropagation()}
          role="dialog"
          aria-modal="true"
          aria-label={`${IMAP_MAIL_PROVIDERS[imapProvider].label} IMAP 설정`}
        >
          <button type="button" className={styles.mailboxBack} onClick={backToMailbox}>
            <span aria-hidden="true">←</span> 메일함으로 돌아가기
          </button>
          <MailAccountCard
            key={connections[`${imapProvider}Email`] ?? imapProvider}
            provider={imapProvider}
            connected={connections[imapProvider]}
            email={connections[`${imapProvider}Email`]}
            error={errors?.[imapProvider]}
            onConnect={onConnectMail}
            onConnected={backToMailbox}
            onDisconnect={(target) => onDisconnect(`mail/${target}`)}
          />
        </div>
      </div>
    );
  }

  if (showWhatsNew) {
    return (
      <WhatsNewModal
        compactMode={compactMode}
        onClose={() => setShowWhatsNew(false)}
        onAcknowledged={() => {
          setLastSeenVersion();
        }}
      />
    );
  }

  return (
    <div className={`${styles.overlay} ${styles.overlayTop}`} onClick={onClose}>
      <div
        ref={connPanelRef}
        tabIndex={-1}
        className={`${styles.modal} ${styles.connPanel}`}
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label="설정"
      >
        <div className={styles.settingsStickyShell}>
          {/* 1단: 설정 타이틀 & 버전 & 닫기 버튼 */}
          <div className={styles.stickyModalHeader}>
            <div
              className={styles.cardTitle}
              style={{
                margin: 0,
                display: "flex",
                alignItems: "center",
                gap: compactMode ? 6 : 8,
                whiteSpace: "nowrap",
                flexShrink: 0,
                minWidth: 0,
              }}
            >
              <UiIcon name="settings" size={compactMode ? 18 : 20} />
              <span style={{ whiteSpace: "nowrap", flexShrink: 0 }}>설정</span>
              <button
                type="button"
                className={styles.appVersionBadge}
                onClick={() => setShowWhatsNew(true)}
                title="coffeeTide 업데이트 소식 보기"
                aria-label={`coffeeTide 버전 ${APP_VERSION}, 업데이트 소식 보기`}
              >
                {APP_VERSION}
                {hasUpdate && <span className={styles.appVersionNewTag}>NEW</span>}
              </button>
            </div>
            <button
              className={styles.iconBtn}
              onClick={onClose}
              aria-label="설정 닫기"
              style={{ fontSize: "1.1rem", padding: "4px 8px" }}
            >
              ✕
            </button>
          </div>

          {/* 2단: 계정 정보 & 로그아웃 바 */}
          <div className={styles.stickyModalAccountRow}>
            <div className={styles.stickyModalAccountInfo}>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ opacity: 0.7 }}>
                <path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/>
                <circle cx="12" cy="7" r="4"/>
              </svg>
              <span className={styles.userEmail} title={displayEmail}>
                {displayEmail}
              </span>
            </div>
            <button
              className={`${styles.btn} ${styles.btnDanger}`}
              style={{ padding: "3px 8px", fontSize: "0.75rem" }}
              onClick={onSignout}
            >
              로그아웃 (접속 종료)
            </button>
          </div>

          {/* 📑 3단: 좌우 화살표가 있는 탭 바 내비게이션 */}
          <div className={styles.settingsTabBarNavWrapper}>
            <button
              type="button"
              className={styles.settingsTabNavBtn}
              onClick={handlePrevTab}
              aria-label="이전 설정 탭"
              title="이전 설정 탭 (←)"
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                <path d="m15 18-6-6 6-6"/>
              </svg>
            </button>

            <div
              ref={settingsTabBarRef}
              className={styles.settingsTabBar}
              role="tablist"
              aria-label="설정 카테고리"
              onKeyDown={handleSettingsTabKeyDown}
              onWheel={handleSettingsTabWheel}
            >
              {SETTINGS_TABS.map((tab) => (
                <button
                  key={tab.id}
                  id={`settings-tab-${tab.id}`}
                  type="button"
                  role="tab"
                  aria-selected={activeTab === tab.id}
                  aria-controls={`settings-panel-${tab.id}`}
                  tabIndex={activeTab === tab.id ? 0 : -1}
                  data-settings-tab={tab.id}
                  className={`${styles.settingsTabBtn} ${activeTab === tab.id ? styles.settingsTabBtnActive : ""}`}
                  onClick={() => selectSettingsTab(tab.id)}
                >
                  <span>{tab.icon}</span>
                  <span>{tab.label}</span>
                </button>
              ))}
            </div>

            <button
              type="button"
              className={styles.settingsTabNavBtn}
              onClick={handleNextTab}
              aria-label="다음 설정 탭"
              title="다음 설정 탭 (→)"
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                <path d="m9 18 6-6-6-6"/>
              </svg>
            </button>
          </div>
        </div>

        {activeTab === "mailbox" && (
          <div id="settings-panel-mailbox" role="tabpanel" aria-labelledby="settings-tab-mailbox" className={styles.settingsTabPanel}>
            <MailboxSection
              connections={connections}
              loadingMails={loadingMails}
              connectingMail={connectingMail}
              disconnectingMail={disconnectingMail}
              errors={errors}
              onOpenImap={setImapProvider}
              onDisconnect={onDisconnect}
            />
          </div>
        )}

        {/* 🔌 1. 서비스 연동 탭 */}
        {activeTab === "connections" && (
          <div id="settings-panel-connections" role="tabpanel" aria-labelledby="settings-tab-connections" className={styles.settingsTabPanel}>
            <ConnectionsSection
              connections={connections}
              loadingMails={loadingMails}
              errors={errors}
              driveBackupEnabled={driveBackupEnabled}
              onChangeDriveBackupEnabled={onChangeDriveBackupEnabled}
              youtubeSyncEnabled={youtubeSyncEnabled}
              onChangeYoutubeSyncEnabled={onChangeYoutubeSyncEnabled}
              sparkEnabled={sparkEnabled}
              onChangeSparkEnabled={onChangeSparkEnabled}
              fsaSupported={fsaSupported}
              browserObsidian={browserObsidian}
              browserDocs={browserDocs}
              browserLlm={browserLlm}
              browserNeedsPermission={browserNeedsPermission}
              onDisconnect={onDisconnect}
              onConnectPath={onConnectPath}
              onConnectNotion={onConnectNotion}
              onOpenMailbox={() => {
                selectSettingsTab("mailbox");
                settingsTabBarRef.current?.querySelector<HTMLElement>("#settings-tab-mailbox")?.focus();
              }}
              onAddLocalDocFolder={onAddLocalDocFolder}
              onRemoveLocalDocFolder={onRemoveLocalDocFolder}
              onConnectBrowserFolder={onConnectBrowserFolder}
              onDisconnectBrowserFolder={onDisconnectBrowserFolder}
              onRegrantBrowserFolders={onRegrantBrowserFolders}
              onPickFolder={onPickFolder}
            />

            <DataStorageSection storageStatus={defaultStorageStatus} onRetrySync={onRetrySync} />

            {/* PC 로컬 원문 보관 */}
            <div className={styles.card} style={{ marginTop: 16, marginBottom: 16 }}>
              <div className={styles.cardTitle} style={{ fontSize: "0.9rem", marginBottom: 12 }}>
                회의록·메모 원문 보관
              </div>
              <div className={styles.settingToggleList}>
                <label className={styles.settingToggleRow}>
                  <div className={styles.settingToggleCopy}>
                    <span className={styles.settingToggleTitle}>PC 대용량 스토리지 원문 보관</span>
                    <div className={styles.settingToggleDesc}>
                      붙여넣은 메모/회의록 원문 텍스트 전체를 PC 내 대용량 저장소에 무제한 보관합니다.
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={rawEnabled}
                    onChange={(e) => onChangeRawEnabled(e.target.checked)}
                  />
                </label>
              </div>
            </div>
          </div>
        )}

        {/* 🤖 2. AI & 자동화 탭 */}
        {activeTab === "ai" && (
          <div id="settings-panel-ai" role="tabpanel" aria-labelledby="settings-tab-ai" className={styles.settingsTabPanel}>
            <CopilotCustomSection
              config={copilotConfig}
              onChangeConfig={onChangeCopilotConfig}
              followupHours={followupHours}
              onChangeFollowupHours={onChangeFollowupHours}
            />

            <AutomationRulesSection
              rules={rules}
              onChangeRules={onChangeRules}
              ruleInput={ruleInput}
              onChangeRuleInput={onChangeRuleInput}
              ruleBusy={ruleBusy}
              onAddRule={onAddRule}
            />

            {/* 🧪 실험실 기능 (Experimental Labs) */}
            <div className={styles.card} style={{ marginTop: 16 }}>
              <div className={styles.cardTitle} style={{ fontSize: "0.9rem", marginBottom: 10, display: "flex", alignItems: "center", gap: 6 }}>
                <span>🧪 실험실 기능 (Experimental Labs)</span>
              </div>
              <div className={styles.settingToggleList}>
                <label className={styles.settingToggleItem}>
                  <div className={styles.settingToggleCopy}>
                    <span className={styles.settingToggleTitle}>💬 자연스러운 캐릭터 대화</span>
                    <div className={styles.settingToggleDesc}>
                      인사·칭찬·농담·감정 표현에는 업무 데이터를 조회하지 않고 자연스럽게 대화합니다. 시험 기간에는 언제든 기존 업무 Copilot 방식으로 되돌릴 수 있으며, 서버 롤아웃이 닫혀 있으면 설정을 켜도 활성화되지 않습니다.
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={conversationEnabled}
                    onChange={(e) => onChangeConversationEnabled?.(e.target.checked)}
                    aria-label="자연스러운 캐릭터 대화 실험 활성화"
                  />
                </label>
                <label className={styles.settingToggleItem}>
                  <div className={styles.settingToggleCopy}>
                    <span className={styles.settingToggleTitle}>🖌️ AI 캔버스 작업 공간 (Chrome Canary 온디바이스 AI)</span>
                    <div className={styles.settingToggleDesc}>
                      대화 내용을 실시간 마크다운 문서로 분할 편집하고, Chrome Canary의 온디바이스 Gemini Nano 또는 클라우드 AI로 문서를 다듬거나 할 일을 자동 추출합니다.
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={canvasEnabled}
                    onChange={(e) => onChangeCanvasEnabled?.(e.target.checked)}
                    aria-label="AI 캔버스 실험실 기능 활성화"
                  />
                </label>
                <label className={styles.settingToggleItem}>
                  <div className={styles.settingToggleCopy}>
                    <span className={styles.settingToggleTitle}>📌 데스크톱 플로팅 바리스타</span>
                    <div className={styles.settingToggleDesc}>
                      설치 없이 웹 미니 카드를 다른 창 위에 띄웁니다. 미니카드가 열리면 본창이 자동으로 최소화되고, 미니카드에서 대화창 열기나 닫기 시 본창이 다시 복원됩니다. 별도 데스크톱 앱과 연결하는 방식도 함께 지원합니다.
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={desktopPipEnabled}
                    onChange={(e) => onChangeDesktopPipEnabled?.(e.target.checked)}
                    aria-label="데스크톱 플로팅 바리스타 실험실 기능 활성화"
                  />
                </label>
                {desktopPipEnabled && <>
                  <button type="button" className={styles.btn} onClick={() => window.dispatchEvent(new Event("coffeetide:open-web-barista"))}>웹 미니 카드 띄우기</button>
                  <button type="button" className={styles.btn} onClick={() => window.dispatchEvent(new Event("coffeetide:open-desktop-barista"))}>데스크톱 앱 연결</button>
                </>}
              </div>
            </div>
          </div>
        )}

        {/* 🌤️ 3. 알림 & 일상 탭 */}
        {activeTab === "lifestyle" && (
          <div id="settings-panel-lifestyle" role="tabpanel" aria-labelledby="settings-tab-lifestyle" className={styles.settingsTabPanel}>
            <NotificationSection
              pushSupported={pushSupported}
              pushEndpoint={pushEndpoint}
              pushBusy={pushBusy}
              notifPerm={notifPerm}
              briefTime={briefTime}
              onChangeBriefTime={onChangeBriefTime}
              onToggle={onToggleNotification}
              onTestPush={onTestPush}
            />

            <WeatherSection
              enabled={weatherEnabled}
              busy={weatherBusy}
              weather={weatherData}
              onEnable={onEnableWeatherLocation}
              onDisable={onDisableWeatherLocation}
            />

            <CommuteSection
              config={commuteConfig}
              onChange={onChangeCommuteConfig}
              timetables={commuteTimetables}
              onChangeTimetables={onChangeCommuteTimetables}
              onCaptureCoords={onCaptureCommuteCoords}
            />
          </div>
        )}

        {/* ⚙️ 1. 일반 탭 */}
        {activeTab === "general" && (
          <div id="settings-panel-general" role="tabpanel" aria-labelledby="settings-tab-general" className={styles.settingsTabPanel}>
            {/* 🖥️ 화면 뷰 모드 설정 */}
            <div className={styles.card} style={{ marginBottom: 16 }}>
              <div className={styles.cardTitle} style={{ fontSize: "0.9rem", marginBottom: 10 }}>
                화면 보기
              </div>
              <div className={styles.settingToggleList}>
                {onChangeTheme && (
                  <div style={{ marginBottom: 14 }}>
                    <label style={{ fontSize: "0.82rem", fontWeight: 600, display: "block", marginBottom: 6 }}>
                      테마 색상
                    </label>
                    <select
                      className={styles.input}
                      value={theme}
                      onChange={(e) => onChangeTheme(e.target.value as Theme)}
                      style={{ width: "100%" }}
                      aria-label="테마 색상 선택"
                    >
                      <option value="notebook">커피타이드 (기본)</option>
                      <option value="dark">다크</option>
                      <option value="light">라이트</option>
                      <option value="simple">심플(다크)</option>
                      <option value="coffee">에스프레소</option>
                      <option value="mega">메가커피</option>
                      <option value="kustom">커스텀커피</option>
                    </select>
                  </div>
                )}

                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8, marginTop: 4 }}>
                  <button
                    type="button"
                    className={`${styles.btn} ${!compactMode ? styles.btnPrimary : styles.btnSecondary}`}
                    style={{
                      padding: "9px 12px",
                      fontSize: "0.82rem",
                      display: "flex",
                      flexDirection: "column",
                      alignItems: "center",
                      justifyContent: "center",
                      gap: 4,
                      fontWeight: !compactMode ? 700 : 500,
                    }}
                    onClick={() => onChangeCompactMode(false)}
                    aria-pressed={!compactMode}
                  >
                    <span>일반 뷰</span>
                    <small style={{ opacity: 0.8, fontSize: "0.72rem" }}>PC 넓은 화면 기본</small>
                  </button>
                  <button
                    type="button"
                    className={`${styles.btn} ${compactMode ? styles.btnPrimary : styles.btnSecondary}`}
                    style={{
                      padding: "9px 12px",
                      fontSize: "0.82rem",
                      display: "flex",
                      flexDirection: "column",
                      alignItems: "center",
                      justifyContent: "center",
                      gap: 4,
                      fontWeight: compactMode ? 700 : 500,
                    }}
                    onClick={() => onChangeCompactMode(true)}
                    aria-pressed={compactMode}
                  >
                    <span>축소(컴팩트) 뷰</span>
                    <small style={{ opacity: 0.8, fontSize: "0.72rem" }}>여백과 카드 밀도 축소</small>
                  </button>
                </div>
                <div className={styles.settingToggleDesc} style={{ marginTop: 10, lineHeight: 1.5, fontSize: "0.78rem" }}>
                  • <b>일반 뷰</b>: 카드 여백을 넉넉하게 표시합니다.<br />
                  • <b>축소(컴팩트) 뷰</b>: 같은 내용을 더 높은 밀도로 표시합니다. 업무·AI·휴식 도구 탭은 두 모드에서 동일하게 유지됩니다.<br />
                  • <i>(미설정 시 모바일 기기는 축소 뷰, PC 환경은 일반 뷰로 자동 시작됩니다.)</i>
                </div>

                {(onChangeViewWindow || onChangeFetchLimit) && (
                  <div style={{ marginTop: 14, paddingTop: 12, borderTop: "1px solid var(--border)", display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
                    {onChangeViewWindow && (
                      <div>
                        <label style={{ fontSize: "0.8rem", fontWeight: 600, display: "block", marginBottom: 4 }}>
                          항목 표시 기간
                        </label>
                        <select
                          className={styles.input}
                          value={String(viewWindow)}
                          onChange={(e) =>
                            onChangeViewWindow(e.target.value === "auto" ? "auto" : Number(e.target.value))
                          }
                          style={{ width: "100%" }}
                          aria-label="외부 항목 표시 기간"
                        >
                          <option value="auto">자동</option>
                          {WINDOW_TIERS_DAYS.map((d) => (
                            <option key={d} value={d}>
                              최근 {d}일
                            </option>
                          ))}
                        </select>
                      </div>
                    )}
                    {onChangeFetchLimit && (
                      <div>
                        <label style={{ fontSize: "0.8rem", fontWeight: 600, display: "block", marginBottom: 4 }}>
                          채널별 수집 건수
                        </label>
                        <select
                          className={styles.input}
                          value={fetchLimit}
                          onChange={(e) => onChangeFetchLimit(Number(e.target.value))}
                          style={{ width: "100%" }}
                          aria-label="채널별 수집 건수 상한"
                        >
                          <option value={10}>10건</option>
                          <option value={20}>20건</option>
                          <option value={50}>50건</option>
                        </select>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>

            {/* ⌨️ 키보드 기본 단축키 안내 아코디언 카드 */}
            <div className={styles.card} style={{ marginBottom: 16 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
                <div style={{ flex: 1, minWidth: 200 }}>
                  <div className={styles.cardTitle} style={{ fontSize: "0.9rem", marginBottom: 4, display: "flex", alignItems: "center", gap: 6 }}>
                    <span>⌨️</span> 키보드 단축키
                  </div>
                  <p className={styles.connNote} style={{ margin: 0, fontSize: "0.78rem" }}>
                    coffeeTide의 주요 기능을 마우스 없이 빠르게 실행할 수 있습니다.
                  </p>
                </div>
                <button
                  type="button"
                  className={`${styles.btn} ${showShortcutsGuide ? styles.btnSecondary : styles.btnPrimary}`}
                  onClick={() => setShowShortcutsGuide((prev) => !prev)}
                  style={{
                    padding: "7px 14px",
                    fontSize: "0.82rem",
                    fontWeight: 600,
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 6,
                  }}
                  aria-expanded={showShortcutsGuide}
                >
                  <span>{showShortcutsGuide ? "단축키 접기 ▲" : "단축키 보기 ▼"}</span>
                </button>
              </div>

              {showShortcutsGuide && (
                <div
                  style={{
                    marginTop: 14,
                    paddingTop: 12,
                    borderTop: "1px solid var(--border)",
                    display: "flex",
                    flexDirection: "column",
                    gap: 8,
                  }}
                >
                  {[
                    {
                      keys: ["왼쪽 Shift", "두 번"],
                      title: "AI 바리스타 즉시 호출 (톡톡)",
                      desc: "왼쪽 Shift를 빠르게 두 번 눌렀다 떼면 대화창이 열립니다. Windows 데스크톱 바리스타가 실행 중이면 다른 앱에서도 호출할 수 있습니다.",
                    },
                    {
                      keys: ["Ctrl", "L"],
                      altKeys: ["Ctrl", "I"],
                      title: "텍스트 인용",
                      desc: "선택한 텍스트를 AI 바리스타 대화창에 인용 주입합니다.",
                    },
                    {
                      keys: ["Ctrl", "Enter"],
                      title: "메시지 전송 & 카드 즉시 실행",
                      desc: "대화창에서 메시지를 전송하거나, AI가 제안한 업무/일정 승인 카드를 즉시 실행합니다.",
                    },
                    {
                      keys: ["Ctrl", "D"],
                      title: "대화형 작업 취소",
                      desc: "AI의 확인 질문이나 제안된 작업 카드를 즉시 취소/닫기 처리합니다.",
                    },
                    {
                      keys: ["Esc"],
                      title: "창 / 모달 닫기",
                      desc: "현재 열려 있는 설정 창, 상세 패널, 팝업을 즉시 닫습니다.",
                    },
                    {
                      keys: ["Space"],
                      title: "캔버스 메모 넘기기",
                      desc: "캔버스 뷰에서 다음 메모로 전환하거나 완료 처리합니다.",
                    },
                  ].map((item, idx) => (
                    <div
                      key={idx}
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        gap: 12,
                        padding: "8px 10px",
                        borderRadius: 8,
                        backgroundColor: "var(--surface-subtle, rgba(0,0,0,0.02))",
                        border: "1px solid var(--border-subtle, rgba(0,0,0,0.05))",
                        flexWrap: "wrap",
                      }}
                    >
                      <div style={{ flex: 1, minWidth: 200 }}>
                        <div style={{ fontSize: "0.82rem", fontWeight: 600, color: "var(--text)" }}>
                          {item.title}
                        </div>
                        <div style={{ fontSize: "0.74rem", color: "var(--text-dim)", marginTop: 2 }}>
                          {item.desc}
                        </div>
                      </div>
                      <div style={{ display: "flex", gap: 4, alignItems: "center" }}>
                        {item.keys.map((k, kIdx) => (
                          <React.Fragment key={kIdx}>
                            {kIdx > 0 && <span style={{ fontSize: "0.75rem", color: "var(--text-dim)" }}>+</span>}
                            <kbd
                              style={{
                                display: "inline-block",
                                padding: "2px 7px",
                                fontSize: "0.75rem",
                                fontFamily: "inherit",
                                fontWeight: 700,
                                borderRadius: 5,
                                border: "1px solid var(--border)",
                                backgroundColor: "var(--surface)",
                                boxShadow: "0 1px 2px rgba(0,0,0,0.08)",
                                color: "var(--text)",
                              }}
                            >
                              {k}
                            </kbd>
                          </React.Fragment>
                        ))}
                        {item.altKeys && (
                          <>
                            <span style={{ fontSize: "0.75rem", color: "var(--text-dim)", margin: "0 2px" }}>/</span>
                            {item.altKeys.map((k, kIdx) => (
                              <React.Fragment key={kIdx}>
                                {kIdx > 0 && <span style={{ fontSize: "0.75rem", color: "var(--text-dim)" }}>+</span>}
                                <kbd
                                  style={{
                                    display: "inline-block",
                                    padding: "2px 7px",
                                    fontSize: "0.75rem",
                                    fontFamily: "inherit",
                                    fontWeight: 700,
                                    borderRadius: 5,
                                    border: "1px solid var(--border)",
                                    backgroundColor: "var(--surface)",
                                    boxShadow: "0 1px 2px rgba(0,0,0,0.08)",
                                    color: "var(--text)",
                                  }}
                                >
                                  {k}
                                </kbd>
                              </React.Fragment>
                            ))}
                          </>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className={styles.accountManagementCard}>
              <div>
                <div className={styles.cardTitle} style={{ marginBottom: 6 }}>
                  계정 및 개인정보
                </div>
                <p className={styles.connNote}>
                  저장 항목과 보유 기간은 <a href="/privacy">개인정보처리방침</a>에서 확인할 수 있어요.
                </p>
              </div>
              {accountEmail && (
                <button
                  type="button"
                  className={`${styles.btn} ${styles.btnDanger}`}
                  onClick={() => void confirmAccountDeletion()}
                  disabled={accountDeleteBusy}
                >
                  {accountDeleteBusy ? "계정 삭제 중…" : "계정 및 서버 데이터 삭제"}
                </button>
              )}
            </div>
          </div>
        )}

        {/* 🧩 5. 휴식·도구 탭 */}
        {activeTab === "tools" && (
          <div id="settings-panel-tools" role="tabpanel" aria-labelledby="settings-tab-tools" className={styles.settingsTabPanel}>
            <ShortcutsSection
              shortcuts={appShortcuts}
              onChange={onChangeAppShortcuts}
              onNotify={onNotify}
            />

            <YouTubeBundleSection key={youtubeSubscriptionKey ?? "disconnected"} onNotify={onNotify} subscriptionKey={youtubeSubscriptionKey} />

            <LocalToolsSection onNotify={onNotify} />
          </div>
        )}
      </div>
    </div>
  );
}
