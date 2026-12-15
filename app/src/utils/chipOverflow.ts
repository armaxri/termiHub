/**
 * Which tab-group chips stay in the toolbar strip and which move into its
 * "N more" menu (#6491). Each chip is counted at the narrowest it may get
 * (its whole tail, "…" and a two-character head); chips that do not fit even
 * then leave the strip, so no chip is ever shown with its tail clipped.
 */

/** The widths and room {@link chipsInView} lays out. */
export interface ChipStripRoom {
  /** Each chip's narrowest width, in strip order (CSS pixels). */
  widths: readonly number[];
  /** The active chip's index, or `-1`: it always stays in the strip. */
  activeIndex: number;
  /** The room the chips have, besides the controls after them (CSS pixels). */
  room: number;
  /** The gap between two chips, and between the last chip and the "N more" button. */
  gap: number;
  /** The "N more" button's width, taken from the room once any chip leaves. */
  moreWidth: number;
}

/**
 * Whether each chip stays in the strip (`true`) or moves into the "N more"
 * menu (`false`). All chips stay when they fit. Otherwise the room loses the
 * "N more" button's width, the active chip is placed first, and the chips
 * before and after it follow in strip order until one does not fit; it and
 * every chip after it leave the strip, so the strip keeps its order without
 * gaps. The active chip stays even when it alone does not fit. A strip with
 * no room measured (no layout) keeps every chip.
 */
export function chipsInView({
  widths,
  activeIndex,
  room,
  gap,
  moreWidth,
}: ChipStripRoom): boolean[] {
  // An unmeasured strip (no layout yet) shows every chip.
  if (room <= 0) return widths.map(() => true);
  const total = widths.reduce((sum, w) => sum + w, 0) + gap * Math.max(0, widths.length - 1);
  if (total <= room + 0.5) return widths.map(() => true);

  const inView = widths.map((_, i) => i === activeIndex);
  const left = room - moreWidth - gap;
  let used = activeIndex >= 0 && activeIndex < widths.length ? widths[activeIndex] : -gap;
  for (let i = 0; i < widths.length; i++) {
    if (i === activeIndex) continue;
    if (used + gap + widths[i] > left + 0.5) break;
    used += gap + widths[i];
    inView[i] = true;
  }
  return inView;
}
