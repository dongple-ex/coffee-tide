"use client";

import { useEffect, useEffectEvent, useRef, useState } from "react";
import { WorkRequestError } from "@/lib/work/client";
import { changeTracker } from "@/lib/work/memoryClient";

export function useWorkAccess<T>(key: string, load: (signal: AbortSignal) => Promise<T>) {
  const [identify] = useState(changeTracker);
  const token = useRef<{ controller: AbortController; writing: boolean } | null>(null);
  const [data, setData] = useState<{ key: string; value: T }>();
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState("");
  const [notice, setNotice] = useState("");

  async function refresh(change?: (signal: AbortSignal) => Promise<string | void>) {
    if (token.current?.writing) { return; }
    token.current?.controller.abort();
    const controller = new AbortController();
    const { signal } = controller;
    token.current = { controller, writing: Boolean(change) };
    if (!change) { setData(undefined); }
    setBusy(true); setIssue(""); setNotice("");
    try {
      if (change) {
        const message = await change(signal);
        signal.throwIfAborted();
        if (message) { setNotice(message); }
      }
      const result = await load(signal);
      signal.throwIfAborted();
      setData({ key, value: result });
    } catch (error) {
      if (signal.aborted) { return; }
      if (!change || (error instanceof WorkRequestError && [401, 403, 404, 409, 410].includes(error.status))) {
        setData(undefined);
      }
      setIssue(error instanceof Error ? error.message : "목록을 확인하지 못했습니다. 다시 불러와 주세요.");
    } finally {
      if (token.current?.controller === controller) { token.current = null; setBusy(false); }
    }
  }

  const reconnect = useEffectEvent(() => {
    if (!document.hidden && navigator.onLine) { void refresh(); }
    else {
      token.current?.controller.abort();
      token.current = null;
      setData(undefined); setBusy(false); setIssue("연결 후 최신 권한과 개정을 다시 확인하세요.");
    }
  });
  useEffect(() => {
    let disposed = false;
    queueMicrotask(() => { if (!disposed) { reconnect(); } });
    document.addEventListener("visibilitychange", reconnect);
    window.addEventListener("online", reconnect);
    window.addEventListener("offline", reconnect);
    return () => {
      disposed = true;
      token.current?.controller.abort(); token.current = null;
      document.removeEventListener("visibilitychange", reconnect);
      window.removeEventListener("online", reconnect);
      window.removeEventListener("offline", reconnect);
    };
  }, [key]);
  return { data: data?.key === key ? data.value : undefined, issue, notice, busy, refresh, identify };
}
