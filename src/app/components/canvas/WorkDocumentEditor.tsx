"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { useWorkEditorSession, workEntry, type WorkEntry, type WorkSession } from "@/app/hooks/useWorkEditorSession";
import type { WorkBindings } from "@/lib/canvas/workCommit";
import { documentEqual } from "@/lib/canvas/workEditor";
import { formatWorkText, rawRange, textareaRange, textareaText, updateTextarea, type WorkFormat, type WorkRange } from "@/lib/canvas/workEditorText";
import { readBoard } from "@/lib/canvas/workCanvas";
import type { CanvasDocument, CanvasDocType } from "@/lib/canvas/types";
import type { WorkspaceItem } from "@/lib/data/contracts";
import { CanvasWindowPortal } from "./CanvasWindowPortal";
import { WorkMarkdown } from "./WorkMarkdown";
import { workList, workRequest, type WorkRun } from "@/lib/work/client";
import { WorkBaristaPanel } from "./WorkBaristaPanel";
import { UiIcon } from "../UiIcon";
import styles from "./WorkDocumentEditor.module.css";

const types: Record<CanvasDocType, string> = {
  doc: "업무 문서", report: "보고서", email: "이메일", meeting_note: "회의록", checklist: "체크리스트", code: "코드",
};

const labels: Record<WorkSession["view"]["phase"], string> = {
  opening: "원본 확인 중", ready: "수정 전", editing: "편집 중", device: "이 기기에 저장", deferred: "이 기기에 저장 · 연결 후 확인",
  queued: "동기화 대기", applied: "동기화 완료", comparison: "비교 필요", failed: "저장 실패",
};

type Layer = "menu" | "list" | "history" | "archive" | "split" | "compare" | "general" | "unsaved" | "restore";
interface Position { range: WorkRange; scroll: number; focus: "title" | "body"; }
interface Props {
  entry: WorkEntry;
  openBarista?: boolean;
  pushEndpoint?: string | null;
  bindings: WorkBindings;
  onReturn: (cardId: string) => void;
  onSwitch: (entry: WorkEntry) => void;
  onGeneral: (copy: CanvasDocument) => void;
  onWindow: (next: Window | null) => void;
}

export function WorkDocumentEditor(props: Props) {
  const { entry, bindings } = props;
  const session = useWorkEditorSession(entry, bindings);
  const host = useRef<HTMLDialogElement>(null);
  const position = useRef<Position>({ range: { start: 0, end: 0 }, scroll: 0, focus: entry.isNew ? "title" : "body" });
  const readPosition = useCallback(() => position.current, []);
  const rememberPosition = useCallback((patch: Partial<Position>) => {
    position.current = { ...position.current, ...patch };
  }, []);
  const [popup, setPopup] = useState(false);
  const [external, setExternal] = useState<Window | null>(null);
  const [preview, setPreview] = useState(false);
  const [barista, setBarista] = useState(false);
  const [layer, setLayer] = useState<Layer>();
  const { view } = session;

  useLayoutEffect(() => {
    const dialog = host.current!;
    dialog.showModal();
    const frame = props.openBarista ? requestAnimationFrame(() => setBarista(true)) : 0;
    return () => { cancelAnimationFrame(frame); dialog.close(); };
  }, [props.openBarista]);

  const editor = <EditorSurface {...props} session={session} readPosition={readPosition} rememberPosition={rememberPosition} popup={popup}
    external={external} move={setPopup} barista={barista} setBarista={setBarista} preview={preview} setPreview={setPreview} layer={layer} setLayer={setLayer} />;
  return <dialog ref={host} aria-label="업무 문서 편집기" className={styles.host} onCancel={e => e.preventDefault()}>
    {popup ? <>
      <div className={styles.return}>
        <UiIcon name="popup" size={30} />새 창에서 편집하고 있습니다.
        <button type="button" onClick={() => {
          if (!session.isComposing()) { setPopup(false); }
        }}>현재 창에서 계속</button>
      </div>
      <CanvasWindowPortal title={(view.document.title || "새 문서") + " · 업무 캔버스"}
        windowName={"work-" + entry.sessionEpoch} onWindowChange={next => { setExternal(next); props.onWindow(next); }}
        onClose={() => setPopup(false)}
        onBlocked={() => { session.warn("팝업이 차단되어 현재 창에서 계속합니다."); setPopup(false); }}>
        {external && editor}
      </CanvasWindowPortal>
    </> : editor}
  </dialog>;
}

interface SurfaceProps extends Props {
  session: WorkSession;
  readPosition: () => Position;
  rememberPosition: (patch: Partial<Position>) => void;
  popup: boolean;
  external: Window | null;
  move: (popup: boolean) => void;
  preview: boolean;
  barista: boolean;
  setBarista: (next: boolean) => void;
  setPreview: (next: boolean) => void;
  layer?: Layer;
  setLayer: (next?: Layer) => void;
}

function EditorSurface(props: SurfaceProps) {
  const { session, bindings, popup, external, readPosition, rememberPosition, preview, layer, setLayer, setPreview, barista, setBarista } = props;
  const { view, readOnly, modify, travel, compose, save, warn } = session;
  const { document: doc, target, phase, archived } = view;
  const root = useRef<HTMLElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLTextAreaElement>(null);
  const title = useRef<HTMLInputElement>(null);
  const panel = useRef<HTMLDialogElement>(null);
  const mounted = useRef(false);
  const [selected, setSelected] = useState(0);
  const [range, setRange] = useState<WorkRange>({ start: 0, end: 0 });
  const [selectionTop, setSelectionTop] = useState<number>();
  const [memoryOwner, setMemoryOwner] = useState<string>();
  const [initialMemory, setInitialMemory] = useState(false);
  const [unread, setUnread] = useState(0);
  const { taskId, boardItemId, cardId, documentId, ownerScope } = target;
  useEffect(() => {
    if (!ownerScope || ownerScope === "guest" || !view.confirmed) { return; }
    const controller = new AbortController();
    const query = new URLSearchParams({ taskId, boardItemId, limit: "1" });
    void workRequest<{ memoryEnabled: boolean }>(ownerScope, "/api/work-agents?" + query, { signal: controller.signal })
      .then(result => {
        if (!controller.signal.aborted) { setMemoryOwner(result.memoryEnabled ? ownerScope : undefined); }
      }).catch(() => {
        if (!controller.signal.aborted) { console.warn("[work] memory settings unavailable"); }
      });
    return () => controller.abort();
  }, [ownerScope, taskId, boardItemId, view.confirmed]);
  useEffect(() => {
    if (!ownerScope || ownerScope === "guest" || !view.confirmed || barista) { return; }
    const controller = new AbortController();
    const { signal } = controller;
    let timer: ReturnType<typeof setTimeout>;
    let checking = false;
    async function update() {
      if (checking || signal.aborted || document.visibilityState === "hidden") { return; }
      checking = true;
      clearTimeout(timer);
      try {
        const runs = await workList<WorkRun>(ownerScope, "/api/work-runs", { taskId, boardItemId, cardId, documentId, operation: "revise_document" }, signal);
        signal.throwIfAborted();
        setUnread(runs.filter(run => run.output?.state === "pending" && !run.output.readAt).length);
        if (runs.some(run => ["queued", "claimed", "running"].includes(run.status))) {
          timer = setTimeout(update, 2500);
        }
      } catch {
        if (!signal.aborted) { setUnread(0); }
      } finally {
        checking = false;
      }
    }
    void update();
    window.addEventListener("focus", update);
    window.addEventListener("online", update);
    document.addEventListener("visibilitychange", update);
    return () => {
      controller.abort();
      clearTimeout(timer);
      window.removeEventListener("focus", update);
      window.removeEventListener("online", update);
      document.removeEventListener("visibilitychange", update);
    };
  }, [ownerScope, taskId, boardItemId, cardId, documentId, view.confirmed, barista]);
  const parent = bindings.items.find(row => row.id === target.boardItemId) as WorkspaceItem | undefined;
  const board = parent && readBoard(parent);
  const task = bindings.tasks.find(row => row.id === target.taskId);
  const conflicted = phase === "comparison";
  const shared = view.links.length > 1;
  const alternate = view.options[selected] ?? view.options[0];
  const latest = view.latest && readBoard(view.latest)?.cards.find(row => row.id === target.cardId);
  const comparison = conflicted ? latest?.document : alternate?.document;
  const ownWindow = popup ? external : typeof window === "undefined" ? null : window;

  function remember() {
    const editor = body.current;
    const active = editor?.ownerDocument.activeElement;
    if (editor && active === editor) {
      rememberPosition({ range: { start: editor.selectionStart, end: editor.selectionEnd }, focus: "body" });
    } else if (title.current && active === title.current) {
      rememberPosition({ range: { start: title.current.selectionStart ?? 0, end: title.current.selectionEnd ?? 0 }, focus: "title" });
    }
    if (scroller.current) { rememberPosition({ scroll: scroller.current.scrollTop }); }
  }

  const restore = useCallback(() => {
    const previous = readPosition();
    const field = previous.focus === "title" ? title.current : body.current;
    if (field) {
      field.focus({ preventScroll: true });
      field.setSelectionRange(previous.range.start, previous.range.end);
    }
    if (scroller.current) { scroller.current.scrollTop = previous.scroll; }
    rememberPosition(previous);
  }, [readPosition, rememberPosition]);

  useLayoutEffect(() => {
    mounted.current = true;
    if (!ownWindow) { return; }
    const viewport = ownWindow.visualViewport;
    const resize = () => {
      const el = root.current;
      if (el) {
        el.style.height = (viewport?.height ?? ownWindow.innerHeight) + "px";
        el.style.top = (viewport?.offsetTop ?? 0) + "px";
      }
    };
    resize();
    viewport?.addEventListener("resize", resize);
    viewport?.addEventListener("scroll", resize);
    ownWindow.addEventListener("resize", resize);
    return () => {
      mounted.current = false;
      viewport?.removeEventListener("resize", resize);
      viewport?.removeEventListener("scroll", resize);
      ownWindow.removeEventListener("resize", resize);
    };
  }, [ownWindow]);

  useLayoutEffect(() => {
    if (!layer) { restore(); return; }
    const el = panel.current;
    if (!el) { return; }
    el.showModal();
    return () => el.close();
  }, [layer, preview, restore]);

  useLayoutEffect(() => {
    const el = body.current;
    if (!el) { return; }
    if (doc.content.length > 60_000) {
      el.style.height = "60dvh";
      el.style.overflowY = "auto";
    } else {
      el.style.height = "auto";
      el.style.height = Math.min(12000, el.scrollHeight) + "px";
      el.style.overflowY = el.scrollHeight > 12000 ? "auto" : "hidden";
    }
  }, [doc.content, preview, popup, barista]);

  useLayoutEffect(() => {
    const field = body.current;
    if (!field || !ownWindow) { return; }
    const changed = () => {
      if (field.ownerDocument.activeElement !== field || field.value !== textareaText(doc.content)) { return; }
      const current = rawRange(doc.content, { start: field.selectionStart, end: field.selectionEnd });
      setRange(previous => previous.start === current.start && previous.end === current.end ? previous : current);
      if (current.start === current.end || barista || view.composing || field.value.length > 60_000) {
        setSelectionTop(undefined);
        return;
      }
      const mirror = field.ownerDocument.createElement("div");
      const css = ownWindow.getComputedStyle(field);
      Object.assign(mirror.style, {
        position: "absolute", visibility: "hidden", width: field.clientWidth + "px", font: css.font,
        lineHeight: css.lineHeight, whiteSpace: "pre-wrap", overflowWrap: "anywhere", letterSpacing: css.letterSpacing,
      });
      mirror.textContent = field.value.slice(0, field.selectionStart);
      const anchor = field.ownerDocument.createElement("span");
      anchor.textContent = "\u200b";
      mirror.append(anchor);
      field.after(mirror);
      setSelectionTop(Math.max(field.offsetTop - 44, field.offsetTop + anchor.offsetTop - field.scrollTop - 44));
      mirror.remove();
    };
    field.addEventListener("select", changed);
    field.ownerDocument.addEventListener("selectionchange", changed);
    ownWindow.addEventListener("resize", changed);
    return () => {
      field.removeEventListener("select", changed);
      field.ownerDocument.removeEventListener("selectionchange", changed);
      ownWindow.removeEventListener("resize", changed);
    };
  }, [doc.content, ownWindow, barista, view.composing, preview]);

  function toggleBarista() {
    if (session.isComposing() || view.busy) { return; }
    remember();
    setSelectionTop(undefined);
    const field = body.current;
    if (!barista && field && readPosition().focus === "body") {
      setRange(rawRange(doc.content, { start: field.selectionStart, end: field.selectionEnd }));
    } else { setRange({ start: 0, end: 0 }); }
    setBarista(!barista);
    if (barista) { setInitialMemory(false); ownWindow?.requestAnimationFrame(restore); }
  }

  useEffect(() => {
    if (!popup || !external) { return; }
    const onClose = (event: BeforeUnloadEvent) => {
      if (session.isComposing()) { event.preventDefault(); event.returnValue = true; }
    };
    external.addEventListener("beforeunload", onClose);
    return () => external.removeEventListener("beforeunload", onClose);
  }, [external, popup, session]);

  function openLayer(next?: Layer) {
    if (session.isComposing()) { return; }
    remember();
    setLayer(next);
  }

  function format(kind: WorkFormat) {
    if (session.isComposing() || preview || readOnly) { return; }
    const field = body.current;
    if (!field) { return; }
    try {
      const range = rawRange(doc.content, { start: field.selectionStart, end: field.selectionEnd });
      const change = formatWorkText(doc.content, range, kind);
      modify({ ...doc, content: change.content });
      rememberPosition({ focus: "body", range: textareaRange(change.content, change.selection) });
      if (layer) { setLayer(); }
      ownWindow?.requestAnimationFrame(restore);
    } catch (error) { warn(error instanceof Error ? error.message : "편집할 구간을 다시 선택해 주세요."); }
  }

  function key(event: KeyboardEvent) {
    event.stopPropagation();
    if ((event.target as HTMLElement).closest?.("[data-work-barista]")) { return; }
    if (event.nativeEvent.isComposing || session.isComposing() || event.keyCode === 229) { return; }
    if (event.key === "Escape") {
      event.preventDefault();
      if (layer) { setLayer(); }
      else if (selectionTop !== undefined) { setSelectionTop(undefined); }
      else if (barista) { toggleBarista(); }
      return;
    }
    if (!(event.ctrlKey || event.metaKey) || event.altKey || layer) { return; }
    const letter = event.key.toLowerCase();
    if (letter === "/") { event.preventDefault(); if (!event.repeat) { toggleBarista(); } }
    if (letter === "s") { event.preventDefault(); if (!event.repeat) { void save(); } }
    if (letter === "z" && (event.target === body.current || event.target === title.current)) {
      event.preventDefault();
      if (!event.repeat) { travel(event.shiftKey ? "redo" : "undo"); }
    }
    if (event.target === body.current && (letter === "b" || letter === "i")) {
      event.preventDefault();
      if (!event.repeat) { format(letter === "b" ? "bold" : "italic"); }
    }
  }

  async function exit(next?: WorkEntry) {
    if (session.isComposing() || view.busy) { return; }
    if (phase === "opening") { props.onReturn(target.cardId); return; }
    if (conflicted || (phase === "failed" && view.localSeq > 0)) { setLayer("unsaved"); return; }
    if (!await save() || !mounted.current || session.isDirty()) { return; }
    if (next) { props.onSwitch(next); } else { props.onReturn(target.cardId); }
  }

  function exportDocument(document: CanvasDocument) {
    const link = root.current!.ownerDocument.createElement("a");
    link.href = URL.createObjectURL(new Blob([document.content], { type: "text/markdown;charset=utf-8" }));
    link.download = (document.title || "업무 문서").replace(/[\\/:*?"<>|]/g, "-") + ".md";
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }

  function copy(document: CanvasDocument) {
    if (parent && task && bindings.enabled && !session.isComposing()) {
      props.onSwitch(workEntry(target.ownerScope, parent, undefined, document));
    }
  }

  const formatDisabled = readOnly || preview || doc.type === "code";
  const time = view.savedAt ? new Date(view.savedAt).toLocaleTimeString("ko-KR") : "";
  const header = { menu: "문서 더보기", list: "업무 자료", history: "수정 이력", split: "이 업무에서 따로 편집",
    compare: "두 버전 비교", archive: "기기에 문서 보관", general: "기존 편집기로 사본 열기",
    restore: "원래 카드에 복원", unsaved: "문서 닫기" };
  const toggle = () => { if (!session.isComposing()) { remember(); setPreview(!preview); setLayer(); } };

  return <section ref={root} className={styles.editor} aria-label="업무 문서" onKeyDown={key} onPointerDownCapture={remember}>
    <header className={styles.heading}>
      <button type="button" className={styles.back} onClick={() => { void exit(); }}>← 업무 캔버스</button>
      <button type="button" className={styles.folder} aria-expanded={layer === "list"} onClick={() => openLayer("list")}>
        <UiIcon name="chapters" />{task?.title || "업무 없음"}<span>⌄</span>
      </button>
      <span className={styles.crumb}>›　{doc.title || "제목 없음"}</span>
      <span role="status" data-warning={conflicted || phase === "failed"} className={styles.status} title={time}>
        {["applied", "device"].includes(phase) && <UiIcon name="check" size={15} />}{labels[phase]}
      </span>
      <button type="button" className={styles.barista} aria-expanded={barista} aria-keyshortcuts="Control+/ Meta+/"
        disabled={view.busy} onClick={toggleBarista}><span aria-hidden="true">✧</span>바리스타
        {unread > 0 && view.confirmed && !barista && <span className={styles.unread} aria-label={`미확인 제안 ${unread}건`}>●</span>}</button>
      <button type="button" aria-label="문서 더보기" aria-expanded={layer === "menu"} onClick={() => openLayer("menu")}>•••</button>
    </header>
    {(view.error || shared || archived || view.options.length > 0 || !bindings.enabled || phase === "deferred") &&
      <div className={styles.message} role={view.error ? "alert" : undefined}>
        {view.error && <span>{view.error}</span>}
        {!bindings.enabled && <span>캔버스 편집이 꺼져 있습니다. 읽기와 내보내기만 가능합니다.</span>}
        {shared && <span>여러 곳에 연결된 문서입니다. {view.links.map(link => link.title + " · " + link.cardId.slice(-6)).join(", ")}</span>}
        {shared && !archived && bindings.enabled && !view.options.length &&
          <button type="button" onClick={() => openLayer("split")}>이 업무에서 따로 편집</button>}
        {archived && <span>기기에 보관한 문서 · 읽기 전용</span>}
        {archived && !shared && bindings.enabled && <button type="button" onClick={() => openLayer("restore")}>복원하기</button>}
        {view.options.length > 0 && <span>카드와 내용이 다른 기기 저장본이 있습니다.</span>}
        {(conflicted || view.options.length > 0) && <button type="button" onClick={() => openLayer("compare")}>두 버전 비교</button>}
        {time && <span>마지막 기기 저장 {time}</span>}
        {(phase === "failed" || phase === "deferred") && <button type="button" onClick={() => { void save(); }}>다시 저장</button>}
        {(view.error || conflicted) && <button type="button" onClick={() => exportDocument(doc)}>내 원문 내보내기</button>}
      </div>}
    <div className={styles.layout}>
      <div className={styles.scroll} ref={scroller} onScroll={e => { rememberPosition({ scroll: e.currentTarget.scrollTop }); }}>
        <div className={styles.paper}>
          <div role="toolbar" aria-label="문서 서식" className={styles.toolbar} onMouseDown={e => e.preventDefault()}>
            <button type="button" disabled={readOnly || !view.history.undo.length} aria-label="실행 취소" onClick={() => travel("undo")}>↶</button>
            <button type="button" disabled={readOnly || !view.history.redo.length} aria-label="다시 실행" onClick={() => travel("redo")}>↷</button>
            <i />
            <button type="button" disabled={formatDisabled} aria-label="본문과 제목 전환" onClick={() => format("heading")}>제목</button>
            <button type="button" disabled={formatDisabled} aria-label="굵게" onClick={() => format("bold")}><b>B</b></button>
            <button type="button" disabled={formatDisabled} aria-label="기울임" onClick={() => format("italic")}><em>I</em></button>
            <button type="button" disabled={formatDisabled} aria-label="글머리 목록" onClick={() => format("bullet")}>☷</button>
            <i />
            <button type="button" aria-pressed={preview} onClick={toggle}>{preview ? "원문" : "미리보기"}</button>
            <button type="button" className={styles.extra} disabled={readOnly} onClick={() => { void save(); }}>저장</button>
          </div>
          <article className={styles.sheet}>
            <div className={styles.tag}><UiIcon name="clipboard" size={14} />{types[doc.type]}
              <small>{archived ? "보관됨" : view.reviewed ? "검토 완료" : "초안"}</small></div>
            <input aria-label="업무 문서 제목" placeholder="문서 제목" className={styles.title} readOnly={readOnly || preview}
              value={doc.title} ref={title} onChange={event => modify({ ...doc, title: event.target.value })}
              onCompositionStart={() => compose(true)} onCompositionEnd={() => compose(false)}
              onSelect={remember} onFocus={remember} onBlur={event => {
                rememberPosition({ focus: "title", range: { start: event.currentTarget.selectionStart ?? 0, end: event.currentTarget.selectionEnd ?? 0 } });
              }} />
            <div className={styles.meta}><UiIcon name="timer" size={14} />작성일 {new Date(doc.createdAt).toLocaleDateString("ko-KR")}</div>
            {preview ? <div className={styles.preview} aria-label="문서 미리보기">
              <WorkMarkdown content={doc.content} code={doc.type === "code"} onEdit={offset => {
                rememberPosition({ range: { start: offset, end: offset }, focus: "body" });
                setPreview(false);
              }} />
            </div> : <textarea aria-label="업무 문서 본문" spellCheck={false} value={textareaText(doc.content)}
              placeholder="첫 문장을 입력하세요." ref={body} readOnly={readOnly} data-code={doc.type === "code"}
              onFocus={remember} onBlur={event => {
                rememberPosition({ focus: "body", range: { start: event.currentTarget.selectionStart, end: event.currentTarget.selectionEnd } });
              }} onSelect={remember}
              onCompositionStart={() => compose(true)} onCompositionEnd={() => compose(false)}
              onChange={event => {
                const field = event.currentTarget;
                rememberPosition({ range: { start: field.selectionStart, end: field.selectionEnd } });
                setSelectionTop(undefined);
                setRange({ start: 0, end: 0 });
                modify({ ...doc, content: updateTextarea(doc.content, field.value) });
              }} />}
            {!barista && !layer && !preview && !readOnly && !view.composing && selectionTop !== undefined &&
              <div className={styles.selection} style={{ top: selectionTop }} onMouseDown={event => event.preventDefault()}>
                <button type="button" onClick={toggleBarista}><span aria-hidden="true">✧</span>선택 부분 다듬기</button>
                {memoryOwner && memoryOwner === ownerScope &&
                  <button type="button" onClick={() => { setInitialMemory(true); toggleBarista(); }}>기억하기</button>}
              </div>}
            <footer className={styles.footer}>
              <span>{Array.from(doc.content).length.toLocaleString("ko-KR")}자</span>
              <button type="button" onClick={() => openLayer("history")}><UiIcon name="timer" size={15} />수정 이력</button>
            </footer>
          </article>
        </div>
      </div>
      {barista && <WorkBaristaPanel initialMemory={initialMemory} pushEndpoint={props.pushEndpoint} target={target} document={doc} baseVersion={view.baseVersion}
        reviewed={view.reviewed} range={range} onClose={toggleBarista}
        canSend={!!view.confirmed && !readOnly && !view.composing && ["ready", "applied"].includes(phase) && !!view.base &&
          documentEqual(view.base, doc) && parent?.version === view.baseVersion}
        onDecision={async (runId, decision) => {
          await session.decide(runId, decision);
          if (decision.decision === "accept") { setRange({ start: 0, end: 0 }); }
        }} />}
    </div>
    {layer && <dialog key={layer} aria-label={header[layer]} ref={panel} className={styles.panel} data-layer={layer}
      onCancel={event => { event.preventDefault(); if (!session.isComposing()) { setLayer(); } }}>
      <header><strong>{header[layer]}</strong><button type="button" aria-label="패널 닫기" onClick={() => setLayer()}><UiIcon name="close" /></button></header>
      <div className={styles.panelBody}>
        {layer === "menu" && <>
          <label>문서 종류<select value={doc.type} disabled={readOnly} onChange={e => modify({ ...doc, type: e.target.value as CanvasDocType })}>
            {Object.entries(types).map(([key, value]) => <option key={key} value={key}>{value}</option>)}
          </select></label>
          <button type="button" onClick={toggle}>{preview ? "원문 편집" : "미리보기"}</button>
          <button type="button" disabled={readOnly} onClick={() => { setLayer(); void save(); }}>지금 저장</button>
          <button type="button" onClick={() => exportDocument(doc)}><UiIcon name="download" />원문 내보내기</button>
          <button type="button" onClick={() => setLayer("history")}><UiIcon name="timer" />수정 이력</button>
          <button type="button" onClick={() => { setLayer(); props.move(!popup); }}><UiIcon name="popup" />{popup ? "현재 창으로 이동" : "새 창에서 열기"}</button>
          <button type="button" disabled={!bindings.enabled} onClick={() => setLayer("general")}>기존 편집기</button>
          <button type="button" disabled={readOnly || !view.base || !documentEqual(view.base, doc)} onClick={() => { void session.review(); setLayer(); }}>
            {view.reviewed ? "검토 완료 해제" : "검토 완료"}</button>
          {!archived && <button type="button" disabled={readOnly || !view.base} onClick={() => setLayer("archive")}>문서 보관</button>}
          {view.savedAt && <small>마지막 기기 저장 {new Date(view.savedAt).toLocaleString("ko-KR")}</small>}
        </>}
        {layer === "list" && <>
          <h3>이 업무의 문서</h3>
          {board?.cards.filter(card => card.document).map(card => <button type="button" key={card.id}
            disabled={card.id === target.cardId} onClick={() => { if (parent) { void exit(workEntry(target.ownerScope, parent, card)); } }}>
            <UiIcon name="clipboard" />{card.title || "제목 없음"}{card.archived ? " · 보관됨" : ""}</button>)}
          {bindings.enabled && parent && <button type="button" onClick={() => { void exit(workEntry(target.ownerScope, parent)); }}>＋ 새 문서</button>}
          <h3>참고 자료</h3>
          {board?.cards.filter(card => !card.document).map(card => <div key={card.id}>{card.title} · {card.asset ? "기기 파일" : "연결됨"}</div>)}
          {!board?.cards.some(card => !card.document) && <p>연결된 참고 자료가 없습니다.</p>}
        </>}
        {layer === "history" && <>
          <p>현재 편집에서 되돌릴 수 있는 변경 {view.history.undo.length}건</p>
          {board?.events.filter(event => event.cardId === target.cardId).reverse().map(event => <p key={event.id}>
            {event.label} · {new Date(event.at).toLocaleString("ko-KR")}</p>)}
        </>}
        {layer === "compare" && <>
          {view.options.length > 1 && !conflicted && <select aria-label="비교할 버전" value={selected} onChange={e => setSelected(Number(e.target.value))}>
            {view.options.map((option, i) => <option key={i} value={i}>{option.name}</option>)}
          </select>}
          <div className={styles.versions}>
            <section><h3>{conflicted ? "내 초안" : "카드 버전"} · {doc.title}</h3><pre>{doc.content}</pre></section>
            <section><h3>{conflicted ? "최신 버전" : alternate?.name} · {comparison?.title}</h3>
              <pre>{comparison?.content ?? "기존 카드를 확인할 수 없습니다."}</pre></section>
          </div>
          {conflicted ? <>
            {latest?.document?.id === doc.id && <button type="button" onClick={async () => {
              if (await session.selectLatest()) { setLayer(); }
            }}>최신본 사용 · 내 초안 유지</button>}
            {bindings.enabled && !archived && parent && <button type="button" onClick={async () => {
              if (latest && !await session.selectLatest()) { return; }
              copy(doc);
            }}>내 초안을 별도 문서로 보존</button>}
          </> : <>
            <button type="button" onClick={() => { session.keepCard(); setLayer(); }}>카드 버전으로 계속</button>
            {alternate?.draft?.baseDocument && view.base && documentEqual(view.base, alternate.draft.baseDocument) &&
              !archived && !shared && bindings.enabled && <button type="button" onClick={() => {
                session.resume(alternate.draft!); setLayer();
              }}>기기 초안으로 계속</button>}
            {comparison && bindings.enabled && <button type="button" onClick={() => copy(comparison)}>기기 버전을 사본으로 보존</button>}
          </>}
          {comparison && <button type="button" onClick={() => exportDocument(comparison)}>비교 원문 내보내기</button>}
        </>}
        {layer === "general" && <>
          <p>기존 편집기에서 새 사본을 엽니다. 사본의 변경은 이 카드에 반영되지 않습니다.</p>
          <button type="button" onClick={async () => {
            if (await save() && mounted.current && !session.isDirty()) { props.onGeneral(doc); }
          }}>사본 열기</button>
        </>}
        {(layer === "split" || layer === "archive" || layer === "restore") && <>
          <p>{layer === "split" ? "이 카드의 문서 ID만 바뀝니다. 다른 업무의 문서와 이 카드의 위치, 연결선은 유지됩니다."
            : layer === "archive" ? "이 기기에 원문 사본을 보관하고 이 카드만 읽기로 전환합니다. 검색 등록과 Drive 전송은 하지 않습니다."
              : "원래 카드가 유효할 때만 다시 편집할 수 있습니다."}</p>
          <button type="button" disabled={view.busy} className={styles.action} onClick={async () => {
            if (layer === "archive" && !await save()) { return; }
            if (await save(layer)) { setLayer(); }
          }}>{layer === "split" ? "이 카드만 분리" : layer === "archive" ? "기기 보관 확인" : "복원 확인"}</button>
        </>}
        {layer === "unsaved" && <>
          <p>{view.deviceSeq < view.localSeq ? "이번 입력을 기기에 저장하지 못했습니다. 나가면 저장하지 못한 내용을 잃습니다."
            : "서버에 반영하지 못한 문서가 있습니다. 저장한 기기 초안은 보존합니다."}</p>
          <button type="button" onClick={() => exportDocument(doc)}>원문 내보내기</button>
          <button type="button" onClick={() => props.onReturn(target.cardId)}>{view.deviceSeq < view.localSeq ? "저장하지 않고 나가기" : "초안을 유지하고 나가기"}</button>
        </>}
        {view.error && <p role="alert">{view.error}</p>}
        <button type="button" onClick={() => setLayer()}>닫기</button>
      </div>
    </dialog>}
  </section>;
}
