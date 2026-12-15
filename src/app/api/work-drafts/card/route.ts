import { requireSupabaseUser } from "@/lib/supabase/server";
import { workRoute } from "@/lib/work/http";
import { saveLocalCard } from "@/lib/work/localDraftServer";

export function POST(request: Request) {
  return workRoute(request, requireSupabaseUser(), saveLocalCard, { maxBytes: 262_144 });
}
