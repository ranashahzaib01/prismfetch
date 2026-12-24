/**
 * components/MediaModal.tsx
 * ----------------------------------------------------------------------------
 * The shared zoom / lightbox modal.
 *
 * Used twice:
 *   - by the video card, for the "play preview" zoom
 *   - by the carousel grid, for per-photo lightbox zoom
 *
 * Behaviour:
 *   - Closes on backdrop click, on the X button, and on the Escape key
 *   - Locks body scroll while open, and ALWAYS restores it on close/unmount
 *   - Renders nothing at all when closed, so there is no stray DOM
 * ----------------------------------------------------------------------------
 */

"use client";

import { useEffect } from "react";
import { X } from "lucide-react";

interface MediaModalProps {
  open: boolean;
  onClose: () => void;
  title: string;
  /** Optional small line under the title, e.g. "Photo 2 of 4". */
  subtitle?: string;
  children: React.ReactNode;
}

export default function MediaModal({
  open,
  onClose,
  title,
  subtitle,
  children,
}: MediaModalProps) {
  /**
   * Escape-to-close + scroll lock.
   * The cleanup function removes the listener and restores the original
   * overflow value, so reopening/unmounting can never leave the page stuck.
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
      className="fixed inset-0 z-[100] flex items-center justify-center p-3 sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-label={title}
    >
      {/* ---- Backdrop: clicking it closes the modal ---- */}
      <button
        type="button"
        aria-label="Close preview"
        onClick={onClose}
        className="absolute inset-0 cursor-zoom-out bg-[#02040c]/80 backdrop-blur-md"
      />

      {/* ---- Panel ---- */}
      <div className="glass-strong reveal relative z-10 flex max-h-[90dvh] w-full max-w-4xl flex-col overflow-hidden">
        <div className="flex items-start justify-between gap-3 border-b border-white/10 px-4 py-3 sm:px-5">
          <div className="min-w-0">
            <h3 className="truncate text-sm font-semibold text-white sm:text-base">
              {title}
            </h3>
            {subtitle && (
              <p className="mt-0.5 text-xs text-slate-400">{subtitle}</p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close preview"
            className="glass-interactive grid h-9 w-9 shrink-0 place-items-center"
          >
            <X className="h-4 w-4 text-slate-200" />
          </button>
        </div>

        <div className="thin-scroll min-h-0 flex-1 overflow-auto p-3 sm:p-5">
          {children}
        </div>
      </div>
    </div>
  );
}
