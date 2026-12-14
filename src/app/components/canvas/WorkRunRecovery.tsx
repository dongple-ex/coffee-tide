"use client";

import { useEffect, useEffectEvent } from "react";
import { workRequest, type WorkRun } from "@/lib/work/client";

interface Props {
  owner: string;
  onOpen: (run: WorkRun) => void;
  onError: (text: string) => void;
}

export function WorkRunRecovery({ owner, onOpen, onError }: Props) {
  const show = useEffectEvent(onOpen);
  const warn = useEffectEvent(onError);
  useEffect(() => {
    if (!owner || owner === "guest") { return; }
    const controller = new AbortController();
    const { signal } = controller;
    let checking = false;
    async function resume() {
      if (checking || document.visibilityState !== "visible" || !navigator.onLine) { return; }
      checking = true;
      const url = new URL(window.location.href);
      const runId = url.searchParams.get("workRun");
      try {
        const result = await workRequest<{ enabled: boolean }>(owner, "/api/work-runs/resume", { method: "POST", body: {}, signal });
        signal.throwIfAborted();
        if (!runId || url.searchParams.has("aiJob")) { return; }
        if (!result.enabled || !/^[0-9a-f-]{36}$/.test(runId)) { throw new Error("Invalid run"); }
        const run = await workRequest<WorkRun>(owner, "/api/work-runs/" + encodeURIComponent(runId), { signal });
        signal.throwIfAborted();
        if (runId !== run.runId || run.status === "discarded" || run.output?.state === "revoked") { throw new Error("Invalid run"); }
        if (window.location.href !== url.href) { return; }
        url.searchParams.delete("workRun");
        window.history.replaceState(window.history.state, "", url);
        show(run);
      } catch {
        if (!signal.aborted && runId) { warn("업무 결과에 접근할 수 없습니다. 로그인과 자료 배정을 확인해 주세요."); }
        else if (!signal.aborted) { console.warn("[work] resume unavailable"); }
      } finally { checking = false; }
    }
    void resume();
    window.addEventListener("online", resume);
    window.addEventListener("pageshow", resume);
    document.addEventListener("visibilitychange", resume);
    return () => {
      controller.abort();
      window.removeEventListener("online", resume);
      window.removeEventListener("pageshow", resume);
      document.removeEventListener("visibilitychange", resume);
    };
  }, [owner]);
  return null;
}
