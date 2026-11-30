import { ETHAN_STORY_EPISODES, ETHAN_STORY_TITLE } from "./baristaStoryEthan";
import type { StoryMaterialKind } from "./baristaStoryMaterials";

export const STORY_PRESET_ID = "story_seojin";
export const STORY_TITLE = "야간기록실";
export const STORY_TAGLINE = "오늘 나의 일과가 웹툰으로";

interface StorySceneChange {
  episodeId: string;
  panelIndex: number;
  caption?: string;
  dialogue?: string;
}

interface StoryChoice {
  id: string;
  label: string;
  response: string;
  scenes: readonly StorySceneChange[];
}

export interface StoryEpisode {
  id: string;
  required: number;
  rank: string;
  title: string;
  summary: string;
  panels: readonly {
    caption: string;
    dialogue?: string;
    imageAlt: string;
    imageHeight?: number;
    material?: { kind: StoryMaterialKind; fallback: string };
  }[];
  decision?: { afterPanel: number; prompt: string; options: readonly StoryChoice[] };
}

export interface BaristaStoryBook {
  presetId: string;
  title: string;
  assetFolder: string;
  episodes: readonly StoryEpisode[];
}

export const STORY_EPISODES: readonly StoryEpisode[] = [
  {
    id: "first-shift",
    required: 0,
    rank: "신입 기록원",
    title: "어제의 기록이 하얗게 지워졌다",
    summary: "첫 교대 날, 인수인계를 맡은 신입 윤서진 앞에서 도시의 기록이 지워지기 시작한다.",
    panels: [
      {
        caption: "도시의 야간기록실. 첫 근무에 나온 윤서진은 올리브색 작업복에 새 명찰을 달았다. 그의 첫 임무는 어젯밤에 끝난 일을 아침 교대조에 넘기는 것.",
        imageAlt: "비 내리는 밤, 기록실에서 첫 근무 명찰을 달고 서류를 건네받는 서진",
        dialogue: "서진: 완료된 일에 표시하고, 나머지는 옆 칸에 적으면 되겠죠?",
      },
      {
        caption: "서진이 완료 도장을 찍자 한 장이 하얗게 변했다. 곧 같은 서류에 매달려 있던 교대 지시와 점검 결과까지 빈칸이 됐다.",
        imageAlt: "완료 도장을 찍은 종이가 하얗게 변하자 놀라는 서진",
        dialogue: "교대조: 멈춰요. 그 표시를 보고 분수대 전원을 켜기로 했단 말이에요.",
      },
      {
        caption: "서진은 도장을 내려놓고, 아직 읽을 수 있는 한 줄을 수첩에 옮겼다. 잠겨 있던 책상 서랍 안에서 녹음테이프가 돌아가는 소리가 났다.",
        imageAlt: "서진이 수첩에 한 줄을 옮기는 동안 책상 서랍이 조금 열리는 장면",
        dialogue: "서진: 지금 아는 것부터 남기자. 내가 직접 본 건 한 줄뿐이야.",
      },
    ],
  },
  {
    id: "the-recorder",
    required: 1,
    rank: "견습 기록원",
    title: "서랍 속 잔향계",
    summary: "황동 녹음기가 기록에 남은 선택들을 들려준다. 서진은 반복되는 소리 속에서 첫 단서를 골라낸다.",
    panels: [
      {
        caption: "서랍은 조금 벌어져 있었다. 안에는 손바닥만 한 황동 녹음기와 '잔향계. 임무 중 분실하지 말 것'이라고 적힌 천 꼬리표가 있었다.",
        imageAlt: "열린 서랍 속 황동 잔향계와 그쪽으로 손을 뻗는 서진",
        dialogue: "서진: 테이프가 없는데 어떻게 소리가 나지?",
      },
      {
        caption: "녹음기를 빈 기록에 가져다 대자 선배들의 목소리가 겹쳤다. 하나는 도장 소리, 하나는 점검등이 깜빡이는 간격, 하나는 잘못된 도면을 전하는 목소리였다.",
        imageAlt: "야간기록실에서 황동 녹음기 위로 떠오른 선배들의 목소리를 듣는 서진",
        dialogue: "녹음 속 선배: 점검등이 세 번 깜빡였죠. 그때 도면을 다시 펼쳤어야 했는데.",
      },
      {
        caption: "기록실 벽의 상태등이 세 번 깜빡였다. 올려다보는 순간, 서진에게는 도시의 서류함을 잇는 얇은 황금빛 선들이 보였다. 분수대 쪽 선 하나가 끊겨 있었다.",
        imageAlt: "깜빡이는 상태등과 서류함을 잇는 황금빛 선을 올려다보는 서진",
        dialogue: "서진: 분수대부터 확인해요. 상태등이 세 번 깜빡였어요.",
      },
    ],
  },
  {
    id: "trace-the-gap",
    required: 3,
    rank: "현장 기록원",
    title: "선배의 답안에 없는 날짜",
    summary: "서진은 과거와 닮은 장애에서 달라진 단서 하나를 찾아낸다.",
    panels: [
      {
        caption: "분수대 함을 열자 잔향계가 오래전의 복구 모습을 재생했다. 선배는 파란 손잡이를 돌렸고, 기록에 남은 사람들은 환호했다.",
        imageAlt: "분수대 설비함에서 오래전 파란 손잡이를 돌린 사람의 잔향을 보는 서진과 반장",
        dialogue: "현장 반장: 잘됐네요. 오늘도 바로 돌리면 되겠어요.",
      },
      {
        caption: "서진은 손잡이 바로 아래에 새겨진 교체 날짜를 보았다. 지난달에 밸브가 바뀌면서 파란 손잡이의 역할도 달라졌다. 그는 반장과 함께 전원이 끊긴 상태에서 도면과 배관을 대조했다.",
        imageAlt: "파란 밸브가 달린 새 배관을 도면과 비교하며 반장에게 설명하는 서진",
        dialogue: "서진: 새 밸브의 파란 손잡이는 배수구를 엽니다. 지금 돌리면 물이 지하 전기실로 흘러요.",
      },
      {
        caption: "두 사람은 확인 결과를 적고 올바른 손잡이를 돌렸다. 빈 기록에 글자가 돌아왔다. 서진이 관찰을 적자 잔향계가 그 목소리를 짧게 되울렸다.",
        imageAlt: "물이 다시 흐르는 분수대 앞에서 복구 결과를 수첩에 적는 서진",
        dialogue: "서진: 제 목소리도 남는군요. 다음 사람은 교체 날짜부터 찾을 수 있겠어요.",
      },
    ],
  },
  {
    id: "take-my-shift",
    required: 6,
    rank: "담당 기록원",
    title: "책상 위에 두고 간 세 줄",
    summary: "서진의 기록을 읽은 교대조가 처음으로 그의 도움 없이 문제를 이어받는다.",
    panels: [
      {
        caption: "분수대에서 돌아온 서진은 사라진 기록을 하나씩 되찾았다. 이튿날 아침, 팀원들의 질문이 그의 책상 앞으로 길게 이어졌다.",
        imageAlt: "이른 아침 서진의 책상 앞에 서류를 든 동료들이 차례로 기다리는 모습",
        dialogue: "동료: 확인한 사람이 서진 씨뿐이라, 우리도 다음 교대 때마다 기다려야 해요.",
      },
      {
        caption: "서진은 각 서류 첫 장에 세 줄을 적었다. 확인한 사실, 다음에 볼 곳, 손대기 전에 돌아갈 지점. 이미 끝난 일과 남은 일도 다른 칸에 썼다.",
        imageAlt: "책상에 펼친 인수인계 기록을 동료와 함께 읽는 서진",
        dialogue: "서진: 이 세 줄만 보고도 넘겨받을 수 있는지 먼저 읽어주세요.",
      },
      {
        caption: "책상에 남은 커피가 식기 전에 교대조가 끊긴 기록 한 묶음을 복구했다. 서진이 닫힌 출입문을 나서는 동안 기록실의 상태등이 다시 세 번 깜빡였다.",
        imageAlt: "교대조가 함께 문서를 복구하는 기록실을 뒤로하고 복도로 나가는 서진",
        dialogue: "교대조: 서진 씨는 가도 돼요. 이번 기록에는 우리 이름이 들어갈 차례예요.",
      },
    ],
  },
  {
    id: "silent-archive",
    required: 10,
    rank: "선임 기록원",
    title: "어떤 목소리도 들리지 않는 밤",
    summary: "도시 전체의 기록이 동시에 흔들리고 잔향계도 멎는다. 서진은 팀을 이끌어 마지막 인수인계를 시작한다.",
    panels: [
      {
        caption: "장마가 끝나던 밤, 도시의 서류함이 한꺼번에 열리며 기록들이 희어졌다. 잔향계도 멎었다. 서진의 귀에 가장 가까이에서 종이가 찢어지는 소리만 들렸다.",
        imageAlt: "정전으로 어두워지고 서류가 흩날리는 기록실에서 멎은 잔향계를 바라보는 서진",
        dialogue: "동료: 선배도 이런 건 처음이죠? 어디부터 복구할까요?",
      },
      {
        caption: "서진은 현장에 있는 사람들을 불러 각자 방금 확인한 사실 한 가지씩을 청했다. 다른 시각에 찍힌 두 점검표에서 같은 전원 번호를 발견했다.",
        imageAlt: "휴대등 아래서 두 점검표를 놓고 동료들의 설명을 듣는 서진",
        dialogue: "서진: 펌프장의 결재부터 되살려요. 그 기록이 있어야 대피소 쪽에서 물을 받을 수 있어요.",
      },
      {
        caption: "동료들은 배관을 확인하고, 필요한 기록을 골라 복구하고, 다시 지워질 때 쓸 사본을 각자 보관했다. 마지막 상태등이 켜졌을 때 서진은 복구 시각 아래에 팀원 전원의 이름을 적었다.",
        imageAlt: "상태등이 다시 켜지고 동료들이 복구 기록과 사본을 나눠 정리하는 모습",
        dialogue: "서진: 복구는 끝났고, 원인 조사에 쓸 점검표는 이 서랍에 있습니다. 다음 교대조에 같이 넘깁시다.",
      },
    ],
  },
  {
    id: "leave-a-voice",
    required: 16,
    rank: "수석 기록관",
    title: "다음 사람이 듣게 될 목소리",
    summary: "가장 많은 기록을 살린 서진이 새로운 신입의 첫 교대를 맞는다.",
    panels: [
      {
        caption: "폭우 뒤 첫 맑은 아침, 도시의 어느 기록실보다 많은 서류가 서진의 교대조에서 복구됐다는 통지가 왔다. 수석 기록관이 된 서진의 첫 일정은 신입과 함께하는 현장 점검이었다.",
        imageAlt: "맑아진 아침의 기록실 입구에서 신입 기록원의 질문을 듣는 수석 기록관 서진",
        dialogue: "신입: 다들 궁금해요. 선배님은 어떻게 항상 어디를 봐야 할지 아세요?",
      },
      {
        caption: "서진은 명찰이 삐뚤어진 신입에게 수첩을 건넸다. 첫 장에는 자기 판단이 틀렸던 날, 동료가 오류를 발견한 방법, 다음에 해볼 일이 차례로 적혀 있었다.",
        imageAlt: "아침 햇살이 드는 기록실에서 신입 기록원에게 펼친 수첩을 건네는 서진",
        dialogue: "서진: 저는 첫날 완료 도장부터 찍었어요. 오늘은 같이 가 볼 테니 당신이 먼저 본 걸 알려 주세요.",
      },
      {
        caption: "신입이 복도를 앞서 걸었다. 남겨 둔 잔향계에서 서진의 낮은 목소리가 났다. 아무도 쓰지 않은 새 서류에 처음 보는 주소와 어젯밤의 날짜가 찍혔다.",
        imageAlt: "서진과 신입이 복도로 떠난 뒤 책상 위 잔향계에 황금빛 파동이 이는 장면",
        dialogue: "잔향계 속 서진: 확인한 건 한 줄뿐이야. 그 한 줄부터 남기자.",
      },
    ],
  },
];

const seojinStory: BaristaStoryBook = {
  presetId: STORY_PRESET_ID,
  title: STORY_TITLE,
  assetFolder: "story-seojin",
  episodes: STORY_EPISODES,
};

const ethanStory: BaristaStoryBook = {
  presetId: "barista",
  title: ETHAN_STORY_TITLE,
  assetFolder: "story-ethan",
  episodes: ETHAN_STORY_EPISODES,
};

const stories = [seojinStory, ethanStory];

export function getBaristaStory(presetId: string | undefined, legacyName?: string): BaristaStoryBook | undefined {
  if (!presetId && (legacyName === "AI 바리스타" || legacyName === "에단")) {
    return ethanStory;
  }
  return stories.find((story) => story.presetId === presetId);
}

export function storyPanelImage(episodeId: string, panelIndex: number, story = seojinStory): string {
  return `/barista/${story.assetFolder}/${episodeId}-${panelIndex + 1}.webp`;
}

function lastMilestone(story: BaristaStoryBook): number {
  return Math.max(...story.episodes.map(({ required }) => required));
}

export interface StoryProgress {
  startedAt: number;
  completedIds: string[];
  readEpisodeIds: string[];
  choices?: Record<string, string>;
}

function isId(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

export function parseStoryProgress(raw: string | null, story = seojinStory): StoryProgress | null {
  if (raw === null) {
    return null;
  }

  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }

  if (!value || typeof value !== "object" || !("startedAt" in value)) {
    return null;
  }
  const { startedAt } = value;
  if (typeof startedAt !== "number" || !Number.isSafeInteger(startedAt) || startedAt < 0) {
    return null;
  }

  const { completedIds, readEpisodeIds, choices } = value as Partial<StoryProgress>;
  const completed = Array.isArray(completedIds) ? [...new Set(completedIds.filter(isId))].slice(0, lastMilestone(story)) : [];
  const read = new Set(Array.isArray(readEpisodeIds) ? readEpisodeIds : []);
  const unlocked = story.episodes.filter((episode) => episode.required <= completed.length);
  const validChoices = choices && typeof choices === "object" && !Array.isArray(choices)
    ? unlocked.flatMap((episode) => {
      const choice = getStoryChoice(episode, choices);
      return choice ? [[episode.id, choice.id]] : [];
    })
    : [];
  return {
    startedAt,
    completedIds: completed,
    readEpisodeIds: unlocked.filter((episode) => read.has(episode.id)).map((episode) => episode.id),
    ...(validChoices.length > 0 ? { choices: Object.fromEntries(validChoices) } : {}),
  };
}

export function getStoryChoice(episode: StoryEpisode, choices?: StoryProgress["choices"]): StoryChoice | undefined {
  const saved = choices && Object.hasOwn(choices, episode.id) ? choices[episode.id] : undefined;
  return episode.decision?.options.find((option) => option.id === saved);
}

export function getStorySceneChange(
  story: BaristaStoryBook,
  choices: StoryProgress["choices"],
  episodeId: string,
  panelIndex: number,
): StorySceneChange | undefined {
  for (const episode of story.episodes) {
    const scene = getStoryChoice(episode, choices)?.scenes.find((change) => change.episodeId === episodeId && change.panelIndex === panelIndex);
    if (scene) {
      return scene;
    }
  }
}

export function recordStoryChoice(
  progress: StoryProgress,
  story: BaristaStoryBook,
  episodeId: string,
  optionId: string,
): StoryProgress {
  const episode = getUnlockedStoryEpisodes(progress, story).find(({ id }) => id === episodeId);
  if (!episode || getStoryChoice(episode, progress.choices) || !episode.decision?.options.some(({ id }) => id === optionId)) {
    return progress;
  }
  return { ...progress, choices: { ...progress.choices, [episodeId]: optionId } };
}

export function recordStoryCompletions(
  progress: StoryProgress,
  completed: readonly { id: string; completedAt: number }[],
  story = seojinStory,
): StoryProgress {
  const ids = new Set(progress.completedIds);
  const limit = lastMilestone(story);
  for (const task of completed) {
    if (ids.size >= limit) {
      break;
    }
    if (isId(task.id) && Number.isSafeInteger(task.completedAt) && task.completedAt > progress.startedAt) {
      ids.add(task.id);
    }
  }
  return ids.size === progress.completedIds.length ? progress : { ...progress, completedIds: [...ids] };
}

export function getUnlockedStoryEpisodes(progress: StoryProgress, story = seojinStory): StoryEpisode[] {
  return story.episodes.filter((episode) => episode.required <= progress.completedIds.length);
}
