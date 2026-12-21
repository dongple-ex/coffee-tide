"use client";

import { useEffect, useRef, useState } from "react";
import { BaristaAnswer } from "../../components/copilot/BaristaAnswer";
import { beginTurn, type Turn } from "./personalizationClient";
import styles from "../page.module.css";

const sample = "오늘 할 일은 두 가지예요.\n\n오전에는 자료를 검토해요.\n오후에는 회의 내용을 정리해요.";

export function BaristaPreview({ owner, revision }: { owner: string; revision: string }) {
  const [turn, setTurn] = useState<Turn | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const task = useRef<AbortController | null>(null);
  useEffect(() => () => task.current?.abort(), [owner, revision]);

  async function preview() {
    if (task.current || document.hidden) { return; }
    const controller = new AbortController();
    task.current = controller;
    setBusy(true);
    setFailed(false);
    setTurn(null);
    try {
      const current = await beginTurn(owner, AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]));
      if (current?.revision !== revision || document.hidden) { throw new Error("changed"); }
      setTurn(current);
    } catch {
      if (!controller.signal.aborted) { setFailed(true); }
    } finally {
      task.current = null;
      if (!controller.signal.aborted) { setBusy(false); }
    }
  }

  return (
    <div className={styles.prompt}>
      <div className={styles.actions}>
        <button type="button" onClick={() => void preview()} disabled={busy}>예시 답변 미리보기</button>
        <small>AI를 호출하지 않는 연습용 답변입니다.</small>
      </div>
      {failed && <p role="alert">동의와 연결 상태를 다시 확인해 주세요.</p>}
      {turn?.owner === owner && turn.revision === revision && <BaristaAnswer turn={turn} text={sample} preview />}
    </div>
  );
}
