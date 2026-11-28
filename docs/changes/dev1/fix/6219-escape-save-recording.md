### Fixed

- A dialog that opened while a tooltip was still showing (for example the "…"
  button's tooltip after its menu closed) now closes with the first Escape.
  Before, that Escape only closed the tooltip, so Save recording and other
  dialogs needed a second Escape (#6219).
