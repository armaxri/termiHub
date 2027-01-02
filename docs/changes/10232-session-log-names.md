### Fixed

- Session logging: a transcript is named after the terminal's tab (or, without a title, the
  saved connection), so three renamed bash tabs give three files named after the tabs. Before,
  every file was named after the session type ("bash", "SSH: user@host") (#10232).
- Session logging: two sessions that start logging in the same second each get a file of their
  own (`-2`, `-3`, … is added to a taken name). Before, they wrote into one file, interleaved
  (#10232).
