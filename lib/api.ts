/**
 * lib/api.ts
 * ----------------------------------------------------------------------------
 * The ONLY file that knows the FastAPI backend exists.
 *
 * Everything else in the app talks to plain `MediaItem` objects, exactly as it
 * does in demo mode. That is the whole point of the contract in
 * data/mockMedia.ts: swapping mocks for a real extractor is a change in this
 * one module, not in the components.
 *
 * Three jobs:
 *   checkBackendHealth()  - is the backend up, and can it convert to MP3?
 *   extractMedia(url)     - url -> MediaItem
 *   getDownloadUrl(...)   - build a link the browser can download directly
 *
 * The rule that shapes the error handling here:
 *
 *   A BACKEND THAT IS NOT RUNNING IS NOT AN ERROR.
 *
 *   It just means Demo Mode. A bad LINK, on the other hand, is a real error
 *   the user needs to read. `extractMedia` therefore distinguishes the two
 *   with an `offline` flag, so the page knows whether to fall back silently
 *   or to show the message.
 * ----------------------------------------------------------------------------
 */

import type { MediaItem } from "@/data/mockMedia";

/* ========================================================================== */
/* 1. Configuration                                                            */
/* ========================================================================== */

/**
 * Where the FastAPI service lives.
 *
 * NEXT_PUBLIC_API_URL wins when it is set (it is inlined at build time).
 * Otherwise:
 *   `next dev`        -> http://localhost:8000, so a fresh clone works with no
 *                        .env.local and drops to Demo Mode if nothing listens.
 *   production build  -> "" (same domain). vercel.json routes /api/* to the
 *                        FastAPI service, so requests are plain /api/... paths.
 *
 * Any trailing slash is stripped so `${API_BASE}/api/health` can never produce
 * a double slash.
 */
export const API_BASE: string = (
  process.env.NEXT_PUBLIC_API_URL ||
  (process.env.NODE_ENV === "development" ? "http://localhost:8000" : "")
).replace(/\/+$/, "");

/** API_BASE for display: same-domain mode has no URL of its own to show. */
export const API_LABEL: string = API_BASE || "this site";

/**
 * How long to wait for /api/health before deciding the backend is offline.
 *
 * Longer in production: a serverless cold start has to import yt-dlp first,
 * which alone can take about 3s. Giving up early would show Demo Mode on a
 * working site.
 */
const HEALTH_TIMEOUT_MS = process.env.NODE_ENV === "development" ? 2500 : 15_000;

/**
 * How long to wait for an extraction.
 *
 * A balance, not an arbitrary number. Real extractions measured here take
 * 3-8 seconds, but a cold Instagram or Facebook link can be slower, so the
 * ceiling has to be generous.
 *
 * 60s because an unknown site may go through all three extraction tiers (short
 * link, yt-dlp, then the page itself). Running out of time is reported as a slow
 * site, NOT as an offline backend. The health probe above is capped much
 * tighter, which is why PAGE LOAD never waits this long - only an in-flight
 * fetch can.
 */
const EXTRACT_TIMEOUT_MS = 60_000;

/* ========================================================================== */
/* 2. Types                                                                    */
/* ========================================================================== */

/** The shape of GET /api/health. */
export interface BackendHealth {
  status: "ok";
  ytdlp_version: string;
  ffmpeg_available: boolean;
  max_file_size_mb: number;
  /** False only in local development without a password. */
  password_required: boolean;
  /** Whether this browser already holds a valid session cookie. */
  authenticated: boolean;
}

/** Which data source the UI is currently using. */
export type ApiMode = "checking" | "live" | "demo";

/** Result of an extraction attempt. */
export type ExtractResult =
  | { ok: true; media: MediaItem }
  | {
      ok: false;
      error: string;
      /**
       * true  -> the backend could not be reached at all; the caller should
       *          drop to Demo Mode and retry there.
       * false -> the backend answered and rejected the link; show `error`.
       */
      offline: boolean;
      /** true -> the session is missing or expired; show the password box. */
      locked?: boolean;
    };

/* ========================================================================== */
/* 3. Internal helpers                                                         */
/* ========================================================================== */

/**
 * fetch() with a timeout.
 *
 * A dead host can leave a plain fetch() hanging for a long time, which would
 * leave the UI stuck on "checking" - so every call here is bounded.
 */
async function fetchWithTimeout(
  input: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    return await fetch(input, {
      ...init,
      // Sends the session cookie even when the API is on another port in dev.
      credentials: "include",
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Read FastAPI's error body.
 *
 * FastAPI puts the message in `detail`, which is a string for our
 * HTTPExceptions but an array of field errors for a validation failure.
 */
async function readErrorDetail(response: Response): Promise<string> {
  try {
    const body: unknown = await response.json();

    if (body && typeof body === "object" && "detail" in body) {
      const detail = (body as { detail: unknown }).detail;

      if (typeof detail === "string") return detail;

      if (Array.isArray(detail) && detail.length > 0) {
        const first: unknown = detail[0];
        if (first && typeof first === "object" && "msg" in first) {
          return String((first as { msg: unknown }).msg);
        }
      }
    }
  } catch {
    // Not JSON at all (a proxy error page, for instance) - fall through.
  }

  return `The server replied with ${response.status}.`;
}

/**
 * A minimal runtime shape check.
 *
 * TypeScript types vanish at runtime, so a response that does not match
 * `MediaItem` would otherwise crash somewhere deep in the render. A mismatch
 * here means the backend and the frontend contract have drifted apart, and
 * that is worth saying out loud rather than discovering as a blank screen.
 */
function isMediaItem(value: unknown): value is MediaItem {
  if (!value || typeof value !== "object") return false;

  const item = value as Partial<MediaItem> & { platform?: unknown };

  if (item.type !== "video" && item.type !== "carousel") return false;
  if (typeof item.title !== "string") return false;
  if (!item.platform || typeof item.platform !== "object") return false;

  if (item.type === "video") {
    return Array.isArray((item as { formats?: unknown }).formats);
  }

  return Array.isArray((item as { photos?: unknown }).photos);
}

/* ========================================================================== */
/* 4. Public API                                                               */
/* ========================================================================== */

/**
 * Probe GET /api/health.
 *
 * Returns the health payload when the backend is up, or `null` for every
 * failure - unreachable, timed out, wrong shape. The caller only needs to know
 * "live or not", and a thrown error here would be noise, so nothing throws.
 */
export async function checkBackendHealth(): Promise<BackendHealth | null> {
  try {
    const response = await fetchWithTimeout(
      `${API_BASE}/api/health`,
      { method: "GET", cache: "no-store" },
      HEALTH_TIMEOUT_MS,
    );

    if (!response.ok) return null;

    const body: unknown = await response.json();
    if (body && typeof body === "object" && (body as BackendHealth).status === "ok") {
      return body as BackendHealth;
    }

    return null;
  } catch {
    // Offline, DNS failure, CORS rejection, timeout - all mean "use Demo Mode".
    return null;
  }
}

/**
 * POST /api/login - trade the password for a session cookie.
 *
 * Returns `null` on success, or a message to show. The session is confirmed
 * with a health check, because a browser that blocks the cookie would otherwise
 * look logged in and then fail on every link.
 */
export async function login(password: string): Promise<string | null> {
  try {
    const response = await fetchWithTimeout(
      `${API_BASE}/api/login`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password }),
      },
      HEALTH_TIMEOUT_MS,
    );
    if (!response.ok) return await readErrorDetail(response);
  } catch {
    return "The server could not be reached. Try again.";
  }

  const health = await checkBackendHealth();
  return health?.authenticated
    ? null
    : "Logged in, but the session was not kept. Check that cookies are allowed.";
}

/**
 * POST /api/extract - resolve a real post URL into a `MediaItem`.
 *
 * Never throws: every outcome is expressed in the returned `ExtractResult`,
 * so the page can branch on data instead of on exceptions.
 */
export async function extractMedia(rawUrl: string): Promise<ExtractResult> {
  // The server insists on a scheme; people paste "example.com/post" without one.
  const trimmed = rawUrl.trim();
  const url =
    trimmed && !/^[a-z][a-z0-9+.-]*:/i.test(trimmed)
      ? `https://${trimmed}`
      : trimmed;

  let response: Response;

  try {
    response = await fetchWithTimeout(
      `${API_BASE}/api/extract`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url }),
      },
      EXTRACT_TIMEOUT_MS,
    );
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") {
      return {
        ok: false,
        offline: false,
        error: "That site took too long to answer. Try again in a moment.",
      };
    }

    // Could not reach the backend at all -> the caller should use Demo Mode.
    return {
      ok: false,
      offline: true,
      error: "The backend is not reachable.",
    };
  }

  if (!response.ok) {
    // The backend answered and said no. That is a real, specific message
    // about THIS link, so it is shown rather than swallowed.
    return {
      ok: false,
      offline: false,
      locked: response.status === 401,
      error: await readErrorDetail(response),
    };
  }

  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return {
      ok: false,
      offline: false,
      error: "The backend sent a response that could not be read.",
    };
  }

  if (!isMediaItem(body)) {
    return {
      ok: false,
      offline: false,
      error:
        "The backend sent media in an unexpected shape. The API and the UI " +
        "contract may be out of sync.",
    };
  }

  return { ok: true, media: body };
}

/**
 * Build a GET /api/download link for a video or audio format.
 *
 * `formatId` is `VideoFormat.id` straight from the preview - a yt-dlp format
 * selector for video rows, or the literal "mp3-audio" for the audio row. When
 * `bitrate` is supplied the audio endpoint is used instead.
 *
 * Returned as a plain URL rather than fetched here on purpose: the browser's
 * own downloader streams the file straight to disk, shows native progress, and
 * never holds a 200 MB video in a JavaScript Blob.
 */
export function getDownloadUrl(
  sourceUrl: string,
  formatId: string,
  bitrate?: "320" | "192" | "128",
): string {
  const params = new URLSearchParams({ url: sourceUrl });

  if (bitrate) {
    params.set("type", "mp3");
    params.set("bitrate", bitrate);
    // Tells the backend when the source is one plain file ("direct-mp3").
    params.set("format_id", formatId);
  } else {
    params.set("format_id", formatId);
  }

  return `${API_BASE}/api/download?${params.toString()}`;
}

/**
 * Build a GET /api/download link for a video's cover thumbnail.
 *
 * Demo mode converts the inline SVG poster with a canvas in the browser, but
 * a real CDN thumbnail is cross-origin: painting it onto a canvas taints it
 * and `toDataURL()` throws. So in live mode the server fetches it instead.
 */
export function getCoverDownloadUrl(sourceUrl: string): string {
  const params = new URLSearchParams({ url: sourceUrl, type: "cover" });
  return `${API_BASE}/api/download?${params.toString()}`;
}

/** Build a GET /api/download link for ONE photo of a carousel (1-based). */
export function getPhotoDownloadUrl(sourceUrl: string, index: number): string {
  const params = new URLSearchParams({
    url: sourceUrl,
    type: "image",
    index: String(index),
  });

  return `${API_BASE}/api/download?${params.toString()}`;
}

/**
 * Build a GET /api/download link for a ZIP of carousel photos.
 *
 * Pass the 1-based indexes to include, or omit them for every photo.
 */
export function getZipDownloadUrl(
  sourceUrl: string,
  indexes?: number[],
): string {
  const params = new URLSearchParams({ url: sourceUrl, type: "zip" });

  if (indexes && indexes.length > 0) {
    params.set("indexes", indexes.join(","));
  }

  return `${API_BASE}/api/download?${params.toString()}`;
}
