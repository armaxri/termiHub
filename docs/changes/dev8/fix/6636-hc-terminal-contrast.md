### Fixed

- In High contrast dark and High contrast light, terminal text drawn on a coloured cell now keeps
  at least 7:1 contrast without also turning on Stronger terminal contrast (#6636). Before, text on
  ANSI background colours and dim text were only held to 3:1, the same as in the other themes.

### Changed

- Settings ▸ Accessibility shows **Stronger terminal contrast** as on and locked while a
  high-contrast theme is in use, because those themes always use the 7:1 floor; the switch still
  applies to every other theme (#6636).
