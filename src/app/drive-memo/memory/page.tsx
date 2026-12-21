"use client";

import Link from "next/link";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { SESSION_EXPIRY_COOKIE } from "@/lib/auth/cookieNames";
import { GoogleIcon } from "../../components/brandIcons";
import { UiIcon } from "../../components/UiIcon";
import { errors, type Issue } from "../editor";
import { inspectMemory, loadMemory, type Action, type MemoryView } from "./memoryClient";
import PersonalizationControls from "./PersonalizationControls";
import PreferenceList from "./PreferenceList";
import styles from "../page.module.css";
import local from "./memory.module.css";

const messages: Record<Issue, string> = {
  ...errors,
  account: "이 창에서 사용하던 계정과 일치하지 않습니다. 원래 계정으로 다시 로그인해 주세요.",
  changed: "동의 상태가 변경되었습니다. 다시 열고 확인해 주세요.",
  scope: "AI 기억을 저장하려면 내 Drive에 연결해 주세요.",
  conflict: "최신 저장본을 확인해야 합니다. 다시 열어 내용을 확인하고 수정할 항목을 새로 승인해 주세요.",
  permission: "기억 파일의 접근 권한과 공유 상태를 확인한 뒤 다시 열어 주세요.",
  invalid: "선호와 유효기간을 확인한 뒤 다시 승인해 주세요.",
  unavailable: "AI 기억을 확인할 수 없습니다. 잠시 후 다시 열어 주세요.",
};

export default function DriveMemoryPage() {
  const [view, setView] = useState<MemoryView>({});
  const [busy, setBusy] = useState<string | null>("확인 중");
  const [consent, setConsent] = useState(false);
  const [revoking, setRevoking] = useState(false);
  const [personalizationRefresh, setPersonalizationRefresh] = useState(0);
  const owner = useRef<string | undefined>(undefined);
  const request = useRef<AbortController | null>(null);
  const channel = useRef<BroadcastChannel | null>(null);
  const { status, records, issue } = view;

  function lock(reason?: Issue) {
    request.current?.abort();
    request.current = null;
    flushSync(() => {
      setView({ issue: reason });
      setBusy(null);
      setConsent(false);
      setRevoking(false);
    });
  }

  async function perform(action: Action, oauth?: Issue) {
    if (document.hidden || request.current || (action === "enable" && !consent) ||
        (action === "disable" && !revoking)) {
      return;
    }
    const controller = new AbortController();
    request.current = controller;
    setBusy(action === "open" ? "확인 중" : typeof action === "object" ? "저장 중" : "동의 상태 변경 중");
    setView({});
    try {
      const result = await loadMemory(view, action, controller.signal, owner.current);
      if (controller.signal.aborted || document.hidden) { return; }
      if (result.status) { owner.current = result.status.owner; }
      if (action !== "open" && (result.saved || result.status?.epoch !== status?.epoch)) {
        channel.current?.postMessage("memory-changed");
      }
      setView(oauth && !result.issue && !result.status?.connected ? { ...result, issue: oauth } : result);
      setConsent(false);
      setRevoking(false);
      setBusy(null);
    } finally {
      if (request.current === controller) { request.current = null; }
    }
  }

  const refresh = useEffectEvent((initial = false) => {
    const code = initial && new URLSearchParams(window.location.search).get("error");
    const oauth = code && ["denied", "account", "scope", "expired", "unavailable"].includes(code);
    void perform("open", oauth ? code as Issue : undefined);
  });

  useEffect(() => {
    let active = true;
    queueMicrotask(() => { if (active) { refresh(true); } });
    const conceal = () => lock();
    const resume = () => {
      conceal();
      if (!document.hidden) { refresh(); }
    };
    const restore = (event: PageTransitionEvent) => {
      if (event.persisted) { resume(); }
    };
    const cookies = (event: CookieChangeEvent) => {
      if (event.deleted.some(entry => entry.name === SESSION_EXPIRY_COOKIE)) {
        lock("auth");
      } else if (event.changed.some(entry => entry.name === SESSION_EXPIRY_COOKIE)) {
        resume();
      }
    };
    const updates = typeof BroadcastChannel !== "undefined" ? new BroadcastChannel("ct-drive-memo") : null;
    channel.current = updates;
    if (updates) {
      updates.onmessage = event => {
        if (event.data === "logout") {
          lock("auth");
        } else if (event.data === "personalization-changed") {
          setPersonalizationRefresh(value => value + 1);
        } else if (event.data === "disconnect" || event.data === "memory-changed") {
          resume();
        }
      };
    }
    window.cookieStore?.addEventListener("change", cookies);
    document.addEventListener("visibilitychange", resume);
    window.addEventListener("pagehide", conceal);
    window.addEventListener("pageshow", restore);
    return () => {
      active = false;
      request.current?.abort();
      request.current = null;
      updates?.close();
      channel.current = null;
      window.cookieStore?.removeEventListener("change", cookies);
      document.removeEventListener("visibilitychange", resume);
      window.removeEventListener("pagehide", conceal);
      window.removeEventListener("pageshow", restore);
    };
  }, []);

  const expires = records?.expires;
  const version = records?.version;
  useEffect(() => {
    if (!status) { return; }
    const controller = new AbortController();
    let checking = false;
    async function check() {
      if (!status || document.hidden || checking || request.current) { return; }
      checking = true;
      const changed = await inspectMemory(status, controller.signal, version);
      checking = false;
      if (changed && !controller.signal.aborted && !request.current) {
        lock(changed);
      }
    }
    const timer = window.setInterval(check, 60000);
    window.addEventListener("focus", check);
    let expiry: number | undefined;
    if (expires) {
      const expire = () => {
        if (expires > Date.now()) {
          expiry = window.setTimeout(expire, Math.min(expires - Date.now(), 2147483647));
        } else {
          lock();
          refresh();
        }
      };
      expiry = window.setTimeout(expire, Math.min(expires - Date.now(), 2147483647));
    }
    return () => {
      controller.abort();
      window.clearInterval(timer);
      window.clearTimeout(expiry);
      window.removeEventListener("focus", check);
    };
  }, [status, expires, version]);

  const connect = status && (!status.connected || issue === "expired" || issue === "scope");
  return (
    <main className={styles.page}>
      <Link className={styles.back} href="/" prefetch={false}>
        <span aria-hidden="true">←</span> CoffeeTide
      </Link>
      <header className={styles.heading}>
        <div className={styles.titleRow}>
          <h1>Drive AI 기억</h1>
          {status && (
            <nav className={styles.sections} aria-label="개인 Drive">
              <Link className={styles.switcher} href="/drive-memo" prefetch={false}>개인 메모 →</Link>
              <Link className={styles.switcher} href="/drive-memo/profile" prefetch={false}>개인 프로필 →</Link>
            </nav>
          )}
        </div>
        <p>내가 직접 고른 답변 형식과 길이, 말투를 내 Google Drive에 보관합니다.</p>
      </header>
      <section className={styles.paper} aria-label="AI 기억" aria-busy={!!busy}>
        <div className={styles.toolbar}>
          <span className={styles.status} role="status">
            <UiIcon name={busy ? "refresh" : view.saved ? "check" : "brain"} size={18} />
            {busy || (view.saved ? "Drive에 저장됨" : !status ? "확인 필요" :
              status.enabled ? "저장·조회 동의함" : "AI 기억 꺼짐")}
          </span>
          <div className={styles.actions}>
            <button type="button" disabled={!!busy || revoking} onClick={() => void perform("open")}>
              <UiIcon name="refresh" size={16} />다시 열기
            </button>
            {status?.enabled && (
              <button type="button" disabled={!!busy} aria-expanded={revoking}
                onClick={() => setRevoking(!revoking)}>동의 철회</button>
            )}
          </div>
        </div>
        {issue && !busy && <p className={styles.notice} role="alert">{messages[issue]}</p>}
        {issue === "auth" && <Link href="/" className={styles.primary} prefetch={false}>로그인하기</Link>}
        {revoking && status?.enabled && (
          <div className={styles.prompt}>
            <strong>모든 기기에서 AI 기억 저장·조회 동의를 철회할까요?</strong>
            <p>답변 개인화에도 이 기억을 더 이상 쓰지 않습니다. 기존 파일은 Drive에 남지만 다시 동의해도 이전 항목은 표시되지 않습니다. 메모와 프로필은 유지됩니다.</p>
            <div className={styles.actions}>
              <button type="button" disabled={!!busy} onClick={() => setRevoking(false)}>취소</button>
              <button type="button" className={styles.primary} disabled={!!busy}
                onClick={() => void perform("disable")}>철회 확인</button>
            </div>
          </div>
        )}
        {connect && !revoking && (
          <div className={local.gate}>
            <h2>내 Drive 연결</h2>
            <p>CoffeeTide에 로그인한 Google 계정으로 연결해 주세요. AI 기억 동의는 별도로 관리합니다.</p>
            <form action="/api/drive-memo/connect" method="post">
              <input type="hidden" name="owner" value={status.owner} />
              <input type="hidden" name="section" value="memory" />
              <button className={styles.primary} type="submit" disabled={!!busy}>
                <span className={styles.google} aria-hidden="true"><GoogleIcon size={16} /></span>Google Drive 연결
              </button>
            </form>
          </div>
        )}
        {status && !status.enabled && !connect && (
          <div className={local.gate}>
            <h2>기억할 항목을 직접 선택하세요</h2>
            <p>항목마다 내용과 유효기간을 승인하면 개인 Drive에 버전별로 저장합니다. 답변 개인화에는 별도 동의가 필요합니다.</p>
            <p>기존 자료를 가져오지 않습니다. 동의를 철회하면 이전 항목은 다시 열리지 않으며 파일은 Drive에 남습니다.</p>
            <label className={local.check}>
              <input type="checkbox" autoComplete="off" checked={consent} disabled={!!busy}
                onChange={event => setConsent(event.target.checked)} />
              저장·조회에 동의
            </label>
            <button type="button" className={styles.primary} disabled={!!busy || !consent}
              onClick={() => void perform("enable")}>AI 기억 켜기</button>
          </div>
        )}
        {status?.enabled && records && !revoking && (
          <PreferenceList key={records.version} items={records.items} disabled={!!busy}
            onApprove={selection => void perform({ selection, approved: true })} />
        )}
      </section>
      {status && !busy && !revoking && (
        <PersonalizationControls key={`${status.owner}:${status.connection}:${status.epoch}:${version}:${personalizationRefresh}`}
          status={status} records={records}
          onChanged={() => channel.current?.postMessage("personalization-changed")} />
      )}
      <p className={styles.hint}><strong>외부 AI 전송 차단</strong> · 이 시범 기능은 승인된 제공자와 보관 조건이 없어 Drive 기억을 외부 AI에 보내지 않습니다. 전송하려면 별도 동의가 필요합니다.</p>
      <p className={styles.hint}>이 기억은 검색·추천에 쓰지 않습니다. 기존 개인화 설정은 유지됩니다.</p>
    </main>
  );
}
