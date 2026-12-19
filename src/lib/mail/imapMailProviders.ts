// IMAP 메일 서비스 기준표 — 접속 정보와 계정 형식은 이 표에서만 정한다.
// 새 메일 서비스는 표에 행을 추가하고 user_integrations.provider 제약(마이그레이션)을 함께 넓힌다.
// 브라우저 번들에서도 쓰므로 서버 전용 모듈을 가져오지 않는다.

export const IMAP_MAIL_PROVIDER_IDS = ["naver", "kakao"] as const;
export type ImapMailProviderId = (typeof IMAP_MAIL_PROVIDER_IDS)[number];

/** IMAP 로그인 아이디 형식 — local: @ 앞부분, address: 전체 메일 주소 */
export type ImapLoginFormat = "local" | "address";

export interface ImapMailProviderPreset {
  id: ImapMailProviderId;
  label: string;
  host: string;
  port: number;
  /** 이 서비스가 발급하는 메일 주소의 도메인 */
  domain: string;
  /** 로그인 아이디를 시도할 순서 — 앞의 형식이 인증 실패하면 다음 형식을 시도한다 */
  loginFormats: readonly ImapLoginFormat[];
  /** 메일 원문을 여는 웹메일 주소 (IMAP은 메일별 웹 링크를 주지 않는다) */
  webUrl: string;
  /** 연결 전에 사용자가 메일 서비스에서 해 둘 설정 */
  setupNote: string;
}

export const IMAP_MAIL_PROVIDERS: Record<ImapMailProviderId, ImapMailProviderPreset> = {
  naver: {
    id: "naver",
    label: "네이버 메일",
    host: "imap.naver.com",
    port: 993,
    domain: "naver.com",
    loginFormats: ["local", "address"],
    webUrl: "https://mail.naver.com/",
    setupNote:
      "네이버 메일 환경설정 → POP3/IMAP 설정에서 IMAP/SMTP를 '사용함'으로 바꿔 주세요. 2단계 인증을 쓰면 네이버 보안설정에서 만든 애플리케이션 비밀번호를 입력합니다.",
  },
  kakao: {
    id: "kakao",
    label: "카카오메일",
    host: "imap.kakao.com",
    port: 993,
    domain: "kakao.com",
    loginFormats: ["address", "local"],
    webUrl: "https://mail.kakao.com/",
    setupNote:
      "카카오메일 환경설정 → IMAP/POP3에서 IMAP을 '사용'으로 바꿔 주세요. 비밀번호 칸에는 카카오계정 2단계 인증 화면에서 만든 앱 비밀번호를 입력합니다.",
  },
};

export function isImapMailProviderId(value: unknown): value is ImapMailProviderId {
  return (
    typeof value === "string" &&
    (IMAP_MAIL_PROVIDER_IDS as readonly string[]).includes(value)
  );
}

export type MailAddressResult =
  | { ok: true; email: string; localPart: string }
  | { ok: false; error: string };

const LOCAL_PART_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;

/**
 * 입력한 아이디 또는 메일 주소를 해당 서비스의 메일 주소로 맞춘다.
 * 아이디만 입력하면 서비스 도메인을 붙이고, 다른 도메인의 주소는 거절한다.
 */
export function normalizeMailAddress(
  provider: ImapMailProviderId,
  input: string
): MailAddressResult {
  const preset = IMAP_MAIL_PROVIDERS[provider];
  const value = input.trim().toLowerCase();
  if (!value) {
    return { ok: false, error: `${preset.label} 주소를 입력해 주세요` };
  }
  const parts = value.split("@");
  if (parts.length > 2) {
    return { ok: false, error: "메일 주소 형식이 올바르지 않습니다" };
  }
  const [localPart, domain] = parts;
  if (domain !== undefined && domain !== preset.domain) {
    return {
      ok: false,
      error: `${preset.label}은 @${preset.domain} 주소만 연결할 수 있습니다`,
    };
  }
  if (!LOCAL_PART_PATTERN.test(localPart)) {
    return { ok: false, error: "메일 주소 형식이 올바르지 않습니다" };
  }
  return { ok: true, email: `${localPart}@${preset.domain}`, localPart };
}

/** 기준표의 loginFormats 순서대로 IMAP 로그인 아이디 후보를 만든다 */
export function imapLoginCandidates(
  provider: ImapMailProviderId,
  address: { email: string; localPart: string }
): string[] {
  return IMAP_MAIL_PROVIDERS[provider].loginFormats.map((format) =>
    format === "local" ? address.localPart : address.email
  );
}
