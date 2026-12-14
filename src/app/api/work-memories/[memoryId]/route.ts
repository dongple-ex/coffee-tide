import { requireSupabaseUser } from "@/lib/supabase/server";
import { workRoute } from "@/lib/work/http";
import { discardMemory, saveMemory } from "@/lib/work/memories";
import { id } from "@/lib/work/protocol";

type Context = { params: Promise<{ memoryId: string }> };

export async function PUT(request: Request, { params }: Context) {
  const { memoryId } = await params;
  return workRoute(request, requireSupabaseUser(), (tx, body) => saveMemory(tx, id(memoryId), body));
}

export async function DELETE(request: Request, { params }: Context) {
  const { memoryId } = await params;
  return workRoute(request, requireSupabaseUser(), (tx, body) => discardMemory(tx, id(memoryId), body));
}
