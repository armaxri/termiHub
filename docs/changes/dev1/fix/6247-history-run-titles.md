### Fixed

- Automations: every run in the History can be told apart without opening it.
  The automation's name has the row's full width, with the outcome and time on a
  second line, and a long name is cut where it differs from the other names.
  Filtered to one automation, each run is titled by how it started ("Run by
  you", "From the command palette", "Started by …"). The details no longer
  repeat the outcome word, show the start to the second and say how long the
  run took. The header's clear action names its scope ("Clear all…", "Clear
  these runs…"); in the filtered confirmation the scoped clear is the one filled
  red button, and "Clear all history…" is quiet and asks again (#6247).
