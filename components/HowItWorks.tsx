/**
 * components/HowItWorks.tsx
 * ----------------------------------------------------------------------------
 * The three-step "How It Works" section: a responsive row of glass cards
 * (stacked on mobile, 3 across from tablet up).
 *
 * It is a static server component - no state, no client JavaScript.
 * ----------------------------------------------------------------------------
 */

import { ClipboardPaste, Download, Sparkles } from "lucide-react";

/** The three steps, defined as data so the markup stays tiny. */
const STEPS = [
  {
    icon: ClipboardPaste,
    step: "01",
    title: "Paste your link",
    description:
      "Copy any post, reel, short or pin URL and drop it into the bar above. PrismFetch recognises the platform the moment you paste.",
  },
  {
    icon: Sparkles,
    step: "02",
    title: "Preview the media",
    description:
      "We resolve the link and show you exactly what you are about to save - thumbnail, creator, duration or the full photo carousel.",
  },
  {
    icon: Download,
    step: "03",
    title: "Pick a quality & grab it",
    description:
      "Choose 1080p, 720p, 480p or MP3 audio for videos, or download photos one by one or all at once as a ZIP.",
  },
];

export default function HowItWorks() {
  return (
    <section
      id="how-it-works"
      className="mx-auto w-full max-w-6xl scroll-mt-24 px-4 py-16 sm:px-6 sm:py-20"
    >
      <div className="mx-auto max-w-2xl text-center">
        <span className="glass inline-flex items-center gap-2 px-3 py-1.5 text-[11px] font-semibold uppercase tracking-[0.18em] text-slate-300">
          How it works
        </span>
        <h2 className="mt-5 text-2xl font-semibold tracking-tight text-white sm:text-3xl md:text-4xl">
          Three steps, <span className="text-prism">no sign-up</span>
        </h2>
        <p className="mt-3 text-sm leading-relaxed text-slate-400 sm:text-base">
          PrismFetch keeps the flow short on purpose: paste, preview, download.
        </p>
      </div>

      <div className="mt-10 grid gap-4 sm:mt-12 sm:gap-5 md:grid-cols-3">
        {STEPS.map(({ icon: Icon, step, title, description }) => (
          <div key={step} className="glass-interactive min-w-0 p-6">
            <div className="flex items-center justify-between gap-3">
              <span
                className="grid h-11 w-11 place-items-center rounded-2xl border border-white/15"
                style={{
                  backgroundImage:
                    "linear-gradient(135deg, rgba(34,211,238,0.18), rgba(168,85,247,0.18))",
                }}
              >
                <Icon
                  className="h-5 w-5"
                  style={{ color: "var(--color-prism-cyan)" }}
                />
              </span>
              <span className="font-mono text-2xl font-semibold text-white/15">
                {step}
              </span>
            </div>

            <h3 className="mt-5 text-base font-semibold text-white sm:text-lg">
              {title}
            </h3>
            <p className="mt-2 text-sm leading-relaxed text-slate-400">
              {description}
            </p>
          </div>
        ))}
      </div>
    </section>
  );
}
