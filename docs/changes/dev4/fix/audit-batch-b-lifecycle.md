### Fixed

- Session restore: the last session keeps being saved after the first window is
  closed while another stays open, and in a window reopened from the macOS Dock.
  Before, restore offered the tabs as they were when the first window closed
  (#7303).
- Session logging: the transcript file is complete up to the last output when
  the app quits or crashes, and no longer lags behind a quiet session. A
  transcript that can no longer be written (disk full) is reported (#7304).
- Docker: quitting with a "new container" tab open no longer leaves the
  container running. Containers created by termiHub are labelled, and one left
  behind by a crash is stopped (and removed, when "Remove on exit" is on) at the
  next start. Containers termiHub did not create are never touched (#7304).
- Quit: the app waits (a few seconds at most) for its shutdown work — stopping
  the managed X server, cancelling transfers, closing sessions — instead of
  racing it, and programs started by a workflow's "run local process" step are
  stopped with the app (#7304).
- Quit: a window whose last changes are slow to save is no longer skipped; its
  "end sessions?" dialog is shown (#7304).
- Serial and Docker: input is no longer dropped silently when the device or the
  container's program stops taking it. It waits, and after 30 seconds without
  progress an "Input wasn't sent" message is shown (#7317).
- Docker: the first output of a session (the first prompt) is no longer lost,
  and a session whose input connection broke is shown as ended (#7317).
- Connection files: saving to an external connection file keeps its
  permissions and writes through a symlink instead of replacing it, so a file
  shared with a team or kept in a dotfiles repository stays that way. All
  settings and store files are written through symlinks as well (#7319).
- A settings or connections file containing a byte that is not valid text no
  longer makes connections unavailable on every start: the readable content is
  kept and the original is backed up (#7319).
- Settings: accepting "provide an X server automatically" is no longer undone
  by the next settings change, and two settings changes in quick succession no
  longer lose the first (#7320).
