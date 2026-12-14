import { requireSupabaseUser } from "@/lib/supabase/server";
import { workRoute } from "@/lib/work/http";
import { enqueue, runList } from "@/lib/work/runs";

export const maxDuration = 240;

export function POST(request: Request) { return workRoute(request, requireSupabaseUser(), enqueue, { status: 202, process: true }); }

export function GET(request: Request) { return workRoute(request, requireSupabaseUser(), runList, { process: true }); }
