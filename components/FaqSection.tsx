/**
 * components/FaqSection.tsx
 * ----------------------------------------------------------------------------
 * Frosted-glass FAQ accordion shown just above the Footer.
 *
 * Only one panel is open at a time. The open/close animation uses the
 * grid-template-rows 0fr -> 1fr technique (see .accordion-panel in
 * globals.css), which is the one reliable way to transition to an element's
 * natural height in pure CSS - no measuring, no JavaScript height maths.
 *
 * Accessibility: each question is a real <button> carrying aria-expanded and
 * aria-controls, and the answer panel is linked back with aria-labelledby.
 * ----------------------------------------------------------------------------
 */

"use client";

import { useState } from "react";
import { ChevronDown, HelpCircle } from "lucide-react";

/** The five questions. Defined as data so the markup stays tiny. */
const FAQ_ITEMS = [
  {
    id: "privacy",
    question: "Is my data or download history private?",
    answer:
      "Yes. PrismFetch has no accounts and no analytics. Your download history is written to your own browser's localStorage and never leaves the device - clearing it in the History drawer deletes it for good. Pasted links are only held in memory for the current page view.",
  },
  {
    id: "formats",
    question: "Which formats and qualities are supported?",
    answer:
      "Videos resolve to 1080p, 720p and 480p MP4, plus an audio-only MP3 track you can pull at 320, 192 or 128 kbps. Photo posts come as individual JPGs or a single ZIP archive, and every video preview also offers its cover thumbnail as a JPG.",
  },
  {
    id: "mobile",
    question: "Does it work on a phone or tablet?",
    answer:
      "It does. The whole interface is built mobile-first with no horizontal scrolling at any width - the photo grid collapses from four columns to two to one, the URL bar stacks its controls, and the navigation folds into a frosted sheet. Press and hold a saved image to keep it in your camera roll.",
  },
  {
    id: "watermark",
    question: "Can I save reels without the watermark?",
    answer:
      "That depends on the platform. TikTok exposes a clean source stream, which is why its card is tagged \"No Watermark\". Instagram and Facebook serve the watermark baked into the video itself, so it cannot be removed after the fact - only re-encoded, which loses quality.",
  },
  {
    id: "backend",
    question: "How do I connect a real backend to this?",
    answer:
      "Everything the UI understands is described by the MediaItem type in data/mockMedia.ts. Point a FastAPI service running yt-dlp at that shape, then swap the single resolveMockResponse() call inside handleFetch in app/page.tsx for a fetch to your API. No component changes at all - README.md has the full Python example.",
  },
];

export default function FaqSection() {
  /** The id of the open panel, or null when every panel is collapsed. */
  const [openId, setOpenId] = useState<string | null>(FAQ_ITEMS[0].id);

  /** Clicking the open question collapses it; clicking another switches. */
  const toggle = (id: string) =>
    setOpenId((current) => (current === id ? null : id));

  return (
    <section
      id="faq"
      className="mx-auto w-full max-w-3xl scroll-mt-28 px-4 py-16 sm:px-6 sm:py-20"
    >
      {/* ---------------- Section heading ---------------- */}
      <div className="mx-auto max-w-2xl text-center">
        <span className="glass inline-flex items-center gap-2 px-3 py-1.5 text-[11px] font-semibold uppercase tracking-[0.18em] text-slate-300">
          <HelpCircle className="h-3.5 w-3.5" />
          FAQ
        </span>
        <h2 className="mt-5 text-2xl font-semibold tracking-tight text-white sm:text-3xl md:text-4xl">
          Questions, <span className="text-prism">answered</span>
        </h2>
      </div>

      {/* ---------------- Accordion ---------------- */}
      <div className="mt-10 space-y-3 sm:mt-12">
        {FAQ_ITEMS.map((item) => {
          const isOpen = openId === item.id;

          return (
            <div key={item.id} className="glass overflow-hidden">
              <h3>
                <button
                  type="button"
                  onClick={() => toggle(item.id)}
                  aria-expanded={isOpen}
                  aria-controls={`faq-panel-${item.id}`}
                  id={`faq-button-${item.id}`}
                  className="flex w-full items-center justify-between gap-4 px-5 py-4 text-left transition-colors duration-200 hover:bg-white/5"
                >
                  <span className="min-w-0 text-sm font-medium text-white sm:text-base">
                    {item.question}
                  </span>
                  <ChevronDown
                    className={`h-4 w-4 shrink-0 text-slate-400 transition-transform duration-300 ${
                      isOpen ? "rotate-180" : ""
                    }`}
                    style={isOpen ? { color: "var(--color-prism-cyan)" } : undefined}
                  />
                </button>
              </h3>

              {/* The panel animates its height via grid-template-rows. */}
              <div
                id={`faq-panel-${item.id}`}
                role="region"
                aria-labelledby={`faq-button-${item.id}`}
                data-open={isOpen}
                className="accordion-panel"
              >
                <div>
                  <p className="px-5 pb-5 text-sm leading-relaxed text-slate-400">
                    {item.answer}
                  </p>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
