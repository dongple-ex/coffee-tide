import { NextRequest, NextResponse } from "next/server";
import { GmailAdapter } from "@/lib/adapters/gmail";
import { ImapAuthError, ImapMailAdapter } from "@/lib/adapters/imapMail";
import { AuthExpiredError, OutlookAdapter } from "@/lib/adapters/outlook";
import { rateLimitScopeKey, requireValidSession } from "@/lib/auth/apiGuard";
import { isImapRetryPaused, setImapRetryPaused } from "@/lib/auth/imapRetry";
import {
  persistRefreshedIntegration,
  readSessionWithIntegrations,
  writeSessionForCurrentUser,
} from "@/lib/auth/integrationStore";
import { REFRESH_WINDOW_MS, refreshChannel } from "@/lib/auth/refresh";
import type { SessionData } from "@/lib/auth/session";
import { IMAP_MAIL_PROVIDER_IDS, type ImapMailProviderId } from "@/lib/mail/imapMailProviders";
import { readImapMailCredentials } from "@/lib/mail/imapMailSession";
import { collectSignupSites } from "@/lib/signupSites/collect";
import { GMAIL_SEARCHES } from "@/lib/signupSites/rules";
import type {
  MailHeaderScan,
  SignupMailAccount,
  SignupMailProvider,
  SignupSitesApiResponse,
} from "@/lib/signupSites/types";
import { computeUserScope } from "@/lib/youtube/continuity";
import { isApiRateLimited } from "@/lib/youtube/rateLimit";

export const maxDuration = 60;

const RATE_LIMIT_REQUESTS = 5;
const SCAN_BUDGET_MS = 20_000;
const GMAIL_LIMIT_PER_QUERY = 1_000;
const OUTLOOK_LIMIT = 10_000;
const IMAP_LIMIT_PER_FOLDER = 5_000;

function json(body: SignupSitesApiResponse, status = 200, headers?: Record<string, string>) {
  return NextResponse.json(body, {
    status,
    headers: { "Cache-Control": "private, no-store", ...headers },
  });
}

export async function GET(req: NextRequest) {
  const auth = await requireValidSession();
  if (!auth.ok) {
    return auth.response;
  }

  if (process.env.MOCK_MODE === "true") {
    return json({ success: false, reason: "현재 CoffeeTide는 샘플 모드입니다. 실데이터 모드에서 연동한 메일의 가입 사이트를 찾을 수 있습니다.", accounts: [] }, 503);
  }
  if (isApiRateLimited(rateLimitScopeKey(req, auth.identity), "signup-sites", RATE_LIMIT_REQUESTS)) {
    return json({ success: false, reason: "요청이 너무 많습니다. 잠시 후 다시 시도해 주세요.", accounts: [] }, 429, { "Retry-After": "60" });
  }

  const initial = await readSessionWithIntegrations();
  if (!initial) {
    return json({ success: true, accounts: [] });
  }
  const expectedScope = req.headers.get("x-signup-sites-scope");
  if (expectedScope && expectedScope !== computeUserScope(initial.userEmail)) {
    return json({ success: false, reason: "로그인 계정이 변경되었습니다. CoffeeTide를 새로고침해 주세요.", accounts: [] }, 409);
  }

  let session: SessionData = initial;
  const refreshedChannels = new Set<"google" | "outlook">();
  const imapAuthFailed = new Set<ImapMailProviderId>();

  async function refresh(channel: "google" | "outlook"): Promise<boolean> {
    const next = await refreshChannel(channel, session);
    if (!next) {
      return false;
    }
    session = channel === "google"
      ? { ...session, googleToken: next.googleToken, googleRefreshToken: next.googleRefreshToken, googleTokenExpiry: next.googleTokenExpiry }
      : { ...session, outlookToken: next.outlookToken, outlookRefreshToken: next.outlookRefreshToken, outlookTokenExpiry: next.outlookTokenExpiry };
    refreshedChannels.add(channel);
    return true;
  }

  async function scanOAuth(channel: "google" | "outlook"): Promise<MailHeaderScan> {
    const scan = () => channel === "google"
      ? new GmailAdapter(session.googleToken!).scanHeaders(GMAIL_SEARCHES, GMAIL_LIMIT_PER_QUERY, SCAN_BUDGET_MS)
      : new OutlookAdapter(session.outlookToken!).scanHeaders(OUTLOOK_LIMIT, SCAN_BUDGET_MS);
    const expiry = channel === "google" ? session.googleTokenExpiry : session.outlookTokenExpiry;
    if (expiry && expiry - Date.now() < REFRESH_WINDOW_MS) {
      await refresh(channel);
    }
    try {
      return await scan();
    } catch (error) {
      if (!(error instanceof AuthExpiredError) || !(await refresh(channel))) {
        throw error;
      }
      return scan();
    }
  }

  async function collect(provider: SignupMailProvider, email: string, scan: () => Promise<MailHeaderScan>): Promise<SignupMailAccount> {
    try {
      const { headers, truncated } = await scan();
      return { provider, email, status: "ok", truncated, sites: collectSignupSites(headers, provider, email) };
    } catch (error) {
      const failed = { provider, email, truncated: false, sites: [] };
      if (error instanceof AuthExpiredError) {
        return { ...failed, status: "reconnect_required", reason: "메일 권한이 만료되었습니다. 설정에서 다시 연동해 주세요." };
      }
      if (error instanceof ImapAuthError) {
        imapAuthFailed.add(error.provider);
        return { ...failed, status: "reconnect_required", reason: "로그인에 실패했습니다. IMAP 사용 설정과 앱 비밀번호를 확인해 주세요." };
      }
      console.error(`[GET /api/signup-sites] ${provider} 스캔 실패:`, error instanceof Error ? error.message : String(error ?? ""));
      return { ...failed, status: "error", reason: "메일을 확인하지 못했습니다. 잠시 후 다시 시도해 주세요." };
    }
  }

  const jobs: Promise<SignupMailAccount>[] = [];
  if (initial.googleToken) {
    jobs.push(collect("google", initial.googleEmail ?? "", () => scanOAuth("google")));
  }
  if (initial.outlookToken) {
    jobs.push(collect("outlook", initial.outlookEmail ?? "", () => scanOAuth("outlook")));
  }
  for (const provider of IMAP_MAIL_PROVIDER_IDS) {
    const credentials = readImapMailCredentials(initial, provider);
    if (credentials && isImapRetryPaused(req, initial, provider)) {
      jobs.push(Promise.resolve({ provider, email: credentials.email, status: "reconnect_required", reason: "로그인에 실패해 메일 확인을 잠시 중지했습니다. IMAP 사용 설정과 앱 비밀번호를 확인해 주세요.", truncated: false, sites: [] }));
    } else if (credentials) {
      jobs.push(collect(provider, credentials.email, () =>
        new ImapMailAdapter(provider, credentials).scanHeaders(IMAP_LIMIT_PER_FOLDER, SCAN_BUDGET_MS)));
    }
  }

  const response = json({ success: true, accounts: await Promise.all(jobs) });
  for (const provider of imapAuthFailed) {
    setImapRetryPaused(req, response, initial, provider, true);
  }
  if (refreshedChannels.size === 0) {
    return response;
  }
  let preserveIntegrations = false;
  for (const channel of refreshedChannels) {
    if (!(await persistRefreshedIntegration(channel, session))) {
      preserveIntegrations = true;
    }
  }
  return writeSessionForCurrentUser(response, session, preserveIntegrations);
}
