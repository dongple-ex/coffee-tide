import { NextResponse } from "next/server";
import { readSession, unauthorized } from "@/lib/auth/cookies";
import {
  migrateLegacyIntegrations,
  writeSessionForCurrentUser,
} from "@/lib/auth/integrationStore";
import { createServerSupabaseClient } from "@/lib/supabase/server";

const GUEST_EMAIL = "guest@coffeetide.dongple.kr";

export async function GET() {
  const session = await readSession();
  if (!session) {
    return unauthorized();
  }
  const headers = new Headers({ "Cache-Control": "private, no-store" });
  if (session.userEmail === GUEST_EMAIL) {
    headers.set("X-CoffeeTide-Guest", "1");
  }
  return new NextResponse(null, { status: 204, headers });
}

export async function POST() {
  const supabase = await createServerSupabaseClient();
  if (!supabase) return unauthorized();

  const { data: { user } } = await supabase.auth.getUser();
  if (!user?.email) return unauthorized();

  const { error: profileError } = await supabase.from("user_profiles").upsert({
    id: user.id,
    email: user.email,
    updated_at: new Date().toISOString(),
  });
  if (profileError) {
    // 인증은 유지하되 스키마 미적용 상태를 서버 로그로 알린다.
    console.error("[POST /api/auth/bootstrap] Profile upsert failed", profileError.message);
  }

  const previous = await readSession();
  const current = previous?.userEmail === user.email || previous?.userEmail === GUEST_EMAIL
    ? previous
    : null;
  const next = {
    ...current,
    userEmail: user.email,
    createdAt: current?.createdAt ?? new Date().toISOString(),
  };
  const migrationReady = current ? await migrateLegacyIntegrations(next) : true;
  return writeSessionForCurrentUser(
    NextResponse.json({ success: true, email: user.email }),
    next,
    !migrationReady
  );
}
