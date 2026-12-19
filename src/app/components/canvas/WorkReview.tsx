"use client";

import { useState } from "react";
import {
  byteLength, readPanelDraft, savePanelDraft, workHash, workRequest, WorkRequestError,
  type PanelDraft, type WorkExcerpt, type WorkRun,
} from "@/lib/work/client";
import type { DraftScope } from "@/lib/work/draftClient";
import { directory, noMemory, type MemoryChoice, type WorkAgent } from "@/lib/work/memoryClient";
import { reviewers, reviewKey, reviewList, reviewRequest } from "@/lib/work/reviewClient";
import { DraftSources } from "./WorkDraftComposerSources";
import { WorkMemoryInput } from "./WorkMemory";
import { useWorkAccess } from "./WorkMemoryAccess";
import styles from "./WorkMemory.module.css";

type Operation = (signal: AbortSignal) => Promise<void>;
interface Props {
  scope: DraftScope;
  version: number;
  parent: WorkRun;
  busy: boolean;
  perform: (operation: Operation, mode?: "view" | "submit") => Promise<void>;
  accepted: Operation;
}

export function WorkReview(props: Props) {
  const [opened, setOpened] = useState(false);
  if (props.parent.delivery?.summary) {
    return <p>비공개 요약을 사용한 초안입니다. 다른 담당에게 검토를 요청하려면 요약 없이 새 초안을 작성해 주세요.</p>;
  }
  return <section className={styles.stack} aria-label="초안 검토">
    <button type="button" disabled={props.busy} aria-expanded={opened}
      onClick={() => setOpened(!opened)}>{opened ? "검토 요청 닫기" : "검토 의견 요청"}</button>
    {opened && <ReviewForm {...props} />}
  </section>;
}

function ReviewForm(props: Props) {
  const { scope, parent } = props;
  const [id, setId] = useState("");
  const key = reviewKey(scope, parent);
  const { data, busy, issue, refresh } = useWorkAccess(key, async signal => {
    const settings = await directory(scope, signal);
    return settings.memoryEnabled ? reviewers(settings.items).filter(row => row.agentId !== parent.agentId) : [];
  });
  const selected = data?.find(row => row.agentId === id);
  return <section className={styles.card}>
    <strong>작성 결과 {parent.output?.revision}판 검토</strong>
    <small>대상 실행 · {parent.runId}</small>
    <small>작성 이후 문서에서 수정한 내용은 포함하지 않습니다. 검토는 의견만 남기며 문서와 카드를 변경하지 않습니다.</small>
    {busy && <small>검토 담당 확인 중…</small>}
    {issue && <><p role="alert" className={styles.alert}>{issue}</p>
      <button type="button" onClick={() => void refresh()}>배정 다시 확인</button></>}
    {data && (data.length ? <label>검토 담당
      <select aria-label="검토 담당" value={id} disabled={props.busy} onChange={e => setId(e.target.value)}>
        <option value="">별도 배정된 검토 담당 선택</option>
        {data.map(row => <option key={row.agentId} value={row.agentId}>{row.name} · Kanana</option>)}
      </select></label> : <small>담당 설정에서 이 업무에 검토 담당과 검토 권한을 배정하세요.</small>)}
    {selected && (selected.available ? <ReviewRequest key={selected.agentId} {...props} agent={selected} /> :
      <small>{selected.reason ?? "검토 담당의 서버 연결을 확인해 주세요."}</small>)}
  </section>;
}

function ReviewRequest({ scope, parent, version, busy, perform, accepted, agent }: Props & { agent: WorkAgent }) {
  const key = reviewKey(scope, parent) + ":" + encodeURIComponent(agent.agentId);
  const [initial] = useState(() => {
    try { return { draft: readPanelDraft(key), failed: false }; }
    catch { return { draft: { prompt: "" }, failed: true }; }
  });
  const [storageIssue, setStorageIssue] = useState(initial.failed);
  const [draft, setDraft] = useState<PanelDraft>(initial.draft);
  const [editing, setEditing] = useState(false);
  const [excerpts, setExcerpts] = useState<WorkExcerpt[]>([]);
  const [memory, setMemory] = useState<MemoryChoice>(noMemory);
  const [approved, setApproved] = useState<number>();
  const bytes = byteLength(draft.prompt);
  const valid = !busy && !editing && draft.prompt.trim() && bytes <= 2000 && version > 0;
  const pending = draft.pending;

  function save(next: PanelDraft) {
    setDraft(next);
    try { savePanelDraft(key, next); setStorageIssue(false); }
    catch { setStorageIssue(true); }
  }

  async function reconcile(signal: AbortSignal) {
    if (!pending) { return false; }
    const rows = await reviewList(scope, signal);
    if (!rows.some(row => row.requestId === pending.requestId && row.agentId === agent.agentId &&
      row.threadId === pending.threadId && (row.parentRunId === undefined || row.parentRunId === parent.runId) &&
      (row.parentOutputRevision === undefined || row.parentOutputRevision === parent.output?.revision))) { return false; }
    const same = await workHash(draft.prompt) === pending.promptHash;
    signal.throwIfAborted();
    save({ prompt: same ? "" : draft.prompt });
    await accepted(signal);
    return true;
  }

  async function submit(signal: AbortSignal) {
    if (!valid || approved !== version || await reconcile(signal)) { return; }
    setApproved(undefined);
    try {
      const request = await reviewRequest(scope, version, parent, agent, excerpts, memory, draft, signal);
      save({ ...draft, pending: request.identity });
      const grant = await workRequest<{ inputGrantId: string; scope: string }>(scope.owner, "/api/work-input-grants",
        { method: "POST", signal, body: request.grant });
      signal.throwIfAborted();
      if (!grant.inputGrantId || grant.scope !== "review") { throw new Error("검토 요청의 새 전송 승인을 확인해 주세요."); }
      const result = await workRequest<{ runId: string }>(scope.owner, "/api/work-runs",
        { method: "POST", signal, body: request.submit(grant.inputGrantId) });
      signal.throwIfAborted();
      if (!result.runId) { throw new Error("검토 요청의 접수 상태를 확인해 주세요."); }
      save({ prompt: "" });
    } catch (error) {
      if (!signal.aborted && error instanceof WorkRequestError && !error.retryable) { save({ prompt: draft.prompt }); }
      throw error;
    }
    await accepted(signal);
  }

  return <>
    <label>검토 요청문<textarea rows={3} aria-label="검토 요청문" value={draft.prompt} disabled={busy}
      placeholder="근거를 확인할 항목을 입력하세요." onChange={e => { save({ ...draft, prompt: e.target.value }); setApproved(undefined); }} /></label>
    <small>{bytes.toLocaleString()} / 2,000바이트</small>
    {storageIssue && <p role="alert">검토 요청문을 보관할 수 없습니다. 창을 닫기 전에 복사하세요.</p>}
    {pending && <button type="button" disabled={busy} onClick={() => void perform(async signal => {
      if (!await reconcile(signal)) { throw new Error("접수 내역이 없습니다. 전송 범위를 다시 확인하세요."); }
    })}>이전 검토 접수 상태 확인</button>}
    <DraftSources scope={scope} agent={agent} busy={busy} perform={perform} excerpts={excerpts} editing={editing}
      edit={value => { setEditing(value); setApproved(undefined); }} change={value => { setExcerpts(value); setApproved(undefined); }} />
    <WorkMemoryInput scope={scope} agent={agent} runs={[]} disabled={busy}
      value={memory} change={value => { setMemory(value); setApproved(undefined); }} />
    <small>Kanana에 요청문과 작성 결과 {parent.output?.revision}판, 검토 발췌 {excerpts.length}건, 공유 결정 {memory.refs.length}건을 보냅니다.</small>
    <label className={styles.check}>
      <input type="checkbox" checked={approved === version} disabled={!valid}
        onChange={event => setApproved(event.target.checked ? version : undefined)} />
      이 검토에만 전송 승인</label>
    <button type="button" disabled={!valid || approved !== version} className={styles.primary}
      onClick={() => void perform(submit, "submit")}>검토 요청 보내기</button>
  </>;
}

export function WorkReviewResult({ run }: { run: WorkRun }) {
  const output = run.output;
  if (output?.kind !== "review") { return null; }
  return <section className={styles.stack} aria-label="검토 의견">
    <strong>검토 의견 · 읽기 전용</strong>
    <small>검토 대상 · {run.parentRunId} · {run.parentOutputRevision}판</small>
    {output.sameModel && <small>작성과 검토에 같은 모델을 사용했습니다.</small>}
    {output.insufficient_evidence && <p className={styles.alert}>근거가 부족합니다. 원본을 직접 확인하세요.</p>}
    {output.body ? <div className={styles.stack} data-draft-body="">
      {output.findings?.length ? output.findings.map((finding, index) => <article key={index} className={styles.card}>
        <p>{finding.text}</p>
        <small>인용 근거 · {finding.evidenceIds.join(", ") || "없음"}</small>
      </article>) : <p>{output.body}</p>}
    </div> : <p>결과의 기한 또는 자료 권한을 확인해 주세요.</p>}
  </section>;
}
