/**
 * app/apple-icon.tsx
 * ----------------------------------------------------------------------------
 * The home-screen icon for iPhone and iPad: app/icon.svg as a 180x180 PNG.
 *
 * Square on purpose. iOS rounds the corners itself, and would fill transparent
 * ones with black.
 * ----------------------------------------------------------------------------
 */

import { ImageResponse } from "next/og";

export const size = { width: 180, height: 180 };
export const contentType = "image/png";

export default function AppleIcon() {
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          backgroundImage:
            "linear-gradient(135deg, #22d3ee, #6366f1 55%, #a855f7)",
        }}
      >
        <svg
          width="108"
          height="108"
          viewBox="0 0 24 24"
          fill="none"
          stroke="#fff"
          strokeWidth="2.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M12 15V3" />
          <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
          <path d="m7 10 5 5 5-5" />
        </svg>
      </div>
    ),
    size,
  );
}
