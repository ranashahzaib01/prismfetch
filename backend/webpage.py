"""
backend/webpage.py
-----------------------------------------------------------------------------
Reads media out of raw bytes: the tags of an HTML page (Tier 3) and the header
of an image file. Pure parsing - this module never touches the network, so
every fetch stays in main.py behind the SSRF guard.
-----------------------------------------------------------------------------
"""

from __future__ import annotations

import re
import struct
from dataclasses import dataclass, field
from html.parser import HTMLParser
from pathlib import PurePosixPath
from typing import Optional
from urllib.parse import unquote, urljoin, urlparse

VIDEO_EXTS = {"mp4", "webm", "mov", "m4v"}
PHOTO_EXTS = {"jpg", "jpeg", "png", "webp", "gif"}

#: Smaller than this on either side is an icon or avatar, not the photo.
MIN_IMAGE_SIDE = 200

_VIDEO_TAGS = ("og:video:secure_url", "og:video:url", "og:video", "twitter:player:stream")
_IMAGE_TAGS = ("og:image:secure_url", "og:image:url", "og:image", "twitter:image", "twitter:image:src")

# Whole words only, so "silicon-valley.jpg" is not mistaken for an icon.
_JUNK_IMAGE = re.compile(
    r"(?:^|[/_.-])(?:logo|icon|favicon|avatar|sprite|profile-displayphoto|apple-touch-icon)s?(?:[/_.-]|$)"
)

_LOGIN_PATH = re.compile(
    r"/(?:log-?in|sign-?in|authwall|checkpoint|accounts/login)(?:[/.]|$)", re.IGNORECASE
)


def url_ext(url: str) -> str:
    """Lower-case extension of the URL's path, without the dot."""
    return PurePosixPath(unquote(urlparse(url).path)).suffix.lower().lstrip(".")


def media_kind(url: str, content_type: str = "") -> Optional[str]:
    """
    "video", "image" or None.

    The Content-Type wins over the extension: a wiki page called `Cat.jpg` is
    HTML. The extension only decides when the server gave no useful type.
    """
    mime = content_type.split(";")[0].strip().lower()
    if mime.startswith("video/"):
        return "video"
    if mime.startswith("image/"):
        return None if "svg" in mime or "icon" in mime else "image"
    if mime and mime not in ("application/octet-stream", "binary/octet-stream"):
        return None

    ext = url_ext(url)
    if ext in VIDEO_EXTS:
        return "video"
    return "image" if ext in PHOTO_EXTS else None


def looks_like_login(url: str) -> bool:
    """True when a URL is a sign-in page rather than the post itself."""
    return bool(_LOGIN_PATH.search(urlparse(url).path))


@dataclass
class PageMedia:
    """What a page's tags say about it, with absolute URLs."""

    title: str = ""
    site_name: str = ""
    videos: list[str] = field(default_factory=list)
    images: list[str] = field(default_factory=list)
    #: The page describes itself as a video. Its images are then only posters.
    is_video_page: bool = False


class _TagCollector(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.meta: list[tuple[str, str]] = []
        self.video_sources: list[str] = []
        self.base = ""
        self.title = ""
        self._in_title = False
        self._in_video = False

    def handle_starttag(self, tag: str, attrs: list[tuple[str, Optional[str]]]) -> None:
        values = {name: (value or "").strip() for name, value in attrs}
        if tag == "meta":
            name = (values.get("property") or values.get("name") or "").lower()
            if name and values.get("content"):
                self.meta.append((name, values["content"]))
        elif tag == "base" and not self.base:
            self.base = values.get("href", "")
        elif tag == "title" and not self.title:
            self._in_title = True
        elif tag == "video" or (tag == "source" and self._in_video):
            self._in_video = True
            if values.get("src"):
                self.video_sources.append(values["src"])

    def handle_endtag(self, tag: str) -> None:
        if tag == "title":
            self._in_title = False
        elif tag == "video":
            self._in_video = False

    def handle_data(self, data: str) -> None:
        if self._in_title:
            self.title += data


def _absolute(urls: list[str], base: str) -> list[str]:
    """Absolute http(s) URLs, without repeats, in page order."""
    result: dict[str, str] = {}
    for url in urls:
        try:
            full = urljoin(base, url)
            parsed = urlparse(full)
        except ValueError:
            continue
        if parsed.scheme not in ("http", "https"):
            continue
        # The same file is often listed twice with different resize queries.
        # Without a file extension the query may BE the identity, so keep it.
        key = parsed.netloc + parsed.path if url_ext(full) else full
        result.setdefault(key, full)
    return list(result.values())


def parse_page(html: str, page_url: str) -> PageMedia:
    """Collect OpenGraph / Twitter / <video> media from an HTML document."""
    parser = _TagCollector()
    parser.feed(html)

    first: dict[str, str] = {}
    for name, value in parser.meta:
        first.setdefault(name, value)

    base = urljoin(page_url, parser.base) if parser.base else page_url
    videos = [v for tag in _VIDEO_TAGS for n, v in parser.meta if n == tag]
    images = [v for tag in _IMAGE_TAGS for n, v in parser.meta if n == tag]

    title = first.get("og:title") or first.get("twitter:title") or parser.title
    return PageMedia(
        title=" ".join(title.split()),
        site_name=first.get("og:site_name", ""),
        videos=_absolute(videos + parser.video_sources, base),
        images=[
            url
            for url in _absolute(images, base)
            if not _JUNK_IMAGE.search(urlparse(url).path.lower())
            and url_ext(url) not in ("svg", "ico")
        ],
        is_video_page=bool(videos) or first.get("og:type", "").startswith("video"),
    )


def image_info(data: bytes) -> Optional[tuple[str, int, int]]:
    """(extension, width, height) from an image's first bytes, else None."""
    try:
        if data.startswith(b"\x89PNG\r\n\x1a\n"):
            return ("png", *struct.unpack(">II", data[16:24]))
        if data[:6] in (b"GIF87a", b"GIF89a"):
            return ("gif", *struct.unpack("<HH", data[6:10]))
        if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
            return ("webp", *_webp_size(data))
        if data.startswith(b"\xff\xd8"):
            return ("jpg", *_jpeg_size(data))
    except (struct.error, IndexError):
        pass
    return None


def _webp_size(data: bytes) -> tuple[int, int]:
    chunk = data[12:16]
    if chunk == b"VP8X":
        return (
            int.from_bytes(data[24:27], "little") + 1,
            int.from_bytes(data[27:30], "little") + 1,
        )
    if chunk == b"VP8L":
        bits = struct.unpack("<I", data[21:25])[0]
        return (bits & 0x3FFF) + 1, ((bits >> 14) & 0x3FFF) + 1
    width, height = struct.unpack("<HH", data[26:30])
    return width & 0x3FFF, height & 0x3FFF


def _jpeg_size(data: bytes) -> tuple[int, int]:
    """Walk the JPEG segments to the frame header. (0, 0) = not in this slice."""
    position = 2
    while position + 9 <= len(data):
        if data[position] != 0xFF:
            break
        marker = data[position + 1]
        if marker == 0xFF:
            position += 1
            continue
        if 0xC0 <= marker <= 0xCF and marker not in (0xC4, 0xC8, 0xCC):
            height, width = struct.unpack(">HH", data[position + 5 : position + 9])
            return width, height
        position += 2 + struct.unpack(">H", data[position + 2 : position + 4])[0]
    return 0, 0
