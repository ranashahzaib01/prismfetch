/**
 * components/DownloaderBox.tsx
 * ----------------------------------------------------------------------------
 * The frosted-glass input surface of PrismFetch, in two modes.
 *
 * SINGLE LINK mode:
 *   1. Controlled URL input with a clear (X) button
 *   2. A live "platform detected" pill that updates while typing or pasting
 *   3. A Paste button using navigator.clipboard.readText() inside try/catch,
 *      falling back to a smart sample URL when the browser blocks clipboard
 *      access (Safari, insecure origins, denied permission)
 *   4. A glowing "Fetch Media" button with a spinner while loading
 *
 * BATCH QUEUE mode:
 *   1. A glass textarea for many URLs, one per line
 *   2. "Load 3 Sample Links" quick-fill
 *   3. A compact chip list showing each item move Queued -> Fetching -> Ready
 *   4. Clicking a Ready chip opens that item's preview
 *
 * Shared by both modes: the two quick-test buttons and the platform badges.
 *
 * This component owns NO media state. It reports upward through onFetch /
 * onQueueBatch; app/page.tsx decides what to do.
 *
 * It exposes a `focus()` method through its ref so the Ctrl/Cmd+K shortcut in
 * app/page.tsx can focus whichever field the current mode is showing.
 * ----------------------------------------------------------------------------
 */

"use client";

import { useImperativeHandle, useMemo, useRef, useState } from "react";
import {
  CheckCircle2,
  ClipboardPaste,
  FlaskConical,
  Images,
  Layers,
  Link2,
  ListPlus,
  Loader2,
  Radio,
  Search,
  Sparkles,
  Video,
  X,
  XCircle,
} from "lucide-react";
import PlatformIcon from "@/components/PlatformIcon";
import { API_LABEL, type ApiMode, type BackendHealth } from "@/lib/api";
import {
  SAMPLE_BATCH_URLS,
  SUPPORTED_PLATFORMS,
  detectPlatform,
  parseBatchInput,
  type BatchItem,
  type MediaKind,
  type PlatformInfo,
} from "@/data/mockMedia";

/** What app/page.tsx can call on this component through its ref. */
export interface DownloaderBoxHandle {
  /** Focus the active field (the input, or the textarea in batch mode). */
  focus: () => void;
}

interface DownloaderBoxProps {
  /** Which data source is live - drives the status pill. */
  apiMode: ApiMode;
  /** Backend capability info, when connected. Used for the pill's tooltip. */
  health: BackendHealth | null;
  /** Current URL value (the page owns it so test buttons can set it). */
  url: string;
  onUrlChange: (url: string) => void;
  /** Ask the page to resolve a URL. `forceKind` overrides the demo payload. */
  onFetch: (url: string, forceKind?: MediaKind) => void;
  /** True while a single fetch is in flight. */
  isLoading: boolean;
  /** Raise a toast message. */
  onNotify: (message: string, tone?: "info" | "success" | "error") => void;
  /** The current batch queue, owned by the page. */
  batchItems: BatchItem[];
  /** Hand a list of URLs to the page to process in order. */
  onQueueBatch: (urls: string[]) => void;
  /** Show a finished batch item in the preview area. */
  onSelectBatchItem: (item: BatchItem) => void;
  /** Empty the batch queue. */
  onClearBatch: () => void;
  /** True while the page is working through the queue. */
  isBatchRunning: boolean;
  /** React 19 ref-as-prop: lets the page focus this component's field. */
  ref?: React.Ref<DownloaderBoxHandle>;
}

/** The two input modes. */
type InputMode = "single" | "batch";

/** Colour + icon for each batch status chip. */
const BATCH_STATUS_STYLES = {
  queued: { label: "Queued", className: "text-slate-400" },
  fetching: { label: "Fetching", className: "text-cyan-300" },
  ready: { label: "Ready", className: "text-emerald-300" },
  failed: { label: "Failed", className: "text-rose-300" },
} as const;

export default function DownloaderBox({
  url,
  onUrlChange,
  onFetch,
  isLoading,
  onNotify,
  batchItems,
  onQueueBatch,
  onSelectBatchItem,
  onClearBatch,
  isBatchRunning,
  apiMode,
  health,
  ref,
}: DownloaderBoxProps) {
  /** Input focus state - used to brighten the ring around the bar. */
  const [focused, setFocused] = useState(false);
  /** Single link vs batch queue. */
  const [mode, setMode] = useState<InputMode>("single");
  /** The raw textarea contents in batch mode. */
  const [batchText, setBatchText] = useState("");

  const inputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  /* Expose focus() to the page, for the Ctrl/Cmd+K shortcut. */
  useImperativeHandle(
    ref,
    () => ({
      focus: () => {
        if (mode === "single") inputRef.current?.focus();
        else textareaRef.current?.focus();
      },
    }),
    [mode],
  );

  /**
   * Live platform detection. useMemo keeps this cheap: it only recomputes
   * when the URL text actually changes.
   */
  const detected: PlatformInfo | null = useMemo(
    () => detectPlatform(url),
    [url],
  );

  /** How many non-empty, unique lines are currently in the textarea. */
  const pendingBatchCount = useMemo(
    () => parseBatchInput(batchText).length,
    [batchText],
  );

  /** Submit handler shared by the form, the Enter key and the Fetch button. */
  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    if (isLoading) return;
    onFetch(url);
  };

  /**
   * Paste from the clipboard.
   * navigator.clipboard.readText() throws in several real situations
   * (no permission, non-secure origin, unsupported browser), so it is always
   * wrapped in try/catch with a useful fallback instead of a dead button.
   */
  const handlePaste = async () => {
    try {
      if (!navigator.clipboard?.readText) {
        throw new Error("Clipboard API unavailable");
      }

      const text = (await navigator.clipboard.readText()).trim();
      if (!text) throw new Error("Clipboard empty");

      // In batch mode a paste appends lines instead of replacing the field.
      if (mode === "batch") {
        setBatchText((prev) => (prev.trim() ? `${prev.trim()}\n${text}` : text));
        onNotify("Clipboard contents added to the queue.", "success");
        return;
      }

      onUrlChange(text);

      const platform = detectPlatform(text);
      onNotify(
        platform
          ? `Pasted a ${platform.name} link from your clipboard.`
          : "Pasted from clipboard - that does not look like a link yet.",
        platform ? "success" : "info",
      );
    } catch {
      // Smart fallback: drop in a sample link so the demo is never blocked.
      const sample = SUPPORTED_PLATFORMS[0].sampleUrl;
      if (mode === "batch") setBatchText(SAMPLE_BATCH_URLS.join("\n"));
      else onUrlChange(sample);

      onNotify(
        "Clipboard access was blocked, so a sample link was loaded instead.",
        "info",
      );
    }
  };

  /** Clear the single-link field. */
  const handleClear = () => onUrlChange("");

  /** Clicking a platform badge loads its sample URL and previews it at once. */
  const handleBadgeClick = (platform: PlatformInfo) => {
    if (isLoading) return;
    if (mode === "batch") {
      // In batch mode a badge appends its sample to the queue textarea.
      setBatchText((prev) =>
        prev.trim() ? `${prev.trim()}\n${platform.sampleUrl}` : platform.sampleUrl,
      );
      return;
    }
    onUrlChange(platform.sampleUrl);
    onFetch(platform.sampleUrl, platform.demoKind);
  };

  /** Quick-test buttons: force a specific demo payload. */
  const handleQuickTest = (kind: MediaKind) => {
    if (isLoading) return;
    const platform =
      kind === "video" ? SUPPORTED_PLATFORMS[0] : SUPPORTED_PLATFORMS[1];
    setMode("single");
    onUrlChange(platform.sampleUrl);
    onFetch(platform.sampleUrl, kind);
  };

  /** Hand every parsed line to the page. */
  const handleQueueAll = () => {
    const urls = parseBatchInput(batchText);
    if (urls.length === 0) {
      onNotify("Add at least one link to the queue first.", "error");
      return;
    }
    onQueueBatch(urls);
  };

  return (
    <section
      id="downloader"
      className="mx-auto w-full max-w-4xl scroll-mt-28 px-4 sm:px-6"
    >
      <div
        className={`glass-strong p-4 transition-shadow duration-300 sm:p-6 ${
          focused ? "shadow-[0_0_40px_-12px_rgba(34,211,238,0.45)]" : ""
        }`}
      >
        {/* ================= MODE TOGGLE ================= */}
        <div className="mb-4 flex items-center justify-between gap-3">
          <div
            className="glass inline-flex items-center gap-1 p-1"
            role="tablist"
            aria-label="Input mode"
          >
            {(
              [
                { id: "single", label: "Single Link", icon: Link2 },
                { id: "batch", label: "Batch Queue", icon: Layers },
              ] as const
            ).map(({ id, label, icon: Icon }) => {
              const active = mode === id;
              return (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setMode(id)}
                  className={`flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-medium transition-all duration-200 sm:text-sm ${
                    active
                      ? "text-[#05070f]"
                      : "text-slate-300 hover:bg-white/8 hover:text-white"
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
                  <Icon className="h-3.5 w-3.5" />
                  {label}
                </button>
              );
            })}
          </div>

          <div className="flex min-w-0 items-center gap-2">
            {/* ---------------- API status pill ----------------
                Tells the user, at the exact spot where they press Fetch,
                whether the buttons below will produce real files or a
                simulation. Demo Mode is presented as a normal state, not an
                error - the app is fully usable without a backend. */}
            <span
              className="glass inline-flex shrink-0 items-center gap-1.5 px-2.5 py-1.5 text-[11px] font-medium"
              title={
                apiMode === "live"
                  ? `Connected to ${API_LABEL} - yt-dlp ${health?.ytdlp_version ?? "?"}` +
                    (health?.ffmpeg_available
                      ? ", ffmpeg available"
                      : ", ffmpeg missing (no MP3)")
                  : apiMode === "demo"
                    ? `No backend at ${API_LABEL}. Previews and progress bars are simulated.`
                    : "Checking for the backend..."
              }
            >
              {apiMode === "live" ? (
                <>
                  <span className="relative flex h-2 w-2 shrink-0">
                    <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75" />
                    <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-400" />
                  </span>
                  <span className="text-emerald-300">Live API</span>
                </>
              ) : apiMode === "demo" ? (
                <>
                  <FlaskConical className="h-3 w-3 shrink-0 text-amber-300" />
                  <span className="text-amber-200">Demo Mode</span>
                </>
              ) : (
                <>
                  <Radio className="h-3 w-3 shrink-0 animate-pulse text-slate-400" />
                  <span className="text-slate-400">Checking...</span>
                </>
              )}
            </span>

            {/* Keyboard hint - hidden on touch-sized screens. */}
            <span className="hidden items-center gap-1 text-[11px] text-slate-500 lg:inline-flex">
            Press
            <kbd className="rounded border border-white/15 bg-white/8 px-1.5 py-0.5 font-sans text-[10px] text-slate-300">
              Ctrl
            </kbd>
            <kbd className="rounded border border-white/15 bg-white/8 px-1.5 py-0.5 font-sans text-[10px] text-slate-300">
              K
            </kbd>
              to focus
            </span>
          </div>
        </div>

        {/* ================= SINGLE LINK MODE ================= */}
        {mode === "single" && (
          <form onSubmit={handleSubmit} className="w-full">
            <div className="flex w-full flex-col gap-3 lg:flex-row lg:items-center">
              {/* ---- Input shell ---- */}
              <div
                className={`glass flex min-w-0 flex-1 items-center gap-2 px-3 py-2.5 transition-colors duration-300 ${
                  focused ? "border-cyan-300/45" : ""
                }`}
              >
                <Link2
                  className="h-4.5 w-4.5 shrink-0 text-slate-400"
                  aria-hidden="true"
                />

                <input
                  ref={inputRef}
                  type="text"
                  inputMode="url"
                  value={url}
                  onChange={(event) => onUrlChange(event.target.value)}
                  onFocus={() => setFocused(true)}
                  onBlur={() => setFocused(false)}
                  placeholder="Paste any public video, photo or post link..."
                  aria-label="Media URL"
                  autoComplete="off"
                  spellCheck={false}
                  className="min-w-0 flex-1 bg-transparent py-1 text-sm text-white outline-none placeholder:text-slate-500 sm:text-base"
                />

                {/* ---- Live detected-platform pill ---- */}
                {detected && detected.id !== "web" && (
                  <span
                    className={`hidden shrink-0 items-center gap-1.5 rounded-full border border-white/15 bg-gradient-to-r px-2.5 py-1 text-[11px] font-semibold text-white sm:inline-flex ${detected.accent}`}
                    title={`Detected platform: ${detected.name}`}
                  >
                    <PlatformIcon id={detected.id} className="h-3 w-3" />
                    {detected.name}
                  </span>
                )}

                {/* ---- Clear button (only when there is text) ---- */}
                {url.length > 0 && (
                  <button
                    type="button"
                    onClick={handleClear}
                    aria-label="Clear the URL field"
                    className="grid h-7 w-7 shrink-0 place-items-center rounded-full text-slate-400 transition-colors hover:bg-white/10 hover:text-white"
                  >
                    <X className="h-4 w-4" />
                  </button>
                )}
              </div>

              {/* ---- Paste + Fetch ---- */}
              <div className="flex shrink-0 items-center gap-2">
                <button
                  type="button"
                  onClick={handlePaste}
                  disabled={isLoading}
                  className="glass-interactive flex flex-1 items-center justify-center gap-2 px-4 py-3 text-sm font-medium text-slate-100 disabled:opacity-50 lg:flex-none"
                >
                  <ClipboardPaste className="h-4 w-4" />
                  Paste
                </button>

                <button
                  type="submit"
                  disabled={isLoading}
                  className="btn-glow flex flex-1 items-center justify-center gap-2 rounded-xl px-5 py-3 text-sm lg:flex-none"
                >
                  {isLoading ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      Fetching...
                    </>
                  ) : (
                    <>
                      <Search className="h-4 w-4" strokeWidth={2.5} />
                      Fetch Media
                    </>
                  )}
                </button>
              </div>
            </div>

            {/* ---- Mobile-only detected pill (the inline one is hidden < sm) ---- */}
            {/* ---- Any other site: named by its domain, on every screen size ---- */}
            {detected?.id === "web" && (
              <p className="mt-3 flex min-w-0 items-center gap-2 text-xs text-slate-400">
                <PlatformIcon
                  id="web"
                  className="h-3.5 w-3.5 shrink-0 text-teal-300"
                />
                <span className="min-w-0 break-words">
                  <span className="font-semibold text-white">
                    {detected.name}
                  </span>{" "}
                  detected — auto-detecting video/photo
                </span>
              </p>
            )}

            {detected && detected.id !== "web" && (
              <p className="mt-3 flex items-center gap-2 text-xs text-slate-400 sm:hidden">
                <span
                  className={`inline-flex items-center gap-1 rounded-full border border-white/15 bg-gradient-to-r px-2 py-0.5 text-[11px] font-semibold text-white ${detected.accent}`}
                >
                  <PlatformIcon id={detected.id} className="h-3 w-3" />
                  {detected.name}
                </span>
                detected
              </p>
            )}
          </form>
        )}

        {/* ================= BATCH QUEUE MODE ================= */}
        {mode === "batch" && (
          <div className="w-full">
            <div className="glass p-3">
              <textarea
                ref={textareaRef}
                value={batchText}
                onChange={(event) => setBatchText(event.target.value)}
                onFocus={() => setFocused(true)}
                onBlur={() => setFocused(false)}
                rows={4}
                spellCheck={false}
                aria-label="Batch URLs, one per line"
                placeholder={"Paste one link per line, for example:\nhttps://www.youtube.com/watch?v=...\nhttps://www.instagram.com/p/...\nhttps://www.tiktok.com/@user/video/..."}
                className="thin-scroll min-h-28 w-full resize-y bg-transparent text-sm text-white outline-none placeholder:text-slate-500"
              />
            </div>

            {/* ---- Batch controls ---- */}
            <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center">
              <button
                type="button"
                onClick={handleQueueAll}
                disabled={isBatchRunning}
                className="btn-glow flex items-center justify-center gap-2 rounded-xl px-5 py-3 text-sm"
              >
                {isBatchRunning ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Processing queue...
                  </>
                ) : (
                  <>
                    <ListPlus className="h-4 w-4" strokeWidth={2.5} />
                    Queue All
                    {pendingBatchCount > 0 ? ` (${pendingBatchCount})` : ""}
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={() => setBatchText(SAMPLE_BATCH_URLS.join("\n"))}
                disabled={isBatchRunning}
                className="glass-interactive flex items-center justify-center gap-2 px-4 py-3 text-sm font-medium text-slate-100 disabled:opacity-50"
              >
                <Sparkles className="h-4 w-4 text-cyan-300" />
                Load 3 Sample Links
              </button>

              <button
                type="button"
                onClick={handlePaste}
                disabled={isBatchRunning}
                className="glass-interactive flex items-center justify-center gap-2 px-4 py-3 text-sm font-medium text-slate-100 disabled:opacity-50"
              >
                <ClipboardPaste className="h-4 w-4" />
                Paste
              </button>
            </div>

            {/* ---- Status chip list ---- */}
            {batchItems.length > 0 && (
              <div className="mt-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs font-semibold uppercase tracking-[0.16em] text-slate-400">
                    Queue ({batchItems.length})
                  </p>
                  <button
                    type="button"
                    onClick={onClearBatch}
                    disabled={isBatchRunning}
                    className="text-[11px] text-slate-400 underline-offset-2 transition-colors hover:text-white hover:underline disabled:opacity-50"
                  >
                    Clear queue
                  </button>
                </div>

                <ul className="mt-2.5 space-y-2">
                  {batchItems.map((item) => {
                    const status = BATCH_STATUS_STYLES[item.status];
                    const clickable = item.status === "ready";

                    return (
                      <li key={item.id}>
                        <button
                          type="button"
                          onClick={() => clickable && onSelectBatchItem(item)}
                          disabled={!clickable}
                          aria-label={
                            clickable
                              ? `Preview ${item.url}`
                              : `${status.label}: ${item.url}`
                          }
                          className={`glass flex w-full min-w-0 items-center gap-2.5 px-3 py-2 text-left transition-colors duration-200 ${
                            clickable
                              ? "cursor-pointer hover:border-cyan-300/40"
                              : "cursor-default"
                          }`}
                        >
                          {/* Status icon */}
                          <span className={`shrink-0 ${status.className}`}>
                            {item.status === "fetching" && (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            )}
                            {item.status === "queued" && (
                              <span className="block h-2 w-2 rounded-full bg-slate-500" />
                            )}
                            {item.status === "ready" && (
                              <CheckCircle2 className="h-3.5 w-3.5" />
                            )}
                            {item.status === "failed" && (
                              <XCircle className="h-3.5 w-3.5" />
                            )}
                          </span>

                          {/* URL */}
                          <span className="min-w-0 flex-1 truncate text-[11px] text-slate-300 sm:text-xs">
                            {item.media?.title ?? item.url}
                          </span>

                          {/* Status label */}
                          <span
                            className={`shrink-0 text-[10px] font-semibold uppercase tracking-wide ${status.className}`}
                          >
                            {status.label}
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
          </div>
        )}

        <div className="glass-rule my-5" />

        {/* ================= QUICK TEST BUTTONS ================= */}
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
          <span className="text-xs font-semibold uppercase tracking-[0.16em] text-slate-400">
            Quick demo
          </span>
          <div className="flex flex-col gap-2 sm:flex-row">
            <button
              type="button"
              onClick={() => handleQuickTest("video")}
              disabled={isLoading}
              className="glass-interactive flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-medium text-slate-100 disabled:opacity-50"
            >
              <Video className="h-4 w-4 text-cyan-300" />
              Test Video Link
            </button>
            <button
              type="button"
              onClick={() => handleQuickTest("carousel")}
              disabled={isLoading}
              className="glass-interactive flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-medium text-slate-100 disabled:opacity-50"
            >
              <Images className="h-4 w-4 text-fuchsia-300" />
              Test Photo Carousel Link
            </button>
          </div>
        </div>

        {/* ================= SUPPORTED PLATFORM BADGES ================= */}
        <div className="mt-5">
          <p className="text-xs font-semibold uppercase tracking-[0.16em] text-slate-400">
            Supported platforms
            <span className="ml-2 font-normal normal-case tracking-normal text-slate-500">
              {mode === "single"
                ? "(tap one to load a sample)"
                : "(tap one to add it to the queue)"}
            </span>
          </p>

          <div className="mt-3 flex flex-wrap gap-2">
            {SUPPORTED_PLATFORMS.map((platform) => {
              const isActive = mode === "single" && detected?.id === platform.id;
              return (
                <button
                  key={platform.id}
                  type="button"
                  onClick={() => handleBadgeClick(platform)}
                  disabled={isLoading}
                  title={`Load a sample ${platform.name} link`}
                  className={`glass-interactive flex items-center gap-2 px-3 py-2 text-xs font-medium text-slate-100 disabled:opacity-50 sm:text-sm ${
                    isActive ? "border-cyan-300/50" : ""
                  }`}
                >
                  <span
                    className={`grid h-5 w-5 shrink-0 place-items-center rounded-md bg-gradient-to-br ${platform.accent}`}
                  >
                    <PlatformIcon
                      id={platform.id}
                      className="h-3 w-3 text-white"
                    />
                  </span>
                  {platform.name}
                </button>
              );
            })}

            {/* Not a sample: there is no single link that stands for "any site". */}
            <button
              type="button"
              onClick={() =>
                (mode === "single" ? inputRef : textareaRef).current?.focus()
              }
              title="Paste a link from any public site"
              className={`glass-interactive flex items-center gap-2 px-3 py-2 text-xs font-medium text-slate-100 sm:text-sm ${
                mode === "single" && detected?.id === "web"
                  ? "border-cyan-300/50"
                  : ""
              }`}
            >
              <span className="grid h-5 w-5 shrink-0 place-items-center rounded-md bg-gradient-to-br from-teal-400/80 to-indigo-500/80">
                <PlatformIcon id="web" className="h-3 w-3 text-white" />
              </span>
              + Any Web Link
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}
