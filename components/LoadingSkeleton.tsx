/**
 * components/LoadingSkeleton.tsx
 * ----------------------------------------------------------------------------
 * The glass placeholder shown while a URL is being resolved.
 *
 * It mirrors the shape of the real video preview card (poster block, title
 * lines, stat chips, download rows) so the page does not jump when the real
 * content replaces it.
 * ----------------------------------------------------------------------------
 */

import { Loader2 } from "lucide-react";

/** A single shimmering grey block. */
function Bar({ className = "" }: { className?: string }) {
  return (
    <span
      className={`animate-pulse-soft block rounded-lg bg-white/8 ${className}`}
    />
  );
}

export default function LoadingSkeleton() {
  return (
    <section className="mx-auto w-full max-w-4xl px-4 sm:px-6" aria-busy="true">
      <div className="glass-strong reveal overflow-hidden p-4 sm:p-6">
        {/* ---- Status line ---- */}
        <p className="mb-5 flex items-center gap-2 text-sm text-slate-300">
          <Loader2 className="h-4 w-4 animate-spin text-cyan-300" />
          Resolving your link...
        </p>

        {/* ---- Poster + meta skeleton ---- */}
        <div className="grid gap-5 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)] lg:gap-7">
          <Bar className="aspect-video w-full rounded-2xl" />

          <div className="min-w-0 space-y-3">
            <Bar className="h-6 w-28 rounded-full" />
            <Bar className="h-5 w-full" />
            <Bar className="h-5 w-4/5" />
            <Bar className="h-4 w-1/2" />
            <div className="flex flex-wrap gap-2 pt-1">
              <Bar className="h-4 w-20" />
              <Bar className="h-4 w-24" />
              <Bar className="h-4 w-16" />
            </div>
          </div>
        </div>

        <div className="glass-rule my-6" />

        {/* ---- Download rows skeleton ---- */}
        <div className="grid gap-3 sm:grid-cols-2">
          {[0, 1, 2, 3].map((index) => (
            <div key={index} className="glass flex items-center gap-3 p-3.5">
              <Bar className="h-9 w-9 shrink-0 rounded-xl" />
              <div className="min-w-0 flex-1 space-y-2">
                <Bar className="h-3.5 w-24" />
                <Bar className="h-3 w-16" />
              </div>
              <Bar className="h-8 w-16 shrink-0 rounded-lg" />
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
