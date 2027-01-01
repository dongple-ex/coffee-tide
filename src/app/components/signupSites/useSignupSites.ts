"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { applySignupScan, linkedMailboxKeys, needsSignupScan, readSignupSites, saveSignupSites, signupSitesScope, type LinkedMailboxes } from "@/lib/signupSites/storage";
import type { SignupMailProvider, SignupSitesApiResponse } from "@/lib/signupSites/types";

export function useSignupSites(userScope: string | undefined, connections: LinkedMailboxes | null, notify: (message: string) => void) {
  const scope = signupSitesScope(userScope);
  const linked = linkedMailboxKeys(connections).join("\n");
  const [view, setView] = useState(() => ({ scope, saved: readSignupSites(scope), scanning: false, error: "" }));
  if (view.scope !== scope) {
    setView({ scope, saved: readSignupSites(scope), scanning: false, error: "" });
  }
  const request = useRef<AbortController | null>(null);
  const requestLinked = useRef("");
  const cancel = useCallback(() => {
    request.current?.abort();
    request.current = null;
  }, []);

  useEffect(() => cancel, [scope, cancel]);

  const scan = useCallback(async (force = false) => {
    const mailboxes = linked ? linked.split("\n") : [];
    if (request.current) {
      const pending = requestLinked.current.split("\n");
      if (mailboxes.every((mailbox) => pending.includes(mailbox))) {
        return;
      }
      cancel();
    } else if (!force && !needsSignupScan(readSignupSites(scope), mailboxes, Date.now())) {
      return;
    }
    const controller = new AbortController();
    request.current = controller;
    requestLinked.current = linked;
    setView((previous) => ({ ...previous, scanning: true, error: "" }));
    let error = "";
    try {
      const response = await fetch("/api/signup-sites", {
        signal: controller.signal,
        headers: { "x-signup-sites-scope": scope },
      });
      const data = (await response.json()) as SignupSitesApiResponse;
      if (!response.ok || !data.success || !Array.isArray(data.accounts)) {
        throw new Error(data.reason || "가입한 사이트를 찾지 못했습니다.");
      }
      if (controller.signal.aborted) {
        return;
      }
      if (!saveSignupSites(scope, applySignupScan(readSignupSites(scope), data.accounts, Date.now()))) {
        throw new Error("가입한 사이트 목록을 브라우저에 저장하지 못했습니다.");
      }
    } catch (caught) {
      if (controller.signal.aborted) {
        return;
      }
      error = caught instanceof Error && !(caught instanceof SyntaxError) ? caught.message : "가입한 사이트를 찾지 못했습니다.";
      notify(error);
    }
    request.current = null;
    setView({ scope, saved: readSignupSites(scope), scanning: false, error });
  }, [scope, linked, cancel, notify]);

  const forget = useCallback((provider?: SignupMailProvider) => {
    cancel();
    const current = readSignupSites(scope);
    const accounts = provider ? current?.accounts.filter((account) => account.provider !== provider) ?? [] : [];
    const next = current && accounts.length > 0 ? { ...current, accounts } : null;
    const error = saveSignupSites(scope, next) ? "" : "연동 해제한 메일의 사이트 목록을 지우지 못했습니다.";
    if (error) {
      notify(error);
    }
    setView({ scope, saved: error ? current : next, scanning: false, error });
  }, [scope, cancel, notify]);

  return { saved: view.scope === scope ? view.saved : null, scanning: view.scanning, error: view.error, scan, forget };
}
