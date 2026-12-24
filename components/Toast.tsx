/**
 * components/Toast.tsx
 * ----------------------------------------------------------------------------
 * The toast notification stack (bottom-right on desktop, bottom-centre on
 * mobile).
 *
 * This component is purely presentational - app/page.tsx owns the list of
 * toasts and the auto-dismiss timers, so there is a single source of truth.
 * ----------------------------------------------------------------------------
 */

"use client";

import { AlertTriangle, CheckCircle2, Info, X } from "lucide-react";

/** Visual tone of a toast. */
export type ToastTone = "info" | "success" | "error";

/** One toast message. */
export interface ToastMessage {
  id: number;
  message: string;
  tone: ToastTone;
}

interface ToastStackProps {
  toasts: ToastMessage[];
  onDismiss: (id: number) => void;
}

/** Icon + accent colour per tone. */
const TONE_STYLES: Record<ToastTone, { icon: React.ElementType; color: string }> = {
  info: { icon: Info, color: "text-cyan-300" },
  success: { icon: CheckCircle2, color: "text-emerald-300" },
  error: { icon: AlertTriangle, color: "text-rose-300" },
};

export default function ToastStack({ toasts, onDismiss }: ToastStackProps) {
  if (toasts.length === 0) return null;

  return (
    <div
      className="pointer-events-none fixed inset-x-0 bottom-0 z-[120] flex flex-col items-center gap-2 p-4 sm:inset-x-auto sm:right-0 sm:items-end sm:p-6"
      role="status"
      aria-live="polite"
    >
      {toasts.map((toast) => {
        const { icon: Icon, color } = TONE_STYLES[toast.tone];

        return (
          <div
            key={toast.id}
            className="glass-strong reveal pointer-events-auto flex w-full max-w-sm items-start gap-3 px-4 py-3"
          >
            <Icon className={`mt-0.5 h-4.5 w-4.5 shrink-0 ${color}`} />
            <p className="min-w-0 flex-1 text-sm leading-snug text-slate-100">
              {toast.message}
            </p>
            <button
              type="button"
              onClick={() => onDismiss(toast.id)}
              aria-label="Dismiss notification"
              className="grid h-6 w-6 shrink-0 place-items-center rounded-full text-slate-400 transition-colors hover:bg-white/10 hover:text-white"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
