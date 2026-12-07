### Fixed

- Dragging the sidebar wider or narrower, resizing the window and expanding a folder with hundreds
  of connections no longer stall while long names are cut in their middle: names are measured in
  one pass per frame instead of one after another, names out of view wait until they scroll in,
  and text widths come from a cached canvas instead of laying out a hidden copy (#6584).
