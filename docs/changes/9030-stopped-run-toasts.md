### Fixed

- Automations: a stopped run's toast now draws the stop square, the glyph its
  row, output panel and History use for Stopped, instead of the info "i", in
  the toast and in Recent notifications (#9030).
- Automations: every stopped run says it the same way, whether it ran step by
  step or typed keys, on one terminal or several: where it stopped, what ran,
  and whether keys it typed may still be on the command line. A stop on one
  terminal offers **Show** for that terminal (such as **Show Bash 2**) and **History**; a stop on several
  offers **History** (#9030).
- Automations: a run that failed because the terminal's link dropped now says
  "A reconnect is in progress" while the terminal reconnects on its own,
  instead of asking you to connect it again (#9030).
