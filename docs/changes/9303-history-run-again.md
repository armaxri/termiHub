### Fixed

- Automations History: a failed run's details and row menu now offer the way
  on in the order its failure toast does. **Run again…** leads when running it
  again can help (a dropped terminal, a timeout), **Edit step N** leads when
  the automation itself is wrong. **Run again…** opens the run picker on the
  terminal the run went to instead of the last choice, and a run that failed
  because its terminal's connection dropped offers that terminal's
  **Reconnect** (#9303).
