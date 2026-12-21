"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { parseProfile } from "@/lib/driveMemo/profile";
import { clearDraft, disableDrafts, draftEnabled, enableDrafts, listDrafts, saveDraft,
  type DraftEntry, type DraftScope } from "./draftStore";
import type { Memo } from "./editor";
import styles from "./page.module.css";

type Props = {
  kind: DraftScope["kind"];
  memo: Memo;
  disabled: boolean;
  tabId: string;
  cleanups: number;
  onRestore: (entry: DraftEntry) => void;
};

type LocalState = {
  enabled: boolean;
  secret?: string;
  candidates: DraftEntry[];
  problem?: boolean;
};

async function unlock(scope: DraftScope, connection: string, signal: AbortSignal) {
  const res = await fetch("/api/drive-memo/draft-key", {
    method: "POST", cache: "no-store", signal,
    headers: { "Content-Type": "application/json", "X-CoffeeTide-Memo": "1" },
    body: JSON.stringify({ ...scope, connection }),
  });
  if (!res.ok) { throw new Error("초안 소유자를 확인하지 못했습니다."); }
  const { secret } = await res.json();
  if (typeof secret !== "string" || secret.length < 32) { throw new Error("복구 정보를 확인하지 못했습니다."); }
  return secret;
}

export default function DraftRecovery({ kind, memo, disabled, tabId, cleanups, onRestore }: Props) {
  const { owner, connection, draft, text, version, comparing, recovered } = memo;
  const snapshot = useMemo(() => ({ draft, version: comparing ? null : version, recovered }),
    [draft, version, comparing, recovered]);
  const [local, setLocal] = useState<LocalState | null>(null);
  const [recorded, setRecorded] = useState<{ snapshot: typeof snapshot; failed?: boolean }>();
  const [revision, setRevision] = useState(0);
  const [working, setWorking] = useState(false);
  const [consent, setConsent] = useState(false);
  const [failed, setFailed] = useState(false);
  const request = useRef<AbortController | null>(null);
  const last = useRef(0);
  const label = kind === "profile" ? "프로필" : "메모";
  const dirty = draft !== text;
  const secret = local?.secret;
  const blocked = disabled || working;
  const pending = recorded?.snapshot !== snapshot;
  const candidates = local?.candidates.filter(entry => entry.id !== tabId && entry.draft !== text) ?? [];

  useEffect(() => {
    const scope = { owner, kind };
    const controller = new AbortController();
    const { signal } = controller;
    async function load() {
      let enabled = false;
      try {
        enabled = await draftEnabled(scope);
        const secret = enabled ? await unlock(scope, connection, signal) : undefined;
        const candidates = secret ? await listDrafts(scope, secret) : [];
        if (!signal.aborted) { setLocal({ enabled, secret, candidates }); }
      } catch {
        if (!signal.aborted) { setLocal({ enabled, candidates: [], problem: true }); }
      }
    }
    void load();
    const channel = typeof BroadcastChannel === "undefined" ? undefined : new BroadcastChannel("ct-drive-drafts");
    if (channel) {
      channel.onmessage = event => {
        if (event.data?.owner === owner && event.data.kind === kind) {
          setLocal(null);
          setConsent(false);
          setRevision(value => value + 1);
        }
      };
    }
    return () => {
      controller.abort();
      request.current?.abort();
      channel?.close();
    };
  }, [connection, kind, owner, revision, cleanups]);

  useEffect(() => {
    if (!secret) { return; }
    let active = true;
    const scope = { owner, kind };
    const updatedAt = Math.max(Date.now(), last.current + 1);
    last.current = updatedAt;
    const task = dirty
      ? saveDraft(scope, secret, { id: tabId, ...snapshot, updatedAt })
      : clearDraft(scope, tabId);
    void task.then(() => {
      if (active) { setRecorded({ snapshot }); }
    }, () => {
      if (active) { setRecorded({ snapshot, failed: true }); }
    });
    return () => { active = false; };
  }, [owner, kind, tabId, dirty, snapshot, secret]);

  async function action(mode: "enable" | "disable" | "recover", entry?: DraftEntry) {
    if (request.current || blocked || document.hidden) { return; }
    const controller = new AbortController();
    request.current = controller;
    const scope = { owner, kind };
    setWorking(true);
    setFailed(false);
    try {
      const verified = await unlock(scope, connection, controller.signal);
      if (controller.signal.aborted || document.hidden) { return; }
      if (mode === "recover" && entry) {
        const rows = await listDrafts(scope, verified);
        const fresh = rows.find(row => row.id === entry.id && row.updatedAt === entry.updatedAt);
        if (!fresh || fresh.draft !== entry.draft || (kind === "profile" && !parseProfile(fresh.draft))) {
          throw new Error("복구 후보가 변경되었습니다.");
        }
        if (!controller.signal.aborted && !document.hidden) { onRestore(fresh); }
      } else {
        if (mode === "disable") { await disableDrafts(scope); }
        else { await enableDrafts(scope); }
        if (typeof BroadcastChannel !== "undefined") {
          const channel = new BroadcastChannel("ct-drive-drafts");
          channel.postMessage(scope);
          channel.close();
        }
        setLocal(null);
        setRecorded(undefined);
        setConsent(false);
        setRevision(value => value + 1);
      }
    } catch {
      if (!controller.signal.aborted) { setFailed(true); }
    } finally {
      request.current = null;
      setWorking(false);
    }
  }

  const message = !local ? "복구 설정 확인 중" : local.problem || recorded?.failed && !pending
    ? "이 기기에 초안을 보관하지 못했습니다. 창을 닫기 전에 저장하거나 내보내세요."
    : !local.enabled ? "초안은 이 창에서만 유지됩니다."
    : dirty ? pending ? "기기에 초안 기록 중" : "이 기기에 초안 보관됨 · Drive 미저장"
    : "이 기기에서 초안 복구 켜짐";

  return (
    <aside className={styles.recovery} aria-label="기기 초안 복구">
      {!!candidates.length && !dirty && (
        <div className={styles.candidates}>
          <strong>이 기기에 저장하지 않은 초안이 있습니다.</strong>
          <p>복구해도 Drive에는 직접 저장할 때만 반영됩니다.</p>
          {candidates.map(entry => (
            <button key={entry.id} type="button" disabled={blocked} onClick={() => void action("recover", entry)}>
              {new Date(entry.updatedAt).toLocaleString("ko-KR")} · 초안 복구
            </button>
          ))}
        </div>
      )}
      <div className={styles.recoveryBar}>
        <span role="status">{message}</span>
        {local && (
          <div className={styles.actions}>
            {(failed || local.problem || recorded?.failed) && (
              <button type="button" disabled={blocked} onClick={() => {
                setLocal(null);
                setRecorded(undefined);
                setFailed(false);
                setRevision(value => value + 1);
              }}>복구 다시 확인</button>
            )}
            <button type="button" disabled={blocked} aria-expanded={consent} onClick={() => setConsent(!consent)}>
              {local.enabled ? "초안 복구 끄기" : "초안 복구 켜기"}
            </button>
          </div>
        )}
      </div>
      {consent && local && (
        <div className={styles.prompt}>
          <strong>{local.enabled ? "이 브라우저에서 복구를 끌까요?" : "개인 기기에서만 사용하세요."}</strong>
          <p>{local.enabled
            ? `이 계정의 ${label} 복구용 키와 이 브라우저에 보관한 해당 초안을 모두 지웁니다. Drive 파일과 현재 편집 내용은 유지됩니다.`
            : `이 브라우저에 이 계정의 ${label} 초안을 암호화해 보관합니다. 재시작 후 같은 계정과 Drive 연결이 필요합니다. 저장하거나 복구를 끌 때까지 보관하며 브라우저 데이터 삭제 시 사라집니다.`}</p>
          <div className={styles.actions}>
            <button type="button" disabled={blocked} onClick={() => setConsent(false)}>취소</button>
            <button type="button" disabled={blocked} className={styles.primary}
              onClick={() => void action(local.enabled ? "disable" : "enable")}>
              {local.enabled ? "기기 초안 지우고 끄기" : "동의하고 켜기"}
            </button>
          </div>
        </div>
      )}
      {failed && <p role="alert">계정과 초안 상태를 다시 확인해 주세요. 현재 편집 내용은 유지됩니다.</p>}
    </aside>
  );
}
