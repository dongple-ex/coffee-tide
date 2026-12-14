"use client";

import { useState } from "react";
import { draftKey, type DraftScope } from "@/lib/work/draftClient";
import { changeTracker, type WorkAgent } from "@/lib/work/memoryClient";
import {
  observing, previewWatch, saveWatch, watchSources, type WatchPreview, type WatchRule, type WatchTarget,
} from "@/lib/work/watchClient";
import { useWorkAccess } from "./WorkMemoryAccess";
import type { WatchAccess } from "./WorkWatchAccess";
import styles from "./WorkMemory.module.css";

const reasons: Record<string, string> = {
  SOURCE_INCONSISTENT: "원본 판과 내용이 일치하지 않습니다. 동기화 후 다시 확인하세요.",
  SOURCE_CHANGED: "원본이 바뀌었습니다. 최신 판을 다시 미리 보세요.",
  SOURCE_NOT_BOUND: "이 업무에 연결되고 담당에게 배정된 원본만 사용할 수 있습니다.",
  SOURCE_FORBIDDEN: "원본의 읽기 권한과 정책을 확인하세요.",
  ASSIGNMENT_INACTIVE: "담당 또는 업무 배정을 재개해 주세요.",
  ASSIGNMENT_CHANGED: "담당의 배정이 바뀌었습니다. 원본을 확인한 뒤 감시를 재개하세요.",
  NOT_ASSIGNED: "담당 설정에서 자료 변경 확인 권한을 배정하세요.",
  TASK_INACTIVE: "활성 업무에서만 감시를 켤 수 있습니다.",
  UNAVAILABLE: "원본을 확인할 수 없습니다. 연결을 확인한 뒤 다시 시도하세요.",
  NOT_FOUND: "원본을 찾을 수 없습니다.",
};

export function watchReason(code?: string | null) {
  return code && reasons[code] || "원본의 연결과 권한을 확인한 뒤 다시 시도하세요.";
}

export function WorkWatchRule({ scope, access, previous, close }: {
  scope: DraftScope; access: WatchAccess; previous?: WatchRule; close: () => void;
}) {
  const agents = access.snapshot?.agents.filter(observing) ?? [];
  const [agentId, setAgentId] = useState(previous?.agentId ?? (agents.length === 1 ? agents[0].agentId : ""));
  const agent = agents.find(row => row.agentId === agentId);
  return <section className={styles.card} aria-label="자료 변경 알림 설정">
    <strong>{!previous ? "새 감시 규칙" : previous.status === "paused" ? "감시 재개" : "규칙 수정"}</strong>
    <label>감시 담당
      <select aria-label="감시 담당" value={agent?.agentId ?? ""} disabled={access.busy} onChange={e => setAgentId(e.target.value)}>
        <option value="">자료 변경 확인 권한이 있는 담당 선택</option>
        {agents.map(row => <option key={row.agentId} value={row.agentId}>{row.name} · {row.role === "writer" ? "작성" : "검토"}</option>)}
      </select>
    </label>
    {agent ? <WatchSource key={agentId} scope={scope} agent={agent} previous={previous} access={access} close={close} /> :
      <button type="button" onClick={close}>취소</button>}
  </section>;
}

function WatchSource({ scope, agent, previous, access, close }: {
  scope: DraftScope; agent: WorkAgent; previous?: WatchRule; access: WatchAccess; close: () => void;
}) {
  const [sourceId, setSourceId] = useState(previous?.agentId === agent.agentId ? previous.sourceId : "");
  const [includeTitle, setIncludeTitle] = useState(previous?.selector[0] === "title");
  const [preview, setPreview] = useState<WatchPreview>();
  const [consent, setConsent] = useState(false);
  const [identify] = useState(changeTracker);
  const key = JSON.stringify([draftKey(scope), agent.agentId, agent.agentRevision, agent.bindingRevision]);
  const source = useWorkAccess(key, signal => watchSources(scope, agent, signal));
  const sources = source.issue ? undefined : source.data;
  const selected = sources?.find(item => item.id === sourceId);
  const busy = access.busy || source.busy;
  const unchanged = previous?.status === "active" && previous.sourceId === sourceId && previous.agentId === agent.agentId &&
    (previous.selector[0] === "title") === includeTitle;
  const target: WatchTarget = { agentId: agent.agentId, sourceId, selector: includeTitle ? ["title", "content"] : ["content"] };
  const verified = preview?.allowed && preview.sourceVersion && selected?.revision === preview.sourceVersion;
  const ready = verified && consent && !busy && !unchanged;
  function reset() { setPreview(undefined); setConsent(false); }

  function inspect() {
    reset();
    void source.refresh(async signal => {
      const result = await previewWatch(scope, target, signal);
      signal.throwIfAborted();
      setPreview(result);
    });
  }
  function submit() {
    const expectedSourceVersion = preview?.sourceVersion;
    if (!ready || !expectedSourceVersion) { return; }
    void access.refresh(async signal => {
      await saveWatch(scope, { status: "active", target, expectedSourceVersion, rule: previous }, identify, signal);
      signal.throwIfAborted();
      close();
      return "선택한 판부터 감시합니다. 이전 변경은 알림으로 만들지 않습니다.";
    });
  }
  return <>
    <label>감시할 원본
      <select aria-label="감시할 원본" value={selected?.id ?? ""} disabled={busy} onChange={e => { reset(); setSourceId(e.target.value); }}>
        <option value="">동기화된 배정 자료 한 건 선택</option>
        {sources?.map(item => <option key={item.id} value={item.id}>{item.title} · {item.revision}판</option>)}
      </select>
    </label>
    {sources && !sources.length && <small>이 담당에게 배정된 허용 원본이 없습니다. 담당 설정에서 자료를 선택해 주세요.</small>}
    {source.issue && <><p className={styles.alert} role="alert">{source.issue}</p>
      <button type="button" disabled={busy} onClick={() => { reset(); void source.refresh(); }}>배정 자료 다시 확인</button></>}
    <label>비교할 내용
      <select aria-label="비교할 내용" value={includeTitle ? "both" : "content"} disabled={busy}
        onChange={e => { reset(); setIncludeTitle(e.target.value === "both"); }}>
        <option value="content">본문만</option><option value="both">제목과 본문</option>
      </select>
    </label>
    {unchanged && <small>기존 규칙과 같습니다. 비교할 내용이나 원본, 담당을 변경하세요.</small>}
    <button type="button" disabled={busy || !selected || unchanged} onClick={inspect}>감시 미리보기</button>
    {!busy && !source.issue && preview && (verified ? <>
      <div className={styles.body}>
        <strong>{preview.sourceTitle ?? selected?.title} · {preview.sourceVersion}판</strong>
        <small>{includeTitle ? "제목이나 본문" : "본문"}이 바뀌면 이 업무에 알립니다.</small>
        {previous && <small>이전 기준을 바꿉니다. 확인하지 않은 기간의 차이는 소급해 알리지 않습니다.</small>}
      </div>
      <label className={styles.check}><input type="checkbox" checked={consent} onChange={e => setConsent(e.target.checked)} />
        이 판부터 선택한 원본의 변경 확인에 동의합니다</label>
    </> : <p role="alert" className={styles.alert}>{watchReason(preview.allowed ? "SOURCE_CHANGED" : preview.reason)}</p>)}
    <div className={styles.row}>
      <button type="button" disabled={access.busy} onClick={close}>취소</button>
      <button type="button" className={styles.primary} disabled={!ready} onClick={submit}>
        {previous ? previous.status === "paused" ? "감시 재개 확정" : "규칙 변경 저장" : "감시 시작"}</button>
    </div>
  </>;
}
