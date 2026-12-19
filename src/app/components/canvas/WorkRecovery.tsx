"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { loadManualState } from "@/app/hooks/useManualItems";
import { workEntry, type WorkEntry } from "@/app/hooks/useWorkEditorSession";
import { readBoard } from "@/lib/canvas/workCanvas";
import { listWorkArchives, listWorkDrafts, type WorkDraft, type WorkArchive } from "@/lib/canvas/workDrafts";
import { importGuestBoard } from "@/lib/canvas/guestBoardImport";
import type { WorkspaceItem } from "@/lib/data/contracts";
import type { UnifiedData } from "@/lib/types/unified";
import styles from "./WorkCanvasView.module.css";

export function WorkRecovery({ parent, ownerScope, enabled, onOpen }: {
  parent: WorkspaceItem; ownerScope: string; enabled: boolean; onOpen: (entry: WorkEntry) => void;
}) {
  const [rows, setRows] = useState<(WorkDraft | WorkArchive)[]>();
  const [error, setError] = useState("");
  const board = readBoard(parent);
  const taskId = board?.taskId;
  useEffect(() => {
    let active = true;
    const filter = { ownerScope, taskId, boardItemId: parent.id };
    void Promise.all([listWorkDrafts(filter), listWorkArchives(filter)]).then(([drafts, archives]) => {
      if (active) { setRows([...drafts, ...archives]); }
    }).catch(error => { if (active) { setError(error.message); } });
    return () => { active = false; };
  }, [ownerScope, taskId, parent.id]);
  return <div className={styles.recovery}>
    <strong>이 기기의 복구 초안과 보관본</strong>
    {error && <p role="alert">{error}</p>}
    {rows?.length === 0 && <p>이 캔버스에 저장된 초안과 보관본이 없습니다.</p>}
    {rows?.map(row => {
      const draft = "writerId" in row ? row : undefined;
      const time = "savedAt" in row ? row.savedAt : row.archivedAt;
      const card = board?.cards.find(card => card.id === row.cardId && card.document?.id === row.documentId);
      return <details key={JSON.stringify([row.documentId, time, draft?.writerId])}>
        <summary>{draft ? "초안" : "보관본"} · {row.document.title} · {new Date(time).toLocaleString("ko-KR")}</summary>
        <pre>{row.document.content}</pre>
        {card && <button type="button" onClick={() => onOpen(workEntry(ownerScope, parent, card))}>원래 카드 열기</button>}
        {enabled && <button type="button" onClick={() => {
          const next = workEntry(ownerScope, parent, undefined, row.document);
          if (draft?.isNew && !card && !board?.cards.some(item => item.id === draft.cardId || item.document?.id === draft.documentId)) {
            next.target.cardId = draft.cardId;
            next.target.documentId = draft.documentId;
            next.document = draft.document;
            next.recovery = draft;
          }
          onOpen(next);
        }}>{draft?.isNew && !card ? "새 문서 이어 쓰기" : "사본으로 복구"}</button>}
      </details>;
    })}
  </div>;
}

export function GuestBoardPicker({ ownerScope, task, items, onCommit }: {
  ownerScope: string; task: UnifiedData; items: UnifiedData[]; onCommit: (item: WorkspaceItem) => void;
}) {
  const [boards, setBoards] = useState<UnifiedData[]>();
  const [message, setMessage] = useState("");
  const [copying, setCopying] = useState(false);
  const active = useRef(false);
  const inFlight = useRef(false);
  useLayoutEffect(() => { active.current = true; return () => { active.current = false; }; }, []);
  if (!boards) {
    return <><button type="button" onClick={() => {
      const guest = loadManualState("guest");
      if (guest.error) { setMessage(guest.error); return; }
      setBoards(guest.items.filter(row => readBoard(row)));
    }}>이 기기의 게스트 캔버스 가져오기</button>{message && <p role="alert">{message}</p>}</>;
  }
  return <form className={styles.recovery} onSubmit={async event => {
    event.preventDefault();
    if (inFlight.current) { return; }
    const guestBoardItemId = String(new FormData(event.currentTarget).get("board") ?? "");
    if (!guestBoardItemId || !window.confirm("선택한 게스트 캔버스를 이 계정의 ‘" + task.title + "’ 업무에 복사할까요? 원본은 유지됩니다.")) { return; }
    inFlight.current = true;
    setCopying(true);
    try {
      await importGuestBoard({ ownerScope, guestBoardItemId, targetTask: task, items, confirmed: true, commit: item => {
        if (!active.current) { throw new Error("가져올 계정 또는 업무가 변경되었습니다."); }
        onCommit(item);
      } });
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "캔버스를 가져오지 못했습니다.");
    } finally { inFlight.current = false; setCopying(false); }
  }}>
    {boards.length ? <>
      <label>게스트 캔버스<select aria-label="가져올 게스트 캔버스" name="board" required defaultValue="">
        <option value="">원본 선택</option>
        {boards.map(row => <option value={row.id} key={row.id}>{row.title} · {row.id.slice(-8)}</option>)}
      </select></label>
      <p>이 계정의 ‘{task.title}’ 업무에 복사합니다. 기기 파일은 서버로 보내지 않습니다.</p>
      <button type="submit" disabled={copying}>사본 가져오기</button>
    </> : <p>이 기기에 게스트 캔버스가 없습니다.</p>}
    {message && <p role="alert">{message}</p>}
  </form>;
}
