import { requireSupabaseUser } from "@/lib/supabase/server";
import { workRoute } from "@/lib/work/http";
import { ensure } from "@/lib/work/protocol";
import { enqueueDevice } from "@/lib/work/deviceRuns";
import { enqueue, runList } from "@/lib/work/runs";

export const maxDuration = 240;

export function POST(request: Request) {
  return workRoute(request, requireSupabaseUser(), (tx, input, queued) => input.executionTarget === "device"
    ? enqueueDevice(tx, input, queued) : enqueue(tx, input, queued), { status: 202, process: true });
}

export function GET(request: Request) {
  if (new URL(request.url).searchParams.has("statusOnly")) {
    return workRoute(request, requireSupabaseUser(), (tx, { statusOnly, ...filters }) => {
      ensure(statusOnly === "1");
      return runList(tx, filters);
    });
  }
  return workRoute(request, requireSupabaseUser(), runList, { process: true });
}
