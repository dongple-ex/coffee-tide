import { requireSupabaseUser } from "@/lib/supabase/server";
import { workRoute } from "@/lib/work/http";
import { listWatches } from "@/lib/work/watches";

export function GET(request: Request) { return workRoute(request, requireSupabaseUser(), listWatches); }
