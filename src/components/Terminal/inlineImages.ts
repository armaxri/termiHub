/**
 * Inline terminal images (PROD-057).
 *
 * Wraps `@xterm/addon-image`, which renders SIXEL graphics and the iTerm2
 * Inline Images Protocol (IIP, `OSC 1337 ; File=…`) directly in the terminal —
 * e.g. `img2sixel`, `chafa -f sixel`, `imgcat`, or matplotlib's sixel backend.
 *
 * Two concerns shape this module:
 *
 * 1. **Memory safety.** A remote host fully controls the byte stream it sends,
 *    so a hostile or buggy program can emit enormous images. Every size knob of
 *    the addon is therefore capped well below its (generous) upstream default —
 *    see {@link INLINE_IMAGE_LIMITS}. An image over a cap is discarded by the
 *    addon without touching the terminal buffer; the per-terminal image store
 *    is a FIFO cache that evicts the oldest images once it is full.
 *
 * 2. **Bundle size.** The addon (with its embedded WASM SIXEL decoder) is
 *    ~60 KB minified, so it is loaded lazily via a dynamic `import()` the first
 *    time a terminal with inline images enabled is created. Users who turn the
 *    setting off never download it.
 *
 * Images live only in the addon's own image store, never in the xterm text
 * buffer, so the scrollback snapshot taken on teardown (#1126 — via the
 * serialize addon) contains no image data: on a reconnect the text is replayed
 * and the images are simply dropped. That is the intended behaviour.
 */
import type { Terminal as XTerm } from "@xterm/xterm";
import type { IImageAddonOptions, ImageAddon } from "@xterm/addon-image";
import { clock } from "@/utils/clock";

/**
 * Conservative per-terminal limits for inline images. Chosen so that the worst
 * case per terminal stays bounded (tens of MB) even with many tabs open, while
 * still fitting a full-screen image on a large display.
 */
export const INLINE_IMAGE_LIMITS = {
  /**
   * Max pixels in a single image: 2048 × 2048 (upstream default 4096 × 4096).
   * Bounds decode-time memory to ~16 MB (RGBA) per image.
   */
  pixelLimit: 2048 * 2048,
  /** Per-terminal FIFO image store, in MB (upstream default 128 MB). */
  storageLimit: 32,
  /** Max raw bytes of a single SIXEL sequence (upstream default 25 MB). */
  sixelSizeLimit: 8_000_000,
  /** Max raw bytes of a single iTerm2 IIP sequence (upstream default 20 MB). */
  iipSizeLimit: 8_000_000,
  /** SIXEL palette colour limit (upstream default, restated for clarity). */
  sixelPaletteLimit: 256,
} as const;

/** Full option set handed to the `ImageAddon` constructor. */
export const INLINE_IMAGE_ADDON_OPTIONS: IImageAddonOptions = {
  ...INLINE_IMAGE_LIMITS,
  // Answer the pixel/cell-size window reports (CSI 14/16/18 t). SIXEL and IIP
  // tools use them to size images to the terminal; they disclose only window
  // geometry, which the terminal size already implies.
  enableSizeReports: true,
  // Show a placeholder where an image was evicted from the store, so a
  // scrolled-back region never looks silently blank.
  showPlaceholder: true,
  sixelSupport: true,
  sixelScrolling: true,
  iipSupport: true,
};

/** Loads the addon constructor. Injectable for tests. */
export type ImageAddonLoader = () => Promise<
  new (options?: IImageAddonOptions) => LoadedImageAddon
>;

/** The part of a loaded addon the controller uses (`storageUsage` may be absent in fakes). */
type LoadedImageAddon = Pick<ImageAddon, "activate" | "dispose"> &
  Partial<Pick<ImageAddon, "storageUsage">>;

const defaultLoader: ImageAddonLoader = async () => (await import("@xterm/addon-image")).ImageAddon;

/** Live handle controlling inline-image support for one xterm instance. */
export interface InlineImagesController {
  /** Turn inline images on or off for this terminal (idempotent). */
  setEnabled(enabled: boolean): void;
  /** Whether the addon is currently loaded into the terminal. */
  isActive(): boolean;
  /**
   * Whether the addon is wanted but not yet able to decode: its lazy load has
   * not settled, or its SIXEL decoder is still being instantiated. Output
   * written to the terminal meanwhile loses its images — see
   * {@link shouldHoldOutputForInlineImages}.
   */
  isLoading(): boolean;
  /**
   * MB of decoded image data the addon currently holds — above 0 once an image
   * was stored; 0 when the addon is not loaded (test-bridge introspection).
   */
  storageUsage(): number;
  /** Dispose the addon (if loaded) and ignore any in-flight lazy load. */
  dispose(): void;
}

/**
 * The longest a terminal holds its first output back for the image addon's lazy
 * load and its SIXEL decoder (ms). Both are normally a few ms (one cached
 * dynamic import, one small WebAssembly instantiation); the bound only keeps a
 * stalled load from ever blocking output.
 */
export const INLINE_IMAGE_LOAD_HOLD_MS = 2000;

/** How often the controller re-checks a pending SIXEL decoder (ms). */
const DECODER_POLL_MS = 10;

/**
 * Whether `addon`'s SIXEL handler is still waiting for its decoder.
 *
 * `@xterm/addon-image` creates the SIXEL decoder asynchronously (a WebAssembly
 * instantiation, `DecoderAsync(...).then(d => this._dec = d)`) when the addon
 * activates, and until it resolves the handler's `hook`/`put`/`unhook` return
 * early: a SIXEL sequence parsed in that window is dropped while the text
 * around it still prints. A host that sends an image right on connect (the
 * nightly sixel-over-telnet case, #4017) hit exactly that window. The check
 * reads the addon's private handler map, so an addon whose shape differs (no
 * `_handlers` map, no SIXEL handler) is treated as ready rather than held.
 */
export function sixelDecoderPending(addon: unknown): boolean {
  const handlers = (addon as { _handlers?: unknown } | null)?._handlers;
  if (!(handlers instanceof Map)) return false;
  const sixel = handlers.get("sixel") as { _dec?: unknown } | undefined;
  if (!sixel || typeof sixel !== "object") return false;
  return sixel._dec === undefined || sixel._dec === null;
}

/**
 * Create the inline-images controller for one xterm instance. The addon is
 * loaded lazily and asynchronously; a load that resolves after the setting was
 * turned off (or after {@link InlineImagesController.dispose}) is discarded, so
 * a fast toggle or a tab teardown can never leave a stray addon attached to a
 * disposed terminal.
 */
export function createInlineImagesController(
  xterm: Pick<XTerm, "loadAddon">,
  opts: {
    enabled: boolean;
    loader?: ImageAddonLoader;
    onError?: (err: unknown) => void;
    /**
     * Called once the addon is ready to decode images: `elapsedMs` since the
     * controller was created, `decoderReady` false when the bounded wait for
     * the SIXEL decoder gave up (diagnostics).
     */
    onReady?: (elapsedMs: number, decoderReady: boolean) => void;
  }
): InlineImagesController {
  const loader = opts.loader ?? defaultLoader;
  let addon: LoadedImageAddon | null = null;
  let wanted = false;
  let disposed = false;
  // At most one lazy load in flight; its result is re-checked against `wanted`
  // on resolve, so an off→on toggle mid-load still ends up with one addon.
  let loading = false;

  // Set while the attached addon's SIXEL decoder is still being instantiated
  // (see {@link sixelDecoderPending}); cleared once it is ready or the bounded
  // wait gives up.
  let decoderPending = false;
  const startedAt = clock.now();

  // Poll (bounded) until the addon's asynchronously created SIXEL decoder is
  // ready. Until then the addon's handler silently drops every SIXEL sequence.
  const awaitDecoder = (instance: LoadedImageAddon, since: number) => {
    if (disposed || addon !== instance) {
      decoderPending = false;
      return;
    }
    if (!sixelDecoderPending(instance) || clock.now() - since >= INLINE_IMAGE_LOAD_HOLD_MS) {
      decoderPending = false;
      opts.onReady?.(clock.now() - startedAt, !sixelDecoderPending(instance));
      return;
    }
    clock.setTimeout(() => awaitDecoder(instance, since), DECODER_POLL_MS);
  };

  const load = () => {
    if (loading || addon) return;
    loading = true;
    loader()
      .then((Ctor) => {
        loading = false;
        if (disposed || !wanted) return;
        const instance = new Ctor(INLINE_IMAGE_ADDON_OPTIONS);
        xterm.loadAddon(instance);
        addon = instance;
        decoderPending = true;
        awaitDecoder(instance, clock.now());
      })
      .catch((err: unknown) => {
        loading = false;
        opts.onError?.(err);
      });
  };

  const controller: InlineImagesController = {
    setEnabled(enabled: boolean) {
      if (disposed) return;
      wanted = enabled;
      if (enabled) {
        load();
      } else if (addon) {
        const current = addon;
        addon = null;
        try {
          current.dispose();
        } catch (err) {
          opts.onError?.(err);
        }
      }
    },
    isActive: () => addon !== null,
    isLoading: () => (loading || decoderPending) && wanted && !disposed,
    storageUsage: () => Math.max(0, addon?.storageUsage ?? 0),
    dispose() {
      if (disposed) return;
      disposed = true;
      wanted = false;
      if (addon) {
        const current = addon;
        addon = null;
        try {
          current.dispose();
        } catch (err) {
          opts.onError?.(err);
        }
      }
    },
  };

  controller.setEnabled(opts.enabled);
  return controller;
}

/**
 * Whether a terminal should hold its buffered output until the image addon has
 * loaded. Bytes the terminal parses before the addon is attached reach no
 * SIXEL / iTerm2 handler, so an image a host sends right after connecting (a
 * login banner, a remote `img2sixel` that runs before the tab finished mounting)
 * would be dropped while its surrounding text still shows. Holding is bounded by
 * {@link INLINE_IMAGE_LOAD_HOLD_MS} since the first held flush.
 */
export function shouldHoldOutputForInlineImages(
  controller: Pick<InlineImagesController, "isLoading"> | null | undefined,
  heldSinceMs: number | null,
  nowMs: number
): boolean {
  if (!controller?.isLoading()) return false;
  return heldSinceMs === null || nowMs - heldSinceMs < INLINE_IMAGE_LOAD_HOLD_MS;
}

// -----------------------------------------------------------------------------
// Per-tab registry — lets the test bridge read a tab's image store (#4013).
// -----------------------------------------------------------------------------

const controllers = new Map<string, InlineImagesController>();

/**
 * Register the inline-images controller of a terminal tab. Returns an
 * unregister function that only removes the entry if it still points at this
 * controller (a remount may have replaced it already).
 */
export function registerInlineImagesController(
  tabId: string,
  controller: InlineImagesController
): () => void {
  controllers.set(tabId, controller);
  return () => {
    if (controllers.get(tabId) === controller) controllers.delete(tabId);
  };
}

/** The inline-images controller of a terminal tab, if one is mounted. */
export function getInlineImagesController(tabId: string): InlineImagesController | undefined {
  return controllers.get(tabId);
}
