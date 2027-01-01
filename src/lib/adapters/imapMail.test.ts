// IMAP 어댑터 시험 — 로컬에 띄운 가짜 IMAP 서버와 실제 imapflow 클라이언트로 통신 과정을 확인한다.
// 외부 메일 서버에는 접속하지 않는다.

import net from "node:net";
import type { AddressInfo } from "node:net";
import { ImapFlow } from "imapflow";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ImapAuthError, ImapConnectOptions, ImapMailAdapter, pickTextPart } from "./imapMail";

const PASSWORD = "app-password";
const EUC_KR_HELLO = Buffer.from([0xbe, 0xc8, 0xb3, 0xe7, 0xc7, 0xcf, 0xbc, 0xbc, 0xbf, 0xe4]); // 안녕하세요
const encodedWord = (text: string) => `=?UTF-8?B?${Buffer.from(text, "utf8").toString("base64")}?=`;

interface FakeMessage {
  uid: number;
  internalDate: string;
  envelope: string;
  bodyStructure: string;
  /** FETCH BODY[...] 섹션 이름별 원문 (HEADER, TEXT, 1.MIME, 1 …) */
  sections: Record<string, Buffer>;
}

const MESSAGES: FakeMessage[] = [
  {
    uid: 10,
    internalDate: "17-Dec-2026 08:00:00 +0900",
    envelope: `("Thu, 17 Dec 2026 08:00:00 +0900" "Plain subject" ((NIL NIL "news" "example.com")) NIL NIL NIL NIL NIL NIL "<m10@example.com>")`,
    bodyStructure: `("TEXT" "HTML" ("CHARSET" "UTF-8") NIL NIL "QUOTED-PRINTABLE" 64 1)`,
    sections: {
      HEADER: Buffer.from(
        "Content-Type: text/html; charset=UTF-8\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\n"
      ),
      TEXT: Buffer.from(
        "<html><style>p{color:red}</style><p>Hello&nbsp;<b>=EC=BB=A4=ED=94=BC</b></p></html>"
      ),
    },
  },
  {
    uid: 11,
    internalDate: "18-Dec-2026 09:30:00 +0900",
    envelope: `("Fri, 18 Dec 2026 09:30:00 +0900" "${encodedWord("견적 회신")}" (("${encodedWord("이영희")}" NIL "yhlee" "example.com")) NIL NIL NIL NIL NIL NIL "<m11@example.com>")`,
    bodyStructure: `(("TEXT" "PLAIN" ("CHARSET" "EUC-KR") NIL NIL "BASE64" 16 1)("TEXT" "HTML" ("CHARSET" "UTF-8") NIL NIL "7BIT" 20 1) "ALTERNATIVE")`,
    sections: {
      "1.MIME": Buffer.from(
        "Content-Type: text/plain; charset=EUC-KR\r\nContent-Transfer-Encoding: base64\r\n\r\n"
      ),
      "1": Buffer.from(EUC_KR_HELLO.toString("base64")),
      "2.MIME": Buffer.from("Content-Type: text/html; charset=UTF-8\r\n\r\n"),
      "2": Buffer.from("<p>html part</p>"),
    },
  },
];

const FOLDERS = [
  ["", "INBOX"],
  ["", "Promotions"],
  ["\\Noselect", "Groups"],
  ["", "Sent Messages"],
  ["", "Junk"],
];

interface FakeMailbox {
  uidValidity: number;
  messages: FakeMessage[];
}

function startFakeImapServer(commands: string[], mailbox: FakeMailbox) {
  const sockets = new Set<net.Socket>();
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => undefined);
    const send = (line: string) => socket.write(`${line}\r\n`);
    let pendingAuthTag: string | null = null;
    let buffer = "";
    send("* OK IMAP4rev1 fake server ready");

    socket.on("data", (data) => {
      buffer += data.toString("latin1");
      let end: number;
      while ((end = buffer.indexOf("\r\n")) >= 0) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);

        if (pendingAuthTag) {
          const tag = pendingAuthTag;
          pendingAuthTag = null;
          const [, , password] = Buffer.from(line, "base64").toString("utf8").split("\0");
          if (password === PASSWORD) {
            send(`${tag} OK authenticated`);
          } else {
            send(`${tag} NO [AUTHENTICATIONFAILED] Invalid credentials`);
          }
          continue;
        }

        const [tag, ...rest] = line.split(" ");
        const command = rest.join(" ");
        commands.push(command);
        const upper = command.toUpperCase();

        if (upper === "CAPABILITY") {
          send("* CAPABILITY IMAP4rev1 UIDPLUS AUTH=PLAIN");
          send(`${tag} OK done`);
        } else if (upper === "AUTHENTICATE PLAIN") {
          pendingAuthTag = tag;
          send("+ ");
        } else if (upper.startsWith("EXAMINE") || upper.startsWith("SELECT")) {
          send(`* ${mailbox.messages.length} EXISTS`);
          send(`* OK [UIDVALIDITY ${mailbox.uidValidity}] UIDs valid`);
          send(`* OK [UIDNEXT ${(mailbox.messages.at(-1)?.uid ?? 0) + 1}] next`);
          send(`${tag} OK [READ-ONLY] done`);
        } else if (upper.startsWith("LIST")) {
          const folders = command.endsWith('"" ""') ? [["\\Noselect", ""]] : FOLDERS;
          folders.forEach(([flags, name]) => send(`* LIST (${flags}) "/" "${name}"`));
          send(`${tag} OK done`);
        } else if (upper.startsWith("FETCH")) {
          const [start, end = start] = command.split(" ")[1].split(":").map(Number);
          mailbox.messages.forEach((message, index) => {
            if (index + 1 >= start && index + 1 <= end) {
              send(`* ${index + 1} FETCH (UID ${message.uid} INTERNALDATE "${message.internalDate}" ENVELOPE ${message.envelope})`);
            }
          });
          send(`${tag} OK done`);
        } else if (upper.startsWith("UID SEARCH")) {
          send(`* SEARCH ${mailbox.messages.map((m) => m.uid).join(" ")}`);
          send(`${tag} OK done`);
        } else if (upper.startsWith("UID FETCH")) {
          const [, , range, ...queryParts] = command.split(" ");
          const query = queryParts.join(" ");
          const uids = range.split(",").map(Number);
          mailbox.messages.forEach((message, index) => {
            if (!uids.includes(message.uid)) return;
            const items = [`UID ${message.uid}`];
            if (/INTERNALDATE/i.test(query)) items.push(`INTERNALDATE "${message.internalDate}"`);
            if (/ENVELOPE/i.test(query)) items.push(`ENVELOPE ${message.envelope}`);
            if (/BODYSTRUCTURE/i.test(query)) items.push(`BODYSTRUCTURE ${message.bodyStructure}`);
            if (/RFC822\.SIZE/i.test(query)) items.push("RFC822.SIZE 2048");
            socket.write(`* ${index + 1} FETCH (${items.join(" ")}`);
            for (const body of query.matchAll(/BODY(?:\.PEEK)?\[([^\]]*)\](?:<(\d+)\.(\d+)>)?/gi)) {
              const [, section, start, length] = body;
              const whole = message.sections[section] ?? Buffer.alloc(0);
              const offset = start ? Number(start) : 0;
              const chunk = whole.subarray(offset, length ? offset + Number(length) : undefined);
              const origin = start ? `<${offset}>` : "";
              socket.write(` BODY[${section}]${origin} {${chunk.length}}\r\n`);
              socket.write(chunk);
            }
            socket.write(")\r\n");
          });
          send(`${tag} OK done`);
        } else if (upper === "LOGOUT") {
          send("* BYE bye");
          send(`${tag} OK done`);
          socket.end();
        } else {
          send(`${tag} OK done`);
        }
      }
    });
  });

  return new Promise<{ port: number; close: () => Promise<void> }>((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve({
        port: (server.address() as AddressInfo).port,
        close: () =>
          new Promise<void>((done) => {
            sockets.forEach((socket) => socket.destroy());
            server.close(() => done());
          }),
      });
    });
  });
}

describe("ImapMailAdapter (가짜 IMAP 서버)", () => {
  let commands: string[];
  let mailbox: FakeMailbox;
  let fake: Awaited<ReturnType<typeof startFakeImapServer>>;
  let factory: (options: ImapConnectOptions) => ImapFlow;

  beforeEach(async () => {
    commands = [];
    mailbox = { uidValidity: 777, messages: [...MESSAGES] };
    fake = await startFakeImapServer(commands, mailbox);
    factory = ({ user, password, verifyOnly }) =>
      new ImapFlow({
        host: "127.0.0.1",
        port: fake.port,
        secure: false,
        auth: { user, pass: password },
        logger: false,
        disableAutoIdle: true,
        verifyOnly,
      });
  });

  afterEach(async () => {
    await fake.close();
  });

  it("받은편지함을 읽기 전용으로 열고 최신 메일부터 공통 형식으로 돌려준다", async () => {
    const adapter = new ImapMailAdapter("naver", { user: "barista", password: PASSWORD }, factory);

    const items = await adapter.fetchRecent(20, new Date("2026-12-05T00:00:00Z"));

    expect(items).toEqual([
      {
        id: "naver-78f1d37f1700f928257c6ea24e38ed73-777-11",
        source: "naver",
        title: "견적 회신",
        content: "안녕하세요",
        created_at: "2026-12-18T00:30:00.000Z",
        author: { name: "이영희", email: "yhlee@example.com" },
        url: "https://mail.naver.com/",
        status: "pending",
      },
      {
        id: "naver-78f1d37f1700f928257c6ea24e38ed73-777-10",
        source: "naver",
        title: "Plain subject",
        content: "Hello 커피",
        created_at: "2026-12-16T23:00:00.000Z",
        author: { name: "news@example.com", email: "news@example.com" },
        url: "https://mail.naver.com/",
        status: "pending",
      },
    ]);
    expect(commands).toContain("EXAMINE INBOX");
    expect(commands.some((c) => c.toUpperCase().startsWith("SELECT"))).toBe(false);
    expect(commands).toContain("UID SEARCH SINCE 05-Dec-2026");
    expect(commands.some((c) => /STORE|APPEND|EXPUNGE|DELETE/i.test(c))).toBe(false);
    expect(commands.at(-1)).toBe("LOGOUT");
  });

  it("다시 조회할 때 인증과 읽기 전용 검색을 거치고 이전 본문은 재사용한다", async () => {
    const adapter = new ImapMailAdapter("naver", { user: "barista", password: PASSWORD }, factory);
    const since = new Date("2026-12-05T00:00:00Z");
    const first = await adapter.fetchRecent(20, since);
    const expected = structuredClone(first);
    first[0].content = "changed";
    first[0].author.name = "changed";
    commands.length = 0;

    expect(await adapter.fetchRecent(20, since)).toEqual(expected);
    expect(commands).toContain("AUTHENTICATE PLAIN");
    expect(commands).toContain("EXAMINE INBOX");
    expect(commands).toContain("UID SEARCH SINCE 05-Dec-2026");
    expect(commands.filter(c => c.startsWith("UID FETCH"))).toEqual([]);
  });

  it("새 메일과 건수 제한에 따라 추가된 메일만 내려받고 삭제된 메일은 빼고 반환한다", async () => {
    const adapter = new ImapMailAdapter("kakao", { user: "barista", password: PASSWORD }, factory);
    const since = new Date("2026-12-05T00:00:00Z");
    const [first] = await adapter.fetchRecent(1, since);
    commands.length = 0;
    const expanded = await adapter.fetchRecent(2, since);
    expect(expanded).toEqual([first, expect.objectContaining({ title: "Plain subject" })]);
    expect(commands.filter(c => c.startsWith("UID FETCH"))).toSatisfy(
      (requests: string[]) => requests.length > 0 && requests.every(c => c.startsWith("UID FETCH 10 "))
    );

    commands.length = 0;
    mailbox.messages = [MESSAGES[1], { ...MESSAGES[0], uid: 12 }];
    const updated = await adapter.fetchRecent(2, since);
    expect(updated.map(m => m.id)).toEqual([expect.stringMatching(/-777-12$/), first.id]);
    expect(commands.filter(c => c.startsWith("UID FETCH"))).toSatisfy(
      (requests: string[]) => requests.length > 0 && requests.every(c => c.startsWith("UID FETCH 12 "))
    );
  });

  it("동시에 같은 받은편지함을 조회하면 각각 인증하고 본문은 한 번만 가져온다", async () => {
    const session = { userEmail: "parallel@example.invalid", createdAt: new Date().toISOString() };
    const adapter = new ImapMailAdapter("naver", { user: "barista", password: PASSWORD }, factory);
    adapter.useSessionCache(session);
    const [first, second] = await Promise.all([adapter.fetchRecent(2, new Date()), adapter.fetchRecent(2, new Date())]);
    expect(first).toHaveLength(2);
    expect(first).toEqual(second);
    expect(first[0]).not.toBe(second[0]);
    expect(commands.filter(c => c === "AUTHENTICATE PLAIN")).toHaveLength(2);
    expect(commands.filter(c => c.startsWith("UID SEARCH"))).toHaveLength(2);
    expect(commands.filter(c => c.includes("BODY.PEEK"))).toHaveLength(2);
  });

  it("세션·서비스·메일 계정·UIDVALIDITY가 같고 재인증이 성공할 때만 다른 요청의 결과를 재사용한다", async () => {
    const owner = { userEmail: "user@example.invalid", createdAt: "2026-12-19T00:00:00Z" };
    const load = (session = owner, user = "barista", provider: "naver" | "kakao" = "naver", password = PASSWORD) => {
      commands.length = 0;
      const adapter = new ImapMailAdapter(provider, { user, password }, factory);
      adapter.useSessionCache(session);
      return adapter.fetchRecent(1, new Date());
    };
    const downloads = () => commands.filter(c => c.includes("BODY.PEEK"));
    const first = await load();
    expect(downloads()).toHaveLength(1);
    expect(await load()).toEqual(first);
    expect(downloads()).toHaveLength(0);
    await expect(load(owner, "barista", "naver", crypto.randomUUID())).rejects.toBeInstanceOf(ImapAuthError);
    await load({ ...owner, userEmail: "other@example.invalid" });
    expect(downloads()).toHaveLength(1);
    await load({ ...owner, createdAt: "2026-12-19T00:01:00Z" });
    expect(downloads()).toHaveLength(1);
    await load(owner, "other");
    expect(downloads()).toHaveLength(1);
    await load(owner, "barista", "kakao");
    expect(downloads()).toHaveLength(1);
    mailbox.uidValidity++;
    await load();
    expect(downloads()).toHaveLength(1);
  });

  it.each(["missing", "error"])("본문이 누락되거나 실패한 경우(%s) 다음 요청에서 다시 가져온다", async outcome => {
    const credentials = { user: "barista", password: PASSWORD };
    const client = factory({ provider: "naver", ...credentials });
    const download = vi.spyOn(client, "download");
    if (outcome === "missing") {
      download.mockResolvedValueOnce({});
    } else {
      download.mockRejectedValueOnce(new Error("body unavailable"));
    }
    const createClient = vi.fn(factory).mockReturnValueOnce(client);
    const adapter = new ImapMailAdapter("naver", credentials, createClient);
    const [partial] = await adapter.fetchRecent(1, new Date());
    expect(partial.content).toBe("");
    const [retried] = await adapter.fetchRecent(1, new Date());
    expect(retried.content).toBe("안녕하세요");
  });

  it("limit보다 많은 메일이 있으면 최신 메일만 가져온다", async () => {
    const adapter = new ImapMailAdapter("kakao", { user: "barista@kakao.com", password: PASSWORD }, factory);

    const items = await adapter.fetchRecent(1, new Date("2026-12-05T00:00:00Z"));

    expect(items.map((item) => item.id)).toEqual(["kakao-3d34e075c65fe9ac3c3009e4427bd84c-777-11"]);
    expect(items[0].url).toBe("https://mail.kakao.com/");
    expect(commands.filter((c) => /^UID FETCH 10\b/i.test(c))).toEqual([]);
  });

  it("같은 계정의 로그인 형식만 달라지면 ID를 유지하고 계정을 바꾸면 구분한다", async () => {
    const firstId = async (user: string) => {
      const adapter = new ImapMailAdapter("naver", { user, password: PASSWORD }, factory);
      const [message] = await adapter.fetchRecent(1, new Date("2026-12-05T00:00:00Z"));
      return message.id;
    };
    const localId = await firstId("barista");
    expect(await firstId("Barista@naver.com")).toBe(localId);
    expect(await firstId("other@naver.com")).not.toBe(localId);
    expect(localId).not.toContain("barista");
  });

  it("로그인 뒤 발생한 소켓 오류를 호출자에게 전달하고 연결과 리스너를 정리한다", async () => {
    const credentials = { user: "barista", password: PASSWORD };
    const client = factory({ provider: "naver", ...credentials });
    const error = new Error("Socket timeout");
    const observed = vi.fn();
    client.on("error", observed);
    client.once("mailboxOpen", () => queueMicrotask(() => client.emit("error", error)));
    const adapter = new ImapMailAdapter("naver", credentials, () => client);

    await expect(adapter.fetchRecent(1, new Date())).rejects.toBe(error);
    expect(observed).toHaveBeenCalledWith(error);
    expect(client.usable).toBe(false);
    expect(client.listeners("error")).toEqual([observed]);
  });

  it("서버의 검색 거절을 빈 메일함과 구분한다", async () => {
    const credentials = { user: "barista", password: PASSWORD };
    const client = factory({ provider: "naver", ...credentials });
    vi.spyOn(client, "search").mockResolvedValue(false);
    const adapter = new ImapMailAdapter("naver", credentials, () => client);

    await expect(adapter.fetchRecent(1, new Date())).rejects.toThrow(/검색/);
    expect(client.usable).toBe(false);
    expect(commands.some((command) => command.startsWith("UID FETCH"))).toBe(false);
  });

  it("검색에 성공한 빈 메일함은 빈 배열을 돌려준다", async () => {
    const credentials = { user: "barista", password: PASSWORD };
    const client = factory({ provider: "naver", ...credentials });
    vi.spyOn(client, "search").mockResolvedValue([]);
    const adapter = new ImapMailAdapter("naver", credentials, () => client);

    await expect(adapter.fetchRecent(1, new Date())).resolves.toEqual([]);
    expect(client.usable).toBe(false);
    expect(commands.at(-1)).toBe("LOGOUT");
  });

  it("verify는 로그인만 확인하고 메일함을 열지 않는다", async () => {
    const adapter = new ImapMailAdapter("naver", { user: "barista", password: PASSWORD }, factory);

    await expect(adapter.verify()).resolves.toBeUndefined();

    expect(commands.some((c) => /^(EXAMINE|SELECT|UID)/i.test(c))).toBe(false);
  });

  it("scanHeaders는 받은 메일 폴더의 헤더만 읽기 전용으로 읽는다", async () => {
    const adapter = new ImapMailAdapter("naver", { user: "barista", password: PASSWORD }, factory);

    const scan = await adapter.scanHeaders(100, 5_000);

    expect(scan.truncated).toBe(false);
    expect(scan.headers).toHaveLength(4);
    expect(scan.headers.find((header) => header.subject === "견적 회신")).toEqual({
      subject: "견적 회신",
      fromName: "이영희",
      fromEmail: "yhlee@example.com",
      receivedAt: "2026-12-18T00:30:00.000Z",
      url: "https://mail.naver.com/",
    });
    expect(commands.filter((c) => /^(EXAMINE|SELECT)/i.test(c))).toEqual(["EXAMINE INBOX", "EXAMINE Promotions"]);
    expect(commands.some((c) => /BODY|STORE|APPEND|EXPUNGE|DELETE/i.test(c))).toBe(false);
  });

  it("scanHeaders는 폴더별 상한을 넘으면 최신 메일만 읽고 일부만 확인했다고 알린다", async () => {
    const adapter = new ImapMailAdapter("naver", { user: "barista", password: PASSWORD }, factory);

    const scan = await adapter.scanHeaders(1, 5_000);

    expect(scan.truncated).toBe(true);
    expect(scan.headers.map((header) => header.subject)).toEqual(["견적 회신", "견적 회신"]);
  });

  it("비밀번호가 틀리면 ImapAuthError를 던진다", async () => {
    const adapter = new ImapMailAdapter("naver", { user: "barista", password: "wrong" }, factory);

    await expect(adapter.verify()).rejects.toBeInstanceOf(ImapAuthError);
    await expect(adapter.fetchRecent(5, new Date())).rejects.toMatchObject({ provider: "naver" });
  });

  it("서버에 접속할 수 없으면 인증 오류가 아닌 접속 오류를 던진다", async () => {
    await fake.close();
    const adapter = new ImapMailAdapter("naver", { user: "barista", password: PASSWORD }, factory);

    const error = await adapter.verify().catch((e: unknown) => e);

    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(ImapAuthError);
  });
});

describe("pickTextPart", () => {
  it("첨부 파일로 온 텍스트는 본문으로 쓰지 않는다", () => {
    expect(
      pickTextPart({
        type: "multipart/mixed",
        childNodes: [
          { part: "1", type: "text/plain", disposition: "attachment" },
          { part: "2", type: "text/html" },
        ],
      })
    ).toEqual({ part: "2", html: true });
  });

  it.each(["attachment", "inline", undefined])("중첩 메일(%s)의 텍스트를 원래 HTML 본문보다 우선하지 않는다", (disposition) => {
    expect(
      pickTextPart({
        type: "multipart/mixed",
        childNodes: [
          { part: "1", type: "text/html" },
          {
            part: "2",
            type: "message/rfc822",
            disposition,
            childNodes: [{ part: "2", type: "text/plain" }],
          },
        ],
      })
    ).toEqual({ part: "1", html: true });
  });

  it("단일 파트 메일은 파트 번호 1을 쓴다", () => {
    expect(pickTextPart({ type: "text/plain" })).toEqual({ part: "1", html: false });
  });

  it("텍스트 파트가 없으면 null을 돌려준다", () => {
    expect(pickTextPart({ type: "application/pdf", part: "1" })).toBeNull();
    expect(pickTextPart(undefined)).toBeNull();
  });
});
