### Changed

- Automations: every run in the History is a two-line row (#8076). The second line (how it
  started, the terminal, the time and the outcome) never wraps: when it is short of room the
  terminal is left out first, then the trigger is cut in its name, and the outcome word always
  shows; the whole line is in its tooltip. Runs of one automation that ended together on two
  terminals keep the terminal instead. In an opened run, names, times and terminals are no longer
  broken mid-word: a value moves to the next line in whole pieces, or is cut with its full text
  in a tooltip.
