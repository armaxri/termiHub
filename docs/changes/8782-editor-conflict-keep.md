### Fixed

- Editor: on Linux, **Keep my changes** on a file changed outside the editor now dismisses the
  "changed on disk" banner for good (#8782). Reading the file (the editor's own re-read, Compare,
  or any other program) counted as a change on disk and raised the banner again. The file browser
  no longer refreshes when a file is only read, either.
- Editor: closing **Compare** no longer raises an internal error in the diff view (#8782).
