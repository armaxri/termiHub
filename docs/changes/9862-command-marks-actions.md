### Changed

- Command marks can now be acted on. A click (or Enter) on a mark opens a menu that copies or
  selects that command's output, copies the command line, and shows its exit code and run time.
  Right-clicking inside a marked command's rows adds Copy output and Select output to the terminal
  menu. The terminal menu's Output ▸ submenu offers Copy last command output and Select last
  command output; they are off, saying how to turn the shell hook on, while the shell sends no
  marks.

### Fixed

- Copy last command output now says what it did ("Copied 3 lines", "The last command printed
  nothing", "No command has finished yet") and reports a failed clipboard write instead of failing
  silently.
