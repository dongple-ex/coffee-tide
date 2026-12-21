"use client";

import Link from "next/link";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { SESSION_EXPIRY_COOKIE } from "@/lib/auth/cookieNames";
import { GoogleIcon } from "../components/brandIcons";
import { UiIcon } from "../components/UiIcon";
import styles from "./page.module.css";

const MAX_LENGTH = 16000;
const errors = {
  denied: "Drive 연결을 취소했습니다. 기존 로그인과 설정은 그대로 유지됩니다.",
  disabled: "현재 이 계정에서는 시범 기능을 사용할 수 없습니다.",
  auth: "로그인이 필요합니다. CoffeeTide에 로그인한 뒤 다시 시도해 주세요.",
  account: "현재 계정으로 이 메모에 접근할 수 없습니다. 로그인한 계정을 확인해 주세요.",
  expired: "Drive 연결이 만료되었습니다. 같은 Google 계정으로 다시 연결해 주세요.",
  scope: "개인 메모를 저장하려면 Drive 접근 권한이 필요합니다.",
  conflict: "Drive의 메모가 변경되었습니다. 초안을 내보낸 뒤 최신 메모를 다시 열어 주세요.",
  permission: "메모 접근 권한을 확인할 수 없습니다. 권한을 복구한 뒤 다시 열어 주세요.",
  quota: "Drive 저장 공간이 부족합니다. 공간을 확보한 뒤 다시 저장해 주세요.",
  retry: "요청을 완료하지 못했습니다. 잠시 후 다시 시도해 주세요.",
  invalid: "메모 내용을 확인해 주세요. 공백만 입력하거나 16,000자를 넘기면 저장할 수 없습니다.",
  unavailable: "Drive 개인 메모에 연결할 수 없습니다. 잠시 후 다시 시도해 주세요.",
};

type Issue = keyof typeof errors;
const permissionIssues = {
  sharing: "전용 폴더나 파일에 소유자 외의 권한이 있습니다. 공유 상태를 확인해 주세요.",
  inherited: "전용 폴더나 파일의 직접 소유 권한을 확인하지 못했습니다. 상위 폴더의 권한을 확인해 주세요.",
  missing: "Drive에서 소유자의 권한 목록을 받지 못했습니다. 연결을 확인해 주세요.",
  signature: "같은 이름의 폴더를 이 계정의 전용 폴더로 확인할 수 없습니다.",
};
type Memo = {
  owner: string;
  ticket: string;
  version: string | null;
  text: string;
  draft: string;
  blocked?: "conflict" | "permission" | "expired";
};
type Action = "open" | "save" | "resume";
type View = { memo?: Memo; issue?: Issue; detail?: string; busy?: Action; locked?: boolean; disconnected?: boolean };

class MemoFailure extends Error {
  constructor(readonly issue: Issue, readonly detail?: string) {
    super(issue);
  }
}

async function requestMemo(signal: AbortSignal, status: boolean, save?: Memo) {
  const response = await fetch(status ? "/api/drive-memo/status" : "/api/drive-memo", {
    cache: "no-store",
    signal,
    ...(save && {
      method: "PUT",
      headers: { "Content-Type": "application/json", "X-CoffeeTide-Memo": "1" },
      body: JSON.stringify({ text: save.draft, version: save.version, ticket: save.ticket }),
    }),
  });
  const fallback = response.status === 401 ? "auth" : response.status === 403 ? "account" : "unavailable";
  const data = await response.json().catch(() => {
    throw new MemoFailure(fallback);
  });
  if (!response.ok) {
    const issue = typeof data?.error === "string" && Object.hasOwn(errors, data.error) ? data.error : fallback;
    const detail = issue === "permission" && typeof data?.detail === "string" && Object.hasOwn(permissionIssues, data.detail)
      ? permissionIssues[data.detail as keyof typeof permissionIssues] : undefined;
    throw new MemoFailure(issue, detail);
  }
  return data;
}

function exportDraft(text: string) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }));
  link.download = "CoffeeTide-개인메모.txt";
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

export default function DriveMemoPage() {
  const [view, setView] = useState<View>({ busy: "open" });
  const request = useRef<AbortController | null>(null);
  const { memo, busy, issue, locked } = view;
  const dirty = !!memo && memo.draft !== memo.text;
  const invalid = !!memo && (!memo.draft.trim() || memo.draft.length > MAX_LENGTH);
  const canSave = dirty && !invalid && !memo.blocked && !locked && !busy;

  async function perform(action: Action, oauthError?: Issue) {
    if (request.current || (action === "save" && !canSave)) {
      return;
    }
    if (action === "open" && dirty && !window.confirm("저장하지 않은 초안을 버리고 Drive에서 다시 열까요? 초안을 보관하려면 취소 후 내보내세요.")) {
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    request.current = controller;
    const resume = action === "resume" && !!memo;
    let verified = !resume;
    setView({ ...view, busy: action, locked: resume || locked });
    try {
      if (memo) {
        const status = await requestMemo(signal, true);
        if (signal.aborted) {
          return;
        }
        if (status?.enabled !== true) {
          throw new MemoFailure("disabled");
        }
        if (status.owner !== memo.owner) {
          throw new MemoFailure("account");
        }
        verified = true;
        if (resume && memo.blocked === "permission") {
          setView({ memo, issue: "permission" });
          return;
        }
        if (status.connected !== true) {
          throw new MemoFailure("expired");
        }
        if (resume && !memo.blocked && (!issue || ["quota", "retry", "invalid"].includes(issue))) {
          setView({ memo, issue });
          return;
        }
      }
      const data = await requestMemo(signal, false, action === "save" ? memo : undefined);
      if (signal.aborted) {
        return;
      }
      if (data?.connected === false) {
        if (memo) {
          throw new MemoFailure("expired");
        }
        setView({ issue: oauthError, disconnected: true });
        return;
      }
      if (data?.connected !== true || typeof data.owner !== "string" || !data.owner ||
          typeof data.ticket !== "string" || !data.ticket || typeof data.text !== "string" ||
          (data.version !== null && typeof data.version !== "string")) {
        throw new MemoFailure("unavailable");
      }
      if (memo && data.owner !== memo.owner) {
        throw new MemoFailure("account");
      }
      if (action === "save" && (data.version === null || data.text !== memo?.draft)) {
        throw new MemoFailure("retry");
      }
      if (resume && dirty && memo.version !== data.version && memo.draft !== data.text) {
        throw new MemoFailure("conflict");
      }
      const draft = resume && dirty ? memo.draft : data.text;
      setView({ memo: { text: data.text, version: data.version, ticket: data.ticket, owner: data.owner, draft }, issue: oauthError });
    } catch (error) {
      if (signal.aborted) {
        return;
      }
      const failure = error instanceof MemoFailure ? error.issue : "unavailable";
      const code = oauthError && failure === "expired" ? oauthError : failure;
      const block = code === "permission" || memo?.blocked === "permission" ? "permission"
        : code === "conflict" ? "conflict"
        : code === "expired" || code === "scope" ? "expired" : memo?.blocked;
      const hide = !verified || ["auth", "disabled", "account", "permission"].includes(code);
      setView({ memo: memo && { ...memo, blocked: block }, issue: code, locked: hide,
        detail: error instanceof MemoFailure ? error.detail : undefined });
    } finally {
      if (request.current === controller) {
        request.current = null;
      }
    }
  }

  const start = useEffectEvent(() => {
    const code = new URLSearchParams(window.location.search).get("error");
    const oauth = code && ["denied", "account", "scope", "expired", "unavailable"].includes(code);
    void perform("open", oauth ? code as Issue : undefined);
  });
  const resume = useEffectEvent(() => void perform("resume"));
  const onKey = useEffectEvent((event: KeyboardEvent) => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
      event.preventDefault();
      if (!event.repeat && !event.isComposing) {
        void perform("save");
      }
    }
  });

  useEffect(() => {
    let active = true;
    queueMicrotask(() => {
      if (active) {
        start();
      }
    });
    function lock(logout = false) {
      request.current?.abort();
      request.current = null;
      flushSync(() => setView((current) => ({
        ...current,
        busy: undefined,
        locked: true,
        issue: logout ? "auth" : current.busy === "save" ? "retry" : current.issue,
      })));
    }
    const conceal = () => lock();
    const visibility = () => document.hidden ? conceal() : resume();
    const restore = (event: PageTransitionEvent) => {
      if (event.persisted) {
        resume();
      }
    };
    const channel = typeof BroadcastChannel !== "undefined" ? new BroadcastChannel("ct-drive-memo") : null;
    if (channel) {
      channel.onmessage = (event) => {
        if (event.data === "logout") {
          lock(true);
        }
      };
    }
    const cookiesChanged = (event: CookieChangeEvent) => {
      if (event.deleted.some(({ name }) => name === SESSION_EXPIRY_COOKIE)) {
        lock(true);
      } else if (event.changed.some(({ name }) => name === SESSION_EXPIRY_COOKIE)) {
        conceal();
        if (!document.hidden) {
          resume();
        }
      }
    };
    window.cookieStore?.addEventListener("change", cookiesChanged);
    window.addEventListener("keydown", onKey);
    window.addEventListener("pagehide", conceal);
    window.addEventListener("pageshow", restore);
    document.addEventListener("visibilitychange", visibility);
    return () => {
      active = false;
      request.current?.abort();
      request.current = null;
      channel?.close();
      window.cookieStore?.removeEventListener("change", cookiesChanged);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("pagehide", conceal);
      window.removeEventListener("pageshow", restore);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, []);

  useEffect(() => {
    if (!dirty) {
      return;
    }
    function warn(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = true;
    }
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const editor = !locked && !!memo;
  const connect = !busy && (view.disconnected || issue === "denied" || issue === "expired" || issue === "scope");
  const status = busy === "save" ? "저장 중" : busy ? "다시 여는 중"
    : memo?.blocked === "permission" ? "본문 접근 제한"
    : dirty ? "저장하지 않음" : memo?.version === null ? "새 메모" : "Drive에 저장됨";
  const connectForm = (
    <form action="/api/drive-memo/connect" method="post" target={memo ? "_blank" : undefined} rel="noopener">
      <button className={styles.primary} type="submit">
        <span className={styles.google} aria-hidden="true"><GoogleIcon size={16} /></span>
        {memo ? "Drive 다시 연결" : "Google Drive 연결"}
      </button>
    </form>
  );

  return (
    <main className={styles.page}>
      <Link className={styles.back} href="/" prefetch={false} onNavigate={(event) => {
        if (dirty && !window.confirm("저장하지 않은 초안을 버리고 나갈까요? 보관하려면 취소 후 내보내세요.")) {
          event.preventDefault();
        }
      }}>
        <span aria-hidden="true">←</span> CoffeeTide
      </Link>
      <header className={styles.heading}>
        <h1>Drive 개인 메모</h1>
        <p>기존 메모장과 별도로 Google Drive에 메모 한 건을 저장합니다.</p>
      </header>
      <section className={styles.paper} aria-label="개인 메모" aria-busy={!!busy}>
        {editor ? (
          <>
            <div className={styles.toolbar}>
              <span className={styles.status} role="status">
                <UiIcon name={busy ? "refresh" : dirty || memo.version === null ? "pencil" : "check"} size={16} />
                {status}
              </span>
              <div className={styles.actions}>
                <button type="button" onClick={() => void perform("open")} disabled={!!busy}>
                  <UiIcon name="refresh" size={16} />다시 열기
                </button>
                <button type="button" onClick={() => exportDraft(memo.draft)} disabled={!memo.draft || (memo.blocked === "permission" && !dirty)}>
                  <UiIcon name="download" size={16} />내보내기
                </button>
              </div>
            </div>
            {issue && !busy && <p className={styles.notice} role="alert">{errors[issue]}</p>}
            {(memo.blocked === "expired" || issue === "expired" || issue === "scope") && !busy && (
              <div className={styles.actions}>
                {connectForm}
                <button type="button" onClick={() => void perform("resume")}>연결 확인</button>
              </div>
            )}
            {memo.blocked !== "permission" && (
              <>
                <textarea
                  className={styles.editor}
                  aria-label="메모 내용"
                  aria-describedby="memo-count"
                  aria-invalid={dirty && invalid}
                  placeholder="기억하고 싶은 내용을 적어 보세요."
                  value={memo.draft}
                  readOnly={!!busy}
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(event) => setView({
                    memo: { ...memo, draft: event.target.value },
                    issue: memo.blocked ? issue : undefined,
                  })}
                />
                <div className={styles.footer}>
                  <span id="memo-count" className={dirty && invalid ? styles.invalid : undefined}>
                    {dirty && !memo.draft.trim() ? "공백 외에 한 글자 이상 입력해 주세요." : `${memo.draft.length.toLocaleString("ko-KR")} / 16,000자`}
                    {memo.draft.length > MAX_LENGTH && " · 글자 수를 줄여 주세요."}
                  </span>
                  <button type="button" className={styles.primary} disabled={!canSave} onClick={() => void perform("save")} aria-keyshortcuts="Control+S Meta+S">
                    {busy === "save" ? "저장 중" : "저장"}
                  </button>
                </div>
              </>
            )}
          </>
        ) : (
          <div className={styles.welcome}>
            <span className={styles.symbol}><UiIcon name={busy ? "refresh" : "chapters"} size={32} /></span>
            {busy ? <p role="status">{busy === "resume" ? "계정을 확인하는 중입니다." : "메모를 불러오는 중입니다."}</p> : (
              <>
                {issue ? <p role="alert">{view.detail ?? errors[issue]}</p> : (
                  <>
                    <h2>내 Drive에서 이어 쓰기</h2>
                    <p>로그인한 Google 계정으로 연결해 주세요.<br />기존 메모와 설정은 그대로 유지됩니다.</p>
                    <p>저장할 때마다 내 Drive의 전용 폴더에 새 텍스트 파일로 버전을 보관합니다. 이 폴더와 파일은 공유하지 마세요.</p>
                  </>
                )}
                <div className={styles.actions}>
                  {connect && connectForm}
                  {issue === "auth" && <Link className={styles.primary} href="/" target="_blank" rel="noopener" prefetch={false}>로그인하기</Link>}
                  {issue && (!connect || memo) && (
                    <button type="button" onClick={() => void perform("resume")}>
                      {issue === "permission" && dirty ? "초안 내보내기 전 본인 확인" : "다시 시도"}
                    </button>
                  )}
                </div>
              </>
            )}
          </div>
        )}
      </section>
      {editor && <p className={styles.hint}>초안은 이 창에서만 유지됩니다. 창을 닫기 전에 저장하거나 텍스트 파일로 내보내세요.</p>}
    </main>
  );
}
