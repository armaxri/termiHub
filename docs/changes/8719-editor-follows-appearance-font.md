### Changed

- Editor: the file editor and its compare view use the font family, font size and line height
  from Settings → Appearance (and a workspace's font overrides), like the terminal, and an open
  editor follows a change at once (#8719). Before, the editor was fixed at 13 px in Monaco's
  default font, so raising the font size for readability left editor text small. The Appearance
  and Accessibility hints now say the settings reach the terminal and the editor.
