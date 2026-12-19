import { DAY, ensure, sha } from "./protocol";

export type WatchSelector = ["content"] | ["title", "content"];

export function isWatchSelector(value: unknown): value is WatchSelector {
  return Array.isArray(value) && (
    (value.length === 1 && value[0] === "content") ||
    (value.length === 2 && value[0] === "title" && value[1] === "content")
  );
}

export function sourceFingerprint(selector: WatchSelector, item: { title: string; content: string }): string {
  ensure(isWatchSelector(selector));
  return sha(JSON.stringify(selector.map(key => [key, item[key]])));
}

export function eventKey(owner: string, ruleId: string, revision: number, sourceId: string, sourceVersion: number): string {
  return sha(JSON.stringify([owner, ruleId, revision, sourceId, sourceVersion]));
}

export function compareSource(
  previous: { last_source_version: number; last_fingerprint: string; last_success_at: string },
  current: { version: number; fingerprint: string },
  now: number,
): { decision: "same" | "notified" | "ignored" | "failed"; reason: string; gap: boolean } {
  const version = previous.last_source_version;
  const lastSuccess = Date.parse(previous.last_success_at);
  const changed = previous.last_fingerprint !== current.fingerprint;
  if (!Number.isSafeInteger(version) || version < 1 || !Number.isSafeInteger(current.version) ||
    !Number.isFinite(lastSuccess) || !Number.isFinite(now) || current.version < version ||
    (current.version === version && changed)) {
    return { decision: "failed", reason: "SOURCE_INCONSISTENT", gap: false };
  }
  if (current.version === version) { return { decision: "same", reason: "SAME_VERSION", gap: false }; }

  const gap = current.version - version > 1 || now - lastSuccess > 30 * DAY;
  return changed ? { decision: "notified", reason: "FIELDS_CHANGED", gap }
    : { decision: "ignored", reason: "FIELDS_UNCHANGED", gap };
}
