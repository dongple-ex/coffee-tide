import type { SupabaseClient, User } from "@supabase/supabase-js";
import { NextRequest, NextResponse } from "next/server";
import { unauthorized } from "./cookies";
import { resolveIdentity, type SignedInIdentity } from "./identity";
import { requireSupabaseUser } from "../supabase/server";
import { localToolExecutionDisabled } from "../localTools/registry";

export type ValidSessionContext =
  | { ok: true; identity: SignedInIdentity; isSignedIn: boolean }
  | { ok: false; response: NextResponse };

export type SignedInUserContext =
  | { ok: true; supabase: SupabaseClient; user: User }
  | { ok: false; response: NextResponse };

export async function requireValidSession(): Promise<ValidSessionContext> {
  const identity = await resolveIdentity();
  if (!identity) {
    return { ok: false, response: unauthorized() };
  }
  return {
    ok: true,
    identity,
    isSignedIn: Boolean(identity.supabase),
  };
}

export async function requireSignedInUser(
  unauthorizedMessage = "로그인이 필요한 기능입니다."
): Promise<SignedInUserContext> {
  return requireSupabaseUser(unauthorizedMessage);
}

export function isLocalDesktopOnlyDisabled(): boolean {
  return localToolExecutionDisabled();
}

export function localOnlyDisabledResponse(
  error = "이 배포에서는 로컬 데스크톱 전용 기능을 지원하지 않습니다."
): NextResponse {
  return NextResponse.json({ error, localOnly: true }, { status: 403 });
}

export function clientIpFromRequest(req: NextRequest | Request): string {
  const realIp = req.headers.get("x-real-ip")?.trim();
  if (realIp) return realIp;
  const forwarded = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  if (forwarded) return forwarded;
  return "unknown";
}

export function rateLimitScopeKey(
  req: NextRequest | Request,
  identity?: SignedInIdentity | null
): string {
  if (identity?.supabase) {
    return `user:${identity.id}`;
  }
  return `guest:${clientIpFromRequest(req)}`;
}
