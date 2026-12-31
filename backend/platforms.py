"""
backend/platforms.py
-----------------------------------------------------------------------------
The platform registry - the Python mirror of `SUPPORTED_PLATFORMS` in the
frontend's `data/mockMedia.ts`.

Any public site is accepted. The rows below only give well-known networks
their own name, colour and blurb; every other host gets a generic row built by
`web_platform()` and labelled with its real domain.

To feature another network, add the row here AND in `SUPPORTED_PLATFORMS`
(widening the `PlatformId` union there).
-----------------------------------------------------------------------------
"""

from __future__ import annotations

from typing import Any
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
    {
        "id": "linkedin",
        "name": "LinkedIn",
        "domains": ["linkedin.com", "lnkd.in"],
        "sampleUrl": "https://www.linkedin.com/posts/prismfetch-demo-photo",
        "accent": "from-sky-500/80 to-blue-700/80",
        "demoKind": "carousel",
        "blurb": "Photos and videos from public posts.",
        "formatChips": ["JPG", "MP4", "MP3"],
    },
    {
        "id": "reddit",
        "name": "Reddit",
        "domains": ["reddit.com", "redd.it"],
        "sampleUrl": "https://www.reddit.com/r/prismfetch/comments/demo/",
        "accent": "from-orange-400/80 to-red-500/80",
        "demoKind": "video",
        "blurb": "Hosted videos with sound, plus image posts.",
        "formatChips": ["MP4", "MP3", "JPG"],
    },
]


def _host_of(url: str) -> str:
    """Lower-case hostname without a leading "www."."""
    try:
        host = (urlparse(url).hostname or "").lower()
    except ValueError:
        return ""
    return host[4:] if host.startswith("www.") else host


def web_platform(host: str) -> dict[str, Any]:
    """The generic row for a site without an entry above."""
    return {
        "id": "web",
        "name": host,
        "domains": [host],
        "sampleUrl": f"https://{host}/",
        "accent": "from-teal-400/80 to-indigo-500/80",
        "demoKind": "video",
        "blurb": "Any public page with a video or photo.",
        "formatChips": ["MP4", "MP3", "JPG"],
    }


def detect_platform(url: str) -> dict[str, Any]:
    """
    The featured row matching this URL, or a generic one named after its host.

    Mirrors `detectPlatform()` in data/mockMedia.ts: "www." is stripped, then
    the host is compared with each platform's domains, allowing subdomains.
    """
    host = _host_of(url)

    for platform in PLATFORMS:
        for domain in platform["domains"]:
            if host == domain or host.endswith("." + domain):
                return platform

    return web_platform(host)
