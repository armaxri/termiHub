### Fixed

- Broadcast: a single-line paste holding control characters, or longer than 5,000 characters,
  from a broadcast source now asks "… to N terminals?" with a red "Paste to N terminals" button
  (#9115). It used to name only the source terminal, then send the paste to every broadcast
  target.
