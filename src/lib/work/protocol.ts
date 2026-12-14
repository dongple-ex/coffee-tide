import "server-only";
import { createHash, createHmac, timingSafeEqual } from "node:crypto";

export type Data = Record<string, unknown>;
export const POLICY_VERSION = 1;
export const FIVE_MINUTES = 300_000;
export const DAY = 86_400_000;

export class WorkError extends Error {
  constructor(readonly status: number, readonly code: string, message: string,
    readonly retryable = status === 503 || status === 429) { super(message); }
}

export function ensure(condition: unknown, status = 422, code = "INVALID_INPUT",
  message = "입력 항목과 선택 범위를 확인해 주세요."): asserts condition {
  if (!condition) { throw new WorkError(status, code, message); }
}

export function found<T>(value: T | null | undefined): T {
  ensure(value != null, 404, "NOT_FOUND", "해당 업무 또는 항목을 찾을 수 없습니다.");
  return value;
}

export function exact(input: unknown, keys: string[]): Data {
  ensure(input && typeof input === "object" && !Array.isArray(input) && Object.keys(input).every(key => keys.includes(key)));
  return input as Data;
}

export function literal(input: unknown, maxBytes: number) {
  ensure(typeof input === "string" && input.trim() && !/[\u0000\ud800-\udfff]/u.test(input));
  ensure(Buffer.byteLength(input) <= maxBytes, 413, "INPUT_TOO_LARGE", "입력 크기를 줄여 주세요.");
  return input;
}

export function id(input: unknown, length = 240) {
  const value = literal(input, length * 4);
  ensure(value.length <= length && !/[\r\n]/.test(value));
  return value;
}

export function byId<T extends { id: string }>(a: T, b: T) {
  return a.id < b.id ? -1 : a.id === b.id ? 0 : 1;
}

export function versions(input: unknown, max: number) {
  ensure(Array.isArray(input));
  ensure(input.length <= max, 413, "INPUT_TOO_LARGE", "선택한 항목을 " + max + "개 이하로 줄여 주세요.");
  const refs = input.map(row => {
    const value = exact(row, ["id", "revision"]);
    return { id: id(value.id), revision: integer(value.revision) };
  });
  ensure(new Set(refs.map(ref => ref.id)).size === refs.length, 422, "DUPLICATE_SOURCE", "같은 항목은 한 번만 선택해 주세요.");
  return refs.sort(byId);
}

export function integer(input: unknown, min = 1) {
  ensure(typeof input === "number" && Number.isSafeInteger(input) && input >= min);
  return input;
}

export function hashValue(input: unknown) {
  ensure(typeof input === "string" && /^[0-9a-f]{64}$/.test(input));
  return input;
}

export function sha(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

export function fingerprint(value: unknown) {
  return sha(JSON.stringify(value, (_, entry) => {
    if (entry && typeof entry === "object" && !Array.isArray(entry)) {
      return Object.fromEntries(Object.keys(entry).sort().map(key => [key, entry[key]]));
    }
    return entry;
  }));
}

function mac(owner: string, kind: string, value: string) {
  const key = process.env.SESSION_ENCRYPTION_SECRET;
  ensure(key && key.length >= 24, 503, "NOT_CONFIGURED", "업무 요청 서명 설정을 확인해 주세요.");
  return createHmac("sha256", key).update(JSON.stringify(["coffeeTide.work", owner, kind, value])).digest();
}

export function signed(owner: string, kind: string, payload: Data) {
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return body + "." + mac(owner, kind, body).toString("base64url");
}

export function verify(owner: string, kind: string, token: unknown): Data {
  const cursor = kind === "cursor";
  const invalid = new WorkError(cursor ? 400 : 403, cursor ? "INVALID_CURSOR" : "INVALID_EXCERPT",
    cursor ? "목록을 처음부터 다시 불러와 주세요." : "이 자료의 발췌 범위를 다시 확인해 주세요.");
  if (typeof token !== "string" || token.length > 8192 || !/^[\w-]+\.[\w-]{43}$/.test(token)) { throw invalid; }
  const [body, signature] = token.split(".");
  if (!timingSafeEqual(Buffer.from(signature), Buffer.from(mac(owner, kind, body).toString("base64url")))) { throw invalid; }
  try { return JSON.parse(Buffer.from(body, "base64url").toString()); }
  catch { throw invalid; }
}

export function pageQuery(owner: string, kind: string, params: Data) {
  const { limit, cursor, ...filters } = params;
  const size = limit === undefined ? 20 : Number(limit);
  ensure(Number.isInteger(size) && size > 0 && size <= 100, 400, "INVALID_LIMIT", "한 번에 1~100개만 조회할 수 있습니다.");
  const filter = fingerprint({ kind, filters });
  const token = cursor === undefined ? undefined : verify(owner, "cursor", cursor);
  ensure(!token || (token.filter === filter && typeof token.last === "string"), 400, "INVALID_CURSOR", "목록 조건이 달라졌습니다.");
  const last = token?.last as string | undefined;
  return {
    size, last,
    next: (key: string) => signed(owner, "cursor", { filter, last: key }),
    list<T>(rows: T[], key: (row: T) => string) {
      const start = last === undefined ? 0 : rows.findIndex(row => key(row) === last) + 1;
      ensure(last === undefined || start > 0, 400, "INVALID_CURSOR", "목록을 새로 고쳐 주세요.");
      const items = rows.slice(start, start + size);
      const nextCursor = start + size < rows.length ? signed(owner, "cursor", { filter, last: key(items[items.length - 1]) }) : null;
      return { items, nextCursor };
    },
  };
}

export function workEnabled(owner: string) {
  return process.env.WORK_CANVAS_USERS?.split(",").some(value => value.trim() === owner) === true;
}

export function memoryEnabled(owner: string) {
  return workEnabled(owner) && process.env.WORK_MEMORY_USERS?.split(",").some(value => value.trim() === owner) === true;
}

export function watchEnabled(owner: string) {
  return memoryEnabled(owner) && process.env.WORK_WATCH_USERS?.split(",").some(value => value.trim() === owner) === true;
}

export function requireWatch(owner: string) {
  ensure(watchEnabled(owner), 403, "WATCH_DISABLED", "이 계정에서는 새 감시나 변경 확인을 사용할 수 없습니다.");
}

export function requireMemory(owner: string) {
  ensure(memoryEnabled(owner), 403, "MEMORY_DISABLED", "이 계정에서 새 업무 기억과 검토 요청을 사용할 수 없습니다.");
}

export function requireEnabled(owner: string) {
  ensure(workEnabled(owner), 403, "WORK_DISABLED", "이 계정에서 업무 바리스타의 신규 접수를 사용할 수 없습니다.");
}

export function revisionMatches(expected: number, revision: number) {
  ensure(expected === revision, 409, "REVISION_CHANGED", "다른 기기에서 변경했습니다. 최신 상태를 확인해 주세요.");
}
