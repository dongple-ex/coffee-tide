import { workRequest } from "./client";

interface Page { nextCursor: string | null; failed: number }

export function watchSync(owner?: string) {
  let enabled = false;
  let resumeNeeded = true;
  let active: AbortController | undefined;
  const pending = new Set<string>();
  const visible = () => enabled && navigator.onLine && !document.hidden;
  const announce = (failed: number) => {
    window.dispatchEvent(new CustomEvent("ct:work-watches", { detail: { owner, failed } }));
  };

  async function drain() {
    if (!owner || active || !visible() || (!resumeNeeded && !pending.size)) { return; }
    const controller = new AbortController();
    active = controller;
    const { signal } = controller;
    let failures = 0;
    try {
      while (visible() && !signal.aborted && (resumeNeeded || pending.size)) {
        const resume = resumeNeeded;
        resumeNeeded = false;
        const ids = Array.from(pending).slice(0, 50);
        if (resume) { pending.clear(); }
        else { for (const key of ids) { pending.delete(key); } }
        const query = resume ? { reason: "resume" } : { reason: "sync", changedSourceIds: ids };
        const cursors = new Set<string>();
        let cursor: string | undefined;
        do {
          const result: Page = await workRequest(owner, "/api/work-watches/check", {
            method: "POST", body: { ...query, cursor }, signal,
          });
          if (signal.aborted || !visible()) { return; }
          if (!Number.isSafeInteger(result.failed) || result.failed < 0 ||
            (result.nextCursor !== null && (!result.nextCursor || typeof result.nextCursor !== "string" || cursors.has(result.nextCursor)))) {
            throw new Error("변경 확인 결과를 다시 조회해 주세요.");
          }
          failures += result.failed;
          cursor = result.nextCursor ?? undefined;
          if (cursor) { cursors.add(cursor); }
        } while (cursor);
      }
    } catch (error) {
      if (signal.aborted) { return; }
      failures++;
      console.warn("[work] watch check", error instanceof Error ? error.name : "UNAVAILABLE");
    } finally {
      if (active === controller) {
        active = undefined;
        if (failures || !visible()) { resumeNeeded = true; }
        if (!signal.aborted && visible()) { announce(failures); }
      }
    }
  }

  function interrupt() {
    active?.abort();
    active = undefined;
    pending.clear();
    resumeNeeded = true;
  }

  function changed(ids: string[]) {
    if (!enabled) { return; }
    if (!visible()) { interrupt(); return; }
    for (const key of ids) {
      if (key.trim() && key.length <= 240 && !/[\r\n]/.test(key)) { pending.add(key); }
    }
    queueMicrotask(drain);
  }

  return {
    changed,
    synced(allowed: boolean, ids: string[]) {
      enabled = allowed && !!owner && owner !== "guest";
      if (!enabled) { interrupt(); return; }
      changed(ids);
    },
    visibility() {
      if (!enabled) { return; }
      if (!visible()) { interrupt(); return; }
      resumeNeeded = true;
      queueMicrotask(drain);
    },
    stop() { enabled = false; interrupt(); },
  };
}
