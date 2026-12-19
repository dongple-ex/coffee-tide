import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { watchSync } from "./watchSync";

const network = vi.fn<typeof fetch>();
const notify = vi.fn();
const doc = { hidden: false };
const turn = () => new Promise(resolve => setTimeout(resolve, 0));
const result = (nextCursor: string | null = null, failed = 0) => Response.json({ nextCursor, failed, items: [] });
const requests = () => network.mock.calls.map(([url, init]) => ({
  path: url, method: init?.method, user: new Headers(init?.headers).get("x-ct-owner"),
  body: JSON.parse(init?.body as string), signal: init?.signal,
}));

beforeEach(() => {
  doc.hidden = false;
  vi.stubGlobal("navigator", { onLine: true });
  vi.stubGlobal("window", { dispatchEvent: notify });
  vi.stubGlobal("document", doc);
  vi.stubGlobal("fetch", network);
  network.mockImplementation(async () => result());
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetAllMocks();
});

describe("동기화 뒤 전경에서만 자료 감시", () => {
  it("인증과 최초 동기화 완료 전, 게스트, 기능 비활성일 때 감시를 호출하지 않는다", async () => {
    const sync = watchSync("A");
    sync.changed(["a"]);
    sync.visibility();
    sync.synced(false, ["b"]);
    watchSync().synced(true, ["c"]);
    watchSync("guest").synced(true, ["d"]);
    await turn();
    expect(network).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
  });

  it("복귀 페이지 끝까지 확인하며 같은 원본은 합치고 50개씩 서버에 식별자만 보낸다", async () => {
    const sync = watchSync("A");
    network.mockResolvedValueOnce(result("next-page"));
    sync.synced(true, ["start"]);
    await turn();
    expect(requests().map(r => r.body)).toEqual([{ reason: "resume" }, { reason: "resume", cursor: "next-page" }]);
    const ids = Array.from({ length: 51 }, (_, i) => "ref-" + i);
    sync.changed(ids);
    sync.changed(ids.slice(12));
    await turn();
    expect(requests().slice(2).map(r => r.body)).toEqual([
      { reason: "sync", changedSourceIds: ids.slice(0, 50) }, { reason: "sync", changedSourceIds: ids.slice(50) },
    ]);
    expect(requests().every(r => r.user === "A" && r.method === "POST" && r.path === "/api/work-watches/check")).toBe(true);
    expect(notify.mock.calls.map(([event]) => [event.type, event.detail])).toEqual([
      ["ct:work-watches", { owner: "A", failed: 0 }], ["ct:work-watches", { owner: "A", failed: 0 }],
    ]);
  });

  it("확인 도중 새로 동기화된 원본을 빠뜨리지 않고 직렬로 대조한다", async () => {
    const sync = watchSync("A");
    let release!: (response: Response) => void;
    network.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
    sync.synced(true, []);
    await turn();
    sync.changed(["a", "b"]);
    sync.changed(["b", "a"]);
    await turn();
    expect(network).toHaveBeenCalledTimes(1);
    release(result());
    await turn();
    expect(requests().map(r => r.body)).toEqual([{ reason: "resume" }, { reason: "sync", changedSourceIds: ["a", "b"] }]);
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it("숨긴 탭에서 후속 페이지와 변경을 중단하고 복귀, 재연결 후 최신 상태만 확인한다", async () => {
    const sync = watchSync("A");
    let release!: (response: Response) => void;
    network.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
    sync.synced(true, []);
    await turn();
    doc.hidden = true;
    sync.visibility();
    release(result("late"));
    sync.changed(["b"]);
    await turn();
    expect(requests()[0].signal?.aborted).toBe(true);
    expect(notify).not.toHaveBeenCalled();
    expect(network).toHaveBeenCalledTimes(1);
    doc.hidden = false;
    sync.visibility();
    await turn();
    sync.stop();
    sync.visibility();
    await turn();
    expect(network).toHaveBeenCalledTimes(2);
    sync.synced(true, ["b"]);
    await turn();
    expect(requests().map(r => r.body)).toEqual(Array.from({ length: 3 }, () => ({ reason: "resume" })));
  });

  it("소유자가 바뀌면 늦은 결과를 폐기한다", async () => {
    const sync = watchSync("A");
    let release!: (response: Response) => void;
    network.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
    sync.synced(true, []);
    await turn();
    sync.stop();
    watchSync("B").synced(true, []);
    release(result("A-private"));
    await turn();
    expect(requests().map(r => r.user)).toEqual(["A", "B"]);
    expect(notify.mock.calls.map(([event]) => event.detail.owner)).toEqual(["B"]);
  });

  it("실패를 알리고 다음 동기화까지 재시도를 예약하지 않는다", async () => {
    const sync = watchSync("A");
    network.mockResolvedValueOnce(result(null, 1));
    sync.synced(true, []);
    await turn();
    expect(network).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0][0].detail.failed).toBe(1);
    sync.synced(true, []);
    await turn();
    expect(requests()[1].body).toEqual({ reason: "resume" });
    expect(notify.mock.calls[1][0].detail.failed).toBe(0);
  });
});
