import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { connectionProblem, runAction, type View } from "./editor";

afterEach(() => {
  vi.unstubAllGlobals();
});

function session() {
  const owner = randomUUID();
  const connection = randomUUID();
  const memo = { owner, connection, text: "원본", draft: "내 초안", ticket: randomUUID(), version: randomUUID() };
  const latest = { owner, connection, connected: true, text: "다른 창의 편집", ticket: randomUUID(), version: randomUUID() };
  const status = { owner, connection, enabled: true, connected: true, paused: false };
  const api = vi.fn(async (url: string, init: RequestInit) => {
    if (url === "/api/drive-memo/status") {
      return Response.json(status);
    }
    if (url === "/api/drive-memo/disconnect") {
      status.connected = false;
      status.paused = true;
      return Response.json({ owner, connected: false });
    }
    if (init.method === "PUT") {
      return Response.json({ error: "conflict" }, { status: 409 });
    }
    return Response.json(latest);
  });
  vi.stubGlobal("fetch", api);
  const run = (view: View, action: Parameters<typeof runAction>[1]) => runAction(view, action, new AbortController().signal);
  return { memo, latest, status, api, run };
}

describe("Drive 개인 메모 편집", () => {
  it("다시 열 때 미저장 복구 출처만 유지하고 저장된 본문이 일치하면 연결을 해제한다", async () => {
    const { memo, run, latest } = session();
    const recovered = [{ id: randomUUID(), updatedAt: Date.now() }];
    const first = await run({ memo: { ...memo, recovered } }, "resume");
    expect(first.memo?.recovered).toEqual(recovered);
    latest.text = memo.draft;
    expect((await run(first, "open")).memo?.recovered).toBeUndefined();
  });

  it("다른 창이 먼저 저장하면 내 초안과 최신본을 비교하고 자동 저장하지 않는다", async () => {
    const { run, memo, latest, api } = session();
    const result = await run({ memo }, "save");
    expect(result.memo).toMatchObject({ text: latest.text, version: latest.version, draft: memo.draft, comparing: true });
    expect(api.mock.calls.filter(([, init]) => init.method === "PUT")).toHaveLength(1);
  });

  it("다시 열어도 다른 창에서 편집한 최신본으로 내 초안을 덮지 않는다", async () => {
    const { run, memo, latest } = session();
    const result = await run({ memo }, "open");
    expect(result.memo).toMatchObject({ text: latest.text, draft: memo.draft, comparing: true });
  });

  it("같은 계정이 다시 연결되면 새 저장 권한과 기존 초안을 함께 유지한다", async () => {
    const { run, memo, latest, status } = session();
    latest.version = memo.version;
    latest.text = memo.text;
    latest.connection = status.connection = randomUUID();
    const result = await run({ memo, locked: true }, "resume");
    expect(result.memo).toMatchObject({ ticket: latest.ticket, connection: latest.connection, draft: memo.draft });
  });

  it("상태 확인 때 소유자가 다르면 저장 요청을 보내지 않고 잠근다", async () => {
    const { run, memo, api, status } = session();
    status.owner = randomUUID();
    const result = await run({ memo }, "save");
    expect(result).toMatchObject({ locked: true, issue: "account" });
    expect(api).toHaveBeenCalledTimes(1);
  });

  it("조회 응답을 기다리는 동안 계정이 바뀌면 도착한 본문을 열지 않는다", async () => {
    const { run, api, status, latest } = session();
    api.mockImplementationOnce(async () => {
      status.owner = randomUUID();
      return Response.json(latest);
    });
    const result = await run({}, "open");
    expect(result).toMatchObject({ locked: true, issue: "account" });
    expect(result.memo).toBeUndefined();
  });

  it("본인이 다시 연결한 뒤 Drive 권한 오류가 나도 내 미저장 초안은 내보낼 수 있다", async () => {
    const { memo, api, status, run } = session();
    status.connection = randomUUID();
    api.mockResolvedValueOnce(Response.json(status)).mockResolvedValueOnce(Response.json({ error: "permission" }, { status: 403 }));
    const result = await run({ memo, locked: true, issue: "paused" }, "resume");
    expect(result).toMatchObject({ locked: true, issue: "permission" });
    const download = vi.fn();
    await runAction(result, "export", new AbortController().signal, undefined, download);
    expect(download).toHaveBeenCalledExactlyOnceWith(memo.draft);
  });

  it("권한이 없어도 확인된 본인이 쓴 초안만 내보내고 잠긴 저장본은 내보내지 않는다", async () => {
    const { memo } = session();
    const download = vi.fn();
    const saved = { ...memo, draft: memo.text };
    await runAction({ memo: saved, locked: true, issue: "permission" }, "export", new AbortController().signal, undefined, download);
    expect(download).not.toHaveBeenCalled();
  });

  it.each(["account", "paused", "disabled"] as const)("초안 내보내기 직전 %s 상태가 되면 차단한다", async (issue) => {
    const { memo, status } = session();
    if (issue === "account") {
      status.owner = randomUUID();
    } else if (issue === "disabled") {
      status.enabled = false;
    } else {
      status.connected = false;
      status.paused = true;
    }
    const download = vi.fn();
    const result = await runAction({ memo, locked: true, issue: "permission" }, "export", new AbortController().signal, undefined, download);
    expect(result).toMatchObject({ locked: true, issue });
    expect(download).not.toHaveBeenCalled();
  });

  it("가려진 탭의 내보내기 요청을 중단해도 파일을 만들거나 예외를 전파하지 않는다", async () => {
    const { memo, api } = session();
    const controller = new AbortController();
    api.mockImplementationOnce(async () => {
      controller.abort();
      throw controller.signal.reason;
    });
    const download = vi.fn();
    const view = { memo };
    await expect(runAction(view, "export", controller.signal, undefined, download)).resolves.toEqual(view);
    expect(download).not.toHaveBeenCalled();
  });

  it("해제 시 연결과 소유자만 전송하고 초안을 잠근 뒤 동일 계정의 새 연결에서 비교한다", async () => {
    const { memo, api, run, latest, status } = session();
    const result = await run({ memo }, "disconnect");
    expect(result).toMatchObject({ memo, locked: true, issue: "paused", disconnected: true });
    expect(api.mock.calls[1][0]).toBe("/api/drive-memo/disconnect");
    const sent = api.mock.calls[1][1];
    expect(sent).toMatchObject({ method: "POST", headers: { "X-CoffeeTide-Memo": "1" } });
    expect(JSON.parse(String(sent.body))).toEqual({ owner: memo.owner, connection: memo.connection });
    expect(await run(result, "resume")).toMatchObject({ memo, locked: true, issue: "paused" });
    status.connected = true;
    status.paused = false;
    latest.connection = status.connection = randomUUID();
    const reopened = await run(result, "resume");
    expect(reopened.memo).toMatchObject({ draft: memo.draft, ticket: latest.ticket, text: latest.text, comparing: true });
  });

  it("동일 계정이라도 연결 교체 후에는 이전 해제 요청과 이전 저장을 제출하지 않는다", async () => {
    const { memo, latest, status, api, run } = session();
    latest.connection = status.connection = randomUUID();
    await run({ memo }, "disconnect");
    await run({ memo }, "save");
    expect(api.mock.calls.every(([, init]) => !init.method)).toBe(true);
  });

  it("인증 확인 요청만 통과한 뒤 계정이 바뀌어도 새 본문으로 내 초안을 교체하지 않는다", async () => {
    const { memo, latest, run } = session();
    latest.owner = randomUUID();
    const result = await run({ memo }, "resume");
    expect(result).toMatchObject({ memo, locked: true, issue: "account" });
  });

  it("첫 저장 응답이 유실되어도 새로 읽은 확정본과 초안이 같으면 비교나 자동 재저장을 하지 않는다", async () => {
    const { memo, latest, api, run } = session();
    latest.text = memo.draft;
    const result = await run({ memo, issue: "retry" }, "resume");
    expect(result.memo).toMatchObject({ draft: latest.text, text: latest.text, version: latest.version, comparing: false });
    expect(api.mock.calls.every(([, init]) => !init.method)).toBe(true);
  });

  it("같은 기준과 연결로 복귀하면 재시도용 요청 표식을 유지한다", async () => {
    const { memo, latest, run } = session();
    latest.text = memo.text;
    latest.version = memo.version;
    const result = await run({ memo, issue: "retry" }, "resume");
    expect(result.memo).toMatchObject({ draft: memo.draft, ticket: memo.ticket, comparing: false });
  });

  it("비교 중에는 단축키로도 저장하지 않고 병합 뒤 최신 버전을 기준으로 저장한다", async () => {
    const { memo, latest, api, run, status } = session();
    const compared = await run({ memo }, "save");
    const count = api.mock.calls.length;
    expect(await run(compared, "save")).toBe(compared);
    expect(api).toHaveBeenCalledTimes(count);
    const merged = { ...compared.memo!, comparing: false, draft: "두 창에서 병합한 초안" };
    const saved = { ...latest, ticket: randomUUID(), version: randomUUID(), text: merged.draft };
    api.mockResolvedValueOnce(Response.json(status)).mockResolvedValueOnce(Response.json(saved));
    const result = await run({ memo: merged }, "save");
    const put = api.mock.calls[count + 1][1];
    expect(put.method).toBe("PUT");
    expect(JSON.parse(String(put.body))).toEqual({ text: merged.draft, ticket: latest.ticket, version: latest.version });
    expect(result.memo).toMatchObject({ draft: merged.draft, text: merged.draft, version: saved.version, comparing: false });
  });

  it("공유된 파일로 처음 읽기가 막혀도 확인된 활성 연결을 해제한다", async () => {
    const { api, run, memo } = session();
    api.mockResolvedValueOnce(Response.json({ error: "permission", detail: "sharing" }, { status: 403 }));
    const blocked = await run({}, "open");
    expect(blocked).toMatchObject({ locked: true, issue: "permission" });
    expect(blocked.memo).toBeUndefined();
    const result = await run(blocked, "disconnect");
    expect(result).toMatchObject({ locked: true, issue: "paused" });
    const sent = api.mock.calls.find(([url]) => url === "/api/drive-memo/disconnect");
    expect(JSON.parse(String(sent?.[1].body))).toEqual({ owner: memo.owner, connection: memo.connection });
  });

  it("읽기 실패 후 연결이 바뀌었다면 새 연결을 해제하지 않는다", async () => {
    const { api, run, status } = session();
    api.mockResolvedValueOnce(Response.json({ error: "conflict" }, { status: 409 }));
    const blocked = await run({}, "open");
    status.connection = randomUUID();
    const result = await run(blocked, "disconnect");
    expect(result).toMatchObject({ locked: true, issue: "expired" });
    expect(api.mock.calls.every(([url]) => url !== "/api/drive-memo/disconnect")).toBe(true);
  });

  it("연결 감시는 상태만 확인하고 정상일 때 메모를 다시 읽지 않는다", async () => {
    const { memo, api } = session();
    expect(await connectionProblem(new AbortController().signal, memo)).toBeUndefined();
    expect(api).toHaveBeenCalledTimes(1);
    expect(api.mock.calls[0][0]).toBe("/api/drive-memo/status");
    expect(api.mock.calls[0][1].body).toBeUndefined();
  });

  it.each(["account", "paused", "expired", "unavailable"] as const)("연결 감시에서 %s 상태를 감지한다", async (issue) => {
    const { memo, status, api } = session();
    if (issue === "account") {
      status.owner = randomUUID();
    } else if (issue === "paused") {
      status.paused = true;
      status.connected = false;
    } else if (issue === "expired") {
      status.connection = randomUUID();
    } else {
      api.mockRejectedValueOnce(new Error("offline"));
    }
    expect(await connectionProblem(new AbortController().signal, memo)).toBe(issue);
  });
});
