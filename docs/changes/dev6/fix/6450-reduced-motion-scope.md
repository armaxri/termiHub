### Fixed

- With reduced motion turned on, a restyled element no longer reports its old size for one frame: the
  reduced-motion safety net now switches transitions off instead of shortening them, so file names cut
  in the middle, fitted toolbars and tab widths measure the new layout at once (#6450).
