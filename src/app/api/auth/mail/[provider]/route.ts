// IMAP 메일 연동 — 네이버·카카오 메일 주소와 앱 비밀번호를 받아 로그인을 확인한 뒤 저장한다.
// 접속할 서버는 mail/imapMailProviders.ts 기준표로 고정되며 요청 본문으로 바꿀 수 없다.

import { NextRequest, NextResponse } from "next/server";
import { ImapAuthError, ImapMailAdapter } from "@/lib/adapters/imapMail";
import { isMockMode } from "@/lib/adapters/factory";
import { setImapConnection } from "@/lib/auth/imapCookies";
import { setImapRetryPaused } from "@/lib/auth/imapRetry";
import { clientIpFromRequest } from "@/lib/auth/apiGuard";
import { unauthorized, writeSession } from "@/lib/auth/cookies";
import {
  deleteIntegrationWithStatus,
  readSessionWithIntegrations,
  storeIntegrationWithStatus,
  writeSessionForCurrentUser,
} from "@/lib/auth/integrationStore";
import {
  IMAP_MAIL_PROVIDERS,
  imapLoginCandidates,
  isImapMailProviderId,
  normalizeMailAddress,
} from "@/lib/mail/imapMailProviders";
import {
  imapMailSessionFields,
  readImapMailCredentials,
  withoutImapMailCredentials,
} from "@/lib/mail/imapMailSession";
import { isApiRateLimited } from "@/lib/youtube/rateLimit";

export const runtime = "nodejs";
export const maxDuration = 30;

const MAX_PASSWORD_LENGTH = 128;
/** 틀린 비밀번호를 반복해서 보내 메일 계정이 잠기는 일을 막는다 */
const CONNECT_ATTEMPTS_PER_MINUTE = 5;

function fail(error: string, status: number) {
  return NextResponse.json({ error }, { status });
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ provider: string }> }
) {
  const session = await readSessionWithIntegrations();
  if (!session) return unauthorized();

  const { provider } = await params;
  if (!isImapMailProviderId(provider)) {
    return fail("지원하지 않는 메일 서비스입니다", 404);
  }
  const preset = IMAP_MAIL_PROVIDERS[provider];

  const body = (await request.json().catch(() => ({}))) as {
    action?: unknown;
    email?: unknown;
    password?: unknown;
  };

  if (body.action !== "connect" && body.action !== "disconnect") {
    return fail("action은 connect 또는 disconnect여야 합니다", 400);
  }

  if (isMockMode()) {
    return fail(
      "지금은 Mock 모드(MOCK_MODE=true)라서 실제 메일 계정을 연결하거나 해제할 수 없습니다. 화면의 메일은 샘플 데이터입니다.",
      409
    );
  }

  if (body.action === "disconnect") {
    const removed = await deleteIntegrationWithStatus(provider, session);
    if (removed === "rejected" || (removed === "unavailable" && !readImapMailCredentials(session, provider))) {
      return fail(`${preset.label} 연결을 해제하지 못했습니다. 잠시 후 다시 시도해 주세요.`, 503);
    }
    const response = await writeSessionForCurrentUser(
      NextResponse.json({ success: true }),
      withoutImapMailCredentials(session, provider)
    );
    setImapRetryPaused(request, response, session, provider, false);
    return setImapConnection(response, session, provider, "disconnect");
  }

  const address = normalizeMailAddress(provider, typeof body.email === "string" ? body.email : "");
  if (!address.ok) return fail(address.error, 400);
  // 앱 비밀번호는 화면에 띄어쓰기를 섞어 보여 주는 경우가 있어 공백을 뺀다
  const password = typeof body.password === "string" ? body.password.replace(/\s+/g, "") : "";
  if (!password || password.length > MAX_PASSWORD_LENGTH) {
    return fail(`${preset.label} 앱 비밀번호를 입력해 주세요`, 400);
  }

  const scope = `${session.userEmail}|${clientIpFromRequest(request)}`;
  if (isApiRateLimited(scope, `mail-connect-${provider}`, CONNECT_ATTEMPTS_PER_MINUTE)) {
    return NextResponse.json(
      { error: "연결 시도가 너무 많습니다. 1분 뒤에 다시 시도해 주세요." },
      { status: 429, headers: { "Retry-After": "60" } }
    );
  }

  let user: string | null = null;
  for (const candidate of imapLoginCandidates(provider, address)) {
    try {
      await new ImapMailAdapter(provider, { user: candidate, password }).verify();
      user = candidate;
      break;
    } catch (error) {
      if (error instanceof ImapAuthError) continue;
      console.error(
        `[POST /api/auth/mail/${provider}] IMAP 접속 실패`,
        error instanceof Error ? error.message : error
      );
      return fail(
        `${preset.label} 서버(${preset.host})에 접속하지 못했습니다. 잠시 후 다시 시도해 주세요.`,
        502
      );
    }
  }
  if (!user) {
    return fail(
      `${preset.label} 로그인에 실패했습니다. 메일 설정에서 IMAP 사용이 켜져 있는지, 앱 비밀번호를 정확히 입력했는지 확인해 주세요.`,
      401
    );
  }

  const fields = imapMailSessionFields(provider, { email: address.email, user, password });
  const next = { ...session, ...fields };
  const stored = await storeIntegrationWithStatus(provider, fields);
  if (stored === "rejected") {
    return fail(
      `${preset.label} 연결 정보를 서버에 저장하지 못했습니다. 서버의 연동 저장소(user_integrations)에 이 메일 서비스가 아직 등록되지 않았을 수 있습니다.`,
      503
    );
  }
  const response = NextResponse.json({ success: true, email: address.email });
  const result = stored === "stored"
    ? await writeSessionForCurrentUser(response, next)
    : writeSession(response, next);
  setImapRetryPaused(request, result, next, provider, false);
  return setImapConnection(result, next, provider, stored === "stored" ? "stored" : "connect");
}
