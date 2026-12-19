import { requireSupabaseUser } from "@/lib/supabase/server";
import { withWorkSession, workRoute } from "@/lib/work/http";
import { ensure, id } from "@/lib/work/protocol";
import { checkWatches } from "@/lib/work/watchCheck";
import { previewWatch, setWatch } from "@/lib/work/watches";

type Context = { params: Promise<{ ruleId: string }> };

export async function POST(request: Request, { params }: Context) {
  const { ruleId } = await params;
  if (ruleId === "check") { return withWorkSession(request, requireSupabaseUser(), checkWatches); }
  return workRoute(request, requireSupabaseUser(), (tx, body) => {
    ensure(ruleId === "preview", 404, "NOT_FOUND", "감시 경로를 확인해 주세요.");
    return previewWatch(tx, body);
  });
}

export async function PUT(request: Request, { params }: Context) {
  const { ruleId } = await params;
  return workRoute(request, requireSupabaseUser(), (tx, body) => setWatch(tx, id(ruleId), body));
}
