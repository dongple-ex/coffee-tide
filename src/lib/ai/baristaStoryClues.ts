import { tokenizeForSearch } from "../knowledge/vocabulary";
import { ETHAN_STORY_CUES } from "./baristaStoryEthan";

export interface BaristaStoryClue {
  title: string;
  keyword: string;
  before: string;
  after: string;
  panelIndex: number;
}

interface ClueCue extends Pick<BaristaStoryClue, "before" | "after" | "panelIndex"> {
  keywords: readonly string[];
}

const episodeCues: Record<string, ClueCue> = {
  ...ETHAN_STORY_CUES,
  "first-shift": {
    panelIndex: 2,
    keywords: ["회의록", "기록", "일지", "체크리스트", "검토", "로그", "checklist", "log"],
    before: "서진: 교대 수첩에 ‘",
    after: "’ 항목이 있네요. 제가 직접 확인할 수 있는 한 줄부터 남겨 볼게요.",
  },
  "the-recorder": {
    panelIndex: 1,
    keywords: ["누락", "점검", "오류", "경보", "도면", "로그", "alert", "logs", "log"],
    before: "서진: 오늘 할 일에 ‘",
    after: "’ 항목이 있네요. 잔향계에서도 지나칠 뻔한 소리 하나를 다시 들어 볼게요.",
  },
  "trace-the-gap": {
    panelIndex: 1,
    keywords: ["재현", "검증", "비교", "테스트", "교체", "버전", "diff", "test", "qa"],
    before: "서진: ‘",
    after: "’ 표기를 보니 도면이 떠올라요. 예전 기록과 지금 눈앞의 상태를 나란히 살펴봐요.",
  },
  "take-my-shift": {
    panelIndex: 1,
    keywords: ["인수인계", "교대", "문서화", "가이드", "매뉴얼", "공유", "handoff", "runbook"],
    before: "서진: ‘",
    after: "’ 항목을 수첩에 옮겨 적어 봤어요. 다음 교대조가 보면 어디부터 시작할 수 있을까요?",
  },
  "silent-archive": {
    panelIndex: 1,
    keywords: ["장애", "복구", "비상", "백업", "우선순위", "원인", "incident", "rollback", "backup"],
    before: "서진: 오늘 제목에서 ‘",
    after: "’ 부분이 눈에 들어와요. 기록실에서는 지금 무엇을 먼저 살려야 할지 같이 판단해 봐요.",
  },
  "leave-a-voice": {
    panelIndex: 1,
    keywords: ["온보딩", "멘토링", "후배", "리뷰", "회고", "피드백", "교육", "onboarding", "mentoring", "review"],
    before: "서진: ‘",
    after: "’ 항목도 신입에게 남길 수첩에 적어 둘게요. 무엇을 확인하고 결정했는지 한 줄 곁들이면 좋겠어요.",
  },
};

const genericWords = new Set([
  "오늘", "내일", "오전", "오후", "업무", "작업", "일정", "예정", "새로운", "할일",
  "진행", "처리", "확인", "정리", "today", "todo", "task", "work",
]);

function cleanTitle(title: string): string {
  const cleaned = title.normalize("NFC")
    .replace(/\p{Cf}/gu, "")
    .replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, " ")
    .replace(/\[([^\]]+)\]\((?:[a-z][a-z0-9+.-]*:\/\/|mailto:)[^\s)]*\)/gi, "$1")
    .replace(/(?:[a-z][a-z0-9+.-]*:\/\/|www\.|mailto:)[^\s<>"“”]+/gi, " ")
    .replace(/[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/gu, " ")
    .replace(/\b(?:[a-z0-9-]+\.)+(?:com|kr|net|org|io|co|uk|me|dev|app|edu|gov|info|xyz|ai)(?![a-z0-9-]|\.[a-z0-9])(?::\d+)?(?:[/?#][^\s<>"“”]*)?/gi, " ")
    .replace(/\s+/gu, " ")
    .trim();
  const characters = Array.from(cleaned);
  return characters.length > 96 ? `${characters.slice(0, 96).join("").trimEnd()}…` : cleaned;
}

export function getBaristaStoryClue(episodeId: string, taskTitles: readonly string[]): BaristaStoryClue | null {
  if (!Object.hasOwn(episodeCues, episodeId)) {
    return null;
  }
  const { keywords, ...clue } = episodeCues[episodeId];
  const tasks = taskTitles.map((input) => {
    const title = cleanTitle(input);
    return { title, words: title.match(/[\p{L}\p{N}][\p{L}\p{N}\p{M}]*/gu) ?? [] };
  });

  for (const keyword of keywords) {
    const isKorean = /\p{Script=Hangul}/u.test(keyword);
    for (const { title, words } of tasks) {
      const match = words.find((word) => isKorean ? word.includes(keyword) : word.toLowerCase() === keyword);
      if (match) {
        return { ...clue, title, keyword: isKorean ? keyword : match };
      }
    }
  }

  for (const { title, words } of tasks) {
    const word = words.find((candidate) =>
      /\p{L}/u.test(candidate)
      && !/^\p{N}+(?:년|월|일|시|분|초|주|분기|차|건|개)$/u.test(candidate)
      && tokenizeForSearch(candidate).length > 0
      && !genericWords.has(candidate.toLowerCase()));
    if (word) {
      return { ...clue, title, keyword: Array.from(word).slice(0, 16).join("") };
    }
  }

  return null;
}
