/**
 * next.config.ts
 * ----------------------------------------------------------------------------
 * Next.js configuration for PrismFetch.
 * Kept intentionally minimal: the demo UI uses inline SVG data-URI posters,
 * so no remote image domains need to be whitelisted.
 * ----------------------------------------------------------------------------
 */
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Surfaces potential problems (double-invoked effects in dev, legacy APIs).
  reactStrictMode: true,

  // Next 16 writes an AGENTS.md helper file on `next dev` by default.
  // Turned off so the repository keeps exactly the structure documented in
  // README.md. Flip it back to true if you want that file.
  agentRules: false,
};

export default nextConfig;
