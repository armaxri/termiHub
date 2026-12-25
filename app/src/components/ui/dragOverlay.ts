/**
 * The class every dnd-kit `DragOverlay` carries (#8728). dnd-kit places the
 * overlay with a fixed `top`/`left`, a size and a translate read off
 * `getBoundingClientRect()` (viewport px), which the interface zoom on `<html>`
 * scales again: the preview hung away from the pointer by the zoom. ui.css
 * undoes the zoom on the overlay and re-applies it to the preview, as it does
 * for the Radix poppers (#8722).
 */
export const DRAG_OVERLAY_CLASS = "ui-drag-overlay";
