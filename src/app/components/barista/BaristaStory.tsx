"use client";

import Image from "next/image";
import { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import { getStoryChoice, getStorySceneChange, STORY_TAGLINE, parseStoryProgress, storyPanelImage, type BaristaStoryBook, type StoryEpisode } from "@/lib/ai/baristaStory";
import { getBaristaStoryClue, type BaristaStoryClue } from "@/lib/ai/baristaStoryClues";
import { pickStoryMaterial } from "@/lib/ai/baristaStoryMaterials";
import { chooseBaristaStoryOption, isBaristaStorySessionOnly, markBaristaStoryRead, readBaristaStory, subscribeToBaristaStory } from "@/lib/ai/baristaStoryStorage";
import panelStyles from "../../page.module.css";
import styles from "./baristaStory.module.css";

const serverSnapshot = () => null;

interface Props {
  scope: string;
  story: BaristaStoryBook;
  taskTitles?: readonly string[];
  completedTaskTitles?: readonly string[];
}

export function BaristaStory({ scope, story, taskTitles = [], completedTaskTitles = [] }: Props) {
  const subscribe = useCallback((notify: () => void) => subscribeToBaristaStory(scope, story, notify), [scope, story]);
  const getSnapshot = useCallback(() => readBaristaStory(scope, story), [scope, story]);
  const progress = parseStoryProgress(useSyncExternalStore(subscribe, getSnapshot, serverSnapshot), story);
  const completed = progress?.completedIds.length ?? 0;
  const [selection, setSelection] = useState<{ episodeId: string; clue: BaristaStoryClue | null; materials: (string | null)[] } | null>(null);
  const unlocked = story.episodes.filter((entry) => entry.required <= completed);
  const episode = unlocked.find((entry) => entry.id === selection?.episodeId);
  const clue = selection?.clue;
  const decision = episode?.decision;
  const choice = episode ? getStoryChoice(episode, progress?.choices) : undefined;
  const visiblePanelCount = decision && !choice ? decision.afterPanel + 1 : undefined;
  const currentRank = unlocked.at(-1)?.rank;
  const nextEpisode = story.episodes.find((entry) => entry.required > completed);
  const unread = unlocked.filter((entry) => !progress?.readEpisodeIds.includes(entry.id)).length;
  const heading = useRef<HTMLHeadingElement>(null);
  const summary = useRef<HTMLElement>(null);
  const shouldFocusNextCut = useRef(false);
  const storyHeadingId = useId();

  useEffect(() => {
    if (episode) {
      heading.current?.focus();
    }
  }, [episode]);

  const focusNextCut = useCallback((cut: HTMLLIElement | null) => {
    if (cut && shouldFocusNextCut.current) {
      shouldFocusNextCut.current = false;
      cut.focus();
    }
  }, []);

  function showLibrary() {
    shouldFocusNextCut.current = false;
    setSelection(null);
    summary.current?.focus();
  }

  function openEpisode(entry: StoryEpisode) {
    setSelection({
      episodeId: entry.id,
      clue: getBaristaStoryClue(entry.id, taskTitles),
      materials: entry.panels.map(({ material }) => material ? pickStoryMaterial(material.kind, completedTaskTitles) ?? material.fallback : null),
    });
  }

  return (
    <details className={styles.story}>
      <summary className={styles.summary} ref={summary}>
        <span>스토리모드 · {story.title}</span>
        {unread > 0 && <span className={styles.unread}>새 화 {unread}개</span>}
      </summary>
      {episode ? (
        <section className={styles.reader} aria-labelledby={storyHeadingId}>
          <button type="button" className={`${panelStyles.baristaIdleActionBtn} ${styles.back}`} onClick={showLibrary}>
            회차 목록
          </button>
          <h3 ref={heading} id={storyHeadingId} tabIndex={-1}>{episode.title}</h3>
          <ol className={styles.cuts}>
            {episode.panels.slice(0, visiblePanelCount).map(({ caption, dialogue, imageAlt, imageHeight }, index) => {
              const scene = getStorySceneChange(story, progress?.choices, episode.id, index);
              const material = selection?.materials[index];
              const sceneCaption = scene?.caption ?? caption;
              const sceneDialogue = scene?.dialogue ?? dialogue;
              const continuesAfterChoice = decision?.afterPanel === index - 1;
              return (
                <li className={styles.cut} key={caption} ref={continuesAfterChoice ? focusNextCut : undefined} tabIndex={continuesAfterChoice ? -1 : undefined}>
                  <Image className={styles.art} src={storyPanelImage(episode.id, index, story)} alt={imageAlt} width={900} height={imageHeight ?? 600} unoptimized />
                  <div className={styles.cutText}>
                    <p>{material ? sceneCaption.replaceAll("{{material}}", material) : sceneCaption}</p>
                    {sceneDialogue && <blockquote>{material ? sceneDialogue.replaceAll("{{material}}", material) : sceneDialogue}</blockquote>}
                    {clue?.panelIndex === index && (
                      <aside className={styles.clue} aria-label="오늘 할 일에서 가져온 단서">
                        <strong>오늘의 단서</strong>
                        <blockquote>{clue.before}<mark>{clue.keyword}</mark>{clue.after}</blockquote>
                        <p>오늘 할 일 · {clue.title}</p>
                      </aside>
                    )}
                    {decision?.afterPanel === index && (
                      <div className={styles.decision} role="group" aria-label="이야기 선택">
                        <strong>{decision.prompt}</strong>
                        <div className={styles.choices}>
                          {decision.options.map((option) => (
                            <button
                              key={option.id}
                              type="button"
                              className={`${panelStyles.baristaIdleActionBtn} ${styles.choice}`}
                              disabled={Boolean(choice)}
                              aria-pressed={choice?.id === option.id}
                              onClick={() => {
                                shouldFocusNextCut.current = true;
                                chooseBaristaStoryOption(scope, story, episode.id, option.id);
                              }}
                            >
                              {option.label}
                            </button>
                          ))}
                        </div>
                        <p role="status">{choice?.response ?? "선택하면 다음 컷이 열립니다."}</p>
                      </div>
                    )}
                  </div>
                </li>
              );
            })}
          </ol>
          {visiblePanelCount === undefined && (
            <button type="button" className={`${panelStyles.baristaIdleActionBtn} ${panelStyles.baristaIdleActionPrimary} ${styles.back}`} onClick={() => {
              markBaristaStoryRead(scope, story, episode.id);
              showLibrary();
            }}>
              읽기 완료
            </button>
          )}
        </section>
      ) : (
        <section className={styles.library} aria-label={`${story.title} 회차 목록`}>
          <p className={styles.tagline}>{STORY_TAGLINE}</p>
          <p className={styles.progress}><strong>{currentRank}</strong> · 완료한 업무 {completed}건</p>
          {isBaristaStorySessionOnly(scope, story) && <p className={styles.next}>브라우저 저장소를 사용할 수 없어 이 창에서만 진행도가 유지됩니다.</p>}
          {nextEpisode && <p className={styles.next}>다음 화까지 {nextEpisode.required - completed}건 · 스토리모드에서 완료한 업무를 셉니다.</p>}
          <ol className={styles.episodes}>
            {story.episodes.map((entry, index) => {
              const locked = completed < entry.required;
              const read = progress?.readEpisodeIds.includes(entry.id);
              const label = `${index + 1}화. ${entry.title}`;
              return (
                <li className={styles.episode} key={entry.id}>
                  {locked ? (
                    <span className={styles.locked}>{index + 1}화 · 업무 {entry.required}건 완료 시 열림</span>
                  ) : (
                    <button type="button" className={`${panelStyles.baristaIdleActionBtn} ${styles.episodeButton}`} onClick={() => openEpisode(entry)}>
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
