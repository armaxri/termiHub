### Changed

- Automations: every run in the History is a two-line row (#8076). The second line (how it
  started, the terminal, the time and the outcome) never wraps: when it is short of room the
  trigger gives way first, and the outcome word shows; the whole line is in its tooltip. In an opened run, names, times and terminals are no longer
  broken mid-word: a value moves to the next line in whole pieces, or is cut with its full text
  in a tooltip.
