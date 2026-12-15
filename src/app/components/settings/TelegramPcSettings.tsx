"use client";

import { useEffect, useRef, useState } from "react";
import { terminalAiConnected, terminalWorkChannel } from "@/lib/ai/desktopAi";
import {
  channelFields, channelSettings, deliveryLabels, enableTray, type ChannelFields, type ChannelSettings, type TrayStatus,
} from "@/lib/work/channelClient";
import { WorkRequestError } from "@/lib/work/client";
import styles from "../../page.module.css";

const modes = { pc: "개인 PC", server: "기존 서버 대화", paused: "PC 일시 중지" };
const permissions = [
  ["server", "허용한 서버 자료", "이 업무의 담당에게 허용하고 외부 공유할 수 있는 연결 자료"],
  ["local", "이 PC의 파일 한 개", "PC에서 선택할 UTF-8 텍스트 또는 Markdown 파일"],
  ["sharing", "저장 결과 직접 공유", "최신 결과의 저장 상태만 매번 확인하고 공유"],
] as const;

function errorText(error: unknown) {
  return error instanceof Error ? error.message : "연결 상태를 다시 확인해 주세요.";
}

export function TelegramPcSettings({ owner, disabled }: { owner: string; disabled: boolean }) {
  const [saved, setSaved] = useState<ChannelSettings>();
  const [draft, setDraft] = useState<ChannelFields>();
  const [tray, setTray] = useState<TrayStatus>();
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(true);
  const [conflict, setConflict] = useState(false);
  const pending = useRef<AbortController | null>(null);

  useEffect(() => {
    const request = new AbortController();
    pending.current = request;
    void channelSettings(owner, request.signal).then(async data => {
      setSaved(data);
      setDraft(channelFields(data));
      if (data.mode === "pc" && terminalAiConnected()) {
        setTray(await terminalWorkChannel<TrayStatus>({ action: "status" }, request.signal));
      }
    }).catch(cause => {
      if (!request.signal.aborted) { setError(errorText(cause)); }
    }).finally(() => {
      if (pending.current === request) { pending.current = null; setBusy(false); }
    });
    return () => { pending.current?.abort(); pending.current = null; };
  }, [owner]);

  async function apply(action: ChannelSettings["mode"] | "refresh" | "connect") {
    if (pending.current || disabled) { return; }
    const controller = new AbortController();
    pending.current = controller;
    const { signal } = controller;
    setBusy(true); setError(""); setNotice("");
    try {
      const change = action === "refresh" || !saved || !draft ? undefined :
        { ...channelFields(action === "pc" ? draft : saved), alias: action === "pc" ? draft.alias.trim() : saved.alias,
          mode: action === "connect" ? "pc" as const : action, revision: saved.revision };
      const latest = await channelSettings(owner, signal, change);
      setSaved(latest); setTray(undefined);
      setDraft(channelFields(latest)); setConflict(false);
      if ((action === "pc" || action === "connect") && latest.mode === "pc") {
        setNotice("서버 설정을 저장했습니다. 등록 PC의 확인창에서 수신을 허용하세요.");
        setTray(await enableTray(owner, latest, signal));
        setNotice("트레이에서 요청을 받습니다. 창을 닫아도 앱은 실행해 두세요.");
      } else if (action === "paused" || action === "server") {
        setNotice(action === "paused" ? "서버에서 PC 요청을 중지했습니다." : "기존 서버 대화로 전환했습니다.");
        if (terminalAiConnected()) { setTray(await terminalWorkChannel<TrayStatus>({ action: "pause" }, signal)); }
      } else if (latest.mode === "pc" && terminalAiConnected()) {
        setTray(await terminalWorkChannel<TrayStatus>({ action: "status" }, signal));
      }
    } catch (cause) {
      if (signal.aborted) { return; }
      setError(errorText(cause));
      if (cause instanceof WorkRequestError && cause.status === 409) {
        setConflict(true);
        try { setSaved(await channelSettings(owner, signal)); }
        catch (readError) { if (!signal.aborted) { setError(errorText(readError)); } }
      }
    } finally {
      if (pending.current === controller) { pending.current = null; setBusy(false); }
    }
  }

  const locked = disabled || busy;
  const ready = saved?.mode === "pc" && tray?.enabled && tray.revision === saved.revision;
  const over = !!saved && saved.used >= saved.monthlyLimit;
  const dirty = saved && draft && (saved.taskId !== draft.taskId || saved.alias !== draft.alias ||
    permissions.some(([field]) => saved[field] !== draft[field]));
  return <div className={styles.settingToggleList}>
    <div className={styles.connHead}>Telegram 요청 받기
      {saved && <span className={styles.connStatus}>{modes[saved.mode]}</span>}
    </div>
    {saved && draft && <>
      <p className={styles.connNote}>
        {saved.device ? "등록 PC " + saved.device.deviceId.slice(0, 8) : "업무 캔버스의 새 초안 요청에서 CLI를 고르고 등록 PC 사용을 선택하세요."}
        {saved.mode === "pc" && (ready ? " · 트레이 수신 켜짐" : " · 트레이 수신 확인 필요")}
        <br />마지막 응답 · {saved.lastSeen ? new Date(saved.lastSeen).toLocaleString("ko-KR") : "기록 없음"}
        {saved.monthlyLimit > 0 && <><br />월 통신 {saved.used.toLocaleString()} / {saved.monthlyLimit.toLocaleString()}회</>}
      </p>
      {!saved.monthlyLimit ? <p className={styles.connNote}>통신 한도가 설정되지 않아 PC 수신이 꺼져 있습니다.</p> :
        (tray?.warning || saved.used >= saved.monthlyLimit * .8) &&
        <p role="status">{over ? "통신 한도에 도달했습니다." : "통신 한도를 80% 이상 사용했습니다."}</p>}
      {saved.device && saved.monthlyLimit > 0 && <details className={styles.connDetails}>
        <summary>업무와 공개 범위 설정{saved.alias && " · " + saved.alias}</summary>
        <div className={styles.settingToggleList}>
          <label>기본 업무
            <select className={styles.input} disabled={locked} value={draft.taskId}
              onChange={event => setDraft({ ...draft, taskId: event.target.value, local: false, server: false, sharing: false })}>
              <option value="">업무 선택</option>
              {saved.tasks.map(task => <option key={task.id} value={task.id}>{task.title}</option>)}
            </select>
          </label>
          {!saved.tasks.length && <small>캔버스에서 담당을 배정한 업무를 확인하세요.</small>}
          <label>채팅에서 부를 별칭
            <input className={styles.input} value={draft.alias} maxLength={24} placeholder="예) 납품" disabled={locked}
              onChange={event => setDraft({ ...draft, alias: event.target.value })} />
          </label>
          <small>한글·영문·숫자·밑줄·붙임표로 24자까지 입력하세요.</small>
          {permissions.map(([field, label, hint]) => <label key={field} className={styles.settingToggleRow}>
            <span className={styles.settingToggleCopy}>{label}<span className={styles.settingToggleDesc}> · {hint}</span></span>
            <input type="checkbox" checked={draft[field]} disabled={locked}
              onChange={event => setDraft({ ...draft, [field]: event.target.checked })} />
          </label>)}
          <p className={styles.connNote}>체크리스트의 미완료·완료 건수와 변경 시각만 조회합니다. 원문과 경로를 보내지 않으며 AI를 호출하지 않습니다.</p>
          <button type="button" className={styles.btn} disabled={locked || over || conflict}
            onClick={() => void apply("pc")}>저장 후 PC에서 확인</button>
        </div>
      </details>}
      {saved.mode === "pc" && <>
        <p className={styles.connNote}>개인 채팅에서 /pc {saved.alias} 남은 일 또는 /pcstatus를 보내세요. 수신 간격은 5분입니다.</p>
        <button type="button" className={styles.btn} disabled={locked || !!dirty || conflict || over || !saved.device}
          onClick={() => void apply("connect")}>저장한 설정으로 다시 연결</button>
        <button type="button" className={styles.btn} disabled={locked} onClick={() => void apply("paused")}>수신 일시 중지</button>
      </>}
      {saved.mode !== "server" &&
        <button type="button" className={styles.btn} disabled={locked} onClick={() => void apply("server")}>기존 서버 대화로 전환</button>}
      {saved.delivery && Object.hasOwn(deliveryLabels, saved.delivery) && <small>최근 공유 · {deliveryLabels[saved.delivery]}</small>}
      {conflict && <small>최신 설정 · {modes[saved.mode]} · {saved.alias || "별칭 없음"} · {saved.revision}판<br />
        {saved.tasks.find(task => task.id === saved.taskId)?.title} · {permissions.filter(([field]) => saved[field]).map(([, label]) => label).join(", ") || "허용 없음"}<br />
        입력 중인 값은 유지했습니다. 최신 설정을 불러오면 입력값이 바뀝니다.</small>}
      <small>개인 채팅 연결을 해제하면 이 채팅의 PC 요청과 공유를 중단합니다.</small>
    </>}
    {!saved && busy && <small role="status">수신 설정 확인 중…</small>}
    {notice && <small role="status">{notice}</small>}
    {error && <small role="alert">{error}</small>}
    {(error || saved) && <button type="button" className={styles.btn} disabled={locked}
      onClick={() => void apply("refresh")}>{dirty || conflict ? "입력 취소 후 최신 설정 불러오기" : "수신 상태 확인"}</button>}
  </div>;
}
