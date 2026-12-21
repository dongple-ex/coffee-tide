import { SESSION_EXPIRY_COOKIE } from "@/lib/auth/cookieNames";
import { beginTurn, resolveTurn, type Display, type Turn } from "./personalizationClient";

function isAuthCookie(cookie: { name?: string }) {
  return typeof cookie.name === "string" && /^sb-.+-auth-token(?:\.\d+)?$/.test(cookie.name);
}

export function watchBaristaDisplay(turn: Turn, publish: (value: Display | null | undefined) => void) {
  const controller = new AbortController();
  const { signal } = controller;
  const channel = typeof BroadcastChannel !== "undefined" ? new BroadcastChannel("ct-drive-memo") : null;
  let display: Display | undefined;
  let shown = false;
  let checking = false;
  let pending = false;
  let expiry: number | undefined;
  let check: number | undefined;

  function stop() {
    if (signal.aborted) { return; }
    controller.abort();
    display = undefined;
    window.clearTimeout(expiry);
    window.clearTimeout(check);
    channel?.close();
    window.cookieStore?.removeEventListener("change", cookies);
    document.removeEventListener("visibilitychange", visibility);
    window.removeEventListener("pagehide", invalidate);
  }

  function invalidate() {
    if (signal.aborted) { return; }
    stop();
    publish(null);
  }

  async function verify() {
    if (signal.aborted) { return; }
    if (document.hidden) { invalidate(); return; }
    if (checking) {
      pending = true;
      return;
    }
    checking = true;
    window.clearTimeout(check);
    try {
      do {
        pending = false;
        if (!display) {
          const initial = await resolveTurn(turn, AbortSignal.any([signal, AbortSignal.timeout(15000)]));
          if (signal.aborted) { return; }
          display = initial;
          expiry = window.setTimeout(invalidate, Math.min(2147483647, display.expires - Date.now()));
        } else {
          const active = await beginTurn(turn.owner, AbortSignal.any([signal, AbortSignal.timeout(5000)]));
          if (signal.aborted) { return; }
          if (active?.owner !== turn.owner || active.permit !== turn.permit || active.revision !== turn.revision) {
            invalidate();
            return;
          }
        }
        if (document.hidden || display.expires <= Date.now()) { invalidate(); return; }
      } while (pending);
      check = window.setTimeout(verify, 30000);
      if (!shown) {
        shown = true;
        publish(display);
      }
    } catch {
      invalidate();
    } finally {
      checking = false;
    }
  }

  function cookies(event: CookieChangeEvent) {
    const identityChanged = event.changed.some(isAuthCookie);
    const renewal = event.changed.find(cookie => cookie.name === SESSION_EXPIRY_COOKIE);
    if (event.deleted.some(cookie => cookie.name === SESSION_EXPIRY_COOKIE ||
        (!identityChanged && isAuthCookie(cookie))) ||
        (renewal && !(Number(renewal.value) > Date.now()))) {
      invalidate();
      return;
    }
    if (identityChanged && shown) {
      shown = false;
      publish(undefined);
    }
    if (identityChanged || renewal) { void verify(); }
  }

  function visibility() {
    if (document.hidden) { invalidate(); }
  }

  if (channel) {
    channel.onmessage = event => {
      if (["memory-changed", "personalization-changed", "disconnect", "logout"].includes(event.data)) {
        invalidate();
      }
    };
  }
  window.cookieStore?.addEventListener("change", cookies);
  document.addEventListener("visibilitychange", visibility);
  window.addEventListener("pagehide", invalidate);
  if (document.hidden) { queueMicrotask(invalidate); }
  else { void verify(); }
  return stop;
}
