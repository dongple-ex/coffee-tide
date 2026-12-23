import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { useYouTubeSubscriptions } from "./useYouTubeSubscriptions";
import { YouTubeBundleWidget } from "./YouTubeBundleWidget";

function Panel({ status, accountKey }: { status: "checking" | "disconnected" | "unavailable" | "connected"; accountKey?: string }) {
  const subscriptionView = useYouTubeSubscriptions("fixture", accountKey, () => {});
  return <YouTubeBundleWidget subscriptionView={subscriptionView} subscriptionKey={accountKey} googleStatus={status} />;
}

it("waits for Google status before offering a connection", () => {
  const html = renderToStaticMarkup(<Panel status="checking" />);
  expect(html).toContain("Google 계정 연동 상태를 확인하고 있습니다.");
  expect(html).not.toContain("/api/auth/google/signin");
  expect(html).not.toContain("0개");
});

it("offers connection only after confirming Google is disconnected", () => {
  expect(renderToStaticMarkup(<Panel status="disconnected" />)).toContain("/api/auth/google/signin");
  const linked = renderToStaticMarkup(<Panel status="connected" accountKey="fixture" />);
  expect(linked).toContain("가져오기");
  expect(linked).not.toContain("/api/auth/google/signin");
});

it.each(["unavailable", "connected"] as const)("does not suggest linking when account details are missing (%s)", (status) => {
  const html = renderToStaticMarkup(<Panel status={status} />);
  expect(html).not.toContain("/api/auth/google/signin");
  expect(html).toContain("확인하지 못했습니다");
});
