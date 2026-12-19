import { requireSupabaseUser } from "@/lib/supabase/server";
import { workRoute } from "@/lib/work/http";
import { listMemories } from "@/lib/work/memories";

export function GET(request: Request) { return workRoute(request, requireSupabaseUser(), listMemories); }
