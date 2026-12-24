/**
 * hooks/useDownloadHistory.ts
 * ----------------------------------------------------------------------------
 * Persists completed downloads to localStorage and exposes them to the UI.
 *
 * This is built on `useSyncExternalStore`, which is React's purpose-made
 * primitive for reading an external data source (here: localStorage) during
 * render. It gives three things for free that an effect-based version cannot:
 *
 *   1. NO HYDRATION MISMATCH. `getServerSnapshot` returns a frozen empty array
 *      on the server and for the first client render, then React re-renders
 *      with the real stored value once hydration is finished.
 *   2. NO setState INSIDE AN EFFECT, so there are no cascading renders.
 *   3. CROSS-TAB SYNC. The `storage` event means deleting history in one tab
 *      updates the count badge in every other open tab.
 *
 * The store lives at module scope so every consumer (the Navbar count badge
 * and the drawer itself) reads exactly the same snapshot.
 *
 * Every localStorage access is wrapped in try/catch, because reading or
 * writing it can throw in private-browsing mode, when the quota is full, or
 * when a browser blocks storage entirely.
 * ----------------------------------------------------------------------------
 */

"use client";

import { useCallback, useSyncExternalStore } from "react";
import {
  HISTORY_LIMIT,
  HISTORY_STORAGE_KEY,
  type HistoryEntry,
} from "@/data/mockMedia";

/* ========================================================================== */
/* Module-level store                                                          */
/* ========================================================================== */

/**
 * A single frozen empty array.
 *
 * It MUST be the same object every time: `useSyncExternalStore` compares
 * snapshots by reference, so returning a fresh `[]` would loop forever.
 */
const EMPTY_ENTRIES: HistoryEntry[] = [];

/** The cached snapshot. `null` means "not read from localStorage yet". */
let cache: HistoryEntry[] | null = null;

/** Components currently subscribed to the store. */
const listeners = new Set<() => void>();

/** Tell every subscriber that the snapshot changed. */
function emitChange() {
  listeners.forEach((listener) => listener());
}

/** Reads and validates the stored array. Returns the empty array on any problem. */
function readStoredHistory(): HistoryEntry[] {
  if (typeof window === "undefined") return EMPTY_ENTRIES;

  try {
    const raw = window.localStorage.getItem(HISTORY_STORAGE_KEY);
    if (!raw) return EMPTY_ENTRIES;

    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return EMPTY_ENTRIES;

    // Keep only rows that still match the current shape - this makes an old
    // or hand-edited localStorage value harmless instead of a crash.
    const valid = parsed.filter(
      (item): item is HistoryEntry =>
        !!item &&
        typeof item === "object" &&
        typeof (item as HistoryEntry).id === "string" &&
        typeof (item as HistoryEntry).title === "string" &&
        typeof (item as HistoryEntry).savedAt === "number",
    );

    return valid.length > 0 ? valid : EMPTY_ENTRIES;
  } catch {
    // Storage unavailable or corrupt JSON - start clean rather than crash.
    return EMPTY_ENTRIES;
  }
}

/** Subscribe a component, and keep other browser tabs in sync. */
function subscribe(listener: () => void): () => void {
  listeners.add(listener);

  // Another tab changed the stored history: drop the cache and re-read.
  const onStorage = (event: StorageEvent) => {
    if (event.key === HISTORY_STORAGE_KEY) {
      cache = null;
      emitChange();
    }
  };
  window.addEventListener("storage", onStorage);

  // Cleanup: unsubscribe and remove the cross-tab listener.
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

/**
 * The client snapshot. Reads localStorage once, then serves the cached array
 * by reference until something actually writes.
 */
function getSnapshot(): HistoryEntry[] {
  if (cache === null) cache = readStoredHistory();
  return cache;
}

/** The server (and first-hydration) snapshot: always the same empty array. */
function getServerSnapshot(): HistoryEntry[] {
  return EMPTY_ENTRIES;
}

/** Replace the stored list, persist it, and notify every subscriber. */
function writeEntries(next: HistoryEntry[]) {
  cache = next;
  try {
    window.localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Quota exceeded or storage disabled: the in-memory list still works,
    // so the user simply loses persistence this session.
  }
  emitChange();
}

/* ========================================================================== */
/* The hook                                                                    */
/* ========================================================================== */

export function useDownloadHistory() {
  const entries = useSyncExternalStore(
    subscribe,
    getSnapshot,
    getServerSnapshot,
  );

  /**
   * Record a finished download. `id` and `savedAt` are generated here so
   * callers only have to describe *what* was downloaded.
   */
  const addEntry = useCallback(
    (entry: Omit<HistoryEntry, "id" | "savedAt">) => {
      const next: HistoryEntry = {
        ...entry,
        id: `${Date.now().toString(36)}-${Math.random()
          .toString(36)
          .slice(2, 8)}`,
        savedAt: Date.now(),
      };
      // Newest first, trimmed to the limit.
      writeEntries([next, ...getSnapshot()].slice(0, HISTORY_LIMIT));
    },
    [],
  );

  /** Remove a single row. */
  const removeEntry = useCallback((id: string) => {
    writeEntries(getSnapshot().filter((entry) => entry.id !== id));
  }, []);

  /** Wipe the whole list, and the stored copy with it. */
  const clearAll = useCallback(() => writeEntries(EMPTY_ENTRIES), []);

  return { entries, addEntry, removeEntry, clearAll };
}
