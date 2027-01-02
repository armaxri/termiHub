### Fixed

- Every save to a file now ends in the same toast: it names the file, shows where it is, and
  offers to show it in its folder. This covers network-tool results, saved logs, exported
  themes, the keyboard shortcuts cheat sheet, backups and diagnostics. Before, a network export
  only said "Results exported", and the cheat sheet said nothing at all.
- Network-tool results, saved logs and the cheat sheet are saved safely: a failed save keeps
  the file that was there instead of leaving a partial one.
- A failed cheat sheet save now says so.
