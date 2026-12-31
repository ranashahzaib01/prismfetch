/**
 * app/page.tsx
 * ----------------------------------------------------------------------------
 * The single page of PrismFetch, and the only component that owns state.
 *
 * It orchestrates, in order:
 *   1. <Navbar />          - sticky frosted pill, History button, accent cycler
 *   2. Hero section        - headline, sub-copy and trust chips
 *   3. <DownloaderBox />   - single-link bar OR batch queue, badges, tests
 *   4. <LoadingSkeleton /> - while a link is being resolved
 *   5. <MediaPreview />    - the resolved video card or photo carousel grid
 *   6. <PlatformsGrid />   - clickable showcase of the featured platforms
 *   7. <HowItWorks />      - three glass steps
 *   8. <FaqSection />      - five-item accordion
 *   9. <Footer />          - credits, contact and the #contact anchor
 *  10. <ToastStack />      - notifications
 *  11. <HistoryDrawer />   - the slide-over list of completed downloads
 *
 * State lives here (and only here) so every child stays dumb and reusable:
 *   url           - the controlled input value
 *   media         - the resolved MediaItem, or null
 *   status        - "idle" | "loading" | "ready" | "error"
 *   batchItems    - the batch queue and each item's status
 *   toasts        - the notification queue
 *   historyOpen   - whether the History drawer is showing
 * Download history itself lives in useDownloadHistory (localStorage-backed).
 *
 * Keyboard shortcuts (registered once, cleaned up on unmount):
 *   Ctrl/Cmd + K - focus the URL input (or the batch textarea)
 *   Escape       - close the History drawer (modals close themselves too)
 * ----------------------------------------------------------------------------
 */

"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, Images, ShieldCheck, Zap } from "lucide-react";

import Navbar from "@/components/Navbar";
import DownloaderBox, {
  type DownloaderBoxHandle,
} from "@/components/DownloaderBox";
import LoadingSkeleton from "@/components/LoadingSkeleton";
import MediaPreview, {
  type CompletedDownload,
} from "@/components/MediaPreview";
import PasswordGate from "@/components/PasswordGate";
import PlatformsGrid from "@/components/PlatformsGrid";
import HowItWorks from "@/components/HowItWorks";
import FaqSection from "@/components/FaqSection";
import Footer from "@/components/Footer";
import HistoryDrawer from "@/components/HistoryDrawer";
import ToastStack, {
  type ToastMessage,
  type ToastTone,
} from "@/components/Toast";

import { useDownloadHistory } from "@/hooks/useDownloadHistory";
import {
  checkBackendHealth,
  extractMedia,
  type ApiMode,
  type BackendHealth,
} from "@/lib/api";
import {
  resolveMockResponse,
  thumbnailFor,
  type BatchItem,
  type HistoryEntry,
  type MediaItem,
  type MediaKind,
} from "@/data/mockMedia";

/** The four states the preview area can be in. */
type FetchStatus = "idle" | "loading" | "ready" | "error";

/** Small trust chips shown under the hero headline. */
const HERO_CHIPS = [
  { icon: Zap, label: "Instant previews" },
  { icon: Images, label: "Video, audio & carousels" },
  { icon: ShieldCheck, label: "No sign-up, no tracking" },
];

export default function Home() {
  /* ---------------------------- state ---------------------------- */
  const [url, setUrl] = useState("");
  const [media, setMedia] = useState<MediaItem | null>(null);
  const [status, setStatus] = useState<FetchStatus>("idle");
  const [errorMessage, setErrorMessage] = useState("");
  const [toasts, setToasts] = useState<ToastMessage[]>([]);

  /* Batch queue */
  const [batchItems, setBatchItems] = useState<BatchItem[]>([]);
  const [isBatchRunning, setIsBatchRunning] = useState(false);

  /* History drawer */
  const [historyOpen, setHistoryOpen] = useState(false);

  /*
   * Which data source is in use.
   *
   * Starts as "checking" so the pill can say so for the moment the health
   * probe takes, then settles on "live" or "demo". Demo Mode is a first-class
   * state, not a failure: the whole UI works without a backend.
   */
  const [apiMode, setApiMode] = useState<ApiMode>("checking");
  const [health, setHealth] = useState<BackendHealth | null>(null);
  const { entries, addEntry, removeEntry, clearAll } = useDownloadHistory();

  /** Lets Ctrl/Cmd+K focus whichever field the downloader is showing. */
  const downloaderRef = useRef<DownloaderBoxHandle>(null);

  /**
   * Tracks every auto-dismiss timer so they can all be cleared on unmount.
   * A ref is used because changing it must not trigger a re-render.
   */
  const toastTimers = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());

  /**
   * Incrementing id source for toasts. Date.now() could collide when two
   * toasts are raised in the same millisecond, so a counter is used instead.
   */
  const toastId = useRef(0);

  /**
   * Identifies the newest fetch. If the user fires another fetch while one is
   * still in flight, the older response is ignored - no flickering, no race.
   */
  const requestId = useRef(0);

  /** Set to false on unmount so no async callback touches state afterwards. */
  const mounted = useRef(true);

  /* --------------------- cleanup on unmount ---------------------- */
  useEffect(() => {
    mounted.current = true;
    const timers = toastTimers.current;
    return () => {
      mounted.current = false;
      timers.forEach((id) => clearTimeout(id));
      timers.clear();
    };
  }, []);

  /* ---------------------------- toasts ---------------------------- */

  /** Remove one toast by id. */
  const dismissToast = useCallback((id: number) => {
    setToasts((prev) => prev.filter((toast) => toast.id !== id));
  }, []);

  /** Raise a toast that auto-dismisses after 4 seconds. */
  const notify = useCallback((message: string, tone: ToastTone = "info") => {
    if (!mounted.current) return;

    const id = ++toastId.current;
    // Keep at most 3 toasts on screen so the stack never covers the page.
    setToasts((prev) => [...prev.slice(-2), { id, message, tone }]);

    const timer = setTimeout(() => {
      toastTimers.current.delete(timer);
      if (mounted.current) {
        setToasts((prev) => prev.filter((toast) => toast.id !== id));
      }
    }, 4000);

    toastTimers.current.add(timer);
  }, []);

  /* ------------------- backend health probe ---------------------- */
  /*
   * Ask the backend once on mount whether it is there.
   *
   * Deliberately quiet: a missing backend is the normal case for someone who
   * just cloned the repo, so it raises no error toast - the pill in the
   * downloader says "Demo Mode" and everything keeps working. Only the
   * transition INTO live mode is announced, because that one changes what the
   * buttons do.
   */
  useEffect(() => {
    let cancelled = false;

    void (async () => {
      const result = await checkBackendHealth();
      if (cancelled || !mounted.current) return;

      setHealth(result);
      setApiMode(result ? "live" : "demo");

      if (result) {
        notify(
          `Live API connected - yt-dlp ${result.ytdlp_version}.`,
          "success",
        );

        if (!result.ffmpeg_available) {
          notify(
            "Backend is up but ffmpeg is missing, so MP3 conversion is unavailable.",
            "info",
          );
        }
      }
    })();

    return () => {
      cancelled = true;
    };
    // `notify` is a useCallback with an empty dependency list, so it is stable
    // for the lifetime of the page and this effect runs exactly once.
  }, [notify]);

  /* ---------------------------- fetching ---------------------------- */

  /**
   * Resolve ONE url, through the backend when it is live and through the
   * mocks otherwise.
   *
   * The fallback rule is the important part:
   *
   *   - backend unreachable  -> drop to Demo Mode and resolve from mocks, so
   *                             the app keeps working if the API dies mid-session
   *   - backend says no      -> surface ITS message; the link really is bad,
   *                             and quietly showing a mock instead would be a lie
   *
   * Returns the same `{ ok, media } | { ok, error }` union as
   * resolveMockResponse, so every caller stays unchanged.
   */
  const resolveOne = useCallback(
    async (
      rawUrl: string,
      forceKind?: MediaKind,
      /** Demo-mode latency. The batch queue uses a shorter one so a run of
          several links does not feel sluggish. */
      delayMs?: number,
    ): Promise<
      { ok: true; media: MediaItem } | { ok: false; error: string }
    > => {
      if (apiMode === "live") {
        const result = await extractMedia(rawUrl);

        if (result.ok) return { ok: true, media: result.media };

        if (result.locked && mounted.current) {
          // Session expired: bring the password box back.
          setHealth((prev) => prev && { ...prev, authenticated: false });
        }

        if (!result.offline) {
          // A real verdict about this link from a working backend.
          return { ok: false, error: result.error };
        }

        // The backend went away. Say so once, switch the pill, continue in demo.
        if (mounted.current) {
          setApiMode("demo");
          setHealth(null);
          notify("Backend went offline - switched to Demo Mode.", "info");
        }
      }

      return resolveMockResponse(rawUrl, { forceKind, delayMs });
    },
    [apiMode, notify],
  );

  const handleFetch = useCallback(
    async (rawUrl: string, forceKind?: MediaKind) => {
      const currentRequest = ++requestId.current;

      setStatus("loading");
      setErrorMessage("");
      setMedia(null);

      const result = await resolveOne(rawUrl, forceKind);

      // Ignore stale responses and anything arriving after unmount.
      if (!mounted.current || currentRequest !== requestId.current) return;

      if (result.ok) {
        setMedia(result.media);
        setStatus("ready");
        notify(
          result.media.type === "video"
            ? `${result.media.platform.name} video ready to download.`
            : result.media.photos.length === 1
              ? `${result.media.platform.name} photo ready to download.`
              : `${result.media.platform.name} carousel ready - ${result.media.photos.length} photos found.`,
          "success",
        );
      } else {
        setStatus("error");
        setErrorMessage(result.error);
        notify(result.error, "error");
      }
    },
    [notify, resolveOne],
  );

  /* ---------------------------- batch queue ---------------------------- */

  /**
   * Work through a list of URLs one at a time, moving each item
   * Queued -> Fetching -> Ready/Failed. Processing sequentially (rather than
   * firing them all at once) is deliberate: it is what a real rate-limited
   * extractor backend would require, and it keeps the chip list readable.
   */
  const handleQueueBatch = useCallback(
    async (urls: string[]) => {
      const stamp = Date.now().toString(36);
      const items: BatchItem[] = urls.map((itemUrl, index) => ({
        id: `${stamp}-${index}`,
        url: itemUrl,
        status: "queued",
      }));

      setBatchItems(items);
      setIsBatchRunning(true);

      let ready = 0;
      let failed = 0;
      let firstMedia: MediaItem | null = null;

      for (const item of items) {
        if (!mounted.current) return;

        // Mark this one as in flight.
        setBatchItems((prev) =>
          prev.map((row) =>
            row.id === item.id ? { ...row, status: "fetching" } : row,
          ),
        );

        const result = await resolveOne(item.url, undefined, 750);
        if (!mounted.current) return;

        if (result.ok) {
          ready += 1;
          if (!firstMedia) firstMedia = result.media;
        } else {
          failed += 1;
        }

        setBatchItems((prev) =>
          prev.map((row) =>
            row.id === item.id
              ? result.ok
                ? { ...row, status: "ready", media: result.media }
                : { ...row, status: "failed", error: result.error }
              : row,
          ),
        );
      }

      if (!mounted.current) return;
      setIsBatchRunning(false);

      // Show the first successful item so the queue produces something visible.
      if (firstMedia) {
        requestId.current += 1; // discard any single fetch still in flight
        setMedia(firstMedia);
        setStatus("ready");
      }

      notify(
        failed === 0
          ? `Queue finished - ${ready} link${ready === 1 ? "" : "s"} ready.`
          : `Queue finished - ${ready} ready, ${failed} failed.`,
        failed === 0 ? "success" : "info",
      );
    },
    [notify, resolveOne],
  );

  /** Show one finished batch item in the preview area. */
  const handleSelectBatchItem = useCallback((item: BatchItem) => {
    if (!item.media) return;
    requestId.current += 1; // discard any single fetch still in flight
    setMedia(item.media);
    setStatus("ready");
    setErrorMessage("");
  }, []);

  /** Empty the queue. */
  const handleClearBatch = useCallback(() => setBatchItems([]), []);

  /* ---------------------------- history ---------------------------- */

  /** Called by MediaPreview whenever a download finishes. */
  const handleDownloadComplete = useCallback(
    ({ media: item, formatLabel, sizeLabel }: CompletedDownload) => {
      addEntry({
        title: item.title,
        sourceUrl: item.sourceUrl,
        mediaType: item.type,
        platformId: item.platform.id,
        platformName: item.platform.name,
        platformAccent: item.platform.accent,
        thumbnail: thumbnailFor(item),
        formatLabel,
        sizeLabel,
      });
    },
    [addEntry],
  );

  /** Re-run a saved link through the downloader. */
  const handleRePreview = useCallback(
    (entry: HistoryEntry) => {
      setHistoryOpen(false);
      setUrl(entry.sourceUrl);
      void handleFetch(entry.sourceUrl, entry.mediaType);
      // Bring the downloader back into view on mobile, where the drawer
      // covered the whole screen.
      document
        .getElementById("downloader")
        ?.scrollIntoView({ behavior: "smooth", block: "start" });
    },
    [handleFetch],
  );

  /* ------------------------ keyboard shortcuts ------------------------ */
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      // Ctrl+K / Cmd+K focuses the URL field.
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        downloaderRef.current?.focus();
        return;
      }

      // Escape closes the History drawer. Modals handle their own Escape
      // because they also need to restore the body scroll lock.
      if (event.key === "Escape") {
        setHistoryOpen(false);
      }
    };

    window.addEventListener("keydown", onKeyDown);
    // Cleanup: no listener survives this component.
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  /** The backend is up but this browser has not entered the password yet. */
  const locked =
    apiMode === "live" &&
    health !== null &&
    health.password_required &&
    !health.authenticated;

  /* ---------------------------- render ---------------------------- */
  return (
    <div id="top" className="relative flex min-h-dvh flex-col">
      <Navbar
        historyCount={entries.length}
        onOpenHistory={() => setHistoryOpen(true)}
      />

      <main className="flex-1">
        {/* ====================== HERO ====================== */}
        <section className="mx-auto w-full max-w-4xl px-4 pb-10 pt-12 text-center sm:px-6 sm:pb-14 sm:pt-20">
          <span className="glass reveal inline-flex items-center gap-2 px-3 py-1.5 text-[11px] font-medium text-slate-300 sm:text-xs">
            <span className="relative flex h-2 w-2">
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-cyan-400 opacity-70" />
              <span className="relative inline-flex h-2 w-2 rounded-full bg-cyan-400" />
            </span>
            {/* Kept truthful: saying "demo build" while the status pill below
                says "Live API" would be two contradicting claims on one
                screen. The badge follows the actual data source. */}
            Any public link &middot;{" "}
            {apiMode === "live"
              ? "live extraction"
              : apiMode === "demo"
                ? "demo build"
                : "starting up"}
          </span>

          <h1 className="reveal mt-6 text-balance text-3xl font-semibold leading-[1.1] tracking-tight text-white sm:text-5xl md:text-6xl">
            Download any video or photo,{" "}
            <span className="text-prism">from anywhere</span>
          </h1>

          <p className="reveal mx-auto mt-5 max-w-2xl text-pretty text-sm leading-relaxed text-slate-400 sm:text-base md:text-lg">
            PrismFetch turns a pasted link into a clean preview and one-tap
            downloads - full-quality video, isolated MP3 audio, or an entire
            photo carousel zipped up in a single click.
          </p>

          {/* Trust chips */}
          <div className="reveal mt-7 flex flex-wrap items-center justify-center gap-2">
            {HERO_CHIPS.map(({ icon: Icon, label }) => (
              <span
                key={label}
                className="glass inline-flex items-center gap-2 px-3 py-1.5 text-[11px] text-slate-300 sm:text-xs"
              >
                <Icon
                  className="h-3.5 w-3.5"
                  style={{ color: "var(--color-prism-cyan)" }}
                />
                {label}
              </span>
            ))}
          </div>
        </section>

        {/* ====================== DOWNLOADER ====================== */}
        {locked ? (
          <PasswordGate
            onUnlocked={() => {
              setHealth((prev) => prev && { ...prev, authenticated: true });
              setStatus((prev) => (prev === "error" ? "idle" : prev));
            }}
          />
        ) : (
          <DownloaderBox
            ref={downloaderRef}
            url={url}
            onUrlChange={setUrl}
            onFetch={handleFetch}
            isLoading={status === "loading"}
            onNotify={notify}
            batchItems={batchItems}
            onQueueBatch={handleQueueBatch}
            onSelectBatchItem={handleSelectBatchItem}
            onClearBatch={handleClearBatch}
            isBatchRunning={isBatchRunning}
            apiMode={apiMode}
            health={health}
          />
        )}

        {/* ====================== RESULT AREA ====================== */}
        <div className="mt-6 sm:mt-8">
          {status === "loading" && <LoadingSkeleton />}

          {status === "error" && (
            <section className="mx-auto w-full max-w-4xl px-4 sm:px-6">
              <div className="glass-strong reveal flex items-start gap-3 p-5">
                <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-rose-300" />
                <div className="min-w-0">
                  <h3 className="text-sm font-semibold text-white">
                    Could not resolve that link
                  </h3>
                  <p className="mt-1 text-sm leading-relaxed text-slate-400">
                    {errorMessage}
                  </p>
                </div>
              </div>
            </section>
          )}

          {status === "ready" && media && (
            <MediaPreview
              media={media}
              onNotify={notify}
              apiMode={apiMode}
              onDownloadComplete={handleDownloadComplete}
            />
          )}
        </div>

        {/* ====================== PLATFORMS ====================== */}
        <PlatformsGrid
          onSelect={handleFetch}
          isLoading={status === "loading"}
        />

        {/* ====================== HOW IT WORKS ====================== */}
        <HowItWorks />

        {/* ====================== FAQ ====================== */}
        <FaqSection />
      </main>

      <Footer />

      {/* ====================== TOASTS ====================== */}
      <ToastStack toasts={toasts} onDismiss={dismissToast} />

      {/* ====================== HISTORY DRAWER ====================== */}
      <HistoryDrawer
        open={historyOpen}
        onClose={() => setHistoryOpen(false)}
        entries={entries}
        onRePreview={handleRePreview}
        onRemove={removeEntry}
        onClearAll={clearAll}
      />
    </div>
  );
}
