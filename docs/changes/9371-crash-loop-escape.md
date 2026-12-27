### Fixed

- Window crash screen (#9371): when the window crashes again right after Reload window, the
  screen now says "This keeps failing" and offers **Reload without reopening tabs**. That
  reload opens the window with no tabs, keeps the saved tabs on disk until a new tab is
  opened, and says so. A crash that repeats on every load no longer traps the window in a
  Reload loop.
