"use client";

import { useEffect, useState } from "react";
import { flushSync } from "react-dom";
import type { Display, Turn } from "../../drive-memo/memory/personalizationClient";
import { watchBaristaDisplay } from "../../drive-memo/memory/watchBaristaDisplay";
import MarkdownLite from "../markdownLite";
import { PersonalizedAnswer } from "./PersonalizedAnswer";

type Props = { turn: Turn; text: string; briefing?: boolean; preview?: boolean };

export function BaristaAnswer({ turn, text, briefing = false, preview = false }: Props) {
  const [result, setResult] = useState<{ turn: Turn; display: Display | null }>();

  useEffect(() => watchBaristaDisplay(turn, display => {
    if (display) {
      setResult({ turn, display });
    } else {
      flushSync(() => setResult(display === null ? { turn, display } : undefined));
    }
  }), [turn]);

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
