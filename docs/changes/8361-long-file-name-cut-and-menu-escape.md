### Fixed

- File editor: a file name too long for the toolbar is cut in its middle
  (`/home/…/Minutes of the…2026-12-08.md`) instead of running behind the Save
  button with no "…" (#8361). A name that fits still shows whole.
- Menus: Escape closes a row's "…" menu even when a tooltip was about to open
  as the menu opened. Before, the tooltip took the Escape and the menu stayed
  open.
