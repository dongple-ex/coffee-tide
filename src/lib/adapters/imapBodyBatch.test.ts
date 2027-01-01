import { randomUUID } from "node:crypto";
import type { MessageStructureObject } from "imapflow";
import { describe, expect, it, vi } from "vitest";
import { fetchBodyBatch } from "./imapBodyBatch";
import { ImapMailAdapter, type ImapClient } from "./imapMail";

function fixture(usable = true) {
  const fetchAll = vi.fn<ImapClient["fetchAll"]>();
  const client = { usable, fetchAll } as unknown as ImapClient;
  return { client, fetchAll };
}

function message(uid: number, part: Partial<MessageStructureObject> = {}) {
  return { uid, bodyStructure: { type: "text/plain", encoding: "7bit", ...part } };
}

function row(uid: number, content: string, section = "text") {
  return { seq: uid, uid, bodyParts: new Map([[section, Buffer.from(content)]]) };
}

describe("fetchBodyBatch", () => {
  it("같은 본문 구역을 한 번에 조회하고 UID에 맞춰 전송 형식을 복원한다", async () => {
    const { client, fetchAll } = fixture();
    const messages = [
      message(1, { type: "text/html", encoding: "BASE64", parameters: { charset: "UTF-8" } }),
      message(2, { encoding: "quoted-printable" }),
      message(3, { encoding: "8bit" }),
      message(4),
    ];
    fetchAll.mockResolvedValue([
      row(4, "a".repeat(4050)),
      row(3, "문의 <요청>"),
      row(1, Buffer.from("<style>p{}</style><p>견적</p>").toString("base64") + "\r\n"),
      row(2, "Coffee=\r\nTide =EC=BB=A4=ED=94=BC"),
      row(5, "다른 메일"),
    ]);

    const bodies = await fetchBodyBatch(client, messages);

    expect(fetchAll).toHaveBeenCalledExactlyOnceWith(
      [1, 2, 3, 4],
      { uid: true, bodyParts: [{ key: "text", start: 0, maxLength: 32768 }] },
      { uid: true }
    );
    expect(bodies).toEqual(new Map([[1, "견적"], [2, "CoffeeTide 커피"], [3, "문의 <요청>"], [4, "a".repeat(4000) + "…"]]));
  });

  it("선택한 MIME 파트가 같은 메일끼리 묶고 첨부 및 중첩 메일을 조회하지 않는다", async () => {
    const { client, fetchAll } = fixture();
    const multipart = {
      type: "multipart/mixed",
      childNodes: [
        { part: "1", type: "text/plain", disposition: "attachment" },
        { part: "2", type: "message/rfc822", childNodes: [{ part: "2", type: "text/plain" }] },
        { part: "3", type: "text/html", encoding: "7bit" },
        { part: "4", type: "text/plain", encoding: "base64" },
      ],
    };
    fetchAll.mockResolvedValueOnce([
      { ...row(1, "서버에서 복원됨", "4"), binaryParts: new Set(["4"]) },
      row(2, Buffer.from("일정").toString("base64"), "4"),
    ]).mockResolvedValueOnce([row(3, "text"), row(4, "test")]);

    const bodies = await fetchBodyBatch(client, [message(1, multipart), message(2, multipart), message(3), message(4)]);

    expect(fetchAll).toHaveBeenCalledTimes(2);
    expect(fetchAll.mock.calls[0][0]).toEqual([1, 2]);
    expect(fetchAll.mock.calls[0][1].bodyParts).toEqual([{ key: "4", start: 0, maxLength: 32768 }]);
    expect(fetchAll.mock.calls[1][0]).toEqual([3, 4]);
    expect(bodies).toEqual(new Map([[1, "서버에서 복원됨"], [2, "일정"], [3, "text"], [4, "test"]]));
  });

  it("지원 범위 밖의 문자셋, 서식, 큰 인코딩 본문은 개별 다운로드에 맡긴다", async () => {
    const { client, fetchAll } = fixture();
    const bodies = await fetchBodyBatch(client, [
      message(1, { parameters: { charset: "EUC-KR" } }),
      message(2, { parameters: { format: "flowed" } }),
      message(3, { encoding: "base64", size: 40000 }),
      message(4, { disposition: "attachment" }),
      message(5, { type: "message/rfc822" }),
    ]);

    expect(fetchAll).not.toHaveBeenCalled();
    expect(bodies.size).toBe(0);
  });

  it("다른 UID, 잘못된 인코딩, 누락, 비정상 길이와 잘못된 부분 응답은 캐시하지 않는다", async () => {
    const { client, fetchAll } = fixture();
    const wrongOffset = { ...row(5, "일부분"), partialOrigins: new Map([["text", 20]]) };
    fetchAll.mockResolvedValue([
      row(8, "다른 UID"),
      row(1, "!!"),
      row(2, "=XY"),
      row(3, ""),
      row(4, "a".repeat(32769)),
      wrongOffset,
      row(6, "정상"),
      row(9, "short"),
      row(10, "a".repeat(32768)),
    ]);
    const bodies = await fetchBodyBatch(client, [
      message(1, { encoding: "base64" }), message(2, { encoding: "quoted-printable" }),
      message(3), message(4), message(5), message(6), message(7),
      message(9, { size: 8 }), message(10, { encoding: "base64" }),
    ]);

    expect(bodies).toEqual(new Map([[6, "정상"]]));
  });

  it("어댑터가 일괄 응답에서 빠진 UID만 개별 조회하고 최신순으로 복원한다", async () => {
    const download = vi.fn().mockResolvedValue({ content: [Buffer.from("개별 조회")] });
    const client = {
      usable: true,
      list: vi.fn(),
      on: vi.fn(),
      off: vi.fn(),
      connect: vi.fn(),
      logout: vi.fn(),
      close: vi.fn(),
      mailboxOpen: vi.fn().mockResolvedValue({ uidValidity: 1n }),
      search: vi.fn().mockResolvedValue([1, 2]),
      fetchAll: vi.fn()
        .mockResolvedValueOnce([message(1), message(2), message(3)])
        .mockResolvedValueOnce([row(1, "일괄 조회")]),
      download,
    };
    const adapter = new ImapMailAdapter("naver", { user: "fixture", password: randomUUID() }, () => client);

    const items = await adapter.fetchRecent(2, new Date());

    expect(client.fetchAll.mock.calls[1][0]).toEqual([1, 2]);
    expect(download).toHaveBeenCalledExactlyOnceWith("2", "1", { uid: true, maxBytes: 32768 });
    expect(items.map(item => item.content)).toEqual(["개별 조회", "일괄 조회"]);
  });

  it("같은 UID의 구조와 제목이 따로 오거나 플래그가 뒤따라도 수집 결과를 덮지 않는다", async () => {
    const download = vi.fn().mockResolvedValue({ content: [Buffer.from("정상 본문")] });
    const client = {
      usable: true, list: vi.fn(), on: vi.fn(), off: vi.fn(), connect: vi.fn(), logout: vi.fn(), close: vi.fn(),
      mailboxOpen: vi.fn().mockResolvedValue({ uidValidity: 1n }),
      search: vi.fn().mockResolvedValue([1]),
      fetchAll: vi.fn().mockResolvedValue([
        { uid: 1, seq: 1, envelope: { subject: "정상 제목" } },
        { ...message(1), seq: 1 },
        { uid: 1, seq: 1, flags: new Set() },
      ]),
      download,
    };
    const adapter = new ImapMailAdapter("naver", { user: "fixture", password: randomUUID() }, () => client);
    const items = await adapter.fetchRecent(1, new Date());
    expect(items).toMatchObject([{ title: "정상 제목", content: "정상 본문" }]);
    expect(download).toHaveBeenCalledOnce();
  });

  it("구조에 본문 길이가 0으로 명시된 빈 응답과 누락된 응답을 구분한다", async () => {
    const { client, fetchAll } = fixture();
    fetchAll.mockResolvedValueOnce([row(1, ""), row(2, "")]);
    const batch = await fetchBodyBatch(client, [message(1, { size: 0 }), message(2), message(3, { size: 0 })]);
    expect(batch).toEqual(new Map([[1, ""]]));
  });

  it("단일 본문에는 개별 조회를 앞두고 추가 명령을 보내지 않는다", async () => {
    const { client, fetchAll } = fixture();
    await expect(fetchBodyBatch(client, [message(1)])).resolves.toEqual(new Map());
    expect(fetchAll).not.toHaveBeenCalled();
  });

  it("일괄 요청 거절은 개별 조회로 복구하고 접속 자체가 끊기면 실패를 전파한다", async () => {
    const alive = fixture();
    const closed = fixture(false);
    const error = new Error("FETCH rejected");
    alive.fetchAll.mockRejectedValue(error);
    closed.fetchAll.mockRejectedValue(error);
    const messages = [message(1), message(2)];

    await expect(fetchBodyBatch(alive.client, messages)).resolves.toEqual(new Map());
    await expect(fetchBodyBatch(closed.client, messages)).rejects.toBe(error);
  });
});
