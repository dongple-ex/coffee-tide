import { requireSupabaseUser } from "@/lib/supabase/server";
import { currentDevice, manageDevice } from "@/lib/work/deviceIdentity";
import { withWorkSession } from "@/lib/work/http";
import { ensure } from "@/lib/work/protocol";

type Context = { params: Promise<{ parts: string[] }> };

export async function GET(request: Request, { params }: Context) {
  const { parts } = await params;
  return withWorkSession(request, requireSupabaseUser(), (owner, body) => {
    ensure(parts.length === 1 && parts[0] === "current", 404, "NOT_FOUND", "등록 PC 조회 경로를 확인해 주세요.");
    return currentDevice(owner, body);
  });
}

export async function POST(request: Request, { params }: Context) {
  const { parts } = await params;
  return withWorkSession(request, requireSupabaseUser(), (owner, body) => manageDevice(owner, parts, body), 200, 2048);
}
