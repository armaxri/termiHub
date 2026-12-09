### Changed

- Log Viewer copy and save now say what they cover: "Copy all (N)" / "Save all (N)…", or
  "Copy shown entries (N)" / "Save shown entries (N)…" while a level filter or search is active,
  and the toast names how many filtered entries were left out. The toolbar has a Copy button
  next to Save (#7019).
- When filters hide every entry, the Log Viewer says how many are hidden and offers Show all,
  instead of "No log entries" (#7019).
- The level chips are real toggles for screen readers and show a check mark when on, instead
  of fading to 40% (#7019).
- When the 2000-entry limit drops older lines, the Log Viewer says so and offers Open log
  folder (#7019).
- Clear asks first and reminds you the entries are still in the log file (#7019).
- Log rows keep the message column aligned; in a narrow window the target moves above the
  message, so messages are no longer squeezed to a few words per line (#7019).
