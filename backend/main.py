"""
backend/main.py
-----------------------------------------------------------------------------
The PrismFetch API: a thin, well-guarded FastAPI wrapper around yt-dlp.

Endpoints
    GET  /api/health    liveness + capability probe (yt-dlp version, ffmpeg)
    POST /api/login     password -> signed session cookie
    POST /api/extract   url -> MediaItem JSON (the frontend's exact contract)
    GET  /api/download  url + format -> the real file, streamed as an attachment

Design notes
    * The frontend is the source of truth for SHAPE. extractor.py maps yt-dlp
      onto `MediaItem` from data/mockMedia.ts, and platforms.py mirrors
      `SUPPORTED_PLATFORMS`. Nothing in the UI changes to go live.
    * Any public link is accepted, and media is looked for in three tiers:
      a direct media file, then yt-dlp, then the page's OpenGraph tags. See
      `load_media()`. All three end up as one yt-dlp-shaped info dict.
    * Every request that takes a URL runs through `assert_safe_url()` first.
      Without it this service is an open SSRF proxy: anyone who can reach it
      could ask it to fetch http://localhost:8080 or a cloud metadata address
      and read the response back out. That check only sees the FIRST url, so
      short links are resolved hop by hop, image redirects are re-checked, and
      `guarded_network()` refuses non-public addresses at connect time.
    * Everything except /api/health and /api/login needs the APP_PASSWORD
      session cookie. A cookie, because downloads are plain link clicks and
      cannot carry a custom header.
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

import asyncio
import hashlib
import hmac
import ipaddress
import os
import re
import shutil
import socket
import ssl
import subprocess
import sys
import tempfile
import threading
import time
import zipfile
import zlib
from contextlib import contextmanager
from concurrent.futures import ThreadPoolExecutor
from contextvars import ContextVar, copy_context
from functools import lru_cache
from pathlib import Path
from typing import Any, Iterator, Literal, NamedTuple, Optional
from http.client import HTTPException as ProtocolError
from urllib.error import HTTPError
from urllib.parse import unquote, urljoin, urlparse
from urllib.request import HTTPRedirectHandler, HTTPSHandler, ProxyHandler, Request, build_opener

import certifi
import yt_dlp
from dotenv import load_dotenv
from fastapi import BackgroundTasks, FastAPI, HTTPException, Query, Response
from fastapi import Request as HttpRequest
from fastapi.concurrency import run_in_threadpool
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from pydantic import BaseModel, Field
from yt_dlp.downloader import PROTOCOL_MAP
from yt_dlp.networking._urllib import HTTPHandler as YtdlpHTTPHandler
from yt_dlp.networking.common import _REQUEST_HANDLERS
from yt_dlp.postprocessor import ffmpeg as ytdlp_ffmpeg

from extractor import (
    AUDIO_BITRATES,
    DIRECT_AUDIO_ID,
    DIRECT_VIDEO_ID,
    build_media_item,
    build_photos,
    is_issued_selector,
    looks_like_image,
)
from platforms import detect_platform
from webpage import (
    MIN_IMAGE_SIDE,
    VIDEO_EXTS,
    image_info,
    looks_like_login,
    media_kind,
    parse_page,
    url_ext,
)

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

# Total time for one request, however many files or attempts it involves. The
# download limit stays under Vercel's 300 s so the user gets a real message.
MAX_DOWNLOAD_SECONDS: int = int(os.getenv("MAX_DOWNLOAD_SECONDS", "240"))
MAX_EXTRACT_SECONDS = 50  # the UI stops waiting at 60

# What yt-dlp may read while working out what a page contains.
MAX_METADATA_BYTES = 32 * 1024 * 1024
METADATA_SECONDS = 45

# The shared password. Only ever read from the environment.
APP_PASSWORD: str = os.getenv("APP_PASSWORD", "")

ON_VERCEL: bool = bool(os.getenv("VERCEL") or os.getenv("VERCEL_ENV"))

# With no APP_PASSWORD every protected request is refused. Local development
# can opt out explicitly; the opt-out is ignored on Vercel, so forgetting the
# variable there locks the API instead of opening it.
ALLOW_NO_PASSWORD: bool = (
    os.getenv("ALLOW_NO_PASSWORD", "").strip().lower() == "true" and not ON_VERCEL
)

SESSION_COOKIE = "prismfetch_session"
SESSION_SECONDS = 7 * 24 * 60 * 60

# Reachable without the password. Everything else is protected by default, so
# a route added later cannot be exposed by accident. (/docs and friends are
# only reachable when the backend runs on its own: vercel.json sends it /api/*.)
PUBLIC_PATHS = {"/", "/docs", "/openapi.json", "/api/health", "/api/login"}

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


# ---------------------------------------------------------------------------
# Password protection
# ---------------------------------------------------------------------------


def _sign_session(expires: str) -> str:
    """HMAC of the expiry, keyed by the password: changing it logs everyone out."""
    key = hashlib.sha256(b"prismfetch-session:" + APP_PASSWORD.encode()).digest()
    return hmac.new(key, expires.encode(), hashlib.sha256).hexdigest()


def is_authenticated(cookies: dict[str, str]) -> bool:
    """True when the request may use the protected routes."""
    if not APP_PASSWORD:
        return ALLOW_NO_PASSWORD

    expires, _, signature = cookies.get(SESSION_COOKIE, "").partition(".")
    if not re.fullmatch(r"[0-9]{1,12}", expires):
        return False
    if not hmac.compare_digest(signature.encode(), _sign_session(expires).encode()):
        return False
    return int(expires) > time.time()


class PasswordMiddleware:
    """Refuse every path outside PUBLIC_PATHS without a valid session."""

    def __init__(self, app: Any) -> None:
        self.app = app

    async def __call__(self, scope: Any, receive: Any, send: Any) -> None:
        if scope["type"] == "lifespan":
            await self.app(scope, receive, send)
            return

        if scope["type"] == "http":
            request = HttpRequest(scope)
            if scope["path"] in PUBLIC_PATHS or is_authenticated(request.cookies):
                await self.app(scope, receive, send)
                return

            if APP_PASSWORD:
                refusal = JSONResponse(
                    {"detail": "Enter the password to use this site."}, status_code=401
                )
            else:
                refusal = JSONResponse({"detail": NO_PASSWORD_HINT}, status_code=503)
            await refusal(scope, receive, send)

        # Anything else (websockets) has no route here and is simply dropped.


NO_PASSWORD_HINT = (
    "This server has no APP_PASSWORD configured, so it is refusing requests."
)

# Added BEFORE CORS so that CORS ends up outermost: preflights are answered
# without a cookie, and a 401 still carries the CORS headers the UI needs.
app.add_middleware(PasswordMiddleware)

# Only the browser origins listed in .env may call this API.
app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    # The session cookie needs credentials. Never combine that with a wildcard:
    # Starlette would then echo back any origin at all.
    allow_credentials="*" not in ALLOWED_ORIGINS,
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
    password_required: bool
    authenticated: bool


class LoginRequest(BaseModel):
    """Body of POST /api/login."""

    password: str = Field(..., min_length=1, max_length=1024)


# ---------------------------------------------------------------------------
# Safety: URL validation (SSRF protection)
# ---------------------------------------------------------------------------


BLOCKED_MESSAGE = "Blocked a connection to a non-public address"

_NAT64 = ipaddress.ip_network("64:ff9b::/96")


def _is_public_address(address: str) -> bool:
    """True only for a globally routable unicast IP."""
    try:
        ip = ipaddress.ip_address(address)
    except ValueError:
        return False

    if isinstance(ip, ipaddress.IPv6Address):
        # IPv6 forms that carry an IPv4 address: judge the one inside.
        inner = ip.ipv4_mapped or ip.sixtofour
        if ip in _NAT64:
            inner = ipaddress.IPv4Address(int(ip) & 0xFFFFFFFF)
        if inner is not None:
            ip = inner

    return ip.is_global and not ip.is_multicast and not ip.is_reserved


class BlockedAddressError(OSError):
    """An outgoing connection was aimed at a non-public address."""


SLOW_MESSAGE = "The site took too long to answer"
LARGE_MESSAGE = "The site sent more data than allowed"


class LimitError(OSError):
    """A fetch ran past its time or size budget."""


class Budget:
    """Seconds and bytes that everything inside one block has to share."""

    def __init__(
        self, seconds: float, max_bytes: Optional[int] = None, parent: Optional["Budget"] = None
    ) -> None:
        self.deadline = time.monotonic() + seconds
        if parent is not None:
            self.deadline = min(self.deadline, parent.deadline)
        self.bytes_left = max_bytes
        self.parent = parent

    def remaining(self) -> float:
        """Seconds left, or LimitError when there are none."""
        left = self.deadline - time.monotonic()
        if left <= 0:
            raise LimitError(SLOW_MESSAGE)
        return left

    def spend(self, count: int) -> None:
        """Charge this budget and the request's, so nothing starts from zero."""
        if self.parent is not None:
            self.parent.spend(count)
        if self.bytes_left is not None:
            self.bytes_left -= count
            if self.bytes_left < 0:
                raise LimitError(LARGE_MESSAGE)


#: The whole HTTP request's budget, and the one for the fetch in progress.
_request_budget: ContextVar[Optional[Budget]] = ContextVar("request_budget", default=None)
_fetch_budget: ContextVar[Optional[Budget]] = ContextVar("fetch_budget", default=None)

_original_readinto = socket.SocketIO.readinto


def _readinto_within_budget(self: socket.SocketIO, buffer: Any) -> Optional[int]:
    """
    Apply the current budget to every socket read.

    A socket timeout only limits the wait for the NEXT byte, so a server that
    drips data never trips it. All of http.client reads through here, headers
    included, which covers urllib and yt-dlp alike.
    """
    budget = _fetch_budget.get()
    if budget is None:
        return _original_readinto(self, buffer)

    left = budget.remaining()
    timeout = self._sock.gettimeout()  # type: ignore[attr-defined]
    if timeout is None or timeout > left:
        self._sock.settimeout(left)  # type: ignore[attr-defined]
    try:
        count = _original_readinto(self, buffer)
    except TimeoutError:
        budget.remaining()  # reports the budget when that is what ran out
        raise
    budget.spend(count or 0)
    return count


socket.SocketIO.readinto = _readinto_within_budget  # type: ignore[method-assign]


def _inflate(data: bytes, wbits: int) -> bytes:
    decoder = zlib.decompressobj(wbits)
    result = decoder.decompress(data, MAX_METADATA_BYTES)
    if decoder.unconsumed_tail:
        raise LimitError(LARGE_MESSAGE)
    return result


def _bounded_gzip(data: bytes) -> bytes:
    return _inflate(data, zlib.MAX_WBITS | 16) if data else data


def _bounded_deflate(data: bytes) -> bytes:
    if not data:
        return data
    try:
        return _inflate(data, -zlib.MAX_WBITS)
    except zlib.error:
        return _inflate(data, zlib.MAX_WBITS)


# yt-dlp unpacks compressed pages in one go: a few KB could become gigabytes.
YtdlpHTTPHandler.gz = staticmethod(_bounded_gzip)
YtdlpHTTPHandler.deflate = staticmethod(_bounded_deflate)

_network_guarded: ContextVar[bool] = ContextVar("network_guarded", default=False)


def _connect_audit_hook(event: str, args: tuple[Any, ...]) -> None:
    """
    Abort guarded connections to private addresses, at the moment of connect.

    Python raises the `socket.connect` audit event with the final IP address,
    so this covers what URL checks cannot: redirects followed inside yt-dlp,
    media URLs taken from a page, and DNS answers that change after the check.
    """
    if event not in ("socket.connect", "ftplib.connect") or not _network_guarded.get():
        return
    if event == "ftplib.connect":
        raise BlockedAddressError("Only http and https links are supported")
    address = args[1]
    if not (isinstance(address, tuple) and _is_public_address(str(address[0]))):
        raise BlockedAddressError(BLOCKED_MESSAGE)


sys.addaudithook(_connect_audit_hook)


@contextmanager
def guarded_network(seconds: float, max_bytes: Optional[int] = None) -> Iterator[None]:
    """
    Only public addresses may be connected to inside this block, and all reads
    in it share one time and size budget (never outliving the request's own).

    Scoped to the current worker thread so the server's own sockets are left
    alone. Threads started inside the block inherit it (see below).
    """
    token = _network_guarded.set(True)
    budget = _fetch_budget.set(Budget(seconds, max_bytes, _request_budget.get()))
    try:
        yield
    finally:
        _fetch_budget.reset(budget)
        _network_guarded.reset(token)


_original_thread_start = threading.Thread.start


def _start_thread_guarded(self: threading.Thread) -> None:
    """New threads begin with an empty context, so hand the limits on to them."""
    if _network_guarded.get() or _request_budget.get():
        context, run = copy_context(), self.run
        self.run = lambda: context.run(run)  # type: ignore[method-assign]
    _original_thread_start(self)


threading.Thread.start = _start_thread_guarded  # type: ignore[method-assign]


def _refuse_external_download(*_args: Any, **_kwargs: Any) -> bool:
    raise yt_dlp.utils.DownloadError("This stream type is not supported")


# curl_cffi opens its connections in C, out of the guard's sight. It is not in
# requirements.txt; this keeps yt-dlp from using it if it is installed anyway.
_REQUEST_HANDLERS.pop("CurlCFFI", None)
# Websockets bypass the budget, and only feed live streams that are refused below.
_REQUEST_HANDLERS.pop("Websockets", None)

# These downloaders hand the URL to another program (ffmpeg, rtmpdump, mpv...),
# whose connections the guard cannot see. ffmpeg may still merge and convert
# local files, just not fetch URLs itself.
for _downloader in set(PROTOCOL_MAP.values()):
    if _downloader.__module__.rpartition(".")[2] in {"external", "rtmp", "rtsp", "websocket", "niconico"}:
        _downloader.real_download = _refuse_external_download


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

    return all(_is_public_address(entry[4][0]) for entry in resolved)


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


# ---------------------------------------------------------------------------
# Safety: short links and redirects
# ---------------------------------------------------------------------------

#: Every yt-dlp extractor except the two that only follow short links:
#: resolve_media_url() does that, checking each step.
ALLOWED_EXTRACTORS = ["default", r"-twitter:shortener", r"-vm\.tiktok"]
_SHORT_LINK_EXTRACTORS = {"twitter:shortener", "vm.tiktok"}

#: Hosts that only redirect. Several send browsers an interstitial page and a
#: real redirect only to simple clients, so they are asked as one.
SHORTENER_HOSTS = {
    "lnkd.in", "t.co", "bit.ly", "pin.it", "tinyurl.com", "goo.gl", "ow.ly",
    "buff.ly", "is.gd", "rb.gy", "cutt.ly", "shorturl.at", "fb.watch",
    "instagr.am", "vm.tiktok.com", "vt.tiktok.com", "redd.it", "dai.ly",
}

BROWSER_UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36"
)

MAX_HTML_BYTES = 2 * 1024 * 1024
MAX_PAGE_IMAGES = 20

MAX_REDIRECTS = 5


class _NoRedirect(HTTPRedirectHandler):
    """Report a redirect as an HTTPError instead of following it."""

    def redirect_request(self, *_args: Any, **_kwargs: Any) -> None:
        return None


class _CheckedRedirect(HTTPRedirectHandler):
    """Follow redirects, but validate every target first."""

    max_redirections = MAX_REDIRECTS

    def redirect_request(self, req, fp, code, msg, headers, newurl):  # type: ignore[no-untyped-def]
        assert_safe_url(newurl)
        return super().redirect_request(req, fp, code, msg, headers, newurl)


# ProxyHandler({}) = connect directly. Through a proxy the guard would only
# ever see the proxy's address, never the real destination.
# The system's trusted certificates plus certifi's: a fresh Windows install or
# a slim container is missing roots that ordinary sites use.
_tls = ssl.create_default_context()
_tls.load_verify_locations(certifi.where())
_no_redirect_opener = build_opener(ProxyHandler({}), HTTPSHandler(context=_tls), _NoRedirect)
_checked_opener = build_opener(ProxyHandler({}), HTTPSHandler(context=_tls), _CheckedRedirect)


@lru_cache(maxsize=1)
def _dedicated_extractors() -> list[Any]:
    """Every extractor written for a specific site."""
    return [
        ie
        for ie in yt_dlp.extractor.gen_extractor_classes()
        if ie.IE_NAME.lower() not in _SHORT_LINK_EXTRACTORS | {"generic"}
    ]


def _open_checked(url: str, timeout: int = 10, referer: str = "") -> Any:
    """
    GET a URL like a browser, validating it and every redirect after it.

    Call inside guarded_network(), which must also cover reading the body.
    """
    headers = {"User-Agent": BROWSER_UA, "Accept": "*/*", "Accept-Language": "en;q=0.9"}
    if referer:
        headers["Referer"] = referer
    return _checked_opener.open(Request(assert_safe_url(url), headers=headers), timeout=timeout)


class Probe(NamedTuple):
    """What a server says about a URL, without following it."""

    location: Optional[str] = None
    content_type: str = ""


def _probe(url: str) -> Probe:
    """
    Ask for one URL and report its redirect target or Content-Type. Blocking.

    A refusal (403, timeout...) gives an empty Probe: yt-dlp may still know how
    to talk to that site.
    """
    host = (urlparse(url).hostname or "").lower().removeprefix("www.")
    agent = "curl/8.0" if host in SHORTENER_HOSTS else BROWSER_UA
    request = Request(url, headers={"User-Agent": agent, "Accept": "*/*"})
    try:
        with guarded_network(15, MAX_HTML_BYTES), _no_redirect_opener.open(request, timeout=10) as response:
            return Probe(content_type=response.headers.get("Content-Type", ""))
    except HTTPError as error:
        location = error.headers.get("Location")
        error.close()
        if error.code in (301, 302, 303, 307, 308) and location:
            return Probe(location=urljoin(url, location))
        return Probe()
    except (OSError, ValueError, ProtocolError) as error:
        if BLOCKED_MESSAGE in str(error):
            raise _refusal(str(error))
        return Probe()


class Resolved(NamedTuple):
    """The final URL of a pasted link."""

    url: str
    platform: dict[str, Any]
    #: "video" / "image" when the URL is the media file itself (Tier 1).
    kind: Optional[str] = None


def resolve_media_url(url: str) -> Resolved:
    """
    Validate a URL and follow its redirects to the real page. Blocking.

    A short link can point anywhere, so every hop goes through
    assert_safe_url() before it is requested. Stops early at a URL a dedicated
    extractor recognises: requesting it would often just earn a login redirect.
    """
    seen: set[str] = set()

    while len(seen) <= MAX_REDIRECTS:
        url = assert_safe_url(url)
        platform = detect_platform(url)

        is_file = url_ext(url) in VIDEO_EXTS or media_kind(url) == "image"
        if not is_file and any(ie.suitable(url) for ie in _dedicated_extractors()):
            return Resolved(url, platform)

        seen.add(url)
        probe = _probe(url)
        if probe.location is None:
            return Resolved(url, platform, media_kind(url, probe.content_type))
        if probe.location in seen:
            # Redirecting to itself: a cookie check, not a short link.
            return Resolved(url, platform)
        url = probe.location

    raise HTTPException(status_code=422, detail="That link redirects too many times.")


def safe_filename(name: str, fallback: str = "prismfetch") -> str:
    """Strip characters that are illegal in Windows and macOS file names."""
    cleaned = re.sub(r'[\\/:*?"<>|\r\n\t]+', "", name or "").strip()
    cleaned = re.sub(r"\s+", " ", cleaned)[:80].strip(" .")
    return cleaned or fallback


# ---------------------------------------------------------------------------
# yt-dlp helpers
# ---------------------------------------------------------------------------

#: Formats that hold their own media. Playlist-like ones (hls, concat, dash...)
#: are missing on purpose: they make ffmpeg open whatever files they name.
FFMPEG_INPUT_LIMITS = [
    "-protocol_whitelist", "file,crypto,data",
    "-format_whitelist",
    "mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,mpegts,mpeg,flv,avi,asf,"
    "mp3,aac,ogg,flac,wav",
]


def _skip_id3_tags(file: Any) -> bool:
    """
    Move past any ID3 tags, to where the audio has to start. True if any.

    ffmpeg skips them when it guesses a format, so a playlist behind a tag is
    still a playlist to it. The tag alone therefore proves nothing.
    """
    position = 0
    for _ in range(8):
        file.seek(position)
        header = file.read(10)
        if len(header) < 10 or not header.startswith(b"ID3"):
            break
        size = 0
        for byte in header[6:10]:  # four 7-bit bytes
            size = (size << 7) | (byte & 0x7F)
        position += 10 + size + (10 if header[5] & 0x10 else 0)
    file.seek(position)
    return position > 0


def _is_media_file(path: Path) -> bool:
    """Check a file's first bytes. Its name and Content-Type can both lie."""
    with path.open("rb") as file:
        tagged = _skip_id3_tags(file)
        head = file.read(4096)
    if tagged:
        head = head.lstrip(b"\0")  # padding between the tag and the audio

    return (
        head[4:8] in (b"ftyp", b"moov", b"mdat", b"moof", b"styp", b"sidx", b"wide", b"free", b"skip")
        or head.startswith((
            b"\x1a\x45\xdf\xa3",  # Matroska / WebM
            b"FLV", b"OggS", b"fLaC",
            b"\x00\x00\x01\xba",  # MPEG program stream
            b"\x30\x26\xb2\x75",  # ASF / WMV
        ))
        or (head[:4] == b"RIFF" and head[8:12] in (b"AVI ", b"WAVE"))
        # MPEG transport stream: a sync byte every 188 bytes.
        or (len(head) > 188 and head[0] == 0x47 and head[188] == 0x47)
        # MP3 / AAC frame sync.
        or (len(head) > 1 and head[0] == 0xFF and head[1] & 0xE0 == 0xE0)
    )


def _require_media_file(path: Path) -> None:
    if not _is_media_file(path):
        raise HTTPException(
            status_code=422, detail="The site did not return a real video or audio file."
        )


class _LimitedPopen(ytdlp_ffmpeg.Popen):
    """
    Runs yt-dlp's ffmpeg and ffprobe within our limits.

    yt-dlp gives them no timeout, and `postprocessor_args` reaches ffmpeg's
    inputs but not the ffprobe call made before an MP3 conversion.
    """

    @classmethod
    def run(cls, *args: Any, timeout: Optional[float] = None, **kwargs: Any) -> Any:
        budget = _request_budget.get()
        if timeout is None and budget is not None:
            timeout = budget.remaining()
        command, *rest = args
        if "-format_whitelist" not in command:
            command = [command[0], *FFMPEG_INPUT_LIMITS, *command[1:]]
        try:
            return super().run(command, *rest, timeout=timeout, **kwargs)
        except subprocess.TimeoutExpired:
            raise LimitError(SLOW_MESSAGE) from None


ytdlp_ffmpeg.Popen = _LimitedPopen


class GuardedYoutubeDL(yt_dlp.YoutubeDL):
    """
    yt-dlp with separate budgets for reading pages and for the media itself.

    Use inside guarded_network(METADATA_SECONDS, MAX_METADATA_BYTES).
    """

    def dl(self, name: str, info: Any, subtitle: bool = False, test: bool = False) -> Any:
        # Runs once per stream (video, then audio). The request's own budget is
        # what limits them together. A little over the limit here, so that the
        # progress hook's clearer message wins.
        with guarded_network(MAX_DOWNLOAD_SECONDS, MAX_FILE_SIZE_BYTES + 8 * 1024 * 1024):
            result = super().dl(name, info, subtitle, test)
        # Before any merge or conversion gets to open it.
        if not subtitle and not test and Path(name).is_file():
            _require_media_file(Path(name))
        return result


#: Options shared by every call. `skip_download` is added for metadata reads.
BASE_YDL_OPTS: dict[str, Any] = {
    "quiet": True,
    "no_warnings": True,
    "noprogress": True,
    "noplaylist": False,
    # Surface the real reason instead of printing to stderr and continuing.
    "ignoreerrors": False,
    "allowed_extractors": ALLOWED_EXTRACTORS,
    # Keep every connection visible to guarded_network(): no proxy, and HLS is
    # fetched by yt-dlp itself instead of by ffmpeg.
    "proxy": "",
    "hls_prefer_native": True,
    # A downloaded "video" may really be a playlist naming other URLs or files.
    "postprocessor_args": {"ffmpeg_i": FFMPEG_INPUT_LIMITS},
    "socket_timeout": 15,
    "retries": 3,
    "fragment_retries": 3,
    # A channel or board link must not turn into thousands of requests.
    "playlist_items": "1:20",
}


def ffmpeg_available() -> bool:
    """True when ffmpeg is on PATH (needed for 1080p merges and MP3)."""
    return shutil.which("ffmpeg") is not None


FFMPEG_HINT = (
    "ffmpeg is not installed or not on PATH. Install it and restart the "
    "backend: Windows `winget install Gyan.FFmpeg`, macOS `brew install "
    "ffmpeg`, Debian/Ubuntu `sudo apt install ffmpeg`."
)


_YTDLP_ADVICE = re.compile(
    r"[;.]? *(?:please report this issue|Use --cookies|See +https?://|Also see|Check if this post)"
)


def _refusal(message: str) -> Optional[HTTPException]:
    """The HTTP error for one of our own limits, if that is what this is."""
    lowered = message.lower()
    for text, status in ((BLOCKED_MESSAGE, 400), (SLOW_MESSAGE, 504), (LARGE_MESSAGE, 413)):
        if text.lower() in lowered:
            return HTTPException(status_code=status, detail=f"{text}.")
    return None


def _classify_media_error(message: str) -> HTTPException:
    """
    Turn a yt-dlp failure message into an HTTP error the UI can present.

    Shared by /api/extract and /api/download so both speak with one voice:
    yt-dlp wraps almost everything in DownloadError, and the only way to tell
    "private post" from "bot check" from "broken TLS" is to read the text.
    Order matters - the earlier branches are substrings of the later ones.
    """
    # Drop yt-dlp's stock advice. It says things like "Confirm you are on the
    # latest version" and "Use --cookies", which would match the checks below.
    message = _YTDLP_ADVICE.split(message, maxsplit=1)[0].strip()
    lowered = message.lower()

    refused = _refusal(message)
    if refused:
        return refused

    # BEFORE the private/login branch: the bot-check message also contains
    # "sign in", and calling it "private" sends the user hunting for the wrong
    # problem. This is a block on the SERVER's IP, not a bad link.
    if "not a bot" in lowered or "captcha" in lowered:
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

    if "drm" in lowered:
        return HTTPException(
            status_code=422,
            detail="That video is DRM-protected, so it cannot be downloaded.",
        )

    if "impersonat" in lowered:
        # Would need curl_cffi, whose connections guarded_network() cannot see.
        return HTTPException(
            status_code=422,
            detail="That site only answers real browsers, so it cannot be read from here.",
        )

    if any(
        sign in lowered
        for sign in ("private", "login", "sign in", "logged-in", "logged in", "authentication is required")
    ):
        return HTTPException(
            status_code=422,
            detail="That post is private or needs a sign-in, so it cannot be fetched.",
        )

    if "requested format is not available" in lowered:
        return HTTPException(
            status_code=422,
            detail="The site no longer offers that quality. Fetch the link again and pick another.",
        )

    if "not available" in lowered or "removed" in lowered or "404" in lowered:
        return HTTPException(
            status_code=422,
            detail="That post no longer exists or has been removed.",
        )

    if "unsupported url" in lowered or "no suitable extractor" in lowered:
        return HTTPException(
            status_code=422,
            detail="No downloadable video or photo was found at that link.",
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
        with (
            guarded_network(METADATA_SECONDS, MAX_METADATA_BYTES),
            GuardedYoutubeDL(options) as ydl,
        ):
            info = ydl.extract_info(url, download=False)
    except yt_dlp.utils.DownloadError as error:
        raise _classify_media_error(str(error))
    except Exception as error:  # noqa: BLE001 - last-resort guard
        refused = _refusal(str(error))
        if refused:
            raise refused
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
# The three tiers
# ---------------------------------------------------------------------------


def _probe_photo(url: str, referer: str = "") -> Optional[dict[str, Any]]:
    """
    Check that a URL really is a photo, reading only its first 64 KB.

    Returns a yt-dlp-shaped image entry, or None for icons and non-images.
    """
    try:
        with guarded_network(15, MAX_HTML_BYTES), _open_checked(url, referer=referer) as response:
            head = response.read(64 * 1024)
            length = response.headers.get("Content-Length") or ""
    except (HTTPException, OSError, ValueError, ProtocolError):
        return None

    details = image_info(head)
    if details is None:
        return None
    ext, width, height = details
    # 0 = a JPEG whose size sits past the first 64 KB; certainly not an icon.
    if width and min(width, height) < MIN_IMAGE_SIDE:
        return None

    return {
        "_type": "image",
        "url": url,
        "ext": ext,
        "width": width or None,
        "height": height or None,
        "filesize": int(length) if length.isdigit() else None,
    }


def _probe_video(url: str, referer: str = "") -> Optional[dict[str, Any]]:
    """Check that a URL really is a video file, reading only its headers."""
    try:
        with guarded_network(15, MAX_HTML_BYTES), _open_checked(url, referer=referer) as response:
            content_type = response.headers.get("Content-Type", "")
            length = response.headers.get("Content-Length") or ""
            final_url = response.geturl()
    except (HTTPException, OSError, ValueError, ProtocolError):
        return None

    if media_kind(final_url, content_type) != "video":
        return None

    mime = content_type.split(";")[0].strip().lower()
    ext = {"video/webm": "webm", "video/quicktime": "mov"}.get(mime, "mp4")
    return {"url": url, "ext": ext, "filesize": int(length) if length.isdigit() else None}


def _fallback_info(page_url: str, title: str, site_name: str = "") -> dict[str, Any]:
    """The fields Tier 1 and Tier 3 share."""
    domain = (urlparse(page_url).hostname or "").lower().removeprefix("www.")
    return {
        "id": page_url,
        "title": title or f"Media from {domain}",
        "uploader": site_name or domain,
        "_domain": domain,
        "_no_stats": True,
        "_referer": page_url,
    }


def _direct_file_info(url: str, kind: str) -> Optional[dict[str, Any]]:
    """Tier 1: the link IS the media file."""
    name = unquote(Path(urlparse(url).path).stem)
    info = _fallback_info(url, name)
    if kind == "video":
        video = _probe_video(url)
        return {**info, "_direct_video": url, **video} if video else None

    photo = _probe_photo(url)
    return {**info, "entries": [photo]} if photo else None


def _page_info(url: str) -> dict[str, Any]:
    """
    Tier 3: read the page's own OpenGraph / Twitter / <video> tags. Blocking.

    Raises HTTPException(422) when the page offers nothing usable.
    """
    try:
        with guarded_network(20, MAX_HTML_BYTES + 64 * 1024), _open_checked(url) as response:
            final_url = response.geturl()
            content_type = response.headers.get("Content-Type", "")
            if "html" not in content_type.lower():
                raise HTTPException(
                    status_code=422,
                    detail="No downloadable video or photo was found at that link.",
                )
            # Read in pieces against a deadline: the socket timeout alone would
            # let a server drip one byte at a time forever.
            deadline = time.monotonic() + 10
            body = b""
            while len(body) < MAX_HTML_BYTES and time.monotonic() < deadline:
                chunk = response.read1(64 * 1024)
                if not chunk:
                    break
                body += chunk
            charset = response.headers.get_content_charset() or "utf-8"
    except HTTPError as error:
        error.close()
        if error.code in (401, 403, 999):
            detail = "That site refused the request. The post may need a sign-in."
        else:
            detail = f"That page could not be opened (the site replied {error.code})."
        raise HTTPException(status_code=422, detail=detail)
    except (OSError, ValueError, ProtocolError) as error:
        refused = _refusal(str(error))
        if refused:
            raise refused
        if isinstance(getattr(error, "reason", error), ssl.SSLError):
            raise _classify_media_error("certificate verify failed")
        raise HTTPException(status_code=422, detail="That page could not be opened.")

    if looks_like_login(final_url):
        raise HTTPException(
            status_code=422,
            detail="That post needs a sign-in, so it cannot be fetched.",
        )

    try:
        html = body[:MAX_HTML_BYTES].decode(charset, "replace")
    except LookupError:  # the page named an encoding that does not exist
        html = body[:MAX_HTML_BYTES].decode("utf-8", "replace")

    page = parse_page(html, final_url)
    info = _fallback_info(final_url, page.title, page.site_name)

    for video_url in page.videos[:3]:
        video = _probe_video(video_url, referer=final_url)
        if video:
            thumbnail = page.images[0] if page.images else ""
            return {**info, "_direct_video": video_url, "thumbnail": thumbnail, **video}

    # A player page instead of a file. Sites such as Vimeo refuse their normal
    # page but publish an embed that yt-dlp can read.
    for player_url in page.videos[:3]:
        if player_url != url and any(
            ie.suitable(player_url) for ie in _dedicated_extractors()
        ):
            try:
                player = _extract_info(assert_safe_url(player_url))
            except HTTPException:
                continue
            if player.get("formats"):
                # /api/download must start from the player too.
                return {**player, "_source_url": player_url}

    if page.is_video_page:
        # Its images are only the poster. Offering that as "the photo" would
        # hide the fact that the video could not be read.
        raise HTTPException(
            status_code=422,
            detail="That page has a video, but it cannot be downloaded from here.",
        )

    with ThreadPoolExecutor(max_workers=6) as pool:
        photos = [
            photo
            for photo in pool.map(
                lambda image: _probe_photo(image, final_url), page.images[:MAX_PAGE_IMAGES]
            )
            if photo
        ]
    if not photos:
        raise HTTPException(
            status_code=422,
            detail=(
                "No public video or photo was found on that page. It may need "
                "a sign-in, or it may only contain text."
            ),
        )
    return {**info, "entries": photos}


def _has_media(info: dict[str, Any]) -> bool:
    return bool(
        info.get("formats") or info.get("url") or any(info.get("entries") or [])
    )


def load_media(resolved: Resolved) -> dict[str, Any]:
    """
    Find the media behind a resolved link. Blocking.

    Tier 1 - the URL is a video or image file.
    Tier 2 - yt-dlp knows the site, or finds a player on the page.
    Tier 3 - the page's own OpenGraph / Twitter / <video> tags.
    """
    if resolved.kind:
        info = _direct_file_info(resolved.url, resolved.kind)
        if info:
            return info

    if looks_like_login(resolved.url):
        raise HTTPException(
            status_code=422,
            detail="That post needs a sign-in, so it cannot be fetched.",
        )

    try:
        info = _extract_info(resolved.url)
        # Lazy playlists are read once here and used several times later.
        if info.get("entries") is not None:
            info["entries"] = list(info["entries"])
        if _has_media(info):
            return info
        ytdlp_error = None
    except HTTPException as error:
        # Blocked address, bot check or broken TLS: the page would only repeat
        # it, or answer with a placeholder image.
        if error.status_code != 422 and error.status_code != 500:
            raise
        ytdlp_error = error

    try:
        return _page_info(resolved.url)
    except HTTPException as page_error:
        # yt-dlp's reason ("private", "removed") beats "nothing found", unless
        # it is only a raw extractor message.
        if (
            ytdlp_error is not None
            and page_error.status_code == 422
            and not str(ytdlp_error.detail).startswith(("Could not read", "Unexpected", "No downloadable"))
        ):
            raise ytdlp_error
        raise


# ---------------------------------------------------------------------------
# GET /api/health
# ---------------------------------------------------------------------------


@app.get("/api/health", response_model=HealthResponse, tags=["system"])
async def health(request: HttpRequest) -> HealthResponse:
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
        password_required=not (ALLOW_NO_PASSWORD and not APP_PASSWORD),
        authenticated=is_authenticated(request.cookies),
    )


# ---------------------------------------------------------------------------
# POST /api/login
# ---------------------------------------------------------------------------


@app.post("/api/login", status_code=204, tags=["system"])
async def login(payload: LoginRequest, request: HttpRequest) -> Response:
    """Exchange the password for a session cookie scripts cannot read."""
    if not APP_PASSWORD:
        raise HTTPException(status_code=503, detail=NO_PASSWORD_HINT)

    if not hmac.compare_digest(payload.password.encode(), APP_PASSWORD.encode()):
        # Slows a single guesser down. Not a rate limit - see backend/README.md.
        await asyncio.sleep(1)
        raise HTTPException(status_code=401, detail="Wrong password.")

    expires = str(int(time.time()) + SESSION_SECONDS)
    response = Response(status_code=204)
    response.set_cookie(
        SESSION_COOKIE,
        f"{expires}.{_sign_session(expires)}",
        max_age=SESSION_SECONDS,
        httponly=True,
        samesite="lax",
        secure=ON_VERCEL or request.url.scheme == "https",
        path="/api",
    )
    return response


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
        422 - valid link, but private / removed / no video or photo in it
        500 - unexpected extractor failure
    """
    # Context variables are per request here, so there is nothing to reset.
    _request_budget.set(Budget(MAX_EXTRACT_SECONDS))
    resolved = await run_in_threadpool(resolve_media_url, payload.url)
    info = await run_in_threadpool(load_media, resolved)

    try:
        return build_media_item(
            info,
            info.get("_source_url", resolved.url),
            resolved.platform,
            can_merge=ffmpeg_available(),
        )
    except ValueError as error:
        raise HTTPException(status_code=422, detail=str(error))


# ---------------------------------------------------------------------------
# GET /api/download
# ---------------------------------------------------------------------------


def _stop_when_too_big(progress: dict[str, Any]) -> None:
    """yt-dlp progress hook: give up as soon as the limit is passed."""
    if (progress.get("downloaded_bytes") or 0) > MAX_FILE_SIZE_BYTES:
        raise _too_big()


def _fetch_file(
    url: str, destination: Path, referer: str = "", max_bytes: Optional[int] = None
) -> None:
    """Stream one file to disk within the size and time limits. Blocking."""
    limit = MAX_FILE_SIZE_BYTES if max_bytes is None else max_bytes
    with guarded_network(MAX_DOWNLOAD_SECONDS), _open_checked(url, timeout=30, referer=referer) as response:
        with destination.open("wb") as output:
            written = 0
            while chunk := response.read(1024 * 1024):
                written += len(chunk)
                if written > limit:
                    raise _too_big()
                output.write(chunk)


def _download_direct(resolved: Resolved, workdir: str, bitrate: Optional[int]) -> Path:
    """Download a Tier 1 / Tier 3 video file, or its audio as MP3. Blocking."""
    info = load_media(resolved)
    if not info.get("_direct_video"):
        raise HTTPException(
            status_code=422, detail="That page no longer offers a direct video file."
        )

    video = Path(workdir) / f"{safe_filename(info['title'])}.{info['ext']}"
    _fetch_file(info["_direct_video"], video, info["_referer"])
    _require_media_file(video)
    if bitrate is None:
        return video

    audio = video.with_suffix(".mp3")
    budget = _request_budget.get()
    try:
        result = subprocess.run(  # noqa: S603 - fixed arguments, no shell
            [
                "ffmpeg", "-nostdin", "-loglevel", "error",
                *FFMPEG_INPUT_LIMITS, "-i", f"file:{video}",
                "-vn", "-b:a", f"{bitrate}k", f"file:{audio}",
            ],
            capture_output=True,
            timeout=budget.remaining() if budget else MAX_DOWNLOAD_SECONDS,
            check=False,
        )
    except subprocess.TimeoutExpired:
        raise LimitError(SLOW_MESSAGE) from None
    if result.returncode != 0 or not audio.exists():
        raise HTTPException(status_code=422, detail="That video has no audio track.")
    return audio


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
        "playlist_items": "1",
        "progress_hooks": [_stop_when_too_big],
        "merge_output_format": "mp4",
    }

    with (
        guarded_network(METADATA_SECONDS, MAX_METADATA_BYTES),
        GuardedYoutubeDL(options) as ydl,
    ):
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
            "playlist_items": "1",
            "progress_hooks": [_stop_when_too_big],
            "postprocessors": [
                {
                    "key": "FFmpegExtractAudio",
                    "preferredcodec": "mp3",
                    "preferredquality": str(bitrate),
                }
            ],
        }

        try:
            with (
                guarded_network(METADATA_SECONDS, MAX_METADATA_BYTES),
                GuardedYoutubeDL(options) as ydl,
            ):
                ydl.download([url])
            return _only_file_in(workdir, preferred_suffix=".mp3")
        except HTTPException:  # over the size limit; "best" is only bigger
            raise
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


def _fetch_image(
    image_url: str,
    folder: Path,
    name: str,
    referer: str = "",
    max_bytes: Optional[int] = None,
) -> Path:
    """
    Download one image and name it after what it really is. Blocking.

    The extension comes from the bytes, not the URL, and anything that is not
    an image (an error page, say) is refused rather than saved as a photo.
    """
    path = folder / f"{name}.part"
    _fetch_file(image_url, path, referer, max_bytes)

    with path.open("rb") as image:
        details = image_info(image.read(64))
    if details is None:
        raise HTTPException(
            status_code=422, detail="The site did not return a usable image."
        )
    return path.rename(folder / f"{name}.{details[0]}")


def _build_zip(urls: dict[int, str], archive_path: Path, referer: str = "") -> None:
    """
    Download numbered photos into one ZIP. Blocking.

    The size limit covers the photos TOGETHER, and is checked while they are
    being fetched rather than once everything is already on disk.
    """
    folder = archive_path.parent / "images"
    folder.mkdir()
    left = MAX_FILE_SIZE_BYTES
    for number, url in urls.items():
        left -= _fetch_image(url, folder, f"{number:02d}", referer, left).stat().st_size

    with zipfile.ZipFile(archive_path, "w", zipfile.ZIP_DEFLATED) as archive:
        for image in sorted(folder.iterdir()):
            archive.write(image, arcname=image.name)


def _collect_photo_urls(info: dict[str, Any]) -> list[str]:
    """Image URLs in the exact order (and numbering) /api/extract returned."""
    images = [e for e in (info.get("entries") or []) if e and looks_like_image(e)]
    return [photo["src"] for photo in build_photos(images, "")]


def _too_big(size: Optional[int] = None) -> HTTPException:
    actual = f"{size / 1024 / 1024:.0f} MB, " if size else ""
    return HTTPException(
        status_code=413,
        detail=(
            f"That file is {actual}over the {MAX_FILE_SIZE_MB} MB limit. Pick a "
            "lower quality, or raise MAX_FILE_SIZE_MB in backend/.env."
        ),
    )


def _enforce_size_limit(path: Path) -> None:
    """Refuse to send anything over MAX_FILE_SIZE_MB."""
    size = path.stat().st_size
    if size > MAX_FILE_SIZE_BYTES:
        raise _too_big(size)


#: By extension, so a .webm or .png is never announced as something else.
MEDIA_TYPES = {
    ".mp4": "video/mp4", ".m4v": "video/mp4", ".webm": "video/webm",
    ".mov": "video/quicktime", ".mkv": "video/x-matroska", ".mp3": "audio/mpeg",
    ".jpg": "image/jpeg", ".png": "image/png", ".webp": "image/webp",
    ".gif": "image/gif", ".zip": "application/zip",
}


@app.get("/api/download", tags=["media"])
async def download(
    background_tasks: BackgroundTasks,
    url: str = Query(..., description="The original post URL"),
    format_id: Optional[str] = Query(
        None,
        description=(
            "A `VideoFormat.id` exactly as /api/extract returned it, e.g. "
            "`bestvideo[height<=720][ext=mp4]+bestaudio[ext=m4a]/...`, or "
            "`direct` / `direct-mp3` for media that is one plain file"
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
        type=cover            the video's cover thumbnail
        type=image&index=2    one carousel photo
        type=zip&indexes=1,3  selected carousel photos as a ZIP (all if omitted)

    Everything is written into a fresh temporary directory which a
    BackgroundTask removes once the response has been fully delivered.
    """
    # Everything this request reads, over all streams, photos and retries: one
    # file of the largest allowed size, plus the pages needed to find it.
    _request_budget.set(
        Budget(MAX_DOWNLOAD_SECONDS, MAX_FILE_SIZE_BYTES + 8 * 1024 * 1024 + MAX_METADATA_BYTES)
    )
    resolved = await run_in_threadpool(resolve_media_url, url)
    url = resolved.url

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
        if format_id in (DIRECT_VIDEO_ID, DIRECT_AUDIO_ID):
            path = await run_in_threadpool(
                _download_direct,
                resolved,
                workdir,
                bitrate if download_type == "mp3" else None,
            )

        elif download_type == "mp3":
            path = await run_in_threadpool(_download_audio, url, bitrate, workdir)

        elif download_type == "cover":
            # The cover thumbnail has to come through the server in live mode.
            # In demo mode the poster is an inline SVG data-URI, so the browser
            # can paint it onto a canvas and export a JPEG locally - but a real
            # CDN thumbnail is cross-origin and would TAINT the canvas, making
            # toDataURL() throw a SecurityError. Fetching it here sidesteps
            # that entirely and needs no CORS cooperation from the CDN.
            info = await run_in_threadpool(load_media, resolved)

            thumbnail = info.get("thumbnail")
            if not thumbnail:
                thumbnails = info.get("thumbnails") or []
                thumbnail = thumbnails[-1].get("url") if thumbnails else None

            if not thumbnail:
                raise HTTPException(
                    status_code=422, detail="That post has no cover image."
                )

            title = safe_filename(info.get("title") or "prismfetch")
            path = await run_in_threadpool(
                _fetch_image,
                thumbnail,
                Path(workdir),
                f"{title} - cover",
                info.get("_referer", ""),
            )

        elif download_type in ("image", "zip"):
            info = await run_in_threadpool(load_media, resolved)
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
                path = await run_in_threadpool(
                    _fetch_image,
                    photo_urls[index - 1],
                    Path(workdir),
                    f"{title} - {index}",
                    info.get("_referer", ""),
                )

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

                # Each photo once: "1,1,1,..." must not fetch it again and again.
                wanted = sorted({i for i in wanted if 1 <= i <= len(photo_urls)})
                if not wanted:
                    raise HTTPException(
                        status_code=422, detail="No valid photo indexes were given."
                    )

                path = Path(workdir) / f"{title}.zip"
                await run_in_threadpool(
                    _build_zip,
                    {i: photo_urls[i - 1] for i in wanted},
                    path,
                    info.get("_referer", ""),
                )

        else:
            if not format_id:
                raise HTTPException(
                    status_code=400,
                    detail="Pass either `format_id` or `type` (mp3 / image / zip).",
                )
            if not is_issued_selector(format_id):
                raise HTTPException(
                    status_code=400,
                    detail="Unknown `format_id`. Use one returned by /api/extract.",
                )
            path = await run_in_threadpool(_download_media, url, format_id, workdir)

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
        refused = _refusal(str(error))
        if refused:
            raise refused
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
        media_type=MEDIA_TYPES.get(path.suffix.lower(), "application/octet-stream"),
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
