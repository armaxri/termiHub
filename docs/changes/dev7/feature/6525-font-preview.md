### Added

- Settings ▸ Appearance shows a live preview of terminal text (box drawing, a Nerd Font glyph and
  wide characters) in the chosen font, size and line height and the current theme, including the
  active workspace's theme and font overrides (#6525).
- The Font family field warns when the typed font is not installed, naming the font the terminal
  uses instead, and when the font is not monospace; the CSS font list hint stays visible (#6525).
- Each option in the Theme list shows a strip of the theme's colours (#6525).

### Changed

- A font family setting is now followed by the default font chain, so a font that is not
  installed falls back to the bundled terminal font instead of the browser's default (#6525).
