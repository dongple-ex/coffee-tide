import { requireSupabaseUser } from "@/lib/supabase/server";
import { channelSettings } from "@/lib/work/channel";
import { withWorkSession } from "@/lib/work/http";

export function POST(request: Request) {
  return withWorkSession(request, requireSupabaseUser(), channelSettings, 200, 2048);
}
