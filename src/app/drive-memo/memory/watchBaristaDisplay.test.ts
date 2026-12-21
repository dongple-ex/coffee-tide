import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SESSION_EXPIRY_COOKIE } from "@/lib/auth/cookieNames";
import { beginTurn, resolveTurn, type Display, type Turn } from "./personalizationClient";
import { watchBaristaDisplay } from "./watchBaristaDisplay";

vi.mock("./personalizationClient", () => ({ beginTurn: vi.fn(), resolveTurn: vi.fn() }));

let stop: (() => void) | undefined;

afterEach(() => {
  stop?.();
  stop = undefined;
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

function fixture(hidden = false) {
  vi.useFakeTimers();
  const cookieStore = new EventTarget();
  const page = Object.assign(new EventTarget(), { hidden });
  const channel = Object.assign(new EventTarget(), {
    onmessage: null as ((event: MessageEvent) => void) | null, close: vi.fn(),
  });
  vi.stubGlobal("document", page);
  vi.stubGlobal("window", Object.assign(new EventTarget(), { cookieStore, setTimeout, clearTimeout }));
  vi.stubGlobal("BroadcastChannel", class {
    constructor(name: string) {
      expect(name).toBe("ct-drive-memo");
      return channel;
    }
  });

  const turn: Turn = { owner: randomUUID(), permit: randomUUID(), revision: randomUUID() };
  const display: Display = { preferences: [{ key: "format", value: "table" }], expires: Date.now() + 61000 };
  vi.mocked(resolveTurn).mockResolvedValue(display);
  vi.mocked(beginTurn).mockResolvedValue({ ...turn });
  const publish = vi.fn<(value: Display | null | undefined) => void>();
  function watch() {
    stop = watchBaristaDisplay(turn, publish);
  }
  function change(name = SESSION_EXPIRY_COOKIE, value = String(Date.now() + 3600000)) {
    cookieStore.dispatchEvent(Object.assign(new Event("change"), { changed: [{ name, value }], deleted: [] }));
  }
  function revoke(reason: string) {
    if (reason === "deleted" || reason === "auth-deleted") {
      const name = reason === "deleted" ? SESSION_EXPIRY_COOKIE : "sb-test-auth-token";
      cookieStore.dispatchEvent(Object.assign(new Event("change"), { changed: [], deleted: [{ name }] }));
    } else if (reason === "expired-cookie") {
      change(SESSION_EXPIRY_COOKIE, String(Date.now()));
    } else if (reason === "hidden") {
      page.hidden = true;
      page.dispatchEvent(new Event("visibilitychange"));
    } else if (reason === "pagehide") {
      window.dispatchEvent(new Event("pagehide"));
    } else {
      const event = new MessageEvent("message", { data: reason });
      channel.onmessage?.(event);
      channel.dispatchEvent(event);
    }
  }
  return { turn, display, watch, publish, change, revoke, channel };
}

async function visible() {
  const context = fixture();
  context.watch();
  await vi.advanceTimersByTimeAsync(0);
  expect(resolveTurn).toHaveBeenCalledWith(context.turn, expect.any(AbortSignal));
  expect(context.publish).toHaveBeenLastCalledWith(context.display);
  context.publish.mockClear();
  return context;
}

describe("바리스타 개인화 표시의 유효기간과 세션 갱신", () => {
  it("보조 쿠키 갱신 시 표시를 유지하고 겹친 갱신은 마지막 변경 뒤 한 번 더 확인한다", async () => {
    const { change, turn, publish } = await visible();
    const pending = Promise.withResolvers<Turn>();
    vi.mocked(beginTurn).mockReturnValueOnce(pending.promise);
    change();
    await vi.advanceTimersByTimeAsync(0);
    expect(beginTurn).toHaveBeenCalledWith(turn.owner, expect.any(AbortSignal));
    change();
    change();
    await vi.advanceTimersByTimeAsync(0);
    expect(beginTurn).toHaveBeenCalledTimes(1);
    expect(publish).not.toHaveBeenCalled();
    pending.resolve({ ...turn });
    await vi.advanceTimersByTimeAsync(0);
    expect(beginTurn).toHaveBeenCalledTimes(2);
    expect(resolveTurn).toHaveBeenCalledTimes(1);
    expect(publish).not.toHaveBeenCalled();
  });

  it("최초 응답 전에 갱신되면 재확인이 끝나야 화면에 표시한다", async () => {
    const { watch, change, turn, publish, display } = fixture();
    const initial = Promise.withResolvers<Display>();
    const pending = Promise.withResolvers<Turn>();
    vi.mocked(resolveTurn).mockReturnValueOnce(initial.promise);
    vi.mocked(beginTurn).mockReturnValueOnce(pending.promise);
    watch();
    change();
    initial.resolve(display);
    await vi.advanceTimersByTimeAsync(0);
    expect(beginTurn).toHaveBeenCalledTimes(1);
    expect(publish).not.toHaveBeenCalled();
    pending.resolve(turn);
    await vi.advanceTimersByTimeAsync(0);
    expect(publish).toHaveBeenLastCalledWith(display);
  });

  it("주 인증 쿠키가 바뀌면 확인이 끝날 때까지 즉시 숨긴다", async () => {
    const { change, turn, publish, display } = await visible();
    const pending = Promise.withResolvers<Turn>();
    vi.mocked(beginTurn).mockReturnValueOnce(pending.promise);
    change("sb-test-auth-token.0", randomUUID());
    expect(publish).toHaveBeenCalledTimes(1);
    expect(publish).toHaveBeenCalledWith(undefined);
    await vi.advanceTimersByTimeAsync(0);
    expect(beginTurn).toHaveBeenCalledWith(turn.owner, expect.any(AbortSignal));
    expect(publish).toHaveBeenCalledTimes(1);
    pending.resolve({ ...turn });
    await vi.advanceTimersByTimeAsync(0);
    expect(publish).toHaveBeenLastCalledWith(display);
  });

  it("보조 쿠키 확인 도중 계정이 바뀌면 앞선 확인 성공으로 이전 계정의 표시를 복원하지 않는다", async () => {
    const { change, turn, publish } = await visible();
    const pending = Promise.withResolvers<Turn>();
    vi.mocked(beginTurn).mockReturnValueOnce(pending.promise).mockResolvedValueOnce({ ...turn, owner: randomUUID() });
    change();
    await vi.advanceTimersByTimeAsync(0);
    expect(beginTurn).toHaveBeenCalledTimes(1);
    change("sb-test-auth-token", randomUUID());
    expect(publish).toHaveBeenLastCalledWith(undefined);
    pending.resolve(turn);
    await vi.advanceTimersByTimeAsync(0);
    expect(beginTurn).toHaveBeenCalledTimes(2);
    expect(publish.mock.calls).toEqual([[undefined], [null]]);
  });

  it("30초마다 확인해도 최초 표시 만료 시각을 연장하지 않는다", async () => {
    const { publish } = await visible();
    await vi.advanceTimersByTimeAsync(29999);
    expect(beginTurn).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(beginTurn).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(30000);
    expect(beginTurn).toHaveBeenCalledTimes(2);
    expect(publish).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1000);
    expect(publish).toHaveBeenLastCalledWith(null);
    await vi.advanceTimersByTimeAsync(30000);
    expect(beginTurn).toHaveBeenCalledTimes(2);
  });

  it.each(["revision", "permit", "owner", "revoked", "failure"])("재확인 결과가 %s인 경우 표시를 해제한다", async reason => {
    const { change, turn, publish } = await visible();
    if (reason === "failure") {
      vi.mocked(beginTurn).mockRejectedValueOnce(new Error("offline"));
    } else {
      vi.mocked(beginTurn).mockResolvedValueOnce(reason === "revoked" ? null : { ...turn, [reason]: randomUUID() });
    }
    change();
    await vi.advanceTimersByTimeAsync(0);
    expect(beginTurn).toHaveBeenCalledTimes(1);
    expect(publish).toHaveBeenLastCalledWith(null);
    change();
    await vi.advanceTimersByTimeAsync(30000);
    expect(beginTurn).toHaveBeenCalledTimes(1);
  });

  it.each([
    "deleted", "auth-deleted", "expired-cookie", "logout", "disconnect", "memory-changed",
    "personalization-changed", "pagehide", "hidden",
  ])(
    "%s 후에는 뒤늦게 도착한 확인 결과로 표시를 복원하지 않는다", async reason => {
      const { change, revoke, turn, publish } = await visible();
      const pending = Promise.withResolvers<Turn>();
      vi.mocked(beginTurn).mockReturnValueOnce(pending.promise);
      change();
      await vi.advanceTimersByTimeAsync(0);
      expect(beginTurn).toHaveBeenCalledTimes(1);
      revoke(reason);
      expect(publish).toHaveBeenLastCalledWith(null);
      publish.mockClear();
      pending.resolve({ ...turn });
      change();
      await vi.advanceTimersByTimeAsync(30000);
      expect(publish).not.toHaveBeenCalled();
      expect(beginTurn).toHaveBeenCalledTimes(1);
    },
  );

  it("처음부터 숨겨진 탭에서는 개인화 데이터를 읽지 않는다", async () => {
    const { watch, change, publish } = fixture(true);
    watch();
    change();
    await vi.advanceTimersByTimeAsync(30000);
    expect(resolveTurn).not.toHaveBeenCalled();
    expect(beginTurn).not.toHaveBeenCalled();
    expect(publish.mock.calls.some(([value]) => value)).toBe(false);
  });

  it.each(["expired", "logout", "hidden", "external"])("최초 응답이 %s 상태이면 한 번도 표시하지 않는다", async reason => {
    const { watch, display, publish, revoke } = fixture();
    const pending = Promise.withResolvers<Display>();
    vi.mocked(resolveTurn).mockReturnValueOnce(pending.promise);
    watch();
    expect(resolveTurn).toHaveBeenCalledTimes(1);
    if (reason === "logout" || reason === "hidden") { revoke(reason); }
    if (reason === "external") {
      pending.reject(new Error("unexpected purpose"));
    } else {
      pending.resolve(reason === "expired" ? { ...display, expires: Date.now() } : display);
    }
    await vi.advanceTimersByTimeAsync(0);
    expect(publish.mock.calls.some(([value]) => value)).toBe(false);
    expect(publish).toHaveBeenLastCalledWith(null);
  });

  it("정리 시 진행 중인 확인과 이후 갱신을 중단한다", async () => {
    const { turn, publish, channel, change, revoke } = await visible();
    const pending = Promise.withResolvers<Turn>();
    vi.mocked(beginTurn).mockReturnValueOnce(pending.promise);
    change();
    await vi.advanceTimersByTimeAsync(0);
    const signal = vi.mocked(beginTurn).mock.calls[0][1];
    stop?.();
    stop = undefined;
    expect(signal.aborted).toBe(true);
    expect(channel.close).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
    pending.resolve(turn);
    change();
    revoke("pagehide");
    await vi.advanceTimersByTimeAsync(90000);
    expect(beginTurn).toHaveBeenCalledTimes(1);
    expect(publish).not.toHaveBeenCalled();
  });
});
