/**
 * components/Navbar.tsx
 * ----------------------------------------------------------------------------
 * Sticky navigation bar that turns into a FLOATING FROSTED PILL once the page
 * is scrolled - the same glass language as the Footer card, not a dark slab.
 *
 * Contains:
 *   - The PrismFetch logo (gradient prism mark + wordmark), scrolls to top
 *   - Smooth anchor links to #downloader, #platforms, #how-it-works, #faq
 *   - A History button with a live count badge, which opens HistoryDrawer
 *   - A glass "theme indicator" button that cycles the accent hue of the app
 *   - A compact mobile menu so nothing overflows on small screens
 *
 * The accent switch works by writing CSS variables on <html>, so every element
 * using --color-prism-* updates at once with no re-render of the page tree.
 * ----------------------------------------------------------------------------
 */

"use client";

import { useEffect, useState } from "react";
import { Download, History, Menu, Palette, X } from "lucide-react";

/** The three accent presets the theme indicator cycles through. */
const ACCENTS = [
  { id: "prism", label: "Prism", cyan: "#22d3ee", indigo: "#6366f1", purple: "#a855f7" },
  { id: "aurora", label: "Aurora", cyan: "#34d399", indigo: "#22d3ee", purple: "#6366f1" },
  { id: "ember", label: "Ember", cyan: "#fbbf24", indigo: "#fb7185", purple: "#a855f7" },
] as const;

/** Links rendered in both the desktop row and the mobile sheet. */
const NAV_LINKS = [
  { href: "#downloader", label: "Downloader" },
  { href: "#platforms", label: "Platforms" },
  { href: "#how-it-works", label: "How It Works" },
  { href: "#faq", label: "FAQ" },
];

interface NavbarProps {
  /** Number of saved downloads - rendered as the badge on the History button. */
  historyCount: number;
  /** Opens the History drawer. */
  onOpenHistory: () => void;
}

export default function Navbar({ historyCount, onOpenHistory }: NavbarProps) {
  /** Which accent preset is active. */
  const [accentIndex, setAccentIndex] = useState(0);
  /** Mobile dropdown open state. */
  const [menuOpen, setMenuOpen] = useState(false);
  /** Switches the bar to its floating frosted state once the page moves. */
  const [scrolled, setScrolled] = useState(false);

  /* Track scroll position so the pill only appears once there is content
     behind it to frost. */
  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 12);
    onScroll(); // run once so a reloaded, already-scrolled page is correct
    window.addEventListener("scroll", onScroll, { passive: true });
    // Cleanup: remove the listener when the navbar unmounts.
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  /* Push the active accent into CSS custom properties on <html>. */
  useEffect(() => {
    const accent = ACCENTS[accentIndex];
    const root = document.documentElement;
    root.style.setProperty("--color-prism-cyan", accent.cyan);
    root.style.setProperty("--color-prism-indigo", accent.indigo);
    root.style.setProperty("--color-prism-purple", accent.purple);
  }, [accentIndex]);

  /** Cycle to the next accent preset. */
  const cycleAccent = () => setAccentIndex((i) => (i + 1) % ACCENTS.length);

  const activeAccent = ACCENTS[accentIndex];

  return (
    /* The outer header keeps the padding, so the inner <nav> can float as a
       rounded pill with the page visibly scrolling past underneath it. */
    <header className="sticky top-0 z-50 w-full px-3 pt-3 sm:px-5 sm:pt-4">
      <nav
        className={`mx-auto flex max-w-6xl items-center justify-between gap-2 px-3 py-2.5 transition-all duration-300 sm:gap-3 sm:px-4 sm:py-3 ${
          scrolled ? "navbar-floating" : "border border-transparent"
        }`}
        aria-label="Main navigation"
      >
        {/* ---------------- Logo: scrolls back to the top ---------------- */}
        <a
          href="#top"
          className="group flex shrink-0 items-center gap-2.5"
          aria-label="PrismFetch home"
        >
          <span
            className="grid h-9 w-9 place-items-center rounded-xl border border-white/20 shadow-lg transition-transform duration-300 group-hover:scale-105"
            style={{
              backgroundImage:
                "linear-gradient(135deg, var(--color-prism-cyan), var(--color-prism-indigo) 55%, var(--color-prism-purple))",
            }}
          >
            <Download className="h-4.5 w-4.5 text-[#05070f]" strokeWidth={2.5} />
          </span>
          <span className="text-lg font-semibold tracking-tight text-white sm:text-xl">
            Prism<span className="text-prism">Fetch</span>
          </span>
        </a>

        {/* ---------------- Desktop links ---------------- */}
        <div className="hidden items-center gap-0.5 lg:flex">
          {NAV_LINKS.map((link) => (
            <a
              key={link.href}
              href={link.href}
              className="rounded-lg px-3 py-2 text-sm font-medium text-slate-300 transition-colors duration-200 hover:bg-white/8 hover:text-white"
            >
              {link.label}
            </a>
          ))}
        </div>

        {/* ---------------- History + theme + mobile toggle ---------------- */}
        <div className="flex shrink-0 items-center gap-2">
          {/* History button with live count badge. */}
          <button
            type="button"
            onClick={onOpenHistory}
            className="glass-interactive relative flex items-center gap-2 px-3 py-2 text-xs font-medium text-slate-200 sm:text-sm"
            aria-label={`Open download history (${historyCount} saved)`}
          >
            <History className="h-4 w-4" style={{ color: "var(--color-prism-cyan)" }} />
            <span className="hidden sm:inline">History</span>
            {historyCount > 0 && (
              <span
                className="grid h-5 min-w-5 place-items-center rounded-full px-1 text-[10px] font-bold text-[#05070f]"
                style={{
                  backgroundImage:
                    "linear-gradient(135deg, var(--color-prism-cyan), var(--color-prism-purple))",
                }}
              >
                {historyCount > 99 ? "99+" : historyCount}
              </span>
            )}
          </button>

          {/* Accent cycler. */}
          <button
            type="button"
            onClick={cycleAccent}
            className="glass-interactive flex items-center gap-2 px-3 py-2 text-xs font-medium text-slate-200 sm:text-sm"
            title={`Accent: ${activeAccent.label} - click to change`}
            aria-label={`Change accent colour. Current accent: ${activeAccent.label}`}
          >
            <Palette className="h-4 w-4" style={{ color: "var(--color-prism-cyan)" }} />
            <span
              className="h-2.5 w-2.5 rounded-full"
              style={{
                backgroundImage:
                  "linear-gradient(135deg, var(--color-prism-cyan), var(--color-prism-purple))",
              }}
            />
            <span className="hidden md:inline">{activeAccent.label}</span>
          </button>

          {/* Mobile menu toggle. */}
          <button
            type="button"
            onClick={() => setMenuOpen((open) => !open)}
            className="glass-interactive grid h-10 w-10 place-items-center lg:hidden"
            aria-label={menuOpen ? "Close menu" : "Open menu"}
            aria-expanded={menuOpen}
          >
            {menuOpen ? (
              <X className="h-5 w-5 text-slate-200" />
            ) : (
              <Menu className="h-5 w-5 text-slate-200" />
            )}
          </button>
        </div>
      </nav>

      {/* ---------------- Mobile dropdown sheet ---------------- */}
      {menuOpen && (
        <div className="reveal mx-auto mt-2 max-w-6xl lg:hidden">
          <div className="glass-strong flex flex-col gap-1 p-2">
            {NAV_LINKS.map((link) => (
              <a
                key={link.href}
                href={link.href}
                onClick={() => setMenuOpen(false)}
                className="rounded-xl px-4 py-3 text-sm font-medium text-slate-200 transition-colors hover:bg-white/8 hover:text-white"
              >
                {link.label}
              </a>
            ))}
            <a
              href="#contact"
              onClick={() => setMenuOpen(false)}
              className="rounded-xl px-4 py-3 text-sm font-medium text-slate-200 transition-colors hover:bg-white/8 hover:text-white"
            >
              Contact
            </a>
          </div>
        </div>
      )}
    </header>
  );
}
