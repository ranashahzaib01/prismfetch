# PrismFetch — Architecture

A guide to *why* the files are arranged the way they are, how data moves through
the app, and the exact TypeScript contract a real backend must satisfy.

---

## 1. Guiding principles

1. **One source of truth for state.** `app/page.tsx` is the only component that
   holds application state. Every other component receives props and reports
   back through callbacks. This makes each component trivially testable and
   means there is exactly one place to look when behaviour is wrong.
2. **One source of truth for shape.** `data/mockMedia.ts` owns every type the
   UI understands. Components never invent fields.
3. **The mock layer is swappable, not woven in.** Exactly one function
   (`resolveMockResponse`) stands between the UI and a real API. Replacing it
   is the whole integration.
4. **Styling lives in CSS, variants live in Tailwind.** Reusable surfaces
   (`.glass`, `.glass-strong`, `.glass-interactive`, `.btn-glow`) are real CSS
   classes in `app/globals.css`; layout and spacing are Tailwind utilities in
   the JSX. Nothing is duplicated.
5. **Every timer is owned and released.** Any component that starts a
   `setTimeout` also clears it in a `useEffect` cleanup.

---

## 2. Folder structure, and what each layer is allowed to do

```
app/         Routing, global styling, page composition, state
components/  Presentation. Props in, callbacks out. No data fetching.
data/        Types, constants and the resolver. No React, no JSX.
hooks/       Reusable stateful behaviour. No markup.
lib/         Framework-free browser helpers. No React, no JSX.
backend/     Python FastAPI + yt-dlp service. Optional; its own README.
```

### `app/`

| File | Responsibility |
|---|---|
| `layout.tsx` | Loads **Inter** via `next/font/google` (self-hosted, preloaded, zero layout shift), declares SEO metadata + viewport theme colour, imports `globals.css`, and renders the three fixed background orbs. Server component. |
| `globals.css` | The whole visual language: Tailwind v4 `@theme` tokens, the obsidian base, the animated gradient mesh (`body::before`), the faint grid (`body::after`), the four glass utilities, the shimmer/reveal/orb-drift keyframes, and the `prefers-reduced-motion` opt-out. |
| `page.tsx` | The orchestrator. Owns `url`, `media`, `status`, `errorMessage` and `toasts`; implements `handleFetch` and `notify`; composes the hero, downloader, result area, How-It-Works and footer. Client component. |

### `components/`

| Component | Responsibility | Owns state? |
|---|---|---|
| `Navbar.tsx` | Floating frosted pill, logo, anchor links, mobile sheet, accent cycling, History button + count badge. | Local UI only (`menuOpen`, `scrolled`, `accentIndex`) |
| `DownloaderBox.tsx` | Single Link / Batch Queue toggle, URL field + clear button, live platform pill, clipboard paste with fallback, Fetch button, batch textarea + status chips, quick-test buttons, platform badges. Exposes `focus()` via its ref. | Local UI only (`focused`, `mode`, `batchText`) |
| `MediaPreview.tsx` | Switches on `media.type` and renders `VideoPreview` or `CarouselPreview`. Hosts every download button, the cover-thumbnail action, the copy-caption action, the audio bitrate selector and photo selection. | Modal/select state + the download hook |
| `HistoryDrawer.tsx` | Slide-over list of completed downloads with Re-preview / Delete / Clear All. Escape + scroll lock. | None (controlled) |
| `PlatformsGrid.tsx` | 1/2/3-column showcase of `SUPPORTED_PLATFORMS` with capability chips; a card previews that platform's sample. | None |
| `FaqSection.tsx` | Five-item accordion, one panel open at a time. | `openId` |
| `lib/api.ts` | The only module that knows the backend exists: health probe, extract, and download-URL builders. | None (pure functions) |
| `MediaModal.tsx` | Shared zoom/lightbox shell: backdrop click, X button, Escape key, body scroll lock. | None (controlled) |
| `ProgressBar.tsx` | Renders one `{ phase, progress }` pair as a shimmer bar with status text. | None (pure) |
| `LoadingSkeleton.tsx` | Glass placeholder shaped like the real video card. | None (pure, server component) |
| `HowItWorks.tsx` | Three glass step cards. | None (pure, server component) |
| `Toast.tsx` | Renders the toast stack. | None (controlled) |
| `Footer.tsx` | Brand, quick links, developer credit, `mailto:` link, copyright. Also the `#contact` anchor target. | None (server component) |

### `hooks/useDownloadProgress.ts`

A keyed progress machine. Every simulated download is identified by a string
key — a `VideoFormat.id`, a `PhotoItem.id`, or the literal `"zip"` — so an
arbitrary number of downloads can run concurrently, each with its own bar.

```
startDownload(key)
   └─ phase: "preparing"   (520 ms pause → "Preparing your download...")
        └─ phase: "downloading"  (uneven 0→100 walk, bigger steps early)
             └─ phase: "done"    ("Download complete (demo)" + onComplete())
```

Safety guarantees:

- Every `setTimeout` id is registered in a `Set` held in a ref; the unmount
  cleanup clears all of them at once.
- A `mounted` ref short-circuits any callback that fires after teardown.
- An `activeKeys` ref prevents double-starting the same key, **without**
  making `startDownload` depend on the rapidly-changing `jobs` object (which
  would otherwise recreate the callback on every tick).

---

## 3. Data flow

```
          user types / pastes / clicks a badge
                        │
                        ▼
            DownloaderBox  ──onUrlChange──►  page.tsx  (url state)
                        │
                     onFetch(url, forceKind?)
                        │
                        ▼
              page.tsx: handleFetch()
                 status = "loading"      ──►  <LoadingSkeleton />
                        │
                        ▼
        data/mockMedia.ts: resolveMockResponse(url)
                        │
         ┌──────────────┴──────────────┐
         ▼                             ▼
  { ok: false, error }           { ok: true, media }
         │                             │
  status = "error"              status = "ready"
  inline error card             <MediaPreview media={media} />
  + error toast                         │
                            ┌───────────┴───────────┐
                            ▼                       ▼
                     media.type==="video"   media.type==="carousel"
                       VideoPreview            CarouselPreview
                            │                       │
                   useDownloadProgress      useDownloadProgress
                            │                       │
                       <ProgressBar/>          <ProgressBar/>
```

### Notes on correctness

- **Stale-response guard.** `handleFetch` increments a `requestId` ref and
  discards any response whose id is no longer the newest. Clicking several
  platform badges in quick succession can therefore never produce flicker or a
  wrong preview.
- **Toast queue.** Toasts are capped at three (`prev.slice(-2)`) and use an
  incrementing counter for ids rather than `Date.now()`, which can collide
  inside a single millisecond.
- **Anchor offsets.** `scroll-padding-top: 6rem` on `html` plus `scroll-mt-24`
  on each target means the sticky navbar never covers a section heading.

### The batch queue

Batch mode processes URLs **sequentially**, not in parallel. That is
deliberate: it mirrors what a rate-limited extractor backend would require,
and it keeps the chip list readable as each row moves through its states.

```
textarea  --parseBatchInput()-->  string[]
                                     |
                      page.handleQueueBatch(urls)
                                     |
            for each url, one at a time:
              status "queued"  ->  "fetching"
                    |                  |
                    |          resolveMockResponse(url)
                    |                  |
                    +---->  "ready" (media attached)  or  "failed" (error)
                                     |
                      first "ready" item auto-previews
                      any "ready" chip is clickable
```

`parseBatchInput()` trims each line and drops blanks and duplicates, so the
queue never contains noise.

### Download history

```
MediaPreview: a download finishes
        |
   onDownloadComplete({ media, formatLabel, sizeLabel })
        |
   page.handleDownloadComplete  ->  useDownloadHistory().addEntry()
        |
   writeEntries()  ->  localStorage  +  emitChange()
        |
   useSyncExternalStore re-renders Navbar badge AND HistoryDrawer
```

`useDownloadHistory` is built on **`useSyncExternalStore`**, with a store held
at module scope. This is the part most worth understanding:

| Concern | How it is handled |
|---|---|
| Hydration | `getServerSnapshot()` returns a single frozen `EMPTY_ENTRIES` array on the server and for the first client render. React swaps in the real value only after hydration, so server and client HTML always match. |
| Snapshot identity | `getSnapshot()` must return the **same object reference** when nothing changed, or `useSyncExternalStore` loops forever. That is why the cache is an explicit module variable and why `EMPTY_ENTRIES` is shared rather than a fresh `[]`. |
| Cascading renders | No `setState` runs inside an effect, which also satisfies the React compiler's `react-hooks/set-state-in-effect` rule. |
| Cross-tab sync | `subscribe()` listens for the `storage` event, drops the cache and re-emits, so two open tabs never disagree. |
| Storage failures | Every read and write is inside `try/catch`; a thrown quota or privacy error degrades to in-memory-only, never a crash. |
| Corrupt data | The parsed array is filtered against the `HistoryEntry` shape, so a hand-edited or stale localStorage value is ignored rather than rendered. |

### Keyboard shortcuts

Registered once in `app/page.tsx` with a single `keydown` listener that is
removed on unmount:

| Keys | Handled by |
|---|---|
| `Ctrl`/`Cmd` + `K` | `page.tsx` -> `downloaderRef.current.focus()`. `DownloaderBox` exposes `focus()` through `useImperativeHandle`, and focuses the input or the textarea depending on its current mode. |
| `Escape` | `page.tsx` closes the History drawer. `MediaModal` and `HistoryDrawer` **also** handle Escape themselves, because they own the body scroll lock and must restore it on the same tick. Both paths are idempotent. |

---

## 3b. The backend seam

The whole point of the `MediaItem` contract is this: swapping mocks for a real
extractor touches **one module**, `lib/api.ts`. No component changed shape when
the backend arrived - they changed only to gain an `apiMode` prop.

```
                 apiMode === "live"            apiMode === "demo"
                        │                             │
app/page.tsx            ▼                             ▼
  resolveOne()   lib/api.extractMedia()      resolveMockResponse()
                        │                             │
                 POST /api/extract              in-memory mocks
                        │                             │
                 backend/main.py                      │
                        │                             │
                 backend/extractor.py                 │
                  build_media_item()                  │
                        │                             │
                        └──────────▶ MediaItem ◀──────┘
                                         │
                                   identical render
```

### Three-tier extraction

`main.load_media()` returns one yt-dlp-shaped info dict whichever tier found the
media, so `build_media_item()` and `/api/download` have a single input format.

| Tier | Where | Finds |
|---|---|---|
| 1 | `_direct_file_info()` | A link whose Content-Type (or extension) is a video or image |
| 2 | `_extract_info()` | Anything yt-dlp can read, generic extractor included |
| 3 | `_page_info()` + `webpage.py` | OpenGraph / Twitter / `<video>` tags; at most 2 MB of HTML in 10 s |

Plain files use the format ids `direct` and `direct-mp3`, which `/api/download`
fetches itself instead of passing to yt-dlp.

There is no domain allow-list, so SSRF safety rests on two checks:
`assert_safe_url()` on the link and every redirect, and `guarded_network()`, which
refuses non-public addresses at the moment of connecting, inside yt-dlp too.
Anything that would connect outside Python (ffmpeg fetching URLs, rtmpdump,
curl_cffi) is switched off. **Do not install `curl_cffi`** expecting it to work.

### Who decides the mode

`app/page.tsx` owns `apiMode: "checking" | "live" | "demo"`. One probe on
mount sets it; one rule changes it afterwards:

| Situation | Behaviour | Why |
|---|---|---|
| `/api/health` answers | `live`, with a toast naming the yt-dlp version | The buttons now produce real files - that is worth announcing |
| `/api/health` fails | `demo`, **silently** | No backend is the normal state for a fresh clone, not an error |
| Backend answers but rejects the link | Show ITS message, stay `live` | A real verdict about this link. Quietly substituting a mock would be a lie |
| Backend unreachable mid-fetch | Flip to `demo`, say so once, resolve from mocks | The app keeps working if the API dies under it |

That third row is the one worth remembering: **unreachable and "no" are
different answers**, and `ExtractResult.offline` is the flag that keeps them
apart.

### Pre-formatted strings, and why

`backend/extractor.py` produces every display string server-side -
`sizeLabel`, `durationLabel`, `stats.views`, `stats.uploaded`. The frontend
does no number formatting and no date maths anywhere.

That is not a style preference. `"3 weeks ago"` computed in the browser
depends on the client clock and locale, so server-rendered and client-rendered
HTML could differ and React would report a hydration mismatch. Formatting once,
on the server, removes the whole class of bug.

### Two things the backend had to solve

**Portrait video.** yt-dlp reports `height: 1920` for a 1080p TikTok clip, so
a rung built from `height` would be labelled "1920p" and a selector of
`height<=1080` would match nothing. `_short_side()` uses `min(width, height)`,
which is 1080 in both orientations, and the selector constrains `width` for
portrait sources. Rungs are also labelled with the resolution the user will
actually *receive*, never the one requested - so a 720p-only source never
shows a 480p button that cannot resolve.

**Cross-origin covers.** In demo mode the poster is an inline SVG data-URI, so
the browser can paint it to a canvas and export a JPEG locally. A real CDN
thumbnail is cross-origin: painting it **taints the canvas** and `toDataURL()`
throws. Live mode therefore fetches the cover through `/api/download?type=cover`
instead, which needs no CORS cooperation from the CDN.

### Downloads: anchor, not Blob

`startLiveDownload` in `hooks/useDownloadProgress.ts` builds an `<a>` and
clicks it. A `fetch()` into a Blob would hold an entire 200 MB video in memory
before the user could save it; an anchor streams to disk and keeps the
browser's native progress and resume behaviour.

The honest consequence is encoded in the UI: live jobs carry `mode: "live"` and
`ProgressBar` shows **no percentage** for them, because this code cannot
observe a transfer the browser owns. Inventing a number would be a lie, and
"Download complete (demo)" on a real file would be a worse one.

### Security boundary

`assert_safe_url()` in `backend/main.py` runs before every URL is touched -
including URLs that came back from yt-dlp, not just those the user typed.
Without it the service is an open SSRF proxy. It rejects non-`http(s)` schemes
and any host resolving to a loopback, private, link-local, multicast or
reserved address; **one** private answer from a multi-address hostname fails the
whole check, which closes the DNS-rebinding variant.

Per-request temp directories are removed by a `BackgroundTasks` task after the
response is sent, and immediately on the error path - because FastAPI builds
its own response for an exception and that response does not carry our
background tasks.

---

## 4. The TypeScript contract

Everything below lives in `data/mockMedia.ts`. A backend that returns JSON
matching `MediaItem` drops in with **zero UI changes**.

```ts
type PlatformId =
  | "youtube" | "instagram" | "tiktok"
  | "facebook" | "twitter"  | "pinterest"
  | "linkedin" | "reddit"
  | "web";                  // any other site, named after its domain

type MediaKind = "video" | "carousel";

interface PlatformInfo {
  id:        PlatformId;   // machine id
  name:      string;       // badge label, e.g. "X (Twitter)"
  domains:   string[];     // host fragments for detectPlatform()
  sampleUrl: string;       // demo link loaded by the badge
  accent:    string;       // Tailwind gradient classes for the pill
  demoKind:  MediaKind;    // which demo payload this platform shows
}

interface VideoFormat {
  id:        string;          // React key AND progress-bar key — must be unique
  label:     string;          // "1080p MP4" | "MP3 Audio"
  quality:   string;          // "1080p" | "320 kbps"
  container: "mp4" | "webm" | "mov" | "mp3";
  sizeLabel: string;          // PRE-FORMATTED, e.g. "148.6 MB"
  kind:      "video" | "audio";
}

interface PhotoItem {
  id:        string;   // React key AND progress-bar key
  index:     number;   // 1-based, rendered as the corner badge
  src:       string;   // data-URI in demo mode, CDN URL in production
  width:     number;   // intrinsic size — reserves space, prevents CLS
  height:    number;
  sizeLabel: string;   // PRE-FORMATTED, e.g. "2.8 MB"
  alt:       string;   // accessible description
}

interface MediaBase {
  id:           string;
  sourceUrl:    string;       // the URL the user pasted
  platform:     PlatformInfo;
  title:        string;
  author:       string;
  authorHandle: string;       // "@handle"
  stats: {                    // ALL pre-formatted for display
    views:    string;         // "2.4M views"
    likes:    string;         // "184K likes"
    uploaded: string;         // "3 weeks ago"
  };
}

interface VideoMedia extends MediaBase {
  type:          "video";
  thumbnail:     string;
  durationLabel: string;      // "12:48"
  formats:       VideoFormat[];
}

interface CarouselMedia extends MediaBase {
  type:   "carousel";
  photos: PhotoItem[];
}

type MediaItem = VideoMedia | CarouselMedia;

type FetchResult =
  | { ok: true;  media: MediaItem }
  | { ok: false; error: string };

/* ---- Added for the batch queue, audio bitrates and history ---- */

interface AudioQuality {
  id: "320" | "192" | "128";
  label: string;       // "320 kbps"
  sizeLabel: string;   // size at this bitrate
}

type BatchStatus = "queued" | "fetching" | "ready" | "failed";

interface BatchItem {
  id:      string;
  url:     string;
  status:  BatchStatus;
  media?:  MediaItem;  // present once status === "ready"
  error?:  string;     // present once status === "failed"
}

interface HistoryEntry {
  id:             string;
  savedAt:        number;      // epoch ms, for the relative timestamp
  title:          string;
  sourceUrl:      string;      // powers "Re-preview"
  mediaType:      MediaKind;
  platformId:     PlatformId;
  platformName:   string;
  platformAccent: string;      // copied, so an old row still looks right
  thumbnail:      string;
  formatLabel:    string;      // "1080p MP4" | "Photo 2 (JPG)" | "ZIP archive (2 photos)"
  sizeLabel:      string;      // may be "" where a size is meaningless
}
```

`PlatformInfo` also gained two display fields used by `PlatformsGrid`:
`blurb` (the one-line description) and `formatChips` (`["MP4", "MP3", ...]`).

A `HistoryEntry` is deliberately **self-contained** - it copies the title,
poster and platform colours instead of referencing `MOCK_MEDIA`. An entry
saved today therefore still renders correctly after the mock data changes or a
real backend replaces it.

### Contract rules

1. **`type` is the discriminant.** `media.type === "video"` narrows to
   `VideoMedia`; anything else narrows to `CarouselMedia`. Never add a third
   variant without updating the switch in `MediaPreview.tsx`.
2. **All display strings arrive pre-formatted.** `sizeLabel`, `durationLabel`
   and `stats.*` are rendered verbatim. Number formatting, byte conversion and
   relative dates are the **backend's** job — the UI performs no `Intl` work,
   which also keeps server and client markup identical during hydration.
3. **`id` fields must be unique within a payload.** They double as React keys
   *and* as progress-bar keys in `useDownloadProgress`.
4. **Errors are human-readable sentences.** `FetchResult.error` goes straight
   into the error card and a toast, unmodified.

---

## 5. Helper functions

| Function | Contract |
|---|---|
| `detectPlatform(url)` | Returns `PlatformInfo \| null`; a complete but unlisted host gives a generic `web` entry. Deliberately tolerant: strips the protocol and `www.`, takes the host up to the first `/`, and matches exact host or subdomain. Works on half-typed URLs, which is what the live pill needs. |
| `looksLikeUrl(url)` | Cheap shape check used before a fetch is attempted. |
| `resolveMockResponse(url, opts)` | The seam. Sleeps `opts.delayMs ?? 1100` ms so the skeleton is visible, validates, then returns a `FetchResult`. `opts.forceKind` is how the two quick-test buttons force a video or a carousel regardless of the platform. |
| `makePoster({...})` | Builds a gradient SVG and returns it as a URI-encoded `data:` URL. Demo images therefore never 404, never block first paint, and work offline. |

---

## 6. Styling system

### Tokens — `@theme` in `globals.css`

Tailwind v4 has no `tailwind.config.js`; tokens are declared in CSS and become
utilities automatically.

| Token | Value | Notes |
|---|---|---|
| `--color-obsidian` | `#060813` | Page base |
| `--color-prism-cyan` | `#22d3ee` | Overwritten at runtime by the navbar |
| `--color-prism-indigo` | `#6366f1` | ″ |
| `--color-prism-purple` | `#a855f7` | ″ |
| `--radius-glass` | `1.25rem` | Shared panel radius |
| `--font-sans` | `var(--font-inter), …` | Bridged from `next/font` |

Because the accent colours are **CSS custom properties on `<html>`**, the
navbar's theme indicator can retint `.btn-glow`, `.text-prism` and every orb
by setting three properties — no React tree re-render, no flash.

### Surfaces

| Class | Use |
|---|---|
| `.glass` | Standard frosted panel: `blur(22px)`, 10% white rim, inset highlight. |
| `.glass-strong` | Hero / modal / footer surfaces: `blur(34px)`, brighter rim, deeper shadow. |
| `.glass-interactive` | `.glass` + hover lift, cyan border glow and active press. |
| `.btn-glow` | Primary CTA: cyan→indigo→purple gradient with a live glow and disabled styling. |
| `.navbar-floating` | The scrolled navbar: `rgba(10,14,31,0.55)` tint + `blur(22px)`, rounded as a floating pill, with a glowing gradient underline drawn by `::after`. The low alpha is the point - the page must read *through* the bar. |
| `.accordion-panel` | FAQ open/close, animating `grid-template-rows` from `0fr` to `1fr` (the only pure-CSS way to transition to natural height). |
| `.animate-slide-in` / `.animate-fade-in` | The History drawer panel and its backdrop. |
| `.shimmer` | The travelling light sweep layered over an active progress bar. |
| `.reveal` | 0.6 s entrance (fade + rise + subtle scale). |
| `.text-prism` | Gradient-clipped text. |
| `.orb` | One soft, drifting background orb. |

### Responsiveness

- **Overflow is clipped at the root.** `html, body { max-width: 100%; overflow-x: clip }`
  guarantees the orbs — which intentionally sit outside the viewport — can
  never create a horizontal scrollbar. `clip` is used rather than `hidden` so
  `position: sticky` on the navbar keeps working.
- **Every flex child that holds text carries `min-w-0`,** which is what stops a
  long pasted URL from forcing a row wider than the screen.
- **`.break-url`** (`word-break: break-all; overflow-wrap: anywhere`) is applied
  wherever a raw URL or email is printed.
- **Carousel grid:** `grid-cols-1 md:grid-cols-2 lg:grid-cols-4`, exactly as
  specified.
- **Controls stack vertically below `sm`** and sit inline from `lg` up, so the
  URL bar is never cramped.

---

## 7. Accessibility

- Landmarks: `<header>`, `<nav aria-label>`, `<main>`, `<footer>`, `<section>`.
- Every icon-only button has an `aria-label`.
- Progress bars expose `role="progressbar"` with `aria-valuenow/min/max`, inside
  an `aria-live="polite"` region.
- Modals use `role="dialog"` + `aria-modal`, close on Escape, and restore the
  body's original `overflow` value on teardown.
- The loading state sets `aria-busy="true"`.
- `:focus-visible` is styled globally with a cyan ring.
- All motion is disabled under `prefers-reduced-motion: reduce` while the
  design itself is preserved.
- The FAQ uses real `<button>` headings with `aria-expanded` / `aria-controls`,
  and each panel is a `role="region"` tied back with `aria-labelledby`.
- The mode toggle is a `role="tablist"` with `aria-selected`; the photo
  checkboxes and the audio bitrate buttons expose `aria-pressed`.
- `<body>` carries `suppressHydrationWarning` so DOM-mutating browser
  extensions cannot produce a false hydration error. It is scoped to that
  element's own attributes and hides nothing in the component tree.

---

## 8. Where to make common changes

| I want to… | Edit |
|---|---|
| Add a platform | `SUPPORTED_PLATFORMS` in `data/mockMedia.ts` — the badge row, detection and sample link all follow automatically. |
| Add a video quality | `DEMO_VIDEO_FORMATS` in `data/mockMedia.ts`. |
| Change the download timing | `hooks/useDownloadProgress.ts` (`520` ms prepare delay, step sizes, tick interval). |
| Retune the glass look | The `@layer utilities` block in `app/globals.css`. |
| Change accent presets | The `ACCENTS` array in `components/Navbar.tsx`. |
| Edit the three steps | The `STEPS` array in `components/HowItWorks.tsx`. |
| Update contact details | The `DEVELOPER` object in `components/Footer.tsx`. |
| Edit the FAQ | The `FAQ_ITEMS` array in `components/FaqSection.tsx`. |
| Change the platform blurbs or chips | `SUPPORTED_PLATFORMS` in `data/mockMedia.ts` - `PlatformsGrid` follows automatically. |
| Add or retune audio bitrates | `AUDIO_QUALITIES` in `data/mockMedia.ts`. |
| Change the batch sample links | `SAMPLE_BATCH_URLS` in `data/mockMedia.ts`. |
| Change how much history is kept | `HISTORY_LIMIT` in `data/mockMedia.ts`. Bumping `HISTORY_STORAGE_KEY` safely retires an old shape. |
| Add a keyboard shortcut | The single `keydown` effect in `app/page.tsx`. |
| Move the backend URL | `.env.local` (`NEXT_PUBLIC_API_URL`), and `ALLOWED_ORIGINS` in `backend/.env`. |
| Change how a yt-dlp field maps to the UI | `backend/extractor.py` - nothing else reads yt-dlp. |
| Feature a platform (others already work) | `PLATFORMS` in `backend/platforms.py` **and** `SUPPORTED_PLATFORMS` in `data/mockMedia.ts`; widen `PlatformId`. |
| Change the download size cap | `MAX_FILE_SIZE_MB` in `backend/.env`. |
| Go live with a real API | `handleFetch` in `app/page.tsx` — one function. See README. |

---

Designed and developed by **Rana Shahzaib** — <ranaofficial007@gmail.com>
