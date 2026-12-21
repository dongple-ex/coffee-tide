"use client";

import React, { useState, useEffect } from "react";
import Image from "next/image";
import Link from "next/link";
import IcedAmericano from "./icedAmericano";
import { UiIcon } from "./UiIcon";
import { useHasUnseenUpdate } from "@/lib/appVersion";
import darkYearEndTitle from "./brand/coffee-tide-year-end-2026.webp";
import lightYearEndTitle from "./brand/coffee-tide-year-end-light-2026.webp";
import styles from "../page.module.css";
import headerStyles from "./headerControls.module.css";

export type Theme = "dark" | "light" | "simple" | "notebook" | "coffee" | "mega" | "kustom";

export interface HeaderControlsProps {
  theme: Theme;
  onLogoutHandoff: () => void;
  showConn: boolean;
  onToggleConn: () => void;
  onToggleCanvas?: () => void;
  isCanvasOpen?: boolean;
  canvasEnabled?: boolean;
  onOpenArchive?: () => void;
  onDriveOwner?: (owner?: string) => void;
}

interface BeforeInstallPromptEvent extends Event {
  readonly platforms: string[];
  readonly userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
  prompt(): Promise<void>;
}

export function HeaderControls({
  theme,
  onLogoutHandoff,
  showConn,
  onToggleConn,
  onToggleCanvas,
  isCanvasOpen,
  canvasEnabled = true,
  onOpenArchive,
  onDriveOwner,
}: HeaderControlsProps) {
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [failedTitleSource, setFailedTitleSource] = useState<string | null>(null);
  const [memoEnabled, setMemoEnabled] = useState(false);
  const hasUpdate = useHasUnseenUpdate();
  const yearEndTitle = theme === "light" || theme === "notebook" || theme === "mega" ? lightYearEndTitle : darkYearEndTitle;

  useEffect(() => {
    const controller = new AbortController();
    void fetch("/api/drive-memo/status", { cache: "no-store", signal: controller.signal })
      .then(async (response) => response.ok ? await response.json() : null)
      .then((status) => {
        if (!controller.signal.aborted) {
          setMemoEnabled(status?.enabled === true);
          onDriveOwner?.(status?.enabled && typeof status.owner === "string" ? status.owner : undefined);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setMemoEnabled(false);
        }
      });
    return () => {
      controller.abort();
      onDriveOwner?.(undefined);
    };
  }, [onDriveOwner]);

  useEffect(() => {
    const handleBeforeInstallPrompt = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e as BeforeInstallPromptEvent);
    };
    window.addEventListener("beforeinstallprompt", handleBeforeInstallPrompt as EventListener);
    return () => window.removeEventListener("beforeinstallprompt", handleBeforeInstallPrompt as EventListener);
  }, []);

  const handleInstallClick = async () => {
    if (!deferredPrompt) return;
    try {
      await deferredPrompt.prompt();
      await deferredPrompt.userChoice;
    } finally {
      // beforeinstallprompt 이벤트는 한 번만 사용할 수 있으므로 수락/거절과 관계없이 폐기한다.
      setDeferredPrompt(null);
    }
  };

  return (
    <header className={styles.header}>
      <div className={`${styles.headerRow} ${headerStyles.headerLayout}`}>
        <div className={`${styles.headerGroupLeft} ${headerStyles.titleGroup}`}>
          {failedTitleSource === yearEndTitle.src ? (
            <div className={`${styles.logo} ${headerStyles.titleFallback}`}>
              <IcedAmericano size={30} textMode="lid" /> coffee<span>Tide</span>
            </div>
          ) : (
            <Image
              key={yearEndTitle.src}
              className={headerStyles.titleArtwork}
              src={yearEndTitle}
              alt="coffee Tide"
              loading="eager"
              unoptimized
              onLoad={() => setFailedTitleSource(null)}
              onError={() => setFailedTitleSource(yearEndTitle.src)}
            />
          )}
        </div>

        <div className={`${styles.headerActionsRight} ${headerStyles.actionGroup}`}>
          {memoEnabled && (
            <Link
              href="/drive-memo"
              prefetch={false}
              target="_blank"
              rel="noopener noreferrer"
              className={`${styles.connMenuBtn} ${headerStyles.iconButton} ${headerStyles.memo}`}
              title="Drive 개인 메모·프로필·AI 기억"
              aria-label="Drive 개인 메모·프로필·AI 기억 열기 (새 창)"
            >
              <UiIcon name="pencil" />
            </Link>
          )}
          {canvasEnabled && onToggleCanvas && (
            <button
              className={`${styles.connMenuBtn} ${headerStyles.iconButton} ${isCanvasOpen ? styles.settingsTabBtnActive : ""}`}
              onClick={onToggleCanvas}
              title="AI 캔버스 작업 공간 열기/닫기"
              aria-label="AI 캔버스 열기/닫기"
              aria-pressed={isCanvasOpen ?? false}
            >
              <UiIcon name="assistant" />
            </button>
          )}
          {onOpenArchive && (
            <button
              className={`${styles.connMenuBtn} ${headerStyles.iconButton}`}
              onClick={onOpenArchive}
              title="완료 문서 아카이브 검색"
              aria-label="완료 문서 아카이브 열기"
            >
              <UiIcon name="inbox" />
            </button>
          )}
          <button
            className={`${styles.connMenuBtn} ${headerStyles.iconButton}`}
            onClick={onToggleConn}
            aria-expanded={showConn}
            aria-haspopup="dialog"
            aria-label="설정 열기/닫기"
            aria-describedby={hasUpdate ? "header-update-status" : undefined}
            title={hasUpdate ? "설정 열기/닫기 · 새 버전 업데이트 있음" : "설정 열기/닫기"}
          >
            <UiIcon name="settings" />
            {hasUpdate && (
              <>
                <span className={`${styles.headerUpdateDot} ${headerStyles.updateDot}`} aria-hidden="true" />
                <span id="header-update-status" hidden>새 버전 업데이트 있음</span>
              </>
            )}
          </button>
          <button className={styles.logoutBtnSmall} onClick={onLogoutHandoff}>
            퇴근하기
          </button>
          {deferredPrompt && (
            <button
              className={`${styles.logoutBtnSmall} ${headerStyles.installAction}`}
              style={{ backgroundColor: "var(--accent)", color: "#fff", borderColor: "transparent" }}
              onClick={handleInstallClick}
              title="독립된 창과 백그라운드 푸시 알림을 지원하는 크롬 앱(PWA) 설치"
            >
              앱 설치
            </button>
          )}
        </div>
      </div>
    </header>
  );
}
