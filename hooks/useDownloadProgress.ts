/**
 * hooks/useDownloadProgress.ts
 * ----------------------------------------------------------------------------
 * One small, reusable hook that powers EVERY simulated download in PrismFetch:
 * the 4 video format buttons, each photo's "Download JPG" button, and the
 * "Download All (ZIP)" button.
 *
 * Why a hook instead of per-component state?
 *   - Several downloads can run at the same time, each with its own bar.
 *   - Timers MUST be cleared when the component unmounts (e.g. the user fetches
 *     a new link while a bar is still filling), otherwise React would try to
 *     set state on an unmounted component.
 *
 * The hook stores one entry per "job key" (the format id / photo id / "zip").
 * ----------------------------------------------------------------------------
 */

"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/** Lifecycle of a single simulated download. */
export type DownloadPhase = "idle" | "preparing" | "downloading" | "done";

/**
 * Whether a job is a demo simulation or a real file coming from the backend.
 * ProgressBar reads this to label the finished state honestly: a simulated
 * run must never claim a file was saved.
 */
export type DownloadMode = "demo" | "live";

/** State of one download job, keyed by its id. */
export interface DownloadJob {
  phase: DownloadPhase;
  /** 0 - 100 */
  progress: number;
  mode: DownloadMode;
}

/** Default state used for any key that has never been started. */
const IDLE_JOB: DownloadJob = { phase: "idle", progress: 0, mode: "demo" };

export function useDownloadProgress() {
  const [jobs, setJobs] = useState<Record<string, DownloadJob>>({});

  /**
   * Every timer id this hook created is tracked here so that a single
   * cleanup on unmount can clear all of them. `useRef` keeps the list stable
   * across re-renders without causing extra renders itself.
   */
  const timers = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());
  /** Guards against setting state after unmount. */
  const mounted = useRef(true);

  /**
   * Keys that are currently running. Kept in a ref (not in state) so that
   * startDownload never has to depend on `jobs`, which changes on every tick.
   */
  const activeKeys = useRef<Set<string>>(new Set());

  /** Small helper: a setTimeout that registers itself for cleanup. */
  const safeTimeout = useCallback((fn: () => void, ms: number) => {
    const id = setTimeout(() => {
      timers.current.delete(id);
      if (mounted.current) fn();
    }, ms);
    timers.current.add(id);
    return id;
  }, []);

  /** Clear EVERY pending timer - used on unmount and by reset(). */
  const clearAllTimers = useCallback(() => {
    timers.current.forEach((id) => clearTimeout(id));
    timers.current.clear();
  }, []);

  /* Cleanup on unmount: no leaked intervals, no state updates after teardown. */
  useEffect(() => {
    mounted.current = true;
    // Copy the ref contents into locals so the cleanup closes over a stable
    // reference (this is what react-hooks/exhaustive-deps asks for).
    const pendingTimers = timers.current;
    const runningKeys = activeKeys.current;

    return () => {
      mounted.current = false;
      pendingTimers.forEach((id) => clearTimeout(id));
      pendingTimers.clear();
      runningKeys.clear();
    };
  }, []);

  /** Read one job's state (never undefined). */
  const getJob = useCallback(
    (key: string): DownloadJob => jobs[key] ?? IDLE_JOB,
    [jobs],
  );

  /**
   * Starts a realistic-feeling simulated download for `key`.
   *
   * Timeline: "Preparing your download..." (short pause)
   *           -> 0% to 100% in uneven steps (feels like a real network)
   *           -> "Download complete (demo)"
   *
   * Re-clicking a finished button simply restarts it.
   * @param onComplete optional callback, e.g. to raise a toast.
   */
  const startDownload = useCallback(
    (key: string, onComplete?: () => void) => {
      // Ignore clicks while this exact job is already running.
      if (activeKeys.current.has(key)) return;
      activeKeys.current.add(key);

      setJobs((prev) => ({
        ...prev,
        [key]: { phase: "preparing", progress: 0, mode: "demo" },
      }));

      // Phase 1: a short "preparing" pause before bytes start moving.
      safeTimeout(() => {
        setJobs((prev) => ({
          ...prev,
          [key]: { phase: "downloading", progress: 0, mode: "demo" },
        }));

        // Phase 2: walk from 0 to 100 with uneven, slightly random steps.
        let value = 0;
        const tick = () => {
          // Bigger jumps early, smaller near the end - mimics a real transfer.
          const step = value < 70 ? 4 + Math.random() * 9 : 1 + Math.random() * 4;
          value = Math.min(100, value + step);

          setJobs((prev) => ({
            ...prev,
            [key]: {
              phase: value >= 100 ? "done" : "downloading",
              progress: Math.round(value),
              mode: "demo",
            },
          }));

          if (value < 100) {
            safeTimeout(tick, 110 + Math.random() * 120);
          } else {
            // Finished: free the key so the button can be clicked again.
            activeKeys.current.delete(key);
            if (onComplete) onComplete();
          }
        };

        safeTimeout(tick, 120);
      }, 520);
    },
    [safeTimeout],
  );

  /**
   * Hand a REAL download to the browser (Live API mode).
   *
   * No percentage is invented here. The bytes are streamed by the browser's
   * own downloader, which already shows progress in its downloads tray, and
   * this code has no way to observe that transfer - so the bar reports
   * "preparing", then "started", and stops claiming anything further.
   *
   * Why an anchor click rather than fetch() + Blob:
   *   a 200 MB video fetched into a Blob would sit entirely in memory before
   *   the user could save it. An anchor streams straight to disk, keeps the
   *   browser's native progress and resume behaviour, and uses the filename
   *   from the server's Content-Disposition header.
   *
   * The trade-off, stated plainly: because the browser owns the request, a
   * server-side failure surfaces in the browser's download UI rather than as
   * an in-app toast.
   */
  const startLiveDownload = useCallback(
    (key: string, href: string, onStarted?: () => void) => {
      if (activeKeys.current.has(key)) return;
      activeKeys.current.add(key);

      setJobs((prev) => ({
        ...prev,
        [key]: { phase: "preparing", progress: 0, mode: "live" },
      }));

      // A short beat before the click, so the "preparing" state is visible
      // instead of flashing past.
      safeTimeout(() => {
        const anchor = document.createElement("a");
        anchor.href = href;
        // download="" asks for a save rather than a navigation; the server's
        // Content-Disposition supplies the actual name. It is advisory
        // cross-origin, which is why the backend sets the header too.
        anchor.download = "";
        anchor.rel = "noopener";
        anchor.style.display = "none";

        document.body.appendChild(anchor);
        anchor.click();
        document.body.removeChild(anchor);

        setJobs((prev) => ({
          ...prev,
          [key]: { phase: "done", progress: 100, mode: "live" },
        }));

        activeKeys.current.delete(key);
        if (onStarted) onStarted();
      }, 420);
    },
    [safeTimeout],
  );

  /** Clears all jobs and timers - called when a brand-new link is fetched. */
  const resetAll = useCallback(() => {
    clearAllTimers();
    activeKeys.current.clear();
    setJobs({});
  }, [clearAllTimers]);

  return { jobs, getJob, startDownload, startLiveDownload, resetAll };
}
