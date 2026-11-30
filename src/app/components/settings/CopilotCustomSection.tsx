"use client";

import React, { useEffect, useRef, useState } from "react";
import { getBaristaStory } from "@/lib/ai/baristaStory";
import { CopilotUserConfig, PERSONA_PRESETS, PersonaPreset } from "@/lib/ai/harness";
import { getPersonaEffect } from "@/lib/ai/personaEffects";
import type { CompanionFeatureStatus } from "@/lib/companion/contracts";
import { UiIcon } from "../UiIcon";
import { TerminalAiSection } from "./TerminalAiSection";
import { CompanionMemoryModal } from "@/app/components/companion/CompanionMemoryModal";
import { CompanionGrowthCard } from "@/app/components/companion/CompanionGrowthCard";
import styles from "../../page.module.css";
import galleryStyles from "./copilotCustomSection.module.css";

interface Props {
  config: CopilotUserConfig;
  onChangeConfig: (next: CopilotUserConfig) => void;
  followupHours?: number;
  onChangeFollowupHours?: (hours: number) => void;
}

type FilterCategory = "all" | PersonaPreset["category"];

const CATEGORY_TABS: { id: FilterCategory; label: string; icon: string }[] = [
  { id: "all", label: "전체 캐릭터", icon: "✨" },
  { id: "story", label: "스토리모드", icon: "📖" },
  { id: "office", label: "오피스 & 비서", icon: "💼" },
  { id: "fantasy", label: "판타지 & 서브컬처", icon: "🪄" },
  { id: "daily", label: "일상 & 츤데레", icon: "☕" },
  { id: "animal", label: "귀여운 동물", icon: "🐾" },
  { id: "special", label: "커스텀", icon: "✍️" },
];

export function CopilotCustomSection({
  config,
  onChangeConfig,
  followupHours = 24,
  onChangeFollowupHours,
}: Props) {
  const [activeCategory, setActiveCategory] = useState<FilterCategory>("all");
  const [showMemoryModal, setShowMemoryModal] = useState(false);
  const [companionEnabled, setCompanionEnabled] = useState(false);
  const [companionStatus, setCompanionStatus] = useState<CompanionFeatureStatus | null>(null);
  const [companionAccountMode, setCompanionAccountMode] = useState(true);
  const [companionStatusLoading, setCompanionStatusLoading] = useState(true);
  const [companionStatusMessage, setCompanionStatusMessage] = useState<string | null>(null);
  const currentName = config.baristaName ?? "AI 바리스타";
  const galleryRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = galleryRef.current;
    if (!el) return;

    const onWheel = (e: WheelEvent) => {
      if (el.scrollWidth <= el.clientWidth) return;
      const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
      if (delta === 0) return;

      const isAtStart = el.scrollLeft <= 0 && delta < 0;
      const isAtEnd = el.scrollLeft + el.clientWidth >= el.scrollWidth - 1 && delta > 0;
      if (isAtStart || isAtEnd) {
        return;
      }

      e.preventDefault();
      el.scrollLeft += delta;
    };

    el.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      el.removeEventListener("wheel", onWheel);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const response = await fetch("/api/companion/status");
        const data = await response.json();
        if (cancelled) return;
        if (response.ok && data.success) {
          setCompanionAccountMode(true);
          setCompanionEnabled(data.settings?.enabled === true);
          setCompanionStatus(data.status || null);
          if (data.status?.available === false) {
            setCompanionStatusMessage(
              data.status.reason === "kill_switch"
                ? "서버 안전 중지 상태라 현재 활성화할 수 없습니다."
                : "현재 시험 운영 대상이 아니거나 서버 기능이 꺼져 있습니다."
            );
          } else {
            setCompanionStatusMessage(null);
          }
        } else {
          setCompanionAccountMode(response.status !== 401);
          setCompanionStatusMessage(
            response.status === 401
              ? "게스트 기억은 이 기기에만 저장됩니다."
              : "컴패니언 기능 상태를 확인하지 못했습니다."
          );
        }
      } catch {
        if (!cancelled) setCompanionStatusMessage("컴패니언 기능 상태를 확인하지 못했습니다.");
      } finally {
        if (!cancelled) setCompanionStatusLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const handleToggleCompanion = async (enabled: boolean) => {
    const previous = companionEnabled;
    setCompanionEnabled(enabled);
    setCompanionStatusLoading(true);
    setCompanionStatusMessage(null);
    try {
      const response = await fetch("/api/companion/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled }),
      });
      const data = await response.json();
      if (!response.ok || !data.success) throw new Error(data.error || "settings_save_failed");
      setCompanionStatus(data.status || null);
    } catch {
      setCompanionEnabled(previous);
      setCompanionStatusMessage("설정을 저장하지 못했습니다. 잠시 후 다시 시도해 주세요.");
    } finally {
      setCompanionStatusLoading(false);
    }
  };

  const handleSelectPreset = (preset: PersonaPreset) => {
    onChangeConfig({
      ...config,
      presetId: preset.id,
      baristaName: preset.baristaName,
      tone: preset.tone,
      customToneText: preset.customToneText ?? "",
      customInstructions: preset.customInstructions ?? config.customInstructions ?? "",
    });
  };

  const handleChangeName = (e: React.ChangeEvent<HTMLInputElement>) => {
    onChangeConfig({ ...config, baristaName: e.target.value });
  };

  const handleChangeTone = (e: React.ChangeEvent<HTMLSelectElement>) => {
    onChangeConfig({
      ...config,
      tone: e.target.value as CopilotUserConfig["tone"],
    });
  };

  const handleChangeCustomToneText = (e: React.ChangeEvent<HTMLInputElement>) => {
    onChangeConfig({ ...config, customToneText: e.target.value });
  };

  const handleChangeInstructions = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    onChangeConfig({ ...config, customInstructions: e.target.value });
  };

  const handleToggleTimeEstimate = (e: React.ChangeEvent<HTMLInputElement>) => {
    onChangeConfig({ ...config, includeTimeEstimate: e.target.checked });
  };

  const filteredPresets = PERSONA_PRESETS.filter((preset) => {
    if (activeCategory === "story") {
      return getBaristaStory(preset.id) !== undefined;
    }
    return activeCategory === "all" || preset.category === activeCategory;
  });

  const selectedPresetId = config.presetId || getBaristaStory(undefined, currentName)?.presetId;
  const selectedPreset =
    PERSONA_PRESETS.find((p) => p.id === selectedPresetId) ||
    PERSONA_PRESETS.find((p) => p.baristaName === currentName) ||
    PERSONA_PRESETS[0];

  const previewGreeting = selectedPreset.previewGreeting;
  const previewResponse = selectedPreset.previewResponse;

  return (
    <section className={styles.card} style={{ border: "none", padding: "10px 0" }}>
      <div className={styles.cardTitle} style={{ marginBottom: "12px" }}>
        🎭 AI 캐릭터 & 페르소나 설정
      </div>
      <TerminalAiSection config={config} onChangeConfig={onChangeConfig} />

      {/* 🏷️ 카테고리 필터 탭 */}
      <div
        style={{
          display: "flex",
          gap: "6px",
          overflowX: "auto",
          paddingBottom: "8px",
          marginBottom: "12px",
          scrollbarWidth: "none",
          WebkitOverflowScrolling: "touch",
        }}
      >
        {CATEGORY_TABS.map((tab) => (
          <button
            key={tab.id}
            type="button"
            aria-pressed={activeCategory === tab.id}
            onClick={() => setActiveCategory(tab.id)}
            style={{
              padding: "6px 12px",
              borderRadius: "20px",
              fontSize: "0.8rem",
              fontWeight: activeCategory === tab.id ? 700 : 500,
              backgroundColor: activeCategory === tab.id ? "var(--accent, #38bdf8)" : "rgba(255, 255, 255, 0.06)",
              color: activeCategory === tab.id ? "#000" : "var(--text, #eee)",
              border: "1px solid " + (activeCategory === tab.id ? "var(--accent, #38bdf8)" : "rgba(255, 255, 255, 0.1)"),
              cursor: "pointer",
              whiteSpace: "nowrap",
              transition: "all 0.15s ease",
            }}
          >
            <span style={{ marginRight: "4px" }}>{tab.icon}</span>
            {tab.label}
          </button>
        ))}
      </div>

      {/* 🌟 뤼튼 크랙 감성 캐릭터 카드 갤러리 (좌우 스크롤) */}
      <div style={{ marginBottom: "16px" }}>
        <div
          ref={galleryRef}
          style={{
            display: "flex",
            flexDirection: "row",
            alignItems: "stretch",
            gap: "10px",
            overflowX: "auto",
            overflowY: "hidden",
            padding: "4px 2px 12px 2px",
            borderRadius: "8px",
            scrollBehavior: "smooth",
            WebkitOverflowScrolling: "touch",
            scrollbarWidth: "thin",
          }}
        >
          {filteredPresets.map((preset) => {
            const isSelected =
              selectedPresetId === preset.id ||
              (!selectedPresetId && preset.id === "karina" && currentName === "카리나");

            return (
              <button
                key={preset.id}
                type="button"
                aria-pressed={isSelected}
                onClick={() => handleSelectPreset(preset)}
                style={{
                  flex: "0 0 200px",
                  minWidth: "200px",
                  maxWidth: "220px",
                  padding: "10px 12px",
                  borderRadius: "10px",
                  backgroundColor: isSelected ? "rgba(56, 189, 248, 0.12)" : "rgba(255, 255, 255, 0.03)",
                  border: isSelected ? "2px solid var(--accent, #38bdf8)" : "1px solid rgba(255, 255, 255, 0.08)",
                  cursor: "pointer",
                  display: "flex",
                  flexDirection: "column",
                  gap: "6px",
                  textAlign: "start",
                  fontFamily: "inherit",
                  lineHeight: "inherit",
                  transition: "all 0.15s ease",
                  boxShadow: isSelected ? "0 0 12px rgba(56, 189, 248, 0.25)" : "none",
                }}
              >
                <span style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                  <span style={{ fontSize: "0.78rem", padding: "2px 6px", borderRadius: "6px", backgroundColor: "rgba(255, 255, 255, 0.08)", color: "var(--text-dim, #aaa)" }}>
                    {preset.badge}
                  </span>
                  {isSelected && (
                    <span style={{ fontSize: "0.75rem", color: "var(--accent, #38bdf8)", fontWeight: 700 }}>
                      선택됨 ✓
                    </span>
                  )}
                </span>
                <span style={{ display: "flex", alignItems: "center", gap: "9px", minWidth: 0 }}>
                  <span className={galleryStyles.portrait}>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={getPersonaEffect(preset.id).avatarIdle}
                      alt=""
                      width={54}
                      height={54}
                      loading="lazy"
                      decoding="async"
                      style={{ width: 54, height: 54, flexShrink: 0, objectFit: "cover", objectPosition: "center 25%", borderRadius: "50%" }}
                    />
                    {getBaristaStory(preset.id) && <span className={galleryStyles.storyBadge}>스토리모드 지원</span>}
                  </span>
                  <span style={{ minWidth: 0 }}>
                    <span style={{ display: "block", fontSize: "0.88rem", fontWeight: 700, color: "var(--text, #fff)" }}>
                      {preset.name}
                    </span>
                    {preset.officeRole && (
                      <span style={{ display: "block", fontSize: "0.72rem", color: "var(--accent, #38bdf8)", fontWeight: 600, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                        {preset.officeRole}
                      </span>
                    )}
                    <span style={{ fontSize: "0.75rem", color: "var(--text-dim, #888)", lineHeight: "1.3", display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical", overflow: "hidden" }}>
                      {preset.tagline}
                    </span>
                  </span>
                </span>
              </button>
            );
          })}
        </div>

        {/* 💬 실시간 캐릭터 오피스 프로필 & 대화 미리보기 */}
        <div className={styles.personaPreviewCard} style={{ marginTop: "12px" }}>
          <div className={styles.personaPreviewHeader} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "6px" }}>
            <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
              <UiIcon name="assistant" size={15} />
              <span><b>{selectedPreset.name}</b>의 오피스 프로필</span>
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
              {selectedPreset.officeRole && (
                <span style={{ fontSize: "0.74rem", padding: "2px 8px", borderRadius: "10px", background: "color-mix(in srgb, var(--accent) 15%, transparent)", color: "var(--accent)", fontWeight: 600 }}>
                  {selectedPreset.officeRole}
                </span>
              )}
              <span style={{ fontSize: "0.74rem", color: "var(--text-dim, #888)" }}>{selectedPreset.badge}</span>
            </div>
          </div>

          {/* 📖 오피스 백스토리 & 시나리오 */}
          {selectedPreset.story && (
            <div
              style={{
                fontSize: "0.8rem",
                lineHeight: "1.55",
                color: "var(--text)",
                background: "color-mix(in srgb, var(--card) 90%, transparent)",
                padding: "10px 12px",
                borderRadius: "6px",
                border: "1px solid var(--border)",
                borderLeft: "3px solid var(--accent)",
                marginBottom: "8px",
              }}
            >
              <div style={{ fontSize: "0.72rem", fontWeight: 700, color: "var(--accent)", marginBottom: "4px", display: "flex", alignItems: "center", gap: "4px" }}>
                <span>💼 오피스 스토리 & 배경 시나리오</span>
              </div>
              <div style={{ whiteSpace: "pre-line" }}>{selectedPreset.story}</div>
            </div>
          )}

          {/* 🏷️ 핵심 업무 전문성 태그 */}
          {selectedPreset.workExpertise && selectedPreset.workExpertise.length > 0 && (
            <div style={{ display: "flex", flexWrap: "wrap", gap: "6px", marginBottom: "10px" }}>
              {selectedPreset.workExpertise.map((item, idx) => (
                <span
                  key={idx}
                  style={{
                    fontSize: "0.72rem",
                    padding: "2px 8px",
                    borderRadius: "6px",
                    background: "var(--card)",
                    color: "var(--text)",
                    border: "1px solid var(--border)",
                    fontWeight: 500,
                  }}
                >
                  #{item}
                </span>
              ))}
            </div>
          )}

          <div style={{ fontSize: "0.72rem", fontWeight: 700, color: "var(--text-dim, #888)", marginBottom: "4px" }}>
            💬 대화 예시
          </div>
          <div className={styles.personaPreviewBubble}>
            <b>{selectedPreset.baristaName}</b>: &ldquo;{previewGreeting}&rdquo;
          </div>
          <div className={styles.personaPreviewBubble} style={{ whiteSpace: "pre-line", marginBottom: 0 }}>
            {previewResponse}
          </div>
        </div>
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
        <div>
          <label style={{ fontSize: "0.85rem", fontWeight: 600, display: "block", marginBottom: "4px" }}>
            캐릭터 호칭 커스텀
          </label>
          <input
            className={styles.input}
            type="text"
            placeholder="AI 바리스타"
            value={currentName}
            onChange={handleChangeName}
            maxLength={30}
          />
        </div>

        {onChangeFollowupHours && (
          <div>
            <label style={{ fontSize: "0.85rem", fontWeight: 600, display: "block", marginBottom: "4px" }}>
              팔로업 에스컬레이션 기준
            </label>
            <select
              className={styles.input}
              value={followupHours}
              onChange={(e) => onChangeFollowupHours(Number(e.target.value))}
              style={{ width: "100%", marginBottom: "4px" }}
              aria-label="팔로업 에스컬레이션 기준 시간"
            >
              <option value={12}>12시간 미응답 시 강조</option>
              <option value={24}>24시간 미응답 시 강조 (기본)</option>
              <option value={48}>48시간 미응답 시 강조</option>
              <option value={72}>72시간 미응답 시 강조</option>
            </select>
          </div>
        )}

        <div>
          <label style={{ fontSize: "0.85rem", fontWeight: 600, display: "block", marginBottom: "4px" }}>
            어조 기본 모드
          </label>
          <select
            className={styles.input}
            value={config.tone ?? "friendly"}
            onChange={handleChangeTone}
            style={{ width: "100%", marginBottom: "4px" }}
            aria-label="AI 바리스타 기본 어조"
          >
            <option value="friendly">친근한 톤 (자연스러운 지원)</option>
            <option value="formal">정중/격식 톤 (~하십시오, ~바랍니다)</option>
            <option value="concise">초간결 개조식 톤 (핵심만 신속 전달)</option>
            <option value="custom">캐릭터 고유 맞춤 톤 (프리셋/사용자 지정)</option>
          </select>
        </div>

        {config.tone === "custom" && (
          <div>
            <label style={{ fontSize: "0.85rem", fontWeight: 600, display: "block", marginBottom: "4px" }}>
              커스텀 어조 설명
            </label>
            <input
              className={styles.input}
              type="text"
              placeholder="예: 발랄하고 장난기 넘치며, 럭키비키 밈을 자연스럽게 섞는 톤"
              value={config.customToneText ?? ""}
              onChange={handleChangeCustomToneText}
              maxLength={120}
            />
          </div>
        )}

        <div>
          <label style={{ fontSize: "0.85rem", fontWeight: 600, display: "block", marginBottom: "4px" }}>
            추가 제약 조건 / 응답 규칙 (선택)
          </label>
          <textarea
            className={styles.input}
            rows={3}
            placeholder="예: 회의 준비 사항을 항상 맨 앞에 강조해줘 / 답변 끝에 3초 스트레칭 제안을 붙여줘"
            value={config.customInstructions ?? ""}
            onChange={handleChangeInstructions}
            maxLength={500}
            style={{ resize: "vertical", width: "100%" }}
          />
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: "8px", marginTop: "4px" }}>
          <input
            id="chk-time-estimate"
            type="checkbox"
            checked={config.includeTimeEstimate ?? false}
            onChange={handleToggleTimeEstimate}
          />
          <label htmlFor="chk-time-estimate" style={{ fontSize: "0.85rem", cursor: "pointer" }}>
            주요 업무 브리핑 시 합리적인 예상 소요시간([예상 30분]) 함께 표시
          </label>
        </div>

        {/* 💖 Phase 17: AI 컴패니언 관계·성장·기억 설정 */}
        <div
          style={{
            marginTop: "16px",
            padding: "12px",
            borderRadius: "8px",
            background: "rgba(244, 63, 94, 0.05)",
            border: "1px solid rgba(244, 63, 94, 0.15)",
          }}
        >
          <div style={{ fontSize: "0.88rem", fontWeight: 700, color: "#fda4af", marginBottom: "6px" }}>
            💖 AI 컴패니언 관계성 & 기억 관리 (Phase 17)
          </div>
          <div style={{ fontSize: "0.8rem", color: "var(--muted, #94a3b8)", marginBottom: "10px", lineHeight: 1.4 }}>
            캐릭터별 호감도와 계정 공통 업무 성장 분석을 활성화합니다. 선호 기억은 언제든 확인·수정·삭제할 수 있습니다.
          </div>

          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px" }}>
            <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
              <input
                id="chk-companion-growth"
                type="checkbox"
                checked={companionEnabled}
                disabled={
                  companionStatusLoading ||
                  !companionAccountMode ||
                  (!companionEnabled && companionStatus?.canToggle !== true)
                }
                onChange={(e) => void handleToggleCompanion(e.target.checked)}
              />
              <label htmlFor="chk-companion-growth" style={{ fontSize: "0.82rem", cursor: "pointer" }}>
                컴패니언 관계성 & 업무 성장 기억 기능 켜기
              </label>
            </div>
            <button
              type="button"
              onClick={() => setShowMemoryModal(true)}
              style={{
                padding: "4px 10px",
                borderRadius: "6px",
                background: "rgba(244, 63, 94, 0.15)",
                border: "1px solid rgba(244, 63, 94, 0.3)",
                color: "#fda4af",
                fontSize: "0.78rem",
                fontWeight: 600,
                cursor: "pointer",
              }}
            >
              🧠 장기 기억 관리
            </button>
          </div>

          {companionStatusMessage && (
            <div role="status" style={{ marginTop: "8px", fontSize: "0.76rem", color: "var(--muted, #94a3b8)" }}>
              {companionStatusMessage}
            </div>
          )}

          {/* 4축 주간 성장 리포트 카드 */}
          <div style={{ marginTop: "14px" }}>
            <CompanionGrowthCard
              personaId={config.presetId || "karina"}
              active={companionAccountMode && companionStatus?.active === true}
            />
          </div>
        </div>

        {/* 장기 기억 관리 모달 */}
        <CompanionMemoryModal
          isOpen={showMemoryModal}
          onClose={() => setShowMemoryModal(false)}
          storageMode={companionAccountMode ? "account" : "local"}
        />
      </div>
    </section>
  );
}
