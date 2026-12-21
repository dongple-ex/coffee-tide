import { isValidProfile, parseProfile } from "@/lib/driveMemo/profile";
import type { DraftEntry } from "./draftStore";

export const MAX_LENGTH = 16000;
export const errors = {
  denied: "Drive 연결을 취소했습니다. 기존 로그인과 설정은 그대로 유지됩니다.",
  disabled: "현재 이 계정에서는 시범 기능을 사용할 수 없습니다.",
  auth: "로그인이 필요합니다. CoffeeTide에 로그인한 뒤 다시 시도해 주세요.",
  account: "현재 계정으로 이 메모에 접근할 수 없습니다. 로그인한 계정을 확인해 주세요.",
  expired: "Drive 연결이 만료되었습니다. 같은 Google 계정으로 다시 연결해 주세요.",
  paused: "개인 메모·프로필·AI 기억의 Drive 연결을 해제했습니다. Drive 파일과 다른 Google 연동은 그대로 유지됩니다.",
  changed: "연결이 바뀌었습니다. 불러온 메모와 초안을 확인한 뒤 다시 저장해 주세요.",
  scope: "개인 메모를 저장하려면 Drive 접근 권한이 필요합니다.",
  conflict: "최신본을 확인하지 못했습니다. 내 초안을 유지했으니 다시 열어 주세요.",
  permission: "메모 접근 권한을 확인할 수 없습니다. 권한을 복구한 뒤 다시 열어 주세요.",
  quota: "Drive 저장 공간이 부족합니다. 공간을 확보한 뒤 다시 저장해 주세요.",
  retry: "요청을 완료하지 못했습니다. 잠시 후 다시 시도해 주세요.",
  invalid: "메모 내용을 확인해 주세요. 공백만 입력하거나 16,000자를 넘기면 저장할 수 없습니다.",
  unavailable: "Drive 개인 메모에 연결할 수 없습니다. 잠시 후 다시 시도해 주세요.",
};

export type Issue = keyof typeof errors;
const permissionIssues = {
  sharing: "전용 폴더나 파일에 소유자 외의 권한이 있습니다. 공유 상태를 확인해 주세요.",
  inherited: "전용 폴더나 파일의 직접 소유 권한을 확인하지 못했습니다. 상위 폴더의 권한을 확인해 주세요.",
  missing: "Drive에서 소유자의 권한 목록을 받지 못했습니다. 연결을 확인해 주세요.",
  signature: "같은 이름의 폴더를 이 계정의 전용 폴더로 확인할 수 없습니다.",
};
type Binding = { owner: string; connection: string };
type SaveRequest = { text: string; version: string | null; ticket: string };
export type Memo = Binding & {
  ticket: string;
  version: string | null;
  text: string;
  draft: string;
  comparing?: boolean;
  recovered?: DraftEntry["recovered"];
};
export type Action = "open" | "save" | "resume" | "disconnect" | "export";
export type View = {
  memo?: Memo;
  owner?: string;
  binding?: Binding;
  issue?: Issue;
  detail?: string;
  busy?: Action;
  locked?: boolean;
  disconnected?: boolean;
  confirming?: boolean;
};

class MemoFailure extends Error {
  constructor(readonly issue: Issue, readonly detail?: string) {
    super(issue);
  }
}

async function requestMemo(signal: AbortSignal, path: "" | "/profile" | "/status" | "/disconnect", body?: Binding | SaveRequest) {
  const response = await fetch(`/api/drive-memo${path}`, {
    cache: "no-store",
    signal,
    ...(body && {
      method: path === "/disconnect" ? "POST" : "PUT",
      headers: { "Content-Type": "application/json", "X-CoffeeTide-Memo": "1" },
      body: JSON.stringify(body),
    }),
  });
  const fallback = response.status === 401 ? "auth" : response.status === 403 ? "account" : "unavailable";
  const data = await response.json().catch(() => {
    throw new MemoFailure(fallback);
  });
  signal.throwIfAborted();
  if (!response.ok) {
    const issue = typeof data?.error === "string" && Object.hasOwn(errors, data.error) ? data.error : fallback;
    const detail = issue === "permission" && typeof data?.detail === "string" && Object.hasOwn(permissionIssues, data.detail)
      ? permissionIssues[data.detail as keyof typeof permissionIssues] : undefined;
    throw new MemoFailure(issue, detail);
  }
  return data;
}

async function checkSession(signal: AbortSignal, owner?: string): Promise<Binding | null> {
  const status = await requestMemo(signal, "/status");
  if (status?.enabled !== true) {
    throw new MemoFailure("disabled");
  }
  if (typeof status.owner !== "string" || !status.owner || (owner !== undefined && status.owner !== owner)) {
    throw new MemoFailure("account");
  }
  if (status.paused === true) {
    throw new MemoFailure("paused");
  }
  if (status.connected === false && status.paused === false) {
    return null;
  }
  if (status.connected !== true || typeof status.connection !== "string" || !status.connection) {
    throw new MemoFailure("unavailable");
  }
  return { owner: status.owner, connection: status.connection };
}

function errorCode(error: unknown): Issue {
  return error instanceof MemoFailure ? error.issue : "unavailable";
}

export function disconnected(issue: Issue) {
  return issue === "paused" || issue === "expired" || issue === "scope";
}

export async function connectionProblem(signal: AbortSignal, binding: Binding): Promise<Issue | undefined> {
  try {
    const current = await checkSession(signal, binding.owner);
    if (current?.connection !== binding.connection) {
      return "expired";
    }
  } catch (error) {
    if (!signal.aborted) {
      return errorCode(error);
    }
  }
}

export function canSave(view: View, profile = false) {
  const { memo, locked, busy } = view;
  if (!memo || locked || busy || view.confirming || memo.comparing || memo.draft === memo.text) {
    return false;
  }
  if (profile) {
    const fields = parseProfile(memo.draft);
    return !!fields && isValidProfile(fields);
  }
  return !!memo.draft.trim() && memo.draft.length <= MAX_LENGTH;
}

function reconcile(previous: Memo | undefined, latest: Omit<Memo, "draft">, conflict: boolean): Memo {
  const dirty = previous && previous.draft !== previous.text;
  const draft = dirty ? previous.draft : latest.text;
  const changed = previous && (previous.version !== latest.version || previous.text !== latest.text);
  const comparing = draft !== latest.text && !!(previous?.comparing || conflict || changed);
  const reuse = dirty && !conflict && !changed && previous.connection === latest.connection;
  const recovered = draft !== latest.text ? previous?.recovered : undefined;
  return { ...latest, draft, comparing, recovered, ticket: reuse ? previous.ticket : latest.ticket };
}

export async function runAction(view: View, action: Action, signal: AbortSignal, oauthError?: Issue,
  onExport?: (text: string) => void, profile = false): Promise<View> {
  const path = profile ? "/profile" : "";
  const { memo, issue } = view;
  const binding = view.binding ?? memo;
  const owner = binding?.owner ?? view.owner;
  if ((action === "save" && !canSave(view, profile)) || (!memo && action === "export") || (!binding && action === "disconnect")) {
    return view;
  }
  let verified = false;
  let reading = false;
  try {
    const current = owner ? await checkSession(signal, owner) : null;
    const connection = current?.connection;
    signal.throwIfAborted();
    if (action === "export" && memo) {
      const ownDraft = memo.draft !== memo.text && (issue === "expired" || issue === "permission");
      if (connection !== memo.connection && !(ownDraft && (!connection || issue === "permission"))) {
        throw new MemoFailure("expired");
      }
      if (view.locked && !ownDraft) {
        throw new MemoFailure("permission");
      }
      onExport?.(memo.draft);
      return view;
    }
    if (owner && !connection) {
      throw new MemoFailure("expired");
    }
    if (action === "disconnect" && binding) {
      if (!current || binding.connection !== connection) {
        throw new MemoFailure("expired");
      }
      const result = await requestMemo(signal, "/disconnect", current);
      if (result?.owner !== owner || result.connected !== false) {
        throw new MemoFailure("unavailable");
      }
      return { memo, owner, locked: true, issue: "paused", disconnected: true };
    }
    const replaced = memo && memo.connection !== connection;
    verified = !!connection && !replaced && !view.locked;
    const save = action === "save" && memo && !replaced
      ? { text: memo.draft, version: memo.version, ticket: memo.ticket } : undefined;
    reading = true;
    let conflict = false;
    const data = await requestMemo(signal, path, save).catch((error: unknown) => {
      if (!save || !(error instanceof MemoFailure) || error.issue !== "conflict") {
        throw error;
      }
      conflict = true;
      return requestMemo(signal, path);
    });
    reading = false;
    if (owner && data?.owner !== owner) {
      throw new MemoFailure("account");
    }
    if (data?.connected === false) {
      return { owner: data.owner, memo, locked: true, disconnected: true,
        issue: oauthError ?? (data.paused ? "paused" : memo ? "expired" : undefined) };
    }
    if (data?.connected !== true || typeof data.owner !== "string" || !data.owner ||
        typeof data.connection !== "string" || !data.connection ||
        typeof data.ticket !== "string" || !data.ticket || typeof data.text !== "string" ||
        (data.version !== null && typeof data.version !== "string")) {
      throw new MemoFailure("unavailable");
    }
    if (profile && data.version !== null) {
      const parsed = parseProfile(data.text);
      if (!parsed || !isValidProfile(parsed)) { throw new MemoFailure("permission"); }
    }
    if (save && !conflict && (data.version === null || data.text !== memo?.draft)) {
      throw new MemoFailure("retry");
    }
    verified = false;
    if ((connection && connection !== data.connection) || (await checkSession(signal, data.owner))?.connection !== data.connection) {
      throw new MemoFailure("expired");
    }
    const { ticket, version, text } = data;
    const next = reconcile(memo, { owner: data.owner, connection: data.connection, ticket, version, text }, conflict);
    return { memo: next, issue: action === "save" && replaced ? "changed" : oauthError };
  } catch (error) {
    if (signal.aborted) {
      return view;
    }
    const code = errorCode(error);
    const locked = !verified || disconnected(code) || ["auth", "disabled", "account", "permission"].includes(code);
    if (reading && locked && ["permission", "retry", "quota", "conflict", "unavailable"].includes(code)) {
      try {
        const active = await checkSession(signal, owner);
        if (active) {
          return { owner: active.owner, memo, binding: active, issue: code, locked, detail: error instanceof MemoFailure ? error.detail : undefined };
        }
        return { owner, memo, issue: "expired", locked, disconnected: true };
      } catch (statusError) {
        if (signal.aborted) {
          return view;
        }
        const issue = errorCode(statusError);
        return { owner, memo, issue, locked, disconnected: disconnected(issue) };
      }
    }
    return { owner, memo, issue: code, locked, disconnected: disconnected(code) };
  }
}
