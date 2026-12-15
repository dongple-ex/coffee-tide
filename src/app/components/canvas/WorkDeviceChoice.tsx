"use client";

import { useState } from "react";
import { terminalWorkDevice } from "@/lib/ai/desktopAi";
import { workRequest } from "@/lib/work/client";
import { isDeviceId, type RegisteredPc } from "@/lib/work/devicePlan";
import styles from "./WorkDraftComposer.module.css";

interface Registered extends RegisteredPc { publicKey: string }
interface Pending extends RegisteredPc { challenge: string; code: string }

export function WorkDeviceChoice({ owner, device, select, busy, perform }: {
  owner: string;
  device?: RegisteredPc | null;
  select: (device?: RegisteredPc | null) => void;
  busy: boolean;
  perform: (operation: (signal: AbortSignal) => Promise<void>) => void;
}) {
  const [active, setActive] = useState<RegisteredPc | null | undefined>(device ?? undefined);
  const [pending, setPending] = useState<Pending>();
  const [remove, setRemove] = useState(false);
  const [mismatch, setMismatch] = useState(false);
  const root = "/api/work-devices/";

  async function check(signal: AbortSignal) {
    select(null);
    const current = await workRequest<{ device: Registered | null }>(owner, root + "current", { signal });
    signal.throwIfAborted();
    const row = current.device;
    if (row && (!isDeviceId(row.deviceId) || !Number.isSafeInteger(row.generation) || !row.publicKey)) {
      throw new Error("등록한 PC를 확인할 수 없습니다.");
    }
    setActive(row);
    setMismatch(false);
    if (!row) { return; }
    const local = await terminalWorkDevice<{ publicKey: string }>({ action: "identity" }, signal);
    if (local.publicKey !== row.publicKey) { setMismatch(true); return; }
    select({ deviceId: row.deviceId, generation: row.generation });
  }

  async function enroll(signal: AbortSignal) {
    const { publicKey } = await terminalWorkDevice<{ publicKey: string }>({ action: "identity" }, signal);
    const data = await workRequest<Pending>(owner, root + "enroll", { method: "POST", body: { publicKey }, signal });
    signal.throwIfAborted();
    if (!isDeviceId(data.deviceId) || !Number.isSafeInteger(data.generation) || !/^\d{6}$/.test(data.code)) {
      throw new Error("등록 번호를 확인할 수 없습니다.");
    }
    setPending(data);
  }

  async function confirm(signal: AbortSignal) {
    if (!pending) { return; }
    const { deviceId, generation, code, challenge } = pending;
    const { signature } = await terminalWorkDevice<{ signature: string }>({
      action: "confirm", owner, deviceId, generation, code, challenge,
    }, signal);
    await workRequest(owner, root + deviceId + "/confirm", { method: "POST", signal, body: { generation, code, signature } });
    signal.throwIfAborted();
    setPending(undefined);
    await check(signal);
  }

  async function revoke(signal: AbortSignal) {
    if (!active) { return; }
    select(null);
    await workRequest(owner, root + active.deviceId + "/revoke", { method: "POST", signal, body: { generation: active.generation } });
    signal.throwIfAborted();
    setActive(null); setRemove(false); setMismatch(false);
  }

  function reset() {
    select(undefined); setActive(undefined); setPending(undefined); setRemove(false); setMismatch(false);
  }

  return <div className={styles.card} data-work-device="">
    {device && <strong>등록 PC · 작업함에 결과 저장</strong>}
    {active === undefined && device === undefined && <small>현재 탭에서 작성합니다. 다른 기기에서도 결과를 보려면 PC를 등록하세요.</small>}
    {pending ? <>
      <strong>등록 번호 {pending.code}</strong>
      <small>5분 안에 이 PC의 확인창과 번호를 대조하세요. 등록하면 이전 PC의 실행 권한이 종료됩니다.</small>
    </> : active === null ? <small>등록한 PC가 없습니다. 이 PC의 보안 저장소에 기기 키를 보관합니다.</small> :
      active && !device && !remove && <small>{mismatch ? "다른 PC가 등록되어 있습니다." : "등록한 PC의 연결을 확인해 주세요."}</small>}
    {remove && <small>이 PC의 실행 권한을 해제합니다. 기존 문서 카드는 유지됩니다.</small>}
    <div className={styles.line}>
      {pending ? <button type="button" disabled={busy} onClick={() => perform(confirm)}>PC에서 번호 확인</button> :
        remove ? <button type="button" disabled={busy} onClick={() => perform(revoke)}>등록 해제 확인</button> : <>
          {active !== null && !device && <button type="button" disabled={busy} onClick={() => perform(check)}>등록 PC 사용</button>}
          {(active === null || mismatch) && <button type="button" disabled={busy} onClick={() => perform(enroll)}>
            {mismatch ? "이 PC로 교체" : "이 PC 등록"}</button>}
          {active && <button type="button" disabled={busy} onClick={() => { select(null); setRemove(true); }}>등록 해제</button>}
        </>}
      {(device !== undefined || active !== undefined) && <button type="button" disabled={busy} onClick={reset}>현재 탭에서만 작성</button>}
    </div>
  </div>;
}
