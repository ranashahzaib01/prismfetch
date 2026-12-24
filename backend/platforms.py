"""
backend/platforms.py
-----------------------------------------------------------------------------
The platform registry - the Python mirror of `SUPPORTED_PLATFORMS` in the
frontend's `data/mockMedia.ts`.

Why this file exists
    The frontend's `PlatformInfo` type is a CLOSED contract: `PlatformId` is a
    union of exactly six string literals, and `accent` must be a real pair of
    Tailwind gradient classes. The backend therefore cannot invent platforms -
    it has to answer with one of these six entries, or reject the link.

    Keeping the table here (rather than scattered through main.py) means the
    two sides of the app stay in step: if you add a seventh platform to
    `SUPPORTED_PLATFORMS` in the frontend, copy the same row into PLATFORMS
    below and everything else follows.

To support more of yt-dlp's ~1800 sites
    1. Add the row here (id, name, domains, accent, ...).
    2. Add the matching entry to `SUPPORTED_PLATFORMS` in data/mockMedia.ts
       and widen the `PlatformId` union.
    Nothing else needs to change.
-----------------------------------------------------------------------------
"""

from __future__ import annotations

from typing import Any, Optional
from urllib.parse import urlparse

# Each dict is serialised straight into the frontend's `PlatformInfo` shape,
# so the keys are camelCase on purpose - they cross the wire as-is.
PLATFORMS: list[dict[str, Any]] = [
    {
        "id": "youtube",
        "name": "YouTube",
        "domains": ["youtube.com", "youtu.be", "m.youtube.com"],
        "sampleUrl": "https://www.youtube.com/watch?v=prismfetch-demo",
        "accent": "from-rose-500/80 to-red-600/80",
        "demoKind": "video",
        "blurb": "Full videos and Shorts, plus isolated audio.",
        "formatChips": ["MP4", "MP3", "Thumbnail", "Up to 4K"],
    },
    {
        "id": "instagram",
        "name": "Instagram",
        "domains": ["instagram.com", "instagr.am"],
        "sampleUrl": "https://www.instagram.com/p/prismfetch-carousel/",
        "accent": "from-fuchsia-500/80 to-amber-500/80",
        "demoKind": "carousel",
        "blurb": "Reels, single posts and multi-photo carousels.",
        "formatChips": ["MP4", "Carousel ZIP", "Stories"],
    },
    {
        "id": "tiktok",
        "name": "TikTok",
        "domains": ["tiktok.com", "vm.tiktok.com"],
        "sampleUrl": "https://www.tiktok.com/@prismfetch/video/7312004455",
        "accent": "from-cyan-400/80 to-pink-500/80",
        "demoKind": "video",
        "blurb": "Clips saved without the platform watermark.",
        "formatChips": ["MP4", "No Watermark", "MP3"],
    },
    {
        "id": "facebook",
        "name": "Facebook",
        "domains": ["facebook.com", "fb.watch", "fb.com"],
        "sampleUrl": "https://www.facebook.com/prismfetch/videos/88120455/",
        "accent": "from-blue-500/80 to-indigo-600/80",
        "demoKind": "video",
        "blurb": "Public videos, Reels and Watch clips.",
        "formatChips": ["MP4", "MP3", "HD"],
    },
    {
        "id": "twitter",
        "name": "X (Twitter)",
        "domains": ["twitter.com", "x.com", "t.co"],
        "sampleUrl": "https://x.com/prismfetch/status/1744920031",
        "accent": "from-slate-300/80 to-slate-500/80",
        "demoKind": "video",
        "blurb": "Videos and GIFs straight from any public post.",
        "formatChips": ["MP4", "GIF", "MP3"],
    },
    {
        "id": "pinterest",
        "name": "Pinterest",
        "domains": ["pinterest.com", "pin.it", "pinterest.co.uk"],
        "sampleUrl": "https://www.pinterest.com/pin/prismfetch-board-902/",
        "accent": "from-red-400/80 to-rose-600/80",
        "demoKind": "carousel",
        "blurb": "Pins, idea pins and full image boards.",
        "formatChips": ["JPG", "Carousel ZIP", "MP4"],
    },
]

#: Human list used in the "unsupported platform" error message.
PLATFORM_NAMES = ", ".join(p["name"] for p in PLATFORMS)


def detect_platform(url: str) -> Optional[dict[str, Any]]:
    """
    Return the PLATFORMS row matching this URL, or None.

    Mirrors `detectPlatform()` in data/mockMedia.ts: the protocol and a
    leading "www." are stripped, then the host is compared against each
    platform's domains, allowing subdomains.
    """
    try:
        host = (urlparse(url).hostname or "").lower()
    except ValueError:
        return None

    if not host:
        return None

    if host.startswith("www."):
        host = host[4:]

    for platform in PLATFORMS:
        for domain in platform["domains"]:
            if host == domain or host.endswith("." + domain):
                return platform

    return None
