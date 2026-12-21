import { choiceLabel, durations, type MemoryItem, type Selection } from "@/lib/driveMemo/memoryPolicy";
import { errors, type Issue } from "../editor";

type Status = {
  owner: string;
  connected: boolean;
  connection: string | null;
  enabled: boolean;
  epoch: string;
};

type RecordSet = {
  version: string | null;
  ticket: string;
  items: MemoryItem[];
  expires: number | null;
};

export type MemoryView = {
  status?: Status;
  records?: RecordSet;
  issue?: Issue;
  saved?: boolean;
};

export type Action = "open" | "enable" | "disable" | { selection: Selection; approved: true };

const endpoint = "/api/drive-memo/memory";

class MemoryFailure extends Error {
  constructor(readonly issue: Issue) {
    super(issue);
  }
}

function problem(error: unknown): Issue {
  return error instanceof MemoryFailure ? error.issue : "unavailable";
}

function requireStatus(data: Status, owner?: string) {
  if (!data?.owner || typeof data.owner !== "string" || typeof data.epoch !== "string" ||
      typeof data.enabled !== "boolean" || typeof data.connected !== "boolean" ||
      (data.connected ? typeof data.connection !== "string" || !data.connection : data.connection !== null)) {
    throw new MemoryFailure("unavailable");
  }
  if (owner && data.owner !== owner) {
    throw new MemoryFailure("account");
  }
  const { connection, connected, enabled, epoch } = data;
  return { owner: data.owner, connection, connected, enabled, epoch };
}

function requireSame(status: Status, current: Status) {
  if (status.connection !== current.connection) { throw new MemoryFailure("expired"); }
  if (status.epoch !== current.epoch || status.enabled !== current.enabled) { throw new MemoryFailure("changed"); }
}

async function request(signal: AbortSignal, method = "GET", body?: object) {
  const response = await fetch(endpoint, {
    cache: "no-store", signal, method,
    ...(body && {
      headers: { "Content-Type": "application/json", "X-CoffeeTide-Memo": "1" },
      body: JSON.stringify(body),
    }),
  });
  const data = await response.json();
  signal.throwIfAborted();
  if (!response.ok) {
    const issue = typeof data?.error === "string" && Object.hasOwn(errors, data.error) ? data.error : "unavailable";
    throw new MemoryFailure(issue);
  }
  return data;
}

export async function inspectMemory(status: Status, signal: AbortSignal, version?: string | null): Promise<Issue | undefined> {
  try {
    const current = await request(signal);
    requireSame(status, requireStatus(current, status.owner));
    if (version !== undefined && current.version !== version) { throw new MemoryFailure("conflict"); }
  } catch (error) {
    return problem(error);
  }
}

type Data = Status & Omit<RecordSet, "expires"> & { now: number };

function activeRecords(data: Data, started: number): RecordSet {
  if (!Number.isSafeInteger(data.now) || !data.ticket || typeof data.ticket !== "string" ||
      (data.version !== null && typeof data.version !== "string") || !Array.isArray(data.items) ||
      new Set(data.items.map(item => item.key)).size !== data.items.length) {
    throw new MemoryFailure("unavailable");
  }
  const now = data.now + Math.max(0, Date.now() - started);
  const items = data.items.filter(item => {
    if (!choiceLabel(item.key, item.value) || !durations.some(days => days === item.days) ||
        !Number.isSafeInteger(item.expiresAt) || !Number.isSafeInteger(item.approvedAt) ||
        item.approvedAt > data.now || item.expiresAt <= item.approvedAt) {
      throw new MemoryFailure("invalid");
    }
    return item.expiresAt > now;
  });
  const expires = items.length ? started + Math.min(...items.map(item => item.expiresAt)) - data.now : null;
  return { items, version: data.version, ticket: data.ticket, expires };
}

export async function loadMemory(view: MemoryView, action: Action, signal: AbortSignal, owner?: string): Promise<MemoryView> {
  let status: Status | undefined;
  try {
    const current = await request(signal);
    status = requireStatus(current, owner ?? view.status?.owner);
    if (action !== "open") {
      if (!view.status) { throw new MemoryFailure("changed"); }
      requireSame(view.status, status);
    }
    const { connection, epoch } = status;
    const binding = { owner: status.owner, connection, epoch };
    if (action === "enable" || action === "disable") {
      if (status.enabled === (action === "enable") || (!connection && action === "enable")) {
        throw new MemoryFailure("changed");
      }
      status = requireStatus(await request(signal, "POST", { ...binding, action }), binding.owner);
      if (status.enabled !== (action === "enable") || status.epoch === epoch || status.connection !== connection) {
        throw new MemoryFailure("changed");
      }
    }
    if (!status.connected || !status.enabled) { return { status }; }
    const started = Date.now();
    let data: Data;
    if (typeof action === "object") {
      if (action.approved !== true || !view.records) { throw new MemoryFailure("invalid"); }
      const { version, ticket } = view.records;
      if (current.version !== version) { throw new MemoryFailure("conflict"); }
      const { key, value, days } = action.selection;
      data = await request(signal, "PUT", {
        ...binding, version, ticket, selection: { key, value, days }, approved: true,
      });
    } else {
      data = await request(signal, "POST", { ...binding, epoch: status.epoch, action: "read" });
    }
    requireSame(status, requireStatus(data, status.owner));
    const issue = await inspectMemory(status, signal, data.version);
    if (issue) { throw new MemoryFailure(issue); }
    const records = activeRecords(data, started);
    if (typeof action === "object") {
      const { key, value, days } = action.selection;
      if (!records.version || records.version === view.records?.version ||
          !records.items.some(item => item.key === key && item.value === value && item.days === days)) {
        throw new MemoryFailure("retry");
      }
      return { status, records, saved: true };
    }
    return { status, records };
  } catch (error) {
    const issue = problem(error);
    if (status && !signal.aborted && !["auth", "account", "disabled", "changed"].includes(issue)) {
      try {
        return { status: requireStatus(await request(signal), status.owner), issue };
      } catch (checkError) {
        return { issue: problem(checkError) };
      }
    }
    return { issue };
  }
}
