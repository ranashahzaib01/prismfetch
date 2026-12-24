/**
 * components/Footer.tsx
 * ----------------------------------------------------------------------------
 * Glassmorphism footer, and the #contact anchor target for the navbar.
 *
 * Contains:
 *   - Brand block with a one-line description
 *   - Quick navigation links (Downloader / How It Works / Support)
 *   - Developer credit: Rana Shahzaib
 *   - Clickable mailto link: ranaofficial007@gmail.com
 *   - Copyright line with the current year
 * ----------------------------------------------------------------------------
 */

import { Download, Heart, Mail } from "lucide-react";

/** Developer details kept in one place so they are easy to update. */
const DEVELOPER = {
  name: "Rana Shahzaib",
  email: "ranaofficial007@gmail.com",
};

/** Footer quick links. "Support" points at this same contact block. */
const QUICK_LINKS = [
  { href: "#downloader", label: "Downloader" },
  { href: "#how-it-works", label: "How It Works" },
  { href: "#contact", label: "Support" },
];

export default function Footer() {
  // Rendered on the server at build time - always the right year.
  const year = new Date().getFullYear();

  return (
    <footer id="contact" className="mx-auto w-full max-w-6xl scroll-mt-24 px-4 pb-10 sm:px-6">
      <div className="glass-strong overflow-hidden p-6 sm:p-8">
        <div className="grid gap-8 md:grid-cols-[1.4fr_1fr_1fr]">
          {/* ---------------- Brand ---------------- */}
          <div>
            <div className="flex items-center gap-2.5">
              <span
                className="grid h-9 w-9 place-items-center rounded-xl border border-white/20"
                style={{
                  backgroundImage:
                    "linear-gradient(135deg, var(--color-prism-cyan), var(--color-prism-indigo) 55%, var(--color-prism-purple))",
                }}
              >
                <Download className="h-4.5 w-4.5 text-[#05070f]" strokeWidth={2.5} />
              </span>
              <span className="text-lg font-semibold tracking-tight text-white">
                Prism<span className="text-prism">Fetch</span>
              </span>
            </div>
            <p className="mt-4 max-w-sm text-sm leading-relaxed text-slate-400">
              One frosted-glass interface for previewing and grabbing video,
              audio and photo carousels from the platforms you already use.
              This build ships with a fully interactive demo layer.
            </p>
          </div>

          {/* ---------------- Quick links ---------------- */}
          <nav aria-label="Footer navigation">
            <h3 className="text-xs font-semibold uppercase tracking-[0.18em] text-slate-400">
              Quick Links
            </h3>
            <ul className="mt-4 space-y-2.5">
              {QUICK_LINKS.map((link) => (
                <li key={link.label}>
                  <a
                    href={link.href}
                    className="text-sm text-slate-300 transition-colors hover:text-white"
                  >
                    {link.label}
                  </a>
                </li>
              ))}
            </ul>
          </nav>

          {/* ---------------- Developer credit + contact ---------------- */}
          <div>
            <h3 className="text-xs font-semibold uppercase tracking-[0.18em] text-slate-400">
              Developer
            </h3>
            <p className="mt-4 text-sm font-semibold text-white">{DEVELOPER.name}</p>
            <a
              href={`mailto:${DEVELOPER.email}`}
              className="glass-interactive mt-3 inline-flex max-w-full items-center gap-2 px-3 py-2 text-xs text-slate-200 sm:text-sm"
            >
              <Mail
                className="h-4 w-4 shrink-0"
                style={{ color: "var(--color-prism-cyan)" }}
              />
              <span className="break-url">{DEVELOPER.email}</span>
            </a>
          </div>
        </div>

        <div className="glass-rule my-6" />

        {/* ---------------- Copyright ---------------- */}
        <div className="flex flex-col items-center justify-between gap-3 text-center text-xs text-slate-400 sm:flex-row sm:text-left">
          <p>
            &copy; {year} PrismFetch. All rights reserved. Demo interface - no
            files are actually downloaded.
          </p>
          <p className="inline-flex items-center gap-1.5">
            Built with
            <Heart className="h-3.5 w-3.5 fill-rose-400 text-rose-400" />
            by {DEVELOPER.name}
          </p>
        </div>
      </div>
    </footer>
  );
}
