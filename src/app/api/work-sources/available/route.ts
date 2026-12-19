import { requireSupabaseUser } from "@/lib/supabase/server";
import { workRoute } from "@/lib/work/http";
import { sourceCandidates } from "@/lib/work/agents";

export function GET(request: Request) { return workRoute(request, requireSupabaseUser(), sourceCandidates); }
