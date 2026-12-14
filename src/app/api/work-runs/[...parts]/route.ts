import { workRoute } from "@/lib/work/http";
import { cancelRun, markRead, runDetail } from "@/lib/work/runs";
import { decide } from "@/lib/work/decision";
import { ensure, exact, id } from "@/lib/work/protocol";

export const maxDuration = 240;

type Context = { params: Promise<{ parts: string[] }> };

export async function GET(request: Request, { params }: Context) {
  const { parts } = await params;
  return workRoute(request, (tx, body) => {
    ensure(parts.length === 1, 404, "NOT_FOUND", "실행 경로를 확인해 주세요.");
    exact(body, []);
    return runDetail(tx, id(parts[0]));
  }, { process: true });
}

export async function POST(request: Request, { params }: Context) {
  const { parts } = await params;
  return workRoute<unknown>(request, (tx, body) => {
    ensure(parts.length === 2, 404, "NOT_FOUND", "처리 경로를 확인해 주세요.");
    const key = id(parts[0]);
    const action = parts[1];
    if (action === "decision") { return decide(tx, key, body); }
    if (action === "read") { return markRead(tx, key, body); }
    ensure(action === "cancel", 404, "NOT_FOUND", "지원하지 않는 동작입니다.");
    return cancelRun(tx, key, body);
  });
}
