/**
 * components/HistoryDrawer.tsx
 * ----------------------------------------------------------------------------
 * The "Recent Downloads" slide-over drawer, opened from the Navbar.
 *
 * Each row shows the thumbnail, title, platform badge, the exact format and
 * size that was downloaded, and a relative timestamp. Per row the user can
 * Re-preview (re-runs the original link through the downloader) or Delete.
 * A Clear All action empties the whole list.
 *
 * Behaviour:
 *   - Closes on backdrop click, the X button, and the Escape key
 *   - Locks body scroll while open and ALWAYS restores it on close/unmount
 *   - Renders nothing when closed, so there is no hidden DOM or stray focus
 *
 * It is a controlled component: app/page.tsx owns the open state and the
 * entries (via useDownloadHistory), so there is one source of truth.
 * ----------------------------------------------------------------------------
 */

"use client";

import { useEffect } from "react";
import {
  Clock,
  Film,
  History,
  Image as ImageIcon,
  RotateCcw,
  Trash2,
  X,
} from "lucide-react";
import {
  formatRelativeTime,
  type HistoryEntry,
} from "@/data/mockMedia";

interface HistoryDrawerProps {
  open: boolean;
  onClose: () => void;
  entries: HistoryEntry[];
  /** Load this entry's original link back into the downloader. */
  onRePreview: (entry: HistoryEntry) => void;
  /** Delete one row. */
  onRemove: (id: string) => void;
  /** Delete every row. */
  onClearAll: () => void;
}

export default function HistoryDrawer({
  open,
  onClose,
  entries,
  onRePreview,
  onRemove,
  onClearAll,
}: HistoryDrawerProps) {
  /**
   * Escape-to-close + body scroll lock.
   * The cleanup removes the listener and restores the original overflow value,
   * so closing (or unmounting mid-animation) can never leave the page stuck.
   */
  useEffect(() => {
    if (!open) return;

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };

    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", onKeyDown);

    return () => {
      window.removeEventListener("keydown", onKeyDown);
      document.body.style.overflow = previousOverflow;
    };
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-[110] flex justify-end"
      role="dialog"
      aria-modal="true"
      aria-label="Recent downloads"
    >
      {/* ---- Backdrop ---- */}
      <button
        type="button"
        aria-label="Close history"
        onClick={onClose}
        className="animate-fade-in absolute inset-0 bg-[#02040c]/75 backdrop-blur-md"
      />

      {/* ---- Panel ---- */}
      <aside className="glass-strong animate-slide-in relative z-10 flex h-dvh w-full max-w-md flex-col rounded-none border-y-0 border-r-0 sm:max-w-sm md:max-w-md">
        {/* ---- Header ---- */}
        <div className="flex items-center justify-between gap-3 border-b border-white/10 px-4 py-4 sm:px-5">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl border border-white/12 bg-white/6">
              <History
                className="h-4 w-4"
                style={{ color: "var(--color-prism-cyan)" }}
              />
            </span>
            <div className="min-w-0">
              <h2 className="truncate text-sm font-semibold text-white sm:text-base">
                Recent Downloads
              </h2>
              <p className="text-[11px] text-slate-400">
                {entries.length === 0
                  ? "Nothing saved yet"
                  : `${entries.length} saved on this device`}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close history"
            className="glass-interactive grid h-9 w-9 shrink-0 place-items-center"
          >
            <X className="h-4 w-4 text-slate-200" />
          </button>
        </div>

        {/* ---- Scrollable list ---- */}
        <div className="thin-scroll min-h-0 flex-1 overflow-y-auto p-3 sm:p-4">
          {entries.length === 0 ? (
            /* ---- Empty state ---- */
            <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
              <span className="grid h-14 w-14 place-items-center rounded-2xl border border-white/10 bg-white/5">
                <Clock className="h-6 w-6 text-slate-500" />
              </span>
              <p className="text-sm font-medium text-slate-300">
                No downloads yet
              </p>
              <p className="text-xs leading-relaxed text-slate-500">
                Finish a download and it will appear here, stored locally in
                your browser. Nothing is ever uploaded.
              </p>
            </div>
          ) : (
            <ul className="space-y-3">
              {entries.map((entry) => (
                <li key={entry.id} className="glass min-w-0 p-3">
                  <div className="flex min-w-0 gap-3">
                    {/* ---- Thumbnail ---- */}
                    {/* eslint-disable-next-line @next/next/no-img-element -- inline SVG data-URI poster, nothing for next/image to optimise */}
                    <img
                      src={entry.thumbnail}
                      alt=""
                      className="h-16 w-16 shrink-0 rounded-xl border border-white/12 object-cover"
                    />

                    {/* ---- Meta ---- */}
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={`inline-flex items-center gap-1 rounded-full border border-white/15 bg-gradient-to-r px-2 py-0.5 text-[10px] font-semibold text-white ${entry.platformAccent}`}
                        >
                          {entry.mediaType === "video" ? (
                            <Film className="h-2.5 w-2.5" />
                          ) : (
                            <ImageIcon className="h-2.5 w-2.5" />
                          )}
                          {entry.platformName}
                        </span>
                        <span className="text-[10px] text-slate-500">
                          {formatRelativeTime(entry.savedAt)}
                        </span>
                      </div>

                      <p className="mt-1.5 line-clamp-2 text-xs font-medium leading-snug text-white">
                        {entry.title}
                      </p>

                      <p className="mt-1 text-[11px] text-slate-400">
                        {entry.formatLabel}
                        {entry.sizeLabel ? ` · ${entry.sizeLabel}` : ""}
                      </p>
                    </div>
                  </div>

                  {/* ---- Row actions ---- */}
                  <div className="mt-3 flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => onRePreview(entry)}
                      className="glass-interactive flex flex-1 items-center justify-center gap-1.5 px-3 py-2 text-[11px] font-medium text-slate-100"
                    >
                      <RotateCcw className="h-3.5 w-3.5 text-cyan-300" />
                      Re-preview
                    </button>
                    <button
                      type="button"
                      onClick={() => onRemove(entry.id)}
                      aria-label={`Delete ${entry.title} from history`}
                      className="glass-interactive grid h-9 w-9 shrink-0 place-items-center"
                    >
                      <Trash2 className="h-3.5 w-3.5 text-rose-300" />
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>

        {/* ---- Footer: Clear All ---- */}
        {entries.length > 0 && (
          <div className="border-t border-white/10 p-3 sm:p-4">
            <button
              type="button"
              onClick={onClearAll}
              className="glass-interactive flex w-full items-center justify-center gap-2 px-4 py-3 text-sm font-medium text-rose-200"
            >
              <Trash2 className="h-4 w-4" />
              Clear All ({entries.length})
            </button>
          </div>
        )}
      </aside>
    </div>
  );
}
