// 공통 데이터 모델 — doc/00-product-spec.md §3 정본 데이터 허브 기준.
// manual/paste는 1급 소스(백로그 G1), gmail은 outlook과 별도 배지(백로그 A1).

export type UnifiedSource =
  | "manual"
  | "paste"
  | "local_doc"
  | "obsidian"
  | "outlook"
  | "gmail"
  | "naver"
  | "kakao"
  | "gcalendar"
  | "gdrive"
  | "notion"
  | "llm"
  | "spark";

export type UnifiedCategory =
  | "urgent"
  | "approval_required"
  | "meeting"
  | "action_required"
  | "reference"
  | "ignore";

export type UnifiedStatus = "pending" | "held" | "completed" | "dismissed";

export interface UnifiedAuthor {
  name: string;
  email?: string;
}

export interface SubTask {
  id: string;
  title: string;
  completed: boolean;
}

export interface UnifiedData {
  id: string;
  source: UnifiedSource;
  sourceApp?: string;
  title: string;
  content: string;
  created_at: string; // ISO 8601
  author: UnifiedAuthor;
  url: string;
  category?: UnifiedCategory;
  actionDirective?: string;
  status?: UnifiedStatus;
  delegatable?: boolean; // 로컬 LLM 도구로 넘길 만한 업무 (Phase 7)
  workNote?: string;
  subTasks?: SubTask[];
  rawContent?: string; // 사용자가 입력/붙여넣은 원문 텍스트 전체
  driveUrl?: string; // Google Drive 일자별 저장 파일 링크
  completedAt?: string; // 완료 처리된 시각 (ISO 8601, 오늘 완료 집계용)
}

export interface ConnectionState {
  mock?: boolean;
  google: boolean;
  outlook: boolean;
  naver: boolean;
  kakao: boolean;
  notion: boolean;
  obsidian: boolean;
  local_doc: boolean;
  llm: boolean;
  localDocPaths?: string[]; // 로컬 문서는 다중 폴더
  googleEmail?: string;
  outlookEmail?: string;
  naverEmail?: string;
  kakaoEmail?: string;
}

export interface MailsResponse {
  mails: UnifiedData[];
  userEmail: string;
  connections: ConnectionState;
  errors?: Partial<
    Record<
      "google" | "outlook" | "naver" | "kakao" | "notion" | "obsidian" | "local_doc" | "llm",
      string
    >
  >;
  ai_error?: boolean;
}

export const CATEGORY_LABELS: Record<UnifiedCategory, string> = {
  urgent: "긴급",
  approval_required: "결재 필요",
  meeting: "회의",
  action_required: "액션 필요",
  reference: "참고",
  ignore: "무시 가능",
};

export const SOURCE_LABELS: Record<UnifiedSource, string> = {
  manual: "직접 입력",
  paste: "붙여넣기",
  local_doc: "로컬 문서",
  obsidian: "Obsidian",
  outlook: "Outlook",
  gmail: "Gmail",
  naver: "네이버 메일",
  kakao: "카카오메일",
  gcalendar: "Google 캘린더",
  gdrive: "Google 드라이브",
  notion: "Notion",
  llm: "로컬 LLM",
  spark: "Gemini Spark",
};
