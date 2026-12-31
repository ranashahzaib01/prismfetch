"""
backend/extractor.py
-----------------------------------------------------------------------------
Turns yt-dlp's sprawling `info` dictionary into the EXACT `MediaItem` shape
that the PrismFetch UI already understands (see data/mockMedia.ts).

The single rule that governs this file:

    EVERY DISPLAY STRING IS PRE-FORMATTED HERE.

    The frontend renders `sizeLabel`, `durationLabel` and `stats.*` verbatim -
    it performs no number formatting, no byte maths and no relative dates.
    That keeps server and client markup identical during hydration, and it
    means this module is the only place those decisions live.

Two shapes can come back:
    * VideoMedia    - `type: "video"`, with `thumbnail`, `durationLabel`
                      and a `formats[]` list.
    * CarouselMedia - `type: "carousel"`, with a `photos[]` list.
-----------------------------------------------------------------------------
"""

from __future__ import annotations

import math
import re
from datetime import datetime, timezone
from typing import Any, Optional

# File extensions that mark a carousel entry as a photo rather than a clip.
IMAGE_EXTS = {"jpg", "jpeg", "png", "webp", "gif", "heic", "bmp"}

# The video resolutions PrismFetch offers, highest first.
TARGET_HEIGHTS = (1080, 720, 480)

# MP3 bitrates offered by the audio row, mirroring AUDIO_QUALITIES in the
# frontend. The key is the bitrate in kbps.
AUDIO_BITRATES = (320, 192, 128)

# `VideoFormat.id` values for media that is one plain file, not a yt-dlp format.
DIRECT_VIDEO_ID = "direct"
DIRECT_AUDIO_ID = "direct-mp3"


# ===========================================================================
# 1. Formatting helpers - every user-visible string is produced here
# ===========================================================================


def human_size(num_bytes: Optional[float]) -> str:
    """Bytes -> "148.6 MB". Returns "Unknown size" when yt-dlp has no figure."""
    if not num_bytes or num_bytes <= 0:
        return "Unknown size"

    units = ("B", "KB", "MB", "GB", "TB")
    index = min(int(math.log(num_bytes, 1024)), len(units) - 1)
    value = num_bytes / (1024**index)
    # Whole numbers for bytes/KB, one decimal from MB up.
    return f"{value:.0f} {units[index]}" if index < 2 else f"{value:.1f} {units[index]}"


def human_count(value: Optional[int], noun: str) -> str:
    """1_250_000, "views" -> "1.3M views". Unknown counts read "- views"."""
    if value is None or value < 0:
        return f"- {noun}"
    if value < 1_000:
        return f"{value} {noun}"
    if value < 1_000_000:
        return f"{value / 1_000:.1f}K {noun}".replace(".0K", "K")
    if value < 1_000_000_000:
        return f"{value / 1_000_000:.1f}M {noun}".replace(".0M", "M")
    return f"{value / 1_000_000_000:.1f}B {noun}".replace(".0B", "B")


def duration_label(seconds: Optional[float]) -> str:
    """Seconds -> "12:48", or "1:02:48" once past an hour."""
    if not seconds or seconds <= 0:
        return "--:--"

    total = int(seconds)
    hours, remainder = divmod(total, 3600)
    minutes, secs = divmod(remainder, 60)
    if hours:
        return f"{hours}:{minutes:02d}:{secs:02d}"
    return f"{minutes}:{secs:02d}"


def relative_upload(upload_date: Optional[str], timestamp: Optional[int]) -> str:
    """
    yt-dlp's `upload_date` ("20241103") or `timestamp` -> "3 weeks ago".

    Computed server-side on purpose: the frontend never formats dates, which
    is what stops locale differences from causing a hydration mismatch.
    """
    moment: Optional[datetime] = None

    if timestamp:
        try:
            moment = datetime.fromtimestamp(int(timestamp), tz=timezone.utc)
        except (ValueError, OSError, OverflowError):
            moment = None

    if moment is None and upload_date:
        try:
            moment = datetime.strptime(str(upload_date), "%Y%m%d").replace(
                tzinfo=timezone.utc
            )
        except ValueError:
            moment = None

    if moment is None:
        return "Unknown date"

    days = max(0, (datetime.now(tz=timezone.utc) - moment).days)
    if days == 0:
        return "today"
    if days == 1:
        return "yesterday"
    if days < 7:
        return f"{days} days ago"
    if days < 30:
        weeks = round(days / 7)
        return f"{weeks} week{'s' if weeks != 1 else ''} ago"
    if days < 365:
        months = round(days / 30)
        return f"{months} month{'s' if months != 1 else ''} ago"

    years = round(days / 365)
    return f"{years} year{'s' if years != 1 else ''} ago"


# ===========================================================================
# 2. Format selection
# ===========================================================================


def _format_size(fmt: dict[str, Any]) -> Optional[float]:
    """Best available size figure for one yt-dlp format entry."""
    return fmt.get("filesize") or fmt.get("filesize_approx")


def _short_side(fmt: dict[str, Any]) -> Optional[int]:
    """
    The dimension that names a resolution, e.g. 1080 for "1080p".

    Portrait video is why this exists. A 1080p TikTok clip is 1080x1920, and
    yt-dlp reports `height: 1920` for it - so reading `height` alone would
    label that clip "1920p" and, worse, a selector of `height<=1080` would
    match nothing at all. The short side is 1080 in BOTH orientations, which
    is exactly what people mean by "1080p".
    """
    width, height = fmt.get("width"), fmt.get("height")
    if width and height:
        return min(width, height)
    return height or width


def _best_audio_size(formats: list[dict[str, Any]]) -> float:
    """Size of the smallest usable audio-only stream, for merge estimates."""
    audio_sizes = [
        _format_size(f) or 0
        for f in formats
        if f.get("vcodec") == "none" and f.get("acodec") != "none"
    ]
    usable = [size for size in audio_sizes if size > 0]
    return min(usable) if usable else 0.0


#: For sites that publish one file and no resolution.
BEST_SELECTOR = "bestvideo[ext=mp4]+bestaudio[ext=m4a]/best/bestvideo+bestaudio/bestvideo"


def _rung_selector(dimension: str, height: int, silent: bool) -> str:
    """The yt-dlp selector for "at most this resolution"."""
    return (
        f"bestvideo[{dimension}<={height}][ext=mp4]+bestaudio[ext=m4a]/"
        f"best[{dimension}<={height}][ext=mp4]/"
        f"best[{dimension}<={height}]/"
        # Sites that only publish separate non-MP4 streams.
        f"bestvideo[{dimension}<={height}]+bestaudio"
        + (f"/bestvideo[{dimension}<={height}]" if silent else "")
    )


#: Combined files that a site names instead of giving a resolution. Facebook is
#: the main one: `hd` and `sd`, each a complete MP4 with picture and sound.
NAMED_QUALITIES = ("hd", "sd")

NEEDS_FFMPEG_NOTE = (
    "This site only publishes the picture and the sound as separate files. "
    "Joining them needs ffmpeg, which is not installed on this server."
)
AUDIO_ONLY_NOTE = "The site published no video for this link, only sound."


def _named_selector(name: str) -> str:
    """The yt-dlp selector for a NAMED_QUALITIES file. `best` = has both tracks."""
    return f"best[format_id*={name}][ext=mp4]/best[format_id*={name}]/best"


def _is_named(fmt: dict[str, Any], name: str) -> bool:
    """True for ids like "hd", "hd-1" and "progressive_hd_src"."""
    return name in re.split(r"[-_]", str(fmt.get("format_id") or "").lower())


def is_issued_selector(format_id: str) -> bool:
    """
    True only for a selector this module could have produced.

    The id comes back from the browser, and yt-dlp's selector language can ask
    for far more than one video ("all", "mergeall", "137,136,135").
    """
    if format_id == BEST_SELECTOR or format_id in map(_named_selector, NAMED_QUALITIES):
        return True
    match = re.match(r"bestvideo\[(width|height)<=([0-9]{1,5})\]", format_id)
    return match is not None and format_id in (
        _rung_selector(match[1], int(match[2]), silent=False),
        _rung_selector(match[1], int(match[2]), silent=True),
    )


def build_video_formats(
    info: dict[str, Any], can_merge: bool = True
) -> list[dict[str, Any]]:
    """
    Produce the `formats[]` array: the MP4 rows plus one MP3 row.

    `can_merge` says whether ffmpeg is there to join separate picture and sound
    files. Without it, only files that already hold both are offered, so that
    every row works and is labelled with the quality it really delivers.

    IMPORTANT - what goes in `VideoFormat.id`:
        It is a yt-dlp FORMAT SELECTOR string, not a raw format id such as
        "137". A selector lets yt-dlp merge the best video and audio streams
        for the requested height (which is how 1080p actually works on
        YouTube) and lets it fall back to a progressive stream when ffmpeg is
        unavailable. The frontend treats this field as an opaque key, so
        putting a selector here costs nothing and buys a lot of robustness.
    """
    # A single-file result has no list: the info dict itself is the format.
    raw_formats: list[dict[str, Any]] = info.get("formats") or (
        [info] if info.get("url") else []
    )
    audio_size = _best_audio_size(raw_formats)

    # Every format says "no audio track": a silent clip, so there is no MP3 to
    # offer and the merge selectors need a video-only fallback.
    silent = bool(raw_formats) and all(f.get("acodec") == "none" for f in raw_formats)

    # A picture-only file is usable when there is sound to join it with. (A
    # missing codec means "unknown", which yt-dlp also treats as both tracks.)
    has_audio_file = any(
        f.get("vcodec") == "none" and f.get("acodec") != "none" for f in raw_formats
    )
    combined_formats = [
        f for f in raw_formats if _may_have_video(f) and f.get("acodec") != "none"
    ]
    video_formats = [
        f
        for f in raw_formats
        if _may_have_video(f)
        and (f.get("acodec") != "none" or silent or (can_merge and has_audio_file))
    ]

    # Which dimension a yt-dlp selector must constrain. For landscape video
    # that is `height`; for portrait video (TikTok, Reels, Shorts) the short
    # side is the WIDTH, so filtering on height would select nothing.
    sized = [f for f in video_formats if f.get("width") and f.get("height")]
    portrait = bool(sized) and sum(
        1 for f in sized if f["height"] > f["width"]
    ) > len(sized) / 2
    dimension = "width" if portrait else "height"

    # Resolutions the source genuinely offers, named by their short side.
    available_heights = sorted(
        {side for f in video_formats if (side := _short_side(f))}
    )

    results: list[dict[str, Any]] = []
    seen_heights: set[int] = set()

    for target in TARGET_HEIGHTS:
        # A selector of `height<=target` resolves to the best format AT OR
        # BELOW the target, so the rung is labelled with the height the user
        # will actually receive - never with the target we asked for.
        #
        # This is what stops a broken button: a 720p-only source used to be
        # offered a "480p MP4" row whose selector matched nothing and failed
        # at download time. Now that source yields "720p" for the 1080 and 720
        # targets and "360p" (or whatever it really has) for the 480 target,
        # and duplicates collapse into one row.
        matching = [h for h in available_heights if h <= target]
        if not matching:
            continue

        height = max(matching)
        if height in seen_heights:
            continue
        seen_heights.add(height)

        # Size estimate: the largest video-only stream at this exact height
        # plus one audio track, since that is what gets merged.
        candidates = [f for f in video_formats if _short_side(f) == height]
        video_size = max((_format_size(f) or 0 for f in candidates), default=0)
        combined = (video_size + audio_size) if video_size else 0

        results.append(
            {
                "id": _rung_selector(dimension, height, silent),
                "label": f"{height}p MP4",
                "quality": f"{height}p",
                "container": "mp4",
                "sizeLabel": human_size(combined),
                "kind": "video",
            }
        )

    # Files named "hd" / "sd" have no resolution, so no row above covers them.
    for name in NAMED_QUALITIES:
        named = [f for f in combined_formats if not _short_side(f) and _is_named(f, name)]
        if named:
            results.append(
                {
                    "id": _named_selector(name),
                    "label": f"{name.upper()} MP4",
                    "quality": "High definition" if name == "hd" else "Standard definition",
                    "container": "mp4",
                    "sizeLabel": human_size(max(_format_size(f) or 0 for f in named)),
                    "kind": "video",
                }
            )

    # Many smaller sites publish one file and no resolution at all.
    if not results and video_formats:
        size = max((_format_size(f) or 0 for f in video_formats), default=0)
        results.append(
            {
                "id": BEST_SELECTOR,
                "label": "Best quality MP4",
                "quality": "Best available",
                "container": "mp4",
                "sizeLabel": human_size(size),
                "kind": "video",
            }
        )

    if silent:
        return results

    # Otherwise always offer audio. The UI's bitrate selector sends 320/192/128
    # as a separate query parameter, so one row is enough here.
    duration = info.get("duration") or 0
    mp3_bytes = (320 * 1000 / 8) * duration if duration else 0

    results.append(
        {
            "id": "mp3-audio",
            "label": "MP3 Audio",
            "quality": "320 kbps",
            "container": "mp3",
            "sizeLabel": human_size(mp3_bytes),
            "kind": "audio",
        }
    )

    return results


def _may_have_video(fmt: dict[str, Any]) -> bool:
    """A missing vcodec means "unknown", which usually turns out to be video."""
    if fmt.get("vcodec") == "none":
        return False
    return (fmt.get("ext") or "").lower() not in {"mp3", "m4a", "ogg", "opus", "wav", "flac", "aac"}


def build_direct_formats(size: Optional[int], ext: str) -> list[dict[str, Any]]:
    """
    Rows for a plain video file found by Tier 1 or Tier 3.

    The ids are markers, not yt-dlp selectors: /api/download sees them and
    fetches the file itself.
    """
    return [
        {
            "id": DIRECT_VIDEO_ID,
            "label": f"Original {ext.upper()}",
            "quality": "Original",
            "container": ext,
            "sizeLabel": human_size(size),
            "kind": "video",
        },
        {
            "id": DIRECT_AUDIO_ID,
            "label": "MP3 Audio",
            "quality": "320 kbps",
            "container": "mp3",
            "sizeLabel": "Unknown size",
            "kind": "audio",
        },
    ]


# ===========================================================================
# 3. Carousel detection
# ===========================================================================


def looks_like_image(entry: dict[str, Any]) -> bool:
    """True when a playlist entry is a photo rather than a clip."""
    if entry.get("_type") == "image":
        return True

    ext = (entry.get("ext") or "").lower()
    if ext in IMAGE_EXTS:
        return True

    url = (entry.get("url") or "").split("?")[0].lower()
    if any(url.endswith("." + e) for e in IMAGE_EXTS):
        return True

    # An entry with no video and no audio codec, but a thumbnail, is a photo.
    if entry.get("vcodec") == "none" and entry.get("acodec") == "none":
        return bool(entry.get("url") or entry.get("thumbnail"))

    return False


def _entry_image_url(entry: dict[str, Any]) -> Optional[str]:
    """The best full-resolution URL for a photo entry."""
    if entry.get("url"):
        return entry["url"]

    thumbnails = entry.get("thumbnails") or []
    if thumbnails:
        # yt-dlp orders thumbnails worst -> best.
        return thumbnails[-1].get("url")

    return entry.get("thumbnail")


def build_photos(entries: list[dict[str, Any]], title: str) -> list[dict[str, Any]]:
    """Produce the `photos[]` array for a CarouselMedia response."""
    photos: list[dict[str, Any]] = []

    for entry in entries:
        src = _entry_image_url(entry)
        if not src:
            continue

        # Counted after the skip: /api/download?index= uses this same list.
        index = len(photos) + 1
        photos.append(
            {
                "id": f"photo-{index}",
                "index": index,
                "src": src,
                # Intrinsic size reserves grid space and prevents layout shift.
                "width": entry.get("width") or 1080,
                "height": entry.get("height") or 1080,
                "sizeLabel": human_size(_format_size(entry)),
                "alt": f"Photo {index} from {title}",
                "format": (entry.get("ext") or "jpg").upper().replace("JPEG", "JPG"),
            }
        )

    return photos


# ===========================================================================
# 4. The entry point: info dict -> MediaItem
# ===========================================================================


def _best_thumbnail(info: dict[str, Any]) -> str:
    """Highest-resolution poster yt-dlp knows about."""
    if info.get("thumbnail"):
        return info["thumbnail"]

    thumbnails = info.get("thumbnails") or []
    if thumbnails:
        return thumbnails[-1].get("url") or ""

    return ""


def _stats(info: dict[str, Any]) -> dict[str, str]:
    """The pre-formatted stats block shared by both media types."""
    if info.get("_no_stats"):
        # Tier 1 / Tier 3: there is nothing to read them from, so the UI hides them.
        return {"views": "", "likes": "", "uploaded": ""}

    return {
        "views": human_count(info.get("view_count"), "views"),
        "likes": human_count(info.get("like_count"), "likes"),
        "uploaded": relative_upload(info.get("upload_date"), info.get("timestamp")),
    }


def _author(info: dict[str, Any]) -> tuple[str, str]:
    """(display name, @handle) with sensible fallbacks."""
    if info.get("_domain"):
        name = info.get("uploader") or info["_domain"]
        return name, info["_domain"] if name != info["_domain"] else ""

    name = (
        info.get("uploader")
        or info.get("channel")
        or info.get("creator")
        or "Unknown creator"
    )
    handle_source = info.get("uploader_id") or info.get("channel_id") or ""
    handle = str(handle_source).lstrip("@")
    return name, f"@{handle}" if handle else "@unknown"


def build_media_item(
    info: dict[str, Any],
    source_url: str,
    platform: dict[str, Any],
    can_merge: bool = True,
) -> dict[str, Any]:
    """
    Map a yt-dlp `info` dict onto the frontend's `MediaItem` union.

    Raises ValueError when the link resolved to something with no usable
    media at all, so the caller can turn it into a clean HTTP 422.
    """
    entries = info.get("entries")

    # ---- Carousel: a playlist whose entries are images -------------------
    if entries:
        entry_list = [e for e in entries if e]
        image_entries = [e for e in entry_list if looks_like_image(e)]

        # Treat it as a carousel only when the images are the point.
        if image_entries and len(image_entries) >= len(entry_list) / 2:
            title = info.get("title") or "Untitled post"
            photos = build_photos(image_entries, title)

            if not photos:
                raise ValueError("That post has no downloadable images.")

            author, handle = _author(info)
            return {
                "id": str(info.get("id") or source_url),
                "type": "carousel",
                "sourceUrl": source_url,
                "platform": platform,
                "title": title,
                "author": author,
                "authorHandle": handle,
                "stats": _stats(info),
                "photos": photos,
            }

        # A playlist of videos: preview the first one.
        video_entries = [e for e in entry_list if not looks_like_image(e)]
        if not video_entries:
            raise ValueError("That link contains no downloadable media.")
        info = video_entries[0]

    # ---- Video -----------------------------------------------------------
    if info.get("_direct_video"):
        formats = build_direct_formats(info.get("filesize"), info["ext"])
    else:
        formats = build_video_formats(info, can_merge)

    # Only the MP3 row (or nothing): tell the UI why there is no video button.
    note = ""
    if not any(row["kind"] == "video" for row in formats):
        if any(_may_have_video(f) for f in info.get("formats") or []):
            note = NEEDS_FFMPEG_NOTE
        elif info.get("duration"):
            note = AUDIO_ONLY_NOTE
        else:
            raise ValueError("No downloadable video or audio stream was found.")

    author, handle = _author(info)
    return {
        "id": str(info.get("id") or source_url),
        "type": "video",
        "sourceUrl": source_url,
        "platform": platform,
        "title": info.get("title") or "Untitled video",
        "author": author,
        "authorHandle": handle,
        "stats": _stats(info),
        "thumbnail": _best_thumbnail(info),
        "durationLabel": duration_label(info.get("duration")),
        "formats": formats,
        "formatsNote": note,
    }
