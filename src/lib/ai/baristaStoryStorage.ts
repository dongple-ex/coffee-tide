import {
  getUnlockedStoryEpisodes,
  parseStoryProgress,
  recordStoryChoice,
  recordStoryCompletions,
  STORY_PRESET_ID,
  type BaristaStoryBook,
  type StoryProgress,
} from "./baristaStory";

const progressChanged = "coffeetide:barista-story-progress";
const sessionProgress = new Map<string, string>();

function storyKey(scope: string, story: BaristaStoryBook) {
  return story.presetId === STORY_PRESET_ID
    ? `ct_barista_story_v1:${scope}`
    : `ct_barista_story_v2:${story.presetId}:${scope}`;
}

export function readBaristaStory(scope: string, story: BaristaStoryBook): string | null {
  const key = storyKey(scope, story);
  try {
    return sessionProgress.get(key) ?? localStorage.getItem(key);
  } catch {
    return sessionProgress.get(key) ?? null;
  }
}

export function isBaristaStorySessionOnly(scope: string, story: BaristaStoryBook) {
  return sessionProgress.has(storyKey(scope, story));
}

export function subscribeToBaristaStory(scope: string, story: BaristaStoryBook, notify: () => void) {
  const key = storyKey(scope, story);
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

function updateStory(scope: string, story: BaristaStoryBook, startedAt: number, update: (progress: StoryProgress) => StoryProgress) {
  const key = storyKey(scope, story);
  const apply = () => {
    const saved = parseStoryProgress(readBaristaStory(scope, story), story);
    const base = saved ?? { startedAt, completedIds: [], readEpisodeIds: [] };
    const next = update(base);
    if (next === base) {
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

export function recordBaristaStoryCompletion(scope: string, story: BaristaStoryBook, id: string) {
  const completedAt = Date.now();
  updateStory(scope, story, completedAt - 1, (progress) => recordStoryCompletions(progress, [{ id, completedAt }], story));
}

export function chooseBaristaStoryOption(scope: string, story: BaristaStoryBook, episodeId: string, optionId: string) {
  updateStory(scope, story, Date.now(), (progress) => recordStoryChoice(progress, story, episodeId, optionId));
}

export function markBaristaStoryRead(scope: string, story: BaristaStoryBook, episodeId: string) {
  updateStory(scope, story, Date.now(), (progress) => {
    if (progress.readEpisodeIds.includes(episodeId) || !getUnlockedStoryEpisodes(progress, story).some(({ id }) => id === episodeId)) {
      return progress;
    }
    return { ...progress, readEpisodeIds: [...progress.readEpisodeIds, episodeId] };
  });
}
