"use client";

import { useEffect, useEffectEvent, useRef, useState } from "react";
import { draftKey, type DraftScope } from "@/lib/work/draftClient";
import { changeTracker } from "@/lib/work/memoryClient";
import { canWatch, watchAlerts, watchSnapshot, type WatchFeatures, type WatchSnapshot } from "@/lib/work/watchClient";

type Change = (signal: AbortSignal) => Promise<string>;
type Request = { controller: AbortController; writing: boolean; repeat: boolean };
type Summary = { key: string; count: number; snapshot?: WatchSnapshot };

export function useWorkWatch(scope: DraftScope, flags: WatchFeatures | undefined, open: boolean) {
  const allowed = canWatch(scope, flags);
  const enabled = Boolean(flags?.watchEnabled);
  const key = JSON.stringify([draftKey(scope), open, allowed, enabled]);
  const operation = useRef<Request | null>(null);
  const [identify] = useState(changeTracker);
  const [data, setData] = useState<Summary>();
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState("");
  const [notice, setNotice] = useState("");

  async function refresh(change?: Change, failed = false) {
    if (!allowed) { return; }
    if (operation.current?.writing) {
      if (!change) { operation.current.repeat = true; }
      return;
    }
    operation.current?.controller.abort();
    const controller = new AbortController();
    const { signal } = controller;
    const current: Request = { controller, writing: Boolean(change), repeat: false };
    operation.current = current;
    if (!change) { setData(undefined); }
    setBusy(true); setIssue(""); setNotice("");
    try {
      if (change) {
        const message = await change(signal);
        signal.throwIfAborted();
        setNotice(message);
        window.dispatchEvent(new CustomEvent("ct:work-watches", { detail: { owner: scope.owner, sender: controller } }));
      }
      do {
        current.repeat = false;
        const snapshot = open ? await watchSnapshot(scope, signal) : undefined;
        const alerts = snapshot?.alerts ?? await watchAlerts(scope, signal);
        signal.throwIfAborted();
        if (!current.repeat) {
          setData({ key, snapshot, count: alerts.filter(row => row.state === "unread").length });
        }
      } while (current.repeat);
      if (failed) { setIssue("일부 원본을 확인하지 못했습니다. 규칙별 마지막 확인 시각과 판을 살펴보세요."); }
    } catch (error) {
      if (signal.aborted) { return; }
      setData(undefined);
      setIssue(error instanceof Error ? error.message : "감시 정보를 확인하지 못했습니다. 다시 불러와 주세요.");
    } finally {
      if (operation.current === current) { operation.current = null; setBusy(false); }
    }
  }

  const reconnect = useEffectEvent((event?: Event) => {
    const metadata = (event as CustomEvent<{ owner: string; failed?: number; sender?: AbortController }> | undefined)?.detail;
    if (event?.type === "ct:work-watches" && (metadata?.owner !== scope.owner ||
      (metadata.sender && metadata.sender === operation.current?.controller) || (!enabled && !metadata.sender))) { return; }
    if (!document.hidden && navigator.onLine) { void refresh(undefined, Boolean(metadata?.failed)); }
    else {
      operation.current?.controller.abort(); operation.current = null;
      setBusy(false); setData(undefined); setNotice("");
      setIssue("연결이 복구되면 원본 권한과 변경 알림을 다시 확인합니다.");
    }
  });
  useEffect(() => {
    if (!allowed) { return; }
    let disposed = false;
    queueMicrotask(() => { if (!disposed) { reconnect(); } });
    window.addEventListener("ct:work-watches", reconnect);
    window.addEventListener("online", reconnect);
    window.addEventListener("offline", reconnect);
    document.addEventListener("visibilitychange", reconnect);
    return () => {
      disposed = true;
      operation.current?.controller.abort(); operation.current = null;
      window.removeEventListener("ct:work-watches", reconnect);
      window.removeEventListener("online", reconnect);
      window.removeEventListener("offline", reconnect);
      document.removeEventListener("visibilitychange", reconnect);
    };
  }, [allowed, key]);
  const latest = allowed && data?.key === key ? data : undefined;
  return { allowed, enabled, count: latest?.count ?? 0, snapshot: latest?.snapshot, busy, issue, notice, identify, refresh };
}

export type WatchAccess = ReturnType<typeof useWorkWatch>;
