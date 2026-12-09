### Fixed

- Settings: "Saved" now shows only once a change has actually been saved. When
  a save fails, the field shows "Not saved", screen readers hear it, the field
  goes back to its stored value, and the error toast names the setting and
  offers Retry. The auto-lock timeout reports a failed change the same way
  (#7135).
