"""
backend/main.py
-----------------------------------------------------------------------------
The PrismFetch API: a thin, well-guarded FastAPI wrapper around yt-dlp.

Endpoints
    GET  /api/health    liveness + capability probe (yt-dlp version, ffmpeg)
    POST /api/extract   url -> MediaItem JSON (the frontend's exact contract)
    GET  /api/download  url + format -> the real file, streamed as an attachment

Design notes
    * The frontend is the source of truth for SHAPE. extractor.py maps yt-dlp
      onto `MediaItem` from data/mockMedia.ts, and platforms.py mirrors
      `SUPPORTED_PLATFORMS`. Nothing in the UI changes to go live.
    * Every request that takes a URL runs through `assert_safe_url()` first.
      Without it this service is an open SSRF proxy: anyone who can reach it
      could ask it to fetch http://localhost:8080 or a cloud metadata address
      and read the response back out.
    * yt-dlp is blocking and CPU/network heavy, so it is run in a worker
      thread via `run_in_threadpool`. Without that, one slow extraction would
      stall the entire event loop and every other request with it.
    * Downloads land in a per-request temporary directory that a FastAPI
      BackgroundTask deletes after the response has been fully sent.

Run it:
    uvicorn main:app --reload --port 8000
-----------------------------------------------------------------------------
"""

from __future__ import annotations

import ipaddress
import os
import re
import shutil
import socket
import tempfile
import zipfile
from pathlib import Path
from typing import Any, Literal, Optional
from urllib.parse import urlparse
from urllib.request import Request, urlopen

import yt_dlp
from dotenv import load_dotenv
from fastapi import BackgroundTasks, FastAPI, HTTPException, Query
from fastapi.concurrency import run_in_threadpool
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from extractor import AUDIO_BITRATES, build_media_item, looks_like_image
from platforms import PLATFORM_NAMES, detect_platform

# ---------------------------------------------------------------------------
# Configuration
# ---------------------------------------------------------------------------

# Load backend/.env if it exists. Never fails when the file is absent.
load_dotenv(Path(__file__).with_name(".env"))

ALLOWED_ORIGINS: list[str] = [
    origin.strip()
    for origin in os.getenv(
        "ALLOWED_ORIGINS", "http://localhost:3000"
    ).split(",")
    if origin.strip()
]

MAX_FILE_SIZE_MB: int = int(os.getenv("MAX_FILE_SIZE_MB", "250"))
MAX_FILE_SIZE_BYTES: int = MAX_FILE_SIZE_MB * 1024 * 1024

app = FastAPI(
    title="PrismFetch API",
    version="1.0.0",
    description=(
        "Real media extraction for the PrismFetch UI, powered by yt-dlp. "
        "Responses match the frontend's `MediaItem` TypeScript contract "
        "exactly, so the same interface works against mocks or against this "
        "service with no component changes."
    ),
)

# Only the browser origins listed in .env may call this API.
app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_credentials=False,
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["*"],
    # Lets the browser read the filename we put on the download response.
    expose_headers=["Content-Disposition"],
)


# ---------------------------------------------------------------------------
# Request / response models
# ---------------------------------------------------------------------------


class ExtractRequest(BaseModel):
    """Body of POST /api/extract."""

    url: str = Field(..., min_length=4, max_length=2048, description="The post URL")


class HealthResponse(BaseModel):
    """Body of GET /api/health - the frontend uses this to pick its mode."""

    status: Literal["ok"]
    ytdlp_version: str
    ffmpeg_available: bool
    max_file_size_mb: int


# ---------------------------------------------------------------------------
# Safety: URL validation (SSRF protection)
# ---------------------------------------------------------------------------


def _is_public_ip(host: str) -> bool:
    """
    Resolve a hostname and confirm EVERY address it maps to is public.

    All of these are rejected: loopback (127.0.0.1, ::1), RFC1918 private
    ranges, link-local (including the 169.254.169.254 cloud metadata
    endpoint), multicast, and reserved space. A hostname can resolve to
    several addresses, so a single private answer fails the whole check -
    that closes the DNS-rebinding style hole where one of two answers is
    internal.
    """
    try:
        resolved = socket.getaddrinfo(host, None)
    except (socket.gaierror, UnicodeError):
        # Cannot resolve: treat as unsafe rather than guessing.
        return False

    if not resolved:
        return False

    for entry in resolved:
        address = entry[4][0]
        try:
            ip = ipaddress.ip_address(address)
        except ValueError:
            return False

        if (
            ip.is_private
            or ip.is_loopback
            or ip.is_link_local
            or ip.is_multicast
            or ip.is_reserved
            or ip.is_unspecified
        ):
            return False

    return True


def assert_safe_url(url: str) -> str:
    """
    Validate a user-supplied URL, or raise HTTPException(400).

    Returns the cleaned URL so callers can use the return value directly.
    """
    cleaned = (url or "").strip()

    if not cleaned:
        raise HTTPException(status_code=400, detail="Paste a link first - the field is empty.")

    try:
        parsed = urlparse(cleaned)
    except ValueError:
        raise HTTPException(status_code=400, detail="That link could not be parsed.")

    if parsed.scheme not in ("http", "https"):
        raise HTTPException(
            status_code=400,
            detail="Only http:// and https:// links are supported.",
        )

    host = (parsed.hostname or "").lower()
    if not host:
        raise HTTPException(status_code=400, detail="That link has no hostname.")

    if host in ("localhost", "localhost.localdomain") or host.endswith(".local"):
        raise HTTPException(
            status_code=400,
            detail="Local addresses are not allowed.",
        )

    if not _is_public_ip(host):
        raise HTTPException(
            status_code=400,
            detail="That host resolves to a private or unreachable address.",
        )

    return cleaned


def require_supported_platform(url: str) -> dict[str, Any]:
    """Map the URL to one of the six supported platforms, or raise 422."""
    platform = detect_platform(url)
    if platform is None:
        raise HTTPException(
            status_code=422,
            detail=f"Unsupported platform. PrismFetch handles {PLATFORM_NAMES}.",
        )
    return platform


def safe_filename(name: str, fallback: str = "prismfetch") -> str:
    """Strip characters that are illegal in Windows and macOS file names."""
    cleaned = re.sub(r'[\\/:*?"<>|\r\n\t]+', "", name or "").strip()
    cleaned = re.sub(r"\s+", " ", cleaned)[:80].strip(" .")
    return cleaned or fallback


# ---------------------------------------------------------------------------
# yt-dlp helpers
# ---------------------------------------------------------------------------

#: Options shared by every call. `skip_download` is added for metadata reads.
BASE_YDL_OPTS: dict[str, Any] = {
    "quiet": True,
    "no_warnings": True,
    "noplaylist": False,
    # Surface the real reason instead of printing to stderr and continuing.
    "ignoreerrors": False,
}


def ffmpeg_available() -> bool:
    """True when ffmpeg is on PATH (needed for 1080p merges and MP3)."""
    return shutil.which("ffmpeg") is not None


FFMPEG_HINT = (
    "ffmpeg is not installed or not on PATH. Install it and restart the "
    "backend: Windows `winget install Gyan.FFmpeg`, macOS `brew install "
    "ffmpeg`, Debian/Ubuntu `sudo apt install ffmpeg`."
)


def _classify_media_error(message: str) -> HTTPException:
    """
    Turn a yt-dlp failure message into an HTTP error the UI can present.

    Shared by /api/extract and /api/download so both speak with one voice:
    yt-dlp wraps almost everything in DownloadError, and the only way to tell
    "private post" from "bot check" from "broken TLS" is to read the text.
    Order matters - the earlier branches are substrings of the later ones.
    """
    lowered = message.lower()

    # BEFORE the private/login branch: the bot-check message also contains
    # "sign in", and calling it "private" sends the user hunting for the wrong
    # problem. This is a block on the SERVER's IP, not a bad link.
    if "not a bot" in lowered or "confirm you" in lowered or "captcha" in lowered:
        return HTTPException(
            status_code=429,
            detail=(
                "The platform is asking this server to prove it is not a bot, "
                "so the link cannot be read right now. This is a restriction on "
                "the server's IP address rather than a problem with the link - "
                "home and office connections are usually fine, datacenter and "
                "VPN addresses are the ones that get challenged."
            ),
        )

    # A TLS-inspecting proxy or antivirus sits between this server and the CDN
    # and presents its own certificate. Reported plainly rather than "fixed":
    # the fix is to trust that proxy's root certificate, never to switch
    # certificate verification off.
    if "certificate_verify_failed" in lowered or "certificate verify failed" in lowered:
        return HTTPException(
            status_code=502,
            detail=(
                "The media host's TLS certificate could not be verified. "
                "Something between this server and the internet (corporate "
                "proxy, antivirus HTTPS scanning, or a VPN) is intercepting "
                "the connection. Trust that proxy's root certificate, or "
                "exempt this machine from HTTPS scanning."
            ),
        )

    if ("rate" in lowered and "limit" in lowered) or "too many requests" in lowered:
        return HTTPException(
            status_code=429,
            detail="The platform is rate-limiting this server. Wait a minute and try again.",
        )

    if "private" in lowered or "login" in lowered or "sign in" in lowered:
        return HTTPException(
            status_code=422,
            detail="That post is private or needs a sign-in, so it cannot be fetched.",
        )

    if "not available" in lowered or "removed" in lowered or "404" in lowered:
        return HTTPException(
            status_code=422,
            detail="That post no longer exists or has been removed.",
        )

    if "unsupported url" in lowered:
        return HTTPException(
            status_code=422,
            detail=f"Unsupported link. PrismFetch handles {PLATFORM_NAMES}.",
        )

    if "geo" in lowered and "restrict" in lowered:
        return HTTPException(
            status_code=422,
            detail="That post is blocked in this server's region.",
        )

    if "requested format is not available" in lowered:
        return HTTPException(
            status_code=422,
            detail=(
                "That quality is no longer offered for this post. Re-fetch the "
                "link to refresh the available formats, then try again."
            ),
        )

    # Anything else: pass through a trimmed version of yt-dlp's own words.
    return HTTPException(
        status_code=422,
        detail=f"Could not read that link: {message.strip()[:200]}",
    )


def _extract_info(url: str) -> dict[str, Any]:
    """
    Run yt-dlp metadata extraction and normalise its errors.

    Blocking - always call this through run_in_threadpool.
    """
    options = {**BASE_YDL_OPTS, "skip_download": True}

    try:
        with yt_dlp.YoutubeDL(options) as ydl:
            info = ydl.extract_info(url, download=False)
    except yt_dlp.utils.DownloadError as error:
        raise _classify_media_error(str(error))
    except Exception as error:  # noqa: BLE001 - last-resort guard
        raise HTTPException(
            status_code=500,
            detail=f"Unexpected extractor failure: {error.__class__.__name__}",
        )

    if not info:
        raise HTTPException(
            status_code=422, detail="That link returned no media information."
        )

    return info


# ---------------------------------------------------------------------------
# GET /api/health
# ---------------------------------------------------------------------------


@app.get("/api/health", response_model=HealthResponse, tags=["system"])
async def health() -> HealthResponse:
    """
    Liveness and capability probe.

    The frontend calls this on load: a successful reply switches the UI to
    "Live API", anything else leaves it in "Demo Mode".
    """
    return HealthResponse(
        status="ok",
        ytdlp_version=getattr(yt_dlp.version, "__version__", "unknown"),
        ffmpeg_available=ffmpeg_available(),
        max_file_size_mb=MAX_FILE_SIZE_MB,
    )


# ---------------------------------------------------------------------------
# POST /api/extract
# ---------------------------------------------------------------------------


@app.post("/api/extract", tags=["media"])
async def extract(payload: ExtractRequest) -> dict[str, Any]:
    """
    Resolve a post URL into a `MediaItem`.

    The response is exactly the shape the UI already renders, so switching
    between demo mocks and this endpoint needs no component changes.

    Errors
        400 - malformed, non-http(s), or private/local address
        422 - valid link, but unsupported / private / removed / empty
        500 - unexpected extractor failure
    """
    url = assert_safe_url(payload.url)
    platform = require_supported_platform(url)

    info = await run_in_threadpool(_extract_info, url)

    try:
        return build_media_item(info, url, platform)
    except ValueError as error:
        raise HTTPException(status_code=422, detail=str(error))


# ---------------------------------------------------------------------------
# GET /api/download
# ---------------------------------------------------------------------------


def _download_media(url: str, format_selector: str, workdir: str) -> Path:
    """
    Download a video stream into `workdir`. Blocking.

    When ffmpeg is missing, every `videoonly+audioonly` branch of the selector
    is dropped so yt-dlp falls straight through to a progressive stream it can
    save without merging. Without this the 1080p button would simply fail on a
    machine with no ffmpeg instead of quietly giving the best single stream.
    """
    if "+" in format_selector and not ffmpeg_available():
        branches = [b for b in format_selector.split("/") if "+" not in b]
        format_selector = "/".join(branches) or "best"

    options = {
        **BASE_YDL_OPTS,
        "format": format_selector,
        "outtmpl": str(Path(workdir) / "%(title).80s.%(ext)s"),
        "merge_output_format": "mp4",
    }

    with yt_dlp.YoutubeDL(options) as ydl:
        ydl.download([url])

    return _only_file_in(workdir)


def _download_audio(url: str, bitrate: int, workdir: str) -> Path:
    """
    Download audio and transcode it to MP3 at `bitrate`. Blocking.

    Two attempts, because an audio-only stream is not always usable:

      1. `bestaudio` - the dedicated audio track, the smallest download.
      2. `best` - the full progressive file, from which ffmpeg extracts the
         audio and throws the video away.

    The fallback matters for real posts whose audio-only track is missing,
    region-locked, or served from a host the server cannot reach (a different
    CDN can fail while the video CDN is fine). Without it those links would
    simply have no working MP3 button.
    """
    last_error: Optional[Exception] = None

    for selector in ("bestaudio", "best"):
        # Each attempt starts from an empty directory so a half-written file
        # from a failed try cannot be mistaken for the finished download.
        for leftover in Path(workdir).iterdir():
            if leftover.is_file():
                leftover.unlink(missing_ok=True)

        options = {
            **BASE_YDL_OPTS,
            "format": selector,
            "outtmpl": str(Path(workdir) / "%(title).80s.%(ext)s"),
            "postprocessors": [
                {
                    "key": "FFmpegExtractAudio",
                    "preferredcodec": "mp3",
                    "preferredquality": str(bitrate),
                }
            ],
        }

        try:
            with yt_dlp.YoutubeDL(options) as ydl:
                ydl.download([url])
            return _only_file_in(workdir, preferred_suffix=".mp3")
        except Exception as error:  # noqa: BLE001 - retried below
            last_error = error

    raise last_error if last_error else HTTPException(
        status_code=502, detail="The audio download produced no file."
    )


def _only_file_in(workdir: str, preferred_suffix: Optional[str] = None) -> Path:
    """
    Find the finished file in the temp directory.

    yt-dlp names output from the title template, and post-processing can
    leave the original alongside the converted file, so the suffix is
    preferred when one is given and the largest file wins otherwise.
    """
    files = [p for p in Path(workdir).iterdir() if p.is_file()]
    if not files:
        raise HTTPException(
            status_code=502, detail="The download produced no file."
        )

    if preferred_suffix:
        matching = [p for p in files if p.suffix.lower() == preferred_suffix]
        if matching:
            return matching[0]

    return max(files, key=lambda p: p.stat().st_size)


def _fetch_image(image_url: str, destination: Path) -> None:
    """Download one carousel image. Blocking."""
    assert_safe_url(image_url)
    request = Request(
        image_url,
        headers={"User-Agent": "Mozilla/5.0 (compatible; PrismFetch/1.0)"},
    )
    with urlopen(request, timeout=30) as response:  # noqa: S310 - URL validated above
        destination.write_bytes(response.read(MAX_FILE_SIZE_BYTES + 1))


def _collect_photo_urls(info: dict[str, Any]) -> list[str]:
    """Every downloadable image URL in a carousel post, in order."""
    entries = [e for e in (info.get("entries") or []) if e]
    images = [e for e in entries if looks_like_image(e)]

    urls: list[str] = []
    for entry in images:
        url = entry.get("url")
        if not url:
            thumbnails = entry.get("thumbnails") or []
            url = thumbnails[-1].get("url") if thumbnails else entry.get("thumbnail")
        if url:
            urls.append(url)

    return urls


def _enforce_size_limit(path: Path) -> None:
    """Refuse to send anything over MAX_FILE_SIZE_MB."""
    size = path.stat().st_size
    if size > MAX_FILE_SIZE_BYTES:
        raise HTTPException(
            status_code=413,
            detail=(
                f"That file is {size / 1024 / 1024:.0f} MB, over the "
                f"{MAX_FILE_SIZE_MB} MB limit. Pick a lower quality, or raise "
                "MAX_FILE_SIZE_MB in backend/.env."
            ),
        )


@app.get("/api/download", tags=["media"])
async def download(
    background_tasks: BackgroundTasks,
    url: str = Query(..., description="The original post URL"),
    format_id: Optional[str] = Query(
        None,
        description=(
            "yt-dlp format selector from `VideoFormat.id`, e.g. "
            "`bestvideo[height<=720][ext=mp4]+bestaudio[ext=m4a]/...`"
        ),
    ),
    # NOTE: the query parameter is still called `type` on the wire (via the
    # alias), but the Python name must differ - a parameter named `type` would
    # shadow the builtin, and `type(error).__name__` in the error path below
    # would then blow up with "'str' object is not callable".
    download_type: Optional[Literal["mp3", "image", "zip", "cover"]] = Query(
        None, alias="type", description="Alternative download modes"
    ),
    bitrate: int = Query(320, description="MP3 bitrate: 320, 192 or 128"),
    index: int = Query(1, ge=1, description="1-based photo index for type=image"),
    indexes: Optional[str] = Query(
        None, description="Comma-separated photo indexes for type=zip, e.g. 1,3"
    ),
) -> FileResponse:
    """
    Download the real file and stream it to the browser as an attachment.

    Modes
        format_id=<selector>  a video stream (merged when ffmpeg is present)
        type=mp3&bitrate=320  audio transcoded to MP3 (needs ffmpeg)
        type=cover            the video's cover thumbnail as a JPG
        type=image&index=2    one carousel photo
        type=zip&indexes=1,3  selected carousel photos as a ZIP (all if omitted)

    Everything is written into a fresh temporary directory which a
    BackgroundTask removes once the response has been fully delivered.
    """
    url = assert_safe_url(url)
    require_supported_platform(url)

    if download_type == "mp3" and bitrate not in AUDIO_BITRATES:
        raise HTTPException(
            status_code=400,
            detail=f"Bitrate must be one of {', '.join(map(str, AUDIO_BITRATES))}.",
        )

    if download_type == "mp3" and not ffmpeg_available():
        raise HTTPException(status_code=503, detail=FFMPEG_HINT)

    # One temp dir per request; cleaned up by the background task below.
    workdir = tempfile.mkdtemp(prefix="prismfetch-")
    background_tasks.add_task(shutil.rmtree, workdir, True)

    try:
        if download_type == "mp3":
            path = await run_in_threadpool(_download_audio, url, bitrate, workdir)
            media_type = "audio/mpeg"

        elif download_type == "cover":
            # The cover thumbnail has to come through the server in live mode.
            # In demo mode the poster is an inline SVG data-URI, so the browser
            # can paint it onto a canvas and export a JPEG locally - but a real
            # CDN thumbnail is cross-origin and would TAINT the canvas, making
            # toDataURL() throw a SecurityError. Fetching it here sidesteps
            # that entirely and needs no CORS cooperation from the CDN.
            info = await run_in_threadpool(_extract_info, url)

            thumbnail = info.get("thumbnail")
            if not thumbnail:
                thumbnails = info.get("thumbnails") or []
                thumbnail = thumbnails[-1].get("url") if thumbnails else None

            if not thumbnail:
                raise HTTPException(
                    status_code=422, detail="That post has no cover image."
                )

            title = safe_filename(info.get("title") or "prismfetch")
            path = Path(workdir) / f"{title} - cover.jpg"
            await run_in_threadpool(_fetch_image, thumbnail, path)
            media_type = "image/jpeg"

        elif download_type in ("image", "zip"):
            info = await run_in_threadpool(_extract_info, url)
            photo_urls = _collect_photo_urls(info)

            if not photo_urls:
                raise HTTPException(
                    status_code=422, detail="That post has no downloadable images."
                )

            title = safe_filename(info.get("title") or "prismfetch")

            if download_type == "image":
                if index > len(photo_urls):
                    raise HTTPException(
                        status_code=422,
                        detail=f"That post only has {len(photo_urls)} photos.",
                    )
                path = Path(workdir) / f"{title} - {index}.jpg"
                await run_in_threadpool(_fetch_image, photo_urls[index - 1], path)
                media_type = "image/jpeg"

            else:  # download_type == "zip"
                # No `indexes` means every photo in the post.
                if indexes:
                    try:
                        wanted = [int(part) for part in indexes.split(",") if part.strip()]
                    except ValueError:
                        raise HTTPException(
                            status_code=400,
                            detail="`indexes` must be comma-separated numbers, e.g. 1,3",
                        )
                else:
                    wanted = list(range(1, len(photo_urls) + 1))

                wanted = [i for i in wanted if 1 <= i <= len(photo_urls)]
                if not wanted:
                    raise HTTPException(
                        status_code=422, detail="No valid photo indexes were given."
                    )

                images_dir = Path(workdir) / "images"
                images_dir.mkdir()
                for i in wanted:
                    await run_in_threadpool(
                        _fetch_image, photo_urls[i - 1], images_dir / f"{i:02d}.jpg"
                    )

                path = Path(workdir) / f"{title}.zip"
                with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as archive:
                    for image in sorted(images_dir.iterdir()):
                        archive.write(image, arcname=image.name)
                media_type = "application/zip"

        else:
            if not format_id:
                raise HTTPException(
                    status_code=400,
                    detail="Pass either `format_id` or `type` (mp3 / image / zip).",
                )
            path = await run_in_threadpool(_download_media, url, format_id, workdir)
            media_type = "video/mp4"

        _enforce_size_limit(path)

    except BaseException as error:
        # FastAPI builds its own response for an exception, and that response
        # does NOT carry our background tasks - so the temp directory would
        # survive. Remove it here. rmtree(ignore_errors=True) is idempotent,
        # so the background task running later is harmless.
        shutil.rmtree(workdir, ignore_errors=True)

        if isinstance(error, HTTPException):
            raise

        # Same vocabulary as /api/extract, so a TLS or bot-check problem reads
        # the same whether it surfaces while reading metadata or while fetching
        # the actual bytes.
        if isinstance(error, yt_dlp.utils.DownloadError):
            raise _classify_media_error(str(error))

        raise HTTPException(
            status_code=502,
            detail=(
                "The download failed: "
                f"{error.__class__.__name__}: {str(error)[:200]}"
            ),
        )

    return FileResponse(
        path=path,
        media_type=media_type,
        filename=safe_filename(path.stem) + path.suffix,
        background=background_tasks,
    )


# ---------------------------------------------------------------------------
# Friendly root
# ---------------------------------------------------------------------------


@app.get("/", include_in_schema=False)
async def root() -> dict[str, str]:
    """A pointer to the interactive docs, so hitting / is never a dead end."""
    return {
        "name": "PrismFetch API",
        "docs": "/docs",
        "health": "/api/health",
    }
