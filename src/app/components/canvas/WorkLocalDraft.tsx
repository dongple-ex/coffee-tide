"use client";

import { useState, type ReactNode } from "react";
import { TERMINAL_AI_USAGE, type TerminalAiProvider, type TerminalWorkReceipt } from "@/lib/ai/desktopAi";
import type { WorkBindings } from "@/lib/canvas/workCommit";
import { rawRange, textareaText, type WorkRange } from "@/lib/canvas/workEditorText";
import { byteLength, workHash, workRequest, WorkRequestError, type PanelDraft } from "@/lib/work/client";
import { approvalText, isDeviceId, type RegisteredPc } from "@/lib/work/devicePlan";
import { WorkDeviceChoice } from "./WorkDeviceChoice";
import {
  deviceSelection, draftApprovalHash, localResult, saveLocalResult, verifyLocalInput, type DraftReceipt, type DraftSource, type LocalInput, type LocalResult,
} from "@/lib/work/localDraftClient";
import { confirmLocalReload, discardLocalApproval, localDraftBlock, prepareLocalDraft, runLocalDraft, type LocalDraftStatus } from "@/lib/work/localDraftBridge";
import styles from "./WorkDraftComposer.module.css";

interface Props {
  provider: TerminalAiProvider;
  input: LocalInput;
  current: () => WorkBindings;
  sources: DraftSource[];
  busy: boolean;
  valid: boolean;
  perform: (operation: (signal: AbortSignal) => Promise<void>) => void;
  cancel: (confirming: boolean) => void;
  held?: LocalResult;
  access?: "save" | "copy";
  recheck: (value: LocalResult, signal: AbortSignal) => Promise<void>;
  delivery: (receipt?: TerminalWorkReceipt) => void;
  pending: (identity?: PanelDraft["pending"]) => void;
  registered: (question: string, signal: AbortSignal) => Promise<void>;
  hold: (value?: LocalResult) => void;
  saved: (value: LocalResult) => void;
  children: ReactNode;
}

interface Review {
  input: LocalInput;
  prompt: string;
  status: LocalDraftStatus;
  approvalHash: string;
}

export function PcDraftReceipt({ value }: { value: DraftReceipt }) {
  return <details className={styles.card} data-pc-receipt="">
    <summary>이 탭의 최근 PC 작성 · {value.provider === "codex_cli" ? "Codex" : "Claude"}</summary>
    <small>설정 모델 · {value.configuredModel}</small>
    <small>응답 모델 · {value.responseModel ?? "미확인"}</small>
    <small>전송량 · {value.bytes.toLocaleString()}바이트</small>
    <small>요청 번호 · {value.executionHash.slice(0, 10)} · 승인 범위 · {value.approvalHash.slice(0, 10)}</small>
  </details>;
}

export function WorkLocalDraft(props: Props) {
  const { input, provider, current, busy, sources, perform, held } = props;
  const [device, setDevice] = useState<RegisteredPc | null>();
  const [cardId, setCardId] = useState("");
  const [range, setRange] = useState<WorkRange>();
  const [review, setReview] = useState<Review>();
  const [confirm, setConfirm] = useState(false);
  const [running, setRunning] = useState(false);
  const [confirming, setConfirming] = useState<string>();
  const source = sources.find(row => row.cardId === cardId);
  const text = source?.document.content ?? "";

  function observe(node: HTMLTextAreaElement | null) {
    if (!node) { return; }
    const select = () => setRange(rawRange(text, { start: node.selectionStart, end: node.selectionEnd }));
    node.addEventListener("select", select);
    node.addEventListener("selectionchange", select);
    return () => { node.removeEventListener("select", select); node.removeEventListener("selectionchange", select); };
  }

  async function prepare(signal: AbortSignal) {
    if (device === null || !props.valid || (cardId && (!source || !range))) { return; }
    const chosen = { ...input, selection: source && range ? { source, range } : undefined };
    const requestId = crypto.randomUUID();
    const prompt = await verifyLocalInput(chosen, requestId, current, signal);
    signal.throwIfAborted();
    const status = await prepareLocalDraft(provider, requestId, prompt, device);
    const approvalHash = await draftApprovalHash(chosen, status);
    signal.throwIfAborted();
    setConfirm(false);
    setReview({ prompt, status, input: chosen, approvalHash });
  }

  async function save(result: LocalResult, signal: AbortSignal) {
    try {
      await saveLocalResult(result, current, signal);
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof WorkRequestError && ([401, 403, 404, 410].includes(error.status) ||
          (error.status === 409 && error.code !== "REVISION_CHANGED"))) {
        props.hold(undefined);
        throw new Error("이미 PC에 보냈으나 자료 또는 권한이 변경되어 결과를 폐기했습니다. " + error.message);
      }
      await props.recheck(result, signal);
      throw error;
    }
    signal.throwIfAborted();
    props.saved(result);
  }

  async function runRegistered(target: RegisteredPc, chosen: LocalInput, status: LocalDraftStatus, prompt: string, signal: AbortSignal) {
    const blocked = localDraftBlock(status, confirm);
    if (blocked) { throw new Error(blocked); }
    const { requestId, executionHash, provider, model, accountGeneration, billingRevision } = status;
    const approval = { requestId, executionHash, provider, model, accountGeneration, billingRevision,
      confirmUnknownRemaining: confirm, bytes: byteLength(prompt) };
    const check = await deviceSelection(chosen);
    const approvalHash = await workHash(approvalText(input.owner, target, check, approval));
    const promptHash = await workHash(chosen.question);
    signal.throwIfAborted();
    props.pending({ requestId, threadId: requestId, signature: approvalHash, promptHash });
    const body = { executionTarget: "device", ...target, check, ...approval, approvalHash, approved: true };
    let accepted;
    try {
      accepted = await workRequest<{ runId: string; executionTarget: string; requestId: string; status: string; repeated: boolean }>(
        input.owner, "/api/work-runs", { method: "POST", body, signal });
    } catch (issue) {
      if (issue instanceof WorkRequestError && issue.status >= 400 && issue.status < 500) { props.pending(); }
      throw issue;
    }
    signal.throwIfAborted();
    if (!isDeviceId(accepted.runId) || accepted.requestId !== requestId || accepted.executionTarget !== "device" ||
        accepted.status !== "queued" || accepted.repeated !== false) {
      throw new Error("이미 접수됐거나 접수를 확인할 수 없습니다. 작업함에서 확인해 주세요.");
    }
    if (await verifyLocalInput(chosen, requestId, current, signal) !== prompt) {
      throw new Error("승인한 내용이 바뀌어 PC에 보내지 않았습니다.");
    }
    await runLocalDraft(status, prompt, confirm, signal, undefined, undefined, { ...target, runId: accepted.runId, approvalHash });
    signal.throwIfAborted();
    await props.registered(chosen.question, signal);
  }

  async function submit(signal: AbortSignal) {
    if (!review || !props.valid || review.input.version !== input.version) { return; }
    const reason = localDraftBlock(review.status, confirm);
    if (reason && !review.status.canConfirmReload && !review.status.canConfirmClaudeMax) { throw new Error(reason); }
    const { prompt } = review;
    let status = review.status;
    setReview(undefined);
    setRunning(true);
    try {
      if (status.canConfirmReload || status.canConfirmClaudeMax) {
        setConfirming(status.executionHash.slice(0, 10));
        status = await confirmLocalReload(status, signal);
        setConfirming(undefined);
      }
      const chosen = { ...input, selection: source && range ? { source, range } : undefined };
      if (await draftApprovalHash(chosen, status) !== review.approvalHash ||
          await verifyLocalInput(chosen, status.requestId, current, signal) !== prompt) {
        throw new Error("보낼 내용이 변경되었습니다. 처음부터 다시 확인해 주세요.");
      }
      signal.throwIfAborted();
      if (device) {
        await runRegistered(device, chosen, status, prompt, signal);
        return;
      }
      let answer;
      let receipt: DraftReceipt | undefined;
      try {
        answer = await runLocalDraft(status, prompt, confirm, signal, props.delivery, execution => {
          receipt = { ...execution, approvalHash: review.approvalHash };
        });
      } catch (issue) {
        const reason = issue instanceof Error ? issue.message : "PC 응답을 받지 못했습니다.";
        throw new Error(reason + " 결과 미확인 · 자동으로 다시 요청하지 않습니다.");
      }
      signal.throwIfAborted();
      const result = localResult(chosen, status.requestId, answer);
      result.receipt = receipt;
      props.delivery(undefined);
      props.hold(result);
      setRunning(false);
      await save(result, signal);
    } finally {
      setConfirming(undefined);
      setRunning(false);
      await discardLocalApproval(status);
    }
  }

  if (held) {
    return <>
      <strong>{busy ? "저장 상태 확인 중…" : props.access === "copy" ? "보드가 바뀌어 복사만 가능합니다." : "저장 미확인 · 이 탭의 결과"}</strong>
      {props.access && <div className={styles.body}>{held.change.draft.content}</div>}
      {props.access && held.receipt && <PcDraftReceipt value={held.receipt} />}
      <small>캔버스를 닫으면 이 결과를 잃을 수 있습니다. 다시 확인하거나 저장할 때 AI를 호출하지 않습니다.</small>
      <div className={styles.line}>
        <button type="button" disabled={busy} onClick={() => props.hold(undefined)}>결과 폐기</button>
        {props.access ? <button type="button" disabled={busy} onClick={() => perform(async signal => {
          await props.recheck(held, signal);
          signal.throwIfAborted();
          await navigator.clipboard.writeText(held.change.draft.content);
        })}>본문 복사</button> : <button type="button" disabled={busy}
          onClick={() => perform(signal => props.recheck(held, signal))}>저장 상태 확인</button>}
        {props.access === "save" && <button type="button" className={styles.primary} disabled={busy}
          onClick={() => perform(signal => save(held, signal))}>다시 저장</button>}
      </div>
    </>;
  }
  if (running) {
    return <div className={styles.line} role="status">
      <strong>{confirming ? "PC 확인창에서 요청 번호 " + confirming + " 확인 중…" : "PC 작성 요청 중…"}</strong>
      <button type="button" onClick={() => props.cancel(Boolean(confirming))}>{confirming ? "확인 취소" : "중단 요청"}</button>
    </div>;
  }
  if (review) {
    const { status, prompt } = review;
    const needsPc = status.canConfirmReload || status.canConfirmClaudeMax;
    const reason = review.input.version !== input.version ? "보드가 변경되었습니다. 자료를 다시 확인해 주세요." :
      needsPc ? null : localDraftBlock(status, confirm);
    return <>
      <div className={styles.explain}>
        <strong>내 PC · {status.provider === "codex_cli" ? "Codex CLI" : "Claude CLI"} · {status.model || "모델 미확인"}</strong>
        <p>{status.account.authMethod || "계정 미확인"} · {status.billingMode === "subscription" ? "구독 확인" : "구독 미확인"}
          {" · "}{status.remaining === "available" ? "포함량 사용 가능" : status.remaining === "exhausted" ? "한도 소진" : "한도 미확인"}</p>
        <p>{status.canConfirmClaudeMax ? "사용 크레딧 결제 비활성 · 자동 충전 꺼짐 직접 확인 필요" :
          status.canConfirmReload ? "크레딧 0 · 자동 충전 꺼짐 직접 확인 필요" :
          status.extraCharges === "blocked" && !status.billingCheck ? "추가 과금 차단 확인" :
          status.extraCharges === "possible" ? "추가 과금 가능" : "추가 과금 차단 미확인"}</p>
        {status.billingCheck && status.billingMode === "subscription" && <p>
          <a href={status.provider === "codex_cli" ? "https://chatgpt.com/settings/usage?tab=analytics" : TERMINAL_AI_USAGE.claude_cli.url}
            target="_blank" rel="noopener noreferrer">{status.provider === "codex_cli" ? "ChatGPT" : "Claude"} 사용량 확인 ↗</a>
          {" · "}CLI와 같은 계정에서 확인해 주세요.
        </p>}
        <p>구독 사용량이 줄 수 있습니다. 유료 API 전환과 자동 재시도는 없습니다.</p>
        <p>{device ? "등록 PC에서 작성합니다. 결과는 서버 작업함에 24시간 보관하고 원래 보드에 연결합니다." :
          "결과는 이 업무의 비공개 보드에 새 문서로 저장합니다."} 텔레그램으로 공유하지 않습니다.</p>
      </div>
      {review.input.selection && <small>이전 초안 · {review.input.selection.source.outputRevision}판 · 선택한 범위 {review.input.selection.range.start + 1}–{review.input.selection.range.end}자</small>}
      <strong>이번에 보낼 내용 · {byteLength(prompt).toLocaleString()} / 48,000바이트</strong>
      <div className={styles.body} data-pc-preview="">{prompt}</div>
      {status.remaining === "unknown" && !localDraftBlock(status, true) &&
        <label className={styles.check}><input type="checkbox" checked={confirm} disabled={busy}
          onChange={e => setConfirm(e.target.checked)} />남은 구독 한도를 알 수 없음을 확인했습니다.</label>}
      {needsPc && !reason && <div className={styles.explain}>
        <strong>요청 번호 {status.executionHash.slice(0, 10)} · 이번 작성만 허용</strong>
        <p>{status.canConfirmClaudeMax ? "Claude 사용량에서 사용 크레딧과 자동 충전이 모두 꺼져 있는지 먼저 확인하세요." : "ChatGPT 사용량에서 자동 충전이 꺼져 있는지 먼저 확인하세요."} PC 확인창에서 계정과 요청 번호를 대조한 뒤 승인하면 한 번 작성합니다. 최초 확인부터 2분간 유효합니다.</p>
      </div>}
      {reason && <p role="alert" className={styles.warning}>{reason}</p>}
      <div className={styles.line}>
        <button type="button" disabled={busy} onClick={() => setReview(undefined)}>자료 다시 선택</button>
        <button type="button" className={styles.primary} disabled={busy || !props.valid || !!reason}
          onClick={() => perform(submit)}>{needsPc ? "PC 확인 후 한 번 작성" : "이 내용으로 한 번 작성"}</button>
      </div>
    </>;
  }
  return <>
    {props.children}
    <WorkDeviceChoice owner={input.owner} device={device} busy={busy} perform={perform} select={target => {
      setDevice(target);
      if (target && source?.local) { setCardId(""); setRange(undefined); }
    }} />
    {device && sources.some(row => row.local) && <small>이 탭에서만 작성한 초안은 현재 탭 방식에서 이어 쓸 수 있습니다.</small>}
    <label className={styles.field}>이어 쓸 초안
      <select aria-label="이어 쓸 초안" disabled={busy} value={cardId} onChange={e => { setCardId(e.target.value); setRange(undefined); }}>
        <option value="">없음 · 새 문서 작성</option>
        {sources.filter(row => !device || !row.local).map(row => <option key={row.cardId} value={row.cardId}>
          {row.document.title} · {row.local ? "이 탭에서 작성" : row.outputRevision + "판"}</option>)}
      </select>
    </label>
    {source && <section className={styles.card}>
      <div className={styles.line}>
        <strong>보드 {input.version}판 · 보낼 문장 선택</strong>
        <button type="button" disabled={busy} onClick={() => setRange({ start: 0, end: text.length })}>전체 본문 선택</button>
      </div>
      <textarea aria-label="이어 쓸 초안 원문" value={textareaText(text)} rows={4} readOnly disabled={busy}
        ref={observe} />
      <small>{range && range.end > range.start ? "선택한 문장 · " + byteLength(text.slice(range.start, range.end)) + "바이트" : "본문에서 보낼 문장을 선택해 주세요."}</small>
      {source.evidence.map(ref => <small key={ref.id}>함께 선택할 근거 · {ref.id} · {ref.revision}판 · {ref.start + 1}–{ref.end}자</small>)}
    </section>}
    <div className={styles.explain}>
      <strong>내 PC에서 한 번 작성</strong>
      <p>요청문과 선택한 부분만 CLI에 보냅니다. 일반 대화와 업무 기억은 제외합니다.</p>
      <p>{device === null ? "PC 등록을 마치거나 현재 탭에서만 작성을 선택해 주세요." :
        device ? "서버에 저장된 결과는 다른 기기의 작업함에서도 확인할 수 있습니다." :
        "완성된 초안은 새 카드로 저장합니다. 작성 중에는 이 탭을 열어 두세요."}</p>
    </div>
    <button type="button" className={styles.primary}
      disabled={busy || device === null || !props.valid || !!cardId && (!source || !range || range.start === range.end)}
      onClick={() => perform(prepare)}>보낼 내용과 비용 확인</button>
  </>;
}
