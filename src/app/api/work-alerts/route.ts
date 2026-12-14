import { requireSupabaseUser } from "@/lib/supabase/server";
import { workRoute } from "@/lib/work/http";
import { listAlerts } from "@/lib/work/alerts";

export function GET(request: Request) { return workRoute(request, requireSupabaseUser(), listAlerts); }
