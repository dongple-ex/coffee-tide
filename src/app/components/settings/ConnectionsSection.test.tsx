import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ConnectionState } from "@/lib/types/unified";
import { ConnectionsSection } from "./ConnectionsSection";

const DISCONNECTED = {
  google: false,
  outlook: false,
  notion: false,
  obsidian: false,
  local_doc: false,
  llm: false,
} as ConnectionState;

function render(connections: ConnectionState | null, outlookError?: string, youtubeSyncEnabled = false) {
  return renderToStaticMarkup(
    <ConnectionsSection
      connections={connections}
      errors={outlookError ? { outlook: outlookError } : undefined}
      driveBackupEnabled={false}
      onChangeDriveBackupEnabled={() => undefined}
      youtubeSyncEnabled={youtubeSyncEnabled}
      onChangeYoutubeSyncEnabled={() => undefined}
      sparkEnabled={false}
      onChangeSparkEnabled={() => undefined}
      fsaSupported={false}
      browserDocs={[]}
      browserNeedsPermission={false}
      onDisconnect={() => undefined}
      onConnectPath={() => undefined}
      onConnectNotion={async () => false}
      onConnectMail={async () => false}
      onAddLocalDocFolder={async () => false}
      onRemoveLocalDocFolder={() => undefined}
      onConnectBrowserFolder={() => undefined}
      onDisconnectBrowserFolder={() => undefined}
      onRegrantBrowserFolders={() => undefined}
      onPickFolder={async () => null}
    />
  );
}

it("연동 상태 대기 중에도 Telegram과 브라우저 폴더 안내를 제공한다", () => {
  const html = render(null);
  expect(html).toContain("Telegram");
  expect(html).toContain("브라우저는 폴더");
  expect(html).not.toContain("네이버 메일 앱 비밀번호");
  expect(html).not.toContain('href="/api/auth/google/signin"');
});

it("샘플 모드를 두 메일 카드에 전달한다", () => {
  const html = render({ ...DISCONNECTED, mock: true, naver: true, kakao: true });

  expect(html.match(/샘플 데이터/g)).toHaveLength(2);
});

it("shows the YouTube sync preference before and after linking Google", () => {
  expect(render(DISCONNECTED)).toMatch(/YouTube 구독 채널 자동 동기화[^]*?<input type="checkbox"\s*\/>/);
  expect(render({ ...DISCONNECTED, google: true }, undefined, true)).toMatch(/YouTube 구독 채널 자동 동기화[^]*?<input type="checkbox" checked=""/);
});

describe("ConnectionsSection — Outlook card", () => {
  it("offers the connect link while Outlook is not connected", () => {
    const html = render(DISCONNECTED);

    expect(html).toContain('href="/api/auth/outlook"');
    expect(html).not.toContain("user@outlook.com");
  });

  it("shows which Microsoft account is connected", () => {
    const html = render({ ...DISCONNECTED, outlook: true, outlookEmail: "user@outlook.com" });

    expect(html).toContain("user@outlook.com");
    expect(html).not.toContain('href="/api/auth/outlook"');
  });

  it("offers the connect link again when a reconnect is required", () => {
    const html = render(
      { ...DISCONNECTED, outlook: false, outlookEmail: "user@outlook.com" },
      "재연동이 필요합니다"
    );

    expect(html).toContain("재연동 필요");
    expect(html).toContain('href="/api/auth/outlook"');
  });
});
