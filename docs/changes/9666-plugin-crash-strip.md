### Fixed

- Plugins: the crash strip of a plugin tab now reads like every other failure
  strip. The raw exit text ("Plugin process exited with signal 11") sits behind
  "Details" instead of in a red box, and the strip no longer has its own
  dismiss "×" next to "Close tab", right under the tab's "×". Its actions are
  "Restart session" (or "Switch on…") and "Close tab" (#9666).
