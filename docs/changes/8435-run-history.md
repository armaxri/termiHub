### Changed

- Network tools: run history rows show their status with a glyph and a word
  (check, failure octagon, stop square), a failed run says why ("Host name not
  found") instead of "—", and a run on an agent that was removed reads
  "Removed agent" instead of its id. In a narrow window the row's time and
  place move under the summary, so View, Re-run and Delete stay in view.
- Network tools: a past run's details show a failure exactly as the tool panel
  did (heading, one sentence, the next step, the raw text behind Details) and
  name the parameters as the form does ("Every (ms)", not "intervalMs")
  (#8435).
