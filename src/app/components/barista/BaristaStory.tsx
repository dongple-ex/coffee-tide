"use client";

import Image from "next/image";
import { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import { STORY_EPISODES, STORY_TAGLINE, STORY_TITLE, parseStoryProgress, storyPanelImage } from "@/lib/ai/baristaStory";
import { getBaristaStoryClue, type BaristaStoryClue } from "@/lib/ai/baristaStoryClues";
import { isBaristaStorySessionOnly, markBaristaStoryRead, readBaristaStory, subscribeToBaristaStory } from "@/lib/ai/baristaStoryStorage";
import panelStyles from "../../page.module.css";
import styles from "./baristaStory.module.css";

const serverSnapshot = () => null;

export function BaristaStory({ scope, taskTitles = [] }: { scope: string; taskTitles?: readonly string[] }) {
  const subscribe = useCallback((notify: () => void) => subscribeToBaristaStory(scope, notify), [scope]);
  const getSnapshot = useCallback(() => readBaristaStory(scope), [scope]);
  const progress = parseStoryProgress(useSyncExternalStore(subscribe, getSnapshot, serverSnapshot));
  const completed = progress?.completedIds.length ?? 0;
  const [selection, setSelection] = useState<{ episodeId: string; clue: BaristaStoryClue | null } | null>(null);
  const unlocked = STORY_EPISODES.filter((entry) => entry.required <= completed);
  const episode = unlocked.find((entry) => entry.id === selection?.episodeId);
  const clue = selection?.clue;
  const currentRank = unlocked.at(-1)?.rank;
  const nextEpisode = STORY_EPISODES.find((entry) => entry.required > completed);
  const unread = unlocked.filter((entry) => !progress?.readEpisodeIds.includes(entry.id)).length;
  const heading = useRef<HTMLHeadingElement>(null);
  const summary = useRef<HTMLElement>(null);
  const storyHeadingId = useId();

  useEffect(() => {
    if (episode) {
      heading.current?.focus();
    }
  }, [episode]);

  function showLibrary() {
    setSelection(null);
    summary.current?.focus();
  }

  return (
    <details className={styles.story}>
      <summary className={styles.summary} ref={summary}>
        <span>스토리모드 · {STORY_TITLE}</span>
        {unread > 0 && <span className={styles.unread}>새 화 {unread}개</span>}
      </summary>
      {episode ? (
        <section className={styles.reader} aria-labelledby={storyHeadingId}>
          <button type="button" className={`${panelStyles.baristaIdleActionBtn} ${styles.back}`} onClick={showLibrary}>
            회차 목록
          </button>
          <h3 ref={heading} id={storyHeadingId} tabIndex={-1}>{episode.title}</h3>
          <ol className={styles.cuts}>
            {episode.panels.map(({ caption, dialogue, imageAlt }, index) => (
              <li className={styles.cut} key={caption}>
                <Image className={styles.art} src={storyPanelImage(episode.id, index)} alt={imageAlt} width={900} height={600} unoptimized />
                <div className={styles.cutText}>
                  <p>{caption}</p>
                  {dialogue && <blockquote>{dialogue}</blockquote>}
                  {clue?.panelIndex === index && (
                    <aside className={styles.clue} aria-label="오늘 할 일에서 가져온 단서">
                      <strong>오늘의 단서</strong>
                      <blockquote>{clue.before}<mark>{clue.keyword}</mark>{clue.after}</blockquote>
                      <p>오늘 할 일 · {clue.title}</p>
                    </aside>
                  )}
                </div>
              </li>
            ))}
          </ol>
          <button type="button" className={`${panelStyles.baristaIdleActionBtn} ${panelStyles.baristaIdleActionPrimary} ${styles.back}`} onClick={() => {
            markBaristaStoryRead(scope, episode.id);
            showLibrary();
          }}>
            읽기 완료
          </button>
        </section>
      ) : (
        <section className={styles.library} aria-label={`${STORY_TITLE} 회차 목록`}>
          <p className={styles.tagline}>{STORY_TAGLINE}</p>
          <p className={styles.progress}><strong>{currentRank}</strong> · 완료한 업무 {completed}건</p>
          {isBaristaStorySessionOnly(scope) && <p className={styles.next}>브라우저 저장소를 사용할 수 없어 이 창에서만 진행도가 유지됩니다.</p>}
          {nextEpisode && <p className={styles.next}>다음 화까지 {nextEpisode.required - completed}건 · 스토리모드에서 완료한 업무를 셉니다.</p>}
          <ol className={styles.episodes}>
            {STORY_EPISODES.map((entry, index) => {
              const locked = completed < entry.required;
              const read = progress?.readEpisodeIds.includes(entry.id);
              const label = `${index + 1}화. ${entry.title}`;
              return (
                <li className={styles.episode} key={entry.id}>
                  {locked ? (
                    <span className={styles.locked}>{index + 1}화 · 업무 {entry.required}건 완료 시 열림</span>
                  ) : (
                    <button type="button" className={`${panelStyles.baristaIdleActionBtn} ${styles.episodeButton}`} onClick={() => setSelection({ episodeId: entry.id, clue: getBaristaStoryClue(entry.id, taskTitles) })}>
                      <strong>{label}</strong>
                      <span>{entry.summary}</span>
                      <small>{read ? "다시 읽기" : "읽기"}</small>
                    </button>
                  )}
                </li>
              );
            })}
          </ol>
        </section>
      )}
    </details>
  );
}
