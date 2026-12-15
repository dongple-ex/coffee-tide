import { requireSupabaseUser } from "@/lib/supabase/server";
import { workRoute } from "@/lib/work/http";
import { preview } from "@/lib/work/grants";
import { localDraftPreview } from "@/lib/work/localDraftServer";

export function POST(request: Request) {
  return workRoute(request, requireSupabaseUser(), async (tx, input) =>
    input.workInputVersion === 1 ? localDraftPreview(tx, input) : preview(tx, input));
}
