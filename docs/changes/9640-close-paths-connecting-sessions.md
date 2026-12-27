### Fixed

- Closing a tab, a split panel, a tab group or several tabs at once now asks before ending a
  session that has just connected (#9640). Before, a session in the moment between its connection
  finishing and its tab turning live closed without the question. Every close now follows the same
  rule as quit and window close.
