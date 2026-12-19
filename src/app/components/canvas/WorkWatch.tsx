"use client";

import { useState } from "react";
import type { WorkRun } from "@/lib/work/client";
import { draftKey, type DraftScope } from "@/lib/work/draftClient";
import {
  checkWatch, observing, saveWatch, updateAlert, watchDrafts, type WatchAlert, type WatchRule,
} from "@/lib/work/watchClient";
import { useWorkAccess } from "./WorkMemoryAccess";
import type { WatchAccess } from "./WorkWatchAccess";
import { WorkWatchRule, watchReason } from "./WorkWatchRule";
import styles from "./WorkMemory.module.css";
import watch from "./WorkWatch.module.css";

const status = { active: "감시 중", paused: "일시중지", retired: "종료됨", revoked: "권한 회수" };
const stamp = (time: string | null) => time ? new Date(time).toLocaleString("ko-KR") : "기록 없음";
type OpenDraft = (run: WorkRun) => void;
type Props = { scope: DraftScope; access: WatchAccess; settings: () => void; openDraft?: OpenDraft };

export function WorkWatch({ scope, access, settings, openDraft }: Props) {
  const [editing, setEditing] = useState<string>();
  const [detail, setDetail] = useState<string>();
  const { busy, snapshot, notice, issue, refresh, enabled } = access;
  const agents = snapshot?.agents ?? [];
  const canAdd = enabled && snapshot?.enabled && agents.some(observing);
  const selected = snapshot?.rules.find(row => row.ruleId === editing && ["active", "paused"].includes(row.status));
  const rules = snapshot?.rules.filter(row => row.status === "active" || row.status === "paused") ?? [];
  const ended = snapshot?.rules.filter(row => row.status === "retired" || row.status === "revoked") ?? [];

  function reload() { setEditing(undefined); setDetail(undefined); void refresh(); }
  function changeAlert(row: WatchAlert, state: "read" | "dismissed") {
    setDetail(state === "read" ? row.alertId : undefined);
    if (row.state === state) { return; }
    void refresh(async signal => {
      await updateAlert(scope, row, state, access.identify, signal);
      return state === "read" ? "" : "알림을 닫았습니다. 감시 규칙은 그대로 유지됩니다.";
    });
  }
  function stop(rule: WatchRule, state: "paused" | "retired") {
    void refresh(async signal => {
      await saveWatch(scope, { status: state, rule }, access.identify, signal);
      return state === "paused" ? "감시를 일시중지했습니다. 재개할 때 최신 판을 다시 확인하세요." : "감시 규칙을 종료했습니다.";
    });
  }

  return <section className={styles.stack} aria-label="자료 변경 알림" aria-busy={busy}>
    <div className={styles.row}><strong>자료 변경 알림</strong>
      <button type="button" disabled={busy} onClick={reload}>새로고침</button></div>
    <small>앱을 열어 동기화하거나 돌아왔을 때 확인합니다. 이 앱 안에서만 알리며 모델에 자료를 보내지 않습니다.</small>
    {busy && <small role="status">원본 권한과 규칙 확인 중…</small>}
    {issue && <p role="alert" className={styles.alert}>{issue}</p>}
    {notice && <p role="status">{notice}</p>}
    {snapshot && <>
      {(!enabled || !snapshot.enabled) && <small className={styles.alert}>감시가 비활성화되었습니다. 기존 규칙을 정리하거나 허용된 알림을 확인할 수 있습니다.</small>}
      {canAdd && (selected || editing === "") ?
        <WorkWatchRule key={selected ? selected.ruleId + ":" + selected.revision : "new"} scope={scope}
          previous={selected} access={access} close={() => setEditing(undefined)} /> : <>
        <div className={styles.row}><strong>감시 규칙 · {rules.length}건</strong>
          {canAdd && <button type="button" className={styles.primary} disabled={busy}
            onClick={() => setEditing("")}>규칙 추가</button>}</div>
        {enabled && snapshot.enabled && !canAdd && <>
          <small>먼저 담당에게 자료 변경 확인 권한과 감시할 원본을 배정하세요. 작성 담당이 없다면 새 초안 요청 창을 열어 배정할 수 있습니다.</small>
          <button type="button" disabled={busy} onClick={settings}>담당 배정 열기</button>
        </>}
        {!rules.length && <small>켜진 규칙이 없습니다. 자료 한 건마다 별도의 규칙을 추가하세요.</small>}
        {rules.map(rule => <article key={rule.ruleId} className={styles.card}>
          <div className={styles.row}>
            <strong>{rule.sourceTitle ?? "원본 권한 확인 필요"}</strong>
            <span className={watch.chip}>{status[rule.status]}</span>
          </div>
          <small>{agents.find(row => row.agentId === rule.agentId)?.name ?? "담당 확인 필요"} ·
            {rule.selector.length === 2 ? " 제목과 본문" : " 본문만"} · 규칙 {rule.revision}판</small>
          <p>마지막 확인 · {rule.lastSourceVersion}판</p>
          <small>최근 성공 · {stamp(rule.lastSuccessAt)}</small>
          <small>최근 시도 · {stamp(rule.lastAttemptAt)}</small>
          {rule.gap && <small className={watch.note}>확인하지 못한 기간이 있어 중간 변경을 확인할 수 없습니다.</small>}
          {rule.lastError && <small className={styles.alert}>{watchReason(rule.lastError)}</small>}
          {rule.status === "paused" && <small>재개할 때 새 기준을 설정합니다. 중지 기간은 확인하지 않습니다.</small>}
          <div className={styles.row}>
            {rule.status === "active" && enabled && snapshot.enabled &&
              <button type="button" disabled={busy} onClick={() => void refresh(async signal => {
                const result = await checkWatch(scope, rule, signal);
                if (result.failed) { return "일부 원본을 확인하지 못했습니다. 마지막 확인 판과 권한을 확인하세요."; }
                if (result.items.some(row => row.decision === "skipped")) {
                  return "규칙이나 접근 권한이 바뀌어 확인을 건너뛰었습니다. 최신 상태를 확인하세요.";
                }
                return result.items.some(row => row.decision === "notified") ? "변경된 자료에 알림이 있습니다." :
                  "확인을 마쳤습니다. 새로 알릴 변경은 없습니다.";
              })}>다시 확인</button>}
            {canAdd && <button type="button" disabled={busy}
              onClick={() => setEditing(rule.ruleId)}>{rule.status === "paused" ? "감시 재개" : "규칙 수정"}</button>}
            {rule.status === "active" && <button type="button" disabled={busy} onClick={() => stop(rule, "paused")}>감시 중지</button>}
          </div>
          <details><summary>규칙 종료</summary>
            <small>종료한 규칙은 다시 켤 수 없습니다. 원본은 삭제하지 않습니다.</small>
            <button type="button" disabled={busy} onClick={() => stop(rule, "retired")}>규칙 종료 확정</button>
          </details>
        </article>)}
        {ended.length > 0 && <details className={watch.closed}>
          <summary>종료한 규칙 · {ended.length}건</summary>
          {ended.map(rule => <small key={rule.ruleId}>{status[rule.status]} · 규칙 {rule.revision}판 · 마지막 확인 {rule.lastSourceVersion}판</small>)}
        </details>}
        <div className={styles.row}><strong>변경 알림</strong><span className={watch.chip}>미확인 {access.count}건</span></div>
        {!snapshot.alerts.length && <small>확인할 변경 알림이 없습니다.</small>}
        {snapshot.alerts.map(alert => <article className={styles.card} key={alert.alertId}>
          <div className={styles.row}><strong>{alert.sourceTitle ?? "자료 변경"}</strong>
            {alert.state === "unread" && <span className={watch.chip}>미확인</span>}</div>
          <small>{alert.fromVersion}판 → {alert.toVersion}판 · {stamp(alert.createdAt)}</small>
          {alert.gap && <small className={watch.note}>관찰 공백이 있습니다. 처음과 마지막 판만 비교했습니다.</small>}
          <div className={styles.row}>
            <button type="button" aria-expanded={detail === alert.alertId} disabled={busy}
              onClick={() => { if (detail === alert.alertId) { setDetail(undefined); } else { changeAlert(alert, "read"); } }}>
              {detail === alert.alertId ? "상세 접기" : "알림 확인"}</button>
            <button type="button" disabled={busy} onClick={() => changeAlert(alert, "dismissed")}>알림 닫기</button>
          </div>
          {detail === alert.alertId && <AlertDetail alert={alert} scope={scope} openDraft={openDraft} busy={busy} />}
        </article>)}
      </>}
    </>}
  </section>;
}

function AlertDetail({ scope, alert, openDraft, busy }: {
  scope: DraftScope; alert: WatchAlert; openDraft?: OpenDraft; busy: boolean;
}) {
  const [choose, setChoose] = useState(false);
  return <>
    <p>{alert.reason === "FIELDS_CHANGED" ? "선택한 내용에 변경이 있습니다." : "원본 변경 기록을 확인하세요."}</p>
    <small>규칙 {alert.ruleRevision}판 · 재확인할 업무 기억 {alert.affectedMemoryIds.length}건</small>
    {alert.affectedMemoryIds.length > 0 && <small>업무 기억 탭에서 최신 근거를 직접 확인하세요.</small>}
    <small>검토하려면 작성 결과를 선택하고 검토 담당에게 보낼 범위를 새로 승인하세요.</small>
    <button type="button" disabled={busy} aria-expanded={choose} onClick={() => setChoose(!choose)}>
      {choose ? "작성 결과 접기" : "작성 결과 선택"}</button>
    {choose && <DraftOptions scope={scope} openDraft={openDraft} />}
  </>;
}

function DraftOptions({ scope, openDraft }: { scope: DraftScope; openDraft?: OpenDraft }) {
  const [choice, setChoice] = useState("");
  const { data, busy, issue, refresh } = useWorkAccess(draftKey(scope), signal => watchDrafts(scope, signal));
  const selected = data?.find(item => item.runId === choice);
  return <>
    {busy && <small>이 업무의 작성 결과 확인 중…</small>}
    {issue && <><p role="alert" className={styles.alert}>{issue}</p>
      <button type="button" onClick={() => void refresh()}>작성 결과 다시 확인</button></>}
    {data && (!data.length ? <small>검토 가능한 작성 결과가 없습니다. 업무 캔버스에서 새 초안을 요청하세요.</small> : <>
      <select aria-label="검토할 작성 결과" value={choice} onChange={e => setChoice(e.target.value)}>
        <option value="">검토할 작성 결과 한 건 선택</option>
        {data.map(run => <option key={run.runId} value={run.runId}>{stamp(run.createdAt)} · {run.output?.revision}판 · {run.requestId.slice(-8)}</option>)}
      </select>
      {selected && <>
        <small>요청 번호 {selected.requestId} · 작성 결과 {selected.output?.revision}판</small>
        {openDraft ? <button type="button" onClick={() => openDraft(selected)}>작업함에서 작성 결과 보기</button> :
          <small>업무 캔버스의 작업함에서 이 요청 번호를 찾아 결과 보기와 검토 의견 요청을 차례로 선택하세요.</small>}
      </>}
    </>)}
  </>;
}
