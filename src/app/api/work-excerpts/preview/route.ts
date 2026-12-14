import { requireSupabaseUser } from "@/lib/supabase/server";
import { workRoute } from "@/lib/work/http";
import { preview } from "@/lib/work/grants";

export function POST(request: Request) { return workRoute(request, requireSupabaseUser(), preview); }
