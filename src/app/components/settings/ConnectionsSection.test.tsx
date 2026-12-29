import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ConnectionState } from "@/lib/types/unified";
import { ConnectionsSection } from "./ConnectionsSection";
import { MailboxSection } from "./MailboxSection";

const DISCONNECTED: ConnectionState = {
  google: false,
  outlook: false,
  naver: false,
  kakao: false,
  notion: false,
  obsidian: false,
  local_doc: false,
  llm: false,
};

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
      onOpenMailbox={() => undefined}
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

function renderMailbox(connections: ConnectionState | null, errors?: React.ComponentProps<typeof MailboxSection>["errors"]) {
  return renderToStaticMarkup(
    <MailboxSection
      connections={connections}
      errors={errors}
      onOpenImap={() => undefined}
      onDisconnect={() => undefined}
    />
  );
}

it("서비스 연동에는 메일 계정 관리 경로와 기존 Google 기능만 남긴다", () => {
  const html = render(DISCONNECTED);
  expect(html).toContain("메일함에서 계정 관리");
  expect(html).toContain("Drive 일자별 마크다운 백업");
  expect(html).toContain("Gemini Spark 브리핑 자동 수신");
  expect(html).not.toMatch(/네이버 메일|카카오메일|앱 비밀번호|\/api\/auth\/(outlook|google)/);
});

it("샘플 모드를 네 메일함에 전달하고 계정 변경을 막는다", () => {
  const html = renderMailbox({ ...DISCONNECTED, mock: true, naver: true, kakao: true, naverEmail: "hidden@example.invalid" });

  expect(html.match(/샘플 데이터/g)).toHaveLength(4);
  expect(html).not.toMatch(/<button|<input|href=|연동됨|hidden@example.invalid/);
});

it("연동 상태를 확인하기 전에는 메일함 추가를 허용하지 않는다", () => {
  const html = renderMailbox(null);
  expect(html).toContain('role="status"');
  expect(html).not.toMatch(/<button|<input|href=/);
});

it("메일함에는 두 로그인 경로와 두 IMAP 추가 버튼만 표시한다", () => {
  const html = renderMailbox(DISCONNECTED);
  expect(html).toContain('href="/api/auth/google/signin"');
  expect(html).toContain('href="/api/auth/outlook"');
  expect(html).toContain('aria-label="네이버 메일 계정 추가"');
  expect(html).toContain('aria-label="카카오메일 계정 추가"');
  expect(html).not.toMatch(/<form|<input|앱 비밀번호|Telegram|Notion/);
});

it("연결된 Google 권한이 일부 만료되면 계정을 해제하지 않고도 재연동할 수 있다", () => {
  const html = renderMailbox(
    { ...DISCONNECTED, google: true, googleEmail: "g@example.invalid" },
    { google: "일부 Google 권한이 없거나 만료됐습니다" }
  );
  expect(html).toContain("g@example.invalid");
  expect(html).toContain("재연동 필요");
  expect(html).toContain('aria-label="구글 (Gmail) 계정 재연동"');
  expect(html).toContain('href="/api/auth/google/signin"');
  expect(html).toContain('aria-label="구글 (Gmail) 연결 해제"');
});

it("계정을 해제하는 동안 OAuth 로그인과 다른 메일 계정 변경을 막는다", () => {
  const html = renderToStaticMarkup(
    <MailboxSection
      connections={{ ...DISCONNECTED, google: true }}
      errors={{ google: "권한 만료" }}
      disconnectingMail="google/signin"
      onOpenImap={() => undefined}
      onDisconnect={() => undefined}
    />
  );
  expect(html).toContain("해제 중…");
  expect(html).not.toContain("href=");
  expect(html.match(/<button[^>]* disabled/g)).toHaveLength(3);
});

it("IMAP 서버 접속이 지연돼도 인증이 유효한 계정에 재연동을 요구하지 않는다", () => {
  const html = renderMailbox(
    { ...DISCONNECTED, kakao: true, kakaoEmail: "saved@example.invalid" },
    { kakao: "카카오메일 서버 접속을 확인하지 못했습니다" }
  );
  expect(html).toContain("확인 필요");
  expect(html).toContain("카카오메일 서버 접속을 확인하지 못했습니다");
  expect(html).toContain('aria-label="카카오메일 연결 해제"');
  expect(html).not.toContain("재연동");
});

it("연동한 계정은 주소와 해제를 표시하고 저장된 IMAP 계정은 재연동을 제공한다", () => {
  const html = renderMailbox({
    ...DISCONNECTED,
    google: true, googleEmail: "g@example.invalid",
    naver: true, naverEmail: "n@example.invalid",
    kakaoEmail: "k@example.invalid",
  });
  expect(html).toContain("g@example.invalid");
  expect(html).toContain("n@example.invalid");
  expect(html).toContain("k@example.invalid");
  expect(html).toContain('aria-label="네이버 메일 연결 해제"');
  expect(html).toContain('aria-label="카카오메일 계정 재연동"');
  expect(html).not.toContain('href="/api/auth/google/signin"');
  expect(html).not.toContain("<input");
});

it("shows the YouTube sync preference before and after linking Google", () => {
  expect(render(DISCONNECTED)).toMatch(/YouTube 구독 채널 자동 동기화[^]*?<input type="checkbox"\s*\/>/);
  expect(render({ ...DISCONNECTED, google: true }, undefined, true)).toMatch(/YouTube 구독 채널 자동 동기화[^]*?<input type="checkbox" checked=""/);
});

describe("MailboxSection — Outlook card", () => {
  it("offers the connect link while Outlook is not connected", () => {
    const html = renderMailbox(DISCONNECTED);

    expect(html).toContain('href="/api/auth/outlook"');
    expect(html).not.toContain("user@outlook.com");
  });

  it("shows which Microsoft account is connected", () => {
    const html = renderMailbox({ ...DISCONNECTED, outlook: true, outlookEmail: "user@outlook.com" });

    expect(html).toContain("user@outlook.com");
    expect(html).not.toContain('href="/api/auth/outlook"');
  });

  it("offers the connect link again when a reconnect is required", () => {
    const html = renderMailbox(
      { ...DISCONNECTED, outlook: false, outlookEmail: "user@outlook.com" },
      { outlook: "재연동이 필요합니다" }
    );

    expect(html).toContain("재연동 필요");
    expect(html).toContain('href="/api/auth/outlook"');
  });
});
