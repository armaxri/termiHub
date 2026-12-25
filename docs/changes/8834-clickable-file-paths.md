### Added

- Terminal: in local and WSL tabs, file paths in the output are links. `Cmd`+click (macOS) or
  `Ctrl`+click (Windows, Linux) on `src/main.rs:42:7`, `app/src/foo.ts(12,5)`, a `grep -n` hit or a
  stack-trace path opens the file in termiHub's editor at that line and column. Relative paths are
  read from the tab's current folder. Only a path to an existing file is underlined, checked when
  you hover it. Right-click a path for **Open file** and **Copy path**. OSC 8 `file://` links
  (`ls --hyperlink`, `rg --hyperlink-format`) on this computer open the same way; a `file://` link
  from another host stays plain text. Paths never go to another program (#8834).

<!-- system-test-gap: #8871 the matcher, resolution, existence check, OSC 8 filter, editor reveal and menu rows are covered by vitest; a live-app run is still to write -->
