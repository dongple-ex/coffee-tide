import type { TerminalAiProvider, TerminalAiStatus } from "../ai/desktopAi";

interface ExecutionScope {
  requestId: string;
  provider: TerminalAiProvider;
  accountGeneration: number;
  billingRevision: number;
  executionHash: string;
}

export interface PersonalCliApproval extends ExecutionScope {
  confirmUnknownRemaining: boolean;
}

export interface PersonalCliRequest extends ExecutionScope {
  account: Pick<TerminalAiStatus["account"], "loggedIn" | "authMethod">;
  billingMode: "subscription" | "api" | "unknown";
  apiKeyOverride: boolean | null;
  extraCharges?: "blocked" | "possible" | "unknown";
  remaining: "available" | "unknown" | "exhausted";
  modelAllowed: boolean;
  allowUnknownRemaining?: boolean;
  trigger: "direct" | "automatic" | "fallback";
  alreadyStarted: boolean;
}

function count(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}

export function personalCliDecision(request: PersonalCliRequest, approval: PersonalCliApproval | null) {
  if (request.modelAllowed !== true || request.trigger !== "direct" || request.alreadyStarted !== false) {
    return { allowed: false, reason: "MODEL_BLOCKED" } as const;
  }
  const { account, provider, accountGeneration, billingRevision, executionHash, requestId } = request;
  if (account?.loggedIn !== true || !((provider === "codex_cli" && account.authMethod === "ChatGPT") ||
    (provider === "claude_cli" && account.authMethod === "Claude 구독"))) {
    return { allowed: false, reason: "ACCOUNT_UNVERIFIED" } as const;
  }
  if (request.billingMode !== "subscription" || request.apiKeyOverride !== false || request.extraCharges !== "blocked") {
    return { allowed: false, reason: "BILLING_UNVERIFIED" } as const;
  }
  if (!approval || typeof requestId !== "string" || !requestId.trim() || requestId !== approval.requestId ||
    !count(accountGeneration) || !accountGeneration || accountGeneration !== approval.accountGeneration ||
    !count(billingRevision) || !billingRevision || billingRevision !== approval.billingRevision ||
    provider !== approval.provider || typeof executionHash !== "string" || !/^[0-9a-f]{64}$/.test(executionHash) ||
    executionHash !== approval.executionHash) {
    return { allowed: false, reason: "APPROVAL_MISMATCH" } as const;
  }
  if (request.remaining === "unknown") {
    if (request.allowUnknownRemaining !== true) { return { allowed: false, reason: "UNKNOWN_REMAINING" } as const; }
    if (approval.confirmUnknownRemaining !== true) { return { allowed: false, reason: "CONFIRM_REMAINING" } as const; }
    return { allowed: true, warning: "UNKNOWN_REMAINING" } as const;
  }
  if (request.remaining !== "available") { return { allowed: false, reason: "LIMIT_UNAVAILABLE" } as const; }
  return { allowed: true, warning: null } as const;
}

export interface DeviceBudget {
  limit: number | null;
  used: number;
  reserved: number;
  cleanupReserve: number;
}

type Communication = "poll" | "approval" | "renewal" | "start" | "delivery" | "reconnect" | "enroll" | "stop" | "cleanup";

export function communicationDecision(budget: DeviceBudget, kind: Communication, units = 1) {
  const { limit, used, reserved, cleanupReserve } = budget;
  if (limit === null || !count(limit) || !count(used) || !count(reserved) || !count(cleanupReserve) ||
    cleanupReserve > limit || !count(units) || !units) {
    return { allowed: false, status: "unverified" } as const;
  }
  const normal = limit - cleanupReserve;
  const ceiling = kind === "stop" || kind === "cleanup" ? limit : normal;
  if (units > ceiling - used - reserved) { return { allowed: false, status: "stopped" } as const; }
  const total = used + reserved + units;
  return { allowed: true, status: total >= normal ? "stopped" : total >= normal - Math.floor(normal / 5) ? "warning" : "normal" } as const;
}

interface PendingConfirmation {
  sentAt: number;
  state: "pending" | "approved" | "cancelled" | "expired";
  checks: number;
  lastCheckAt: number | null;
}

const POLL_INTERVAL = 300_000;
const CONFIRM_INTERVAL = 15_000;
const CONFIRM_WINDOW = 120_000;
const START_WINDOW = 45_000;

export function dueDevicePoll(now: number, lastPollAt: number | null, pending?: PendingConfirmation): "poll" | "approval" | null {
  if (!count(now) || (lastPollAt !== null && (!count(lastPollAt) || now < lastPollAt))) { return null; }
  if (lastPollAt === null || now - lastPollAt >= POLL_INTERVAL) { return "poll"; }
  if (!pending || pending.state !== "pending") { return null; }
  const { sentAt, checks, lastCheckAt } = pending;
  if (!count(sentAt) || !count(checks) || checks >= 8 || now - sentAt >= CONFIRM_WINDOW + START_WINDOW) { return null; }
  if ((checks === 0) !== (lastCheckAt === null)) { return null; }
  if (lastCheckAt !== null && (!count(lastCheckAt) || lastCheckAt < sentAt || lastCheckAt - sentAt > CONFIRM_WINDOW)) {
    return null;
  }
  if (now - (lastCheckAt ?? sentAt) < CONFIRM_INTERVAL) { return null; }
  const elapsed = now - sentAt;
  if (elapsed > CONFIRM_WINDOW - CONFIRM_INTERVAL) {
    return elapsed > CONFIRM_WINDOW ? "approval" : null;
  }
  return elapsed >= (checks + 1) * CONFIRM_INTERVAL ? "approval" : null;
}
