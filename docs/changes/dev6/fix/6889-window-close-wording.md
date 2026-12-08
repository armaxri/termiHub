### Fixed

- Closing a window or quitting: the dialog now says plainly what ends, what
  keeps going in the background and what is discarded. "Running" is used only
  for programs; a session that detaches "keeps in the background". Under Close,
  each session row says what happens to it (`Ends — running "make"`,
  `Ends — idle prompt`, `Keeps in background`), and the red button names
  everything it destroys, e.g. "Close, end 1 session and discard 2 editors"
  (#6889).
