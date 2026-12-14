import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { compareSource, eventKey, isWatchSelector, sourceFingerprint, type WatchSelector } from "./watchCompare";

vi.mock("server-only", () => ({}));

const item = { title: "견적서", content: "납품일\r\n12월 22일 ☕" };
const selected = sourceFingerprint.bind(null, ["content"]);
const first = "2026-01-01T00:00:00.000Z";
const then = Date.parse(first);
const month = 30 * 86_400_000;
const digest = (values: unknown[]) => createHash("sha256").update(JSON.stringify(values)).digest("hex");
const before = { last_source_version: 4, last_fingerprint: selected(item), last_success_at: first };
const current = { version: 5, fingerprint: selected({ ...item, content: "변경" }) };

describe("감시 자료의 비교 범위", () => {
  it("등록한 필드와 순서 두 가지만 선택할 수 있다", () => {
    expect(isWatchSelector(["content"])).toBe(true);
    expect(isWatchSelector(["title", "content"])).toBe(true);
    for (const input of [null, undefined, true, "content", { 0: "content", length: 1 }, [], ["title"],
      ["content", "title"], ["CONTENT"], [" content"], ["title", "title"], ["content", "content"],
      ["title", "content", "updated_at"], ["attributes"], ["__proto__"], Array(1), [null, "content"]]) {
      expect(isWatchSelector(input)).toBe(false);
      expect(() => sourceFingerprint(input as WatchSelector, item)).toThrow();
    }
  });

  it("UTF-8 원문과 필드 이름을 고정 순서로 직렬화하며 필드 사이를 구별한다", () => {
    expect(selected(item)).toBe(digest([["content", item.content]]));
    const both: WatchSelector = ["title", "content"];
    expect(sourceFingerprint(both, item)).toBe(digest([["title", item.title], ["content", item.content]]));
    expect(sourceFingerprint(both, { title: "가", content: "나다" })).not.toBe(sourceFingerprint(both, { title: "가나", content: "다" }));
    for (const content of [item.content.trimEnd() + " ", item.content.replace("\r\n", "\n"), item.content.normalize("NFD"), ""]) {
      expect(selected({ ...item, content })).not.toBe(selected(item));
    }
  });

  it("제목 포함 여부를 존중하고 좌표·갱신 시각·읽음·이력과 AI 연결은 무시한다", () => {
    const changed = { ...item, title: "새 제목", x: 41, y: 32, updated_at: first, read_at: first, events: [1], result: "내용" };
    expect(selected(changed)).toBe(selected(item));
    expect(sourceFingerprint(["title", "content"], changed)).not.toBe(sourceFingerprint(["title", "content"], item));
    expect(sourceFingerprint(["title", "content"], { ...changed, title: item.title })).toBe(sourceFingerprint(["title", "content"], item));
    const protectedItem = { get title(): string { throw new Error("unselected"); }, content: item.content };
    expect(selected(protectedItem)).toBe(selected(item));
  });

  it("발생 키는 사용자·규칙·규칙 개정·자료·자료 판을 모두 구별한다", () => {
    const base = eventKey("소유자", "규칙", 1, "견적서", 5);
    expect(base).toMatch(/^[0-9a-f]{64}$/);
    expect(base).toBe(digest(["소유자", "규칙", 1, "견적서", 5]));
    expect(eventKey("소유자", "규칙", 1, "견적서", 5)).toBe(base);
    expect(new Set([base, eventKey("다른 사람", "규칙", 1, "견적서", 5), eventKey("소유자", "규칙2", 1, "견적서", 5),
      eventKey("소유자", "규칙", 2, "견적서", 5), eventKey("소유자", "규칙", 1, "다른 자료", 5),
      eventKey("소유자", "규칙", 1, "견적서", 6)]).size).toBe(6);
    expect(eventKey("A|B", "C", 1, "s", 5)).not.toBe(eventKey("A", "B|C", 1, "s", 5));
  });
});

describe("한 규칙 개정 안에서 서버 원본을 비교한다", () => {
  it("4판 최초 기준과 5판 중복 확인은 판정과 알림을 다시 만들지 않는다", () => {
    const same = { decision: "same", reason: "SAME_VERSION", gap: false };
    const previous = Object.freeze({ ...before });
    const next = Object.freeze({ ...current });
    expect(compareSource(previous, { version: 4, fingerprint: previous.last_fingerprint }, then)).toEqual(same);
    expect(compareSource(previous, next, then)).toEqual({ decision: "notified", reason: "FIELDS_CHANGED", gap: false });
    const cursor = { ...previous, last_source_version: next.version, last_fingerprint: next.fingerprint };
    expect(compareSource(cursor, next, then)).toEqual(same);
  });

  it("메타데이터만 바뀐 판은 생략하고 판을 건너뛰어도 최종 지문만 비교한다", () => {
    const unchanged = { version: 5, fingerprint: before.last_fingerprint };
    expect(compareSource(before, unchanged, then)).toEqual({ decision: "ignored", reason: "FIELDS_UNCHANGED", gap: false });
    expect(compareSource(before, { ...unchanged, version: 6 }, then)).toEqual({ decision: "ignored", reason: "FIELDS_UNCHANGED", gap: true });
    expect(compareSource(before, { ...current, version: 6 }, then)).toEqual({ decision: "notified", reason: "FIELDS_CHANGED", gap: true });
  });

  it("30일의 경계는 관찰 성공 시각부터 측정한다", () => {
    const korea = { ...before, last_success_at: "2026-01-01T09:00:00+09:00" };
    expect(compareSource(korea, current, then + month)).toMatchObject({ decision: "notified", gap: false });
    expect(compareSource(korea, current, then + month + 1)).toMatchObject({ decision: "notified", gap: true });
    expect(compareSource(korea, { ...current, fingerprint: before.last_fingerprint }, then + month + 1))
      .toMatchObject({ decision: "ignored", gap: true });
  });

  it("실제 원본의 판 역행·같은 판 지문 차이·확정할 수 없는 판은 공백 뒤에도 실패한다", () => {
    const failed = { decision: "failed", reason: "SOURCE_INCONSISTENT", gap: false };
    for (const version of [3, 4, 0, -1, 5.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
      expect(compareSource(before, { ...current, version }, then + month + 1)).toEqual(failed);
    }
    expect(compareSource(before, { version: 3, fingerprint: before.last_fingerprint }, then)).toEqual(failed);
    expect(compareSource({ ...before, last_source_version: 0 }, current, then)).toEqual(failed);
    expect(compareSource({ ...before, last_success_at: "invalid" }, current, then)).toEqual(failed);
    expect(compareSource(before, current, NaN)).toEqual(failed);
  });
});
