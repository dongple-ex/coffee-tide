import { NextResponse } from "next/server";
import { requireSupabaseUser } from "@/lib/supabase/server";
import { mapUnifiedItemFromDb } from "@/lib/data/mappers";
import { isWorkflowTask } from "@/lib/data/itemTypes";
import { isWorkCanvasItem, readBoard } from "@/lib/canvas/workCanvas";
import { workReferences } from "@/lib/canvas/workAccess";

function problem(status: number, code: string, error: string) {
  return NextResponse.json({ code, error, retryable: status === 503 }, { status });
}

export async function POST(request: Request) {
  const auth = await requireSupabaseUser();
  if (!auth.ok) { return auth.response; }
  const { supabase, user } = auth;
  if (request.headers.get("x-ct-owner") !== user.id) {
    return problem(401, "SESSION_CHANGED", "로그인한 계정을 다시 확인해 주세요.");
  }
  const body = await request.json().catch(() => null);
  const keys = ["taskId", "boardItemId", "cardId", "documentId"];
  if (!body || Object.keys(body).length !== keys.length ||
      keys.some(key => typeof body[key] !== "string" || !body[key].trim() || body[key].length > 1024)
      || body.boardItemId.length > 240 || body.taskId.length > 240) {
    return problem(400, "INVALID_TARGET", "확인할 업무와 문서를 선택해 주세요.");
  }
  const { data, error } = await supabase.from("unified_items").select("*").eq("user_id", user.id)
    .in("id", [body.boardItemId, body.taskId]);
  if (error || !data) { return problem(503, "UNAVAILABLE", "업무와 문서를 확인할 수 없습니다."); }
  const items = data.map(mapUnifiedItemFromDb);
  if (items.some(row => row.deletedAt)) { return problem(410, "TARGET_DELETED", "업무 또는 보드가 삭제되었습니다."); }
  const task = items.find(row => row.id === body.taskId && isWorkflowTask(row) && !isWorkCanvasItem(row));
  const item = items.find(row => row.id === body.boardItemId);
  const board = item && readBoard(item);
  if (!task || !item || !board || board.taskId !== task.id) {
    return problem(404, "TARGET_MISSING", "동기화된 업무와 캔버스를 찾지 못했습니다.");
  }
  try {
    const links = await workReferences(supabase, user.id, body.documentId);
    return NextResponse.json({ item, links }, { headers: { "Cache-Control": "private, no-store" } });
  } catch {
    return problem(503, "LINKS_UNAVAILABLE", "문서 연결을 확인할 수 없습니다. 기기 초안은 유지됩니다.");
  }
}
