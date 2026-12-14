import { requireSupabaseUser } from "@/lib/supabase/server";
import { workRoute } from "@/lib/work/http";
import { updateAlert } from "@/lib/work/alerts";

export async function PUT(request: Request, { params }: { params: Promise<{ alertId: string }> }) {
  const { alertId } = await params;
  return workRoute(request, requireSupabaseUser(), (tx, body) => updateAlert(tx, alertId, body));
}
