### Fixed

- Changing the line height in Settings ▸ Appearance now updates terminals that are already open,
  not only ones opened afterwards. A line height below 1.0 from an older settings file or a
  connection's terminal options is drawn as 1.0, and the font preview shows that same value
  instead of a spacing the terminal cannot draw
  ([#7137](https://github.com/armaxri/termiHub/issues/7137)).
