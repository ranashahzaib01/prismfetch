# PrismFetch

**All-in-One Social Media Video & Photo Downloader** — a fast, fully responsive,
glassmorphic front-end built with **Next.js (App Router)**, **TypeScript**,
**Tailwind CSS v4** and **lucide-react**.

> **Demo build.** PrismFetch currently ships with a complete, fully interactive
> mock layer: every button, badge, modal and progress bar works, but no file is
> actually downloaded. The data contract is designed so that a real Python
> backend (FastAPI + `yt-dlp`) can be plugged in **without touching a single UI
> component** — see [Connecting a real backend](#connecting-a-real-python-backend).

---

## Features

| | |
|---|---|
| **Paste & detect** | Live platform auto-detection while you type or paste, shown as a coloured pill. |
| **Clipboard paste** | One-tap `navigator.clipboard.readText()` with a graceful sample-URL fallback when the browser blocks clipboard access. |
| **Any public link** | Eight featured networks (YouTube, Instagram, TikTok, Facebook, X, Pinterest, LinkedIn, Reddit) have a badge with a sample link. Any other public page or direct media file is detected as video or photo automatically. |
| **Video preview** | Poster, title, creator, view/like/date stats, duration badge, zoom-and-play modal. |
| **Four video formats** | 1080p MP4, 720p MP4, 480p MP4 and MP3 audio, each with its **own independent** simulated progress bar. |
| **Photo carousels** | Responsive grid (1 col mobile → 2 tablet → 4 desktop) with index badges, lightbox zoom, per-photo **Download JPG**, and a glowing **Download All (ZIP)** button. |
| **Glassmorphism** | Obsidian `#060813` base, animated cyan/indigo/purple gradient mesh, soft floating orbs, `backdrop-filter: blur(22px)` frosted panels, luminous borders. |
| **Live theming** | The navbar theme indicator cycles three accent presets by rewriting CSS custom properties — no re-render, no flash. |
| **Zero broken controls** | Every anchor, badge, modal, clear button and progress bar is wired up. All intervals/timers are cleared on unmount. |
| **Fully responsive** | No horizontal overflow on phones, tablets or desktops (`overflow-x: clip` guards the background orbs). |
| **History drawer** | Completed downloads are saved to `localStorage` and listed in a frosted slide-over with thumbnail, platform badge, format, size and relative time, plus Re-preview / Delete / Clear All. |
| **Batch queue** | A Single Link / Batch Queue toggle. Paste many URLs (one per line), queue them, and watch each move Queued -> Fetching -> Ready. Click any Ready chip to preview it. |
| **Cover thumbnail (real)** | "Download Cover Thumbnail (JPG)" converts the poster with a canvas and saves a genuine JPEG - the one action in the demo that produces a real file. |
| **Copy caption** | One tap copies the post title/caption, with a toast confirming whether the clipboard accepted it. |
| **Audio bitrates** | The MP3 row offers 320 / 192 / 128 kbps; the size and the progress bar key update with the choice. |
| **Photo selection** | A "Select Photos" toggle adds checkboxes so the ZIP bundles only the ticked images - or everything when the toggle is off. |
| **Keyboard shortcuts** | `Ctrl`/`Cmd` + `K` focuses the URL field (or the batch textarea); `Escape` closes any modal or the History drawer. |
| **Real backend, optional** | A FastAPI + yt-dlp service in `backend/` returns genuine metadata and streams real files. The UI detects it automatically and shows a **Live API** / **Demo Mode** pill; with no backend running, everything still works from the mocks. |
| **Accessible** | Semantic landmarks, ARIA labels on every icon button, `role="progressbar"` with live values, Escape-to-close modals, visible focus rings, `prefers-reduced-motion` support. |

---

## Running it in VS Code

```bash
# 1. Install dependencies (once)
npm install

# 2. Start the live preview
npm run dev
```

Then open **<http://localhost:3000>**.

Other scripts:

```bash
npm run build   # production build — must finish with zero errors
npm start       # serve the production build
npm run lint    # ESLint (flat config, Next.js 16 rule sets)
```

**Recommended VS Code extensions**

- *Tailwind CSS IntelliSense* — autocompletes the custom `.glass*` utilities
- *ESLint*
- *Prettier*

---

## Folder tree

```
PrismFetch/
├── app/
│   ├── globals.css           # Glass utilities, gradient mesh, orbs, keyframes
│   ├── layout.tsx            # Root layout: Inter font, SEO metadata, orbs
│   └── page.tsx              # Page orchestrator + ALL application state
├── components/
│   ├── Navbar.tsx            # Floating frosted pill, History button, accents
│   ├── DownloaderBox.tsx     # Single-link bar OR batch queue, badges, tests
│   ├── MediaPreview.tsx      # Switches on media.type → video card / photo grid
│   ├── MediaModal.tsx        # Shared zoom + lightbox modal (Esc, scroll lock)
│   ├── HistoryDrawer.tsx     # Slide-over list of completed downloads
│   ├── PlatformsGrid.tsx     # 3-column showcase; a card loads that sample
│   ├── FaqSection.tsx        # Five-item frosted accordion
│   ├── ProgressBar.tsx       # Shimmer progress bar used by every download
│   ├── LoadingSkeleton.tsx   # Glass placeholder shown while resolving
│   ├── HowItWorks.tsx        # Three-step glass cards
│   ├── Toast.tsx             # Toast notification stack
│   └── Footer.tsx            # Credits, mailto link, quick links, copyright
├── data/
│   └── mockMedia.ts          # ⭐ THE DATA CONTRACT + mocks + helpers
├── hooks/
│   ├── useDownloadProgress.ts# Simulated downloads with guaranteed cleanup
│   └── useDownloadHistory.ts # localStorage history via useSyncExternalStore
├── lib/
│   ├── clientActions.ts      # Clipboard copy + canvas → real JPEG download
│   └── api.ts                # ⭐ The ONLY file that knows the backend exists
├── backend/                  # Python FastAPI + yt-dlp service (optional)
│   ├── main.py               # Routes, CORS, URL safety, downloads, cleanup
│   ├── extractor.py          # yt-dlp info dict → the MediaItem contract
│   ├── platforms.py          # Python mirror of SUPPORTED_PLATFORMS
│   ├── requirements.txt
│   ├── .env.example          # → copy to backend/.env
│   └── README.md             # Backend setup, ffmpeg, endpoints, security
├── .env.local.example        # → copy to .env.local to move the API URL
├── ARCHITECTURE.md           # Deep dive: data flow + backend integration
├── README.md                 # You are here
├── eslint.config.mjs
├── next.config.ts
├── postcss.config.mjs
├── tsconfig.json
└── package.json
```

---

## Keyboard shortcuts

| Keys | Action |
|---|---|
| `Ctrl` + `K` / `Cmd` + `K` | Focus the URL field (or the batch textarea in Batch Queue mode) |
| `Escape` | Close the open modal, lightbox, or the History drawer |
| `Enter` | Submit the URL in Single Link mode |

---

## Download history & privacy

Completed downloads are appended to a `localStorage` key (`prismfetch.history.v1`,
capped at 30 rows). Nothing is sent anywhere.

The hook behind it, `hooks/useDownloadHistory.ts`, is built on
`useSyncExternalStore` rather than `useState` + `useEffect`. That matters for
three reasons:

1. **No hydration mismatch.** `getServerSnapshot` returns a frozen empty array
   on the server and for the first client render; React swaps in the real
   stored value only after hydration completes.
2. **No `setState` inside an effect**, so there are no cascading renders (the
   React compiler's `react-hooks/set-state-in-effect` rule flags that pattern).
3. **Cross-tab sync** comes free via the `storage` event - clearing history in
   one tab updates the Navbar count badge in every other open tab.

Every `localStorage` call sits inside `try/catch`, because reading or writing
it throws in private-browsing mode, when the quota is full, or when a browser
blocks storage outright.

---

## A note on the dev overlay

If the Next.js dev overlay ever shows an issue reading
*"A tree hydrated but some attributes of the server rendered HTML didn't
match"* and the diff points at an attribute on `<body>` such as
`cz-shortcut-listen`, `data-new-gr-c-s-check-loaded` or `data-lt-installed`,
that is a **browser extension** (ColorZilla, Grammarly, LanguageTool, a
password manager) mutating the DOM before React hydrates.

`app/layout.tsx` carries `suppressHydrationWarning` on `<body>` for exactly
this reason. The flag is scoped one level deep - it silences mismatches in
that element's own attributes and nothing else, so genuine mismatches inside
your components are still reported.

---

## The Python backend (FastAPI + yt-dlp)

PrismFetch ships with a real extraction service in `backend/`. The frontend
works **with or without it**:

| | Demo Mode | Live API |
|---|---|---|
| When | No backend reachable | `GET /api/health` answered |
| Previews | Six built-in mock posts | Real metadata from yt-dlp |
| Progress bars | Simulated 0-100% | Browser's own download, no invented % |
| Downloads | Nothing is written (except the cover thumbnail, which is a real canvas-generated JPEG) | Real files streamed from the backend |
| Pill in the downloader | amber **Demo Mode** | green **Live API** |

The switch is automatic. The page probes `/api/health` on load, and if the
backend disappears mid-session the next fetch falls back to the mocks and says
so. **No configuration is needed to try the app** - clone it, `npm run dev`,
and everything works in Demo Mode.

### Any public link: three tiers

Short links are followed first, with every hop checked. Then the backend looks
for media in this order and stops at the first hit:

1. **Direct file** - the link itself is a video or image.
2. **yt-dlp** - 1,700+ sites, plus players embedded in ordinary pages.
3. **Page tags** - `og:video`, `og:image`, `twitter:image`, `<video>`. This is
   how photo posts (LinkedIn, blogs) work.

"Any public link" has limits: posts behind a sign-in, DRM-protected videos and
sites that block servers (Dailymotion, Threads, often Reddit and Vimeo) return a message
instead. Page tags usually list only the first photo of a multi-photo post.

### Run the full stack

Two terminals, from the project root.

**Terminal 1 - backend**

```powershell
cd backend
python -m venv .venv                 # first time only
.venv\Scripts\Activate.ps1
pip install -r requirements.txt      # first time only
Copy-Item .env.example .env          # first time only
uvicorn main:app --reload --port 8000
```

**Terminal 2 - frontend**

```powershell
npm run dev
```

Open <http://localhost:3000>. The pill beside the Single Link / Batch Queue
toggle should read **Live API**. Interactive API docs are at
<http://localhost:8000/docs>.

Full backend setup, including ffmpeg and troubleshooting, is in
[`backend/README.md`](backend/README.md).

### Pointing the frontend somewhere else

```powershell
Copy-Item .env.local.example .env.local
```

```ini
NEXT_PUBLIC_API_URL=http://localhost:8000
```

With no `.env.local`, `npm run dev` already looks at `http://localhost:8000`, so
this file is only needed when the backend runs on another host or port. If you
change it, add the frontend's origin to `ALLOWED_ORIGINS` in `backend/.env` too,
or the browser will block the calls.

`NEXT_PUBLIC_` is required: Next.js only exposes variables to browser code when
the name carries that prefix, and this URL is read in the browser.

### Deploying to Vercel

`vercel.json` deploys both halves as one project with Vercel Services: Next.js at
`/` and FastAPI (`backend/main.py`) at `/api/*`. Leave `NEXT_PUBLIC_API_URL`
unset so production builds call their own domain. This also applies to a local
`npm run build` + `npm start`: set the variable before building if you want that
to reach `http://localhost:8000`.

Set `APP_PASSWORD` in the Vercel project's environment variables before
deploying. Without it the API refuses every request except `/api/health`. Never
use a `NEXT_PUBLIC_` name for it: those are published to the browser.

The Vercel runtime has no ffmpeg, so MP3 conversion returns `503` there and only
video files that already include sound are offered (Facebook HD / SD, for example).

### What runs where

```
 browser                    Next.js                 FastAPI              the internet
 ────────                   ───────                 ───────              ────────────
 paste a link  ──────────▶  lib/api.ts  ──POST──▶  /api/extract  ──▶  yt-dlp metadata
                                                        │
 MediaItem     ◀────────────────────────────────────────┘
 render preview
                                                   /api/download  ──▶  yt-dlp + ffmpeg
 click Download ───────── anchor to ───────────────▶     │
 browser saves the file  ◀──── streamed attachment ──────┘
```

The download is an ordinary anchor rather than a `fetch()` into a Blob, so a
200 MB video streams straight to disk instead of sitting in memory, and the
browser's own download UI shows progress. The trade-off: a server-side failure
appears in the browser's download list rather than as an in-app toast.

### Known conditions you may hit

These are platform and network realities, not bugs, and the API reports each
one with a specific message:

| What you see | What it means |
|---|---|
| `429` "prove it is not a bot" | The platform is challenging the **server's IP address**. Datacenter and VPN addresses get challenged far more than home connections. PrismFetch reports this rather than working around it. |
| `502` "TLS certificate could not be verified" | A corporate proxy, VPN, or antivirus HTTPS scanning sits between the server and the CDN. Trust that proxy's root certificate - never disable certificate verification. |
| `422` "private or needs a sign-in" | The post is not public. |
| `503` ffmpeg message | MP3 conversion needs ffmpeg. See `backend/README.md`. |
| `413` size message | The file is over `MAX_FILE_SIZE_MB` in `backend/.env`. |

### Security

The backend validates every URL before touching it, rejecting non-`http(s)`
schemes and any host resolving to a loopback, private, link-local, multicast or
reserved address. Without that check the service would be an open SSRF proxy.
CORS is an explicit allow-list. Details in `backend/README.md`.

## Legal note

Only download media you own or have the rights to use, and respect each
platform's Terms of Service. PrismFetch ships as a UI demonstration and
deliberately performs no downloading of its own.

---

## Credits

Designed and developed by **Rana Shahzaib** — <ranaofficial007@gmail.com>
