import { choiceLabel, type Preference } from "@/lib/driveMemo/memoryPolicy";
import type { CopilotMessage } from "@/lib/copilotPairs";

type Info = {
  revision: string; version: string | null; connection: string | null; epoch: string; ids: string[]; external: false;
};
export type Turn = { owner: string; revision: string; permit: string };
export type Display = { preferences: { key: Preference; value: string }[]; expires: number };
const turns = new WeakMap<CopilotMessage, Turn>();

async function request(owner: string, body: object, signal: AbortSignal) {
  const response = await fetch("/api/drive-memo/personalization", {
    method: "POST", cache: "no-store", signal,
    headers: { "Content-Type": "application/json", "X-CoffeeTide-Memo": "1" },
    body: JSON.stringify({ owner, ...body }),
  });
  if (!response.ok) { throw new Error("personalization unavailable"); }
  const data = await response.json();
  signal.throwIfAborted();
  if (data?.external !== false) { throw new Error("unexpected purpose"); }
  return data;
}

function checkedInfo(data: Info) {
  if (!data.revision || typeof data.revision !== "string" || typeof data.epoch !== "string" ||
      (data.connection !== null && typeof data.connection !== "string") ||
      (data.version !== null && typeof data.version !== "string") ||
      !Array.isArray(data.ids) || !data.ids.every(id => typeof id === "string")) {
    throw new Error("invalid approval");
  }
  return data;
}

export async function readPersonalization(owner: string, signal: AbortSignal) {
  return checkedInfo(await request(owner, { action: "inspect" }, signal));
}

export async function setPersonalization(previous: Info, owner: string, ids: string[], signal: AbortSignal) {
  const { revision, version, epoch, connection } = previous;
  const data = checkedInfo(await request(owner, {
    action: "configure", approved: true, revision, version, epoch, connection, ids,
  }, signal));
  if (data.revision === revision || data.ids.length !== ids.length || ids.some(id => !data.ids.includes(id))) {
    throw new Error("approval changed");
  }
  return data;
}

export async function beginTurn(owner: string, signal: AbortSignal): Promise<Turn | null> {
  const { permit, revision } = await request(owner, { action: "begin" }, signal);
  if (!permit || typeof permit !== "string" || !revision || typeof revision !== "string") { return null; }
  return { owner, revision, permit };
}

export async function startBaristaTurn(owner?: string) {
  if (!owner || document.hidden) { return null; }
  try {
    return await beginTurn(owner, AbortSignal.timeout(3000));
  } catch {
    return null;
  }
}

export function attachTurn(message: CopilotMessage, turn: Turn | null) {
  if (turn && message.role === "ai") { turns.set(message, turn); }
  return message;
}

export function turnFor(message?: CopilotMessage) {
  return message && turns.get(message);
}

export async function resolveTurn(turn: Turn, signal: AbortSignal): Promise<Display> {
  const started = Date.now();
  const { preferences, now, expiresAt } = await request(turn.owner, { action: "apply", permit: turn.permit }, signal);
  if (!Array.isArray(preferences) || !preferences.length || !Number.isSafeInteger(now) ||
      !Number.isSafeInteger(expiresAt) || !preferences.every(item => item && choiceLabel(item.key, item.value)) ||
      new Set(preferences.map(item => item.key)).size !== preferences.length) {
    throw new Error("invalid display");
  }
  const current = await beginTurn(turn.owner, signal);
  const expires = started + expiresAt - now;
  if (current?.permit !== turn.permit || current.revision !== turn.revision || Date.now() >= expires) {
    throw new Error("approval changed");
  }
  return { preferences, expires };
}
