"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { workEntry, type WorkEntry } from "@/app/hooks/useWorkEditorSession";
import { draftKey } from "@/lib/work/draftClient";
import type { DraftReceipt, LocalResult } from "@/lib/work/localDraftClient";
import type { WorkBindings } from "@/lib/canvas/workCommit";
import { WorkDraftComposer } from "./WorkDraftComposer";
import { workList, type WorkRun } from "@/lib/work/client";
import { WorkDocumentEditor } from "./WorkDocumentEditor";
import { WorkRecovery, GuestBoardPicker } from "./WorkRecovery";
import type { CanvasDocument } from "@/lib/canvas/types";
import type { WorkspaceItem } from "@/lib/data/contracts";
import type { UnifiedData } from "@/lib/types/unified";
import {
  addWorkCard, connectWorkCards, createBoardItem, isWorkCanvasItem, moveWorkCard, readBoard,
  removeWorkCard, toggleWorkCheck, withBoard, type WorkBoard, type WorkCard,
} from "@/lib/canvas/workCanvas";
import { loadCanvasDocsFromLS, loadLegacyCanvasDocsFromLS } from "@/lib/ai/canvasAi";
import { UiIcon, type UiIconName } from "../UiIcon";
import styles from "./WorkCanvasView.module.css";

interface Props extends WorkBindings {
  pcProvider?: import("@/lib/ai/desktopAi").TerminalAiProvider;
  pushEndpoint?: string | null;
  initialTaskId: string;
  initialRun?: WorkRun;
  documents: CanvasDocument[];
  onClose: () => void;
  onGeneralEditor: (copy?: CanvasDocument) => void;
  onEditorChange?: (active: boolean) => void;
  onWindow?: (next: Window | null) => void;
}

type Tool = "document" | "source" | "link" | "note" | "checklist" | "connect" | "events" | "export" | "recover";
const kinds: Record<WorkCard["kind"], [string, UiIconName]> = {
  document: ["업무 문서", "clipboard"], link: ["참고 자료", "link"], note: ["메모", "pencil"],
  task: ["업무", "tasks"], checklist: ["체크리스트", "check"], asset: ["기기 파일", "paperclip"],
};

function download(name: string, value: unknown) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2)], { type: "application/json" }));
  link.download = name + ".json";
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

interface SourceChoice { id: string; title: string; revision: number }

function SourceLink({ owner, taskId, boardItemId, onLink }: {
  owner: string; taskId: string; boardItemId: string; onLink: (row: SourceChoice) => void;
}) {
  const [choices, setChoices] = useState<SourceChoice[]>();
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    void workList<SourceChoice>(owner, "/api/work-sources/available", { taskId, boardItemId }, controller.signal).then(rows => {
      if (!controller.signal.aborted) { setChoices(rows); }
    }).catch(problem => {
      if (!controller.signal.aborted) { setError(problem instanceof Error ? problem.message : "자료를 확인할 수 없습니다."); }
    });
    return () => controller.abort();
  }, [owner, taskId, boardItemId]);
  if (error) { return <span role="alert">{error}</span>; }
  if (!choices) { return <span role="status">동기화된 자료 확인 중…</span>; }
  if (!choices.length) { return <span>연결할 수 있는 서버 문서나 메모가 없습니다. 기존 링크와 기기 파일은 전송하지 않습니다.</span>; }
  return <form onSubmit={event => {
    event.preventDefault();
    const id = new FormData(event.currentTarget).get("source");
    const choice = choices.find(row => row.id === id);
    if (choice) { onLink(choice); }
  }}>
    <select name="source" aria-label="참고할 서버 자료" required defaultValue="">
      <option value="">서버 자료 선택</option>
      {choices.map(row => <option key={row.id} value={row.id}>{row.title} · {row.revision}판 · {row.id.slice(-8)}</option>)}
    </select>
    <button type="submit" className={styles.primary}>참고 자료 연결</button>
    <small>바리스타에 보내려면 담당에게 따로 배정해 주세요.</small>
  </form>;
}

export function WorkCanvasView(props: Props) {
  return <CanvasSession key={props.ownerScope} {...props} />;
}

function CanvasSession(props: Props) {
  const { tasks, items, ownerScope, enabled, documents, onSave, onClose } = props;
  const modal = useRef<HTMLDialogElement>(null);
  const [mounted, setMounted] = useState(false);
  const memoryKey = "ct_work_view:" + ownerScope;
  const [taskId, setTaskId] = useState(() => {
    if (props.initialTaskId) { return props.initialTaskId; }
    try { return sessionStorage.getItem(memoryKey) ?? ""; } catch { return ""; }
  });
  const [selectedParent, setSelectedParent] = useState(props.initialRun?.boardItemId ?? "");
  const [overview, setOverview] = useState(false);
  const [entry, setEntry] = useState<WorkEntry | undefined>(() => {
    const run = props.initialRun;
    if (!run?.target || run.operation !== "revise_document") { return; }
    const item = items.find(row => row.id === run.boardItemId) as WorkspaceItem | undefined;
    const card = item && readBoard(item)?.cards.find(row => row.id === run.target?.cardId && row.document?.id === run.target?.documentId && !row.archived);
    if (item && card) { return workEntry(ownerScope, item, card); }
  });
  const [drafts, setDrafts] = useState<Record<string, LocalResult | undefined>>({});
  const [receipts, setReceipts] = useState<Record<string, DraftReceipt>>({});
  const [linkedRun, setLinkedRun] = useState(props.initialRun);
  const returnTo = useRef<string | null>(null);
  const { onEditorChange } = props;
  useLayoutEffect(() => {
    onEditorChange?.(!!entry);
    if (!entry && returnTo.current !== null) {
      const root = modal.current;
      const card = Array.from(root?.querySelectorAll<HTMLButtonElement>("[data-document-card]") ?? [])
        .find(el => el.dataset.documentCard === returnTo.current);
      const field = card ?? root?.querySelector<HTMLSelectElement>('select[aria-label="업무 선택"]');
      field?.focus({ preventScroll: true });
      returnTo.current = null;
    }
  }, [entry, onEditorChange]);
  const [tool, setTool] = useState<Tool>();
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const task = tasks.find(row => row.id === taskId);
  const parents = items.filter((row): row is WorkspaceItem => isWorkCanvasItem(row)
    && ((row as WorkspaceItem).sourceRef === taskId || row.id === "work-canvas:" + taskId));
  const parent = parents.length === 1 ? parents[0] : parents.find(row => row.id === selectedParent);
  const board = parent && readBoard(parent);
  const scope = { owner: ownerScope, taskId, boardItemId: parent?.id ?? "" };
  const heldKey = draftKey(scope);
  const valid = board && board.taskId === taskId ? board : null;
  const editable = enabled && !!task && !!valid;
  const cardCount = valid?.cards.length ?? 0;

  useEffect(() => {
    const element = modal.current!;
    element.showModal();
    const frame = requestAnimationFrame(() => setMounted(true));
    return () => { cancelAnimationFrame(frame); element.close(); };
  }, []);

  function select(id: string) {
    setTaskId(id);
    setLinkedRun(undefined);
    setSelectedParent("");
    setOverview(false);
    setNotice("");
    setError("");
    setTool(undefined);
    try { sessionStorage.setItem(memoryKey, id); }
    catch { setNotice("이 브라우저에서는 업무 선택을 기억할 수 없습니다."); }
  }

  function attempt(action: () => void) {
    try {
      action();
      setError("");
      setTool(undefined);
      setNotice("이 기기에 저장");
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : "캔버스를 저장하지 못했습니다.");
    }
  }

  function commit(change: (value: WorkBoard) => WorkBoard) {
    attempt(() => {
      if (!parent || !editable || !valid) { throw new Error("편집할 업무와 캔버스를 확인해 주세요."); }
      const next = change(valid);
      if (next !== valid) { onSave(parent, withBoard(parent, next)); }
    });
  }

  function choose(next: Tool) {
    setError("");
    setNotice("");
    setTool(next === tool ? undefined : next);
  }

  function submit(form: FormData) {
    const text = (field: string) => String(form.get(field) ?? "");
    commit(value => {
      if (tool === "connect") { return connectWorkCards(value, text("from"), text("to")); }
      if (tool === "document") {
        const doc = documents.find(row => row.id === text("id"));
        const saved = loadCanvasDocsFromLS(ownerScope).docs.find(row => row.id === text("id"));
        if (!doc || !saved || JSON.stringify(saved) !== JSON.stringify(doc)) {
          throw new Error("이 계정에 저장된 문서를 다시 확인해 주세요.");
        }
        return addWorkCard(value, { kind: "document", title: doc.title, document: doc });
      }
      if (tool !== "checklist" && tool !== "note" && tool !== "link") { throw new Error("카드 종류를 선택해 주세요."); }
      const title = text("title").trim();
      if (!title) { throw new Error("카드 제목을 입력해 주세요."); }
      return addWorkCard(value, { kind: tool, title, body: text("body"), url: text("url").trim() || undefined });
    });
  }

  function taskName(row: UnifiedData) {
    return tasks.some(other => other.id !== row.id && other.title === row.title)
      ? row.title + " · " + row.id.slice(-8) : row.title;
  }

  return (
    <><dialog ref={modal} className={styles.canvas} aria-label="업무 캔버스" onCancel={event => {
      event.preventDefault();
      if (entry) { return; }
      if (tool) { choose(tool); } else { onClose(); }
    }}>
      <header className={styles.top}>
        <span className={styles.brand}><UiIcon name="coffee" size={24} />coffee<strong>Tide</strong></span>
        <span className={styles.crumb}>오늘 업무　›　<b>내 업무</b></span>
        <nav aria-label="내 업무 보기">
          <button type="button" onClick={onClose}><UiIcon name="tasks" />목록</button>
          <button type="button" aria-pressed={overview} onClick={() => { setOverview(true); setTool(undefined); }}><UiIcon name="chapters" />보드</button>
          <button type="button" aria-pressed={!overview} onClick={() => setOverview(false)}><UiIcon name="widgets" />캔버스</button>
        </nav>
        <span className={styles.storage} role="status">{notice || (ownerScope === "guest" ? "게스트 · 이 기기 전용" : "내 계정")}</span>
        <button type="button" aria-label="업무 캔버스 닫기" onClick={onClose}><UiIcon name="close" /></button>
      </header>
      {overview ? (
        <section className={styles.overview}>
          <h2>내 업무</h2>
          {!tasks.length && <p>목록에서 업무를 먼저 추가해 주세요.</p>}
          {tasks.map(row => (
            <button type="button" key={row.id} onClick={() => select(row.id)}>
              <UiIcon name="tasks" /><strong>{taskName(row)}</strong>
              <span>{row.status === "completed" ? "완료" : "미완료"}</span>
            </button>
          ))}
        </section>
      ) : <>
        <div className={styles.bar}>
          <label><UiIcon name="chapters" /><select aria-label="업무 선택" value={task?.id ?? ""} onChange={event => select(event.target.value)}>
            <option value="">업무 선택</option>
            {tasks.map(row => <option key={row.id} value={row.id}>{taskName(row)}</option>)}
          </select></label>
          {task && parents.length > 1 && <select aria-label="캔버스 선택" value={selectedParent} onChange={event => {
            setSelectedParent(event.target.value);
            setTool(undefined);
          }}>
            <option value="">캔버스를 선택하세요</option>
            {parents.map(row => <option key={row.id} value={row.id}>{row.title} · {row.id}</option>)}
          </select>}
          {valid && <span className={styles.stats}>카드 {cardCount}개　·　연결 {valid.links.length}개</span>}
          <div className={styles.tools}>
            {editable && <>
              <button type="button" className={styles.primary} onClick={() => {
                if (parent) { setTool(undefined); setEntry(workEntry(ownerScope, parent)); }
              }}><UiIcon name="plus" />새 문서</button>
              <button type="button" aria-expanded={tool === "document"} onClick={() => choose("document")}><UiIcon name="paperclip" />문서 연결</button>
              <button type="button" aria-expanded={tool === "note"} onClick={() => choose("note")}><UiIcon name="pencil" />메모</button>
              <button type="button" aria-expanded={tool === "checklist"} onClick={() => choose("checklist")}><UiIcon name="tasks" />체크</button>
              {ownerScope !== "guest" && <button type="button" aria-expanded={tool === "source"} onClick={() => choose("source")}>
                <UiIcon name="link" />참고 자료</button>}
              <button type="button" aria-expanded={tool === "link"} onClick={() => choose("link")}><UiIcon name="bookmark" />링크</button>
              <button type="button" disabled={cardCount < 2} aria-expanded={tool === "connect"} onClick={() => choose("connect")}><UiIcon name="link" />연결</button>
            </>}
            {valid && <button type="button" aria-expanded={tool === "recover"} onClick={() => choose("recover")}><UiIcon name="inbox" />기기 보관함</button>}
            {valid && <button type="button" aria-expanded={tool === "events"} onClick={() => choose("events")}><UiIcon name="timer" />작업 기록</button>}
            {(parent || ownerScope === "guest") && <button type="button" aria-expanded={tool === "export"} onClick={() => choose("export")}><UiIcon name="download" />내보내기</button>}
          </div>
        </div>
        {tool && <div className={styles.toolbox} key={tool}>
          {tool === "source" && parent ? <SourceLink owner={ownerScope} taskId={taskId} boardItemId={parent.id}
            onLink={row => commit(value => {
              if (value.cards.some(card => card.kind === "link" && card.itemId === row.id && !card.archived)) {
                throw new Error("이미 연결된 자료입니다.");
              }
              return addWorkCard(value, { kind: "link", title: row.title, itemId: row.id });
            })} /> : tool === "recover" && parent ? <WorkRecovery ownerScope={ownerScope} parent={parent} enabled={editable}
            onOpen={next => { setTool(undefined); setEntry(next); }} /> : tool === "export" ? <>
            {parent && <button type="button" onClick={() => download("coffeeTide-canvas", parent)}>캔버스 JSON 저장</button>}
            {ownerScope === "guest" && <button type="button" onClick={() => {
              const legacy = loadLegacyCanvasDocsFromLS();
              if (legacy.error || !legacy.docs.length) { setError(legacy.error || "이전 공용 문서가 없습니다."); return; }
              download("coffeeTide-legacy", legacy.docs);
            }}>소유자 미확인 이전 문서 내보내기</button>}
          </> : tool === "events" ? (
            <ol>{!valid?.events.length && <li>아직 작업 기록이 없습니다.</li>}
              {valid?.events.slice().reverse().map(event => <li key={event.id}>{new Date(event.at).toLocaleString("ko-KR")} · {event.label}</li>)}
            </ol>
          ) : <form onSubmit={event => { event.preventDefault(); submit(new FormData(event.currentTarget)); }}>
            {tool === "document" ? <>
              <select name="id" aria-label="연결할 문서" required defaultValue="">
                <option value="">저장한 문서 선택</option>
                {documents.map(doc => <option key={doc.id} value={doc.id} disabled={valid?.cards.some(card => card.document?.id === doc.id)}>
                  {doc.title || "제목 없음"} · {new Date(doc.updatedAt).toLocaleString("ko-KR")}
                </option>)}
              </select>
              <button type="button" onClick={() => props.onGeneralEditor()}>기존 편집기 열기</button>
            </> : tool === "connect" ? ["from", "to"].map((key, index) => (
              <select key={key} name={key} required aria-label={index ? "도착 카드" : "시작 카드"} defaultValue="">
                <option value="">{index ? "도착 카드" : "시작 카드"}</option>
                {valid?.cards.map((card, i) => <option key={card.id} value={card.id}>{i + 1}. {card.title}</option>)}
              </select>
            )) : <>
              <input name="title" required placeholder="카드 제목" aria-label="카드 제목" />
              {tool === "link" ? <input type="url" required name="url" placeholder="https://" aria-label="링크 주소" />
                : tool === "note" && <textarea name="body" placeholder="메모 내용" aria-label="메모 내용" />}
            </>}
            <button type="submit" className={styles.primary} disabled={tool === "document" && !documents.length}>
              {tool === "document" ? "선택한 문서 연결" : tool === "connect" ? "카드 연결" : "카드 추가"}
            </button>
          </form>}
          <button type="button" aria-label="도구 닫기" onClick={() => choose(tool)}><UiIcon name="close" /></button>
        </div>}
        {error && <div className={styles.error} role="alert">{error}</div>}
        {!task ? <div className={styles.empty}>
          <UiIcon name="tasks" size={34} /><h2>{tasks.length ? "업무를 선택해 주세요" : "먼저 업무를 추가해 주세요"}</h2>
          <button type="button" onClick={() => tasks.length ? setOverview(true) : onClose()}>{tasks.length ? "내 업무 보기" : "목록으로 돌아가기"}</button>
        </div> : !parent ? <div className={styles.empty}>
          <UiIcon name="widgets" size={34} /><h2>{parents.length ? "열 캔버스를 선택해 주세요" : "이 업무에 캔버스가 없습니다"}</h2>
          {!parents.length && enabled && <button type="button" className={styles.primary} onClick={() => attempt(() => {
            onSave(undefined, createBoardItem(task, items));
            select(task.id);
          })}>캔버스 만들기</button>}
          {!parents.length && enabled && ownerScope !== "guest" && <GuestBoardPicker key={task.id}
            task={task} ownerScope={ownerScope} items={items} onCommit={item => {
              onSave(undefined, item);
              select(task.id);
              setNotice("이 기기에 사본 저장");
            }} />}
        </div> : !valid ? <div className={styles.empty} role="alert">이 캔버스의 형식을 확인할 수 없습니다. 원본을 내보내 보관해 주세요.</div>
          : <CardSpace key={parent.id} board={valid} editable={editable} commit={commit} onLink={() => choose("document")}
              onEdit={card => { setTool(undefined); setLinkedRun(undefined); setEntry(workEntry(ownerScope, parent, card)); }} />}
        {mounted && !entry && valid && parent && task && editable && <WorkDraftComposer key={"draft:" + parent.id}
          owner={ownerScope} taskId={taskId} boardItemId={parent.id} version={parent.version}
          bindings={props} boardItem={parent} pcProvider={props.pcProvider}
          lastReceipt={receipts[heldKey]} rememberReceipt={receipt => setReceipts(prev => ({ ...prev, [heldKey]: receipt }))}
          firstDraft={agentId => drafts[draftKey(scope, agentId)]}
          rememberDraft={first => setDrafts(prev => ({ ...prev, [draftKey(scope, first.input.agent.agentId)]: first }))}
          held={drafts[heldKey]} hold={held => setDrafts(prev => ({ ...prev, [heldKey]: held }))}
          pushEndpoint={props.pushEndpoint} initialRunId={linkedRun?.boardItemId === parent.id && (linkedRun.operation === "create_document" || linkedRun.operation === "review") ? linkedRun.runId : undefined}
          onBoard={async item => {
            if (item.id !== parent.id || readBoard(item)?.taskId !== taskId || item.version < parent.version ||
                !await props.acceptServerBoard?.(item)) { return false; }
            props.onConfirmed?.(parent, item);
            return true;
          }}
          onOpenCard={id => {
            const card = valid.cards.find(row => row.id === id && row.document && !row.archived);
            if (!card) { setError("최신 카드 위치를 동기화한 뒤 다시 열어 주세요."); return; }
            setTool(undefined);
            setLinkedRun(undefined);
            setEntry(workEntry(ownerScope, parent, card));
          }} />}
      </>}
    </dialog>
    {mounted && entry && <WorkDocumentEditor key={entry.sessionEpoch} entry={entry} bindings={props} pushEndpoint={props.pushEndpoint}
      openBarista={linkedRun?.operation === "revise_document"}
      onWindow={next => props.onWindow?.(next)} onSwitch={next => { setLinkedRun(undefined); setEntry(next); }} onGeneral={props.onGeneralEditor}
      onReturn={cardId => { returnTo.current = cardId; setLinkedRun(undefined); setEntry(undefined); }} />}
    </>
  );
}

function CardSpace({ board, editable, commit, onLink, onEdit }: {
  onEdit: (card: WorkCard) => void;
  board: WorkBoard;
  editable: boolean;
  commit: (change: (board: WorkBoard) => WorkBoard) => void;
  onLink: () => void;
}) {
  const [zoom, setZoom] = useState(1);
  const [drag, setDrag] = useState<{ id: string; dx: number; dy: number; x: number; y: number }>();
  const [preview, setPreview] = useState<string>();
  const viewport = useRef<HTMLDivElement>(null);
  const cards = board.cards.map(card => card.id === drag?.id ? { ...card, x: drag.x, y: drag.y } : card);
  const byId = new Map(cards.map(card => [card.id, card]));
  const width = cards.reduce((size, card) => Math.max(size, card.x + 328), 340);
  const height = cards.reduce((size, card) => Math.max(size, card.y + 314), 320);
  const selected = preview ? byId.get(preview) : undefined;

  return <div className={styles.space}>
    {!cards.length ? <div className={styles.empty}><UiIcon name="clipboard" size={34} />
      <h2>아직 연결된 문서가 없습니다</h2>
      {editable && <button type="button" className={styles.primary} onClick={onLink}>저장한 문서 연결하기</button>}
    </div> : <div className={styles.viewport} ref={viewport} tabIndex={0} aria-label="카드 배치 영역">
      <div style={{ width: width * zoom, height: height * zoom, overflow: "hidden" }}>
        <div className={styles.world} style={{ width, height, transform: "scale(" + zoom + ")" }}>
          <svg width={width} height={height} aria-hidden="true">
            {board.links.map(({ from, to }) => {
              const a = byId.get(from);
              const b = byId.get(to);
              if (!a || !b) { return null; }
              const mid = (a.x + b.x) / 2 + 142;
              return <path key={JSON.stringify([from, to])} d={`M${a.x + 142} ${a.y + 100} C${mid} ${a.y + 100},${mid} ${b.y + 100},${b.x + 142} ${b.y + 100}`} />;
            })}
          </svg>
          {cards.map(card => {
            const [label, icon] = kinds[card.kind];
            return <article key={card.id} className={styles.node} data-kind={card.kind} data-moving={card.id === drag?.id}
              aria-label={card.title} style={{ left: card.x, top: card.y }}>
              <div>
                <button className={styles.handle} type="button" aria-label={card.title + " 이동"} disabled={!editable}
                  title="드래그하거나 방향키로 이동"
                  onPointerDown={event => {
                    if (event.button !== 0) { return; }
                    event.currentTarget.setPointerCapture(event.pointerId);
                    setDrag({ id: card.id, x: card.x, y: card.y, dx: event.clientX / zoom - card.x, dy: event.clientY / zoom - card.y });
                  }}
                  onPointerMove={event => {
                    if (drag?.id === card.id) {
                      setDrag({ ...drag, x: Math.max(0, event.clientX / zoom - drag.dx), y: Math.max(0, event.clientY / zoom - drag.dy) });
                    }
                  }}
                  onPointerUp={() => {
                    if (drag?.id === card.id) { commit(value => moveWorkCard(value, card.id, drag.x, drag.y)); }
                    setDrag(undefined);
                  }}
                  onPointerCancel={() => setDrag(undefined)}
                  onKeyDown={event => {
                    const directions: Record<string, number[]> = { ArrowUp: [0,-1], ArrowDown: [0,1], ArrowLeft: [-1,0], ArrowRight: [1,0] };
                    const delta = directions[event.key];
                    if (!delta) { return; }
                    event.preventDefault();
                    commit(value => moveWorkCard(value, card.id, Math.max(0, card.x + delta[0] * 12), Math.max(0, card.y + delta[1] * 12)));
                  }}>
                  <UiIcon name={icon} />{label}
                </button>
                {card.archived && <small>보관됨</small>}
                {editable && <button type="button" aria-label={card.title + " 카드 제거"} onClick={() => {
                  if (window.confirm("이 카드와 연결선을 캔버스에서 제거할까요?")) { commit(value => removeWorkCard(value, card.id)); }
                }}><UiIcon name="trash" size={15} /></button>}
              </div>
              <h3>{card.title || "제목 없음"}</h3>
              <p>{card.document?.content || card.body || (card.asset ? "원본이 저장된 기기에서 확인하세요." : card.itemId ? "연결된 서버 자료" : card.url)}</p>
              {card.document && <button type="button" className={styles.primary} data-document-card={card.id} onClick={() => onEdit(card)}>문서 열기　→</button>}
              {card.kind === "note" && <button type="button" onClick={() => setPreview(card.id)}>메모 보기</button>}
              {card.url && /^https?:\/\//i.test(card.url) && <a href={card.url} target="_blank" rel="noopener noreferrer">원문 열기 ↗</a>}
              {card.kind === "checklist" && <label><input type="checkbox" checked={card.checked ?? false} disabled={!editable}
                onChange={() => commit(value => toggleWorkCheck(value, card.id))} />{card.checked ? "완료" : "미완료"}</label>}
            </article>;
          })}
        </div>
      </div>
    </div>}
    {selected && <section className={styles.preview} aria-label="카드 내용">
      <button type="button" onClick={() => setPreview(undefined)}>← 업무 캔버스</button>
      <h2>{selected.title}</h2><pre>{selected.document?.content ?? selected.body}</pre>
    </section>}
    {cards.length > 0 && <div className={styles.zoom}>
      <button type="button" aria-label="축소" disabled={zoom <= 0.5} onClick={() => setZoom(Math.max(.5, zoom - .1))}>−</button>
      {Math.round(zoom * 100)}%
      <button type="button" aria-label="확대" disabled={zoom >= 2} onClick={() => setZoom(Math.min(2, zoom + .1))}>＋</button>
      <button type="button" aria-label="모든 카드 보기" onClick={() => {
        const el = viewport.current;
        if (el) { el.scrollTo(0, 0); setZoom(Math.min(1, el.clientWidth / width, el.clientHeight / height)); }
      }}><UiIcon name="expand" size={16} /></button>
    </div>}
  </div>;
}
