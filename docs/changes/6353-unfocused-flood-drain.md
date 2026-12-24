### Fixed

- Terminal: a terminal in a window without focus no longer takes half a minute to catch up
  after a program floods it with output (#6353). macOS slows such a window's timers to about
  one a second, and the output was parsed a small slice per timer turn. Now a terminal hands
  its output over one slice at a time, and hands the whole backlog at once when it sees the
  timers slowed down, so Ctrl+C and the prompt come back within a second or two.
