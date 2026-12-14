"use client";

import { useState } from "react";
import { workList, workRequest, type WorkSource } from "@/lib/work/client";
import { draftKey, type DraftScope } from "@/lib/work/draftClient";
import { directory, type WorkAgent } from "@/lib/work/memoryClient";
import { useWorkAccess } from "./WorkMemoryAccess";
import styles from "./WorkMemory.module.css";

const permissions: Record<string, string> = {
  draft: "초안 작성", suggest: "선택 문구 수정 제안", review: "검토 의견", use_memory: "업무 기억 참고", observe: "자료 변경 확인",
};

export function WorkMemoryAgents({ scope, onChanged }: { scope: DraftScope; onChanged: () => void }) {
  const [name, setName] = useState("검토 담당");
  const [edit, setEdit] = useState<string>();
  const { taskId, boardItemId, owner } = scope;
  const access = useWorkAccess(draftKey(scope), async signal => {
    const result = await directory(scope, signal);
    const active = result.items.find(row => row.role === "writer" && row.status === "active" && row.bindingStatus === "active");
    const sources = active ? await workList<WorkSource>(owner, "/api/work-sources",
      { taskId, boardItemId, agentId: active.agentId }, signal) : undefined;
    return { ...result, sources };
  });
  const { data, issue, notice, busy, refresh, identify } = access;
  const selected = data?.items.find(row => row.agentId === edit);

  function agentStatus(status: "paused" | "active", agent?: WorkAgent) {
    void refresh(async signal => {
      const update = {
        name: agent?.name ?? name.trim(), role: agent?.role ?? "reviewer", expectedRevision: agent?.agentRevision ?? 0,
        executor: "kanana", status, ...(agent?.personaId ? { personaId: agent.personaId } : {}),
      };
      const { id, requestId } = await identify("agent", update, agent?.agentId);
      signal.throwIfAborted();
      await workRequest(owner, "/api/work-agents/" + encodeURIComponent(id), { method: "PUT", body: { ...update, requestId }, signal });
      signal.throwIfAborted();
      setEdit(agent ? undefined : id); onChanged();
      return !agent ? "검토 담당을 만들었습니다. 이 업무에서 사용할 자료와 권한을 배정하세요." :
        status === "paused" ? "담당을 일시중지했습니다." : "담당을 활성화했습니다.";
    });
  }

  return <section className={styles.stack} aria-label="담당 설정">
    <div className={styles.row}><strong>작성·검토 담당</strong>
      <button type="button" disabled={busy} onClick={() => void refresh()}>새로고침</button></div>
    <small>작성 담당은 초안과 수정 제안을 만들고, 검토 담당은 의견만 남깁니다.</small>
    {busy && <small role="status">담당 확인 중…</small>}
    {issue && <p className={styles.alert} role="alert">{issue}</p>}
    {notice && <p role="status">{notice}</p>}
    {data?.memoryEnabled && (selected ? <AgentBinding key={selected.agentId + ":" + selected.bindingRevision}
      agent={selected} watchEnabled={data.watchEnabled} sources={data.sources} busy={busy} cancel={() => setEdit(undefined)}
      save={(sourceRefs, allowed, status) => void refresh(async signal => {
        const update = { boardItemId, expectedRevision: selected.bindingRevision, sourceRefs, permissions: allowed, status };
        const { requestId } = await identify("binding:" + taskId, update, selected.agentId);
        signal.throwIfAborted();
        await workRequest(owner, `/api/work-agents/${encodeURIComponent(selected.agentId)}/bindings/${encodeURIComponent(taskId)}`,
          { method: "PUT", signal, body: { ...update, requestId } });
        signal.throwIfAborted();
        onChanged(); setEdit(undefined);
        return "이 업무의 자료와 권한을 저장했습니다.";
      })} /> : <>
      {data.items.map(agent => <article className={styles.card} key={agent.agentId}>
        <strong>{agent.name}</strong>
        <small>{agent.role === "writer" ? "작성" : "검토"} · Kanana · {agent.status === "active" ? "활성" : agent.status === "paused" ? "일시중지" : "준비 중"}</small>
        <p>{agent.bindingStatus === "active" ? "이 업무에 배정됨" : agent.bindingStatus === "paused" ? "업무 배정 중지" :
          agent.bindingStatus === "revoked" ? "배정 해제됨" : "미배정"} · 자료 {agent.sourceIds.length}개</p>
        <small>{agent.permissions.map(code => permissions[code]).filter(Boolean).join(" · ")}</small>
        <div className={styles.row}>
          <button type="button" disabled={busy} onClick={() => setEdit(agent.agentId)}>배정 설정</button>
          {agent.status !== "active" && <button type="button" disabled={busy} onClick={() => agentStatus("active", agent)}>담당 재개</button>}
        </div>
        {agent.status === "active" && <details>
          <summary>담당 일시중지</summary>
          <small>이 담당이 맡은 모든 업무에서 대기 중인 요청을 취소하고 진행 중인 요청은 중단합니다.</small>
          <button type="button" disabled={busy} onClick={() => agentStatus("paused", agent)}>모든 업무에서 중지</button>
        </details>}
      </article>)}
      <div className={styles.card}>
        <label>검토 담당 이름<input aria-label="검토 담당 이름" value={name} disabled={busy} onChange={e => setName(e.target.value)} /></label>
        <button type="button" disabled={busy || !name.trim() || data.items.some(row => row.name === name.trim())}
          onClick={() => agentStatus("active")}>검토 담당 만들기</button>
      </div>
    </>)}
  </section>;
}

function AgentBinding({ agent, watchEnabled, sources: linked, busy, save, cancel }: {
  agent: WorkAgent; watchEnabled?: boolean; sources?: WorkSource[]; busy: boolean; cancel: () => void;
  save: (refs: { id: string; revision: number }[], allowed: string[], status: string) => void;
}) {
  const sources = linked ?? agent.sourceRefs.filter(ref => agent.sourceIds.includes(ref.id))
    .map(ref => ({ ...ref, title: "기존 배정 · " + ref.id, allowed: true }));
  const [selected, setSelected] = useState(agent.sourceIds);
  const [allowed, setAllowed] = useState(agent.bindingRevision ? agent.permissions : agent.role === "writer" ?
    ["draft", "suggest", "use_memory"] : ["review", "use_memory"]);
  const [status, setStatus] = useState(agent.bindingStatus === "paused" ? "paused" : "active");
  const codes = agent.role === "writer" ? ["draft", "suggest", "use_memory"] : ["review", "use_memory"];
  if (watchEnabled || agent.permissions.includes("observe")) { codes.push("observe"); }
  const current = sources.filter(row => row.allowed && selected.includes(row.id)).map(({ id, revision }) => ({ id, revision }));
  const blocked = agent.sourceIds.filter(id => !sources.some(row => row.allowed && row.id === id));
  const changed = status !== agent.bindingStatus || allowed.length !== agent.permissions.length ||
    allowed.some(code => !agent.permissions.includes(code)) || selected.length !== agent.sourceIds.length ||
    current.some(ref => !agent.sourceRefs.some(row => ref.id === row.id && ref.revision === row.revision));
  return <section className={styles.card}>
    <strong>{agent.name} · 이 업무의 배정</strong>
    <label>배정 상태<select value={status} disabled={busy} onChange={event => setStatus(event.target.value)}>
      <option value="active">활성</option><option value="paused">일시중지</option>
      {agent.bindingRevision > 0 && <option value="revoked">배정 해제</option>}
    </select></label>
    <strong>담당 권한</strong>
    {codes.map(code => <label key={code} className={styles.check}>
      <input type="checkbox" checked={allowed.includes(code)} disabled={busy}
        onChange={e => setAllowed(e.target.checked ? [...allowed, code] : allowed.filter(value => value !== code))} />
      {permissions[code]}</label>)}
    {watchEnabled && <small>자료 변경 확인 권한을 선택해도 알림은 켜지지 않습니다. 감시 탭에서 원본과 규칙을 직접 확인하세요.</small>}
    <strong>허용 자료 · {selected.length}/20</strong>
    {!linked ? <small>기존 배정 중 접근 가능한 원본입니다. 새 자료는 작성 담당의 업무 배정을 재개한 뒤 선택하세요.</small> :
      !sources.length && <small>업무 보드에 참고 자료를 먼저 연결하세요.</small>}
    {sources.filter(row => row.allowed).map(row => <label className={styles.check} key={row.id}>
      <input type="checkbox" disabled={busy || (selected.length >= 20 && !selected.includes(row.id))}
        checked={selected.includes(row.id)} onChange={e => setSelected(e.target.checked ? [...selected, row.id] : selected.filter(id => id !== row.id))} />
      {row.title} · {row.revision}판</label>)}
    {blocked.map(id => <label className={styles.check} key={id}>
      <input type="checkbox" checked={selected.includes(id)} disabled={busy || !selected.includes(id)}
        onChange={() => setSelected(selected.filter(key => key !== id))} />접근할 수 없는 자료 · 배정 해제 필요</label>)}
    <small>배정을 바꾸면 기존 대기와 진행 중인 요청이 중단될 수 있습니다. 실행마다 전송 범위를 따로 확인합니다.</small>
    <div className={styles.row}>
      <button type="button" disabled={busy} onClick={cancel}>취소</button>
      <button type="button" className={styles.primary} disabled={busy || !changed || selected.length !== current.length}
        onClick={() => save(current, allowed, status)}>배정 저장</button>
    </div>
  </section>;
}
