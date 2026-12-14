import { requireSupabaseUser } from "@/lib/supabase/server";
import { workRoute } from "@/lib/work/http";
import { setAgent, setBinding } from "@/lib/work/agents";
import { ensure, id } from "@/lib/work/protocol";

export async function PUT(request: Request, { params }: { params: Promise<{ parts: string[] }> }) {
  const { parts } = await params;
  return workRoute<unknown>(request, requireSupabaseUser(), (tx, body) => {
    const agentId = id(parts[0]);
    if (parts.length === 1) { return setAgent(tx, agentId, body); }
    ensure(parts.length === 3 && parts[1] === "bindings", 404, "NOT_FOUND", "배정 경로를 확인해 주세요.");
    return setBinding(tx, agentId, id(parts[2]), body);
  });
}
