### Fixed

- Settings number fields (Font size, Line height, Scrollback buffer, Interface size) now check
  the value before applying it: an out-of-range, fractional or negative entry shows a plain
  message such as "Enter a whole number from 8 to 32" and is never applied or saved, leaving the
  field puts the last valid value back, and a valid value applies on Enter, on leaving the
  field or after a short pause, so typing 16 no longer sets the terminals to 1 px on the way.
  The line height range is now 1.0–2.0, the range the terminal accepts. A hand-edited
  `settings.json` with an out-of-range number is clamped on load instead of breaking terminals
  ([#7136](https://github.com/armaxri/termiHub/issues/7136)).
