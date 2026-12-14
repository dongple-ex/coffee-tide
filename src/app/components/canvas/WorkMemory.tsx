"use client";

import { useCallback, useState } from "react";
import { rawRange, textareaText } from "@/lib/canvas/workEditorText";
import { workList, workRequest, type RevisionRef, type WorkBinding, type WorkRun, type WorkSource, type WorkSourceText } from "@/lib/work/client";
import { draftKey, draftPath, type DraftScope } from "@/lib/work/draftClient";
import {
  directory, discardMemory, eligibleMemory, evidenceRefs, memories, saveMemory,
  type MemoryChoice, type WorkAgent, type WorkMemory,
} from "@/lib/work/memoryClient";
import { useWorkAccess } from "./WorkMemoryAccess";
import styles from "./WorkMemory.module.css";

const states = { confirmed: "확인됨", candidate: "확인 전 후보", stale: "재확인 필요", revoked: "권한 회수", expired: "만료", discarded: "폐기됨" };
const active = (row: WorkAgent) => row.status === "active" && row.bindingStatus === "active";
const expired = (row: WorkMemory) => ["revoked", "expired", "discarded"].includes(row.state);
const permitted = (agent: WorkBinding) => agent.permissions?.includes("use_memory");

function localDay(value: string) {
  if (!value) { return ""; }
  const date = new Date(value);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

export function WorkMemoryInput({ scope, agent, value, change, runs, disabled }: {
  scope: DraftScope; agent: WorkBinding; value: MemoryChoice; change: (next: MemoryChoice) => void;
  runs: WorkRun[]; disabled: boolean;
}) {
  const [opened, setOpened] = useState(false);
  const reviewer = agent.role === "reviewer";
  const threads = Array.from(new Map(runs.filter(run => run.status === "succeeded" && run.agentId === agent.agentId &&
    run.taskId === scope.taskId && run.boardItemId === scope.boardItemId).map(run => [run.threadId, run])).values());
  if (!permitted(agent)) { return <small>담당 설정에서 업무 기억 참고 권한을 배정할 수 있습니다.</small>; }
  return <section className={styles.stack}>
    <button type="button" aria-expanded={opened} disabled={disabled} onClick={() => setOpened(!opened)}>
      업무 기억 선택 · {value.refs.length}건</button>
    {opened && <>
      {reviewer ? <small>검토 담당에게 공유한 확정 결정만 참고합니다.</small> : <label>작성 갈래
        <select aria-label="작성 갈래" value={value.threadId ?? ""} disabled={disabled}
          onChange={e => change({ threadId: e.target.value || undefined, refs: [] })}>
          <option value="">새 갈래 · 이전 요약 제외</option>
          {threads.map(row => <option key={row.threadId} value={row.threadId}>
            {new Date(row.createdAt).toLocaleString("ko-KR")} · {row.threadId.slice(-6)}
          </option>)}
        </select>
      </label>}
      <MemoryOptions scope={scope} agent={agent} value={value} change={change} disabled={disabled} />
    </>}
  </section>;
}

function MemoryOptions({ scope, agent, value, change, disabled }: {
  scope: DraftScope; agent: WorkBinding; value: MemoryChoice; change: (next: MemoryChoice) => void; disabled: boolean;
}) {
  const { data, issue, busy, refresh } = useWorkAccess(JSON.stringify([draftKey(scope), agent.agentId, value.threadId]),
    signal => memories(scope, agent, signal, value.threadId));
  const choices = data?.filter(row => eligibleMemory(row, agent, value.threadId));
  const checked = (row: WorkMemory) => value.refs.some(ref => ref.id === row.memoryId && ref.revision === row.revision);
  const count = (kind: string) => choices?.filter(row => row.kind === kind && checked(row)).length ?? 0;
  const stale = choices && value.refs.length !== choices.filter(checked).length;
  return <div className={styles.card}>
    {busy && <small>참고 가능한 기억 확인 중…</small>}
    {issue && <p className={styles.alert} role="alert">{issue}</p>}
    {stale && <p className={styles.alert}>선택한 기억의 내용 또는 권한이 바뀌었습니다. 선택을 비우고 다시 확인해 주세요.</p>}
    {choices && !choices.length && <small>이 담당과 갈래에서 사용할 수 있는 기억이 없습니다.</small>}
    {choices?.map(row => <label key={row.memoryId} className={styles.check}>
      <input type="checkbox" checked={checked(row)} disabled={disabled || busy || Boolean(stale) ||
        (!checked(row) && count(row.kind) >= (row.kind === "decision" ? 10 : 1))}
        onChange={e => change({ ...value, refs: e.target.checked ?
          [...value.refs, { id: row.memoryId, revision: row.revision }] : value.refs.filter(ref => ref.id !== row.memoryId) })} />
      <span>{row.content}<small>{row.kind === "summary" ? "이 갈래의 요약" : row.decisionKey} · {row.revision}판</small></span>
    </label>)}
    <div className={styles.row}>
      <button type="button" disabled={busy || disabled} onClick={() => void refresh()}>다시 확인</button>
      {value.refs.length > 0 && <button type="button" disabled={disabled} onClick={() => change({ ...value, refs: [] })}>선택 비우기</button>}
    </div>
  </div>;
}

export function WorkMemoryPanel({ scope, writerId, runs }: {
  scope: DraftScope; writerId?: string; runs: WorkRun[];
}) {
  const [editing, setEditing] = useState<string>();
  const [thread, setThread] = useState("");
  const { data, busy, issue, notice, refresh, identify } = useWorkAccess(JSON.stringify([draftKey(scope), writerId, thread]), async signal => {
    const settings = await directory(scope, signal);
    const writer = settings.items.find(agent => agent.role === "writer" && agent.bindingRevision > 0 &&
      (!writerId || agent.agentId === writerId));
    if (!writer) { throw new Error("먼저 새 초안 요청을 열어 작성 담당을 배정하세요."); }
    const rows = await memories(scope, writer, signal, thread || undefined);
    return { writer, rows, enabled: settings.memoryEnabled, reviewers: settings.items.filter(agent => agent.role === "reviewer" && active(agent) && permitted(agent)) };
  });
  const selected = data?.rows.find(row => row.memoryId === editing);
  const threads = Array.from(new Set(runs.filter(row => row.agentId === data?.writer.agentId && row.status === "succeeded").map(row => row.threadId)));
  return <section className={styles.stack} aria-label="업무 기억">
    <div className={styles.row}>
      <strong>이 업무에서만 기억</strong>
      <button type="button" disabled={busy} onClick={() => { setEditing(undefined); void refresh(); }}>새로고침</button>
    </div>
    {busy && <small role="status">기억과 원본 확인 중…</small>}
    {issue && <p role="alert" className={styles.alert}>{issue}</p>}
    {notice && <p role="status">{notice}</p>}
    {data && ((selected || editing === "") && data.enabled ?
      <MemoryEditor key={editing + ":" + selected?.revision} scope={scope} row={selected} writer={data.writer}
        reviewers={data.reviewers} rows={data.rows} busy={busy} cancel={() => setEditing(undefined)}
        submit={body => void refresh(async signal => {
          await saveMemory(scope, data.writer.agentId, selected?.revision ?? 0, body, signal, identify, selected?.memoryId);
          signal.throwIfAborted();
          setEditing(undefined);
          return "결정을 확인해 저장했습니다. 다음 요청에서 사용할 기억을 직접 선택하세요.";
        })} /> : <>
      {data.enabled ? <>
        <small>확정한 결정만 요청에 넣을 수 있습니다. 공유와 모델 전송은 각각 동의해야 합니다.</small>
        <button type="button" className={styles.primary} disabled={busy || !active(data.writer)}
          onClick={() => setEditing("")}>업무 기억 추가</button>
      </> : <small>기억 기능이 중지되었습니다. 기존 기억은 조회하거나 폐기할 수 있습니다.</small>}
      {threads.length > 0 && <label>갈래별 요약
        <select value={thread} disabled={busy} onChange={e => setThread(e.target.value)}>
          <option value="">업무 결정</option>
          {threads.map(id => <option key={id} value={id}>갈래 · {id.slice(-8)}</option>)}
        </select>
      </label>}
      {!data.rows.length && <small>저장한 업무 기억이 없습니다.</small>}
      {data.rows.map(row => <article className={styles.card} key={row.memoryId}>
        <strong>{states[row.state]} · {row.kind === "summary" ? "임시 요약" : row.decisionKey || "결정"} · {row.revision}판</strong>
        {!expired(row) && row.content && <p className={styles.body}>{row.content}</p>}
        {row.state === "stale" && <small>근거가 달라져 사용을 중지했습니다. 공유와 사용 동의를 새로 확인하세요.</small>}
        {row.sourceRefs.map(ref => <small key={ref.id}>자료 {ref.id} · {ref.revision}판
          {ref.currentRevision && ref.currentRevision !== ref.revision ? ` → 현재 ${ref.currentRevision}판` : ""}</small>)}
        {row.state === "confirmed" && <small>{row.allowModelUse ? "모델 참고 동의" : "모델 전송 제외"} ·
          {row.sharedWithAgentIds.length ? ` 공유 대상 ${row.sharedWithAgentIds.length}명` : " 비공개"}</small>}
        {row.expiresAt && <small>기한 · {new Date(row.expiresAt).toLocaleString("ko-KR")}</small>}
        {!expired(row) && row.agentId === data.writer.agentId && <>
          {data.enabled && row.kind === "decision" && <button type="button" disabled={busy}
            onClick={() => setEditing(row.memoryId)}>{row.state === "candidate" ? "원문 검토 및 확인" :
              row.state === "stale" ? "최신 근거 재확인" : "수정 및 공유"}</button>}
          <details><summary>폐기</summary>
            <small>본문과 공유 설정을 폐기합니다. 같은 기억을 복구할 수 없습니다.</small>
            <button type="button" disabled={busy} onClick={() => void refresh(async signal => {
              await discardMemory(scope, row, signal, identify);
              signal.throwIfAborted();
              return "업무 기억을 폐기했습니다.";
            })}>기억 폐기 확정</button>
          </details>
        </>}
      </article>)}
    </>)}
  </section>;
}

function MemoryEditor({ scope, writer, row, reviewers, rows, busy, submit, cancel }: {
  scope: DraftScope; writer: WorkAgent; row?: WorkMemory; reviewers: WorkAgent[]; rows: WorkMemory[]; busy: boolean;
  submit: (body: object) => void; cancel: () => void;
}) {
  const [content, setContent] = useState(row?.content ?? "");
  const [key, setKey] = useState(row?.decisionKey ?? "");
  const [share, setShare] = useState<string[]>([]);
  const [allow, setAllow] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [date, setDate] = useState(row?.state === "candidate" ? "" : row?.expiresAt ?? "");
  const [added, setAdded] = useState<RevisionRef[]>([]);
  function choose(refs: RevisionRef[]) {
    setAdded(refs); setShare([]); setAllow(false); setConfirmed(false);
  }
  const stale = row?.state === "stale";
  const action = stale ? "reconfirm" : row?.state === "confirmed" ? "revise" : "confirm";
  const { data, issue, refresh } = useWorkAccess(JSON.stringify([row?.memoryId, added]), async signal => {
    let original = "";
    if (row?.sourceRunId && !stale && row.state === "candidate") {
      const run = await workRequest<WorkRun>(scope.owner, draftPath(row.sourceRunId), { signal });
      if (run.taskId !== scope.taskId || run.boardItemId !== scope.boardItemId || run.agentId !== writer.agentId ||
        run.runId !== row.sourceRunId || run.output?.revision !== row.sourceOutputRevision || !run.output?.body) {
        throw new Error("원래 결과를 열 수 없습니다. 최신 근거를 확인해 주세요.");
      }
      original = run.output.body;
    }
    const refs: RevisionRef[] = [];
    const links: WorkSourceText[] = [];
    const selected = [...row?.sourceRefs ?? [], ...added];
    const options = !row && writer.sourceIds.length ? (await workList<WorkSource>(scope.owner, "/api/work-sources", {
      taskId: scope.taskId, boardItemId: scope.boardItemId, agentId: writer.agentId,
    }, signal)).filter(source => source.allowed && source.assigned && writer.sourceIds.includes(source.id) &&
      !selected.some(ref => ref.id === source.id)) : [];
    for (const ref of selected) {
      const query = new URLSearchParams({ taskId: scope.taskId, boardItemId: scope.boardItemId, agentId: writer.agentId, sourceId: ref.id });
      const source = await workRequest<WorkSourceText>(scope.owner, "/api/work-sources?" + query, { signal });
      if (source.id !== ref.id || (!stale && source.revision !== ref.revision)) {
        throw new Error("원본이 바뀌었습니다. 기억 목록을 새로고침해 주세요.");
      }
      refs.push({ id: source.id, revision: source.revision }); links.push(source);
    }
    return { original, refs, links, options };
  });
  const conflict = rows.find(other => other.memoryId !== row?.memoryId && other.state === "confirmed" && other.decisionKey === key.trim());
  const valid = data && !busy && confirmed && !conflict && key.trim() && content.trim() && Array.from(content).length <= 2000;
  return <section className={styles.card}>
    <strong>{row ? states[row.state] : "직접 등록"} · 결정 확인</strong>
    {issue && <><p role="alert" className={styles.alert}>{issue}</p><button type="button" onClick={() => void refresh()}>근거 다시 확인</button></>}
    {!row && data && <>
      <label>결정 근거 원본 · 선택 사항
        <select aria-label="결정 근거 원본" value="" disabled={busy || added.length >= 9 || !data.options.length}
          onChange={event => {
            const source = data.options.find(item => item.id === event.target.value);
            if (source) { choose([...added, { id: source.id, revision: source.revision }]); }
          }}>
          <option value="">{data.options.length ? "배정된 원본 선택" : "추가로 선택할 수 있는 원본이 없습니다"}</option>
          {data.options.map(source => <option key={source.id} value={source.id}>{source.title} · {source.revision}판</option>)}
        </select>
      </label>
      {!added.length && <small>원본을 선택하지 않으면 직접 입력한 문구를 근거로 저장합니다.</small>}
    </>}
    {issue && added.length > 0 && <button type="button" onClick={() => choose([])}>추가한 근거 비우기</button>}
    {data?.original && <><strong>원래 작성 결과</strong><div className={styles.body}>{data.original}</div></>}
    {data?.links.map(link => <div key={link.id}>
      <strong>{link.title} · {link.revision}판</strong>
      <div className={styles.body}>{link.content}</div>
      {added.some(item => item.id === link.id) && <button type="button" disabled={busy}
        onClick={() => choose(added.filter(item => item.id !== link.id))}>근거에서 제외</button>}
    </div>)}
    {data && <>
      <label>결정 기준 키<input aria-label="결정 기준 키" placeholder="예: delivery-date" value={key} disabled={busy}
        onChange={e => { setKey(e.target.value); setConfirmed(false); }} /></label>
      {conflict && <p role="alert" className={styles.alert}>같은 키의 결정이 있습니다. 기존 결정을 수정하거나 다른 키를 입력하세요. 기존 문구 · {conflict.content}</p>}
      <label>기억할 내용<textarea value={content} rows={4} aria-label="기억할 내용" disabled={busy}
        onChange={e => { setContent(e.target.value); setConfirmed(false); }} /></label>
      <small>{Array.from(content).length.toLocaleString()} / 2,000자</small>
      {row?.kind === "decision" && row.state === "confirmed" && <small>이전 공유와 모델 동의는 자동으로 유지되지 않습니다.</small>}
      <label>사용 기한 · 선택 사항<input type="date" value={localDay(date)} disabled={busy}
        onChange={e => { setDate(e.target.value ? new Date(e.target.value + "T23:59:59").toISOString() : ""); setConfirmed(false); }} /></label>
      <strong>같은 업무에서 공유할 검토 담당</strong>
      {!reviewers.length && <small>배정된 검토 담당이 없습니다.</small>}
      {reviewers.map(agent => <label className={styles.check} key={agent.agentId}>
        <input type="checkbox" checked={share.includes(agent.agentId)}
          disabled={busy || data.refs.some(item => !agent.sourceIds.includes(item.id))}
          onChange={e => {
            setShare(e.target.checked ? [...share, agent.agentId] : share.filter(id => id !== agent.agentId)); setConfirmed(false);
          }} />{agent.name}에게 공유{data.refs.some(item => !agent.sourceIds.includes(item.id)) && " · 근거 자료 배정 필요"}</label>)}
      <label className={styles.check}>
        <input type="checkbox" checked={allow} disabled={busy} onChange={e => { setAllow(e.target.checked); setConfirmed(false); }} />
        요청에 직접 선택한 경우 모델 전송 동의</label>
      <label className={styles.check}>
        <input type="checkbox" checked={confirmed} disabled={busy} onChange={e => setConfirmed(e.target.checked)} />
        {stale ? "최신 근거와 결정을 다시 확인했습니다" : "결정 내용과 공유 범위를 확인했습니다"}</label>
    </>}
    <div className={styles.row}>
      <button type="button" disabled={busy} onClick={cancel}>취소</button>
      <button type="button" disabled={!valid} className={styles.primary} onClick={() => {
        if (valid && data) {
          submit({ action, decisionKey: key.trim(), content: content.trim(), sourceRefs: data.refs,
            sharedWithAgentIds: share, allowModelUse: allow, confirmed: true, ...(date ? { expiresAt: new Date(date).toISOString() } : {}) });
        }
      }}>{stale ? "재확인 저장" : "결정 확정"}</button>
    </div>
  </section>;
}

export function WorkMemoryCandidate({ scope, run }: { scope: DraftScope; run: WorkRun }) {
  const [action, setAction] = useState<"propose" | "summary">();
  const [chosen, setChosen] = useState("");
  const [consent, setConsent] = useState(false);
  const { busy, notice, issue, refresh, identify } = useWorkAccess(run.runId, async () => true);
  const output = run.output;
  const body = output?.body;
  const observe = useCallback((node: HTMLTextAreaElement | null) => {
    if (!node || !body) { return; }
    const select = () => {
      const range = rawRange(body, { start: node.selectionStart, end: node.selectionEnd });
      setChosen(body.slice(range.start, range.end)); setConsent(false);
    };
    node.addEventListener("select", select);
    node.addEventListener("selectionchange", select);
    return () => { node.removeEventListener("select", select); node.removeEventListener("selectionchange", select); };
  }, [body]);
  if (!output?.body || run.status !== "succeeded" || run.operation === "review") { return null; }
  const valid = chosen.trim() && output.body.includes(chosen) && Array.from(chosen).length <= 2000 && (action !== "summary" || consent);
  return <div className={styles.stack}>
    {!action ? <div className={styles.row}>
      <button type="button" disabled={busy} onClick={() => setAction("propose")}>기억 후보 보관</button>
      <button type="button" disabled={busy} onClick={() => setAction("summary")}>갈래 요약 보관</button>
    </div> : <div className={styles.card}>
      <small>원래 결과에서 연속된 문구를 선택하세요. {action === "propose" ? "후보는 확정 전까지 전송하지 않습니다." : "요약은 이 갈래에서만 참고합니다."}</small>
      <textarea aria-label="보관할 결과 원문" rows={4} readOnly value={textareaText(output.body)} ref={observe} />
      <button type="button" disabled={busy || Array.from(output.body).length > 2000}
        onClick={() => { setChosen(output.body!); setConsent(false); }}>전체 문구 선택</button>
      <div className={styles.body}>{chosen || "선택한 문구가 없습니다."}</div>
      {action === "summary" && <label className={styles.check}>
        <input type="checkbox" checked={consent} onChange={e => setConsent(e.target.checked)} />갈래 요약 확인 및 모델 전송 동의</label>}
      <div className={styles.row}>
        <button type="button" disabled={busy} onClick={() => { setChosen(""); setAction(undefined); setConsent(false); }}>취소</button>
        <button type="button" className={styles.primary} disabled={busy || !valid} onClick={() => void refresh(async signal => {
          const change = action === "propose" ? { sourceRefs: evidenceRefs(run) } :
            { threadId: run.threadId, allowModelUse: true, confirmed: true };
          await saveMemory(scope, run.agentId, 0, { action, content: chosen, sourceRunId: run.runId,
            sourceOutputRevision: output.revision, ...change }, signal, identify);
          signal.throwIfAborted();
          setChosen(""); setAction(undefined); setConsent(false);
          return action === "propose" ? "후보를 보관했습니다. 업무 기억에서 원문을 검토한 뒤 확인하세요." : "이 갈래에 요약을 보관했습니다.";
        })}>{action === "propose" ? "후보 저장" : "요약 저장"}</button>
      </div>
    </div>}
    {issue && <p role="alert" className={styles.alert}>{issue}</p>}
    {notice && <p role="status">{notice}</p>}
  </div>;
}
