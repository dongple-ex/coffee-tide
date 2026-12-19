import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { randomBytes } from "node:crypto";
import { exact, fingerprint, id, integer, literal, pageQuery, requireEnabled, signed, verify } from "./protocol";

vi.mock("server-only", () => ({}));

describe("업무 요청 서명과 범위", () => {
  beforeEach(() => {
    vi.stubEnv("SESSION_ENCRYPTION_SECRET", randomBytes(32).toString("hex"));
    vi.stubEnv("WORK_CANVAS_USERS", "one, two");
  });
  afterEach(() => { vi.unstubAllEnvs(); });

  it("발췌 승인은 계정과 용도에 묶인다", () => {
    const payload = { revision: 3, start: 13, end: 22, task: "문서" };
    const token = signed("one", "excerpt", payload);
    expect(verify("one", "excerpt", token)).toEqual(payload);
    expect(() => verify("one", "cursor", token)).toThrow();
    expect(() => verify("two", "excerpt", token)).toThrow();
    expect(() => verify("one", "excerpt", "1" + token)).toThrow();
    expect(() => verify("one", "excerpt", token + "0")).toThrow();
    vi.stubEnv("SESSION_ENCRYPTION_SECRET", undefined);
    expect(() => verify("one", "excerpt", token)).toThrow("서명 설정");
  });

  it("커서를 다른 조회 조건에서 쓸 수 없다", () => {
    const cursor = pageQuery("one", "jobs", { task: "a", limit: "2" }).list(["1", "2", "3"], v => v).nextCursor;
    expect(cursor).toBeTruthy();
    expect(pageQuery("one", "jobs", { task: "a", limit: "1", cursor }).list(["1", "2", "3"], v => v))
      .toEqual({ items: ["3"], nextCursor: null });
    expect(() => pageQuery("one", "jobs", { task: "b", cursor })).toThrow();
    expect(() => pageQuery("one", "other", { task: "a", cursor })).toThrow();
    expect(() => pageQuery("two", "jobs", { task: "a", cursor })).toThrow();
    expect(() => pageQuery("one", "jobs", { task: "a", cursor }).list(["3"], v => v)).toThrow();
    for (const limit of ["101", "-1", "0", "1.5", "bad"]) {
      expect(() => pageQuery("one", "jobs", { limit })).toThrow();
    }
  });

  it("표현 순서만 다른 JSON과 실제 내용 차이를 구분한다", () => {
    const first = fingerprint({ b: [{ date: "1", a: 2 }], a: "A\n" });
    expect(first).toBe(fingerprint({ a: "A\n", b: [{ a: 2, date: "1" }] }));
    expect(first).not.toBe(fingerprint({ a: "A\r\n", b: [{ a: 2, date: "1" }] }));
    expect(() => exact({ task: "A", owner: "two" }, ["task"])).toThrow();
    expect(() => integer(Number.MAX_SAFE_INTEGER + 1)).toThrow();
    expect(() => id("a\nb")).toThrow();
    expect(literal("😀", 4)).toBe("😀");
    expect(() => literal("😀", 3)).toThrow();
    expect(() => literal("\ud83d", 4)).toThrow();
  });

  it("명시해 둔 계정만 새 요청을 실행한다", () => {
    expect(() => requireEnabled("two")).not.toThrow();
    expect(() => requireEnabled("o")).toThrow();
    vi.stubEnv("WORK_CANVAS_USERS", undefined);
    expect(() => requireEnabled("one")).toThrow();
  });
});
