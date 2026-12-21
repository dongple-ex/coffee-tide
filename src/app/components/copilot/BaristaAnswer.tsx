"use client";

import { useEffect, useState } from "react";
import { flushSync } from "react-dom";
import { SESSION_EXPIRY_COOKIE } from "@/lib/auth/cookieNames";
import { beginTurn, resolveTurn, type Display, type Turn } from "../../drive-memo/memory/personalizationClient";
import MarkdownLite from "../markdownLite";
import { PersonalizedAnswer } from "./PersonalizedAnswer";

type Props = { turn: Turn; text: string; briefing?: boolean; preview?: boolean };

export function BaristaAnswer({ turn, text, briefing = false, preview = false }: Props) {
  const [result, setResult] = useState<{ turn: Turn; display: Display | null }>();

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let expiry: number | undefined;
    let check: number | undefined;
    const channel = typeof BroadcastChannel !== "undefined" ? new BroadcastChannel("ct-drive-memo") : null;
    function invalidate() {
      if (signal.aborted) { return; }
      controller.abort();
      window.clearTimeout(expiry);
      window.clearTimeout(check);
      flushSync(() => setResult({ turn, display: null }));
    }
    const visibility = () => { if (document.hidden) { invalidate(); } };
    const cookies = (event: CookieChangeEvent) => {
      if ([...event.deleted, ...event.changed].some(cookie => cookie.name === SESSION_EXPIRY_COOKIE)) {
        invalidate();
      }
    };
    if (channel) {
      channel.onmessage = event => {
        if (["memory-changed", "personalization-changed", "disconnect", "logout"].includes(event.data)) {
          invalidate();
        }
      };
    }
    async function confirm() {
      try {
        const active = await beginTurn(turn.owner, AbortSignal.any([signal, AbortSignal.timeout(5000)]));
        if (!signal.aborted && active?.permit === turn.permit && !document.hidden) {
          check = window.setTimeout(confirm, 30000);
          return;
        }
      } catch {
        invalidate();
        return;
      }
      invalidate();
    }
    window.cookieStore?.addEventListener("change", cookies);
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("pagehide", invalidate);
    void resolveTurn(turn, AbortSignal.any([signal, AbortSignal.timeout(15000)])).then(display => {
      if (signal.aborted) { return; }
      if (document.hidden || display.expires <= Date.now()) { invalidate(); return; }
      expiry = window.setTimeout(invalidate, Math.min(2147483647, display.expires - Date.now()));
      check = window.setTimeout(confirm, 30000);
      setResult({ turn, display });
    }).catch(invalidate);
    return () => {
      controller.abort();
      window.clearTimeout(check);
      window.clearTimeout(expiry);
      channel?.close();
      window.cookieStore?.removeEventListener("change", cookies);
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("pagehide", invalidate);
    };
  }, [turn]);

  const original = (value: string) => <MarkdownLite text={value} briefing={briefing} />;
  const display = result?.turn === turn ? result.display : undefined;
  if (!display) {
    if (!preview && display === undefined) { return original(text); }
    return (
      <>
        <small role="status">{display === undefined ? "개인화 확인 중…" : "개인화를 확인하지 못해 원문을 표시합니다."}</small>
        {original(text)}
      </>
    );
  }
  return (
    <>
      <small>Drive 개인화 적용 · 화면에만 표시</small>
      <PersonalizedAnswer text={text} preferences={display.preferences} renderOriginal={original} />
    </>
  );
}
