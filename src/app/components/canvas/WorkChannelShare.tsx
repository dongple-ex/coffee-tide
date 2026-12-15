"use client";

import { useEffect, useRef, useState } from "react";
import { deliveryLabels, shareResult } from "@/lib/work/channelClient";

export function WorkChannelShare({ owner, taskId, runId, disabled }: {
  owner: string; taskId: string; runId: string; disabled: boolean;
}) {
  const pending = useRef<AbortController | null>(null);
  const [state, setState] = useState("");
  const [error, setError] = useState("");
  useEffect(() => () => pending.current?.abort(), []);

  async function confirm() {
    if (disabled || pending.current || state) { return; }
    const controller = new AbortController();
    pending.current = controller;
    setError(""); setState("checking");
    try {
      const delivery = await shareResult(owner, taskId, runId, controller.signal);
      if (!controller.signal.aborted) { setState(delivery); }
    } catch (cause) {
      if (!controller.signal.aborted) {
        setError(cause instanceof Error ? cause.message : "Telegram 수신 설정을 확인해 주세요.");
        setState(""); pending.current = null;
      }
    }
  }

  return <>
    <button type="button" disabled={disabled || Boolean(state)} onClick={() => void confirm()}>
      {state === "checking" ? "등록 PC에서 확인 중…" : "Telegram에 저장 상태 공유…"}
    </button>
    {state && state !== "checking" && <small role="status">{deliveryLabels[state]}</small>}
    {error && <small role="alert">{error}</small>}
  </>;
}
