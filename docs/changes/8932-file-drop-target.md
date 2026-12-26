### Fixed

- File browser and transfer view: the drag chip now says what releasing does there — "Move
  “notes.md” into “projects”" (or **Copy**) over a folder, a dimmed "Drop on a folder to move"
  over nothing — and shows an "Alt: copy" hint ("Option: copy" on macOS) while moving (#8932).
- File browser: files dragged in from Finder or Explorer land in the folder row or breadcrumb
  under the pointer, which is highlighted and named in the overlay, instead of always in the
  current folder. A read-only folder refuses them (#8932).
- File rows dragged onto a terminal pane type their quoted paths there, as a file dropped from
  Finder or Explorer does, when the terminal runs on the rows' host: this computer's files into
  a local or WSL shell (as the `/mnt/…` path), a session's files into that session's terminal.
  Any other terminal shows the refusal and its reason on the chip (#8932).
