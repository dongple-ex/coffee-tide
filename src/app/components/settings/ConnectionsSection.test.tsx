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

function render(connections: ConnectionState, outlookError?: string) {
  return renderToStaticMarkup(
    <ConnectionsSection
      connections={connections}
      errors={outlookError ? { outlook: outlookError } : undefined}
      driveBackupEnabled={false}
      onChangeDriveBackupEnabled={() => undefined}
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

it("샘플 모드를 두 메일 카드에 전달한다", () => {
  const html = render({ ...DISCONNECTED, mock: true, naver: true, kakao: true });

  expect(html.match(/샘플 데이터/g)).toHaveLength(2);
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
