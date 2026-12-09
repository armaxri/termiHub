### Changed

- An automation that fails on several terminals now says why in the same words as a single run,
  names the terminals that failed alike together, says what to do, and offers **Run again…** (or
  **Edit** when the automation itself needs changing) beside **History** (#7164).
- An automation refused before it runs (it waits for the user while nobody is there, local
  programs are off, a command could not be remembered) now reports "Couldn't …" with the reason
  and what to do (#7164).
