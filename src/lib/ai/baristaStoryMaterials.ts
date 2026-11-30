export type StoryMaterialKind = "tool" | "person" | "document" | "food";

const TEXT_BOUNDARY = "[^\\p{L}\\p{M}\\p{N}_]";
const PARTICLES = "에게서는|에게서|한테서|으로는|에서는|으로|에서|에게|한테|부터|까지|이랑|처럼|보다|에는|은|는|이|가|을|를|에|과|와|로|도|만|의|랑";
const OMITTED = "\uFFFC";
const REFERENCE = /(?:\S[\\/]|[\\/]\S)|[^\s@]+@[^\s@]+|(?:[\p{L}\p{N}-]+\.)+(?:[a-z]{2,}|한국)(?=$|[^\p{L}\p{N}-])/iu;

function materialMatchers(terms: readonly string[], honorific = "") {
  return [...terms].sort((left, right) => right.length - left.length).map((material) => {
    const phrase = material.replace(/[.*+?^$(){}|[\]\\]/g, "\\$&").replaceAll(" ", "\\s*");
    const matcher = new RegExp(
      "(?:^|" + TEXT_BOUNDARY + ")" + phrase + honorific + "(?:" + PARTICLES + ")?(?=$|" + TEXT_BOUNDARY + ")",
      "u",
    );
    return { material, matcher };
  });
}

const MATERIALS = {
  tool: materialMatchers(["엑셀", "체크리스트", "타이머", "스프레드시트", "캘린더", "메모장", "계산기"]),
  person: materialMatchers(
    ["디자이너", "신입 직원", "운영 담당자", "프로젝트 매니저", "개발자", "기획자", "담당자", "팀장", "동료"],
    "(?:님)?",
  ),
  document: materialMatchers(["주간 보고서", "월간 보고서", "회의록", "인수인계서", "가이드", "보고서", "업무 매뉴얼", "점검표"]),
  food: materialMatchers(["샌드위치", "쿠키", "라떼", "바닐라 라떼", "김밥", "토스트", "아메리카노", "커피"]),
} satisfies Record<StoryMaterialKind, ReturnType<typeof materialMatchers>>;

function searchableTitle(title: string): string {
  return title.normalize("NFKC")
    .replace(/&lt;|&#0*60;|&#x0*3c;/giu, "<")
    .replace(/&gt;|&#0*62;|&#x0*3e;/giu, ">")
    .replace(/<!--[\s\S]*?(?:-->|$)/gu, OMITTED)
    .replace(/<(script|style|svg|iframe|object|template)\b[^<>]*?(?<!\/)>[\s\S]*?(?:<\/\1\s*>|$)/giu, OMITTED)
    .replace(/<!?\/?[a-z][\w:-]*(?:[^<>"']|"[^"]*"|'[^']*')*>/giu, OMITTED)
    .replace(/!?\[[^\]\n]*\]\((?:[^()\r\n]|\([^()\r\n]*\))*\)/gu, OMITTED)
    .replace(/(["'\x60])([^"'\x60\n]+)\1/gu, (quoted, _quote, text: string) => REFERENCE.test(text) ? OMITTED : quoted)
    .replace(/(?<![\p{L}\p{N}])[\p{L}\p{N}._~:-]*[\\/][^\s<>"'\x60\[\]{},;|]*/gu, OMITTED)
    .replace(/[^\s<>"'\x60()\[\]{},;|]+/gu, (part) => REFERENCE.test(part) ? OMITTED : part);
}

export function pickStoryMaterial(kind: StoryMaterialKind, completedTaskTitles: readonly string[]): string | null {
  for (const title of completedTaskTitles) {
    const text = searchableTitle(title);
    const match = MATERIALS[kind].find(({ matcher }) => matcher.test(text));
    if (match) {
      return match.material;
    }
  }
  return null;
}
