import { requireSupabaseUser } from "@/lib/supabase/server";
import { workRoute } from "@/lib/work/http";
import { defaultBinding } from "@/lib/work/agents";

export function POST(request: Request) { return workRoute(request, requireSupabaseUser(), defaultBinding, { clean: true }); }
