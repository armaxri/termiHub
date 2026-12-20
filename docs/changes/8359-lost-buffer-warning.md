### Changed

- Workspaces: when a restart cannot bring back an editor buffer that was never
  saved, termiHub now says so with a warning that stays until you close it,
  naming the tab and that its text is lost. Several lost buffers share one
  warning. Before, a short info notice disappeared after a few seconds while
  the window was still coming up (#8359).
