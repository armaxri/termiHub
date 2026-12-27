### Fixed

- "Save with sudo" now shows the whole file path it asks you to approve,
  wrapped at its slashes, instead of cutting it off with "…" (#9678).

### Changed

- Label/value facts look the same everywhere: the sudo save prompt, the
  known_hosts replace confirmation, the "Open link?" confirmation, a network
  run's details, an automation run's details, the build info and the status
  bar's SSH details now share one fact list. Labels line up in one column, and
  long values wrap instead of being cut (#9678).
