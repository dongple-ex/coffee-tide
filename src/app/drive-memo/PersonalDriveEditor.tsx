"use client";

import Link from "next/link";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { SESSION_EXPIRY_COOKIE } from "@/lib/auth/cookieNames";
import { isValidProfile, parseProfile } from "@/lib/driveMemo/profile";
import { clearDraft, type DraftEntry, type DraftScope } from "./draftStore";
import DraftRecovery from "./DraftRecovery";
import ProfileFields from "./ProfileFields";
import { GoogleIcon } from "../components/brandIcons";
import { UiIcon } from "../components/UiIcon";
import { canSave, connectionProblem, disconnected, errors, MAX_LENGTH, runAction, type Action, type Issue, type View } from "./editor";
import styles from "./page.module.css";

function exportDraft(text: string, profile: boolean) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([text], { type: profile ? "application/json" : "text/plain;charset=utf-8" }));
  link.download = profile ? "CoffeeTide-개인프로필.json" : "CoffeeTide-개인메모.txt";
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

export default function PersonalDriveEditor({ kind }: { kind: DraftScope["kind"] }) {
  const profile = kind === "profile";
  const label = profile ? "개인 프로필" : "개인 메모";
  const [tabId] = useState(() => crypto.randomUUID());
  const [view, setView] = useState<View>({ busy: "open" });
  const [cleanupFailed, setCleanupFailed] = useState(false);
  const [cleanups, setCleanups] = useState(0);
  const request = useRef<AbortController | null>(null);
  const notifications = useRef<BroadcastChannel | null>(null);
  const { memo, busy, issue, locked } = view;
  const dirty = !!memo && memo.draft !== memo.text;
  const fields = profile && memo ? parseProfile(memo.draft) : null;
  const invalid = !!memo && (profile ? !fields || !isValidProfile(fields)
    : !memo.draft.trim() || memo.draft.length > MAX_LENGTH);

  function restore(entry: DraftEntry) {
    if (!memo || request.current || document.hidden) { return; }
    setView(current => {
      const target = current.memo;
      if (!target || target !== memo || current.locked || current.busy || target.draft !== target.text) {
        return current;
      }
      const recovered = [{ id: entry.id, updatedAt: entry.updatedAt }, ...(entry.recovered ?? [])];
      return { memo: { ...target, recovered, draft: entry.draft, comparing: target.version !== entry.version } };
    });
  }

  function edit(draft: string) {
    if (!memo) { return; }
    setView({ memo: { ...memo, draft, recovered: draft === memo.text ? undefined : memo.recovered } });
  }

  async function perform(action: Action, oauthError?: Issue) {
    if (request.current || document.hidden || (action === "save" && !canSave(view, profile))) {
      return;
    }
    const controller = new AbortController();
    request.current = controller;
    const conceal = action === "resume" || action === "disconnect" || locked;
    setView({ ...view, busy: action, locked: conceal });
    try {
      const result = await runAction(view, action, controller.signal, oauthError, text => exportDraft(text, profile), profile);
      if (!controller.signal.aborted && !document.hidden) {
        setView(result);
        if (action === "save" && memo && result.memo?.text === memo.draft &&
            !result.issue && !result.locked && memo.recovered) {
          const scope = { owner: memo.owner, kind };
          void Promise.all(memo.recovered.map(entry => clearDraft(scope, entry.id, entry.updatedAt)))
            .then(() => setCleanups(count => count + 1), () => setCleanupFailed(true));
        }
        if (action === "disconnect" && result.issue === "paused") {
          notifications.current?.postMessage("disconnect");
        }
      }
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
      if (active && !document.hidden) {
        start();
      }
    });
    function lock(reason?: Issue) {
      request.current?.abort();
      request.current = null;
      flushSync(() => setView((current) => ({
        ...current,
        busy: undefined,
        binding: undefined,
        confirming: false,
        locked: true,
        issue: reason ?? (current.busy === "save" ? "retry" : current.issue),
        disconnected: reason === "paused",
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
    notifications.current = channel;
    if (channel) {
      channel.onmessage = (event) => {
        if (event.data === "logout") {
          lock("auth");
        } else if (event.data === "disconnect") {
          lock("paused");
        }
      };
    }
    const cookiesChanged = (event: CookieChangeEvent) => {
      if (event.deleted.some(({ name }) => name === SESSION_EXPIRY_COOKIE)) {
        lock("auth");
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
      notifications.current = null;
      channel?.close();
      window.cookieStore?.removeEventListener("change", cookiesChanged);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("pagehide", conceal);
      window.removeEventListener("pageshow", restore);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, []);

  const watchOwner = !locked ? memo?.owner : undefined;
  const watchConnection = !locked ? memo?.connection : undefined;
  useEffect(() => {
    if (!watchOwner || !watchConnection) {
      return;
    }
    const binding = { owner: watchOwner, connection: watchConnection };
    const controller = new AbortController();
    let checking = false;
    async function inspect() {
      if (document.hidden || checking || request.current) {
        return;
      }
      checking = true;
      const problem = await connectionProblem(controller.signal, binding);
      checking = false;
      if (!problem || controller.signal.aborted || request.current) {
        return;
      }
      setView(current => {
        if (current.locked || current.busy || current.memo?.connection !== binding.connection) {
          return current;
        }
        return { memo: current.memo, issue: problem, locked: true, disconnected: disconnected(problem) };
      });
    }
    const timer = window.setInterval(inspect, 60000);
    window.addEventListener("focus", inspect);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      window.removeEventListener("focus", inspect);
    };
  }, [watchOwner, watchConnection]);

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
  const owner = memo?.owner ?? view.owner;
  const connect = !busy && view.disconnected;
  const status = busy === "save" ? "저장 중" : busy === "export" ? "본인 확인 중" : busy ? "다시 여는 중"
    : memo?.comparing ? "편집 충돌" : dirty ? "저장하지 않음" : memo?.version === null ? profile ? "새 프로필" : "새 메모" : "Drive에 저장됨";
  const disconnectButton = (
    <button type="button" disabled={!!busy} aria-expanded={!!view.confirming}
      onClick={() => setView({ ...view, confirming: !view.confirming })}>
      연결 해제
    </button>
  );
  const confirmation = view.confirming && (
    <div className={styles.prompt}>
      <strong>모든 기기에서 개인 메모·프로필·AI 기억의 Drive 연결을 해제할까요?</strong>
      <p>Drive 파일과 Google 로그인, 다른 연동은 유지됩니다.</p>
      {dirty && <p>미저장 초안은 이 창에 남습니다. 창을 닫으려면 먼저 내보내세요.</p>}
      <div className={styles.actions}>
        <button type="button" disabled={!!busy} onClick={() => setView({ ...view, confirming: false })}>취소</button>
        <button type="button" disabled={!!busy} className={styles.primary} onClick={() => void perform("disconnect")}>해제 확인</button>
      </div>
    </div>
  );
  const connectForm = (
    <form action="/api/drive-memo/connect" method="post" target={memo ? "_blank" : undefined} rel="noopener">
      {owner && <input type="hidden" name="owner" value={owner} />}
      {profile && <input type="hidden" name="section" value="profile" />}
      <button className={styles.primary} type="submit">
        <span className={styles.google} aria-hidden="true"><GoogleIcon size={16} /></span>
        {memo || issue === "paused" ? "Drive 다시 연결" : "Google Drive 연결"}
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
        <div className={styles.titleRow}>
          <h1>Drive {label}</h1>
          {owner && (!locked || view.disconnected || view.binding) && (
            <nav className={styles.sections} aria-label="개인 Drive">
              <Link className={styles.switcher} href={profile ? "/drive-memo" : "/drive-memo/profile"}
                target={dirty ? "_blank" : undefined} rel="noopener" prefetch={false}>
                {profile ? "개인 메모" : "개인 프로필"} {dirty ? "↗" : "→"}
              </Link>
              <Link className={styles.switcher} href="/drive-memo/memory"
                target={dirty ? "_blank" : undefined} rel="noopener" prefetch={false}>
                AI 기억 {dirty ? "↗" : "→"}
              </Link>
            </nav>
          )}
        </div>
        <p>{profile ? "직접 입력한 프로필만 내 Google Drive의 전용 폴더에 저장합니다."
          : "기존 메모장과 별도로 Google Drive에 메모 한 건을 저장합니다."}</p>
      </header>
      <section className={styles.paper} aria-label={label} aria-busy={!!busy}>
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
                <button type="button" onClick={() => void perform("export")} disabled={!!busy || !memo.draft}>
                  <UiIcon name="download" size={16} />내보내기
                </button>
                {disconnectButton}
              </div>
            </div>
            {confirmation}
            {issue && !busy && <p className={styles.notice} role="alert">{issueMessage(issue, profile)}</p>}
            <DraftRecovery key={memo.connection} tabId={tabId} kind={kind} memo={memo} cleanups={cleanups}
              disabled={!!busy || !!view.confirming} onRestore={restore} />
            {cleanupFailed && <p role="alert">이 기기에 이전 복구 초안이 남아 있을 수 있습니다.</p>}
            {memo.comparing && (
              <div className={styles.prompt}>
                <strong role="alert">다른 편집 내용이 있습니다. 내 초안은 그대로 남아 있습니다.</strong>
                <p>Drive 최신본과 비교해 내 초안을 직접 수정한 뒤 ‘병합 완료’를 누르고 저장하세요.</p>
              </div>
            )}
            <div className={memo.comparing ? styles.comparison : undefined}>
              {memo.comparing && (
                <div>
                  <strong>Drive 최신본</strong>
                  {profile ? (
                    <div role="region" aria-label="Drive 최신본"><ProfileFields text={memo.text} readOnly /></div>
                  ) : <pre tabIndex={0} role="region" aria-label="Drive 최신본">{memo.text || "저장된 내용 없음"}</pre>}
                </div>
              )}
              <div>
                {memo.comparing && <strong>내 초안</strong>}
                {profile ? (
                  <ProfileFields text={memo.draft} disabled={!!busy} onChange={edit} />
                ) : <textarea
                  className={styles.editor}
                  aria-label="메모 내용"
                  aria-describedby="memo-count"
                  aria-invalid={dirty && invalid}
                  placeholder="기억하고 싶은 내용을 적어 보세요."
                  value={memo.draft}
                  readOnly={!!busy}
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(event) => edit(event.target.value)}
                />}
              </div>
            </div>
            {memo.comparing && (
              <div className={styles.actions}>
                <button type="button" disabled={!!busy} onClick={() => {
                  if (!dirty || window.confirm("내 초안을 버리고 Drive 최신본을 사용할까요? 초안을 보관하려면 취소 후 내보내세요.")) {
                    setView({ memo: { ...memo, draft: memo.text, comparing: false, recovered: undefined } });
                  }
                }}>최신본 사용</button>
                <button type="button" disabled={!!busy} className={styles.primary} onClick={() => {
                  setView({ memo: { ...memo, comparing: false } });
                }}>병합 완료</button>
              </div>
            )}
            <div className={styles.footer}>
              <span id="memo-count" className={dirty && invalid ? styles.invalid : undefined}>
                  {profile ? dirty && invalid ? "한 항목 이상을 글자 수 제한에 맞게 입력해 주세요." : "내 Drive에 버전별로 보관"
                    : dirty && !memo.draft.trim() ? "공백 외에 한 글자 이상 입력해 주세요." : `${memo.draft.length.toLocaleString("ko-KR")} / 16,000자`}
                  {!profile && memo.draft.length > MAX_LENGTH && " · 글자 수를 줄여 주세요."}
              </span>
              <button type="button" className={styles.primary} disabled={!canSave(view, profile)} onClick={() => void perform("save")} aria-keyshortcuts="Control+S Meta+S">
                {busy === "save" ? "저장 중" : "저장"}
              </button>
            </div>
          </>
        ) : (
          <div className={styles.welcome}>
            <span className={styles.symbol}><UiIcon name={busy ? "refresh" : "chapters"} size={32} /></span>
            {busy ? <p role="status">{busy === "disconnect" ? "연결을 해제하는 중입니다." : busy === "open" ? `${label} 불러오는 중입니다.` : "계정을 확인하는 중입니다."}</p> : (
              <>
                {issue ? <p role="alert">{view.detail ?? issueMessage(issue, profile)}</p> : (
                  <>
                    <h2>내 Drive에서 이어 쓰기</h2>
                    <p>로그인한 Google 계정으로 연결해 주세요.<br />기존 메모와 설정은 그대로 유지됩니다.</p>
                    <p>저장할 때마다 내 Drive의 전용 폴더에 새 파일로 버전을 보관합니다. 이 폴더와 파일은 공유하지 마세요.</p>
                  </>
                )}
                {connect && memo && (
                  <p>이 창을 닫지 마세요. 새 창에서 같은 계정으로 연결한 뒤 여기에서 ‘연결 확인’을 누르세요.<br />새 창이 열리지 않으면 팝업을 허용한 뒤 다시 시도하세요.</p>
                )}
                <div className={styles.actions}>
                  {connect && connectForm}
                  {view.binding && disconnectButton}
                  {issue === "auth" && <Link className={styles.primary} href="/" target="_blank" rel="noopener" prefetch={false}>로그인하기</Link>}
                  {dirty && (issue === "permission" || issue === "expired") && (
                    <button type="button" onClick={() => void perform("export")}>본인 확인 후 초안 내보내기</button>
                  )}
                  {issue && (!connect || memo) && (
                    <button type="button" onClick={() => void perform("resume")}>
                      {connect ? "연결 확인" : "다시 시도"}
                    </button>
                  )}
                </div>
                {view.binding && confirmation}
              </>
            )}
          </div>
        )}
      </section>
      {editor && <p className={styles.hint}>기기 초안과 Drive 저장본은 별개입니다. 다른 기기에서 이어 쓰려면 Drive에 저장하세요.</p>}
    </main>
  );
}

function issueMessage(issue: Issue, profile: boolean) {
  if (!profile || issue === "paused") { return errors[issue]; }
  if (issue === "invalid") { return "프로필 항목과 글자 수를 확인해 주세요."; }
  return errors[issue].replace("메모를", "프로필을").replace("메모와", "프로필과").replace("메모", "프로필");
}
