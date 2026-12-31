/**
 * app/layout.tsx
 * ----------------------------------------------------------------------------
 * The root layout wraps every page in PrismFetch.
 *
 * Responsibilities:
 *   1. Load the Inter Google Font through next/font/google (self-hosted and
 *      preloaded by Next, so there is no layout shift and no render-blocking
 *      request to Google).
 *   2. Declare the SEO metadata (title, description, Open Graph, Twitter card).
 *   3. Pull in app/globals.css - the single stylesheet for the whole app.
 *   4. Paint the soft floating orbs that sit behind all content.
 * ----------------------------------------------------------------------------
 */

import type { Metadata, Viewport } from "next";
import { Inter } from "next/font/google";
import "./globals.css";

/* Inter, exposed as a CSS variable so Tailwind's --font-sans token can use it. */
const inter = Inter({
  subsets: ["latin"],
  display: "swap",
  variable: "--font-inter",
});

/* ---------------------------------------------------------------------------
 * SEO metadata - rendered into <head> by Next.js.
 * ------------------------------------------------------------------------- */
export const metadata: Metadata = {
  title: {
    default: "PrismFetch - All-in-One Social Media Video & Photo Downloader",
    template: "%s | PrismFetch",
  },
  description:
    "PrismFetch is a fast, glassmorphic downloader interface for YouTube, Instagram, TikTok, Facebook, X (Twitter), Pinterest, LinkedIn, Reddit and any other public link. Paste a link, preview the media, and grab video, audio or full photo carousels.",
  keywords: [
    "video downloader",
    "photo downloader",
    "YouTube downloader",
    "Instagram carousel downloader",
    "TikTok downloader",
    "social media downloader",
    "PrismFetch",
  ],
  authors: [{ name: "Rana Shahzaib" }],
  creator: "Rana Shahzaib",
  openGraph: {
    title: "PrismFetch - All-in-One Social Media Video & Photo Downloader",
    description:
      "Paste any social link and preview video, audio and photo carousels in one frosted-glass interface.",
    siteName: "PrismFetch",
    type: "website",
  },
  twitter: {
    card: "summary_large_image",
    title: "PrismFetch - All-in-One Social Media Downloader",
    description:
      "Paste any social link and preview video, audio and photo carousels in one frosted-glass interface.",
  },
  robots: { index: true, follow: true },
};

/* Theme colour for the mobile browser chrome - matches the obsidian base. */
export const viewport: Viewport = {
  themeColor: "#060813",
  width: "device-width",
  initialScale: 1,
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" className={inter.variable}>
      {/*
        suppressHydrationWarning is required on <body>, not optional styling.

        Browser extensions (password managers, ColorZilla, Grammarly, dark-mode
        tools) inject attributes such as `cz-shortcut-listen="true"` onto <body>
        BEFORE React hydrates. React then reports a hydration mismatch that the
        app itself cannot prevent, which is what produced the Next.js dev
        overlay's "1 Issue" badge.

        This flag suppresses the warning for THIS element's own attributes only
        - it is one level deep and does not hide genuine mismatches anywhere in
        the component tree below.
      */}
      <body suppressHydrationWarning className="relative min-h-dvh antialiased">
        {/* ------------------------------------------------------------------
            Soft floating orbs.
            They live in a fixed, clipped, non-interactive layer so they can
            never be clicked and can never cause horizontal scrolling.
        ------------------------------------------------------------------ */}
        <div
          aria-hidden="true"
          className="pointer-events-none fixed inset-0 -z-10 overflow-hidden"
        >
          <span
            className="orb left-[-14%] top-[-10%] h-[26rem] w-[26rem] bg-cyan-400/35"
            style={{ animationDelay: "0s" }}
          />
          <span
            className="orb right-[-16%] top-[12%] h-[30rem] w-[30rem] bg-purple-500/30"
            style={{ animationDelay: "-6s" }}
          />
          <span
            className="orb bottom-[-18%] left-[22%] h-[32rem] w-[32rem] bg-indigo-500/30"
            style={{ animationDelay: "-11s" }}
          />
        </div>

        {children}
      </body>
    </html>
  );
}
