import { afterEach, expect, it, vi } from "vitest";
import type { UnifiedData } from "../types/unified";
import { cacheImapMail, readCachedImapMail } from "./imapMailCache";

const item: UnifiedData = {
  id: "entry", source: "naver", title: "제목", content: "본문", author: { name: "발신자" },
  created_at: "2026-12-19T00:00:00Z", url: "https://example.invalid/",
};

afterEach(() => {
  vi.useRealTimers();
});

it("조회해도 저장 시각부터 5분이 지나면 만료되고 타이머가 늦어져도 만료 항목을 반환하지 않는다", () => {
  vi.useFakeTimers();
  cacheImapMail("expires", item);
  vi.advanceTimersByTime(4 * 60_000);
  expect(readCachedImapMail("expires")).toEqual(item);
  vi.setSystemTime(Date.now() + 60_000);
  expect(readCachedImapMail("expires")).toBeUndefined();
  expect(vi.getTimerCount()).toBe(0);
});

it("큰 항목은 생략하고 최대 512건만 유지하며 만료되면 타이머도 정리한다", () => {
  vi.useFakeTimers();
  cacheImapMail("oversize", { ...item, title: "a".repeat(8193) });
  expect(readCachedImapMail("oversize")).toBeUndefined();
  for (let i = 0; i < 513; i++) {
    cacheImapMail(String(i), item);
  }
  expect(readCachedImapMail("0")).toBeUndefined();
  expect(readCachedImapMail("1")).toEqual(item);
  expect(readCachedImapMail("512")).toEqual(item);
  vi.advanceTimersByTime(5 * 60_000);
  expect(vi.getTimerCount()).toBe(0);
  expect(readCachedImapMail("512")).toBeUndefined();
});
