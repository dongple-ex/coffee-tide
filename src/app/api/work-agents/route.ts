import { requireSupabaseUser } from "@/lib/supabase/server";
import { workRoute } from "@/lib/work/http";
import { listAgents } from "@/lib/work/agents";

export function GET(request: Request) { return workRoute(request, requireSupabaseUser(), listAgents); }
