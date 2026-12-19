"use client";

import { useCallback, useState } from "react";
import { rawRange, safeRange, textareaText, type WorkRange } from "@/lib/canvas/workEditorText";
import {
  byteLength, workHash, workList, workRequest, type WorkBinding, type WorkExcerpt, type WorkSource, type WorkSourceText,
} from "@/lib/work/client";
import type { DraftScope } from "@/lib/work/draftClient";
import { UiIcon } from "../UiIcon";
import styles from "./WorkDraftComposer.module.css";

type Operation = (signal: AbortSignal) => Promise<void>;

export function DraftSources({ scope, agent, excerpts, busy, perform, editing, edit, change, assigned }: {
  scope: DraftScope; agent: WorkBinding; excerpts: WorkExcerpt[]; busy: boolean;
  perform: (operation: Operation) => Promise<void>; editing: boolean; edit: (value: boolean) => void;
  change: (value: WorkExcerpt[]) => void; assigned?: (value: WorkBinding) => void;
}) {
  const { owner, taskId, boardItemId } = scope;
  const [sources, setSources] = useState<WorkSource[]>([]);
  const [ids, setIds] = useState<string[]>();
  const [source, setSource] = useState<WorkSourceText>();
  const [range, setRange] = useState<WorkRange>();
  const { agentId, sourceIds } = agent;
  const limit = agent.memoryEnabled || agent.role === "reviewer" ? 8 : 5;
  const options = [...sources, ...sourceIds.filter(id => !sources.some(row => row.id === id)).map(id => ({
    id, title: "연결 해제된 자료", revision: 0, allowed: false, reason: "배정에서 해제해 주세요.",
  }))];
  const changed = ids && (ids.length !== sourceIds.length || ids.some(id => !sourceIds.includes(id)));
  const eligible = sources.filter(row => row.allowed && row.assigned && sourceIds.includes(row.id) &&
    !excerpts.some(excerpt => excerpt.id === row.id));

  async function load(signal: AbortSignal) {
    const rows = await workList<WorkSource>(owner, "/api/work-sources", { taskId, boardItemId, agentId }, signal);
    signal.throwIfAborted();
    setSources(rows); setIds(undefined); setSource(undefined); setRange(undefined); edit(true);
  }

  async function assign(signal: AbortSignal) {
    if (!assigned || !ids || !changed) { return; }
    const binding = await workRequest<WorkBinding>(owner,
      `/api/work-agents/${encodeURIComponent(agentId)}/bindings/${encodeURIComponent(taskId)}`, {
        method: "PUT", body: { boardItemId, role: "writer", sourceIds: ids, expectedRevision: agent.bindingRevision }, signal,
      });
    signal.throwIfAborted();
    assigned(binding);
    await load(signal);
  }

  function choose(id: string) {
    setSource(undefined); setRange(undefined);
    const selected = eligible.find(row => row.id === id);
    if (!selected) { return; }
    void perform(async signal => {
      const query = new URLSearchParams({ taskId, boardItemId, agentId, sourceId: id });
      const data = await workRequest<WorkSourceText>(owner, `/api/work-sources?${query}`, { signal });
      signal.throwIfAborted();
      if (data.id !== id || data.revision !== selected.revision) { throw new Error("자료가 변경되었습니다. 다시 선택해 주세요."); }
      setSource(data);
    });
  }

  const observeRange = useCallback((node: HTMLTextAreaElement | null) => {
    if (!node || !source) { return; }
    const select = () => setRange(rawRange(source.content, { start: node.selectionStart, end: node.selectionEnd }));
    node.addEventListener("select", select);
    node.addEventListener("selectionchange", select);
    return () => { node.removeEventListener("select", select); node.removeEventListener("selectionchange", select); };
  }, [source]);
  const selection = source && range && safeRange(source.content, range) ? source.content.slice(range.start, range.end) : "";
  const bytes = byteLength(selection);

  async function preview(signal: AbortSignal) {
    if (!source || !range || !selection.trim() || bytes > 3000 || excerpts.length >= limit) { return; }
    const { id, revision, title } = source;
    const data = await workRequest<{ preview: string; excerptHash: string; excerptId: string }>(owner,
      "/api/work-excerpts/preview", {
        method: "POST", body: { taskId, boardItemId, agentId, sourceId: id, sourceRevision: revision, ...range }, signal,
      });
    signal.throwIfAborted();
    if (selection !== data.preview || await workHash(selection) !== data.excerptHash) { throw new Error("자료의 원문을 다시 확인해 주세요."); }
    signal.throwIfAborted();
    change([...excerpts, { id, revision, title, ...range, preview: data.preview, excerptId: data.excerptId }]);
    setSource(undefined); setRange(undefined); edit(false);
  }

  return <>
    <div className={styles.line}><strong>참고 발췌 · {excerpts.length}/{limit}</strong>
      <button type="button" disabled={busy || excerpts.length >= limit} aria-expanded={editing}
        onClick={() => {
          if (editing) { setSource(undefined); setIds(undefined); edit(false); }
          else { void perform(load); }
        }}><UiIcon name="paperclip" size={15} />{editing ? "자료 선택 닫기" : "자료 선택"}</button></div>
    {excerpts.map(item => <div className={styles.card} key={item.id}>
      <div className={styles.line}><small>{item.title} · {item.revision}판</small>
        <button type="button" aria-label={item.title + " 발췌 제외"} disabled={busy}
          onClick={() => change(excerpts.filter(row => row.id !== item.id))}><UiIcon name="close" size={14} /></button></div>
      <div className={styles.body}>{item.preview}</div>
    </div>)}
    {editing && <div className={styles.card}>
      <div className={styles.line}><strong>배정 자료 · {sourceIds.length}</strong>
        {assigned && <button type="button" disabled={busy} onClick={() => setIds(ids ? undefined : [...sourceIds])}>자료 배정</button>}</div>
      {ids ? <>
        <small>배정을 바꾸면 진행 중인 작업이 중단될 수 있습니다. 자료는 최대 20개까지 배정할 수 있습니다.</small>
        {!options.length && <small>업무 보드의 참고 자료 메뉴에서 서버 자료를 먼저 연결하세요.</small>}
        {options.map(row => <label className={styles.check} key={row.id}>
          <input type="checkbox" checked={ids.includes(row.id)}
            disabled={busy || (!ids.includes(row.id) && (!row.allowed || ids.length >= 20))}
            onChange={event => setIds(event.target.checked ? [...ids, row.id] : ids.filter(id => id !== row.id))} />
          <span>{row.title} · {row.reason ?? row.revision + "판"}</span>
        </label>)}
        <button type="button" disabled={busy || !changed} onClick={() => void perform(assign)}>배정 저장</button>
      </> : eligible.length ? <>
        <select aria-label="참고 발췌" value={source?.id ?? ""} disabled={busy} onChange={event => choose(event.target.value)}>
          <option value="">참고할 자료 선택</option>
          {eligible.map(row => <option key={row.id} value={row.id}>{row.title} · {row.revision}판</option>)}
        </select>
        {source && <>
          <small>참고할 구간만 선택해 주세요.</small>
          <textarea aria-label="참고 자료 원문" rows={4} readOnly disabled={busy} value={textareaText(source.content)} ref={observeRange} />
          <small>{bytes.toLocaleString()} / 3,000바이트</small>
          <button type="button" disabled={busy || !selection.trim() || bytes > 3000} onClick={() => void perform(preview)}>발췌 미리보기</button>
        </>}
      </> : <small>{assigned ? "새 자료를 배정하거나 선택 창을 닫고 요청문만 사용할 수 있습니다." : "담당 설정에서 검토 담당에게 별도로 자료를 배정하세요."}</small>}
    </div>}
  </>;
}
