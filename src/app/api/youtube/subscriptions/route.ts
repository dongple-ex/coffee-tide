// Google 계정의 YouTube 구독 채널 조회 — 유튜브 번들의 "내 구독 채널" 자동 구성에 사용한다.
// /api/upload와 동일하게 선제(만료 임박) + 반응형(401 시 1회) 토큰 리프레시를 적용한다.

import { NextRequest, NextResponse } from "next/server";
import { rateLimitScopeKey, requireValidSession } from "@/lib/auth/apiGuard";
import {
  persistRefreshedIntegration,
  readSessionWithIntegrations,
  writeSessionForCurrentUser,
} from "@/lib/auth/integrationStore";
import { refreshChannel, refreshGoogleIfExpiring } from "@/lib/auth/refresh";
import type { SessionData } from "@/lib/auth/session";
import {
  fetchYouTubeSubscriptions,
  GoogleYouTubeApiError,
  isYouTubeScopeError,
} from "@/lib/google/youtube";
import type { YouTubeSubscriptionsApiResponse } from "@/lib/types/youtube";
import { isYouTubeRequestRateLimited } from "@/lib/youtube/rateLimit";
import { YOUTUBE_SUBSCRIPTION_BUNDLE_MAX_CHANNELS } from "@/lib/youtube/subscriptionBundle";
import { computeUserScope } from "@/lib/youtube/continuity";
import { subscriptionStorageKey } from "@/lib/youtube/subscriptionStorage";

const RATE_LIMIT_REQUESTS = 10;
const RECONNECT_REASON = "YouTube 구독 채널을 가져오려면 Google을 다시 연동해 주세요.";
const UPSTREAM_REASON = "YouTube 구독 채널을 가져오지 못했습니다. 잠시 후 다시 시도해 주세요.";

function json(body: YouTubeSubscriptionsApiResponse, status = 200, headers?: Record<string, string>) {
  return NextResponse.json(body, {
    status,
    headers: { "Cache-Control": "private, no-store", ...headers },
  });
}

export async function GET(req: NextRequest) {
  const auth = await requireValidSession();
  if (!auth.ok) return auth.response;

  if (process.env.MOCK_MODE === "true") {
    return json({ success: false, reason: "현재 CoffeeTide는 샘플 모드입니다. 실데이터 모드에서 YouTube 구독을 동기화할 수 있습니다.", channels: [] }, 503);
  }

  if (
    isYouTubeRequestRateLimited(
      req,
      "subscriptions",
      RATE_LIMIT_REQUESTS,
      60_000,
      rateLimitScopeKey(req, auth.identity)
    )
  ) {
    return json(
      { success: false, reason: "요청이 너무 많습니다. 잠시 후 다시 시도해 주세요.", channels: [] },
      429,
      { "Retry-After": "60" }
    );
  }

  let session: SessionData | null = await readSessionWithIntegrations();
  if (!session?.googleToken) {
    return json({ success: true, status: "not_connected", channels: [] });
  }
  const expectedAccount = req.headers.get("x-youtube-subscription-account");
  if (expectedAccount && expectedAccount !== subscriptionStorageKey(computeUserScope(session.userEmail), session.googleEmail)) {
    return json({ success: false, reason: "연동 계정이 변경되었습니다. CoffeeTide를 새로고침해 주세요.", channels: [] }, 409);
  }

  const limit = req.nextUrl.searchParams.get("all") === "1" ? "all" : YOUTUBE_SUBSCRIPTION_BUNDLE_MAX_CHANNELS;
  let sessionChanged = false;
  const finish = async (response: NextResponse, current: SessionData) => {
    if (!sessionChanged) return response;
    const persisted = await persistRefreshedIntegration("google", current);
    return writeSessionForCurrentUser(response, current, !persisted);
  };
  const reconnect = () =>
    json(
      {
        success: false,
        status: "reconnect_required",
        reconnectRequired: true,
        reason: RECONNECT_REASON,
        channels: [],
      },
      403
    );

  const refreshed = await refreshGoogleIfExpiring(session);
  if (refreshed) {
    session = refreshed;
    sessionChanged = true;
  }

  try {
    let result: Awaited<ReturnType<typeof fetchYouTubeSubscriptions>>;
    try {
      result = await fetchYouTubeSubscriptions(
        session.googleToken!,
        limit
      );
    } catch (error) {
      if (!(error instanceof GoogleYouTubeApiError) || error.status !== 401) throw error;
      const retried = await refreshChannel("google", session);
      if (!retried) return finish(reconnect(), session);
      session = retried;
      sessionChanged = true;
      result = await fetchYouTubeSubscriptions(
        session.googleToken!,
        limit
      );
    }
    return finish(
      json({ success: true, status: "ok", channels: result.channels, total: result.total }),
      session
    );
  } catch (error) {
    if (error instanceof GoogleYouTubeApiError) {
      if (error.status === 401 || isYouTubeScopeError(error)) return finish(reconnect(), session);
      if (error.status === 403 && /accessNotConfigured|SERVICE_DISABLED/i.test(error.responseBody)) {
        return finish(json({
          success: false,
          reason: "Google Cloud의 CoffeeTide OAuth 프로젝트에서 YouTube Data API v3를 사용 설정해 주세요.",
          channels: [],
        }, 502), session);
      }
      console.error(
        "[GET /api/youtube/subscriptions] YouTube Data API 오류:",
        error.status
      );
    } else {
      console.error(
        "[GET /api/youtube/subscriptions] Error:",
        error instanceof Error ? error.message : String(error ?? "")
      );
    }
    return finish(json({ success: false, reason: UPSTREAM_REASON, channels: [] }, 502), session);
  }
}
