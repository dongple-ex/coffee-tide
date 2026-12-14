"use client";

import { useState, useEffect, useRef, useCallback, type Dispatch, type SetStateAction } from "react";
import { isWorkCanvasItem } from "@/lib/canvas/workCanvas";
import { guestCanvasIds } from "@/lib/sync/merge";
import { saveLS, LS_MANUAL } from "@/lib/localStore";
import type { UnifiedData } from "@/lib/types/unified";

export interface UseManualItemsOptions {
  showToast?: (message: string) => void;
  onTaskCompleted?: () => void;
  storageScope?: string;
}

export function manualItemsStorageKey(storageScope: string): string {
  return `${LS_MANUAL}:${storageScope || "guest"}`;
}

interface ManualState {
  scope: string;
  epoch: number;
  items: UnifiedData[];
  error?: string;
  guestMove?: UnifiedData[];
}

export function loadManualState(scope: string, previous?: ManualState): ManualState {
  const state: ManualState = { scope, epoch: (previous?.epoch ?? 0) + 1, items: [] };
  if (typeof window === "undefined") { return state; }
  try {
    const raw = localStorage.getItem(manualItemsStorageKey(scope))
      ?? (scope === "guest" ? localStorage.getItem(LS_MANUAL) : null);
    if (raw !== null) {
      const rows: unknown = JSON.parse(raw);
      if (!Array.isArray(rows) || !rows.every((row) => row && typeof row.id === "string" && row.id.trim())) {
        return { ...state, error: "업무 목록 형식을 확인할 수 없어 이 기기의 저장본을 유지했습니다." };
      }
      state.items = rows;
    }
  } catch {
    return { ...state, error: "업무 목록을 읽지 못했습니다. 저장소 접근 권한과 저장된 내용을 확인해 주세요." };
  }
  if (previous?.scope === "guest" && scope !== "guest" && !previous.error) {
    const keep = guestCanvasIds(previous.items);
    const seen = new Set(state.items.map((item) => item.id));
    for (const item of previous.items) {
      if (seen.has(item.id)) { keep.add(item.id); }
      seen.add(item.id);
    }
    const transfer = previous.items.filter((item) => !keep.has(item.id));
    if (transfer.length > 0) {
      state.items = [...state.items, ...transfer];
      state.guestMove = transfer;
    }
  }
  return state;
}

export function persistManualState(state: ManualState): boolean {
  const key = manualItemsStorageKey(state.scope);
  if (state.error || !saveLS(key, state.items)) { return false; }
  try {
    if (localStorage.getItem(key) !== JSON.stringify(state.items)) { return false; }
    if (state.guestMove) {
      const guest = loadManualState("guest");
      if (guest.error) { return false; }
      const keep = guestCanvasIds(guest.items);
      const moved = new Map(state.guestMove.map((item) => [item.id, JSON.stringify(item)]));
      const remaining = guest.items.filter((item) =>
        keep.has(item.id) || !moved.has(item.id) || moved.get(item.id) !== JSON.stringify(item)
      );
      if (remaining.length !== guest.items.length) {
        return saveLS(manualItemsStorageKey("guest"), remaining);
      }
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * 수동 등록 업무(manualItems)의 상태 및 로컬 스토리지 동기화 관리 훅 (K10)
 */
export function useManualItems(options: UseManualItemsOptions = {}) {
  const { showToast, onTaskCompleted, storageScope = "guest" } = options;

  const [state, setState] = useState(() => loadManualState(storageScope));
  if (state.scope !== storageScope) {
    setState(loadManualState(storageScope, state));
  }
  const { epoch, items: manualItems } = state;
  const setManualItems = useCallback<Dispatch<SetStateAction<UnifiedData[]>>>((update) => {
    setState((current) => {
      if (current.epoch !== epoch) { return current; }
      const items = typeof update === "function" ? update(current.items) : update;
      if (items === current.items) { return current; }
      return { ...current, items, guestMove: undefined };
    });
  }, [epoch]);

  const quotaWarnedRef = useRef(false);

  // 로컬 스토리지 자동 저장
  useEffect(() => {
    const ok = persistManualState(state);
    if (!ok && !quotaWarnedRef.current) {
      quotaWarnedRef.current = true;
      showToast?.(state.error ?? "업무를 기기에 저장하지 못했습니다. 저장 공간과 접근 권한을 확인해 주세요.");
    } else if (ok) {
      quotaWarnedRef.current = false;
    }
  }, [state, showToast]);

  // AI 자동 분류 호출
  const classifyManualItem = useCallback(async (item: UnifiedData) => {
    if (isWorkCanvasItem(item)) { return; }
    try {
      const res = await fetch("/api/tasks/classify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ items: [item] }),
      });
      if (res.ok) {
        const { items } = (await res.json()) as { items: UnifiedData[] };
        if (items[0]?.id === item.id && !isWorkCanvasItem(items[0])) {
          setManualItems((prev) => prev.map((i) => (i === item ? items[0] : i)));
        }
      }
    } catch {
      // 분류 실패해도 항목은 유지 (부분 실패 허용)
    }
  }, [setManualItems]);

  // 수동 업무 등록
  const registerManualTask = useCallback(
    (item: UnifiedData) => {
      setManualItems((previous) => [item, ...previous.filter((current) => current.id !== item.id)]);
      void classifyManualItem(item);
    },
    [classifyManualItem, setManualItems]
  );

  // 빠른 제목 입력으로 수동 업무 추가
  const addManualItem = useCallback(
    (title: string) => {
      const trimmed = title.trim();
      if (!trimmed) return;
      const item: UnifiedData = {
        id: `manual-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        source: "manual",
        title: trimmed,
        content: trimmed,
        created_at: new Date().toISOString(),
        author: { name: "나" },
        url: "",
        status: "pending",
      };
      registerManualTask(item);
    },
    [registerManualTask]
  );

  // 수동/로컬 업무 상태 변경
  const setLocalStatus = useCallback(
    (id: string, status: UnifiedData["status"], fallbackItems: UnifiedData[] = []) => {
      const completedAt = status === "completed" ? new Date().toISOString() : undefined;
      setManualItems((prev) => {
        const exists = prev.some((i) => i.id === id);
        if (exists) {
          return prev.map((i) => (i.id === id ? { ...i, status, completedAt } : i));
        }
        const target = fallbackItems.find((i) => i.id === id);
        if (target) {
          return [{ ...target, status, completedAt }, ...prev];
        }
        return prev;
      });

      if (status === "completed") {
        onTaskCompleted?.();
      }
    },
    [onTaskCompleted, setManualItems]
  );

  // 로컬 업무 삭제
  const deleteLocal = useCallback((id: string) => {
    setManualItems((prev) => prev.filter((i) => i.id !== id));
  }, [setManualItems]);

  return {
    manualItems,
    setManualItems,
    registerManualTask,
    addManualItem,
    setLocalStatus,
    deleteLocal,
    classifyManualItem,
  };
}
