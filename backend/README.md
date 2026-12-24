# PrismFetch Backend — FastAPI + yt-dlp

The real extraction service behind the PrismFetch UI.

It answers with **exactly** the `MediaItem` shape defined in the frontend's
`data/mockMedia.ts`, so the interface works identically against the built-in
demo mocks or against this API — no component changes either way.

---

## Setup (Windows PowerShell)

Run every command from **inside the `backend/` folder**.

```powershell
# 1. Move into the backend folder
cd "F:\project rs\PrismFetch\backend"

# 2. Create a virtual environment (once)
python -m venv .venv

# 3. Activate it (every new terminal)
.venv\Scripts\Activate.ps1
```

> **If activation is blocked** with *"running scripts is disabled on this
> system"*, allow local scripts for your user once:
> ```powershell
> Set-ExecutionPolicy -Scope CurrentUser -ExecutionPolicy RemoteSigned
> ```
> Then run the activate command again. Your prompt should now start with
> `(.venv)`.

```powershell
# 4. Install the dependencies
pip install -r requirements.txt

# 5. Create your local config from the template
Copy-Item .env.example .env

# 6. Start the API
uvicorn main:app --reload --port 8000
```

Open <http://localhost:8000/docs> for the interactive Swagger UI, where you
can try every endpoint without touching the frontend.

### macOS / Linux

```bash
cd backend
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env
uvicorn main:app --reload --port 8000
```

---

## ffmpeg (optional, but strongly recommended)

ffmpeg is what makes **1080p downloads** and **MP3 conversion** possible.
YouTube serves high resolutions as separate video and audio streams that have
to be merged, and MP3 output is a transcode.

```powershell
winget install Gyan.FFmpeg
```

Then **close and reopen PowerShell** so the new `PATH` is picked up, and
restart uvicorn.

| ffmpeg | What works |
|---|---|
| Installed | Every resolution, merged correctly, plus MP3 at 320/192/128 kbps |
| Missing | Video still downloads — the selector drops merge-only branches and falls back to the best single progressive stream. MP3 returns a clear `503` telling you how to install ffmpeg. |

Check what the server sees at any time:

```powershell
curl http://localhost:8000/api/health
```

```json
{ "status": "ok", "ytdlp_version": "2026.xx.xx", "ffmpeg_available": true, "max_file_size_mb": 250 }
```

---

## Configuration — `backend/.env`

| Variable | Default | Meaning |
|---|---|---|
| `ALLOWED_ORIGINS` | `http://localhost:3000` | Comma-separated browser origins allowed through CORS. Add your LAN address to test from a phone. |
| `MAX_FILE_SIZE_MB` | `250` | Downloads larger than this are refused with `413` instead of being streamed. |

`.env` is git-ignored; `.env.example` is the committed template.

---

## Endpoints

### `GET /api/health`

Liveness and capability probe. The frontend calls this on load — a successful
reply flips the UI to **Live API**, anything else leaves it in **Demo Mode**.

### `POST /api/extract`

```jsonc
// request
{ "url": "https://www.youtube.com/watch?v=..." }
```

Returns a `MediaItem`: either `type: "video"` (with `thumbnail`,
`durationLabel` and a `formats[]` array) or `type: "carousel"` (with a
`photos[]` array).

| Status | When |
|---|---|
| `400` | Malformed URL, not `http(s)`, or a private/local address (see *Security*) |
| `422` | Valid link, but unsupported / private / removed / contains no media |
| `500` | Unexpected extractor failure |

### `GET /api/download`

Streams the real file back as an attachment, with
`Content-Disposition: attachment; filename="..."`.

| Query | Example | Result |
|---|---|---|
| `format_id` | `format_id=bestvideo[height<=720][ext=mp4]+bestaudio[ext=m4a]/...` | A video file |
| `type=mp3&bitrate=` | `type=mp3&bitrate=320` | Audio transcoded to MP3 (needs ffmpeg) |
| `type=image&index=` | `type=image&index=2` | One carousel photo |
| `type=zip&indexes=` | `type=zip&indexes=1,3` | Selected photos as a ZIP (all photos when `indexes` is omitted) |

Everything is written into a per-request temporary directory that is deleted
by a `BackgroundTasks` task once the response has been fully sent — and
deleted immediately if the request fails partway through.

> **Why `format_id` holds a selector, not a raw id like `137`:** a yt-dlp
> *format selector* lets the server merge the best video and audio for the
> requested height (which is how 1080p actually works on YouTube) and fall
> back automatically when ffmpeg is absent. The frontend treats
> `VideoFormat.id` as an opaque string, so this costs nothing.

---

## Security

`assert_safe_url()` runs before **every** URL is touched. Without it this
service would be an open SSRF proxy — anyone able to reach it could ask it to
fetch internal addresses and read the response back out.

It rejects:

- any scheme other than `http` / `https`
- `localhost`, `*.local`, and hostnames with no resolvable address
- hostnames resolving to **loopback, RFC1918 private, link-local (including
  the `169.254.169.254` cloud metadata endpoint), multicast or reserved** IPs

A hostname can resolve to several addresses, so **one** private answer fails
the whole check — that closes the DNS-rebinding variant where only one of two
answers is internal.

Beyond that: CORS is an explicit allow-list, only the six supported platforms
are accepted, and `MAX_FILE_SIZE_MB` caps what can be streamed.

---

## Files

| File | Role |
|---|---|
| `main.py` | The FastAPI app: routes, CORS, URL safety, downloads, cleanup |
| `extractor.py` | Maps yt-dlp's `info` dict onto the frontend's `MediaItem`. Every display string is pre-formatted here. |
| `platforms.py` | The Python mirror of `SUPPORTED_PLATFORMS` — the six supported platforms and `detect_platform()` |
| `requirements.txt` | Pinned-minimum dependencies |
| `.env.example` | Config template → copy to `.env` |

### Adding a seventh platform

`PlatformId` in the frontend is a **closed** union of six literals and
`accent` must be real Tailwind classes, so the backend cannot invent
platforms — unknown hosts get a clean `422`. To add one:

1. Add the row to `PLATFORMS` in `backend/platforms.py`.
2. Add the matching entry to `SUPPORTED_PLATFORMS` in `data/mockMedia.ts` and
   widen the `PlatformId` union.

Nothing else changes.

---

## Legal

Only download media you own or have the rights to use, and respect each
platform's Terms of Service.

---

Developed by **Rana Shahzaib** — <ranaofficial007@gmail.com>
