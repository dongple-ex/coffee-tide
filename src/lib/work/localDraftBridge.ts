import type { DeviceRunRef, RegisteredPc } from "./devicePlan";
import { openTerminalWork, terminalAiConnectionVersion, type TerminalAiProvider, type TerminalWorkReceipt } from "../ai/desktopAi";
import { byteLength, workHash } from "./client";
import { personalCliDecision, type PersonalCliRequest } from "./personalPolicy";

const billingBlocks = {
  api_override: "API 키 또는 다른 결제 경로가 우선할 수 있어 작성을 차단했습니다.",
  account_unverified: "CLI 구독 계정을 확인할 수 없습니다. PC에서 로그인 상태를 확인해 주세요.",
  account_mismatch: "한도를 조회한 계정과 현재 CLI 계정이 일치하는지 확인할 수 없습니다.",
  personal_only: "이 CLI 계정에서 지원하는 개인 구독을 확인하지 못했습니다.",
  usage_unverified: "구독 한도나 추가 과금 여부를 확인할 수 없어 작성을 차단했습니다.",
  limit_reached: "구독 한도에 도달했습니다. 한도가 갱신된 뒤 다시 확인해 주세요.",
  credits_available: "구독 한도 이후 크레딧이 자동 사용될 수 있어 작성을 차단했습니다.",
  credits_unverified: "크레딧 잔액을 확인할 수 없어 작성을 차단했습니다.",
  model_unverified: "일반 구독으로 사용할 수 있는 모델인지 확인할 수 없습니다. PC의 CLI 모델 설정을 확인해 주세요.",
  reload_unverified: "사용 가능한 크레딧은 없지만 자동 충전 설정을 확인할 수 없어 작성을 차단했습니다.",
  claude_credits_unverified: "Claude 구독 로그인은 확인했지만 사용 한도와 추가 과금 차단 여부는 확인할 수 없습니다.",
  claude_reload_unverified: "Claude Max 구독 잔여량과 추가 크레딧 사용 차단을 확인했습니다. 자동 충전 꺼짐은 PC에서 직접 확인해 주세요.",
};

export interface LocalDraftStatus extends Omit<PersonalCliRequest, "trigger" | "alreadyStarted"> {
  workInputVersion: 1;
  billingCheck?: keyof typeof billingBlocks;
  canConfirmReload?: true;
  canConfirmClaudeMax?: true;
  model: string;
  ticket: string;
  extraCharges: NonNullable<PersonalCliRequest["extraCharges"]>;
  allowUnknownRemaining: boolean;
}

type Session = Omit<Awaited<ReturnType<typeof openTerminalWork>>, "data">;
const prepared = new WeakMap<LocalDraftStatus, Session & { confirmedOnPc?: true }>();
const blocked = {
  MODEL_BLOCKED: "허용된 업무 모델과 실행 경로를 확인할 수 없습니다. PC의 터미널 AI 설정을 확인해 주세요.",
  ACCOUNT_UNVERIFIED: "본인 구독 계정을 확인할 수 없습니다. PC에서 CLI 로그인 방식을 확인해 주세요.",
  BILLING_UNVERIFIED: "API 키 사용 또는 추가 과금 가능성을 배제할 수 없어 작성을 차단했습니다.",
  APPROVAL_MISMATCH: "승인한 요청과 현재 상태가 다릅니다. 자료와 비용을 다시 확인해 주세요.",
  UNKNOWN_REMAINING: "남은 구독 한도를 확인할 수 없어 작성을 차단했습니다.",
  CONFIRM_REMAINING: "구독 사용량이 줄 수 있습니다. 남은 한도를 확인할 수 없습니다. 이번 작성에 동의해 주세요.",
  LIMIT_UNAVAILABLE: "구독 한도가 소진되어 작성할 수 없습니다.",
};

function promptHash(prompt: string) {
  if (typeof prompt !== "string" || !prompt.trim() || /[\ud800-\udfff]/u.test(prompt) || byteLength(prompt) > 48000) {
    throw new Error("업무 입력을 확인해 주세요. 자료를 포함해 48,000바이트까지 보낼 수 있습니다.");
  }
  return workHash(prompt);
}

function reloadEligible(status: LocalDraftStatus) {
  return status.provider === "codex_cli" && status.billingCheck === "reload_unverified" && status.extraCharges === "unknown" &&
    status.account.loggedIn === true && status.account.authMethod === "ChatGPT" && status.billingMode === "subscription" &&
    status.apiKeyOverride === false && status.modelAllowed === true && status.remaining === "available" && !status.allowUnknownRemaining;
}

function claudeMaxEligible(status: LocalDraftStatus) {
  return status.provider === "claude_cli" && status.billingCheck === "claude_reload_unverified" && status.extraCharges === "unknown" &&
    status.account.loggedIn === true && status.account.authMethod === "Claude 구독" && status.billingMode === "subscription" &&
    status.apiKeyOverride === false && status.modelAllowed === true && status.remaining === "available" && !status.allowUnknownRemaining;
}

export async function prepareLocalDraft(provider: TerminalAiProvider, requestId: string, prompt: string, device?: RegisteredPc): Promise<LocalDraftStatus> {
  if (!["codex_cli", "claude_cli"].includes(provider) || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(requestId)) {
    throw new Error("업무 작성 요청 정보가 올바르지 않습니다.");
  }
  const version = terminalAiConnectionVersion();
  const executionHash = await promptHash(prompt);
  if (version !== terminalAiConnectionVersion()) { throw new Error("데스크톱 연결이 변경되었습니다. 다시 확인해 주세요."); }
  const { data, ...session } = await openTerminalWork(provider, requestId, executionHash, device);
  const value = data as LocalDraftStatus & { device?: RegisteredPc };
  if (value?.device?.deviceId !== device?.deviceId || value?.device?.generation !== device?.generation) {
    throw new Error("등록된 PC를 지원하는 데스크톱 앱을 연결해 주세요.");
  }
  if (value?.workInputVersion !== 1 || value.provider !== provider || value.requestId !== requestId ||
    value.executionHash !== executionHash || typeof value.ticket !== "string" || !/^[a-f0-9]{64}$/.test(value.ticket) ||
    typeof value.model !== "string" || value.model.length > 100 || (value.modelAllowed && !value.model.trim()) ||
    ![true, false, null].includes(value.account?.loggedIn) ||
    (value.account.authMethod !== undefined && typeof value.account.authMethod !== "string") ||
    !Number.isSafeInteger(value.accountGeneration) || value.accountGeneration < 1 ||
    !Number.isSafeInteger(value.billingRevision) || value.billingRevision < 1 ||
    !["subscription", "api", "unknown"].includes(value.billingMode) || ![true, false, null].includes(value.apiKeyOverride) ||
    !["blocked", "possible", "unknown"].includes(value.extraCharges) ||
    !["available", "unknown", "exhausted"].includes(value.remaining) ||
    (value.billingCheck !== undefined && (typeof value.billingCheck !== "string" || !Object.hasOwn(billingBlocks, value.billingCheck))) ||
    typeof value.modelAllowed !== "boolean" || typeof value.allowUnknownRemaining !== "boolean" ||
    (value.canConfirmReload !== undefined && (value.canConfirmReload !== true || !reloadEligible(value))) ||
    (value.canConfirmClaudeMax !== undefined && (value.canConfirmClaudeMax !== true || !claudeMaxEligible(value)))) {
    throw new Error("데스크톱의 업무 작성 확인 정보가 올바르지 않습니다. 다시 연결해 주세요.");
  }
  const status: LocalDraftStatus = Object.freeze({
    workInputVersion: 1, provider, requestId, executionHash, ticket: value.ticket, model: value.model,
    account: Object.freeze({ loggedIn: value.account.loggedIn, authMethod: value.account.authMethod }),
    accountGeneration: value.accountGeneration, billingRevision: value.billingRevision,
    canConfirmReload: value.canConfirmReload, canConfirmClaudeMax: value.canConfirmClaudeMax,
    billingCheck: value.billingCheck, billingMode: value.billingMode, apiKeyOverride: value.apiKeyOverride, extraCharges: value.extraCharges,
    remaining: value.remaining, modelAllowed: value.modelAllowed, allowUnknownRemaining: value.allowUnknownRemaining,
  });
  prepared.set(status, session);
  return status;
}

export async function confirmLocalReload(status: LocalDraftStatus, signal: AbortSignal): Promise<LocalDraftStatus> {
  const session = prepared.get(status);
  if (!session?.current() || !((status.canConfirmReload && reloadEligible(status)) ||
    (status.canConfirmClaudeMax && claudeMaxEligible(status)))) { throw new Error(blocked.APPROVAL_MISMATCH); }
  prepared.delete(status);
  let ticket;
  try {
    ticket = await session.confirmReload(status.ticket, signal);
    signal.throwIfAborted();
  } catch (error) {
    await session.discard();
    throw error;
  }
  const approved = Object.freeze({ ...status, ticket, canConfirmReload: undefined, canConfirmClaudeMax: undefined });
  prepared.set(approved, { ...session, confirmedOnPc: true });
  return approved;
}

export async function discardLocalApproval(status: LocalDraftStatus) {
  const session = prepared.get(status);
  if (session?.confirmedOnPc) {
    prepared.delete(status);
    await session.discard();
  }
}

export function localDraftBlock(status: LocalDraftStatus, confirmUnknownRemaining: boolean): string | null {
  const session = prepared.get(status);
  if (!session?.current()) { return blocked.APPROVAL_MISMATCH; }
  const confirmed = session.confirmedOnPc && !confirmUnknownRemaining && (reloadEligible(status) || claudeMaxEligible(status));
  if (status.billingCheck && !confirmed) { return billingBlocks[status.billingCheck]; }
  const decision = personalCliDecision({ ...status, extraCharges: confirmed ? "blocked" : status.extraCharges,
    trigger: "direct", alreadyStarted: false }, { ...status, confirmUnknownRemaining });
  return decision.allowed ? null : blocked[decision.reason];
}

export interface LocalExecution {
  requestId: string;
  provider: TerminalAiProvider;
  configuredModel: string;
  responseModel?: string;
  executionHash: string;
  bytes: number;
}

export async function runLocalDraft(status: LocalDraftStatus, prompt: string, confirmUnknownRemaining: boolean, signal: AbortSignal,
  onSend?: (receipt: TerminalWorkReceipt) => void, onReply?: (execution: LocalExecution) => void, deviceRun?: DeviceRunRef): Promise<string> {
  const session = prepared.get(status);
  const reason = localDraftBlock(status, confirmUnknownRemaining);
  if (!session || reason) { throw new Error(reason ?? blocked.APPROVAL_MISMATCH); }
  prepared.delete(status);
  try {
    if (await promptHash(prompt) !== status.executionHash) { throw new Error(blocked.APPROVAL_MISMATCH); }
    if (signal.aborted) { throw new Error("업무 작성 요청을 취소했습니다."); }
    if (!session.current()) { throw new Error(blocked.APPROVAL_MISMATCH); }
    onSend?.({ workInputVersion: 1, provider: status.provider, requestId: status.requestId, executionHash: status.executionHash });
    const reply = await session.send(prompt, status.ticket, confirmUnknownRemaining === true, signal, deviceRun);
    if (signal.aborted || !session.current() || reply.configuredModel !== status.model) { throw new Error(blocked.APPROVAL_MISMATCH); }
    const responseModel = typeof reply.model === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,99}$/.test(reply.model)
      ? reply.model : undefined;
    onReply?.({ provider: status.provider, requestId: status.requestId, executionHash: status.executionHash,
      configuredModel: status.model, responseModel, bytes: byteLength(prompt) });
    return reply.answer;
  } catch (error) {
    if (session.confirmedOnPc) { await session.discard(); }
    throw error;
  }
}
