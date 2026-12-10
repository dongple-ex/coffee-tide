import { NextRequest, NextResponse } from "next/server";
import { rateLimitScopeKey, requireValidSession } from "@/lib/auth/apiGuard";
import { getFinanceSnapshot } from "@/lib/finance/snapshot";
import { isApiRateLimited } from "@/lib/youtube/rateLimit";

export async function GET(request: NextRequest) {
  const auth = await requireValidSession();
  if (!auth.ok) return auth.response;
  if (isApiRateLimited(rateLimitScopeKey(request, auth.identity), "finance", 30)) {
    return NextResponse.json(
      { error: "요청이 너무 많습니다. 잠시 후 다시 시도해 주세요." },
      { status: 429, headers: { "Retry-After": "60" } }
    );
  }
  const forceRefresh = request.nextUrl.searchParams.get("refresh") === "1";
  return NextResponse.json(await getFinanceSnapshot(forceRefresh));
}
