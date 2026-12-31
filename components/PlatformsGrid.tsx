/**
 * components/PlatformsGrid.tsx
 * ----------------------------------------------------------------------------
 * A showcase grid of the featured platforms, plus an "any web link" card.
 *
 * Layout: 1 column on mobile, 2 on tablet, 3 on desktop.
 * Each card lists the platform's capability chips (MP4, MP3, No Watermark,
 * Carousel ZIP, ...) and is itself a button - clicking it loads that
 * platform's sample link and runs the preview immediately.
 *
 * All of the content is driven by SUPPORTED_PLATFORMS in data/mockMedia.ts,
 * so adding another platform needs no change in this file.
 * ----------------------------------------------------------------------------
 */

"use client";

import { ArrowUpRight } from "lucide-react";
import PlatformIcon from "@/components/PlatformIcon";
import {
  SUPPORTED_PLATFORMS,
  type MediaKind,
  type PlatformInfo,
} from "@/data/mockMedia";

interface PlatformsGridProps {
  /** Ask the page to resolve this platform's sample link. */
  onSelect: (url: string, forceKind?: MediaKind) => void;
  /** True while a fetch is in flight - the cards disable themselves. */
  isLoading: boolean;
}

export default function PlatformsGrid({
  onSelect,
  isLoading,
}: PlatformsGridProps) {
  /** Load a platform's sample link and preview it. */
  const handleSelect = (platform: PlatformInfo) => {
    if (isLoading) return;
    onSelect(platform.sampleUrl, platform.demoKind);
  };

  return (
    <section
      id="platforms"
      className="mx-auto w-full max-w-6xl scroll-mt-28 px-4 py-16 sm:px-6 sm:py-20"
    >
      {/* ---------------- Section heading ---------------- */}
      <div className="mx-auto max-w-2xl text-center">
        <span className="glass inline-flex items-center gap-2 px-3 py-1.5 text-[11px] font-semibold uppercase tracking-[0.18em] text-slate-300">
          Supported platforms
        </span>
        <h2 className="mt-5 text-2xl font-semibold tracking-tight text-white sm:text-3xl md:text-4xl">
          Any public link, <span className="text-prism">one paste box</span>
        </h2>
        <p className="mt-3 text-sm leading-relaxed text-slate-400 sm:text-base">
          Tap a card to load a sample preview, or paste a link from any other
          public site and the video or photo is detected for you.
        </p>
      </div>

      {/* ---------------- The grid: 1 / 2 / 3 columns ---------------- */}
      <div className="mt-10 grid gap-4 sm:mt-12 sm:grid-cols-2 sm:gap-5 lg:grid-cols-3">
        {SUPPORTED_PLATFORMS.map((platform) => (
          <button
            key={platform.id}
            type="button"
            onClick={() => handleSelect(platform)}
            disabled={isLoading}
            aria-label={`Preview a sample ${platform.name} link`}
            className="glass-interactive group flex min-w-0 flex-col p-5 text-left disabled:opacity-60 sm:p-6"
          >
            {/* ---- Brand icon + arrow ---- */}
            <div className="flex items-start justify-between gap-3">
              <span
                className={`grid h-11 w-11 shrink-0 place-items-center rounded-2xl border border-white/15 bg-gradient-to-br ${platform.accent}`}
              >
                <PlatformIcon id={platform.id} className="h-5.5 w-5.5 text-white" />
              </span>
              <ArrowUpRight className="h-4 w-4 shrink-0 text-slate-500 transition-colors duration-300 group-hover:text-cyan-300" />
            </div>

            {/* ---- Name + blurb ---- */}
            <h3 className="mt-4 text-base font-semibold text-white sm:text-lg">
              {platform.name}
            </h3>
            <p className="mt-1.5 text-sm leading-relaxed text-slate-400">
              {platform.blurb}
            </p>

            {/* ---- Capability chips ---- */}
            <div className="mt-4 flex flex-wrap gap-1.5">
              {platform.formatChips.map((chip) => (
                <span
                  key={chip}
                  className="rounded-md border border-white/12 bg-white/6 px-2 py-1 text-[10px] font-medium text-slate-300"
                >
                  {chip}
                </span>
              ))}
            </div>
          </button>
        ))}

        <a href="#downloader" className="glass-interactive group min-w-0 p-5 sm:p-6">
          <div className="flex items-start justify-between gap-3">
            <span className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl border border-white/15 bg-gradient-to-br from-teal-400/80 to-indigo-500/80">
              <PlatformIcon id="web" className="h-5.5 w-5.5 text-white" />
            </span>
            <ArrowUpRight className="h-4 w-4 shrink-0 text-slate-500 transition-colors duration-300 group-hover:text-cyan-300" />
          </div>
          <h3 className="mt-4 text-base font-semibold text-white sm:text-lg">
            Any web link
          </h3>
          <p className="mt-1.5 text-sm leading-relaxed text-slate-400">
            TED, Twitch, news sites, blogs, or a direct .mp4 or .jpg address.
          </p>
          <div className="mt-4 flex flex-wrap gap-1.5">
            {["MP4", "MP3", "JPG", "ZIP"].map((chip) => (
              <span
                key={chip}
                className="rounded-md border border-white/12 bg-white/6 px-2 py-1 text-[10px] font-medium text-slate-300"
              >
                {chip}
              </span>
            ))}
          </div>
        </a>
      </div>
    </section>
  );
}
