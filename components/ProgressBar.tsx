/**
 * components/ProgressBar.tsx
 * ----------------------------------------------------------------------------
 * The shimmer progress bar shown under every download button.
 *
 * It is a pure presentational component: it renders whatever phase/progress
 * it is given by the useDownloadProgress hook, and nothing else.
 *
 * Status text depends on job.mode, so a simulated run never claims that a
 * real file was saved:
 *   demo: preparing -> "Preparing your download..."
 *         downloading -> "Downloading <label>..." with a percentage
 *         done -> "Download complete (demo)"
 *   live: preparing -> "Asking the backend for this file..."
 *         done -> "Download started in your browser"
 *         (no invented percentage - the browser owns the transfer)
 * ----------------------------------------------------------------------------
 */

"use client";

import { CheckCircle2, Loader2 } from "lucide-react";
import type { DownloadJob } from "@/hooks/useDownloadProgress";

interface ProgressBarProps {
  job: DownloadJob;
  /** Accessible name, e.g. "1080p MP4". */
  label: string;
}

export default function ProgressBar({ job, label }: ProgressBarProps) {
  // Nothing to show until the user actually starts a download.
  if (job.phase === "idle") return null;

  const isActive = job.phase === "preparing" || job.phase === "downloading";
  const isDone = job.phase === "done";
  const isLive = job.mode === "live";

  return (
    <div className="mt-2.5 w-full" aria-live="polite">
      {/* ---- Status row ---- */}
      <div className="mb-1.5 flex items-center justify-between gap-2 text-[11px] sm:text-xs">
        <span
          className={`flex min-w-0 items-center gap-1.5 ${
            isDone ? "text-emerald-300" : "text-slate-300"
          }`}
        >
          {isDone ? (
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
          ) : (
            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
          )}
          <span className="truncate">
            {job.phase === "preparing" &&
              (isLive
                ? "Asking the backend for this file..."
                : "Preparing your download...")}
            {job.phase === "downloading" && `Downloading ${label}...`}
            {isDone &&
              (isLive
                ? "Download started in your browser"
                : "Download complete (demo)")}
          </span>
        </span>

        {/* A percentage is only shown when it means something. In live mode
            the browser owns the transfer, so there is no honest number. */}
        {!isDone && !isLive && (
          <span className="shrink-0 font-mono text-slate-400">
            {job.progress}%
          </span>
        )}
      </div>

      {/* ---- Track + fill ---- */}
      <div
        className="h-1.5 w-full overflow-hidden rounded-full bg-white/10"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={job.progress}
        aria-label={`${label} download progress`}
      >
        <div
          className={`h-full rounded-full transition-[width] duration-200 ease-out ${
            isActive ? "shimmer" : ""
          }`}
          style={{
            // Live "preparing" shows a full shimmering track (indeterminate),
            // because a 4% sliver would imply a measured 4% of the file.
            width: isLive && !isDone ? "100%" : `${job.phase === "preparing" ? 4 : job.progress}%`,
            backgroundImage: isDone
              ? "linear-gradient(90deg, #34d399, #10b981)"
              : "linear-gradient(90deg, var(--color-prism-cyan), var(--color-prism-indigo), var(--color-prism-purple))",
          }}
        />
      </div>
    </div>
  );
}
