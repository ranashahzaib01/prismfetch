/**
 * lib/clientActions.ts
 * ----------------------------------------------------------------------------
 * Small browser-only helpers shared by the preview components.
 *
 * Both functions are defensive on purpose: clipboard and canvas APIs are the
 * two places where a perfectly correct page still fails on a real user's
 * device (insecure origin, denied permission, Safari quirks, blocked storage).
 * Each returns a boolean instead of throwing, so the caller can simply raise
 * the right toast.
 * ----------------------------------------------------------------------------
 */

/**
 * Copies text to the clipboard.
 *
 * Tries the modern async Clipboard API first, then falls back to the legacy
 * hidden-textarea + execCommand trick, which still works in browsers that
 * block navigator.clipboard on non-HTTPS origins.
 *
 * @returns true when the text definitely reached the clipboard.
 */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to the legacy path below.
  }

  try {
    const textarea = document.createElement("textarea");
    textarea.value = text;
    // Keep it off-screen and non-focusable-looking so nothing flickers.
    textarea.setAttribute("readonly", "");
    textarea.style.cssText = "position:fixed;top:-9999px;opacity:0;";
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

/**
 * Converts an image URL (here: an inline SVG data-URI poster) into a real JPEG
 * and saves it to the user's downloads.
 *
 * This is one of the few genuinely real actions in the demo - the cover
 * thumbnail is generated in the browser, so it can be delivered for real
 * without any backend.
 *
 * @param src      the image to convert (data-URI or same-origin URL)
 * @param filename the file name to save as, without an extension
 * @returns true when the download was started.
 */
export async function downloadImageAsJpg(
  src: string,
  filename: string,
): Promise<boolean> {
  try {
    // 1. Load the source image.
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error("Image failed to load"));
      img.src = src;
    });

    // 2. Paint it onto a canvas. JPEG has no alpha channel, so the canvas is
    //    filled with the obsidian background colour first - otherwise
    //    transparent areas would come out black.
    const canvas = document.createElement("canvas");
    canvas.width = image.naturalWidth || 1280;
    canvas.height = image.naturalHeight || 720;

    const context = canvas.getContext("2d");
    if (!context) return false;

    context.fillStyle = "#060813";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);

    // 3. Hand it to the browser as a download.
    const dataUrl = canvas.toDataURL("image/jpeg", 0.92);
    const link = document.createElement("a");
    link.href = dataUrl;
    link.download = `${sanitizeFilename(filename)}.jpg`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);

    return true;
  } catch {
    return false;
  }
}

/** Strips characters that are illegal in file names on Windows and macOS. */
export function sanitizeFilename(name: string): string {
  return (
    name
      .replace(/[\\/:*?"<>|]+/g, "")
      .replace(/\s+/g, "-")
      .slice(0, 60)
      .replace(/^-+|-+$/g, "") || "prismfetch"
  );
}
