### Fixed

- Terminal: hyphens no longer draw as cell-wide dashes that run into their neighbours
  (`2026-12-04` read `2026–12–04`), and colons no longer paint faint or in another font. The
  GPU renderer redraws glyphs it had drawn before the terminal font loaded, and the default
  terminal font is now the bundled DejaVuSansM Nerd Font Mono (DejaVu Sans Mono with the Nerd
  Font icons), whose hyphen and colon stay legible at 100 % and 150 % display scaling. The
  previous default, MesloLGS Nerd Font Mono, is still bundled: set it under Settings ▸
  Appearance ▸ Font family to keep its look (#6380).
