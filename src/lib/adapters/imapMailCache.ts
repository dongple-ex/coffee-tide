import type { UnifiedData } from "../types/unified";

const MAX_ENTRIES = 512;
const MAX_ITEM_CHARS = 8_192;
const TTL_MS = 5 * 60_000;

const entries = new Map<string, { data: string; expiresAt: number; timer: NodeJS.Timeout }>();

const pending = new Map<string, Promise<UnifiedData[]>>();

export async function shareImapFetch(key: string, load: () => Promise<UnifiedData[]>, timeoutMs: number) {
  const active = pending.get(key);
  if (active) {
    return structuredClone(await active);
  }
  const result = load();
  pending.set(key, result);
  const clear = () => {
    if (pending.get(key) === result) {
      pending.delete(key);
    }
  };
  const timer = setTimeout(clear, timeoutMs).unref();
  try {
    return await result;
  } finally {
    clearTimeout(timer);
    clear();
  }
}

function remove(key: string) {
  const entry = entries.get(key);
  if (entry) {
    clearTimeout(entry.timer);
    entries.delete(key);
  }
}

export function readCachedImapMail(key: string): UnifiedData | undefined {
  const entry = entries.get(key);
  if (!entry) {
    return undefined;
  }
  if (entry.expiresAt <= Date.now()) {
    remove(key);
    return undefined;
  }
  return JSON.parse(entry.data) as UnifiedData;
}

export function cacheImapMail(key: string, item: UnifiedData) {
  const data = JSON.stringify(item);
  if (data.length > MAX_ITEM_CHARS) {
    return;
  }
  remove(key);
  if (entries.size >= MAX_ENTRIES) {
    const oldest = entries.keys().next();
    if (!oldest.done) {
      remove(oldest.value);
    }
  }
  const timer = setTimeout(remove, TTL_MS, key).unref();
  entries.set(key, { data, expiresAt: Date.now() + TTL_MS, timer });
}
