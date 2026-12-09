import type { CustomWidgetConfig } from "@/app/components/CustomNewsWidget";
import type { AutomationRule } from "../automation/rules";
import type { CopilotUserConfig } from "../ai/harness";
import type { CommuteConfig } from "../types/commute";
import type { YouTubeBundle } from "../types/youtube";
import type { ViewWindowSetting } from "../collectWindow";

export const MAX_SCRATCHPAD_SYNC_LENGTH = 32768;

export type SyncedCopilotConfig = Omit<CopilotUserConfig, "aiProvider">;

export interface SettingEnvelope<T> {
  value: T;
  updatedAt: string;
}

export interface CollectionMetaEnvelope {
  updatedAt: string;
}

export interface UserSettingsEnvelopeMap {
  copilot?: SettingEnvelope<SyncedCopilotConfig>;
  followupHours?: SettingEnvelope<number>;
  viewWindow?: SettingEnvelope<ViewWindowSetting>;
  commuteConfig?: SettingEnvelope<CommuteConfig>;
  briefTime?: SettingEnvelope<string>;
  youtubeBundles?: SettingEnvelope<YouTubeBundle[]>;
  threadsChannels?: SettingEnvelope<string[]>;
  scratchpadContent?: SettingEnvelope<string>;
  widgets?: CollectionMetaEnvelope;
  rules?: CollectionMetaEnvelope;
}

export type SettingsKey = keyof UserSettingsEnvelopeMap;

export type SettingsMetaMap = Partial<Record<SettingsKey, string>>;

export interface SyncedSettingsSnapshot {
  copilot: SyncedCopilotConfig;
  followupHours: number;
  viewWindow: ViewWindowSetting;
  commuteConfig: CommuteConfig;
  briefTime: string;
  youtubeBundles?: YouTubeBundle[];
  threadsChannels?: string[];
  scratchpadContent?: string;
  widgets: CustomWidgetConfig[];
  rules: AutomationRule[];
}

export interface CloudSettingsBundle {
  widgets: CustomWidgetConfig[];
  rules: AutomationRule[];
  dismissedIds: string[];
  settings?: UserSettingsEnvelopeMap;
}

const VALUE_KEYS: Array<
  | "copilot"
  | "followupHours"
  | "viewWindow"
  | "commuteConfig"
  | "briefTime"
  | "youtubeBundles"
  | "threadsChannels"
  | "scratchpadContent"
> = [
  "copilot",
  "followupHours",
  "viewWindow",
  "commuteConfig",
  "briefTime",
  "youtubeBundles",
  "threadsChannels",
  "scratchpadContent",
];

const COLLECTION_KEYS: Array<"widgets" | "rules"> = ["widgets", "rules"];

const ALL_KEYS: SettingsKey[] = [...VALUE_KEYS, ...COLLECTION_KEYS];

export function clampScratchpadContent(content: string): string {
  if (content.length <= MAX_SCRATCHPAD_SYNC_LENGTH) return content;
  return content.slice(0, MAX_SCRATCHPAD_SYNC_LENGTH);
}

export function normalizeThreadsChannels(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const normalized = item.trim().replace(/^@/, "").toLowerCase();
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    result.push(normalized);
  }
  return result;
}

function toTimestamp(iso?: string): number {
  if (!iso) return 0;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : 0;
}

function isCloudStrictlyNewer(cloudIso?: string, localIso?: string): boolean {
  const cloudTime = toTimestamp(cloudIso);
  const localTime = toTimestamp(localIso);
  return cloudTime > localTime;
}

export function shouldReplaceCollection(
  existingServerUpdatedAt?: string,
  incomingClientUpdatedAt?: string
): boolean {
  const serverTime = toTimestamp(existingServerUpdatedAt);
  const clientTime = toTimestamp(incomingClientUpdatedAt);
  if (clientTime === 0) return false;
  if (serverTime === 0) return true;
  return clientTime >= serverTime;
}

export function stripCopilotDeviceFields(config: CopilotUserConfig): SyncedCopilotConfig {
  const { aiProvider: _aiProvider, ...rest } = config;
  void _aiProvider;
  return rest;
}

export function applySyncedCopilotConfig(
  currentLocal: CopilotUserConfig,
  synced?: SyncedCopilotConfig
): CopilotUserConfig {
  if (!synced) return currentLocal;
  return {
    ...currentLocal,
    ...synced,
    ...(currentLocal.aiProvider !== undefined ? { aiProvider: currentLocal.aiProvider } : {}),
  };
}

export function mergeSettingsEnvelopes(
  cloud?: UserSettingsEnvelopeMap | null,
  local?: UserSettingsEnvelopeMap | null
): UserSettingsEnvelopeMap {
  const result: UserSettingsEnvelopeMap = {};
  const cloudMap = cloud ?? {};
  const localMap = local ?? {};

  for (const key of VALUE_KEYS) {
    const c = cloudMap[key];
    const l = localMap[key];
    if (c && l) {
      (result as Record<string, unknown>)[key] = isCloudStrictlyNewer(c.updatedAt, l.updatedAt) ? c : l;
    } else if (c || l) {
      (result as Record<string, unknown>)[key] = c ?? l;
    }
  }

  for (const key of COLLECTION_KEYS) {
    const c = cloudMap[key];
    const l = localMap[key];
    if (c && l) {
      result[key] = isCloudStrictlyNewer(c.updatedAt, l.updatedAt) ? c : l;
    } else if (c || l) {
      result[key] = c ?? l;
    }
  }

  return result;
}

function mergeDismissedIds(cloudIds: string[], localIds: string[]): string[] {
  return Array.from(new Set([...cloudIds, ...localIds]));
}

function mergeFallbackByKey<T>(cloud: T[], local: T[], getKey: (item: T) => string): T[] {
  const merged = new Map(cloud.map((item) => [getKey(item), item]));
  for (const item of local) merged.set(getKey(item), item);
  return Array.from(merged.values());
}

export function mergeUserCloudSettings(params: {
  cloud?: CloudSettingsBundle | null;
  local: CloudSettingsBundle;
}): CloudSettingsBundle {
  const { cloud, local } = params;
  if (!cloud) {
    return {
      widgets: local.widgets,
      rules: local.rules,
      dismissedIds: local.dismissedIds,
      settings: mergeSettingsEnvelopes(undefined, local.settings),
    };
  }

  const mergedSettings = mergeSettingsEnvelopes(cloud.settings, local.settings);

  const cloudWidgetsTime = toTimestamp(cloud.settings?.widgets?.updatedAt);
  const localWidgetsTime = toTimestamp(local.settings?.widgets?.updatedAt);
  let widgets: CustomWidgetConfig[];
  if (cloudWidgetsTime > 0 || localWidgetsTime > 0) {
    widgets = cloudWidgetsTime >= localWidgetsTime ? cloud.widgets : local.widgets;
  } else {
    widgets = cloud.widgets.length > 0 ? cloud.widgets : mergeFallbackByKey(cloud.widgets, local.widgets, (w) => w.id);
  }

  const cloudRulesTime = toTimestamp(cloud.settings?.rules?.updatedAt);
  const localRulesTime = toTimestamp(local.settings?.rules?.updatedAt);
  let rules: AutomationRule[];
  if (cloudRulesTime > 0 || localRulesTime > 0) {
    rules = cloudRulesTime >= localRulesTime ? cloud.rules : local.rules;
  } else {
    rules =
      cloud.rules.length > 0
        ? cloud.rules
        : mergeFallbackByKey(
            cloud.rules,
            local.rules,
            (rule) => rule.id ?? `${rule.field}:${rule.action}:${rule.value}`
          );
  }

  return {
    widgets,
    rules,
    dismissedIds: mergeDismissedIds(cloud.dismissedIds, local.dismissedIds),
    settings: mergedSettings,
  };
}

export function refreshSettingsMeta(
  prevMeta: SettingsMetaMap,
  syncedSnapshot: SyncedSettingsSnapshot | null,
  currentSnapshot: SyncedSettingsSnapshot,
  nowIso: string = new Date().toISOString()
): { meta: SettingsMetaMap; changedKeys: SettingsKey[] } {
  const nextMeta: SettingsMetaMap = { ...prevMeta };
  const changedKeys: SettingsKey[] = [];

  if (!syncedSnapshot) {
    return { meta: nextMeta, changedKeys };
  }

  for (const key of ALL_KEYS) {
    if (!(key in syncedSnapshot)) continue;
    const prevVal = syncedSnapshot[key];
    const currVal = currentSnapshot[key];
    if (prevVal === undefined && currVal !== undefined) continue;
    if (JSON.stringify(prevVal) !== JSON.stringify(currVal)) {
      nextMeta[key] = nowIso;
      changedKeys.push(key);
    }
  }

  return { meta: nextMeta, changedKeys };
}

export function buildSettingsEnvelopesFromSnapshot(
  snapshot: SyncedSettingsSnapshot,
  meta: SettingsMetaMap
): UserSettingsEnvelopeMap {
  const envelopes: UserSettingsEnvelopeMap = {};

  if (meta.copilot) {
    envelopes.copilot = { value: snapshot.copilot, updatedAt: meta.copilot };
  }
  if (meta.followupHours) {
    envelopes.followupHours = { value: snapshot.followupHours, updatedAt: meta.followupHours };
  }
  if (meta.viewWindow) {
    envelopes.viewWindow = { value: snapshot.viewWindow, updatedAt: meta.viewWindow };
  }
  if (meta.commuteConfig) {
    envelopes.commuteConfig = { value: snapshot.commuteConfig, updatedAt: meta.commuteConfig };
  }
  if (meta.briefTime) {
    envelopes.briefTime = { value: snapshot.briefTime, updatedAt: meta.briefTime };
  }
  if (meta.youtubeBundles && Array.isArray(snapshot.youtubeBundles)) {
    envelopes.youtubeBundles = { value: snapshot.youtubeBundles, updatedAt: meta.youtubeBundles };
  }
  if (meta.threadsChannels && Array.isArray(snapshot.threadsChannels)) {
    envelopes.threadsChannels = {
      value: normalizeThreadsChannels(snapshot.threadsChannels),
      updatedAt: meta.threadsChannels,
    };
  }
  if (meta.scratchpadContent && typeof snapshot.scratchpadContent === "string") {
    envelopes.scratchpadContent = {
      value: clampScratchpadContent(snapshot.scratchpadContent),
      updatedAt: meta.scratchpadContent,
    };
  }
  if (meta.widgets) {
    envelopes.widgets = { updatedAt: meta.widgets };
  }
  if (meta.rules) {
    envelopes.rules = { updatedAt: meta.rules };
  }

  return envelopes;
}

export function extractSettingsMetaFromEnvelopes(
  envelopes?: UserSettingsEnvelopeMap | null,
  fallbackMeta: SettingsMetaMap = {}
): SettingsMetaMap {
  const next: SettingsMetaMap = { ...fallbackMeta };
  if (!envelopes) return next;

  for (const key of ALL_KEYS) {
    const entry = envelopes[key];
    if (entry?.updatedAt) {
      next[key] = entry.updatedAt;
    }
  }
  return next;
}

export function parseDbSettingsEnvelopes(raw: unknown): UserSettingsEnvelopeMap | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const record = raw as Record<string, unknown>;
  const result: UserSettingsEnvelopeMap = {};

  for (const key of VALUE_KEYS) {
    const candidate = record[key];
    if (
      candidate &&
      typeof candidate === "object" &&
      !Array.isArray(candidate) &&
      "value" in candidate &&
      "updatedAt" in candidate &&
      typeof (candidate as Record<string, unknown>).updatedAt === "string"
    ) {
      const entry = candidate as Record<string, unknown>;
      let parsedValue: unknown = entry.value;
      if (key === "youtubeBundles") {
        if (!Array.isArray(entry.value)) continue;
      } else if (key === "threadsChannels") {
        if (!Array.isArray(entry.value)) continue;
        parsedValue = normalizeThreadsChannels(entry.value);
      } else if (key === "scratchpadContent") {
        if (typeof entry.value !== "string") continue;
        parsedValue = clampScratchpadContent(entry.value);
      }
      (result as Record<string, unknown>)[key] = {
        value: parsedValue,
        updatedAt: String(entry.updatedAt),
      };
    }
  }

  for (const key of COLLECTION_KEYS) {
    const candidate = record[key];
    if (
      candidate &&
      typeof candidate === "object" &&
      !Array.isArray(candidate) &&
      "updatedAt" in candidate &&
      typeof (candidate as Record<string, unknown>).updatedAt === "string"
    ) {
      const entry = candidate as Record<string, unknown>;
      result[key] = {
        updatedAt: String(entry.updatedAt),
      };
    }
  }

  return Object.keys(result).length > 0 ? result : undefined;
}
