import { after } from "next/server";
import { requireSupabaseUser } from "@/lib/supabase/server";
import { workRoute, withWorkSession } from "@/lib/work/http";
import { attachDocument, recoverDocuments } from "@/lib/work/attach";
import { processRequests } from "@/lib/work/executor";
import { cancelRun, markRead, runDetail, runStatus } from "@/lib/work/runs";
import { decide } from "@/lib/work/decision";
import { ensure, exact, id, workEnabled, WorkError } from "@/lib/work/protocol";

export const maxDuration = 240;

type Context = { params: Promise<{ parts: string[] }> };

export async function GET(request: Request, { params }: Context) {
  const { parts } = await params;
  if (parts.length === 2 && parts[1] === "status") {
    return workRoute(request, requireSupabaseUser(), (tx, body) => {
      exact(body, []);
      return runStatus(tx, id(parts[0]));
    });
  }
  return workRoute(request, requireSupabaseUser(), (tx, body) => {
    ensure(parts.length === 1, 404, "NOT_FOUND", "실행 경로를 확인해 주세요.");
    exact(body, ["includeBoard"]);
    ensure(body.includeBoard === undefined || body.includeBoard === "1");
    return runDetail(tx, id(parts[0]), body.includeBoard === "1");
  }, { process: true });
}

export async function POST(request: Request, { params }: Context) {
  const { parts } = await params;
  if (parts.length === 2 && parts[1] === "attach") {
    return withWorkSession(request, requireSupabaseUser(), (owner, body) => attachDocument(owner, id(parts[0]), body));
  }
  if (parts.length === 1 && parts[0] === "resume") {
    return withWorkSession(request, requireSupabaseUser(), async (owner, body) => {
      exact(body, []);
      const enabled = workEnabled(owner);
      if (enabled) {
        after(async () => {
          try { await recoverDocuments(owner); }
          catch (error) { console.warn("[work] resume", error instanceof WorkError ? error.code : "UNAVAILABLE"); }
          await processRequests(owner);
        });
      }
      return { enabled };
    });
  }
  return workRoute<unknown>(request, requireSupabaseUser(), (tx, body) => {
    ensure(parts.length === 2, 404, "NOT_FOUND", "처리 경로를 확인해 주세요.");
    const key = id(parts[0]);
    const action = parts[1];
    if (action === "decision") { return decide(tx, key, body); }
    if (action === "read") { return markRead(tx, key, body); }
    ensure(action === "cancel", 404, "NOT_FOUND", "지원하지 않는 동작입니다.");
    return cancelRun(tx, key, body);
  });
}
