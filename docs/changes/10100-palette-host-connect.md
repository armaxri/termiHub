### Changed

- Command palette: a search that names a host you have not saved now offers the same
  buttons as the Connections search, **Connect to …** first (Enter connects, as a quick
  connect) and **Save as new connection…** second. The hint under it says what they do
  instead of "Try fewer or other words." (#10100).
- Command palette: **Quick connect…** is a command, listed in **Get started** after
  New connection…, and can get a key under Settings → Keyboard (none by default). It
  opens Recent sessions with the quick-connect field focused (#10100).

<!-- system-test: tests/system/tests/test_palette_command_keys.py -->
