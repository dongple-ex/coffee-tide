"use client";

import React, { useRef, useState } from "react";
import { IMAP_MAIL_PROVIDERS, ImapMailProviderId } from "@/lib/mail/imapMailProviders";
import { KakaoMailIcon, NaverMailIcon } from "../brandIcons";
import styles from "../../page.module.css";

interface Props {
  provider: ImapMailProviderId;
  connected: boolean;
  mock?: boolean;
  /** 연결된 메일 주소 */
  email?: string;
  /** 수집 중 발생한 오류 문구 */
  error?: string;
  /** @returns 성공 여부 — 성공했을 때만 입력값을 비운다 */
  onConnect: (provider: ImapMailProviderId, email: string, password: string) => Promise<boolean>;
  onConnected?: () => void;
  onDisconnect: (provider: ImapMailProviderId) => void | Promise<void>;
}

export const IMAP_ICONS = {
  naver: NaverMailIcon,
  kakao: KakaoMailIcon,
};

/** 메일 주소와 앱 비밀번호로 연결하는 IMAP 메일 카드 (네이버·카카오 공용) */
export function MailAccountCard({ provider, connected, mock, email, error, onConnect, onConnected, onDisconnect }: Props) {
  const preset = IMAP_MAIL_PROVIDERS[provider];
  const Icon = IMAP_ICONS[provider];
  const [address, setAddress] = useState(email ?? "");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);

  const disconnect = async () => {
    if (busyRef.current) {
      return;
    }
    busyRef.current = true;
    setBusy(true);
    try {
      await onDisconnect(provider);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busyRef.current) {
      return;
    }
    const form = event.currentTarget;
    let leaving = false;
    busyRef.current = true;
    setBusy(true);
    try {
      const ok = await onConnect(provider, address, password);
      if (ok) {
        setAddress("");
        setPassword("");
        if (form.isConnected && onConnected) {
          leaving = true;
          onConnected();
        }
      }
    } finally {
      if (!leaving) {
        busyRef.current = false;
        setBusy(false);
      }
    }
  };

  return (
    <div className={styles.imapSettings}>
      <div className={styles.connHead}>
        <Icon size={24} /> <h2>{preset.label} IMAP 설정</h2>
        <span
          className={`${styles.connStatus} ${mock ? "" : error ? styles.connErr : connected ? styles.connOn : ""}`}
        >
          {mock ? "샘플 데이터" : error ? "확인 필요" : connected ? "연동됨" : "미연동"}
        </span>
      </div>
      {!mock && error && <p className={styles.mailboxError}>{error}</p>}
      {!mock && connected && email && <p>{email}</p>}
      {!mock && !connected && (
        <form onSubmit={(event) => void submit(event)} aria-busy={busy}>
          <div className={styles.imapGuide}>
            <strong>연결 전에 준비할 것</strong>
            <p>{preset.setupNote}</p>
          </div>
          <label>
            아이디 또는 메일 주소
            <input
              className={styles.input}
              placeholder={`아이디 또는 아이디@${preset.domain}`}
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              required
              disabled={busy}
              aria-label={`${preset.label} 주소`}
            />
          </label>
          <label>
            앱 비밀번호
            <input
              className={styles.input}
              type="password"
              placeholder="발급받은 앱 비밀번호"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="new-password"
              required
              disabled={busy}
              aria-label={`${preset.label} 앱 비밀번호`}
            />
          </label>
          <p className={styles.mailboxNote}>
            받는 메일 서버 · {preset.host} · {preset.port} (TLS)<br />
            받은편지함은 읽기 전용이며 앱 비밀번호는 암호화해 저장합니다.
          </p>
          <button className={`${styles.btn} ${styles.btnPrimary}`} type="submit" disabled={busy}>
            {busy ? "확인 중…" : email || error ? "재연동" : "메일함 추가"}
          </button>
        </form>
      )}
      {!mock && (connected || email) && (
        <button type="button" className={`${styles.btn} ${styles.btnDanger}`} disabled={busy} onClick={() => void disconnect()}>
          저장된 계정 연결 해제
        </button>
      )}
    </div>
  );
}
