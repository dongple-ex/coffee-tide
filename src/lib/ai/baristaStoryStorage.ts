import {
  getUnlockedStoryEpisodes,
  parseStoryProgress,
  recordStoryCompletions,
  type StoryProgress,
} from "./baristaStory";

const progressChanged = "coffeetide:barista-story-progress";
const sessionProgress = new Map<string, string>();

function storyKey(scope: string) {
  return `ct_barista_story_v1:${scope}`;
}

export function readBaristaStory(scope: string): string | null {
  const key = storyKey(scope);
  try {
    return sessionProgress.get(key) ?? localStorage.getItem(key);
  } catch {
    return sessionProgress.get(key) ?? null;
  }
}

export function isBaristaStorySessionOnly(scope: string) {
  return sessionProgress.has(storyKey(scope));
}

export function subscribeToBaristaStory(scope: string, notify: () => void) {
  const key = storyKey(scope);
  const onStorage = (event: StorageEvent) => {
    if (event.key === key || event.key === null) {
      sessionProgress.delete(key);
      notify();
    }
  };
  const onProgress = (event: Event) => {
    if ((event as CustomEvent<string>).detail === key) {
      notify();
    }
  };
  window.addEventListener("storage", onStorage);
  window.addEventListener(progressChanged, onProgress);
  return () => {
    window.removeEventListener("storage", onStorage);
    window.removeEventListener(progressChanged, onProgress);
  };
}

function updateStory(scope: string, startedAt: number, update: (progress: StoryProgress) => StoryProgress) {
  const key = storyKey(scope);
  const apply = () => {
    const saved = parseStoryProgress(readBaristaStory(scope));
    const base = saved ?? { startedAt, completedIds: [], readEpisodeIds: [] };
    const next = update(base);
    if (saved && next === base) {
      return;
    }
    const serialized = JSON.stringify(next);
    try {
      localStorage.setItem(key, serialized);
      sessionProgress.delete(key);
    } catch {
      sessionProgress.set(key, serialized);
    }
    window.dispatchEvent(new CustomEvent(progressChanged, { detail: key }));
  };
  if (navigator.locks) {
    void navigator.locks.request(key, apply).catch(() => apply());
  } else {
    apply();
  }
}

export function recordBaristaStoryCompletion(scope: string, id: string) {
  const completedAt = Date.now();
  updateStory(scope, completedAt - 1, (progress) => recordStoryCompletions(progress, [{ id, completedAt }]));
}

export function markBaristaStoryRead(scope: string, episodeId: string) {
  updateStory(scope, Date.now(), (progress) => {
    if (progress.readEpisodeIds.includes(episodeId) || !getUnlockedStoryEpisodes(progress).some(({ id }) => id === episodeId)) {
      return progress;
    }
    return { ...progress, readEpisodeIds: [...progress.readEpisodeIds, episodeId] };
  });
}
