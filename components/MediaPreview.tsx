/**
 * components/MediaPreview.tsx
 * ----------------------------------------------------------------------------
 * Renders the resolved media. It switches cleanly on `media.type`:
 *
 *   type === "video"    -> VideoPreview
 *       Glass card with the poster on one side and, right next to it, the
 *       title (clamped to 3 lines) and the download rows, so the MP4 buttons
 *       are visible however long the caption is. Each row has its own
 *       progress bar. The cover thumbnail and "Copy Caption" are secondary
 *       and sit under the poster, or last on a phone. The MP3 row carries a bitrate
 *       selector (320 / 192 / 128 kbps).
 *
 *   type === "carousel" -> CarouselPreview
 *       Responsive glass grid - 1 column on mobile, 2 on tablet, 4 on desktop -
 *       with index badges, a lightbox zoom modal, per-photo "Download JPG"
 *       buttons, a "Select Photos" mode with checkboxes, and a glowing
 *       ZIP button that bundles either the selection or everything.
 *
 * All progress state comes from one useDownloadProgress hook instance per
 * preview, keyed by format id / photo id / "zip", so several downloads can run
 * at once and every timer is cleaned up on unmount.
 *
 * Note on <img>: the demo posters are inline SVG data-URIs generated in
 * data/mockMedia.ts. next/image adds no value for data-URIs (there is nothing
 * to optimise or lazy-fetch), so a plain <img> is used deliberately.
 * ----------------------------------------------------------------------------
 */

"use client";

import { useEffect, useRef, useState } from "react";
import {
  CalendarDays,
  CheckSquare,
  Clock,
  Copy,
  Download,
  Eye,
  FileArchive,
  Film,
  Heart,
  ImageDown,
  Maximize2,
  Music4,
  Play,
  Square,
  TriangleAlert,
} from "lucide-react";
import {
  AUDIO_QUALITIES,
  type AudioQuality,
  type CarouselMedia,
  type MediaItem,
  type PhotoItem,
  type VideoFormat,
  type VideoMedia,
  thumbnailFor,
} from "@/data/mockMedia";
import PlatformIcon from "@/components/PlatformIcon";
import { useDownloadProgress } from "@/hooks/useDownloadProgress";
import { copyText, downloadImageAsJpg } from "@/lib/clientActions";
import {
  getCoverDownloadUrl,
  getDownloadUrl,
  getPhotoDownloadUrl,
  getZipDownloadUrl,
  type ApiMode,
} from "@/lib/api";
import ProgressBar from "@/components/ProgressBar";
import MediaModal from "@/components/MediaModal";

/** What a finished download reports back to the page, for the history list. */
export interface CompletedDownload {
  media: MediaItem;
  formatLabel: string;
  sizeLabel: string;
}

interface MediaPreviewProps {
  media: MediaItem;
  /** Raise a toast, e.g. when a simulated download finishes. */
  onNotify: (message: string, tone?: "info" | "success" | "error") => void;
  /** Record a finished download in the History drawer. */
  onDownloadComplete: (download: CompletedDownload) => void;
  /**
   * "live" routes every download button at the FastAPI backend and returns a
   * real file; "demo" keeps the original simulation. The two paths share the
   * same buttons, labels and history entries, so the UI is identical either
   * way - only the bytes differ.
   */
  apiMode: ApiMode;
}

/* ========================================================================== */
/* Shared header: platform pill, title, creator and stats                      */
/* ========================================================================== */

/**
 * Social posts often use the whole caption as their title. Show three lines,
 * plus a toggle when there is more.
 */
function ClampedTitle({ text }: { text: string }) {
  const ref = useRef<HTMLHeadingElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [overflows, setOverflows] = useState(false);

  /* Whether it fits depends on the width, so measure again on every resize. */
  useEffect(() => {
    const heading = ref.current;
    if (!heading || expanded) return; // expanded text always "fits"
    const observer = new ResizeObserver(() =>
      setOverflows(heading.scrollHeight > heading.clientHeight + 1),
    );
    observer.observe(heading);
    return () => observer.disconnect();
  }, [expanded]);

  return (
    <div className="mt-3">
      <h3
        ref={ref}
        className={`break-words text-base font-semibold leading-snug text-white sm:text-lg ${
          expanded ? "" : "line-clamp-3"
        }`}
      >
        {text}
      </h3>
      {overflows && (
        <button
          type="button"
          onClick={() => setExpanded((open) => !open)}
          aria-expanded={expanded}
          className="mt-1 text-xs font-medium text-cyan-300 transition-colors hover:text-cyan-200"
        >
          {expanded ? "Show less" : "Show more"}
        </button>
      )}
    </div>
  );
}

function MediaHeader({ media }: { media: MediaItem }) {
  return (
    <div className="min-w-0">
      <span
        className={`inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-gradient-to-r px-2.5 py-1 text-[11px] font-semibold text-white ${media.platform.accent}`}
      >
        <PlatformIcon id={media.platform.id} className="h-3 w-3" />
        {media.platform.name}
      </span>

      {/* The key starts a new post collapsed. */}
      <ClampedTitle key={media.sourceUrl} text={media.title} />

      <p className="mt-1.5 text-sm text-slate-400">
        {media.author}{" "}
        <span className="text-slate-500">{media.authorHandle}</span>
      </p>

      {/* Stats row - wraps instead of overflowing on narrow screens. */}
      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-slate-400">
        {media.stats.views && (
          <span className="inline-flex items-center gap-1.5">
            <Eye className="h-3.5 w-3.5" />
            {media.stats.views}
          </span>
        )}
        {media.stats.likes && (
          <span className="inline-flex items-center gap-1.5">
            <Heart className="h-3.5 w-3.5" />
            {media.stats.likes}
          </span>
        )}
        {media.stats.uploaded && (
          <span className="inline-flex items-center gap-1.5">
            <CalendarDays className="h-3.5 w-3.5" />
            {media.stats.uploaded}
          </span>
        )}
      </div>
    </div>
  );
}

/** Copy the caption, and the exact link that was resolved. */
function MediaActions({
  media,
  onNotify,
}: {
  media: MediaItem;
  onNotify: MediaPreviewProps["onNotify"];
}) {
  /**
   * Copy the post caption / title. copyText() never throws - it returns a
   * boolean - so the toast always tells the truth about what happened.
   */
  const handleCopyTitle = async () => {
    const ok = await copyText(media.title);
    onNotify(
      ok
        ? "Caption copied to your clipboard."
        : "Your browser blocked clipboard access.",
      ok ? "success" : "error",
    );
  };

  return (
    <div className="min-w-0">
      {/* Copy the caption / title. */}
      <button
        type="button"
        onClick={handleCopyTitle}
        className="glass-interactive inline-flex items-center gap-2 px-3 py-2 text-xs font-medium text-slate-100"
      >
        <Copy className="h-3.5 w-3.5 text-cyan-300" />
        Copy Post Caption
      </button>

      {/* Echo back the exact link that was resolved. */}
      <p className="break-url mt-3 text-[11px] text-slate-500">
        Source: {media.sourceUrl}
      </p>
    </div>
  );
}

/* ========================================================================== */
/* VIDEO PREVIEW                                                               */
/* ========================================================================== */

function VideoPreview({
  media,
  onNotify,
  onDownloadComplete,
  apiMode,
}: {
  media: VideoMedia;
  onNotify: MediaPreviewProps["onNotify"];
  onDownloadComplete: MediaPreviewProps["onDownloadComplete"];
  apiMode: ApiMode;
}) {
  const { getJob, startDownload, startLiveDownload } = useDownloadProgress();
  const isLive = apiMode === "live";
  const [zoomOpen, setZoomOpen] = useState(false);
  /** Which MP3 bitrate the audio row will deliver. */
  const [audioQuality, setAudioQuality] = useState<AudioQuality>(
    AUDIO_QUALITIES[0],
  );

  /** Start one format's simulated download, toast and record it in history. */
  const handleDownload = (format: VideoFormat) => {
    // Audio rows take their label and size from the selected bitrate, and are
    // keyed per bitrate so switching quality gives a fresh progress bar.
    const isAudio = format.kind === "audio";
    const key = isAudio ? `${format.id}:${audioQuality.id}` : format.id;
    const label = isAudio ? `MP3 Audio (${audioQuality.label})` : format.label;
    const sizeLabel = isAudio ? audioQuality.sizeLabel : format.sizeLabel;

    // Recorded in history either way: the user asked for this file, and the
    // drawer is a log of what they asked for.
    const record = () =>
      onDownloadComplete({ media, formatLabel: label, sizeLabel });

    if (isLive) {
      // The audio row maps to the backend's mp3 endpoint at the chosen
      // bitrate; video rows pass their yt-dlp selector straight through.
      const href = isAudio
        ? getDownloadUrl(media.sourceUrl, format.id, audioQuality.id)
        : getDownloadUrl(media.sourceUrl, format.id);

      startLiveDownload(key, href, () => {
        onNotify(`${label} is downloading from the backend.`, "success");
        record();
      });
      return;
    }

    startDownload(key, () => {
      onNotify(`${label} finished (demo download).`, "success");
      record();
    });
  };

  /**
   * Download the cover thumbnail as a real JPG.
   *
   * This one is genuinely real: the poster is converted in-browser with a
   * canvas, so the file the user receives is an actual JPEG. The simulated
   * progress bar still runs so the interaction matches every other button.
   */
  const handleCoverDownload = () => {
    if (isLive) {
      // Live mode fetches the real cover through the backend - see
      // getCoverDownloadUrl for why the canvas route cannot work here.
      startLiveDownload(
        "cover-thumbnail",
        getCoverDownloadUrl(media.sourceUrl),
        () => {
          onNotify("Cover thumbnail is downloading from the backend.", "success");
          onDownloadComplete({
            media,
            formatLabel: "Cover thumbnail (JPG)",
            sizeLabel: "",
          });
        },
      );
      return;
    }

    startDownload("cover-thumbnail", async () => {
      const ok = await downloadImageAsJpg(media.thumbnail, media.title);
      onNotify(
        ok
          ? "Cover thumbnail saved as JPG."
          : "Could not generate the thumbnail file.",
        ok ? "success" : "error",
      );
      if (ok) {
        onDownloadComplete({
          media,
          formatLabel: "Cover thumbnail (JPG)",
          sizeLabel: "",
        });
      }
    });
  };

  const coverJob = getJob("cover-thumbnail");
  const hasVideo = media.formats.some((format) => format.kind === "video");

  return (
    <>
      <article className="glass-strong reveal overflow-hidden">
        <div className="grid gap-5 p-4 sm:p-6 lg:grid-cols-2 lg:grid-rows-[auto_1fr] lg:gap-x-7">
          {/* ---------------- Poster + play/zoom ---------------- */}
          <div className="min-w-0">
            <button
              type="button"
              onClick={() => setZoomOpen(true)}
              aria-label="Open video preview"
              className="group relative block w-full overflow-hidden rounded-2xl border border-white/12"
            >
              {/* eslint-disable-next-line @next/next/no-img-element -- inline SVG data-URI poster, nothing for next/image to optimise */}
              <img
                src={thumbnailFor(media)}
                alt={`Thumbnail for ${media.title}`}
                width={1280}
                height={720}
                className="aspect-video w-full object-cover transition-transform duration-500 group-hover:scale-[1.04]"
              />

              {/* Dark veil so the controls stay readable over any poster. */}
              <span className="absolute inset-0 bg-gradient-to-t from-[#04060f]/80 via-transparent to-transparent" />

              {/* Centre play button. */}
              <span className="absolute inset-0 grid place-items-center">
                <span className="grid h-16 w-16 place-items-center rounded-full border border-white/25 bg-white/12 backdrop-blur-md transition-transform duration-300 group-hover:scale-110">
                  <Play className="ml-0.5 h-6 w-6 fill-white text-white" />
                </span>
              </span>

              {/* Duration badge. */}
              <span className="absolute bottom-3 right-3 inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-black/65 px-2 py-1 text-xs font-medium text-white backdrop-blur-sm">
                <Clock className="h-3.5 w-3.5" />
                {media.durationLabel}
              </span>

              {/* Zoom hint. */}
              <span className="absolute left-3 top-3 inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-black/55 px-2 py-1 text-[11px] font-medium text-white opacity-0 backdrop-blur-sm transition-opacity duration-300 group-hover:opacity-100">
                <Maximize2 className="h-3 w-3" />
                Zoom preview
              </span>
            </button>
          </div>

          {/* ---------------- Title + the download rows ---------------- */}
          <div className="min-w-0 lg:row-span-2">
            <MediaHeader media={media} />

            <h4 className="mt-5 text-xs font-semibold uppercase tracking-[0.16em] text-slate-400">
              Download options
            </h4>

            {!hasVideo && (
              <div
                role="alert"
                className="mt-3 flex items-start gap-2.5 rounded-xl border border-amber-300/30 bg-amber-400/10 p-3.5 text-sm leading-relaxed text-amber-100"
              >
                <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" />
                <div className="min-w-0">
                  <p className="font-semibold">No video download for this link</p>
                  <p className="mt-0.5 text-xs text-amber-100/80">
                    {media.formatsNote ||
                      "The site returned no video file. The post may be private, live, removed, or limited to signed-in users."}
                  </p>
                </div>
              </div>
            )}

            <div className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-1">
              {media.formats.map((format) => {
                const isAudio = format.kind === "audio";
                const key = isAudio
                  ? `${format.id}:${audioQuality.id}`
                  : format.id;
                const job = getJob(key);
                const sizeLabel = isAudio
                  ? audioQuality.sizeLabel
                  : format.sizeLabel;
                const quality = isAudio ? audioQuality.label : format.quality;

                return (
                  <div
                    key={format.id}
                    className={`glass min-w-0 px-3 py-2.5 ${isAudio ? "sm:col-span-2 lg:col-span-1" : ""}`}
                  >
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex min-w-0 items-center gap-2.5">
                        <span
                          className={`grid h-9 w-9 shrink-0 place-items-center rounded-xl border border-white/12 ${
                            isAudio ? "bg-purple-500/15" : "bg-cyan-400/12"
                          }`}
                        >
                          {isAudio ? (
                            <Music4 className="h-4 w-4 text-purple-300" />
                          ) : (
                            <Film className="h-4 w-4 text-cyan-300" />
                          )}
                        </span>
                        <div className="min-w-0">
                          <p className="truncate text-sm font-semibold text-white">
                            {format.label}
                          </p>
                          <p className="text-[11px] text-slate-400">
                            {quality} &middot; {sizeLabel}
                          </p>
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() => handleDownload(format)}
                        disabled={
                          job.phase === "preparing" || job.phase === "downloading"
                        }
                        aria-label={`Download ${format.label}`}
                        className="btn-glow flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-2 text-xs"
                      >
                        <Download className="h-3.5 w-3.5" strokeWidth={2.5} />
                        Get
                      </button>
                    </div>

                    {/* ---- Audio bitrate selector (MP3 row only) ---- */}
                    {isAudio && (
                      <div
                        className="mt-3 flex items-center gap-1.5"
                        role="group"
                        aria-label="Audio quality"
                      >
                        {AUDIO_QUALITIES.map((option) => {
                          const active = option.id === audioQuality.id;
                          return (
                            <button
                              key={option.id}
                              type="button"
                              onClick={() => setAudioQuality(option)}
                              aria-pressed={active}
                              className={`flex-1 rounded-lg border px-2 py-1.5 text-[10px] font-semibold transition-all duration-200 sm:text-[11px] ${
                                active
                                  ? "border-transparent text-[#05070f]"
                                  : "border-white/12 bg-white/5 text-slate-300 hover:bg-white/10 hover:text-white"
                              }`}
                              style={
                                active
                                  ? {
                                      backgroundImage:
                                        "linear-gradient(100deg, var(--color-prism-cyan), var(--color-prism-indigo))",
                                    }
                                  : undefined
                              }
                            >
                              {option.label}
                            </button>
                          );
                        })}
                      </div>
                    )}

                    {/* Each format owns an independent progress bar. */}
                    <ProgressBar
                      job={job}
                      label={isAudio ? `MP3 ${audioQuality.label}` : format.label}
                    />
                  </div>
                );
              })}
            </div>
          </div>

          {/* ---------------- Secondary: cover image, caption, link ------- */}
          <div className="min-w-0 border-t border-white/10 pt-4">
            {/* ---- Download Cover Thumbnail (JPG) ---- */}
            <div>
              {/* Nothing to save when the source publishes no poster. */}
              {media.thumbnail && (
                <button
                  type="button"
                  onClick={handleCoverDownload}
                  disabled={
                    coverJob.phase === "preparing" ||
                    coverJob.phase === "downloading"
                  }
                  className="glass-interactive flex w-full items-center justify-center gap-2 px-4 py-2.5 text-xs font-medium text-slate-100 disabled:opacity-60 sm:text-sm"
                >
                  <ImageDown className="h-4 w-4 text-cyan-300" />
                  Download Cover Thumbnail (JPG)
                </button>
              )}
              <ProgressBar job={coverJob} label="Cover thumbnail" />
            </div>
            <div className="mt-3">
              <MediaActions media={media} onNotify={onNotify} />
            </div>
          </div>
        </div>

        <div className="glass-rule mx-4 sm:mx-6" />

        <p className="px-4 py-4 text-[11px] leading-relaxed text-slate-500 sm:px-6">
          {isLive
            ? "Files come from the backend and are saved by your browser."
            : "Demo mode: video and audio progress bars are simulated and no media file leaves your browser. The cover thumbnail is the exception - it is generated locally and saved for real. Connect the FastAPI / yt-dlp backend described in README.md to make the rest real."}
        </p>
      </article>

      {/* ---------------- Zoom / play modal ---------------- */}
      <MediaModal
        open={zoomOpen}
        onClose={() => setZoomOpen(false)}
        title={media.title}
        subtitle={`${media.platform.name} \u00b7 ${media.durationLabel}`}
      >
        <div className="relative overflow-hidden rounded-2xl border border-white/12">
          {/* eslint-disable-next-line @next/next/no-img-element -- inline SVG data-URI poster */}
          <img
            src={thumbnailFor(media)}
            alt={`Enlarged preview of ${media.title}`}
            width={1280}
            height={720}
            className="aspect-video w-full object-cover"
          />
          <span className="absolute inset-0 grid place-items-center bg-[#04060f]/35">
            <span className="glass flex flex-col items-center gap-2 px-5 py-4 text-center">
              <Play className="h-7 w-7 fill-white text-white" />
              <span className="text-xs text-slate-300">
                Playback is disabled in demo mode
              </span>
            </span>
          </span>
        </div>
      </MediaModal>
    </>
  );
}

/* ========================================================================== */
/* CAROUSEL PREVIEW                                                            */
/* ========================================================================== */

function CarouselPreview({
  media,
  onNotify,
  onDownloadComplete,
  apiMode,
}: {
  media: CarouselMedia;
  onNotify: MediaPreviewProps["onNotify"];
  onDownloadComplete: MediaPreviewProps["onDownloadComplete"];
  apiMode: ApiMode;
}) {
  const { getJob, startDownload, startLiveDownload } = useDownloadProgress();
  const isLive = apiMode === "live";
  /** A lone photo gets one centred card and no ZIP or selection controls. */
  const isSingle = media.photos.length === 1;
  /** Which photo is open in the lightbox (null = closed). */
  const [lightboxPhoto, setLightboxPhoto] = useState<PhotoItem | null>(null);
  /** True when checkboxes are showing. */
  const [selectMode, setSelectMode] = useState(false);
  /** The ids of the currently ticked photos. */
  const [selectedIds, setSelectedIds] = useState<string[]>([]);

  /** Toggle one photo's checkbox. */
  const toggleSelected = (photoId: string) => {
    setSelectedIds((prev) =>
      prev.includes(photoId)
        ? prev.filter((id) => id !== photoId)
        : [...prev, photoId],
    );
  };

  /** Turning Select Photos off also clears the ticks, so state stays honest. */
  const toggleSelectMode = () => {
    setSelectMode((on) => {
      if (on) setSelectedIds([]);
      return !on;
    });
  };

  /** Tick or untick everything at once. */
  const toggleSelectAll = () => {
    setSelectedIds((prev) =>
      prev.length === media.photos.length ? [] : media.photos.map((p) => p.id),
    );
  };

  /** Download one photo - a real JPG in live mode, a simulation in demo mode. */
  const handlePhotoDownload = (photo: PhotoItem) => {
    const record = () =>
      onDownloadComplete({
        media,
        formatLabel: `Photo ${photo.index} (${photo.format ?? "JPG"})`,
        sizeLabel: photo.sizeLabel,
      });

    if (isLive) {
      startLiveDownload(
        photo.id,
        getPhotoDownloadUrl(media.sourceUrl, photo.index),
        () => {
          onNotify(`Photo ${photo.index} is downloading from the backend.`, "success");
          record();
        },
      );
      return;
    }

    startDownload(photo.id, () => {
      onNotify(`Photo ${photo.index} saved (demo download).`, "success");
      record();
    });
  };

  /**
   * Download a ZIP of either the ticked photos or, when nothing is ticked
   * (or select mode is off), every photo in the post.
   */
  const handleZipDownload = () => {
    const photos =
      selectMode && selectedIds.length > 0
        ? media.photos.filter((photo) => selectedIds.includes(photo.id))
        : media.photos;

    const plural = photos.length === 1 ? "" : "s";
    const record = () =>
      onDownloadComplete({
        media,
        formatLabel: `ZIP archive (${photos.length} photo${plural})`,
        sizeLabel: "",
      });

    if (isLive) {
      // Only send explicit indexes when the user actually picked a subset;
      // omitting them tells the backend "every photo in the post".
      const indexes =
        selectMode && selectedIds.length > 0
          ? photos.map((photo) => photo.index)
          : undefined;

      startLiveDownload("zip", getZipDownloadUrl(media.sourceUrl, indexes), () => {
        onNotify(
          `Zipping ${photos.length} photo${plural} on the backend.`,
          "success",
        );
        record();
      });
      return;
    }

    startDownload("zip", () => {
      onNotify(
        `${photos.length} photo${plural} zipped (demo download).`,
        "success",
      );
      record();
    });
  };

  const zipJob = getJob("zip");
  const selectedCount = selectedIds.length;
  const zipTargetCount =
    selectMode && selectedCount > 0 ? selectedCount : media.photos.length;
  /** In select mode with nothing ticked the ZIP button is disabled. */
  const zipDisabled =
    zipJob.phase === "preparing" ||
    zipJob.phase === "downloading" ||
    (selectMode && selectedCount === 0);

  return (
    <>
      <article className="glass-strong reveal overflow-hidden">
        {/* ---------------- Meta ---------------- */}
        <div className="p-4 sm:p-6">
          <MediaHeader media={media} />
          <div className="mt-4">
            <MediaActions media={media} onNotify={onNotify} />
          </div>
        </div>

        <div className="glass-rule mx-4 sm:mx-6" />

        {/* ---------------- Photo grid: 1 / 2 / 4 columns ---------------- */}
        <div className="p-4 sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h4 className="text-xs font-semibold uppercase tracking-[0.16em] text-slate-400">
              {isSingle
                ? "1 photo in this post"
                : `${media.photos.length} photos in this post`}
            </h4>

            {!isSingle && (
            <div className="flex flex-wrap items-center gap-2">
              {selectMode && (
                <button
                  type="button"
                  onClick={toggleSelectAll}
                  className="text-[11px] text-slate-400 underline-offset-2 transition-colors hover:text-white hover:underline"
                >
                  {selectedCount === media.photos.length
                    ? "Deselect all"
                    : "Select all"}
                </button>
              )}

              <button
                type="button"
                onClick={toggleSelectMode}
                aria-pressed={selectMode}
                className={`glass-interactive flex items-center gap-1.5 px-3 py-1.5 text-[11px] font-medium ${
                  selectMode ? "border-cyan-300/50 text-white" : "text-slate-200"
                }`}
              >
                <CheckSquare
                  className="h-3.5 w-3.5"
                  style={
                    selectMode ? { color: "var(--color-prism-cyan)" } : undefined
                  }
                />
                Select Photos
                {selectMode && selectedCount > 0 ? ` (${selectedCount})` : ""}
              </button>
            </div>
            )}
          </div>

          <div
            className={`mt-4 grid grid-cols-1 gap-4 ${
              isSingle ? "mx-auto max-w-xl" : "md:grid-cols-2 lg:grid-cols-4"
            }`}
          >
            {media.photos.map((photo) => {
              const job = getJob(photo.id);
              const checked = selectedIds.includes(photo.id);

              return (
                <div
                  key={photo.id}
                  className={`glass min-w-0 overflow-hidden p-3 transition-colors duration-200 ${
                    selectMode && checked ? "border-cyan-300/50" : ""
                  }`}
                >
                  {/* ---- Thumb + index badge ---- */}
                  <div className="relative">
                    <button
                      type="button"
                      onClick={() =>
                        selectMode
                          ? toggleSelected(photo.id)
                          : setLightboxPhoto(photo)
                      }
                      aria-label={
                        selectMode
                          ? `${checked ? "Deselect" : "Select"} photo ${photo.index}`
                          : `Zoom photo ${photo.index}`
                      }
                      className="group relative block w-full overflow-hidden rounded-xl border border-white/12"
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element -- inline SVG data-URI poster */}
                      <img
                        src={photo.src}
                        alt={photo.alt}
                        width={photo.width}
                        height={photo.height}
                        referrerPolicy="no-referrer"
                        className={`w-full transition-transform duration-500 ${
                          isSingle
                            ? "h-auto max-h-[60dvh] object-contain group-hover:scale-[1.02]"
                            : "aspect-square object-cover group-hover:scale-[1.06]"
                        }`}
                      />

                      {!isSingle && (
                        <span className="absolute left-2 top-2 grid h-6 w-6 place-items-center rounded-md border border-white/20 bg-black/60 text-[11px] font-semibold text-white backdrop-blur-sm">
                          {photo.index}
                        </span>
                      )}

                      {/* Checkbox in select mode, zoom hint otherwise. */}
                      {selectMode ? (
                        <span
                          className={`absolute right-2 top-2 grid h-6 w-6 place-items-center rounded-md border backdrop-blur-sm transition-colors ${
                            checked
                              ? "border-transparent"
                              : "border-white/30 bg-black/50"
                          }`}
                          style={
                            checked
                              ? {
                                  backgroundImage:
                                    "linear-gradient(135deg, var(--color-prism-cyan), var(--color-prism-indigo))",
                                }
                              : undefined
                          }
                        >
                          {checked ? (
                            <CheckSquare className="h-3.5 w-3.5 text-[#05070f]" />
                          ) : (
                            <Square className="h-3.5 w-3.5 text-white/70" />
                          )}
                        </span>
                      ) : (
                        <span className="absolute inset-0 grid place-items-center bg-[#04060f]/45 opacity-0 transition-opacity duration-300 group-hover:opacity-100">
                          <Maximize2 className="h-5 w-5 text-white" />
                        </span>
                      )}
                    </button>
                  </div>

                  {/* ---- Size + per-photo download ----
                       Stacked rather than side-by-side: at the 4-column
                       desktop size a single row would squeeze the file-size
                       label down to an ellipsis. */}
                  <div className="mt-3">
                    <p className="truncate text-[11px] text-slate-400">
                      {photo.format ?? "JPG"} &middot; {photo.sizeLabel}
                    </p>
                    <button
                      type="button"
                      onClick={() => handlePhotoDownload(photo)}
                      disabled={
                        job.phase === "preparing" || job.phase === "downloading"
                      }
                      aria-label={`Download photo ${photo.index} as ${photo.format ?? "JPG"}`}
                      className="glass-interactive mt-2 flex w-full items-center justify-center gap-1.5 px-2.5 py-2 text-[11px] font-medium text-slate-100 disabled:opacity-60"
                    >
                      <Download className="h-3.5 w-3.5 text-cyan-300" />
                      Download {photo.format ?? "JPG"}
                    </button>
                  </div>

                  <ProgressBar job={job} label={`Photo ${photo.index}`} />
                </div>
              );
            })}
          </div>

          {/* ---------------- Download All / Selected (ZIP) ---------------- */}
          {!isSingle && (
          <div className="glass mt-5 p-4">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex min-w-0 items-center gap-3">
                <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl border border-white/12 bg-indigo-500/15">
                  <FileArchive className="h-5 w-5 text-indigo-300" />
                </span>
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-white">
                    {selectMode && selectedCount > 0
                      ? `Download Selected (${selectedCount} photo${selectedCount === 1 ? "" : "s"})`
                      : `Download All (${media.photos.length} photos)`}
                  </p>
                  <p className="text-[11px] text-slate-400">
                    {selectMode && selectedCount === 0
                      ? "Tick at least one photo, or turn Select Photos off"
                      : "Bundled into a single ZIP archive"}
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={handleZipDownload}
                disabled={zipDisabled}
                className="btn-glow flex items-center justify-center gap-2 rounded-xl px-5 py-3 text-sm"
              >
                <FileArchive className="h-4 w-4" strokeWidth={2.5} />
                {selectMode && selectedCount > 0
                  ? `Download Selected (ZIP)`
                  : "Download All (ZIP)"}
              </button>
            </div>

            <ProgressBar
              job={zipJob}
              label={`ZIP archive (${zipTargetCount})`}
            />
          </div>
          )}

          <p className="mt-4 text-[11px] leading-relaxed text-slate-500">
            {isLive
              ? "Files come from the backend and are saved by your browser."
              : "Demo mode: progress bars are simulated and no file leaves your browser."}
          </p>
        </div>
      </article>

      {/* ---------------- Lightbox ---------------- */}
      <MediaModal
        open={lightboxPhoto !== null}
        onClose={() => setLightboxPhoto(null)}
        title={media.title}
        subtitle={
          lightboxPhoto
            ? `Photo ${lightboxPhoto.index} of ${media.photos.length} - ${lightboxPhoto.sizeLabel}`
            : undefined
        }
      >
        {lightboxPhoto && (
          <div className="flex flex-col items-center gap-4">
            {/* eslint-disable-next-line @next/next/no-img-element -- inline SVG data-URI poster */}
            <img
              src={lightboxPhoto.src}
              alt={lightboxPhoto.alt}
              width={lightboxPhoto.width}
              height={lightboxPhoto.height}
              className="max-h-[60dvh] w-auto max-w-full rounded-2xl border border-white/12 object-contain"
            />
            <button
              type="button"
              onClick={() => handlePhotoDownload(lightboxPhoto)}
              className="btn-glow flex items-center gap-2 rounded-xl px-5 py-3 text-sm"
            >
              <Download className="h-4 w-4" strokeWidth={2.5} />
              Download {lightboxPhoto.format ?? "JPG"}
            </button>
          </div>
        )}
      </MediaModal>
    </>
  );
}

/* ========================================================================== */
/* ENTRY POINT - switches on media.type                                        */
/* ========================================================================== */

export default function MediaPreview({
  media,
  onNotify,
  onDownloadComplete,
  apiMode,
}: MediaPreviewProps) {
  const sectionRef = useRef<HTMLElement>(null);

  /* The paste box above can fill the screen on its own, so bring each new
     result up to just below the navbar. */
  useEffect(() => {
    sectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [media]);

  return (
    <section
      ref={sectionRef}
      className="mx-auto w-full max-w-4xl px-4 sm:px-6"
    >
      {media.type === "video" ? (
        <VideoPreview
          media={media}
          onNotify={onNotify}
          onDownloadComplete={onDownloadComplete}
          apiMode={apiMode}
        />
      ) : (
        <CarouselPreview
          media={media}
          onNotify={onNotify}
          onDownloadComplete={onDownloadComplete}
          apiMode={apiMode}
        />
      )}
    </section>
  );
}
