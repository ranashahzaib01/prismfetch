/**
 * data/mockMedia.ts
 * ----------------------------------------------------------------------------
 * THE DATA CONTRACT OF PRISMFETCH.
 *
 * Everything the UI knows about a piece of media is described by the types in
 * this one file. The components never invent their own shapes - they only read
 * `MediaItem`. That means swapping these mocks for a real Python backend
 * (FastAPI + yt-dlp) requires ZERO changes to the UI: the backend just has to
 * answer with JSON that matches `MediaItem`.
 *
 * What lives here:
 *   1. Types            - PlatformInfo, VideoFormat, PhotoItem, VideoMedia,
 *                         CarouselMedia, MediaItem
 *   2. SUPPORTED_PLATFORMS - the featured platforms shown as badges in the UI
 *   3. Inline SVG posters  - crisp data-URI images so no external image can
 *                            ever 404 or slow the page down
 *   4. MOCK_MEDIA       - one demo video + one demo photo carousel
 *   5. detectPlatform() - guesses the platform from a pasted URL
 *   6. resolveMockResponse() - fake "API call" the UI awaits
 * ----------------------------------------------------------------------------
 */

/* ========================================================================== */
/* 1. TYPES - the contract                                                     */
/* ========================================================================== */

/**
 * Machine id of a featured platform, or "web" for any other public site.
 */
export type PlatformId =
  | "youtube"
  | "instagram"
  | "tiktok"
  | "facebook"
  | "twitter"
  | "pinterest"
  | "linkedin"
  | "reddit"
  | "web";

/** Describes one supported platform (badge label, colours, sample link). */
export interface PlatformInfo {
  /** Machine id, e.g. "youtube". */
  id: PlatformId;
  /** Human label shown on the badge, e.g. "X (Twitter)". */
  name: string;
  /** Hostname fragments used by detectPlatform(), e.g. ["youtube.com","youtu.be"]. */
  domains: string[];
  /** A realistic demo link loaded when the badge is clicked. */
  sampleUrl: string;
  /** Tailwind gradient classes used for the badge / pill accent. */
  accent: string;
  /** Which demo entry in MOCK_MEDIA this platform should show. */
  demoKind: MediaKind;
  /** One-line description shown on the PlatformsGrid card. */
  blurb: string;
  /** Small capability chips, e.g. ["MP4", "MP3", "No Watermark"]. */
  formatChips: string[];
}

/** Media can either be a single video or a photo carousel. */
export type MediaKind = "video" | "carousel";

/** One downloadable video or audio variant. */
export interface VideoFormat {
  /** Stable id, used as a React key and as the progress-bar key. */
  id: string;
  /** Button label, e.g. "1080p MP4" or "MP3 Audio". */
  label: string;
  /** Resolution or bitrate, e.g. "1080p", "320 kbps". */
  quality: string;
  /** File container the user would receive. */
  container: "mp4" | "webm" | "mov" | "mp3";
  /** Pre-formatted human file size, e.g. "48.2 MB". */
  sizeLabel: string;
  /** Audio-only rows get a different icon + accent in the UI. */
  kind: "video" | "audio";
}

/** One photo inside a carousel. */
export interface PhotoItem {
  id: string;
  /** 1-based position, rendered as the little index badge. */
  index: number;
  /** Image source (a data-URI poster in demo mode, a real CDN URL in production). */
  src: string;
  /** Intrinsic size, so the grid can reserve space and avoid layout shift. */
  width: number;
  height: number;
  /** Pre-formatted human file size, e.g. "2.4 MB". */
  sizeLabel: string;
  /** Accessible description. */
  alt: string;
  /** What the file really is, e.g. "PNG". Missing means JPG. */
  format?: string;
}

/** Fields shared by every kind of media. */
interface MediaBase {
  id: string;
  /** The URL the user pasted. */
  sourceUrl: string;
  platform: PlatformInfo;
  title: string;
  /** Display name of the creator. */
  author: string;
  /** @handle of the creator. */
  authorHandle: string;
  /** Pre-formatted, display-ready stats. An empty string hides that stat. */
  stats: {
    views: string;
    likes: string;
    uploaded: string;
  };
}

/** A single video with one or more downloadable formats. */
export interface VideoMedia extends MediaBase {
  type: "video";
  /** Poster image shown in the preview card. "" when the source has none. */
  thumbnail: string;
  /** Pre-formatted runtime, e.g. "12:48". */
  durationLabel: string;
  formats: VideoFormat[];
  /** Why `formats` has no video row, when it has none. */
  formatsNote?: string;
}

/** A photo post / carousel with one or more images. */
export interface CarouselMedia extends MediaBase {
  type: "carousel";
  photos: PhotoItem[];
}

/**
 * The single type the whole UI reads. Narrow it with `media.type === "video"`
 * and TypeScript will give you the right fields automatically.
 */
export type MediaItem = VideoMedia | CarouselMedia;

/** What a fetch attempt returns - success with media, or a readable error. */
export type FetchResult =
  | { ok: true; media: MediaItem }
  | { ok: false; error: string };

/* ========================================================================== */
/* 2. INLINE SVG POSTERS - zero external images, so nothing can break          */
/* ========================================================================== */

/**
 * Builds a crisp gradient SVG and returns it as a data-URI.
 * Because the image is generated here, the preview renders instantly, works
 * offline, and never shows a broken-image icon.
 */
function makePoster(options: {
  width: number;
  height: number;
  from: string;
  to: string;
  glow: string;
  label: string;
  caption?: string;
}): string {
  const { width, height, from, to, glow, label, caption } = options;
  const uid = label.replace(/[^a-zA-Z0-9]/g, "") || "p";

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img">
  <defs>
    <linearGradient id="bg${uid}" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="${from}"/>
      <stop offset="100%" stop-color="${to}"/>
    </linearGradient>
    <radialGradient id="glow${uid}" cx="50%" cy="38%" r="62%">
      <stop offset="0%" stop-color="${glow}" stop-opacity="0.55"/>
      <stop offset="100%" stop-color="${glow}" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="${width}" height="${height}" fill="url(#bg${uid})"/>
  <rect width="${width}" height="${height}" fill="url(#glow${uid})"/>
  <g fill="none" stroke="#ffffff" stroke-opacity="0.10" stroke-width="1.5">
    <circle cx="${width * 0.5}" cy="${height * 0.42}" r="${Math.min(width, height) * 0.3}"/>
    <circle cx="${width * 0.5}" cy="${height * 0.42}" r="${Math.min(width, height) * 0.42}"/>
  </g>
  <text x="50%" y="${height * 0.47}" text-anchor="middle" font-family="Inter, Segoe UI, Arial, sans-serif" font-size="${Math.round(Math.min(width, height) * 0.13)}" font-weight="700" fill="#ffffff" fill-opacity="0.95">${label}</text>
  ${
    caption
      ? `<text x="50%" y="${height * 0.47 + Math.min(width, height) * 0.13}" text-anchor="middle" font-family="Inter, Segoe UI, Arial, sans-serif" font-size="${Math.round(Math.min(width, height) * 0.055)}" font-weight="500" fill="#ffffff" fill-opacity="0.62" letter-spacing="2">${caption}</text>`
      : ""
  }
</svg>`;

  // encodeURIComponent keeps "#" and "<" safe inside the data-URI.
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg.trim())}`;
}

/* ========================================================================== */
/* 3. SUPPORTED_PLATFORMS - badges rendered by DownloaderBox                   */
/* ========================================================================== */

/**
 * The platforms PrismFetch features. Any other public link works too - see
 * `webPlatform()`. Clicking a badge loads its
 * `sampleUrl` and immediately runs a preview, so every badge is a live control.
 */
export const SUPPORTED_PLATFORMS: PlatformInfo[] = [
  {
    id: "youtube",
    name: "YouTube",
    domains: ["youtube.com", "youtu.be", "m.youtube.com"],
    sampleUrl: "https://www.youtube.com/watch?v=prismfetch-demo",
    accent: "from-rose-500/80 to-red-600/80",
    demoKind: "video",
    blurb: "Full videos and Shorts, plus isolated audio.",
    formatChips: ["MP4", "MP3", "Thumbnail", "Up to 4K"],
  },
  {
    id: "instagram",
    name: "Instagram",
    domains: ["instagram.com", "instagr.am"],
    sampleUrl: "https://www.instagram.com/p/prismfetch-carousel/",
    accent: "from-fuchsia-500/80 to-amber-500/80",
    demoKind: "carousel",
    blurb: "Reels, single posts and multi-photo carousels.",
    formatChips: ["MP4", "Carousel ZIP", "Stories"],
  },
  {
    id: "tiktok",
    name: "TikTok",
    domains: ["tiktok.com", "vm.tiktok.com"],
    sampleUrl: "https://www.tiktok.com/@prismfetch/video/7312004455",
    accent: "from-cyan-400/80 to-pink-500/80",
    demoKind: "video",
    blurb: "Clips saved without the platform watermark.",
    formatChips: ["MP4", "No Watermark", "MP3"],
  },
  {
    id: "facebook",
    name: "Facebook",
    domains: ["facebook.com", "fb.watch", "fb.com"],
    sampleUrl: "https://www.facebook.com/prismfetch/videos/88120455/",
    accent: "from-blue-500/80 to-indigo-600/80",
    demoKind: "video",
    blurb: "Public videos, Reels and Watch clips.",
    formatChips: ["MP4", "MP3", "HD"],
  },
  {
    id: "twitter",
    name: "X (Twitter)",
    domains: ["twitter.com", "x.com", "t.co"],
    sampleUrl: "https://x.com/prismfetch/status/1744920031",
    accent: "from-slate-300/80 to-slate-500/80",
    demoKind: "video",
    blurb: "Videos and GIFs straight from any public post.",
    formatChips: ["MP4", "GIF", "MP3"],
  },
  {
    id: "pinterest",
    name: "Pinterest",
    domains: ["pinterest.com", "pin.it", "pinterest.co.uk"],
    sampleUrl: "https://www.pinterest.com/pin/prismfetch-board-902/",
    accent: "from-red-400/80 to-rose-600/80",
    demoKind: "carousel",
    blurb: "Pins, idea pins and full image boards.",
    formatChips: ["JPG", "Carousel ZIP", "MP4"],
  },
  {
    id: "linkedin",
    name: "LinkedIn",
    domains: ["linkedin.com", "lnkd.in"],
    sampleUrl: "https://www.linkedin.com/posts/prismfetch-demo-photo",
    accent: "from-sky-500/80 to-blue-700/80",
    demoKind: "carousel",
    blurb: "Photos and videos from public posts.",
    formatChips: ["JPG", "MP4", "MP3"],
  },
  {
    id: "reddit",
    name: "Reddit",
    domains: ["reddit.com", "redd.it"],
    sampleUrl: "https://www.reddit.com/r/prismfetch/comments/demo/",
    accent: "from-orange-400/80 to-red-500/80",
    demoKind: "video",
    blurb: "Hosted videos with sound, plus image posts.",
    formatChips: ["MP4", "MP3", "JPG"],
  },
];

/** The generic entry for a site that has no badge, named after its domain. */
export function webPlatform(host: string): PlatformInfo {
  return {
    id: "web",
    name: host,
    domains: [host],
    sampleUrl: `https://${host}/`,
    accent: "from-teal-400/80 to-indigo-500/80",
    demoKind: "video",
    blurb: "Any public page with a video or photo.",
    formatChips: ["MP4", "MP3", "JPG"],
  };
}

/* ========================================================================== */
/* 4. MOCK_MEDIA - the two demo payloads                                      */
/* ========================================================================== */

/** The four download options offered for every demo video. */
const DEMO_VIDEO_FORMATS: VideoFormat[] = [
  {
    id: "mp4-1080",
    label: "1080p MP4",
    quality: "1080p",
    container: "mp4",
    sizeLabel: "148.6 MB",
    kind: "video",
  },
  {
    id: "mp4-720",
    label: "720p MP4",
    quality: "720p",
    container: "mp4",
    sizeLabel: "82.3 MB",
    kind: "video",
  },
  {
    id: "mp4-480",
    label: "480p MP4",
    quality: "480p",
    container: "mp4",
    sizeLabel: "41.9 MB",
    kind: "video",
  },
  {
    id: "mp3-audio",
    label: "MP3 Audio",
    quality: "320 kbps",
    container: "mp3",
    sizeLabel: "11.2 MB",
    kind: "audio",
  },
];

/** Four high-resolution demo photos for the carousel grid. */
const DEMO_PHOTOS: PhotoItem[] = [
  {
    id: "photo-1",
    index: 1,
    src: makePoster({
      width: 1200,
      height: 1200,
      from: "#0b1a3a",
      to: "#1d2a6b",
      glow: "#38bdf8",
      label: "01",
      caption: "AURORA",
    }),
    width: 1200,
    height: 1200,
    sizeLabel: "2.8 MB",
    alt: "Demo carousel photo 1 - cyan aurora gradient",
  },
  {
    id: "photo-2",
    index: 2,
    src: makePoster({
      width: 1200,
      height: 1200,
      from: "#2a0b3a",
      to: "#5b1d6b",
      glow: "#e879f9",
      label: "02",
      caption: "PRISM",
    }),
    width: 1200,
    height: 1200,
    sizeLabel: "3.1 MB",
    alt: "Demo carousel photo 2 - magenta prism gradient",
  },
  {
    id: "photo-3",
    index: 3,
    src: makePoster({
      width: 1200,
      height: 1200,
      from: "#071f2a",
      to: "#0f4c5c",
      glow: "#2dd4bf",
      label: "03",
      caption: "TIDE",
    }),
    width: 1200,
    height: 1200,
    sizeLabel: "2.2 MB",
    alt: "Demo carousel photo 3 - teal tide gradient",
  },
  {
    id: "photo-4",
    index: 4,
    src: makePoster({
      width: 1200,
      height: 1200,
      from: "#1b1033",
      to: "#4332a0",
      glow: "#818cf8",
      label: "04",
      caption: "NEBULA",
    }),
    width: 1200,
    height: 1200,
    sizeLabel: "3.6 MB",
    alt: "Demo carousel photo 4 - indigo nebula gradient",
  },
];

/**
 * The demo payloads. `video` powers "Test Video Link" and the video badges,
 * `carousel` powers "Test Photo Carousel Link" and the photo badges.
 */
export const MOCK_MEDIA: { video: VideoMedia; carousel: CarouselMedia } = {
  video: {
    id: "demo-video",
    type: "video",
    sourceUrl: SUPPORTED_PLATFORMS[0].sampleUrl,
    platform: SUPPORTED_PLATFORMS[0],
    title: "Designing Glassmorphism UI That Actually Ships - Full Walkthrough",
    author: "Prism Studio",
    authorHandle: "@prismstudio",
    stats: {
      views: "2.4M views",
      likes: "184K likes",
      uploaded: "3 weeks ago",
    },
    thumbnail: makePoster({
      width: 1280,
      height: 720,
      from: "#070b1c",
      to: "#1f1b4d",
      glow: "#22d3ee",
      label: "PRISMFETCH",
      caption: "DEMO VIDEO PREVIEW",
    }),
    durationLabel: "12:48",
    formats: DEMO_VIDEO_FORMATS,
  },
  carousel: {
    id: "demo-carousel",
    type: "carousel",
    sourceUrl: SUPPORTED_PLATFORMS[1].sampleUrl,
    platform: SUPPORTED_PLATFORMS[1],
    title: "Obsidian Glass - 4 Slide Visual Study",
    author: "Rana Visuals",
    authorHandle: "@ranavisuals",
    stats: {
      views: "612K views",
      likes: "92.4K likes",
      uploaded: "5 days ago",
    },
    photos: DEMO_PHOTOS,
  },
};

/* ========================================================================== */
/* 5. detectPlatform() - live URL recognition while the user types            */
/* ========================================================================== */

/**
 * Returns the matching PlatformInfo for a URL, a generic "web" entry for any
 * other complete hostname, or `null` while there is no usable host yet.
 * Tolerant on purpose: it works on half-typed URLs with no protocol, which is
 * exactly what the live "detected platform" pill needs.
 */
export function detectPlatform(rawUrl: string): PlatformInfo | null {
  const url = rawUrl.trim().toLowerCase();
  if (!url) return null;

  // Strip protocol, "www." and everything after the first slash to get a host.
  const host = url
    .replace(/^[a-z]+:\/\//, "")
    .replace(/^www\./, "")
    .split(/[/?#]/)[0]
    .replace(/:\d+$/, "");

  const featured =
    SUPPORTED_PLATFORMS.find((platform) =>
      platform.domains.some(
        (domain) => host === domain || host.endsWith(`.${domain}`),
      ),
    ) ?? null;
  if (featured) return featured;

  // At least "name.tld", so a half-typed word does not count as a site.
  return /^[^\s.@]+(\.[^\s.@]+)*\.[^\s.@\d]{2,}$/.test(host)
    ? webPlatform(host)
    : null;
}

/** True when the string at least looks like a web link. */
export function looksLikeUrl(rawUrl: string): boolean {
  const url = rawUrl.trim();
  if (url.length < 4 || /\s/.test(url)) return false;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(url) && !/^https?:\/\//i.test(url)) {
    return false;
  }
  return detectPlatform(url) !== null;
}

/* ========================================================================== */
/* 6. resolveMockResponse() - the stand-in for the real API call              */
/* ========================================================================== */

/**
 * Pretends to be `POST /api/resolve`.
 *
 * Replace the body of this function with a `fetch()` to your FastAPI service
 * and the entire UI keeps working, because the return type never changes.
 * See ARCHITECTURE.md -> "Swapping in a real backend".
 */
export async function resolveMockResponse(
  rawUrl: string,
  options?: { forceKind?: MediaKind; delayMs?: number },
): Promise<FetchResult> {
  const url = rawUrl.trim();

  // Simulated network latency so the loading skeleton is actually visible.
  await new Promise((resolve) =>
    setTimeout(resolve, options?.delayMs ?? 1100),
  );

  if (!url) {
    return { ok: false, error: "Paste a link first - the field is empty." };
  }

  if (!looksLikeUrl(url)) {
    return {
      ok: false,
      error: "That does not look like a valid link. Try a full post URL.",
    };
  }

  const platform = detectPlatform(url);

  if (!platform) {
    return {
      ok: false,
      error:
        "That does not look like a valid link. Try a full post URL.",
    };
  }

  // Which demo payload to show: an explicit override (test buttons) wins,
  // then a direct image link, then the platform's natural content type.
  const isImage = /\.(jpe?g|png|webp|gif)([?#]|$)/i.test(url);
  const kind: MediaKind =
    options?.forceKind ?? (isImage ? "carousel" : platform.demoKind);

  if (kind === "carousel") {
    return {
      ok: true,
      media: { ...MOCK_MEDIA.carousel, sourceUrl: url, platform },
    };
  }

  return {
    ok: true,
    media: { ...MOCK_MEDIA.video, sourceUrl: url, platform },
  };
}

/* ========================================================================== */
/* 7. AUDIO QUALITY OPTIONS                                                   */
/* ========================================================================== */

/** One selectable MP3 bitrate for the audio download row. */
export interface AudioQuality {
  /** Machine id, also used as part of the progress-bar key. */
  id: "320" | "192" | "128";
  /** Button label, e.g. "320 kbps". */
  label: string;
  /** Pre-formatted size at this bitrate. */
  sizeLabel: string;
}

/**
 * The three bitrates offered by the MP3 Audio row in MediaPreview.
 * A real backend would return this list per video; the shape stays identical.
 */
export const AUDIO_QUALITIES: AudioQuality[] = [
  { id: "320", label: "320 kbps", sizeLabel: "11.2 MB" },
  { id: "192", label: "192 kbps", sizeLabel: "6.7 MB" },
  { id: "128", label: "128 kbps", sizeLabel: "4.5 MB" },
];

/* ========================================================================== */
/* 8. BATCH QUEUE                                                             */
/* ========================================================================== */

/** Lifecycle of one URL in the batch queue. */
export type BatchStatus = "queued" | "fetching" | "ready" | "failed";

/** One row in the batch queue, rendered as a compact status chip. */
export interface BatchItem {
  /** Stable id used as the React key. */
  id: string;
  /** The URL the user pasted on this line. */
  url: string;
  status: BatchStatus;
  /** Filled in once the item resolves successfully. */
  media?: MediaItem;
  /** Filled in when the item fails. */
  error?: string;
}

/** Quick-fill links for the "Load 3 Sample Links" button in batch mode. */
export const SAMPLE_BATCH_URLS: string[] = [
  SUPPORTED_PLATFORMS[0].sampleUrl, // YouTube  -> video
  SUPPORTED_PLATFORMS[1].sampleUrl, // Instagram-> carousel
  SUPPORTED_PLATFORMS[2].sampleUrl, // TikTok   -> video
];

/**
 * Splits a textarea value into clean, de-duplicated URLs (one per line).
 * Blank lines and repeats are dropped so the queue never contains noise.
 */
export function parseBatchInput(raw: string): string[] {
  const seen = new Set<string>();
  return raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => {
      if (!line || seen.has(line)) return false;
      seen.add(line);
      return true;
    });
}

/* ========================================================================== */
/* 9. DOWNLOAD HISTORY                                                        */
/* ========================================================================== */

/**
 * One completed download, persisted to localStorage by useDownloadHistory.
 *
 * Deliberately self-contained (it copies the title, poster and platform
 * colours rather than referencing MOCK_MEDIA) so an old entry still renders
 * correctly even after the mock data or a backend response changes.
 */
export interface HistoryEntry {
  /** Unique id for this history row. */
  id: string;
  /** Epoch milliseconds, used for the relative timestamp. */
  savedAt: number;
  title: string;
  /** The link this download came from - powers "Re-preview". */
  sourceUrl: string;
  mediaType: MediaKind;
  platformId: PlatformId;
  platformName: string;
  /** Tailwind gradient classes, copied so the badge always matches. */
  platformAccent: string;
  /** Poster or first photo, shown as the row thumbnail. */
  thumbnail: string;
  /** What was downloaded, e.g. "1080p MP4", "Photo 2 (JPG)", "ZIP archive". */
  formatLabel: string;
  sizeLabel: string;
}

/** The localStorage key. Versioned so the shape can change safely later. */
export const HISTORY_STORAGE_KEY = "prismfetch.history.v1";

/** Newest entries are kept; anything past this is trimmed away. */
export const HISTORY_LIMIT = 30;

/**
 * Turns an epoch timestamp into "just now" / "4m ago" / "3h ago" / "2d ago".
 *
 * Safe for hydration: history is only ever read on the client (after mount),
 * so this never runs during server rendering and cannot cause a mismatch.
 */
export function formatRelativeTime(savedAt: number, now = Date.now()): string {
  const seconds = Math.max(0, Math.round((now - savedAt) / 1000));
  if (seconds < 45) return "just now";

  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;

  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;

  const days = Math.round(hours / 24);
  if (days < 7) return `${days}d ago`;

  const weeks = Math.round(days / 7);
  return `${weeks}w ago`;
}

/** Stand-in poster for a video whose source publishes no thumbnail. */
const NO_POSTER = makePoster({
  width: 1280,
  height: 720,
  from: "#070b1c",
  to: "#1f1b4d",
  glow: "#22d3ee",
  label: "", // the play button sits where the text would be
});

/** The best poster for any media. Never empty, so it is safe as an <img> src. */
export function thumbnailFor(media: MediaItem): string {
  return media.type === "video"
    ? media.thumbnail || NO_POSTER
    : media.photos[0].src;
}
