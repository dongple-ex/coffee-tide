// IMAP 메일 자격정보 ↔ 세션 필드 대응표.
// user_integrations는 서비스별 행의 자격정보를 세션에 펼쳐 합치므로 서비스마다 필드 이름이 달라야 한다.

import type { SessionData } from "../auth/session";
import type { ImapMailProviderId } from "./imapMailProviders";

export interface ImapMailCredentials {
  /** 화면에 표시하는 메일 주소 */
  email: string;
  /** IMAP 로그인에 성공한 아이디 */
  user: string;
  /** 메일 서비스의 앱 비밀번호 */
  password: string;
}

type ImapMailSessionFields = Pick<
  SessionData,
  | "naverEmail"
  | "naverImapUser"
  | "naverImapPassword"
  | "kakaoEmail"
  | "kakaoImapUser"
  | "kakaoImapPassword"
>;

const SESSION_FIELDS = {
  naver: { email: "naverEmail", user: "naverImapUser", password: "naverImapPassword" },
  kakao: { email: "kakaoEmail", user: "kakaoImapUser", password: "kakaoImapPassword" },
} as const satisfies Record<
  ImapMailProviderId,
  Record<keyof ImapMailCredentials, keyof ImapMailSessionFields>
>;

export function readImapMailCredentials(
  session: SessionData,
  provider: ImapMailProviderId
): ImapMailCredentials | null {
  const fields = SESSION_FIELDS[provider];
  const email = session[fields.email];
  const user = session[fields.user];
  const password = session[fields.password];
  return email && user && password ? { email, user, password } : null;
}

/** 세션에 병합하거나 user_integrations에 저장할 서비스별 필드 묶음 */
export function imapMailSessionFields(
  provider: ImapMailProviderId,
  credentials: ImapMailCredentials
): ImapMailSessionFields {
  const fields = SESSION_FIELDS[provider];
  return {
    [fields.email]: credentials.email,
    [fields.user]: credentials.user,
    [fields.password]: credentials.password,
  };
}

export function withoutImapMailCredentials(
  session: SessionData,
  provider: ImapMailProviderId
): SessionData {
  const fields = SESSION_FIELDS[provider];
  const next = { ...session };
  delete next[fields.email];
  delete next[fields.user];
  delete next[fields.password];
  return next;
}
