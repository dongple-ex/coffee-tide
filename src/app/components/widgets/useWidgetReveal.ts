"use client";

import { useCallback, useEffect, useRef, type RefObject } from "react";

const USER_INPUT_EVENTS = ["wheel", "touchstart", "pointerdown", "keydown"] as const;

export function useWidgetReveal(container: RefObject<HTMLElement | null>, panelClass: string, activeWidget: string | null, visible: boolean) {
  const requested = useRef(false);

  useEffect(() => {
    if (!requested.current || !activeWidget || !visible) {
      return;
    }
    requested.current = false;
    let observer: ResizeObserver | undefined;
    const stop = () => {
      observer?.disconnect();
      USER_INPUT_EVENTS.forEach((name) => window.removeEventListener(name, stop));
    };
    const frame = window.requestAnimationFrame(() => {
      const panel = container.current?.querySelector<HTMLElement>(`.${panelClass}:not([hidden])`);
      if (!panel) {
        return;
      }
      const behavior = window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";
      panel.tabIndex = -1;
      panel.focus({ preventScroll: true });
      observer = new ResizeObserver(() => panel.scrollIntoView({ behavior, block: "start" }));
      observer.observe(panel);
      USER_INPUT_EVENTS.forEach((name) => window.addEventListener(name, stop, { passive: true }));
    });
    return () => {
      window.cancelAnimationFrame(frame);
      stop();
    };
  }, [container, panelClass, activeWidget, visible]);

  return useCallback(() => {
    requested.current = true;
  }, []);
}
