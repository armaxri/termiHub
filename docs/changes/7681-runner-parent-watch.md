### Fixed

- Plugins: on macOS, a native plugin's runner process no longer keeps running
  after termiHub crashes or is force-quit while the plugin is stuck in a call.
  On every platform, a runner whose plugin is stuck now also exits within
  2 seconds once termiHub closes its connection to it (#7681).
