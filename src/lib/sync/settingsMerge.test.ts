import { describe, expect, it } from "vitest";
import type { CustomWidgetConfig } from "@/app/components/CustomNewsWidget";
import type { AutomationRule } from "../automation/rules";
import type { CopilotUserConfig } from "../ai/harness";
import {
  MAX_SCRATCHPAD_SYNC_LENGTH,
  applySyncedCopilotConfig,
  clampScratchpadContent,
  mergeSettingsEnvelopes,
  mergeUserCloudSettings,
  normalizeThreadsChannels,
  parseDbSettingsEnvelopes,
  refreshSettingsMeta,
  shouldReplaceCollection,
  stripCopilotDeviceFields,
  type SettingsMetaMap,
  type SyncedSettingsSnapshot,
  type UserSettingsEnvelopeMap,
} from "./settingsMerge";

describe("settingsMerge", () => {
  it("keeps deleted widget deleted when cloud widgets updatedAt is newer than local", () => {
    const remainingWidget: CustomWidgetConfig = {
      id: "w-keep",
      name: "남은 위젯",
      url: "https://example.com/keep",
      createdAt: "2026-11-10T00:00:00.000Z",
    };
    const deletedOnDeviceA: CustomWidgetConfig = {
      id: "w-deleted",
      name: "기기 A에서 삭제한 위젯",
      url: "https://example.com/deleted",
      createdAt: "2026-11-10T00:00:00.000Z",
    };

    const merged = mergeUserCloudSettings({
      cloud: {
        widgets: [remainingWidget],
        rules: [],
        dismissedIds: ["mail-1"],
        settings: {
          widgets: { updatedAt: "2026-11-11T10:00:00.000Z" },
        },
      },
      local: {
        widgets: [remainingWidget, deletedOnDeviceA],
        rules: [],
        dismissedIds: ["mail-2"],
        settings: {
          widgets: { updatedAt: "2026-11-11T09:00:00.000Z" },
        },
      },
    });

    expect(merged.widgets.map((w) => w.id)).toEqual(["w-keep"]);
    expect(merged.dismissedIds.sort()).toEqual(["mail-1", "mail-2"]);
  });

  it("keeps updated rule from cloud instead of letting stale local value win", () => {
    const cloudRule: AutomationRule = {
      id: "r-1",
      field: "sender",
      value: "boss@company.com",
      action: "urgent",
      enabled: false,
    };
    const staleLocalRule: AutomationRule = {
      id: "r-1",
      field: "sender",
      value: "boss@company.com",
      action: "urgent",
      enabled: true,
    };

    const merged = mergeUserCloudSettings({
      cloud: {
        widgets: [],
        rules: [cloudRule],
        dismissedIds: [],
        settings: {
          rules: { updatedAt: "2026-11-11T12:00:00.000Z" },
        },
      },
      local: {
        widgets: [],
        rules: [staleLocalRule],
        dismissedIds: [],
        settings: {
          rules: { updatedAt: "2026-11-11T08:00:00.000Z" },
        },
      },
    });

    expect(merged.rules).toEqual([cloudRule]);
  });

  it("merges individual settings by newest updatedAt", () => {
    const cloud: UserSettingsEnvelopeMap = {
      copilot: {
        value: { baristaName: "카리나", presetId: "karina", tone: "friendly" },
        updatedAt: "2026-11-11T11:00:00.000Z",
      },
      followupHours: {
        value: 12,
        updatedAt: "2026-11-11T09:00:00.000Z",
      },
    };
    const local: UserSettingsEnvelopeMap = {
      copilot: {
        value: { baristaName: "테드", presetId: "ted", tone: "concise" },
        updatedAt: "2026-11-11T10:00:00.000Z",
      },
      followupHours: {
        value: 48,
        updatedAt: "2026-11-11T12:00:00.000Z",
      },
      briefTime: {
        value: "07:30",
        updatedAt: "2026-11-11T12:00:00.000Z",
      },
    };

    const merged = mergeSettingsEnvelopes(cloud, local);
    expect(merged.copilot?.value.presetId).toBe("karina");
    expect(merged.followupHours?.value).toBe(48);
    expect(merged.briefTime?.value).toBe("07:30");
  });

  it("preserves device-specific aiProvider when stripping or applying copilot config", () => {
    const pcConfig: CopilotUserConfig = {
      aiProvider: "claude_cli",
      baristaName: "카리나",
      presetId: "karina",
      tone: "friendly",
      customToneText: "",
      customInstructions: "간결하게",
      includeTimeEstimate: true,
    };

    const stripped = stripCopilotDeviceFields(pcConfig);
    expect("aiProvider" in stripped).toBe(false);

    const mobileCurrent: CopilotUserConfig = {
      aiProvider: "default",
      baristaName: "AI 바리스타",
      presetId: "barista",
      tone: "formal",
    };

    const appliedOnMobile = applySyncedCopilotConfig(mobileCurrent, stripped);
    expect(appliedOnMobile.aiProvider).toBe("default");
    expect(appliedOnMobile.presetId).toBe("karina");
    expect(appliedOnMobile.baristaName).toBe("카리나");
    expect(appliedOnMobile.includeTimeEstimate).toBe(true);
  });

  it("updates updatedAt only for fields that diverged from synced snapshot", () => {
    const prevMeta: SettingsMetaMap = {
      followupHours: "2026-11-10T00:00:00.000Z",
      viewWindow: "2026-11-10T00:00:00.000Z",
    };
    const syncedSnapshot: SyncedSettingsSnapshot = {
      copilot: { baristaName: "AI 바리스타", presetId: "barista", tone: "friendly" },
      followupHours: 24,
      viewWindow: "auto",
      commuteConfig: {
        enabled: false,
        homeStation: "서울역",
        workStation: "수원역",
        transportType: "public",
      },
      briefTime: "08:30",
      widgets: [],
      rules: [],
    };
    const currentSnapshot: SyncedSettingsSnapshot = {
      ...syncedSnapshot,
      followupHours: 36,
    };

    const next = refreshSettingsMeta(
      prevMeta,
      syncedSnapshot,
      currentSnapshot,
      "2026-11-11T15:00:00.000Z"
    );

    expect(next.meta.followupHours).toBe("2026-11-11T15:00:00.000Z");
    expect(next.meta.viewWindow).toBe("2026-11-10T00:00:00.000Z");
  });

  it("prevents stale or unmodified device from replacing server collection rows", () => {
    expect(
      shouldReplaceCollection(
        "2026-11-11T12:00:00.000Z",
        "2026-11-11T10:00:00.000Z"
      )
    ).toBe(false);
    expect(
      shouldReplaceCollection(
        "2026-11-11T10:00:00.000Z",
        "2026-11-11T12:00:00.000Z"
      )
    ).toBe(true);
    expect(shouldReplaceCollection(undefined, undefined)).toBe(false);
    expect(shouldReplaceCollection(undefined, "2026-11-11T12:00:00.000Z")).toBe(true);
  });

  it("syncs stage 2 youtubeBundles, threadsChannels, and scratchpadContent by latest updatedAt", () => {
    const cloud: UserSettingsEnvelopeMap = {
      youtubeBundles: {
        value: [
          {
            id: "b-keep",
            name: "유지 번들",
            icon: "📺",
            category: "custom",
            enabled: true,
            channels: [],
            updatedAt: "2026-12-09T10:00:00.000Z",
          },
        ],
        updatedAt: "2026-12-09T10:00:00.000Z",
      },
      threadsChannels: {
        value: ["openai", "anthropicai"],
        updatedAt: "2026-12-09T10:00:00.000Z",
      },
      scratchpadContent: {
        value: "PC에서 작성한 최신 메모",
        updatedAt: "2026-12-09T11:00:00.000Z",
      },
    };
    const local: UserSettingsEnvelopeMap = {
      youtubeBundles: {
        value: [
          {
            id: "b-keep",
            name: "유지 번들",
            icon: "📺",
            category: "custom",
            enabled: true,
            channels: [],
            updatedAt: "2026-12-09T09:00:00.000Z",
          },
          {
            id: "b-deleted",
            name: "삭제된 번들",
            icon: "🗑️",
            category: "custom",
            enabled: true,
            channels: [],
            updatedAt: "2026-12-09T09:00:00.000Z",
          },
        ],
        updatedAt: "2026-12-09T09:00:00.000Z",
      },
      threadsChannels: {
        value: ["zuck", "openai"],
        updatedAt: "2026-12-09T09:00:00.000Z",
      },
      scratchpadContent: {
        value: "모바일 구버전 메모",
        updatedAt: "2026-12-09T10:30:00.000Z",
      },
    };

    const merged = mergeSettingsEnvelopes(cloud, local);
    expect(merged.youtubeBundles?.value.map((b) => b.id)).toEqual(["b-keep"]);
    expect(merged.threadsChannels?.value).toEqual(["openai", "anthropicai"]);
    expect(merged.scratchpadContent?.value).toBe("PC에서 작성한 최신 메모");
  });

  it("clamps oversized scratchpad content and normalizes threads channels", () => {
    const oversized = "a".repeat(MAX_SCRATCHPAD_SYNC_LENGTH + 500);
    expect(clampScratchpadContent(oversized).length).toBe(MAX_SCRATCHPAD_SYNC_LENGTH);
    expect(normalizeThreadsChannels([" @OpenAI ", "openai", "Zuck", ""])).toEqual([
      "openai",
      "zuck",
    ]);

    const parsed = parseDbSettingsEnvelopes({
      threadsChannels: { value: ["@OpenAI", "ZUCK"], updatedAt: "2026-12-09T10:00:00.000Z" },
      scratchpadContent: { value: oversized, updatedAt: "2026-12-09T10:00:00.000Z" },
    });
    expect(parsed?.threadsChannels?.value).toEqual(["openai", "zuck"]);
    expect(parsed?.scratchpadContent?.value.length).toBe(MAX_SCRATCHPAD_SYNC_LENGTH);
  });

  it("does not mark newly added stage 2 keys as locally modified when migrating from stage 1 snapshot", () => {
    const legacyStage1Synced: SyncedSettingsSnapshot = {
      copilot: { baristaName: "AI 바리스타", presetId: "barista", tone: "friendly" },
      followupHours: 24,
      viewWindow: "auto",
      commuteConfig: {
        enabled: false,
        homeStation: "서울역",
        workStation: "수원역",
        transportType: "public",
      },
      briefTime: "08:30",
      widgets: [],
      rules: [],
    };
    const stage2Current: SyncedSettingsSnapshot = {
      ...legacyStage1Synced,
      youtubeBundles: [],
      threadsChannels: ["zuck", "openai"],
      scratchpadContent: "",
    };

    const next = refreshSettingsMeta({}, legacyStage1Synced, stage2Current, "2026-12-09T12:00:00.000Z");
    expect(next.changedKeys).toEqual([]);
  });
});
